import { SITE_INDEX } from '$app/env/private';
import { robotsTxt } from '$lib/seo/robots';

export function GET() {
	return new Response(robotsTxt(SITE_INDEX), {
		headers: { 'Content-Type': 'text/plain; charset=utf-8' }
	});
}
