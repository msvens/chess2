/**
 * The Postgres archive of tournaments that are safely over (`isArchivable` in `policy.ts`).
 *
 * The proxy asks it before SSF on a memory miss, so such a tournament is fetched from SSF once,
 * restarts and deploys included. SSF answers a group's lookup with its whole tournament (the same
 * JSON as the tournament's own lookup), so one stored copy answers both.
 *
 * Best effort: a database error is logged and counts as "not archived", so results never depend
 * on Postgres being up.
 */
import { eq } from 'drizzle-orm';
import type { TournamentDto } from '@msvens/schack-se-sdk';
import { db } from '$lib/server/db/client';
import { archivedGroup, archivedTournament } from '$lib/server/db/schema';
import { groupIdsOf } from './policy';
import type { TournamentArchive } from './proxy';

const TOURNAMENT_PATH = /^\/tournament\/tournament\/id\/(\d+)$/;
const GROUP_PATH = /^\/tournament\/group\/id\/(\d+)$/;

function logFailure(what: string, error: unknown): void {
	console.error(
		`archive ${what} failed: ${error instanceof Error ? error.message : String(error)}`
	);
}

export const tournamentArchive: TournamentArchive = {
	async find(path) {
		const tournamentId = path.match(TOURNAMENT_PATH)?.[1];
		const groupId = path.match(GROUP_PATH)?.[1];
		if (tournamentId === undefined && groupId === undefined) return null;
		try {
			const [row] =
				tournamentId !== undefined
					? await db
							.select({ data: archivedTournament.data })
							.from(archivedTournament)
							.where(eq(archivedTournament.id, Number(tournamentId)))
					: await db
							.select({ data: archivedTournament.data })
							.from(archivedGroup)
							.innerJoin(archivedTournament, eq(archivedGroup.tournamentId, archivedTournament.id))
							.where(eq(archivedGroup.groupId, Number(groupId)));
			return row ? JSON.stringify(row.data) : null;
		} catch (error) {
			logFailure(`find ${path}`, error);
			return null;
		}
	},

	async keep(tournament: TournamentDto) {
		const groups = groupIdsOf(tournament).map((groupId) => ({
			groupId,
			tournamentId: tournament.id
		}));
		try {
			await db.transaction(async (tx) => {
				await tx
					.insert(archivedTournament)
					.values({ id: tournament.id, data: tournament })
					.onConflictDoUpdate({
						target: archivedTournament.id,
						set: { data: tournament, fetchedAt: new Date() }
					});
				// Replace its groups: a group that moved between tournaments must follow.
				await tx.delete(archivedGroup).where(eq(archivedGroup.tournamentId, tournament.id));
				if (groups.length > 0) {
					await tx
						.insert(archivedGroup)
						.values(groups)
						.onConflictDoUpdate({
							target: archivedGroup.groupId,
							set: { tournamentId: tournament.id }
						});
				}
			});
		} catch (error) {
			logFailure(`keep ${tournament.id}`, error);
		}
	},

	async forget(tournamentId) {
		try {
			// Its groups go with it (on delete cascade).
			await db.delete(archivedTournament).where(eq(archivedTournament.id, tournamentId));
		} catch (error) {
			logFailure(`forget ${tournamentId}`, error);
		}
	}
};
