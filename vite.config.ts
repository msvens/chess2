import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { svelteTesting } from '@testing-library/svelte/vite';
import { fileURLToPath } from 'node:url';

// Upstreams. The app always talks to same-origin /api/* and never needs CORS.
//
// SSF (/api/chess/v1) is not proxied here: the app's own server route
// (src/routes/api/chess/v1) answers it, caching in front of SSF, in dev and in
// production alike. A proxy here would run before SvelteKit and bypass it.
//
// The two below are owned by nginx in production; in dev the Vite proxy stands
// in for it.
// Stockholms Schackförbund (standings etc.). No CORS headers upstream, so it is
// proxied the same way; it also 404s on a trailing slash, so no normalisation.
const STHLM_API = 'https://verktyg.stockholmsschack.se';
const STHLM_API_PREFIX = '/api/v1';
// FIDE data comes from mfide, which needs an API key. Production nginx adds it
// under /api/fide, so dev forwards there too: a fresh clone runs without a
// local mfide and the key never enters this repo. To test against a local
// stack instead, set FIDE_PROXY_TARGET (e.g. http://localhost:8061).
const FIDE_PROXY_TARGET = process.env.FIDE_PROXY_TARGET ?? 'https://chess.msvens.com';

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			// A Node server (`pnpm start`). Pages still render in the browser only
			// (`ssr = false` in the root layout); the server serves the shell and /api.
			adapter: adapter(),
			experimental: {
				// Env vars are declared in src/env.ts and imported from $app/env/private, so
				// their types don't depend on the local .env or shell.
				explicitEnvironmentVariables: true
			}
		}),
		// Renders Svelte components into jsdom for @testing-library/svelte tests
		// (resolve.conditions tweak + auto-cleanup between tests). Test-only.
		svelteTesting()
	],
	server: {
		// Same port the Next app used, for both `next dev` and `next start`, so the
		// dev URL, nginx upstream and every bookmark stay unchanged.
		port: 3001,
		strictPort: true,
		watch: {
			// `pnpm build` (part of `pnpm check`) rewrites build/index.html, and a
			// running dev server takes a changed .html file for a source change and
			// reloads the page. The production output is never source, so ignore
			// exactly this folder — anchored, so a `build/` elsewhere still reloads.
			ignored: [`${fileURLToPath(new URL('./build', import.meta.url))}/**`]
		},
		proxy: {
			// IMPORTANT: the rewrite substitutes the prefix and nothing else. Do not
			// add slash normalisation here or in nginx: the Stockholm API 404s WITH a
			// trailing slash, as SSF's GET endpoints do.
			'/api/sthlm/v1': {
				target: STHLM_API,
				changeOrigin: true,
				rewrite: (path) => path.replace(/^\/api\/sthlm\/v1/, STHLM_API_PREFIX)
			},
			// No rewrite: the target's nginx owns /api/fide and maps it onto mfide.
			'/api/fide': {
				target: FIDE_PROXY_TARGET,
				changeOrigin: true
			}
		}
	},
	test: {
		environment: 'jsdom',
		setupFiles: ['src/setupTests.ts'],
		include: ['src/**/*.{test,spec}.{js,ts}']
	}
});
