/**
 * The site's theme, chosen in /admin. Read from the database once and then held in memory, since
 * every page response needs it (hooks.server.ts writes it into the HTML before first paint).
 */
import { isSiteTheme, type SiteTheme } from '$lib/siteThemes';
import { getSetting, setSetting } from './settings';

const KEY = 'theme';

let current: SiteTheme | undefined;

/** The theme, or mellow-ui's default when none is set or the database can't be read. */
export async function siteTheme(): Promise<SiteTheme> {
	if (current) return current;
	try {
		const stored = await getSetting(KEY);
		current = isSiteTheme(stored) ? stored : 'mellow';
		return current;
	} catch (error) {
		// Not remembered, so the next request tries the database again.
		console.error('Could not read the site theme:', error);
		return 'mellow';
	}
}

export async function setSiteTheme(theme: SiteTheme): Promise<void> {
	await setSetting(KEY, theme);
	current = theme;
}
