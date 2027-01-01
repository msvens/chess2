import { error, redirect, type Handle } from '@sveltejs/kit';
import { sequence } from '@sveltejs/kit/hooks';
import { authHandle } from '$lib/server/auth';
import { checkRequest } from '$lib/server/auth/guard';
import { siteTheme } from '$lib/server/siteTheme';

/** Applies the rules in guard.ts; the rules themselves live (and are tested) there. */
const guardHandle: Handle = async ({ event, resolve }) => {
	const verdict = checkRequest({
		method: event.request.method,
		path: event.url.pathname,
		origin: event.request.headers.get('origin'),
		ownOrigin: event.url.origin,
		signedIn: !!event.locals.user,
		isAdmin: event.locals.isAdmin
	});
	if (!verdict.allow) {
		if ('redirect' in verdict) redirect(303, verdict.redirect);
		error(verdict.status, verdict.message);
	}
	const response = await resolve(event);
	if (verdict.noStore) response.headers.set('cache-control', 'private, no-store');
	return response;
};

/**
 * Writes the site theme into the page's <html> (app.html's `%chess.ui-theme%`), so it is there
 * before first paint. The pages render in the browser, but their HTML shell passes through here.
 */
const themeHandle: Handle = async ({ event, resolve }) => {
	const theme = await siteTheme();
	return resolve(event, {
		transformPageChunk: ({ html }) => html.replace('%chess.ui-theme%', theme)
	});
};

// The session (which also serves /api/auth/*), then the rules that use it, then the theme.
export const handle = sequence(authHandle, guardHandle, themeHandle);
