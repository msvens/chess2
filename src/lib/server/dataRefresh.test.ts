// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/db/client', () => import('$lib/server/testing/testDb'));
const { resetDb } = await import('$lib/server/testing/testDb');
const { latestRefresh, recordRefresh } = await import('./dataRefresh');

beforeEach(resetDb);

describe('data refresh', () => {
	it('has nothing before the first run', async () => {
		expect(await latestRefresh('organizations')).toEqual({ last: null, lastOk: null });
	});

	it('tells the last run apart from the last successful one', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-30T06:00:00Z'));
		await recordRefresh('organizations', true, { clubs: 14466 });
		vi.setSystemTime(new Date('2026-12-31T06:00:00Z'));
		await recordRefresh('organizations', false, { error: 'HTTP 503' });
		vi.useRealTimers();

		const { last, lastOk } = await latestRefresh('organizations');

		expect(last?.ok).toBe(false);
		expect(lastOk?.details).toEqual({ clubs: 14466 });
		expect(lastOk!.refreshedAt < last!.refreshedAt).toBe(true);
	});
});
