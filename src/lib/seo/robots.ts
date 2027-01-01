import { SITE_URL } from './sitemap';

/**
 * robots.txt. Only the site search engines are meant to find (chess.msvens.com) lets
 * them in; a beta beside it disallows everything, so it never competes with the real
 * site in search results.
 */
export function robotsTxt(index: boolean): string {
	if (!index) return ['User-agent: *', 'Disallow: /', ''].join('\n');
	return [
		'User-agent: meta-externalagent',
		'Disallow: /',
		'',
		'User-agent: Bytespider',
		'Disallow: /',
		'',
		'User-agent: *',
		'Allow: /',
		'',
		`Sitemap: ${SITE_URL}/sitemap.xml`,
		''
	].join('\n');
}
