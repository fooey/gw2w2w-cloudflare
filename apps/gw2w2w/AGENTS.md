# gw2w2w — Agent Instructions

Rules specific to `apps/gw2w2w`. The root [AGENTS.md](../../AGENTS.md) covers monorepo-wide conventions (including React Compiler rules) — don't repeat those here.

## React Router / Vite / Cloudflare Workers

- This app is React Router v8 in framework mode, built by Vite and running on Cloudflare Workers via `@cloudflare/vite-plugin` — there is no Node.js runtime
- The Worker entry is `workers/app.ts`; `src/routes.ts` declares the route table and `src/root.tsx` is the document shell
- Bindings (R2, KV, Service Bindings) reach loaders and actions through the typed load context: `context.get(cloudflareContext)` returns `{ env, ctx }`. There is no ambient accessor — pass `env` explicitly to helpers like `getApi(env)`
- Do not use Node.js-only APIs; `Temporal` is enabled natively in workerd via the `'temporal'` compatibility flag in `cloudflare.config.ts` (and natively in Node >= 26)
- `import.meta.env.PROD` (not `process.env.NODE_ENV`) selects production behaviour, including the `SERVICE_API` service-binding path
- Type checking uses TypeScript 7's native `tsc` (`tsc --noEmit --checkers 4`); `react-router typegen` must run first so generated `./+types/*` route modules exist

## Route vs UI Separation

- Route modules (`src/routes/**`) should contain minimal UI — loaders/actions, `meta`, and composition of components
- All substantive UI lives in `src/ui/` (shared components) and `src/lib/ui/` (feature-specific components)
- Keep route files thin: fetch data, import components, compose layout — no complex markup or styling
- Server-only work belongs in the loader, not the component: a loader runs once per request and its data feeds both `meta` and the component

## Emblem Designer & Texture Cache

- The designer decodes 8-bit RGBA PNGs in pure JS via `@repo/emblem-renderer/browser` (`fast-png`) — do **not** replace it with 2D `<canvas>` / `createImageBitmap`, because HTML5 Canvas 2D stores premultiplied alpha and corrupts GW2 background red-channel masks on zero/partial-alpha pixels
- `TextureCacheManager` gates initial texture downloads into the browser Cache API, and `fetchDecodedLayer` caches decoded `DecodedLayer` promises in memory by URL; do not fetch textures outside its cache

## Service Bindings & Guild Refresh

- `SERVICE_API` and `SERVICE_EMBLEM` are Cloudflare Service Bindings to sibling Workers
- In development, the API client falls back to `http://127.0.0.1:8788` via standard fetch
- Guild emblem URLs route through `SERVICE_EMBLEM` in production
- `POST /guilds/:guildId` (`src/routes/guild-detail.tsx` → `src/lib/guild-refresh.server.ts`) exposes a guarded **Refresh Guild** action: same-origin `Origin`/`Sec-Fetch-Site` check, per-IP `GUILD_REFRESH_LIMITER` (5 req/min, scoped strictly to this action), 5-minute per-guild KV cooldown (`refresh-cooldown:<guildId>`), and private `purgeGuild(guildId)` RPC calls to `SERVICE_API` and `SERVICE_EMBLEM`

## SSE / Real-time

- `useMatchSSE` connects to `service-api`'s `/wvw/stream` via `EventSource`
- The hook handles `matchState`, `capture`, `claim`, and `reset` event types
- On `reset` events (match rollover), the page reloads to pick up new match data

## Links and Navigation

- Use `#ui/Link`, not React Router's `Link` directly — the wrapper keeps an `href` prop, falls back to a plain `<a>` for external/absolute URLs, and defaults to `prefetch="intent"` (hover/focus)
- Build internal paths with React Router's `href()` helper so a renamed route is a type error: `href('/guilds/:guildId', { guildId })`
- `href()` percent-encodes params itself — pass raw values, never `encodeURIComponent(...)` output, or they double-encode

## URL State

- The emblem designer serializes state to URL params (`?s=` shortlinks)
- Ensure state round-trips correctly through `encodeURIComponent`/`decodeURIComponent`

## Texture Proxy (`/api/texture`)

- Proxies PNG textures from `render.guildwars2.com` with R2 caching
- Validates hostname and path prefix to prevent SSRF — do not weaken these checks
