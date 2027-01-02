# Project Context

**chess2**, the server-backed successor of **msvens chess** (`../chess`), the tournament portal for
Swedish chess at chess.msvens.com (calendar, live and historical results, player ratings, Elo
tooling). Copied from chess with its history; chess is in maintenance mode (critical fixes and SDK
bumps only, cherry-picked here), and features go to chess2. chess2 runs on its own beta subdomain,
not indexed, until it is at least as good everywhere, then takes over chess.msvens.com.

Client-rendered SPA on a SvelteKit Node server (adapter-node), reads the Svenska Schackförbundet API
via `@msvens/schack-se-sdk` (pinned to a git tag, not npm), served behind nginx in production. The
work here is moving the browser's aggregation onto that server, page by page.

# Commands

- Gate (run before committing): `pnpm check` # svelte-check + lint + test + build
- Dev server: `pnpm dev` — **port 3002**, so it runs beside the old chess (3001). Open it
  through the local nginx at http://localhost:8064 (`BETTER_AUTH_URL`): sign-in answers 404 on any
  other origin, :3002 included. A proxy in front must send the browser's `Host`.
- Build / run the built server: `pnpm build` · `pnpm start` (`PORT` picks the port)
- Type/component check: `pnpm check:svelte` · Lint: `pnpm lint` · Format: `pnpm format`
- Test: `pnpm test` (Vitest, jsdom) · watch: `pnpm test:watch`
- Live upstream contract tests: `pnpm test:integration` (excluded from `pnpm test`)
- Refresh org data: see `static/data/` below
- Database: `pnpm db:migrate` (apply migrations) · `pnpm db:generate --name <what>` (after a schema
  change) · `pnpm db:studio`. Dev needs a local Postgres: `createdb chess2`, copy `.env.example` to
  `.env`, then `pnpm db:migrate`. `pnpm build` and the server refuse to start without `DATABASE_URL`.

# Conventions

- **Svelte 5 runes** (`$state`, `$derived`, `$effect`) for reactivity (runes mode is forced on
  in `vite.config.ts`); context-provided runes classes for cross-page state (ports the React
  contexts: Theme, Language, Organizations, GlobalPlayerCache, GlobalTournamentCache,
  GroupResults, Player).
- **Stores hold state + actions only — no `$effect`, no timers** — so they can be unit-tested by
  instantiating them directly. The root layout owns the side effects. Export the `Symbol` key so
  tests can inject a controlled instance. Module-level singletons only where a single global
  truth is required (theme and language, which `app.html`'s pre-paint script also reads).
- **API layer** lives in `src/lib/api/` — `init.ts` configures the SDK's `baseUrl` to
  `/api/chess/v1`; `index.ts` re-exports the SDK. Import via the `$lib` alias. SDK methods
  return `ApiResponse<T>` (`{ data?, error?, status }`) and **never throw** — check
  `response.data` / `response.status`.
- **Rendering**: client-rendered — `ssr = false` / `prerender = false` in `src/routes/+layout.ts`,
  on `adapter-node`. Public pages fetch their data client-side (no server `load`), from the SSF
  proxy or from chess2's own endpoints. Server code lives under `$lib/server/` and is reached through
  `+server.ts` routes under `/api`, and through the `/admin` page's server load and form actions.
- **SDK first.** Before writing any SSF logic (dates, status, rating types, groups, results), look
  through the SDK's exports (`node_modules/@msvens/schack-se-sdk/dist/utils/*.d.ts`) and build on
  them. If something is missing, it is an SDK request, not app code.
- **Aggregation moves to the server, page by page** (the chess2 plan). Pattern:
  - an endpoint `src/routes/api/v1/<thing>/+server.ts`, thin;
  - the logic as a pure function in `$lib/server/<domain>/` that takes an `SsfRead`;
  - the store keeps its staged loading and calls `fetch('/api/v1/…')`.
  - Server code reaches SSF only through `readSsf` (`$lib/server/ssf/read.ts`), so everything shares
    the proxy's cache, limit and archive.
  - Shared row types and pure builders live in `$lib/<domain>/`, used by both sides.
  - First endpoint: `GET /api/v1/players/{id}/tournaments` (the profile's history rows plus a summary
    per group; `$lib/server/players/tournaments.ts`).
- **Shared UI: `@msvens/mellow-ui`** (pinned to a git tag). Buttons, links, the navbar and footer,
  fields, dropdowns, tabs, tables, notices, popovers and the theme store come from it. **Check its `COMPONENTS.md`
  (`node_modules/@msvens/mellow-ui/COMPONENTS.md`) before creating a UI component.** If one lacks
  something or is awkward, report it for a mellow-ui release instead of working around it here.
  Its components take every text as a prop: pass translations, never rely on their English
  defaults. `src/lib/components/ui/` holds only what mellow-ui doesn't have.
- **Styling**: Tailwind CSS v4 (via `@tailwindcss/vite`), stylesheet at `src/routes/layout.css`,
  which imports mellow-ui's `theme.css` (colour tokens such as `bg-surface`, `text-fg`, and the
  class-based `dark:` variant). **No dynamic class strings** — use explicit class maps for computed
  classes (Tailwind JIT can't see them otherwise). Icons: `svelte-hero-icons`.
- Use the `PageLayout` component instead of hand-rolled containers.
- All UI text goes through `$lib/translations.ts` — no inline `language === 'sv' ? … : …`.
- Routes in `src/routes/` stay thin; feature components under `src/lib/components/` grouped by
  role (`ui/`, `layout/`, then one directory per domain).
- A component is `Foo.svelte` + `Foo.svelte.test.ts`. It earns a folder when it grows several
  parts (`elo/Calculator/`), not merely a second file; split logic into a `.ts` sibling only when it
  has behaviour a rendered test cannot assert, and name it for what it is (`calendar.ts`),
  never `xxxLogic.ts`.
- Ported framework-agnostic tests keep their `__tests__/` layout.
- **No lint or type suppressions.** No `eslint-disable`, no `@ts-ignore` / `@ts-expect-error`.
  If a rule fires, fix the design — the rule is usually right, and when it isn't the honest move
  is to restructure rather than silence it.

# Domain rules

- Tournament status: derive via the SDK's `getTournamentStatus` — the API `state` field is
  unreliable (organizers rarely flip it, so finished events still report "registration").
- Prize categories: the encoding and player matching live in the SDK (`parsePrizeCategory`,
  `resolvePrizeMembers`). `$lib/results/prizeCategories.ts` holds presentation only —
  which types get a dropdown, their order, headings and labels.
- Club "active" status means the club's **most recent** district membership is active, not that
  any membership is — clubs keep their historical rows.

# The `/api` proxy is mandatory

SSF's CORS preflight grants no access, and the SDK sets `Content-Type: application/json` on
every request (including bodyless GETs), which forces one. Calling SSF directly from the browser
cannot work.

**SSF goes through the app's own caching proxy**, `src/routes/api/chess/v1/[...path]/+server.ts` with
the logic in `$lib/server/ssf/`, the same code in dev and prod (no Vite proxy for it). It serves every
visitor from one in-memory cache with a TTL per endpoint (`policy.ts`: finished tournaments long; a group's
results only 5 s until it ended more than 3 days ago, so live following stays as fresh as before —
never make that depend on SSF's unreliable status or dates alone), sends at most 8 calls to SSF at a time, serves the last good answer
while SSF fails, and answers `POST /player/list/` pair by pair from the same cache. Only the
endpoints the SDK emits are allowed through; add a new SDK endpoint to `policy.ts` or it 404s.
Answers carry `X-Cache: HIT | MISS | STALE | ARCHIVE`.

**Never normalise trailing slashes.** The SSF API is inconsistent: GET endpoints 404 _with_ a
trailing slash, its one POST (`/player/list/`) 404s _without_. The SDK emits the correct form per
endpoint, and the route exports `trailingSlash = 'ignore'` so SvelteKit passes it through untouched.
`src/lib/api/__tests__/upstream.integration.test.ts` guards SSF's side on a daily schedule;
`proxy.integration.test.ts` guards the route's.

**FIDE data is mfide under `/api/fide`.** mfide needs an API key, which production nginx adds;
the key must never reach the browser or this repo. `fide.ts` constructs `MfideService('/api/fide')`
without one, and the Vite proxy forwards `/api/fide` unchanged to https://chess.msvens.com
(override with `FIDE_PROXY_TARGET`), so dev needs no local mfide. Only the endpoints the app uses
are allowed through (health, player, search, history, top); anything else 404s.

**Stockholms Schackförbund data is under `/api/sthlm/v1`** → https://verktyg.stockholmsschack.se/api/v1
(Vite proxy in dev, nginx in prod, GET only). Currently `standings/jgp` and `standings/flickornas`,
the official JGP standings (current season only) read by `src/lib/api/sthlm.ts`.
No CORS headers upstream, so always go through the proxy. Same slash rule as SSF: it 404s _with_ a
trailing slash; `upstream.integration.test.ts` guards that too.

# Database

Postgres via Drizzle (`drizzle-orm/postgres-js`), for what must survive a restart: data refresh
times (`data_refresh`), site settings (`setting`), and the **tournament archive**. SSF data is
otherwise only cached in memory by the SSF proxy.

The archive (`archived_tournament` and `archived_group`, service `$lib/server/ssf/archive.ts`) keeps
tournaments that are safely over, so SSF is asked for each once, restarts included.

- **What goes in:** `isArchivable` in `policy.ts` decides. Every group must already have been
  finished 30 days ago, as the SDK's `getTournamentStatus({ tournament, group }, …)` judges it.
- **How it's used:** the proxy asks the archive before SSF on a memory miss (`X-Cache: ARCHIVE`).
- **What stays out:** results and standings are never archived, so live following is untouched.
- **Clearing:** `/admin` "clear tournament" deletes the stored copy too.
- **Failure:** best effort. A database error counts as "not archived".

Schema in `src/lib/server/db/schema.ts`; services beside it in
`$lib/server/` (`dataRefresh.ts`, `settings.ts`). Env vars are declared and validated in
`src/env.ts` and read from `$app/env/private`.

Migrations in `drizzle/migrations/` are generated, committed and never edited; they run as a deploy
step (`pnpm db:migrate`), never on server start. Service tests use an in-memory PGlite with the real
migrations: `vi.mock('$lib/server/db/client', () => import('$lib/server/testing/testDb'))`, and a
`// @vitest-environment node` first line (as every server test has).

# Sign-in and admin

better-auth with Google (`$lib/server/auth/`), sessions in Postgres. The only account that can do
anything signed in is the admin: the user linked to the Google account `ADMIN_GOOGLE_ID` (from the
environment, never stored). Who may reach what is the pure function `checkRequest` in
`$lib/server/auth/guard.ts` (tested in `guard.test.ts`); `hooks.server.ts` only applies it, and every
admin load and action also calls `requireAdmin`. Everything outside `/admin` stays public.

`/admin` shows the SSF cache (with clearing a tournament or player after a correction), the club data's
refresh times and the site theme. The theme (a mellow-ui theme, `$lib/siteThemes.ts`) is stored in
`setting`, held in memory, and written into `app.html`'s `%chess.ui-theme%` by `hooks.server.ts`, so
it is in place before first paint. Light/dark stays each visitor's choice in localStorage.

Sign-in only works on the origin in `BETTER_AUTH_URL`; a proxy in front must keep the port in `Host`
(nginx: `proxy_set_header Host $http_host;`), and production needs `ORIGIN`.

# `static/data/`

Club and district data is static JSON loaded once at startup, then queried synchronously.
`organizations-all.json` (~19 MB), `clubs-by-district.json` and `districts.json` are
**gitignored** — regenerated on deploy and daily. Its `fetchedAt` is shown under the club and
district lists (`DataUpdated`), and `scripts/fetch-organizations.js` records each run in
`data_refresh` when `DATABASE_URL` is set (best-effort). The geocode caches (`geocodes.json`,
`club-geocodes.json`) **are** tracked: they are expensive to rebuild.

`static/sitemap.xml` is **generated** by `scripts/generate-sitemap.ts` (in `prebuild`, best-effort)
and gitignored; what goes in is `src/lib/seo/sitemap.ts`.
`/robots.txt` is a route (`src/routes/robots.txt/`, rules in `$lib/seo/robots.ts`): `Disallow: /` unless
`SITE_INDEX=true`, so the beta never competes with chess.msvens.com in search. The public address (sitemap, QR
codes, print) stays the constant `SITE_URL` = chess.msvens.com on the beta too: chess2 takes that
address over at cutover, and until then the beta's codes lead to chess's same pages.

# Page titles

Every page sets its `<title>` and meta description through `PageHead`
(`$lib/components/layout/PageHead.svelte`), never a hand-written `<svelte:head><title>`. While a page
loads, its title names the section ("Resultat", "Spelare"), never "not found". `NotFound` adds
`noindex`, because a route whose id matches nothing (a missing player or tournament) still answers
200; only a path with no matching route gets a 404.

# Deployment

Production runs the built Node server (`pnpm start`) behind nginx. nginx serves `/data/` and
`/sitemap.xml` from disk (the daily org update rewrites them) and still terminates the
`/api/fide` and `/api/sthlm/v1` proxies; everything else, including `/api/chess/v1`, goes to the Node
server.
`/api/health` answers `{ ok: true }`. The live configuration is maintained outside this repo.

# Behavior Rules

- Ask before assuming when requirements are ambiguous
- Write minimum code to solve the stated problem — no preemptive abstraction
- Only modify files and functions directly involved in the current task
- Say "I'm not sure" when uncertain rather than confabulating

# Committing

1. Run `pnpm check` — abort and report if anything fails.
2. Review `git status` / diffs and propose a logical commit grouping (one commit if cohesive,
   split distinct workstreams).
3. Commit only when explicitly asked. No Claude attribution / `Co-Authored-By`. Push only when
   asked.

## SDK test-data corpus

The SDK ships a curated catalogue of **real** SSF tournaments and groups that illustrate specific
data shapes and anomalies — a blitz rating-chain event, a `0 - 0` double forfeit, `sex = 2`
(unrecorded), the senior 59-year-old boundary. Use it to find a real example to verify a feature
against, rather than hunting for one.

```ts
import { findCorpusEntries, getCorpusEntry } from '@msvens/schack-se-sdk/corpus';

findCorpusEntries({ tags: ['prize-senior'] }); // match ANY tag
findCorpusEntries({ anomaly: true }); // documented upstream weirdness
```

It's a catalogue of **ids and notes, not fixtures** — entries point at live data, so it gives you
targets to check by hand, not offline payloads. Every entry carries an `observed` date because
SSF data drifts. **Dev-only**: import from `@msvens/schack-se-sdk/corpus` directly, never via
`$lib/api`.
