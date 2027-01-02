import { fail } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/auth/require';
import { latestRefresh } from '$lib/server/dataRefresh';
import { ssfProxy } from '$lib/server/ssf';
import { setSiteTheme, siteTheme } from '$lib/server/siteTheme';
import { isSiteTheme } from '$lib/siteThemes';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	const user = requireAdmin(event);
	return {
		email: user.email,
		cache: ssfProxy.stats(),
		organizations: await latestRefresh('organizations'),
		theme: await siteTheme()
	};
};

/** The id in a clear form, or null when it isn't a positive whole number. */
async function idFrom(request: Request): Promise<number | null> {
	const value = Number((await request.formData()).get('id'));
	return Number.isInteger(value) && value > 0 ? value : null;
}

export const actions: Actions = {
	clearTournament: async (event) => {
		requireAdmin(event);
		const id = await idFrom(event.request);
		if (id === null) return fail(400, { badId: 'tournament' as const });
		return { cleared: await ssfProxy.clearTournament(id) };
	},
	clearPlayer: async (event) => {
		requireAdmin(event);
		const id = await idFrom(event.request);
		if (id === null) return fail(400, { badId: 'player' as const });
		return { cleared: ssfProxy.clearPlayer(id) };
	},
	clearAll: async (event) => {
		requireAdmin(event);
		return { cleared: ssfProxy.clearAll() };
	},
	theme: async (event) => {
		requireAdmin(event);
		const theme = (await event.request.formData()).get('theme');
		if (!isSiteTheme(theme)) return fail(400, { badTheme: true });
		await setSiteTheme(theme);
		return { themeSaved: true };
	}
};
