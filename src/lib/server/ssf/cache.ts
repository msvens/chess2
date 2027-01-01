/**
 * An in-memory cache of upstream answers, shared by every visitor.
 *
 * - Bounded by size: when the entries' bodies exceed `maxBytes`, the least
 *   recently used go first.
 * - Each entry is fresh until `expires`, then kept (for serving while upstream
 *   fails) until `staleUntil`, then dropped.
 * - Concurrent misses for the same key share one load (`load`), so a burst of
 *   identical requests reaches upstream once.
 *
 * Lost on restart, by design: refilling it costs a cold minute.
 */

export interface Entry {
	status: number;
	contentType: string;
	body: string;
	expires: number;
	staleUntil: number;
}

export interface CacheStats {
	entries: number;
	bytes: number;
}

export class AnswerCache {
	// A Map keeps insertion order: re-inserting on every read keeps the least
	// recently used first, which is the one to evict.
	#entries = new Map<string, Entry>();
	#inFlight = new Map<string, Promise<Entry>>();
	#bytes = 0;

	constructor(
		private readonly maxBytes: number,
		private readonly now: () => number
	) {}

	/** The entry if it is still fresh. */
	fresh(key: string): Entry | undefined {
		const entry = this.#touch(key);
		return entry && entry.expires > this.now() ? entry : undefined;
	}

	/** The entry even if it has expired, as long as it may still be served while upstream fails. */
	stale(key: string): Entry | undefined {
		return this.#touch(key);
	}

	set(key: string, entry: Entry): void {
		this.#remove(key);
		const size = sizeOf(key, entry);
		if (size > this.maxBytes) return;
		this.#entries.set(key, entry);
		this.#bytes += size;
		for (const [oldest] of this.#entries) {
			if (this.#bytes <= this.maxBytes) break;
			this.#remove(oldest);
		}
	}

	/**
	 * Run `loader` for `key` unless a load for it is already running, in which case
	 * share that one. The loader decides whether to `set` its result.
	 */
	load(key: string, loader: () => Promise<Entry>): Promise<Entry> {
		const running = this.#inFlight.get(key);
		if (running) return running;
		const promise = loader().finally(() => this.#inFlight.delete(key));
		this.#inFlight.set(key, promise);
		return promise;
	}

	isLoading(key: string): boolean {
		return this.#inFlight.has(key);
	}

	/** Drop every entry `matches` picks (every entry, without one). Returns how many went. */
	clear(matches: (key: string, entry: Entry) => boolean = () => true): number {
		let dropped = 0;
		for (const [key, entry] of [...this.#entries]) {
			if (matches(key, entry)) {
				this.#remove(key);
				dropped++;
			}
		}
		return dropped;
	}

	stats(): CacheStats {
		return { entries: this.#entries.size, bytes: this.#bytes };
	}

	#touch(key: string): Entry | undefined {
		const entry = this.#entries.get(key);
		if (!entry) return undefined;
		if (entry.staleUntil <= this.now()) {
			this.#remove(key);
			return undefined;
		}
		this.#entries.delete(key);
		this.#entries.set(key, entry);
		return entry;
	}

	#remove(key: string): void {
		const entry = this.#entries.get(key);
		if (!entry) return;
		this.#entries.delete(key);
		this.#bytes -= sizeOf(key, entry);
	}
}

/** Approximate memory held by an entry: JS strings are UTF-16, two bytes a character. */
function sizeOf(key: string, entry: Entry): number {
	return 2 * (key.length + entry.body.length + entry.contentType.length);
}
