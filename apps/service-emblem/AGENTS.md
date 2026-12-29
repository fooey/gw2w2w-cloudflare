# service-emblem — Agent Instructions

Rules specific to `apps/service-emblem`. The root [AGENTS.md](../../AGENTS.md) covers monorepo-wide conventions — don't repeat those here.

## WASM (Photon)

- `@cf-wasm/photon` is used inside `@repo/emblem-renderer/server` for PNG decoding, premultiplied-alpha resizing, and WebP encoding (all `PhotonImage` lifetimes stay internal via `using`)
- Photon's Workers entry imports its `.wasm` directly, and the Cloudflare Vite plugin (behind `cf build` / `cf dev`) emits it as a separate compiled-WASM module — no build rule needed. After upgrading Photon or the plugin, check `cf build` still lists a `photon_rs_bg-*.wasm` asset with `"type": "wasm"` in `.cloudflare/output/v1/workers/default/worker.config.json`
- In tests, Photon is stubbed via `__mocks__/cf-wasm-photon.ts` — update the mock if the Photon API surface changes

## Emblem Rendering Order

- Compositing and horizontal/vertical flip indexing live in `@repo/emblem-renderer/pixels` (background uses its red channel as an opacity mask; foreground layers use their alpha channel)
- Server-side decoding, resizing, and WebP encoding are imported from `@repo/emblem-renderer/server` (and size constants/types from `@repo/emblem-renderer/sizes`) — this worker handles I/O and caching only
- Always resize **after** compositing, not before

## R2 Caching

- Cache key format: `emblems:{guildId}:{size}`; reads, writes and expiry live in `lib/emblem-cache.ts`
- Store `expiresAt` ISO string in R2 object's `customMetadata` — check it on read to determine staleness
- Derived sizes are resized from the cached `:128` entry (`resizeEmblemWebp`), so a cached 128px emblem skips the guild, layer, colour and texture lookups and the render (a name-based URL still resolves the name through service-api first; a missing 128px entry falls back to a full render, which writes `:128` and encodes the requested size directly from the composite). A derived size copies the 128px entry's `expiresAt` — keep that, or a guild's new emblem could be served stale for up to two TTLs. If resizing a requested derived size from the cached 128px bytes fails, the route renders afresh
- Write to R2 via `waitUntil` to avoid blocking the response
- Custom emblems (`/custom`) skip R2 caching and use immutable HTTP cache headers instead

## Native Workers Cache & Guild Purge RPC

- Top-level middleware defaults unannotated responses (e.g. `4xx`/`5xx`) to `Cache-Control: no-store` so caching is strictly opt-in
- Binds only `emblem.gw2w2w.com` (Workers Cache keys exclude `Host`; legacy `guilds.gw2w2w.com` redirects live in Cloudflare Zone Redirect Rules)
- Guild emblems (`/:guildId`) emit `Cache-Control: public, max-age=86400` and `Cache-Tag: guild-<lowercase-uuid>`; `/custom` emits `Cache-Control: public, max-age=31536000, immutable`
- Default export is `ServiceEmblemWorker extends WorkerEntrypoint<CloudflareEnv>` exposing private `purgeGuild(guildId)` RPC (batch-deletes all `EMBLEM_SIZES` R2 entries for the guild and calls `this.ctx.cache.purge({ tags: [guildCacheTag(guildId)] })`); `app` is named-exported for tests

## In-Isolate Memory Cache & Placement

- `lib/api.ts` keeps plain module-level `Map` caches for finished values only — never store `Promise`s across requests in `workerd`
- Cached in isolate memory: immutable content-addressed PNG textures (plain `Map`, 8 MiB hard ceiling — full ~650-texture catalog is ~3.1 MB) and static patch-cycle `Color` / `Emblem` layer definitions (30-minute TTL `Map`s, ~220 KB total). Never isolate-cache `Guild` records or rendered WebPs so this layer adds no extra staleness on top of their R2/HTTP TTLs (or future purges)
- Call `clearIsolateCaches()` in `beforeEach` for tests in `lib/api.test.ts` so module-level caches don't bleed across cases
- `cloudflare.config.ts` enables `placement: { mode: 'smart' }` so cache-miss invocations execute closer to R2 and `service-api` while Workers Cache serves hits at the edge

## Service Binding to service-api

- Uses Hono RPC (`hc`) with `SERVICE_API.fetch` as the transport — not raw `fetch()`
- `getApiClient(context)` creates the typed client; all data fetching goes through typed wrapper functions in `lib/api.ts`
- Do not bypass the RPC client to call service-api directly

## Route Patterns

- Guild lookup supports both UUID and name — names are resolved via `searchGuild()` before rendering
- `/:guildId/:size.webp` is a redirect to the canonical `/:guildId?size=` form — do not serve images from this route
