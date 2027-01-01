/**
 * The caching proxy in front of SSF (`/api/chess/v1/*`).
 *
 * The browser's SDK calls this exactly as it called SSF through nginx; answers
 * come back byte for byte, plus an `X-Cache` header. What this adds:
 * - one shared cache for every visitor, with a TTL per endpoint (`policy.ts`);
 * - at most `concurrency` calls to SSF at a time, whatever the browsers ask for;
 * - the last good answer when SSF fails (5xx, timeout, unreachable);
 * - `POST /player/list/` answered pair by pair, sharing entries with
 *   `/player/{id}/date/{date}`, so a batch only asks SSF for what nobody has asked yet.
 */
import {
	findTournamentGroup,
	getTournamentStatus,
	type TournamentDto
} from '@msvens/schack-se-sdk';
import { AnswerCache, type Entry } from './cache';
import {
	PLAYER_LIST_PATH,
	TTL,
	playerTtl,
	resultsTtl,
	ruleFor,
	statusTtl,
	type Rule
} from './policy';

export const SSF_BASE_URL = 'https://member.schack.se/public/api/v1';

export type CacheState = 'HIT' | 'MISS' | 'STALE';

export interface ProxyAnswer {
	status: number;
	contentType: string;
	body: string;
	cache: CacheState;
}

export interface PlayerPair {
	id: number;
	date: string;
}

export interface SsfProxyOptions {
	fetch?: typeof fetch;
	now?: () => number;
	baseUrl?: string;
	maxBytes?: number;
	concurrency?: number;
	timeoutMs?: number;
	/** One line per upstream call. */
	log?: (line: string) => void;
}

/** Largest batch accepted, the SDK's own chunk size. */
export const MAX_PAIRS = 1000;
/** On a failed bulk call, retry in batches this size before falling back to one call per pair (as the SDK does). */
const RETRY_PAIRS = 25;

const JSON_TYPE = 'application/json';

export function createSsfProxy(options: SsfProxyOptions = {}) {
	const {
		fetch: fetchFn = fetch,
		now = Date.now,
		baseUrl = SSF_BASE_URL,
		maxBytes = 200 * 1024 * 1024,
		concurrency = 8,
		timeoutMs = 30_000,
		log = console.log
	} = options;

	const cache = new AnswerCache(maxBytes, now);
	const limit = limiter(concurrency);
	const startedAt = now();
	const counts = { hits: 0, misses: 0, stale: 0, upstreamCalls: 0 };
	/** When each failed upstream call happened, for "errors in the last hour". */
	let failures: number[] = [];

	/** One upstream call, under the concurrency limit. Never throws: failures come back as status 0 (unreachable) or 504 (timeout). */
	function upstream(path: string, body?: string) {
		return limit(async () => {
			const started = now();
			const method = body === undefined ? 'GET' : 'POST';
			let status = 0;
			try {
				const response = await fetchFn(`${baseUrl}${path}`, {
					method,
					headers: {
						Accept: JSON_TYPE,
						...(body === undefined ? {} : { 'Content-Type': JSON_TYPE })
					},
					body,
					signal: AbortSignal.timeout(timeoutMs)
				});
				status = response.status;
				return {
					status,
					contentType: response.headers.get('content-type') ?? JSON_TYPE,
					body: await response.text()
				};
			} catch (error) {
				status = error instanceof DOMException && error.name === 'TimeoutError' ? 504 : 0;
				return { status, contentType: JSON_TYPE, body: JSON.stringify({ message: String(error) }) };
			} finally {
				counts.upstreamCalls++;
				if (failed(status)) failures.push(now());
				log(`ssf ${method} ${path} ${status} ${now() - started}ms`);
			}
		});
	}

	/** The answer for a GET `path` (no query string) under `rule`, from the cache or upstream. */
	async function cachedGet(path: string, rule: Rule): Promise<ProxyAnswer> {
		const hit = cache.fresh(path);
		if (hit) return { ...hit, cache: 'HIT' };
		let missed = false;
		const entry = await cache.load(path, async () => {
			missed = true;
			return loadGet(path, rule);
		});
		// A 2xx is always cached with a TTL, so an expired one can only be the last
		// good copy, served because SSF just failed.
		const ok = entry.status >= 200 && entry.status < 300;
		if (ok && entry.expires <= now()) return { ...entry, cache: 'STALE' };
		return { ...entry, cache: missed ? 'MISS' : 'HIT' };
	}

	async function loadGet(path: string, rule: Rule): Promise<Entry> {
		const answer = await upstream(path);
		if (failed(answer.status)) {
			const stale = cache.stale(path);
			if (stale) return stale;
		}
		const ttl = await ttlFor(rule, answer);
		const at = now();
		const entry: Entry = { ...answer, expires: at + ttl, staleUntil: at + ttl + TTL.staleOnError };
		if (ttl > 0) cache.set(path, entry);
		return entry;
	}

	async function ttlFor(rule: Rule, answer: { status: number; body: string }): Promise<number> {
		if (answer.status === 404) return TTL.notFound;
		if (answer.status < 200 || answer.status >= 300) return 0;
		switch (rule.kind) {
			case 'fixed':
				return rule.ttl;
			case 'playerOnDate':
				return playerTtl(rule.date, new Date(now()));
			case 'tournament': {
				const tournament = parse<TournamentDto>(answer.body);
				return tournament
					? statusTtl(getTournamentStatus(tournament, new Date(now())))
					: TTL.unknown;
			}
			case 'groupResults':
				return resultsTtl(await groupEnds(rule.groupId), new Date(now()));
		}
	}

	/** The end dates known for a group: its own and its tournament's (itself a cached lookup). */
	async function groupEnds(groupId: number): Promise<(string | undefined)[]> {
		const answer = await cachedGet(`/tournament/group/id/${groupId}`, { kind: 'tournament' });
		const tournament = answer.status === 200 ? parse<TournamentDto>(answer.body) : null;
		if (!tournament) return [];
		return [findTournamentGroup(tournament, groupId)?.group.end, tournament.end];
	}

	/** Answer a `/player/list/` batch: cached pairs from the cache, the rest from SSF in bulk. */
	async function playerList(pairs: PlayerPair[]): Promise<ProxyAnswer> {
		const keys = pairs.map(playerKey);
		// Pairs another request is already loading are waited for, not asked again.
		const missing = [...new Set(keys)].filter((key) => !cache.fresh(key) && !cache.isLoading(key));
		const fetched = missing.length > 0 ? fetchPlayers(missing) : Promise.resolve();
		// Every missing key is registered as one in-flight load, so a concurrent
		// batch (or single GET) for the same player waits for this one.
		const loads = new Map(
			missing.map((key) => [key, cache.load(key, () => fetched.then(() => settled(key)))])
		);
		const entries = await Promise.all(
			keys.map((key) => cache.fresh(key) ?? loads.get(key) ?? cachedGet(key, playerRule(key)))
		);
		if (entries.some((entry) => entry.status !== 200 && entry.status !== 404)) {
			return {
				status: 502,
				contentType: JSON_TYPE,
				body: JSON.stringify({ message: 'Upstream failed for some players' }),
				cache: 'MISS'
			};
		}
		// SSF answers an unknown pair with `null` in its place, in request order.
		const body = `[${entries.map((entry) => (entry.status === 200 ? entry.body : 'null')).join(',')}]`;
		const cacheState: CacheState = missing.length === 0 ? 'HIT' : 'MISS';
		return counted({ status: 200, contentType: JSON_TYPE, body, cache: cacheState });
	}

	/** Bulk-fetch `keys`, storing each answered pair; a failed batch is retried smaller. Pairs left unanswered are fetched one by one by `settled`. */
	async function fetchPlayers(keys: string[]): Promise<void> {
		if (await postPlayers(keys)) return;
		if (keys.length <= RETRY_PAIRS) return;
		for (let start = 0; start < keys.length; start += RETRY_PAIRS) {
			await postPlayers(keys.slice(start, start + RETRY_PAIRS));
		}
	}

	/** One bulk call. Returns false when SSF's answer can't be matched to the request. */
	async function postPlayers(keys: string[]): Promise<boolean> {
		const pairs = keys.map(pairOf);
		const answer = await upstream(PLAYER_LIST_PATH, JSON.stringify(pairs));
		const players = answer.status === 200 ? parse<({ id?: number } | null)[]>(answer.body) : null;
		const aligned =
			Array.isArray(players) &&
			players.length === pairs.length &&
			players.every((player, i) => player === null || player.id === pairs[i].id);
		if (!aligned) return false;
		const at = now();
		players.forEach((player, i) => {
			const ttl = player === null ? TTL.notFound : playerTtl(pairs[i].date, new Date(at));
			cache.set(keys[i], {
				status: player === null ? 404 : 200,
				contentType: JSON_TYPE,
				body: player === null ? '' : JSON.stringify(player),
				expires: at + ttl,
				staleUntil: at + ttl + TTL.staleOnError
			});
		});
		return true;
	}

	/** After the bulk calls: the pair's entry, or one call for just that pair. */
	function settled(key: string): Promise<Entry> {
		const entry = cache.fresh(key);
		return entry ? Promise.resolve(entry) : loadGet(key, playerRule(key));
	}

	/** A GET request: `path` as the SDK sent it, `search` with its leading `?` (or empty). */
	async function get(path: string, search = ''): Promise<ProxyAnswer | null> {
		const rule = ruleFor(path);
		if (!rule) return null;
		return counted(await cachedGet(`${path}${search}`, rule));
	}

	function counted(answer: ProxyAnswer): ProxyAnswer {
		if (answer.cache === 'HIT') counts.hits++;
		else if (answer.cache === 'STALE') counts.stale++;
		else counts.misses++;
		return answer;
	}

	/** For the admin page. Counts run since the server started. */
	function stats() {
		const hourAgo = now() - 60 * 60_000;
		failures = failures.filter((at) => at > hourAgo);
		return {
			...cache.stats(),
			...counts,
			upstreamErrorsLastHour: failures.length,
			since: startedAt
		};
	}

	/**
	 * Forget a tournament: itself, its groups and their results, so the next visit asks SSF
	 * (after an organiser's correction). Its groups are read from the cached copies.
	 */
	function clearTournament(tournamentId: number): number {
		const groups = new Set<number>();
		cache.clear((key, entry) => {
			const tournament = /^\/tournament\/(?:tournament|group|class)\/id\/\d+$/.test(key)
				? parse<TournamentDto>(entry.body)
				: null;
			if (tournament?.id === tournamentId) groupIdsOf(tournament).forEach((id) => groups.add(id));
			return false;
		});
		return cache.clear((key, entry) => {
			if (key === `/tournament/tournament/id/${tournamentId}`) return true;
			// A group's results, or its own lookup. (Group and tournament ids overlap, so only these.)
			const group = key.match(/^\/(?:tournamentresults\/.*|tournament\/group)\/id\/(\d+)(?:\/|$)/);
			if (group && groups.has(Number(group[1]))) return true;
			return (
				/^\/tournament\/(?:group|class)\/id\/\d+$/.test(key) &&
				parse<TournamentDto>(entry.body)?.id === tournamentId
			);
		});
	}

	/** Forget a player: their details on every date and their results and games. */
	function clearPlayer(memberId: number): number {
		return cache.clear(
			(key) => key.startsWith(`/player/${memberId}/`) || key.endsWith(`/memberid/${memberId}`)
		);
	}

	return { get, playerList, stats, clearTournament, clearPlayer, clearAll: () => cache.clear() };
}

export type SsfProxy = ReturnType<typeof createSsfProxy>;

/** Validate a `/player/list/` request body: up to MAX_PAIRS `{ id, date }` pairs. */
export function parsePlayerPairs(value: unknown): PlayerPair[] | null {
	if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PAIRS) return null;
	const pairs: PlayerPair[] = [];
	for (const item of value) {
		const id = item?.id;
		const date = item?.date;
		if (
			!Number.isInteger(id) ||
			id <= 0 ||
			typeof date !== 'string' ||
			!/^\d{4}-\d{2}-\d{2}$/.test(date)
		) {
			return null;
		}
		pairs.push({ id, date });
	}
	return pairs;
}

function failed(status: number): boolean {
	return status === 0 || status >= 500;
}

function playerKey(pair: PlayerPair): string {
	return `/player/${pair.id}/date/${pair.date}`;
}

function pairOf(key: string): PlayerPair {
	const [, , id, , date] = key.split('/');
	return { id: Number(id), date };
}

function playerRule(key: string): Rule {
	return { kind: 'playerOnDate', date: pairOf(key).date };
}

type ClassLike = { groups?: { id: number }[]; subClasses?: ClassLike[] };

function groupIdsOf(tournament: TournamentDto): number[] {
	const walk = (classes: ClassLike[] | undefined): number[] =>
		(classes ?? []).flatMap((c) => [...(c.groups ?? []).map((g) => g.id), ...walk(c.subClasses)]);
	return walk(tournament.rootClasses as ClassLike[] | undefined);
}

function parse<T>(body: string): T | null {
	try {
		return JSON.parse(body) as T;
	} catch {
		return null;
	}
}

/** Run at most `max` tasks at once; the rest wait in order. */
function limiter(max: number) {
	let active = 0;
	const waiting: (() => void)[] = [];
	return async <T>(task: () => Promise<T>): Promise<T> => {
		// A finishing task hands its slot straight to the next waiter (`active`
		// unchanged), so a newcomer can't slip in between and exceed `max`.
		if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
		else active++;
		try {
			return await task();
		} finally {
			const next = waiting.shift();
			if (next) next();
			else active--;
		}
	};
}
