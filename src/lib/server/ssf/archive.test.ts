// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TournamentDto } from '@msvens/schack-se-sdk';

vi.mock('$lib/server/db/client', () => import('$lib/server/testing/testDb'));
const { db, resetDb } = await import('$lib/server/testing/testDb');
const { tournamentArchive: archive } = await import('./archive');

beforeEach(resetDb);

/** A tournament with two groups, one of them in a subclass. */
const tournament = {
	id: 5,
	name: 'Höstblixten',
	start: '2025-09-19',
	end: '2025-09-21',
	rootClasses: [{ groups: [{ id: 50 }], subClasses: [{ groups: [{ id: 51 }], subClasses: [] }] }]
} as unknown as TournamentDto;

describe('tournamentArchive', () => {
	it('finds a kept tournament by its own id and by each of its groups', async () => {
		await archive.keep(tournament);

		for (const path of [
			'/tournament/tournament/id/5',
			'/tournament/group/id/50',
			'/tournament/group/id/51'
		]) {
			expect(JSON.parse((await archive.find(path))!)).toEqual(tournament);
		}
		expect(await archive.find('/tournament/group/id/52')).toBeNull();
		expect(await archive.find('/tournament/tournament/id/6')).toBeNull();
	});

	it('only answers tournament and group lookups', async () => {
		await archive.keep(tournament);
		expect(await archive.find('/tournament/class/id/5')).toBeNull();
		expect(await archive.find('/tournamentresults/table/id/50')).toBeNull();
	});

	it('replaces a kept tournament, groups included', async () => {
		await archive.keep(tournament);
		const moved = {
			...tournament,
			name: 'Höstblixten 2025',
			rootClasses: [{ groups: [{ id: 52 }] }]
		};
		await archive.keep(moved as unknown as TournamentDto);

		expect(JSON.parse((await archive.find('/tournament/group/id/52'))!).name).toBe(
			'Höstblixten 2025'
		);
		expect(await archive.find('/tournament/group/id/50')).toBeNull();
	});

	it('forgets a tournament with its groups', async () => {
		await archive.keep(tournament);
		await archive.forget(5);
		expect(await archive.find('/tournament/tournament/id/5')).toBeNull();
		expect(await archive.find('/tournament/group/id/50')).toBeNull();
	});

	it('treats a database error as not archived', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(db, 'select').mockImplementationOnce(() => {
			throw new Error('connection refused');
		});
		expect(await archive.find('/tournament/tournament/id/5')).toBeNull();
		expect(error).toHaveBeenCalledWith(expect.stringContaining('connection refused'));
		error.mockRestore();
	});
});
