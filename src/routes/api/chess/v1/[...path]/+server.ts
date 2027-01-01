import type { RequestHandler } from './$types';
import { ssfProxy } from '$lib/server/ssf';
import { PLAYER_LIST_PATH } from '$lib/server/ssf/policy';
import { parsePlayerPairs, type ProxyAnswer } from '$lib/server/ssf/proxy';

// SSF's GET endpoints 404 WITH a trailing slash and its one POST (/player/list/)
// 404s WITHOUT one. SvelteKit's default would redirect the POST to the slashless
// form, so the path must reach the proxy exactly as the SDK sent it.
export const trailingSlash = 'ignore';

const PREFIX = '/api/chess/v1';

export const GET: RequestHandler = async ({ url }) => {
	const answer = await ssfProxy.get(url.pathname.slice(PREFIX.length), url.search);
	return answer ? respond(answer) : notFound();
};

export const POST: RequestHandler = async ({ url, request }) => {
	if (url.pathname.slice(PREFIX.length) !== PLAYER_LIST_PATH) return notFound();
	const pairs = parsePlayerPairs(await request.json().catch(() => null));
	if (!pairs) return Response.json({ message: 'Expected [{ id, date }]' }, { status: 400 });
	return respond(await ssfProxy.playerList(pairs));
};

function respond(answer: ProxyAnswer): Response {
	return new Response(answer.body === '' ? null : answer.body, {
		status: answer.status === 0 ? 502 : answer.status,
		headers: {
			'content-type': answer.contentType,
			// Freshness is decided by the server cache alone, never by the browser.
			'cache-control': 'no-store',
			'x-cache': answer.cache
		}
	});
}

function notFound(): Response {
	return Response.json({ message: 'Not found' }, { status: 404 });
}
