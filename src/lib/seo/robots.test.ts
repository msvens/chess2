import { describe, expect, it } from 'vitest';
import { robotsTxt } from './robots';

describe('robotsTxt', () => {
	it('shuts every crawler out unless the site is to be indexed', () => {
		expect(robotsTxt({ siteUrl: 'https://beta.example', index: false })).toBe(
			'User-agent: *\nDisallow: /\n'
		);
	});

	it('lets crawlers in, bar the AI scrapers, and names the sitemap when indexed', () => {
		const txt = robotsTxt({ siteUrl: 'https://site.example/', index: true });
		expect(txt).toContain('User-agent: meta-externalagent\nDisallow: /');
		expect(txt).toContain('User-agent: Bytespider\nDisallow: /');
		expect(txt).toContain('User-agent: *\nAllow: /');
		expect(txt).toContain('Sitemap: https://site.example/sitemap.xml\n');
	});
});
