/**
 * A player's tournament history for the profile, built on the server so the browser makes one
 * request instead of one per group the player ever played in.
 */
import type { GameDto, TournamentDto, TournamentEndResultDto } from '@msvens/schack-se-sdk';
import {
	buildParticipations,
	groupSummaries,
	playedGroupIds,
	upcomingGroupIds,
	type PlayerTournaments
} from '$lib/player/participations';
import type { SsfRead } from '$lib/server/ssf/read';

/**
 * Group lookups in flight per request. The proxy allows 8 calls to SSF at a time for every visitor
 * together, so one cold profile with hundreds of groups must leave room for the rest, a live
 * group's polling above all.
 */
export const LOOKUPS_AT_ONCE = 4;

/** Null when the player's games can't be read; the profile has nothing to build on then. */
export async function playerTournaments(
	memberId: number,
	read: SsfRead
): Promise<PlayerTournaments | null> {
	const [games, entries] = await Promise.all([
		read<GameDto[]>(`/tournamentresults/game/memberid/${memberId}`),
		read<TournamentEndResultDto[]>(`/tournamentresults/table/memberid/${memberId}`)
	]);
	if (!games.data) return null;

	const played = playedGroupIds(games.data);
	const upcoming = entries.data ? upcomingGroupIds(entries.data, played) : [];
	const tournaments = await lookUp([...played, ...upcoming], read);
	const tournamentOf = (groupId: number) => tournaments.get(groupId);

	return {
		participations: buildParticipations(games.data, upcoming, memberId, tournamentOf),
		groups: groupSummaries(games.data, upcoming, tournamentOf)
	};
}

/** Each group's tournament, `LOOKUPS_AT_ONCE` at a time; groups SSF can't answer for are absent. */
async function lookUp(groupIds: number[], read: SsfRead): Promise<Map<number, TournamentDto>> {
	const found = new Map<number, TournamentDto>();
	let next = 0;
	const worker = async () => {
		while (next < groupIds.length) {
			const groupId = groupIds[next++];
			const answer = await read<TournamentDto>(`/tournament/group/id/${groupId}`);
			if (answer.data) found.set(groupId, answer.data);
		}
	};
	await Promise.all(Array.from({ length: Math.min(LOOKUPS_AT_ONCE, groupIds.length) }, worker));
	return found;
}
