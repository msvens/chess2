import { and, desc, eq } from 'drizzle-orm';
import { db } from './db/client';
import { dataRefresh } from './db/schema';

export type RefreshSource = 'organizations';

export interface Refresh {
	refreshedAt: Date;
	ok: boolean;
	details: Record<string, unknown> | null;
}

/** Note one run of a refresh. `scripts/fetch-organizations.js` writes the same row for its runs. */
export async function recordRefresh(
	source: RefreshSource,
	ok: boolean,
	details?: Record<string, unknown>
): Promise<void> {
	await db.insert(dataRefresh).values({ source, ok, details });
}

/** The latest run, and the latest that succeeded (they differ when the last run failed). */
export async function latestRefresh(
	source: RefreshSource
): Promise<{ last: Refresh | null; lastOk: Refresh | null }> {
	const columns = {
		refreshedAt: dataRefresh.refreshedAt,
		ok: dataRefresh.ok,
		details: dataRefresh.details
	};
	const newestFirst = desc(dataRefresh.refreshedAt);
	const [last] = await db
		.select(columns)
		.from(dataRefresh)
		.where(eq(dataRefresh.source, source))
		.orderBy(newestFirst)
		.limit(1);
	const [lastOk] = await db
		.select(columns)
		.from(dataRefresh)
		.where(and(eq(dataRefresh.source, source), eq(dataRefresh.ok, true)))
		.orderBy(newestFirst)
		.limit(1);
	return { last: last ?? null, lastOk: lastOk ?? null };
}
