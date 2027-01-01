import { json } from '@sveltejs/kit';

/** Liveness check for whatever watches the server in production. */
export function GET() {
	return json({ ok: true });
}
