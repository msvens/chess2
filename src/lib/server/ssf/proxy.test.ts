// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TTL } from './policy';
import { createSsfProxy, parsePlayerPairs, type TournamentArchive } from './proxy';

const BASE = 'https://ssf.test';
const NOW = new Date(2026, 11, 31, 12).getTime();

type Reply = { status: number; body?: unknown };
type Route = (init: RequestInit | undefined) => Reply | Promise<Reply>;

/** A fake SSF: answers by path, counts calls, and tracks how many run at once. */
function fakeSsf(routes: Record<string, Route>) {
	const calls: string[] = [];
	let active = 0;
	let maxActive = 0;
	const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
		const path = String(input).slice(BASE.length);
		calls.push(`${init?.method ?? 'GET'} ${path}`);
		active++;
		maxActive = Math.max(maxActive, active);
		try {
			const route = routes[path];
			const reply = route ? await route(init) : { status: 404 };
			const body = reply.body === undefined ? '' : JSON.stringify(reply.body);
			return new Response(reply.status === 204 ? null : body, {
				status: reply.status,
				headers: { 'content-type': 'application/json' }
			});
		} finally {
			active--;
		}
	}) as typeof fetch;
	return { fetchFn, calls, maxActive: () => maxActive };
}

afterEach(() => {
	vi.unstubAllGlobals();
});

/** The proxy, calling the fake SSF through the global `fetch` (as the SDK's batch does). */
function setup(routes: Record<string, Route>, concurrency = 8, archive?: TournamentArchive) {
	const ssf = fakeSsf(routes);
	vi.stubGlobal('fetch', ssf.fetchFn);
	const clock = { now: NOW };
	const proxy = createSsfProxy({
		now: () => clock.now,
		baseUrl: BASE,
		concurrency,
		log: () => {},
		archive
	});
	return { proxy, ssf, clock };
}

const finishedTournament = {
	id: 1,
	start: '2025-09-19',
	end: '2025-09-21',
	state: 3,
	rootClasses: []
};
const ongoingTournament = {
	id: 2,
	start: '2026-12-28',
	end: '2027-01-04',
	state: 2,
	rootClasses: [{ groups: [{ id: 20, start: '2026-12-28', end: '2027-01-04' }] }]
};

describe('createSsfProxy GET', () => {
	it('answers a repeat from the cache, without asking SSF again', async () => {
		const { proxy, ssf } = setup({
			'/tournament/tournament/id/1': () => ({ status: 200, body: finishedTournament })
		});

		const first = await proxy.get('/tournament/tournament/id/1');
		const second = await proxy.get('/tournament/tournament/id/1');

		expect(first?.cache).toBe('MISS');
		expect(second?.cache).toBe('HIT');
		expect(JSON.parse(second!.body).id).toBe(1);
		expect(ssf.calls).toEqual(['GET /tournament/tournament/id/1']);
	});

	it('sends concurrent identical requests to SSF once', async () => {
		const { proxy, ssf } = setup({ '/organisation/districts': () => ({ status: 200, body: [] }) });

		await Promise.all([proxy.get('/organisation/districts'), proxy.get('/organisation/districts')]);

		expect(ssf.calls).toHaveLength(1);
	});

	it('refuses a path that is not an SDK endpoint, without calling SSF', async () => {
		const { proxy, ssf } = setup({});

		expect(await proxy.get('/organisation/districts/')).toBeNull();
		expect(await proxy.get('/anything/else')).toBeNull();
		expect(ssf.calls).toEqual([]);
	});

	it('keeps the TTL of a finished tournament long and of a live group short', async () => {
		const { proxy, ssf, clock } = setup({
			'/tournament/tournament/id/1': () => ({ status: 200, body: finishedTournament }),
			'/tournament/group/id/20': () => ({ status: 200, body: ongoingTournament }),
			'/tournamentresults/table/id/20': () => ({ status: 200, body: [] })
		});
		await proxy.get('/tournament/tournament/id/1');
		await proxy.get('/tournamentresults/table/id/20');

		clock.now += 6_000;
		expect((await proxy.get('/tournament/tournament/id/1'))?.cache).toBe('HIT');
		expect((await proxy.get('/tournamentresults/table/id/20'))?.cache).toBe('MISS');
		expect(ssf.calls.filter((c) => c.endsWith('/tournamentresults/table/id/20'))).toHaveLength(2);
	});

	it('serves the last good answer, marked STALE, when SSF fails after the TTL', async () => {
		let status = 200;
		const { proxy, clock } = setup({
			'/organisation/districts': () => ({ status, body: status === 200 ? [{ id: 7 }] : undefined })
		});
		await proxy.get('/organisation/districts');

		clock.now += TTL.organisation + 1;
		status = 503;
		const answer = await proxy.get('/organisation/districts');

		expect(answer?.cache).toBe('STALE');
		expect(answer?.status).toBe(200);
		expect(JSON.parse(answer!.body)).toEqual([{ id: 7 }]);
	});

	it('passes a failure through, uncached, when there is no earlier answer', async () => {
		const { proxy, ssf } = setup({ '/organisation/districts': () => ({ status: 503 }) });

		expect((await proxy.get('/organisation/districts'))?.status).toBe(503);
		await proxy.get('/organisation/districts');

		expect(ssf.calls).toHaveLength(2);
	});

	it('remembers a 404 for a while', async () => {
		const { proxy, ssf } = setup({});

		expect((await proxy.get('/tournament/tournament/id/99'))?.status).toBe(404);
		expect((await proxy.get('/tournament/tournament/id/99'))?.cache).toBe('HIT');
		expect(ssf.calls).toHaveLength(1);
	});

	it('never has more than `concurrency` calls to SSF running at once', async () => {
		const routes: Record<string, Route> = {};
		for (let id = 1; id <= 30; id++) {
			routes[`/player/${id}/date/2026-12-01`] = async () => {
				await new Promise((resolve) => setTimeout(resolve, 5));
				return { status: 200, body: { id } };
			};
		}
		const { proxy, ssf } = setup(routes, 4);

		await Promise.all(Object.keys(routes).map((path) => proxy.get(path)));

		expect(ssf.calls).toHaveLength(30);
		expect(ssf.maxActive()).toBe(4);
	});
});

describe('createSsfProxy playerList', () => {
	const player = (id: number) => ({ id, elo: { rating: 1500 + id } });

	it('asks SSF only for the pairs nobody has asked for, and answers in request order', async () => {
		const posted: unknown[] = [];
		const { proxy, ssf } = setup({
			'/player/1/date/2026-12-01': () => ({ status: 200, body: player(1) }),
			'/player/list/': (init) => {
				const pairs = JSON.parse(String(init?.body)) as { id: number }[];
				posted.push(pairs);
				return { status: 200, body: pairs.map((p) => (p.id === 99 ? null : player(p.id))) };
			}
		});
		await proxy.get('/player/1/date/2026-12-01');

		const answer = await proxy.playerList([
			{ id: 2, date: '2026-12-01' },
			{ id: 1, date: '2026-12-01' },
			{ id: 99, date: '2026-12-01' }
		]);

		expect(posted).toEqual([
			[
				{ id: 2, date: '2026-12-01' },
				{ id: 99, date: '2026-12-01' }
			]
		]);
		expect(answer.status).toBe(200);
		expect(JSON.parse(answer.body)).toEqual([player(2), player(1), null]);

		// Every pair is cached now, including the unknown one: a repeat, or a
		// single GET for one of them, stays off SSF.
		const repeat = await proxy.playerList([
			{ id: 99, date: '2026-12-01' },
			{ id: 2, date: '2026-12-01' }
		]);
		expect(repeat.cache).toBe('HIT');
		expect((await proxy.get('/player/2/date/2026-12-01'))?.cache).toBe('HIT');
		expect(ssf.calls).toHaveLength(2);
	});

	it('does not fan out into one call per pair when the bulk call fails', async () => {
		const { proxy, ssf } = setup({
			'/player/list/': () => ({ status: 500 }),
			'/player/1/date/2026-12-01': () => ({ status: 200, body: player(1) }),
			'/player/2/date/2026-12-01': () => ({ status: 200, body: player(2) })
		});

		const answer = await proxy.playerList([
			{ id: 1, date: '2026-12-01' },
			{ id: 2, date: '2026-12-01' }
		]);

		expect(answer.status).toBe(502);
		expect(ssf.calls).toEqual(['POST /player/list/']);
	});

	it('answers from the last good copies when the bulk call fails', async () => {
		let up = true;
		const { proxy, clock } = setup({
			'/player/list/': (init) => {
				if (!up) return { status: 503 };
				const pairs = JSON.parse(String(init?.body)) as { id: number }[];
				return { status: 200, body: pairs.map((p) => player(p.id)) };
			}
		});
		const pairs = [
			{ id: 1, date: '2026-12-01' },
			{ id: 2, date: '2026-12-01' }
		];
		await proxy.playerList(pairs);
		up = false;
		clock.now += TTL.playerCurrentMonth + 1;

		const answer = await proxy.playerList(pairs);

		expect(answer.status).toBe(200);
		expect(JSON.parse(answer.body)).toEqual([player(1), player(2)]);
	});

	it('still answers correctly when the bulk answer does not line up', async () => {
		const { proxy, ssf } = setup({
			'/player/list/': () => ({ status: 200, body: [player(2), player(1)] }),
			'/player/1/date/2026-12-01': () => ({ status: 200, body: player(1) }),
			'/player/2/date/2026-12-01': () => ({ status: 404 })
		});

		const answer = await proxy.playerList([
			{ id: 1, date: '2026-12-01' },
			{ id: 2, date: '2026-12-01' }
		]);

		expect(JSON.parse(answer.body)).toEqual([player(1), null]);
		expect(ssf.calls).toEqual([
			'POST /player/list/',
			'GET /player/1/date/2026-12-01',
			'GET /player/2/date/2026-12-01'
		]);
	});

	it('lets a whole batch take a single slot of the limit', async () => {
		const { proxy, ssf } = setup(
			{
				'/player/list/': async (init) => {
					await new Promise((resolve) => setTimeout(resolve, 5));
					const pairs = JSON.parse(String(init?.body)) as { id: number }[];
					return { status: 200, body: pairs.map((p) => player(p.id)) };
				}
			},
			1
		);

		await Promise.all(
			[1, 3, 5].map((id) =>
				proxy.playerList([
					{ id, date: '2026-12-01' },
					{ id: id + 1, date: '2026-12-01' }
				])
			)
		);

		expect(ssf.calls).toHaveLength(3);
		expect(ssf.maxActive()).toBe(1);
	});

	it('shares in-flight pairs between concurrent batches', async () => {
		const { proxy, ssf } = setup({
			'/player/list/': async (init) => {
				await new Promise((resolve) => setTimeout(resolve, 5));
				const pairs = JSON.parse(String(init?.body)) as { id: number }[];
				return { status: 200, body: pairs.map((p) => player(p.id)) };
			}
		});
		const pairs = [
			{ id: 1, date: '2026-12-01' },
			{ id: 2, date: '2026-12-01' }
		];

		const [a, b] = await Promise.all([proxy.playerList(pairs), proxy.playerList(pairs)]);

		expect(ssf.calls).toEqual(['POST /player/list/']);
		expect(a.body).toBe(b.body);
	});

	it('reports a batch as failed when SSF fails for a pair, so the browser can retry', async () => {
		const { proxy } = setup({
			'/player/list/': () => ({ status: 503 }),
			'/player/1/date/2026-12-01': () => ({ status: 503 })
		});

		const answer = await proxy.playerList([{ id: 1, date: '2026-12-01' }]);

		expect(answer.status).toBe(502);
	});
});

describe('parsePlayerPairs', () => {
	it('accepts { id, date } pairs and rejects anything else', () => {
		expect(parsePlayerPairs([{ id: 1, date: '2026-12-01' }])).toEqual([
			{ id: 1, date: '2026-12-01' }
		]);
		expect(parsePlayerPairs([])).toBeNull();
		expect(parsePlayerPairs({})).toBeNull();
		expect(parsePlayerPairs([{ id: '1', date: '2026-12-01' }])).toBeNull();
		expect(parsePlayerPairs([{ id: 1, date: '2026-12-01/../x' }])).toBeNull();
		expect(
			parsePlayerPairs(Array.from({ length: 1001 }, () => ({ id: 1, date: '2026-12-01' })))
		).toBeNull();
	});
});

describe('createSsfProxy admin actions', () => {
	const tournament = {
		...finishedTournament,
		id: 5,
		rootClasses: [{ groups: [{ id: 50 }], subClasses: [{ groups: [{ id: 51 }] }] }]
	};

	it('forgets a tournament with its groups and their results, and nothing else', async () => {
		const { proxy, ssf } = setup({
			'/tournament/tournament/id/5': () => ({ status: 200, body: tournament }),
			'/tournament/group/id/51': () => ({ status: 200, body: tournament }),
			'/tournamentresults/table/id/50': () => ({ status: 200, body: [] }),
			'/tournamentresults/roundresults/id/51': () => ({ status: 200, body: [] }),
			// Another tournament whose id happens to equal one of the group ids.
			'/tournament/tournament/id/50': () => ({
				status: 200,
				body: { ...finishedTournament, id: 50 }
			})
		});
		const paths = [
			'/tournament/tournament/id/5',
			'/tournament/group/id/51',
			'/tournamentresults/table/id/50',
			'/tournamentresults/roundresults/id/51',
			'/tournament/tournament/id/50'
		];
		for (const path of paths) await proxy.get(path);

		// The four, plus /tournament/group/id/50, which the results' TTL lookup cached.
		expect(await proxy.clearTournament(5)).toBe(5);

		for (const path of paths) await proxy.get(path);
		expect(ssf.calls.filter((c) => c === 'GET /tournament/tournament/id/50')).toHaveLength(1);
		expect(ssf.calls.filter((c) => c === 'GET /tournamentresults/table/id/50')).toHaveLength(2);
	});

	it('forgets a player on every date, and their results and games', async () => {
		const { proxy } = setup({
			'/player/7/date/2026-11-01': () => ({ status: 200, body: { id: 7 } }),
			'/player/7/date/2026-12-01': () => ({ status: 200, body: { id: 7 } }),
			'/player/70/date/2026-12-01': () => ({ status: 200, body: { id: 70 } }),
			'/tournamentresults/game/memberid/7': () => ({ status: 200, body: [] })
		});
		for (const path of [
			'/player/7/date/2026-11-01',
			'/player/7/date/2026-12-01',
			'/player/70/date/2026-12-01',
			'/tournamentresults/game/memberid/7'
		])
			await proxy.get(path);

		expect(proxy.clearPlayer(7)).toBe(3);
	});

	it('counts hits, misses and upstream errors of the last hour', async () => {
		const { proxy, clock } = setup({
			'/organisation/districts': () => ({ status: 200, body: [] }),
			'/organisation/federation': () => ({ status: 503 })
		});
		await proxy.get('/organisation/districts');
		await proxy.get('/organisation/districts');
		await proxy.get('/organisation/federation');

		expect(proxy.stats()).toMatchObject({
			hits: 1,
			misses: 2,
			upstreamCalls: 2,
			upstreamErrorsLastHour: 1
		});
		clock.now += 61 * 60_000;
		expect(proxy.stats().upstreamErrorsLastHour).toBe(0);
	});

	it('counts the calls that waited for a free slot, and the longest wait', async () => {
		const routes: Record<string, Route> = {};
		const { proxy, clock } = setup(routes, 1);
		for (const id of [1, 2, 3]) {
			routes[`/player/${id}/date/2026-12-01`] = async () => {
				await new Promise((resolve) => setTimeout(resolve, 1));
				clock.now += 100; // each call takes 100 ms
				return { status: 200, body: { id } };
			};
		}

		await Promise.all([1, 2, 3].map((id) => proxy.get(`/player/${id}/date/2026-12-01`)));

		// The second waited for the first (100 ms), the third for both (200 ms).
		expect(proxy.stats()).toMatchObject({
			concurrency: 1,
			queuedLastHour: 2,
			longestWaitLastHour: 200
		});
		clock.now += 61 * 60_000;
		expect(proxy.stats()).toMatchObject({ queuedLastHour: 0, longestWaitLastHour: 0 });
	});
});

/** An archive in a map, recording what the proxy asks of it. */
function fakeArchive(stored: Record<string, unknown> = {}) {
	const asked: string[] = [];
	const kept: number[] = [];
	const forgotten: number[] = [];
	const archive: TournamentArchive = {
		async find(path) {
			asked.push(path);
			return path in stored ? JSON.stringify(stored[path]) : null;
		},
		async keep(tournament) {
			kept.push(tournament.id);
		},
		async forget(tournamentId) {
			forgotten.push(tournamentId);
		}
	};
	return { archive, asked, kept, forgotten };
}

describe('createSsfProxy with an archive', () => {
	it('answers a tournament from the archive without asking SSF, then from memory', async () => {
		const archive = fakeArchive({ '/tournament/group/id/10': finishedTournament });
		const { proxy, ssf } = setup({}, 8, archive.archive);

		const first = await proxy.get('/tournament/group/id/10');
		expect(first?.cache).toBe('ARCHIVE');
		expect(JSON.parse(first!.body)).toEqual(finishedTournament);
		expect((await proxy.get('/tournament/group/id/10'))?.cache).toBe('HIT');
		expect(ssf.calls).toEqual([]);
		expect(archive.asked).toEqual(['/tournament/group/id/10']);
		expect(proxy.stats().archived).toBe(1);
	});

	it('asks SSF when the archive has nothing, and archives only what is safely over', async () => {
		const archive = fakeArchive();
		const { proxy } = setup(
			{
				'/tournament/tournament/id/1': () => ({ status: 200, body: finishedTournament }),
				'/tournament/tournament/id/2': () => ({ status: 200, body: ongoingTournament })
			},
			8,
			archive.archive
		);

		expect((await proxy.get('/tournament/tournament/id/1'))?.cache).toBe('MISS');
		await proxy.get('/tournament/tournament/id/2');
		expect(archive.kept).toEqual([1]);
	});

	it('never asks the archive for anything but tournaments', async () => {
		const archive = fakeArchive();
		const { proxy } = setup(
			{ '/tournamentresults/table/id/10': () => ({ status: 200, body: [] }) },
			8,
			archive.archive
		);
		await proxy.get('/tournamentresults/table/id/10');
		// The results' TTL looks the group's tournament up, which may ask the archive.
		expect(archive.asked.every((path) => path.startsWith('/tournament/'))).toBe(true);
		expect(archive.asked).not.toContain('/tournamentresults/table/id/10');
	});

	it('forgets a cleared tournament in the archive too', async () => {
		const archive = fakeArchive();
		const { proxy } = setup({}, 8, archive.archive);
		await proxy.clearTournament(7);
		expect(archive.forgotten).toEqual([7]);
	});
});
