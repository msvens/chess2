/** The mellow-ui themes the admin can give the whole site. `mellow` is mellow-ui's default. */
export const SITE_THEMES = ['mellow', 'crisp', 'soft', 'brutal'] as const;
export type SiteTheme = (typeof SITE_THEMES)[number];

export function isSiteTheme(value: unknown): value is SiteTheme {
	return SITE_THEMES.some((theme) => theme === value);
}
