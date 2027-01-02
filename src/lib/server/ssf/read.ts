/**
 * The one way server code reads SSF: through the proxy, so every lookup shares its cache,
 * concurrency limit, archive and log. Answers are parsed as the SDK's DTO types.
 */
import { ssfProxy } from './index';

export interface SsfAnswer<T> {
	status: number;
	/** Null unless SSF answered 200 with JSON. */
	data: T | null;
}

export type SsfRead = <T>(path: string) => Promise<SsfAnswer<T>>;

export const readSsf: SsfRead = async <T>(path: string) => {
	const answer = await ssfProxy.get(path);
	// Only endpoints in `policy.ts` are allowed: anything else is a bug here, not an SSF answer.
	if (!answer) throw new Error(`Not an SSF endpoint the proxy allows: ${path}`);
	if (answer.status !== 200) return { status: answer.status, data: null };
	try {
		return { status: 200, data: JSON.parse(answer.body) as T };
	} catch {
		return { status: 502, data: null };
	}
};
