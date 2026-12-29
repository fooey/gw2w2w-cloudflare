# service-api — Agent Instructions

Rules specific to `apps/service-api`. The root [AGENTS.md](../../AGENTS.md) covers monorepo-wide conventions — don't repeat those here.

## Route Conventions

- Every route handler must have a `describeRoute()` middleware with `summary`, `tags`, and `responses`
- Every **JSON** `200` response in `describeRoute` must include a `content` block using `resolver()` from `hono-openapi` so the OpenAPI spec and Scalar UI show the full response schema. Exceptions: SSE endpoints (`/wvw/stream`) and custom WvW endpoints that return complex paginated payloads without a Zod schema yet (`/wvw/events`, `/wvw/guilds`) — these only need a `description` until their schemas are converted.
- Use `validator()` from `hono-openapi` for parameter/query validation — not `zValidator` from `@hono/zod-validator`
- Prefer `cachedJson(c, ttl, data, options)` (from `#lib/http-cache`) over bare `c.json()` for cacheable GET endpoints — unannotated responses default to `Cache-Control: no-store` so Cloudflare Workers Cache never applies heuristic caching accidentally
- Route files export a Hono router instance; index files compose them with `.route()`

## Schema Conventions

GW2-proxied resource schemas in `src/lib/resources/` and `src/lib/types/` use **Zod-first schemas** — no plain TypeScript interfaces.

- Define types as `z.object()` schemas exported as `const MyThingSchema = z.object({ ... })`
- Export the TypeScript type as `export type MyThing = z.infer<typeof MyThingSchema>` — the schema is the single source of truth
- Import the schema into the corresponding route file and pass it to `resolver()` in the `describeRoute` response
- Add `.describe()` to all fields where the semantics are non-obvious: numeric ranges, ISO 8601 timestamps, GW2-specific IDs, null/absent distinctions, CDN URLs, etc.
- Use the `wvwMatchTeams` generic helper in `src/lib/resources/wvw/matches.ts` when you need `{ red: T, blue: T, green: T }` — do not repeat the pattern inline
- The `resolver()` import comes from `hono-openapi` (not the non-existent `hono-openapi/zod` subpath)
- Custom WvW response types (`EventLogResponse`, `GuildActivityResponse`, `WvWMatchTeams<T>`) are plain interfaces — convert them to Zod schemas when adding `resolver()` to those routes

## OpenAPI Maintenance

- `routes/openapi.ts` owns the `OPENAPI_TAGS` array and the `/doc` + `/scalar` endpoints
- When adding a new route group, add a corresponding tag entry to `OPENAPI_TAGS`
- Tag descriptions must indicate the data source: "Proxied from GW2 API (v2/...)" or "Custom. ..."
- `createOpenAPIRoutes(app)` must be mounted **after** all other routes so the spec is complete

## Durable Object Patterns (MatchupPoller)

- **Error recovery is critical.** An unhandled exception in `alarm()` kills the poll loop permanently — the DO has no external supervisor to restart it. Every code path must be wrapped in try/catch and must never rethrow.
- **Alarm-first scheduling:** Reschedule the alarm at the **start** of `alarm()` before doing work — this ensures the loop continues even if execution is killed
- **Constructor guard:** Use `blockConcurrencyWhile()` in the constructor; check `getAlarm()` before setting a new one to avoid duplicates
- **SSE subscribers:** Stored in a `Map<string, Subscriber>` keyed by UUID; clean up via `request.signal.addEventListener('abort', ...)`
- **Write timeouts:** Fanout to SSE writers must use a timeout to prevent stalled connections from blocking the poll loop
- **Cold start:** Rebuild in-memory state from D1 inside `blockConcurrencyWhile` before the first alarm fires
- **Rate limit backoff:** On 429 from the GW2 API, adjust the next alarm using `retryAfterMs` instead of the normal interval

## Caching

- **Native Workers Cache** caches GET/HEAD responses in front of the Worker (including Service Binding calls) with automatic tiered caching, request collapsing, and per-version isolation
- **Opt-in `Cache-Control`**: Top-level middleware defaults unannotated responses to `Cache-Control: no-store` (preventing RFC 9111 2h/3m heuristic caching) and ensures `Vary: Origin` is present without mutating immutable responses; SSE streams must emit `Cache-Control: no-store` (`no-cache` is not a bypass)
- **Patch-cycle and guild tags**: Pass `{ tags: [STATIC_CACHE_TAG] }` to `cachedJson()` on build-invalidated routes so `buildWatcher` purges them via `ctx.cache.purge()`, and `{ tags: [guildCacheTag(guild.id)] }` on guild routes so `ServiceApiWorker.purgeGuild()` can purge a single guild on demand
- **Request coalescing:** `InflightLoads` (`src/lib/resources/inflight.ts`) deduplicates concurrent misses per isolate for KV, R2 object, and texture loads, keeping the starting request alive with `waitUntil` and falling back if that request ends early
- **Non-fatal cache writes:** Transient KV/R2 `put()` failures are logged and swallowed so freshly fetched data is still returned rather than 500ing
- **Stale fallback:** On upstream 429, `withObjectCache` returns stale R2 data if available rather than failing

## Entry Point (`index.ts`)

- The default export is `ServiceApiWorker extends WorkerEntrypoint<CloudflareEnv>` (delegating `fetch` and `scheduled`, and exposing private `purgeGuild(guildId, guildName?)` RPC for `gw2w2w` without a public purge HTTP route); `app` is also named-exported for tests
- The Durable Object class must be re-exported: `export { MatchupPoller }` (declared as `exports.MatchupPoller` in `cloudflare.config.ts`)
- Export `ServiceApiAppType = typeof app` for RPC-style type safety in the frontend
- The `scheduled` handler must call `checkBuildId()` for cache invalidation and ping the DO to keep the alarm loop alive

## Secrets

- **Declare every secret in `cloudflare.config.ts` with `bindings.secret()`** (currently `GW2_API_KEY`, `GW2_PROXY_SHARED_KEY`). Unlike `wrangler dev`, `cf dev` only passes `.dev.vars` entries that the config declares — an undeclared one is silently absent, and `apiFetch` then fails with "… must be set in environment variables".
- Local values live in `.dev.vars`; production values are set with `cf workers secrets update <NAME> --worker service-api`. Declaring a secret never uploads a value: `cf deploy` keeps the Worker's existing secrets.

## Build Watcher Cron

- Runs every 15 minutes via a Cron Trigger (`triggers` in `cloudflare.config.ts`)
- Compares GW2 API `/v2/build` against the stored build ID in KV
- On mismatch: deletes stale R2 keys in `STATIC_CACHE_KEYS`, purges `Cache-Tag: gw2-static` from Workers Cache via `purgeStaticCache(ctx.cache)`, persists the new build ID to KV only if the purge succeeded (so failed purges retry on the next cron), and triggers `warmStaticCaches()`

## GW2 API Endpoints Used

- `GET /v2/build` — [docs](https://wiki.guildwars2.com/wiki/API:2/build) — polled every 15 minutes by the build-watcher cron (`src/cron/buildWatcher.ts`) for cache invalidation
- `GET /v2/emblem/backgrounds?ids=all` — [docs](https://wiki.guildwars2.com/wiki/API:2/emblem/backgrounds)
- `GET /v2/emblem/foregrounds?ids=all` — [docs](https://wiki.guildwars2.com/wiki/API:2/emblem/foregrounds)
- `GET /v2/colors?ids=all` — [docs](https://wiki.guildwars2.com/wiki/API:2/colors)
- `GET /v2/guild/search?name=<name>` — [docs](https://wiki.guildwars2.com/wiki/API:2/guild/search)
- `GET /v2/guild/<id>` — [docs](https://wiki.guildwars2.com/wiki/API:2/guild/:id)
- `GET /v2/guild/upgrades?ids=all` — [docs](https://wiki.guildwars2.com/wiki/API:2/guild/upgrades)
- `GET /v2/wvw/matches?ids=all` — [docs](https://wiki.guildwars2.com/wiki/API:2/wvw/matches) — polled by the `MatchupPoller` Durable Object; only the `?ids=all` form is used, not the bare or `?world=<id>` variants
- `GET /v2/wvw/objectives?ids=all` — [docs](https://wiki.guildwars2.com/wiki/API:2/wvw/objectives)
- `GET /v2/wvw/abilities?ids=all` — [docs](https://wiki.guildwars2.com/wiki/API:2/wvw/abilities)
- `GET /v2/wvw/ranks?ids=all` — [docs](https://wiki.guildwars2.com/wiki/API:2/wvw/ranks)
- `GET /v2/wvw/upgrades?ids=all` — [docs](https://wiki.guildwars2.com/wiki/API:2/wvw/upgrades)
- `GET /v2/wvw/guilds/na`, `GET /v2/wvw/guilds/eu` — [docs](https://wiki.guildwars2.com/wiki/API:2/wvw/guilds/:region) — only these two regions are fetched, not a templated per-request region

Note: `/v2/wvw/matches/overview`, `/v2/wvw/matches/stats`, and `/v2/worlds` are documented in the GW2 API but are **not** called anywhere in this codebase — don't assume they're wired up just because they're valid endpoints.

General API reference: https://wiki.guildwars2.com/wiki/API:Main

## Local API Reference Docs

`apps/service-api/ref/api.guildwars2/` contains local documentation and live-sampled responses:

- **`API.md`** — schema reference for all endpoints consumed by this project, with TypeScript type definitions, parameter tables, and known bugs
- **`samples/`** — real API responses captured from the live GW2 API (sampled 2026-04-11):
  - `wvw-matches-root.json` — root `/v2/wvw/matches` (array of active match IDs)
  - `wvw-matches-all-single.json` — single full match object (trimmed; full response is ~47 KB per match)
  - `wvw-matches-overview-all.json` — all 9 active matches from `/v2/wvw/matches/overview?ids=all`
  - `wvw-matches-stats-all.json` — all 9 active matches from `/v2/wvw/matches/stats?ids=all`

## D1 Database

The `wvw-events` D1 database is used exclusively by `apps/service-api`. Schema and query access are managed by **Drizzle ORM**.

### Schema files

- **`apps/service-api/src/db/schema.ts`** — Drizzle table definitions (`matchState`, `events`). This is the source of truth for the D1 schema.
- **`apps/service-api/src/db/index.ts`** — `getDb(d1)` factory; call this at the top of any route handler that needs D1.
- **`apps/service-api/migrations/`** — raw SQL migration files applied via `cf d1 migrations apply <DATABASE_ID>` (`WVW_EVENTS_DB_ID` in `@repo/cloudflare-resources`). **Unlike Wrangler, it targets the remote production database unless you pass `--local`** — `pnpm setup:dev` passes it for you. These are NOT generated by Drizzle — they are hand-written and applied manually.

### Critical rule: keep schema.ts in sync with migrations

**Whenever you add or modify a D1 migration file, you must also update `src/db/schema.ts` to match.** The two are not automatically linked — Drizzle reads the schema file, not the migration history.

If a migration adds a column, adds a table, renames something, or changes a constraint, the corresponding Drizzle table definition must be updated in the same change. Failing to do so will cause TypeScript type errors or silent runtime mismatches between the generated SQL and the actual D1 schema.

> Note: `drizzle-kit` is **not** used in this project — we do not generate migrations from the schema or push schema changes via Drizzle. All schema changes go through hand-written `.sql` files in `migrations/` applied with `cf d1 migrations apply`.
