// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/db/client', () => import('$lib/server/testing/testDb'));
const { resetDb } = await import('$lib/server/testing/testDb');
const { getSetting, setSetting } = await import('./settings');

beforeEach(resetDb);

describe('settings', () => {
	it('is undefined until set, then holds the latest value', async () => {
		expect(await getSetting('theme')).toBeUndefined();

		await setSetting('theme', 'soft');
		await setSetting('theme', 'crisp');

		expect(await getSetting<string>('theme')).toBe('crisp');
	});
});
