import {
	boolean,
	index,
	integer,
	jsonb,
	pgTable,
	serial,
	text,
	timestamp
} from 'drizzle-orm/pg-core';
import type { TournamentDto } from '@msvens/schack-se-sdk';

export * from './auth-schema';

/**
 * Each run of a data refresh (e.g. the daily club and district download), so the site can say how
 * fresh its data is. Holds counts, never the data itself.
 */
export const dataRefresh = pgTable('data_refresh', {
	id: serial('id').primaryKey(),
	/** What was refreshed, e.g. 'organizations'. */
	source: text('source').notNull(),
	refreshedAt: timestamp('refreshed_at', { withTimezone: true }).notNull().defaultNow(),
	ok: boolean('ok').notNull(),
	/** Counts and similar, e.g. { districts: 30, clubs: 14466 }. */
	details: jsonb('details').$type<Record<string, unknown>>()
});

/** Site-wide settings, one row per key, changed from the admin pages. */
export const setting = pgTable('setting', {
	key: text('key').primaryKey(),
	value: jsonb('value').notNull(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
});

/**
 * SSF tournaments that are safely over (`isArchivable` in `$lib/server/ssf/policy.ts`), kept so SSF
 * is asked for each once, restarts and deploys included. A copy of SSF's answer, never edited: the
 * admin's "clear tournament" deletes the row, and the next lookup asks SSF again.
 */
export const archivedTournament = pgTable('archived_tournament', {
	/** SSF's tournament id. */
	id: integer('id').primaryKey(),
	data: jsonb('data').$type<TournamentDto>().notNull(),
	fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow()
});

/** Which archived tournament each group belongs to, since most lookups come by group id. */
export const archivedGroup = pgTable(
	'archived_group',
	{
		groupId: integer('group_id').primaryKey(),
		tournamentId: integer('tournament_id')
			.notNull()
			.references(() => archivedTournament.id, { onDelete: 'cascade' })
	},
	(table) => [index('archived_group_tournament_idx').on(table.tournamentId)]
);
