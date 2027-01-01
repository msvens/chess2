// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { AnswerCache, type Entry } from './cache';

function entry(body: string, expires: number, staleUntil = expires + 1000): Entry {
	return { status: 200, contentType: 'application/json', body, expires, staleUntil };
}

describe('AnswerCache', () => {
	it('serves an entry fresh until it expires, then only as stale until staleUntil', () => {
		let now = 0;
		const cache = new AnswerCache(1_000_000, () => now);
		cache.set('/a', entry('1', 100, 200));

		expect(cache.fresh('/a')?.body).toBe('1');
		now = 150;
		expect(cache.fresh('/a')).toBeUndefined();
		expect(cache.stale('/a')?.body).toBe('1');
		now = 200;
		expect(cache.stale('/a')).toBeUndefined();
		expect(cache.stats().entries).toBe(0);
	});

	it('evicts the least recently used entry when over the byte cap', () => {
		// Two bytes a character: (key 2 + body 10 + content type 16) × 2 = 56 bytes an entry.
		const cache = new AnswerCache(120, () => 0);
		cache.set('/a', entry('aaaaaaaaaa', 10));
		cache.set('/b', entry('bbbbbbbbbb', 10));
		cache.fresh('/a'); // /a is now the most recently used
		cache.set('/c', entry('cccccccccc', 10));

		expect(cache.fresh('/a')).toBeDefined();
		expect(cache.fresh('/b')).toBeUndefined();
		expect(cache.fresh('/c')).toBeDefined();
		expect(cache.stats().bytes).toBeLessThanOrEqual(120);
	});

	it('shares one load between concurrent callers of the same key', async () => {
		const cache = new AnswerCache(1_000_000, () => 0);
		let calls = 0;
		const loader = async () => {
			calls++;
			await Promise.resolve();
			return entry('x', 10);
		};
		const [first, second] = await Promise.all([cache.load('/a', loader), cache.load('/a', loader)]);

		expect(calls).toBe(1);
		expect(first).toBe(second);
		expect(cache.isLoading('/a')).toBe(false);
	});

	it('clears the entries a predicate picks', () => {
		const cache = new AnswerCache(1_000_000, () => 0);
		cache.set('/tournament/tournament/id/1', entry('t', 10));
		cache.set('/player/1/date/2026-12-01', entry('p', 10));

		expect(cache.clear((key) => key.startsWith('/tournament/'))).toBe(1);
		expect(cache.stats().entries).toBe(1);
	});
});
