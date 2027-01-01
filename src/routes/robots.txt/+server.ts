import { SITE_INDEX, SITE_URL } from '$app/env/private';
import { robotsTxt } from '$lib/seo/robots';

export function GET() {
	return new Response(robotsTxt({ siteUrl: SITE_URL, index: SITE_INDEX }), {
		headers: { 'Content-Type': 'text/plain; charset=utf-8' }
	});
}
