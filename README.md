# chess2

The server-backed successor of [msvens chess](https://github.com/msvens/chess), the tournament portal
for Swedish chess at [chess.msvens.com](https://chess.msvens.com): tournament calendar, live and
historical results, player ratings and Elo tooling. chess2 moves the work the browser does today
(aggregating a player's tournaments, the club data) onto its own server. It runs beside chess on a
beta address until it is at least as good everywhere, then takes over chess.msvens.com.

Client-rendered SvelteKit app on a Node server (Svelte 5 + Tailwind CSS 4 + TypeScript), reading the Svenska
Schackförbundet API through [`@msvens/schack-se-sdk`](https://github.com/msvens/schack-se-sdk).

## Development

```bash
pnpm install
createdb chess2 && cp .env.example .env && pnpm db:migrate   # local Postgres, once
pnpm data:clubs   # club and district data, needed before the first `pnpm dev`
pnpm dev          # port 3002
```

Open the app at the origin in `.env`'s `BETTER_AUTH_URL` (http://localhost:8064 in the example, a local
nginx in front of port 3002): sign-in answers 404 on any other origin, the dev server's own
http://localhost:3002 included. A proxy in front must pass the browser's `Host`
(`proxy_set_header Host $http_host;`).

The club and district data (`organizations-all.json`, `clubs-by-district.json`,
`districts.json` in `static/data/`) is downloaded, not tracked, and `pnpm dev` won't start
without it. The geocode files beside it are tracked, since they are slow to rebuild. See
[`scripts/README.md`](scripts/README.md).

The app's own server answers `/api/chess/v1`, a caching proxy in front of the SSF API, in dev and
production alike. A proxy is required: SSF's CORS preflight grants no access, and the SDK forces one on
every request. The dev server proxies `/api/sthlm/v1` to the Stockholms Schackförbund API
(https://verktyg.stockholmsschack.se/api/v1, e.g. `standings/jgp`), which sends no CORS headers.

FIDE data comes from [mfide](https://github.com/msvens/mfide), which needs an API key. Production
nginx serves it under `/api/fide` and adds the key, so the dev server forwards `/api/fide` to
https://chess.msvens.com and no key or local mfide is needed. To use a local stack instead, set
`FIDE_PROXY_TARGET` (e.g. `FIDE_PROXY_TARGET=http://localhost:8061 pnpm dev`).

The SDK is pinned to a git tag in `package.json`. After bumping it, restart the dev server with
`pnpm dev --force`: a running server keeps serving the version it pre-bundled.

```bash
pnpm check              # svelte-check + lint + test + build — the gate before committing
pnpm test               # Vitest (jsdom)
pnpm test:integration   # live contract tests against the SSF API, not part of `pnpm test`
pnpm build              # Node server in build/, run it with `pnpm start`
```

`/robots.txt` is a route. It shuts search engines out unless `SITE_INDEX=true`, so a beta never
competes with chess.msvens.com in search; with it, it points them to `$SITE_URL/sitemap.xml`, which
the build generates
(`pnpm generate:sitemap`, run by `prebuild`): the fixed pages, districts, active clubs and the
groups of ongoing, upcoming and recently updated tournaments. It is not tracked. The script can
also run on its own (`pnpm generate:sitemap --out <path>`), e.g. daily on the server. If SSF
does not answer, it leaves the tournaments out rather than failing the build.

## License

[MIT](LICENSE)
