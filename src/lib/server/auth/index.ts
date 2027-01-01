import type { Handle } from '@sveltejs/kit';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { svelteKitHandler, sveltekitCookies } from 'better-auth/svelte-kit';
import { building } from '$app/env';
import {
	BETTER_AUTH_SECRET,
	BETTER_AUTH_URL,
	GOOGLE_CLIENT_ID,
	GOOGLE_CLIENT_SECRET
} from '$app/env/private';
import { getRequestEvent } from '$app/server';
import { db } from '$lib/server/db/client';
import * as schema from '$lib/server/db/schema';
import { isAdminUser } from './admin';

/**
 * Sign-in with Google, for the admin (see admin.ts). Users, sessions and linked accounts live in
 * Postgres, as in msvens/top-athletes, so guest accounts can use the same tables later.
 */
export const auth = betterAuth({
	baseURL: BETTER_AUTH_URL,
	secret: BETTER_AUTH_SECRET,
	telemetry: { enabled: false },
	database: drizzleAdapter(db, { provider: 'pg', schema }),
	socialProviders: {
		google: {
			clientId: GOOGLE_CLIENT_ID,
			clientSecret: GOOGLE_CLIENT_SECRET,
			prompt: 'select_account',
			// Name and email only (openid, email, profile), never scopes granted to this client before.
			includeGrantedScopes: false
		}
	},
	// Names and emails come from Google only.
	disabledPaths: ['/update-user', '/change-email'],
	advanced: {
		// nginx sets X-Real-IP to the connecting address, replacing anything the client sent;
		// X-Forwarded-For can carry client-supplied values.
		ipAddress: { ipAddressHeaders: ['x-real-ip'] }
	},
	// Lets sign-in/sign-out from server code set their cookies; must be last.
	plugins: [sveltekitCookies(getRequestEvent)]
});

/** Serves /api/auth/* and puts the current user (if any) on `locals`. */
export const authHandle: Handle = async ({ event, resolve }) => {
	const session = building ? null : await auth.api.getSession({ headers: event.request.headers });
	event.locals.user = session?.user ?? null;
	event.locals.session = session?.session ?? null;
	event.locals.isAdmin = session ? await isAdminUser(session.user.id) : false;
	return svelteKitHandler({ event, resolve, auth, building });
};
