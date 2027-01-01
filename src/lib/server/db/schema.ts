import { boolean, jsonb, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';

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
