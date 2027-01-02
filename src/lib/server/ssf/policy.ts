/**
 * Which SSF endpoints the proxy forwards, and how long each answer may be cached.
 *
 * The browser's SDK calls `/api/chess/v1/<path>`; `<path>` is matched here against
 * the endpoints the SDK emits. Anything else is refused, so the proxy can't be used
 * to reach (or fill the cache with) arbitrary upstream paths.
 *
 * Paths are matched exactly as sent — never normalise a trailing slash. SSF's GET
 * endpoints 404 with one and its one POST (`/player/list/`) 404s without.
 */
import {
	getTournamentStatus,
	type TournamentClassDto,
	type TournamentClassGroupDto,
	type TournamentDto
} from '@msvens/schack-se-sdk';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Every TTL in one place, so they are easy to tune. */
export const TTL = {
	finished: 6 * HOUR,
	upcoming: 15 * MINUTE,
	/** A tournament that is being played: its dates and groups rarely change mid-event. */
	ongoingTournament: MINUTE,
	/**
	 * Results of a group that is live, upcoming or recently ended. Short, because following a live
	 * round must stay as fresh as before the cache (the tab polls every 30 s): followers of one group
	 * still share one upstream call per 5 s, however many they are.
	 */
	liveResults: 5_000,
	/** Results count as settled (and get `finished`) only this long after the group's end date. */
	settledAfter: 3 * DAY,
	/**
	 * A tournament that ended over `archivedAfter` ago, and its results: corrections that late are
	 * rare, and the admin can clear it. In practice it stays until a restart or the byte cap drops it.
	 */
	archived: 30 * DAY,
	archivedAfter: 30 * DAY,
	/** Status could not be worked out. */
	unknown: 5 * MINUTE,
	/** A past month's rating doesn't change. */
	playerPastMonth: 30 * DAY,
	playerCurrentMonth: 6 * HOUR,
	ratingList: 6 * HOUR,
	organisation: DAY,
	/** Lists and searches that change as tournaments are added: coming, updated, searches, member results. */
	short: 5 * MINUTE,
	/** An unknown id (404) is remembered briefly, so repeated misses don't reach SSF. */
	notFound: 10 * MINUTE,
	/** How long past its TTL an answer may still be served while SSF is failing. */
	staleOnError: DAY
} as const;

export type Rule =
	/** The answer is a tournament: TTL by its status. */
	| { kind: 'tournament' }
	/** Results of one group: TTL by the status of that group's tournament. */
	| { kind: 'groupResults'; groupId: number }
	/** A player's details on a date: TTL by whether the date is in a past month. */
	| { kind: 'playerOnDate'; date: string }
	| { kind: 'fixed'; ttl: number };

const ID = '(\\d+)';
const DATE = '(\\d{4}-\\d{2}-\\d{2})';
const SEGMENT = '([^/]+)';

/** The GET endpoints, in the SDK's own spelling. */
const GET_RULES: [RegExp, (match: RegExpMatchArray) => Rule][] = [
	[re(`/player/${ID}/date/${DATE}`), (m) => ({ kind: 'playerOnDate', date: m[2] })],
	[re(`/player/fideid/${ID}/date/${DATE}`), (m) => ({ kind: 'playerOnDate', date: m[2] })],
	[re(`/player/fornamn/${SEGMENT}/efternamn/${SEGMENT}`), fixed(TTL.short)],

	[re(`/tournament/tournament/id/${ID}`), () => ({ kind: 'tournament' })],
	[re(`/tournament/group/id/${ID}`), () => ({ kind: 'tournament' })],
	[re(`/tournament/class/id/${ID}`), () => ({ kind: 'tournament' })],
	[re(`/tournament/group/search/${SEGMENT}`), fixed(TTL.short)],
	[re(`/tournament/group/coming(?:/${ID})?`), fixed(TTL.short)],
	[
		re(`/tournament/(?:tournament|group)/updated/${SEGMENT}/${SEGMENT}(?:/${ID})?`),
		fixed(TTL.short)
	],

	[
		re(`/tournamentresults/(?:team/)?(?:table|roundresults)/id/${ID}`),
		(m) => ({ kind: 'groupResults', groupId: Number(m[1]) })
	],
	[re(`/tournamentresults/table/memberid/${ID}`), fixed(TTL.short)],
	[re(`/tournamentresults/game/memberid/${ID}`), fixed(TTL.short)],
	[re(`/tournamentresults/team/roundresults/id/${ID}/memberid/${ID}`), fixed(TTL.short)],

	[
		re(
			`/ratinglist/(?:federation|district/${ID}|club/${ID})/date/${DATE}/ratingtype/${ID}/category/${ID}`
		),
		fixed(TTL.ratingList)
	],

	[re('/organisation/federation'), fixed(TTL.organisation)],
	[re('/organisation/districts'), fixed(TTL.organisation)],
	[re(`/organisation/district/clubs/${ID}`), fixed(TTL.organisation)],
	[re(`/organisation/club/${ID}`), fixed(TTL.organisation)],

	[re(`/tournamentteamregistration/tournament/${ID}/club/${ID}`), fixed(TTL.short)]
];

/** The one POST. The trailing slash is part of the endpoint. */
export const PLAYER_LIST_PATH = '/player/list/';

/** How a GET path is cached, or null when the proxy must refuse it. The query string is not part of `path`. */
export function ruleFor(path: string): Rule | null {
	for (const [pattern, toRule] of GET_RULES) {
		const match = path.match(pattern);
		if (match) return toRule(match);
	}
	return null;
}

type Status = 'upcoming' | 'ongoing' | 'finished' | 'unknown';

/** TTL for a tournament, given the status `getTournamentStatus` reports. */
export function statusTtl(status: Status): number {
	if (status === 'finished') return TTL.finished;
	if (status === 'upcoming') return TTL.upcoming;
	if (status === 'ongoing') return TTL.ongoingTournament;
	return TTL.unknown;
}

/**
 * TTL for a group's results (standings, round results). Long only once the group ended more than
 * `settledAfter` ago; anything else is treated as live. Deliberately not the status: SSF's dates are
 * entered by organisers, and a wrong end date (or a round played after it) would otherwise mark a
 * live group finished and freeze its live updates for hours. `ends` are the end dates known for the
 * group (its own, its tournament's); the latest counts, and none means live.
 */
export function resultsTtl(ends: (string | undefined)[], now: Date): number {
	const ago = endedAgo(ends, now);
	if (ago === null || ago <= TTL.settledAfter) return TTL.liveResults;
	return ago > TTL.archivedAfter ? TTL.archived : TTL.finished;
}

/** TTL for a tournament: by its status, and `archived` once it ended over `archivedAfter` ago. */
export function tournamentTtl(status: Status, end: string | undefined, now: Date): number {
	const ago = endedAgo([end], now);
	if (status === 'finished' && ago !== null && ago > TTL.archivedAfter) return TTL.archived;
	return statusTtl(status);
}

/** How long ago the latest of `ends` was over (ms), or null if none is a date. */
function endedAgo(ends: (string | undefined)[], now: Date): number | null {
	const times = ends
		.filter((end): end is string => !!end)
		.map((end) => Date.parse(end.slice(0, 10)))
		.filter((time) => !Number.isNaN(time));
	if (times.length === 0) return null;
	// The end date is a day: its results can still come in until that day is over.
	return now.getTime() - (Math.max(...times) + DAY);
}

/** Every group in a tournament, subclasses included. */
export function groupsOf(tournament: TournamentDto): TournamentClassGroupDto[] {
	const walk = (classes: TournamentClassDto[] | null | undefined): TournamentClassGroupDto[] =>
		(classes ?? []).flatMap((c) => [...(c.groups ?? []), ...walk(c.subClasses)]);
	return walk(tournament.rootClasses);
}

export function groupIdsOf(tournament: TournamentDto): number[] {
	return groupsOf(tournament).map((group) => group.id);
}

/**
 * Whether a tournament may go into the Postgres archive (`archive.ts`), where it stays until the
 * admin clears it, restarts included. Stricter than `tournamentTtl`, because a mistake here outlives
 * a restart: every group must already have been finished `archivedAfter` ago, as the SDK judges a
 * group (its own dates first, an end typed before its start repaired from the round dates). A
 * tournament's own dates alone miss a group played long after them.
 */
export function isArchivable(tournament: TournamentDto, now: Date): boolean {
	const then = new Date(now.getTime() - TTL.archivedAfter);
	const groups = groupsOf(tournament);
	if (groups.length === 0) return getTournamentStatus(tournament, then) === 'finished';
	return groups.every((group) => getTournamentStatus({ tournament, group }, then) === 'finished');
}

/**
 * A player's details on a date in a past month don't change (the rating list for
 * that month is published); in the current month (or a future date) they can.
 */
export function playerTtl(date: string, now: Date): number {
	const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
	return date.slice(0, 7) < currentMonth ? TTL.playerPastMonth : TTL.playerCurrentMonth;
}

function re(pattern: string): RegExp {
	return new RegExp(`^${pattern}$`);
}

function fixed(ttl: number): () => Rule {
	return () => ({ kind: 'fixed', ttl });
}
