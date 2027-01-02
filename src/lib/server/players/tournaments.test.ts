// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
	PointSystem,
	RatingAlgorithm,
	RoundRatedType,
	TournamentType,
	filterGamesByTimeControl,
	type GameDto,
	type TournamentDto
} from '@msvens/schack-se-sdk';
import type { GameTimeControl } from '$lib/player/participations';
import type { SsfAnswer, SsfRead } from '$lib/server/ssf/read';
import { LOOKUPS_AT_ONCE, playerTournaments } from './tournaments';

const ME = 500;

const game = (id: number, groupiD: number, over: Partial<GameDto> = {}): GameDto =>
	({ id, groupiD, whiteId: ME, blackId: 600 + id, result: 1, tableNr: 0, ...over }) as GameDto;

/** A tournament holding one group, rated by `rankingAlgorithm` with every round at `rated`. */
const tournament = (
	id: number,
	groupId: number,
	over: {
		type?: number;
		rankingAlgorithm?: number;
		rated?: number;
		start?: string;
		end?: string;
	} = {}
): TournamentDto =>
	({
		id,
		name: `Tournament ${id}`,
		city: 'Stockholm',
		type: over.type ?? TournamentType.INDIVIDUAL,
		start: over.start ?? '2025-10-01',
		end: over.end ?? '2025-10-05',
		rootClasses: [
			{
				className: 'A',
				subClasses: [],
				groups: [
					{
						id: groupId,
						name: 'Grupp A',
						start: over.start ?? '2025-10-02',
						end: over.end ?? '2025-10-04',
						rankingAlgorithm: over.rankingAlgorithm ?? RatingAlgorithm.STANDARD_ELO,
						pointSystem: PointSystem.DEFAULT,
						tournamentRounds: [1, 2].map((roundNumber) => ({
							roundNumber,
							rated: over.rated ?? RoundRatedType.STANDARD
						}))
					}
				]
			}
		]
	}) as unknown as TournamentDto;

/** A reader over fixed answers, counting the group lookups in flight at once. */
function fakeRead(answers: Record<string, unknown>) {
	let active = 0;
	let maxActive = 0;
	const read = (async (path: string): Promise<SsfAnswer<unknown>> => {
		const lookup = path.startsWith('/tournament/group/');
		if (lookup) maxActive = Math.max(maxActive, ++active);
		await new Promise((resolve) => setTimeout(resolve, 1));
		if (lookup) active--;
		return path in answers ? { status: 200, data: answers[path] } : { status: 404, data: null };
	}) as SsfRead;
	return { read, maxActive: () => maxActive };
}

const games = [
	game(1, 100),
	game(2, 100),
	game(3, 200),
	game(4, 300), // its tournament can't be found
	game(5, 600)
];
const tournaments: Record<number, TournamentDto> = {
	100: tournament(1, 100),
	200: tournament(2, 200, {
		type: TournamentType.ALLSVENSKAN,
		start: '2025-09-01',
		end: '2025-09-02'
	}),
	400: tournament(4, 400, { start: '2027-02-01', end: '2027-02-03' }),
	500: tournament(5, 500, { type: TournamentType.ALLSVENSKAN }),
	600: tournament(6, 600, {
		rankingAlgorithm: RatingAlgorithm.RAPID_ELO,
		rated: RoundRatedType.RAPID,
		start: '2025-08-01',
		end: '2025-08-01'
	})
};
const answers = {
	[`/tournamentresults/game/memberid/${ME}`]: games,
	[`/tournamentresults/table/memberid/${ME}`]: [100, 400, 500].map((groupId) => ({ groupId })),
	...Object.fromEntries(
		Object.entries(tournaments).map(([groupId, t]) => [`/tournament/group/id/${groupId}`, t])
	)
};

describe('playerTournaments', () => {
	it('builds a row per group found, upcoming individual events included', async () => {
		const result = await playerTournaments(ME, fakeRead(answers).read);

		const rows = result!.participations.map((row) => [row.groupId, row.isTeam, !!row.isUpcoming]);
		// Newest first; 300 has no tournament, and the team event 500 merely entered is left out.
		expect(rows).toEqual([
			[400, false, true],
			[100, false, false],
			[200, true, false],
			[600, false, false]
		]);
		expect(result!.participations.find((row) => row.groupId === 100)).toMatchObject({
			tournamentId: 1,
			tournamentName: 'Tournament 1',
			city: 'Stockholm',
			gameCount: 2,
			wins: 2,
			timeControl: 'standard'
		});
	});

	it('summarises each group for the games, and leaves out one SSF has no tournament for', async () => {
		const { groups } = (await playerTournaments(ME, fakeRead(answers).read))!;

		expect(groups[100]).toEqual({
			tournamentId: 1,
			tournamentName: 'Tournament 1',
			start: '2025-10-02',
			rankingAlgorithm: RatingAlgorithm.STANDARD_ELO,
			gameTimeControl: 'standard'
		});
		expect(groups[600].gameTimeControl).toBe('rapid');
		expect(groups[400].gameTimeControl).toBeNull();
		expect(groups[300]).toBeUndefined();
	});

	it('files games under the same time control as the SDK does with the full tournaments', async () => {
		const { groups } = (await playerTournaments(ME, fakeRead(answers).read))!;
		const map = new Map(Object.entries(tournaments).map(([id, t]) => [Number(id), t]));

		for (const kind of ['standard', 'rapid', 'blitz', 'unrated'] as GameTimeControl[]) {
			// A group with no summary counts as standard, as the SDK counts a group it has no tournament for.
			const fromSummary = games.filter(
				(g) => (groups[g.groupiD]?.gameTimeControl ?? 'standard') === kind
			);
			expect(fromSummary).toEqual(filterGamesByTimeControl(games, map, kind));
		}
	});

	it(`looks groups up at most ${LOOKUPS_AT_ONCE} at a time`, async () => {
		const many = Array.from({ length: 20 }, (_, i) => game(i + 1, 1000 + i));
		const fake = fakeRead({
			[`/tournamentresults/game/memberid/${ME}`]: many,
			...Object.fromEntries(
				many.map((g) => [`/tournament/group/id/${g.groupiD}`, tournament(g.groupiD, g.groupiD)])
			)
		});

		const result = await playerTournaments(ME, fake.read);

		expect(result!.participations).toHaveLength(20);
		expect(fake.maxActive()).toBe(LOOKUPS_AT_ONCE);
	});

	it("is null when the player's games can't be read", async () => {
		expect(await playerTournaments(ME, fakeRead({}).read)).toBeNull();
	});
});
