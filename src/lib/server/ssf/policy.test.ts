// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { getTournamentStatus, type TournamentDto } from '@msvens/schack-se-sdk';
import {
	TTL,
	isArchivable,
	playerTtl,
	resultsTtl,
	ruleFor,
	statusTtl,
	tournamentTtl
} from './policy';

describe('ruleFor', () => {
	it('accepts every GET endpoint the SDK emits', () => {
		const paths = [
			'/player/408550/date/2026-12-01',
			'/player/fideid/1728415/date/2026-12-01',
			'/player/fornamn/Anna/efternamn/Cramling',
			'/tournament/tournament/id/5685',
			'/tournament/group/id/16642',
			'/tournament/class/id/123',
			'/tournament/group/search/open',
			'/tournament/group/coming',
			'/tournament/group/coming/7',
			'/tournament/tournament/updated/2026-11-01/2026-12-01',
			'/tournament/group/updated/2026-11-01/2026-12-01/7',
			'/tournamentresults/table/id/16642',
			'/tournamentresults/roundresults/id/16642',
			'/tournamentresults/team/table/id/16642',
			'/tournamentresults/team/roundresults/id/16642',
			'/tournamentresults/table/memberid/408550',
			'/tournamentresults/game/memberid/408550',
			'/tournamentresults/team/roundresults/id/16642/memberid/408550',
			'/ratinglist/federation/date/2026-12-01/ratingtype/1/category/0',
			'/ratinglist/district/7/date/2026-12-01/ratingtype/1/category/0',
			'/ratinglist/club/38/date/2026-12-01/ratingtype/1/category/0',
			'/organisation/federation',
			'/organisation/districts',
			'/organisation/district/clubs/7',
			'/organisation/club/38',
			'/tournamentteamregistration/tournament/5685/club/38'
		];
		for (const path of paths) expect(ruleFor(path), path).not.toBeNull();
	});

	it('refuses anything else, and never matches a trailing slash', () => {
		for (const path of [
			'/organisation/districts/',
			'/tournament/tournament/id/5685/',
			'/player/list/',
			'/player/list',
			'/admin',
			'/tournament/tournament/id/abc',
			'/organisation/club/exists/x/1'
		]) {
			expect(ruleFor(path), path).toBeNull();
		}
	});

	it('reads the group of a results path and the date of a player path', () => {
		expect(ruleFor('/tournamentresults/team/roundresults/id/16642')).toEqual({
			kind: 'groupResults',
			groupId: 16642
		});
		expect(ruleFor('/player/408550/date/2026-12-01')).toEqual({
			kind: 'playerOnDate',
			date: '2026-12-01'
		});
	});
});

describe('statusTtl', () => {
	it('caches a finished tournament long and a live one briefly', () => {
		expect(statusTtl('finished')).toBe(TTL.finished);
		expect(statusTtl('ongoing')).toBe(TTL.ongoingTournament);
		expect(statusTtl('upcoming')).toBe(TTL.upcoming);
		expect(statusTtl('unknown')).toBe(TTL.unknown);
	});
});

describe('resultsTtl', () => {
	const now = new Date('2027-01-10T12:00:00');

	it('keeps results live for 5 s until the group ended more than three days ago', () => {
		expect(TTL.liveResults).toBe(5_000);
		expect(resultsTtl(['2027-01-10'], now)).toBe(TTL.liveResults); // ends today
		expect(resultsTtl(['2027-01-07'], now)).toBe(TTL.liveResults); // over 2½ days ago, within the grace
		expect(resultsTtl(['2027-01-20'], now)).toBe(TTL.liveResults); // upcoming: pairings can appear early
		expect(resultsTtl(['2027-01-06'], now)).toBe(TTL.finished); // over 3½ days ago
	});

	it('trusts the latest end date, so a group whose own end date is wrong still counts as live', () => {
		// The group's end was entered a month early; the tournament is still running.
		expect(resultsTtl(['2026-12-10', '2027-01-12'], now)).toBe(TTL.liveResults);
	});

	it('keeps the results of a group that ended over 30 days ago for 30 days', () => {
		expect(resultsTtl(['2026-12-12'], now)).toBe(TTL.finished); // over 29½ days ago, not yet
		expect(resultsTtl(['2026-12-10'], now)).toBe(TTL.archived); // over 30½ days ago
		expect(resultsTtl(['2025-11-15'], now)).toBe(TTL.archived);
	});

	it('treats a group with no usable end date as live', () => {
		expect(resultsTtl([], now)).toBe(TTL.liveResults);
		expect(resultsTtl([undefined, 'not a date'], now)).toBe(TTL.liveResults);
	});
});

describe('playerTtl', () => {
	const now = new Date(2026, 11, 31, 12);

	it('treats a past month as settled and the current month as changing', () => {
		expect(playerTtl('2026-11-01', now)).toBe(TTL.playerPastMonth);
		expect(playerTtl('2025-12-31', now)).toBe(TTL.playerPastMonth);
		expect(playerTtl('2026-12-01', now)).toBe(TTL.playerCurrentMonth);
		expect(playerTtl('2027-01-01', now)).toBe(TTL.playerCurrentMonth);
	});
});

describe('tournamentTtl', () => {
	const now = new Date('2027-01-10T12:00:00');

	it('keeps a tournament that ended over 30 days ago for 30 days, a recent one 6 h', () => {
		expect(TTL.archived).toBe(30 * 24 * 60 * 60_000);
		expect(tournamentTtl('finished', '2025-11-15', now)).toBe(TTL.archived);
		expect(tournamentTtl('finished', '2026-12-28', now)).toBe(TTL.finished);
		expect(tournamentTtl('finished', undefined, now)).toBe(TTL.finished);
	});

	it('goes by the status for anything not finished, whatever its end date says', () => {
		expect(tournamentTtl('ongoing', '2025-11-15', now)).toBe(TTL.ongoingTournament);
	});
});

describe('isArchivable', () => {
	const now = new Date('2027-01-10T12:00:00');

	/** A tournament with one group and its rounds, on the given dates. */
	const tournament = (
		dates: { start: string; end: string; groupStart?: string; groupEnd?: string },
		roundDates: string[] = []
	) =>
		({
			id: 1,
			start: dates.start,
			end: dates.end,
			rootClasses: [
				{
					groups: [
						{
							id: 10,
							start: dates.groupStart ?? dates.start,
							end: dates.groupEnd ?? dates.end,
							tournamentRounds: roundDates.map((roundDate, i) => ({
								roundNumber: i + 1,
								roundDate
							}))
						}
					],
					subClasses: []
				}
			]
		}) as unknown as TournamentDto;

	it('takes a tournament that ended over 30 days ago', () => {
		expect(isArchivable(tournament({ start: '2025-09-19', end: '2025-09-21' }), now)).toBe(true);
	});

	it('leaves out one that ended 29 days ago', () => {
		expect(isArchivable(tournament({ start: '2026-12-10', end: '2026-12-11' }), now)).toBe(false);
	});

	it("repairs a group end typed before its start from the group's rounds", () => {
		// Played three weeks ago; the group's end was entered a year too early.
		const typo = tournament(
			{ start: '2026-12-20', end: '2026-12-21', groupStart: '2026-12-20', groupEnd: '2025-12-21' },
			['2026-12-20', '2026-12-21']
		);
		expect(isArchivable(typo, now)).toBe(false);
	});

	it('goes by every group, not the tournament dates alone', () => {
		// Finished, but its group was played three weeks ago, long after the tournament's dates.
		const moved = tournament({
			start: '2025-11-01',
			end: '2025-11-02',
			groupStart: '2026-12-18',
			groupEnd: '2026-12-19'
		});
		expect(getTournamentStatus(moved, now)).toBe('finished');
		expect(tournamentTtl('finished', moved.end, now)).toBe(TTL.archived);
		expect(isArchivable(moved, now)).toBe(false);
	});

	it('leaves out a tournament with no dates', () => {
		expect(isArchivable(tournament({ start: '', end: '' }), now)).toBe(false);
	});
});
