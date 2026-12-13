> **Note:** This README should be kept up to date as features change. If you add, remove, or significantly alter a feature, update the relevant sections here before merging.

# gw2w2w.com

An open-source suite of utilities for [Guild Wars 2](https://www.guildwars2.com/) players, built on the Cloudflare edge. The name is a play on the game's WvW mode — **World vs. World** (WvW) is GW2's large-scale, three-faction PvP mode where servers compete to capture objectives across a persistent map.

## Features

- **Guild Emblem Hotlinks** — Render any guild's emblem (the coat-of-arms-style icon each guild designs in-game) as a WebP image by guild name or ID. Drop a URL into Discord, a forum, or any website. Hosted at `emblem.gw2w2w.com/<guildId>`.
- **Emblem Designer** — Interactive client-side editor to build and preview emblems from scratch using official ArenaNet assets.
- **WvW Matchup Tracker** — Real-time tracking of WvW map objectives (towers, keeps, castles) and guild claims across all active matchups. Live event log streamed via SSE from a Durable Object polling the GW2 API every 20 seconds.

## Architecture

This is a [Turborepo](https://turbo.build/) monorepo with three deployed Cloudflare Workers and a shared internal package library.

```mermaid
graph TD
    User["Browser / Client"]

    subgraph CF["Cloudflare Edge"]
        GW2W2W["gw2w2w.com<br/>React Router · Vite"]
        Emblem["emblem.gw2w2w.com<br/>service-emblem · Hono"]
        API["api.gw2w2w.com<br/>service-api · Hono"]
        D1[("D1<br/>match_state<br/>events")]
        KV[("KV<br/>name → id<br/>guild JSON")]
        R2[("R2<br/>textures<br/>rendered emblems")]
        DO[("MatchupPoller DO<br/>alarm loop · SSE fanout")]
    end

    GW2API["api.guildwars2.com"]

    User -->|page request| GW2W2W
    User -->|emblem hotlink| Emblem
    User -->|SSE /wvw/stream| API
    GW2W2W -->|REST /wvw/*| API
    Emblem -->|Service Binding| API
    API -->|subscribe| DO
    DO -->|poll every 20s| GW2API
    DO -->|write events + match state| D1
    API -->|read match state + events| D1
    API -->|read / write| KV
    API -->|read / write| R2
    Emblem -->|read / write| R2
    API -->|cache miss| GW2API
```

### Applications

| App                                                      | Domain              | Description                                                                                                                                               |
| -------------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`apps/gw2w2w`](./apps/gw2w2w/README.md)                 | `gw2w2w.com`        | React Router v8 + Vite frontend, running directly on Cloudflare Workers (no Node.js required)                                                             |
| [`apps/service-emblem`](./apps/service-emblem/README.md) | `emblem.gw2w2w.com` | Hono Worker — renders guild emblems as WebP, caches in R2 (port `8787` locally)                                                                           |
| [`apps/service-api`](./apps/service-api/README.md)       | `api.gw2w2w.com`    | Hono Worker — GW2 API proxy with KV + R2 tiered caching; MatchupPoller Durable Object for real-time WvW event tracking via D1 + SSE (port `8788` locally) |

### Packages

| Package                                                                      | Description                                                                                                                                                                      |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`packages/cloudflare-resources`](./packages/cloudflare-resources/README.md) | Static Cloudflare resource IDs (D1, KV, R2) and the GW2 API base URL, shared by the three `cloudflare.config.ts` files and the dev scripts                                       |
| [`packages/emblem-renderer`](./packages/emblem-renderer/README.md)           | Shared emblem rendering logic. `index.ts` — server-side (Photon WASM, Workers-only). `pixels.ts` — pure platform-independent compositing loop shared by both server and browser. |
| [`packages/utils`](./packages/utils/README.md)                               | Shared routing, validation, and string utilities                                                                                                                                 |
| `packages/oxlint-config`                                                     | Shared Oxlint configuration presets (`base`, `react-router-app`, `service`, `library`)                                                                                           |
| `packages/typescript-config`                                                 | Shared TypeScript configuration                                                                                                                                                  |

### Rendering Engine

ArenaNet's API provides emblem layers as grayscale textures. Each layer is colorized by treating its texture channel as an opacity mask for a flat GW2 palette color, then alpha-composited together in layer order using a Porter-Duff "over" operation.

The rendering pipeline is split across three files in `packages/emblem-renderer`:

- **`pixels.ts`** — Pure, platform-independent compositing loop. Operates entirely on `Uint32Array` pixel buffers. Used by both server and browser. Accepts pre-decoded `DecodedLayer` objects and `ColorRGB` options. Supports rendering individual layers in isolation (e.g. bg-only or fg-only previews).
- **`index.ts`** (server-only) — Wraps `pixels.ts` with [Photon](https://github.com/silvia-odwyer/photon) WASM (via [`@cf-wasm/photon`](https://www.npmjs.com/package/@cf-wasm/photon)) for PNG decoding and flip transforms. Returns a `PhotonImage` that the caller owns and must free (WASM memory is invisible to the JS garbage collector); `encodeEmblemWebp()` resizes it to the requested size and encodes it as WebP. Used exclusively by `service-emblem`.
- **`decodeLayer.ts`** (browser, in `apps/gw2w2w`) — Wraps `pixels.ts` with [`@silvia-odwyer/photon`](https://www.npmjs.com/package/@silvia-odwyer/photon) WASM for PNG decoding and flip transforms in the browser. The WASM module is lazy-loaded once when the user initiates the texture download and reused for all subsequent renders.

**Server path** (`service-emblem`): Photon decodes PNGs → `pixels.ts` composites at 128×128px → optional Photon resize → Photon encodes WebP → cached in R2.

**Resize strategy**: Emblems are always composited at the native 128×128px resolution (the texture source size). When a non-default size is requested (via `?size=N`), the composited image is resized _after_ compositing using Photon's CatmullRom filter, on premultiplied alpha: Photon's resize ignores alpha, so resizing straight-alpha pixels would blend the black of fully transparent pixels into the emblem's edges. In a benchmark against exact area averaging, CatmullRom beat Triangle, Gaussian and Lanczos3, and premultiplying cut the mean squared error at small sizes by about three quarters. This means upscaled emblems are interpolated from the 128px composite rather than rendered natively at the target size — they will appear softer at large sizes. Each unique `guildId:size` combination is cached separately in R2. 128px is the sharpest option and the default.

**Browser path** (designer preview): textures fetched via the `/api/texture` resource route (reads from the shared R2 cache) → `@silvia-odwyer/photon` WASM decodes PNGs and applies flip transforms → `pixels.ts` composites → `ImageData` painted to `<canvas>`. Colors re-composite instantly without re-fetching or re-decoding. The Photon WASM module (~1.8 MB) is loaded once in the browser when the user initiates the texture download.

### Caching Strategy

`service-api` uses a two-tier cache to minimize GW2 API calls:

1. **Cloudflare KV** — Fast, globally-replicated cache for API responses.
2. **Cloudflare R2** — Persistent object storage for raw textures and rendered emblem images, so each unique emblem is rendered only once.

### Emblem Rendering Workflow

End-to-end walkthrough of a request to `emblem.gw2w2w.com/arenanet`:

**1. `service-emblem` receives `GET /arenanet`**
The Hono router in `apps/service-emblem` matches `/:guildId`. `arenanet` is not a valid ArenaNet UUID, so it is treated as a guild name search.

**2. Name → Guild ID resolution (via `service-api` Service Binding)**
`service-emblem` calls `service-api` directly over a [Service Binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/) (zero-latency Worker-to-Worker RPC, no HTTP round-trip):

- `GET /gw2/guild/search?name=arenanet`
- `service-api` checks KV for a cached `guild-name:arenanet` → guild ID mapping
- On miss, calls `api.guildwars2.com/v2/guild/search?name=arenanet`, caches the result in KV (24h TTL)
- Returns the resolved guild ID, e.g. `4BBB52AA-D768-4FC6-8EDE-C299F2822F0F`

**3. R2 check for a pre-rendered emblem**
`service-emblem` looks up `emblems:4BBB52AA-…:<size>` in R2.

- **Hit** → return the cached WebP bytes directly. Pipeline ends here on warm requests.
- **Miss for a non-128 size, but `emblems:4BBB52AA-…:128` is cached** → decode that lossless WebP, resize it (`resizeEmblemWebp()`), cache the result under the requested size with the 128px entry's expiry, and return it. Steps 4–7 are skipped.
- **Otherwise** → continue to step 4.

**4. Guild detail fetch (via `service-api`)**
`GET /gw2/guild/4BBB52AA-…` → `service-api` checks R2 for `guild:4BBB52AA-…`:

- **Hit** → returns cached `Guild` JSON (background id, foreground id, color ids, flags)
- **Miss** → calls `api.guildwars2.com/v2/guild/4BBB52AA-…`, stores result in R2 (24h TTL), returns JSON

**5. Parallel asset fetch (via `service-api`)**
With the emblem spec in hand, `service-emblem` fires three parallel requests through the Service Binding:

- `GET /gw2/emblem/background/{id}` — fetches the emblem background layer definition (layer file URLs + indices), R2-cached
- `GET /gw2/emblem/foreground/{id}` — fetches the foreground layer definition (two layers: primary + secondary), R2-cached
- `GET /gw2/color/{id}` × N — fetches each unique color definition (RGB + material info), R2-cached with a year-long TTL (color data never changes)

Each of these checks R2 first; only on a miss does `service-api` call `api.guildwars2.com`. `service-api` also keeps each parsed collection (`colors.json`, the emblem layer files) in isolate memory for 5 minutes, so on a warm isolate these lookups skip R2 and the JSON parse entirely.

**6. Texture fetch**
From the layer definitions, `service-emblem` resolves the actual grayscale texture URLs (ArenaNet render URLs) and fetches the image buffers — again R2-cached (static, year-long TTL), and kept in isolate memory too (the URLs embed a content hash, so they never go stale; capped at 1,024 textures). Background uses index `[0]`; foreground uses indices `[1, 2]` (primary and secondary fill layers).

**7. Render**
`renderEmblem()` from `packages/emblem-renderer` composites the layers in memory:

- Each grayscale texture channel is used as an opacity mask for its corresponding GW2 palette color
- Layers are alpha-composited in order (background → foreground primary → foreground secondary) using Porter-Duff "over" via a single-pass `Uint32Array` loop
- Flip flags (`FlipForegroundHorizontal`, etc.) are applied via Photon WASM transforms
- `encodeEmblemWebp()` resizes the composited image if a non-default `size` was requested (CatmullRom filter, on premultiplied alpha so partly transparent edges keep their colour), then encodes it to WebP
- Every intermediate Photon image (decoded layers, composite, resized copy) is freed as soon as it's used, with `using`

**8. Cache and respond**
The render always happens at 128px and is written to R2 under `emblems:4BBB52AA-…:128` (24h TTL, ±10% jitter). If another size was requested, it's resized from those bytes and written under its own key with the same expiry, so R2 never holds a guild's old emblem for longer than one TTL. The response is `Content-Type: image/webp` with `Cache-Control: max-age=86400` (set by the Hono cache middleware), so the Workers Cache and browsers can keep serving it for up to another day. Future requests for the same guild skip steps 2–7 entirely.

## Key Design Decisions

**Three Workers instead of one**
`service-emblem` and `service-api` are split into separate Workers rather than merged. They have different scaling profiles (emblem requests are CPU-heavy due to WASM; API requests are I/O-bound), different cache TTL strategies, and different placement requirements (`service-api` is placement-hinted near `api.guildwars2.com` for low-latency upstream calls). Keeping them separate also means a WASM crash in `service-emblem` cannot take down the API.

**Service Bindings for Worker-to-Worker communication**
`service-emblem` calls `service-api` via a [Cloudflare Service Binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/) rather than an HTTP fetch. This bypasses the network stack entirely — the call is dispatched in the same Cloudflare data center with no round-trip latency. Combined with [Hono RPC](https://hono.dev/docs/guides/rpc), the call site is fully type-safe end-to-end with no generated client code or OpenAPI spec required.

**Isolate-memory caches in front of R2**
Workers reuse an isolate across many requests, including concurrent ones, but an isolate can be evicted at any time and each data center runs its own. So the in-memory layers (parsed collections in `service-api`, texture PNGs) are only ever a shortcut in front of R2: a miss falls through to exactly the R2 path. They pay off most on bursts, such as a page that shows several guild emblems at once, whose requests land on the same isolate and share one `colors.json` read and the background textures.

**R2 for blobs, KV for lookups**
KV is optimised for small, frequently-read key-value pairs (≤25MB, globally replicated). R2 is used for everything binary: grayscale textures, rendered WebP emblems, and large JSON collections (WvW match data, guild lists). This keeps KV fast and cheap while R2 handles bulk storage with no egress fees.

**TTL jitter on every cache write**
Every R2 and KV write adds ±10% random jitter to its expiry time. Without this, a burst of traffic that fills the cache simultaneously would expire simultaneously, causing a thundering herd of upstream API calls 24 hours later. Jitter spreads expirations across a window, smoothing the refresh load.

**Single-pass `Uint32Array` compositing**
Cloudflare Workers enforce a **50ms CPU time limit**. The WASM-based pixel compositing loop processes all layers in a single pass over a `Uint32Array` buffer — no intermediate `ImageData` allocations, no per-pixel branch on layer count. On a three-layer emblem at 256×256px this fits well within the budget even in a cold isolate.

**Placement hints near the upstream API**
`service-api` sets `placement.hostname: "api.guildwars2.com"` in its `cloudflare.config.ts`. Cloudflare uses HTTP HEAD probes to locate the GW2 API and routes all Worker invocations to the nearest PoP. For the cold-cache path (500-guild fan-out), this cuts per-round-trip latency from ~200ms (cross-continent) to ~5–10ms, reducing total cold fill time by over 10×.

**Texture proxy route in the frontend app**
`GET /api/texture?url=<encoded-gw2-render-url>` serves texture PNGs for the browser designer. It reads from the same `EMBLEM_ASSETS` R2 bucket bound to the frontend Worker, so the cache is shared with `service-emblem` — any texture pre-warmed by a guild emblem render is instantly available to the designer. The route validates that the `url` parameter is strictly a `render.guildwars2.com` path before fetching, preventing open-proxy abuse.

**One-time browser texture download**
The Emblem Designer requires textures to be downloaded to the browser's Cache API before it can render previews. The designer blocks on first visit until the user explicitly triggers the download (~650 textures, ~30 MB). Completion is recorded in `localStorage` so subsequent visits skip the gate. A "Re-download / verify" option is provided for cache invalidation. The Photon WASM module is also loaded in parallel during this download phase so it is ready by the time the user starts designing.

**Durable Object as a singleton polling coordinator with SSE fan-out**
Real-time WvW data requires polling `api.guildwars2.com/v2/wvw/matches?ids=all` on a fixed cadence and pushing changes to all connected browsers. A single `MatchupPoller` Durable Object handles all 9 active matchups in one alarm loop:

- **Alarm loop** — `ctx.storage.setAlarm()` is rescheduled at the _start_ of each handler (before any I/O) so a CPU kill or eviction after the poll cannot stop the loop. On cold start, `blockConcurrencyWhile` rebuilds in-memory state from D1 before the first alarm fires.
- **Objective diffing** — The DO keeps a snapshot of every objective's `last_flipped`, `owner`, `claimed_by`, and `claimed_at` in memory. On each poll it compares against the GW2 API response and emits only changed objectives as `capture` or `claim` events, written to D1 via `INSERT OR IGNORE` and fanned out over SSE.
- **SSE fan-out** — Browsers subscribe to `/wvw/stream?matchId=` on `service-api`, which forwards the request to the DO via stub. The DO holds the `WritableStreamDefaultWriter` for each subscriber and writes SSE frames directly. On disconnect the browser's native `EventSource` reconnects automatically, sending `Last-Event-ID` so the DO can replay missed events from D1 (capped at 500 rows).
- **Weekly reset detection** — Each match's `end_time` is stored in D1. When it advances, the DO deletes that match's event rows and sends a `reset` SSE event so clients clear their local state.

## Tech Stack

### Platform

- **[Cloudflare Workers](https://workers.cloudflare.com/)** — Serverless edge runtime. All three services run as Workers, executing at the data center closest to the user with no cold-start penalty and no servers to manage.
- **Cloudflare KV + R2** — KV provides fast globally-replicated key-value storage for API response caching; R2 provides S3-compatible object storage for raw textures and rendered emblems with no egress fees.

### Frontend

- **[React Router v8](https://reactrouter.com/) + [React 19](https://react.dev/)** — Frontend framework in SSR framework mode, bundled by [Vite 8](https://vite.dev/) and running natively on Cloudflare Workers via [@cloudflare/vite-plugin](https://developers.cloudflare.com/workers/vite-plugin/). The dev server runs SSR inside workerd, so local development uses the production runtime and real bindings.
- **[React Compiler](https://react.dev/learn/react-compiler)** — Automatic memoization, run through [`oxc-transform-react`](https://www.npmjs.com/package/oxc-transform-react) (the Rust port) rather than Babel, matching the repo's oxlint/oxfmt toolchain.
- **[Tailwind CSS v4](https://tailwindcss.com/)** — Utility-first CSS framework.
- **[TanStack Query v5](https://tanstack.com/query)** — Async state management for guild data fetching. Deduplicates concurrent requests by key and caches results in-memory across components.
- **[TanStack Virtual v3](https://tanstack.com/virtual)** — Virtualizes the WvW event log and guild activity tables, rendering only the visible rows out of potentially thousands.
- **[Headless UI](https://headlessui.com/) + [Heroicons](https://heroicons.com/)** — Accessible UI components and icons.

### Backend / Workers

- **[Hono](https://hono.dev/)** — HTTP framework for the two API Workers. Chosen for its tiny footprint (~14kb), zero dependencies, and first-class Cloudflare Workers support — critical when every byte counts in a Worker bundle.
- **WASM / [Photon](https://github.com/silvia-odwyer/photon)** — Image processing on both server and browser. On the server, [`@cf-wasm/photon`](https://www.npmjs.com/package/@cf-wasm/photon) handles PNG decoding, flip transforms, and WebP encoding in the `service-emblem` Worker. In the browser, [`@silvia-odwyer/photon`](https://www.npmjs.com/package/@silvia-odwyer/photon) (the upstream browser-targeted WASM build) handles PNG decoding and flip transforms for the Emblem Designer preview — loaded once on demand via dynamic `import()` and reused for all subsequent renders.

### Shared / Utilities

- **[Zod](https://zod.dev/)** — Runtime schema validation used across the stack: API request parameters in Workers and form/data validation in the frontend.
- **[lodash-es](https://lodash.com/)** — ES module build of Lodash for tree-shakeable utility functions.

### Tooling

- **[Cloudflare CLI (`cf`)](https://developers.cloudflare.com/cf/)** — Dev, build and deploy for Workers configured in `cloudflare.config.ts` — all three apps, which replaced Wrangler and `wrangler.toml` — plus the `pnpm tail` and `pnpm db:query` ops scripts.
- **[Turborepo](https://turbo.build/)** — Monorepo build system with intelligent task caching. Ensures only affected packages rebuild on change.
- **[pnpm](https://pnpm.io/)** — Package manager. Uses a content-addressable store and hard links to avoid duplicating packages on disk, making installs significantly faster and lighter than npm or yarn, especially in a monorepo.
- **[TypeScript](https://www.typescriptlang.org/)** — Used across all apps and packages with strict shared configs via `packages/typescript-config`. TypeScript 7's native Go compiler ships as the standard `tsc` (~3.4× faster than the old JS-based compiler on this codebase).
- **[Oxlint](https://oxc.rs/docs/guide/usage/linter.html) + [Oxfmt](https://oxc.rs/docs/guide/usage/formatter.html)** — Linting and formatting enforced across the monorepo with OXC tooling. `oxfmt` also enables Tailwind class sorting via `sortTailwindcss`.

## Local Development

### Prerequisites

- [Node.js](https://nodejs.org/) 26.12+ (`.nvmrc` pins the exact version)
- [pnpm](https://pnpm.io/) (via `corepack enable` — Node 26 no longer bundles Corepack, so run `npm install -g corepack` first)
- A [GW2 API key](https://account.arena.net/applications)

A Cloudflare account is **not** required for local development — the local runtime behind `cf dev` simulates KV, R2, D1, and Durable Objects. It is only needed for the remote ops scripts (`pnpm tail`, `pnpm db:query`, `pnpm db:replicate`); deploys run in Cloudflare Workers Builds, never locally.

### Steps

1. Clone the repo.
2. Enable pnpm: `npm install -g corepack && corepack enable` (Corepack isn't bundled with Node 26+ — if you already have it, just `corepack enable`)
3. Install dependencies: `pnpm install`
4. Run the one-time setup script: `pnpm setup:dev`
   - Scaffolds `apps/service-api/.dev.vars` with a `GW2_API_KEY` placeholder
   - Applies D1 migrations to the local D1 database (`apps/service-api/.cloudflare/state`)
5. Fill in your GW2 API key in `apps/service-api/.dev.vars` — get one at [account.arena.net/applications](https://account.arena.net/applications)
6. Authenticate with Cloudflare _(only for the remote ops scripts, not required for local dev)_: `pnpm cf:login`, for `pnpm db:query`, `pnpm db:replicate` and `pnpm tail`
7. Run all services in parallel: `pnpm dev`

`pnpm dev` also runs `dev:seed`, which bootstraps the `MatchupPoller` Durable Object on startup so WvW data is available immediately without waiting for the first cron tick.

The three services will be available at (all ports are fixed; a busy port fails rather than moving):

| Service                               | URL                     | Worker debugger (inspector) port |
| ------------------------------------- | ----------------------- | -------------------------------- |
| React Router frontend (`apps/gw2w2w`) | `http://localhost:3000` | `9229`                           |
| service-api                           | `http://127.0.0.1:8788` | `9230`                           |
| service-emblem                        | `http://127.0.0.1:8787` | `9231`                           |

### Other useful commands

```sh
pnpm format        # Oxfmt — format all files
pnpm lint          # Oxlint across apps, packages and the root scripts/
pnpm ci:types      # TypeScript type checking (TS7's native compiler — ~3.4× faster than the previous JS-based tsc)
pnpm ci:boundaries # Enforce package import boundaries
pnpm test          # Run all unit tests
```

Run all of the above in one shot (mirrors CI's format/lint/type/boundary/test jobs):

```sh
pnpm format && pnpm ci:all
```

Before opening a PR, also run `pnpm ci:audit`. CI checks it too, in its own job, but it's kept separate from `ci:all` since it hits the npm registry over the network rather than checking anything in this codebase.

## Deployment

### Before you deploy

The Workers require a Cloudflare KV namespace, R2 bucket and D1 database to exist before first deploy. Create them via the Cloudflare dashboard or the `cf` CLI, then update their IDs and names in [`packages/cloudflare-resources/src/index.ts`](./packages/cloudflare-resources/src/index.ts), which all three `cloudflare.config.ts` files read.

### How deploys happen

Deploys are never run locally. Each Worker is connected to this GitHub repository through [Cloudflare Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/), which builds and deploys it on pushes to `main`. Its deploy command runs the app's `deploy` script (`cf deploy`), which pnpm only starts after the app's `predeploy` script — [`scripts/predeploy.mjs`](./scripts/predeploy.mjs) — confirms it's running in Workers Builds (`WORKERS_CI=1`). Run locally, `pnpm run deploy` refuses and exits.

The build command, root directory and watch paths are per-Worker settings in the Cloudflare dashboard, not in this repository; Node comes from the root `.nvmrc` and pnpm from `packageManager`. Check the Builds settings before merging changes to Node/pnpm versions, the `build`/`deploy` scripts, or `cloudflare.config.ts`.
