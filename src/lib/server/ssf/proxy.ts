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
 *
 * SSF is called with the global `fetch`: the SDK's batch, which answers the missing
 * pairs, uses it and takes no other.
 */
import {
	PlayerService,
	findTournamentGroup,
	getTournamentStatus,
	type BatchItemResult,
	type PlayerInfoDto,
	type TournamentDto
} from '@msvens/schack-se-sdk';
import { AnswerCache, type Entry } from './cache';
import {
	PLAYER_LIST_PATH,
	TTL,
	groupIdsOf,
	isArchivable,
	playerTtl,
	resultsTtl,
	ruleFor,
	tournamentTtl,
	type Rule
} from './policy';

export const SSF_BASE_URL = 'https://member.schack.se/public/api/v1';

/** ARCHIVE: a tournament from the Postgres archive, not the memory cache and not SSF. */
export type CacheState = 'HIT' | 'MISS' | 'STALE' | 'ARCHIVE';

/** Where tournaments that are safely over are kept across restarts (`archive.ts`). */
export interface TournamentArchive {
	/** The stored answer for a tournament or group lookup path, or null. */
	find(path: string): Promise<string | null>;
	keep(tournament: TournamentDto): Promise<void>;
	forget(tournamentId: number): Promise<void>;
}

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
	now?: () => number;
	baseUrl?: string;
	maxBytes?: number;
	concurrency?: number;
	timeoutMs?: number;
	/** One line per upstream call. */
	log?: (line: string) => void;
	/** Asked before SSF for tournaments, and given those `isArchivable` passes. */
	archive?: TournamentArchive;
}

/** Largest batch accepted, the SDK's own chunk size. */
export const MAX_PAIRS = 1000;

const JSON_TYPE = 'application/json';

export function createSsfProxy(options: SsfProxyOptions = {}) {
	const {
		now = Date.now,
		baseUrl = SSF_BASE_URL,
		maxBytes = 200 * 1024 * 1024,
		concurrency = 8,
		timeoutMs = 30_000,
		log = console.log,
		archive
	} = options;

	const cache = new AnswerCache(maxBytes, now);
	const players = new PlayerService(baseUrl, timeoutMs);
	/** Calls that had to wait for a free slot: when, and for how long. */
	let waits: { at: number; ms: number }[] = [];
	const limit = limiter(concurrency, now, (ms) => waits.push({ at: now(), ms }));
	const startedAt = now();
	const counts = { hits: 0, misses: 0, stale: 0, archived: 0, upstreamCalls: 0 };
	/** When each failed upstream call happened, for "errors in the last hour". */
	let failures: number[] = [];

	/** Count and log one finished upstream call. */
	function record(what: string, status: number, startedAt: number) {
		counts.upstreamCalls++;
		if (failed(status)) failures.push(now());
		log(`ssf ${what} ${status} ${now() - startedAt}ms`);
	}

	/** One upstream call, under the concurrency limit. Never throws: failures come back as status 0 (unreachable) or 504 (timeout). */
	function upstream(path: string, body?: string) {
		return limit(async () => {
			const started = now();
			const method = body === undefined ? 'GET' : 'POST';
			let status = 0;
			try {
				const response = await fetch(`${baseUrl}${path}`, {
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
				record(`${method} ${path}`, status, started);
			}
		});
	}

	/** The answer for a GET `path` (no query string) under `rule`, from the cache or upstream. */
	async function cachedGet(path: string, rule: Rule): Promise<ProxyAnswer> {
		const hit = cache.fresh(path);
		if (hit) return { ...hit, cache: 'HIT' };
		let missed: 'MISS' | 'ARCHIVE' | null = null;
		const entry = await cache.load(path, async () => {
			const archived = rule.kind === 'tournament' ? await archive?.find(path) : null;
			if (archived) {
				missed = 'ARCHIVE';
				return store(path, { status: 200, contentType: JSON_TYPE, body: archived }, TTL.archived);
			}
			missed = 'MISS';
			return loadGet(path, rule);
		});
		// A 2xx is always cached with a TTL, so an expired one can only be the last
		// good copy, served because SSF just failed.
		const ok = entry.status >= 200 && entry.status < 300;
		if (ok && entry.expires <= now()) return { ...entry, cache: 'STALE' };
		return { ...entry, cache: missed ?? 'HIT' };
	}

	async function loadGet(path: string, rule: Rule): Promise<Entry> {
		const answer = await upstream(path);
		if (archive && rule.kind === 'tournament' && answer.status === 200) {
			const tournament = parse<TournamentDto>(answer.body);
			// In the background: the visitor never waits for Postgres.
			if (tournament && isArchivable(tournament, new Date(now()))) void archive.keep(tournament);
		}
		return store(path, answer, await ttlFor(rule, answer));
	}

	/** Cache an upstream answer for `ttl`; a failure is answered with the last good copy, if any. */
	function store(key: string, answer: Omit<Entry, 'expires' | 'staleUntil'>, ttl: number): Entry {
		if (failed(answer.status)) {
			const stale = cache.stale(key);
			if (stale) return stale;
		}
		const at = now();
		const entry: Entry = { ...answer, expires: at + ttl, staleUntil: at + ttl + TTL.staleOnError };
		if (ttl > 0) cache.set(key, entry);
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
					? tournamentTtl(
							getTournamentStatus(tournament, new Date(now())),
							tournament.end,
							new Date(now())
						)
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
		const fetched = missing.length > 0 ? fetchPlayers(missing) : Promise.resolve([]);
		// Every missing key is registered as one in-flight load, so a concurrent
		// batch (or single GET) for the same player waits for this one.
		const loads = new Map(
			missing.map((key, i) => [key, cache.load(key, () => fetched.then((entries) => entries[i]))])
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

	/**
	 * Fetch the pairs `keys` stands for with the SDK's `getPlayerInfoBatch` and cache each
	 * answer; one entry per key, in order. The whole batch takes one slot of the limit:
	 * normally a single POST. Only if SSF's answer stops lining up with the request does the
	 * SDK fall back to smaller POSTs and then per-pair GETs; `concurrency: 1` keeps that to
	 * at most a few requests at a time.
	 */
	async function fetchPlayers(keys: string[]): Promise<Entry[]> {
		const pairs = keys.map(pairOf);
		const results = await limit(async () => {
			const startedAt = now();
			const results = await players.getPlayerInfoBatch(pairs, { timeoutMs, concurrency: 1 });
			const failure = results.find((result) => failed(batchStatus(result)));
			record(
				`POST ${PLAYER_LIST_PATH} (${pairs.length} pairs)`,
				failure ? batchStatus(failure) : 200,
				startedAt
			);
			return results;
		});
		return results.map((result, i) => {
			const status = batchStatus(result);
			const found = status === 200;
			const ttl = found
				? playerTtl(pairs[i].date, new Date(now()))
				: status === 404
					? TTL.notFound
					: 0;
			const body = found ? JSON.stringify(result.data) : JSON.stringify({ message: result.error });
			return store(keys[i], { status, contentType: JSON_TYPE, body }, ttl);
		});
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
		else if (answer.cache === 'ARCHIVE') counts.archived++;
		else counts.misses++;
		return answer;
	}

	/** For the admin page. Counts run since the server started. */
	function stats() {
		const hourAgo = now() - 60 * 60_000;
		failures = failures.filter((at) => at > hourAgo);
		waits = waits.filter((wait) => wait.at > hourAgo);
		return {
			...cache.stats(),
			...counts,
			upstreamErrorsLastHour: failures.length,
			concurrency,
			/** If these grow, `concurrency` is too low for the traffic. */
			queuedLastHour: waits.length,
			longestWaitLastHour: Math.max(0, ...waits.map((wait) => wait.ms)),
			since: startedAt
		};
	}

	/**
	 * Forget a tournament: itself, its groups and their results, in memory and in the archive, so
	 * the next visit asks SSF (after an organiser's correction). Its groups are read from the
	 * cached copies. Returns how many memory entries went.
	 */
	async function clearTournament(tournamentId: number): Promise<number> {
		await archive?.forget(tournamentId);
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

/**
 * A batch result as the status its pair's own GET would have had: found 200, missing
 * 404 (the SDK reports SSF's `null` as 204), a timeout 504 as for a single call.
 */
function batchStatus(result: BatchItemResult<PlayerInfoDto>): number {
	if (result.data) return 200;
	if (result.error === null) return 404;
	if (result.status === 408) return 504;
	// An error must never look like an answer; the SDK reports none this way, but say so if it did.
	return result.status >= 200 && result.status < 300 ? 502 : result.status;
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

function parse<T>(body: string): T | null {
	try {
		return JSON.parse(body) as T;
	} catch {
		return null;
	}
}

/** Run at most `max` tasks at once; the rest wait in order, and `onWaited` hears how long each waited. */
function limiter(max: number, now: () => number, onWaited: (ms: number) => void) {
	let active = 0;
	const waiting: (() => void)[] = [];
	return async <T>(task: () => Promise<T>): Promise<T> => {
		// A finishing task hands its slot straight to the next waiter (`active`
		// unchanged), so a newcomer can't slip in between and exceed `max`.
		if (active >= max) {
			const queuedAt = now();
			await new Promise<void>((resolve) => waiting.push(resolve));
			onWaited(now() - queuedAt);
		} else active++;
		try {
			return await task();
		} finally {
			const next = waiting.shift();
			if (next) next();
			else active--;
		}
	};
}
