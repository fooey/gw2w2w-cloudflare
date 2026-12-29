# Project Context: gw2w2w-cloudflare

## Package Manager

This project uses **pnpm** (v11+). Always use `pnpx` instead of `npx` or `pnpm dlx` when running one-off executables — `pnpx` is pnpm's own long-standing `dlx` alias (not new to v11; only the even-shorter `pn`/`pnx` aliases were added in v11). The one exception is the root `preinstall` guard, which must stay on `npx`: it runs before install under whatever package manager was invoked, so on a machine without pnpm `pnpx` would not resolve and the user would get "command not found" instead of only-allow's "Use pnpm instead of npm".

## Dependency Management

This repo uses **pnpm catalogs** for shared dependency versions. The catalog is defined in `pnpm-workspace.yaml`.

**When adding or updating a dependency that is already in the catalog**, use `"catalog:"` as the version in `package.json` — never hardcode the version string.

**When adding a new dependency that is used in 2 or more packages**, add it to the catalog in `pnpm-workspace.yaml` first, then reference it as `"catalog:"` in each `package.json`.

**To upgrade a cataloged dependency**, update the version in `pnpm-workspace.yaml` and run `pnpm install`. Do not update individual `package.json` files.

## React Compiler

**React 19 / React Compiler System Instructions:**

You are assisting with a React application that has the **React Compiler fully enabled**. Your mental model for React performance optimization must shift to the compiler paradigm.

Adhere to the following rules strictly:

1. **NO MANUAL MEMOIZATION:** Do NOT use, suggest, or write `useMemo`, `useCallback`, or `React.memo()`. The compiler handles all dependency tracking and memoization at the component and hook level automatically. Assume all valid React code is highly optimized by default.
2. **RULES OF REACT ARE CRITICAL:** The compiler will silently bail out if the Rules of React are broken. You must be hyper-vigilant about:
   - Never mutating props or state directly.
   - Keeping render functions entirely pure (no side effects).
   - Calling hooks unconditionally at the top level.
3. **CLEAN CODE OVER PREMATURE OPTIMIZATION:** Write standard, readable, idiomatic JavaScript. Do not create intermediary variables or abstract functions solely for the sake of "performance" or "reference stability." The compiler will handle reference stability.
4. **OPT-OUT DIRECTIVE:** If there is a highly specific, proven edge case where the compiler is breaking third-party integration or causing an issue, you may use the `"use no memo"` directive at the top of a component or hook to opt it out of compilation. Explain exactly why you are opting out if you do so.

## Post-Change Verification

**After making any code changes, run the single verification script:**

```sh
pnpm format && pnpm ci:all
```

This formats all files, then runs all CI checks in order: format (verify) → lint (type-aware) → type-check → boundary-check → test. Fix any errors before finishing. Individual commands are also available as `ci:format`, `ci:lint`, `ci:types`, `ci:boundaries`, and `ci:test`. Individual commands are documented below for reference.

**For agents/CLI use, `pnpm ci:all:quiet` (and `pnpm ci:all:quiet-force`, the cache-bypassing equivalent of `ci:all:force`) run the identical pipeline but pass `--output-logs=errors-only` to the turbo-driven steps (`ci:lint`, `ci:types`, `ci:test`).** Passing packages are collapsed to the task-graph summary line instead of full streamed output; any failing package still prints its full log automatically. `ci:format` and `ci:boundaries` are already terse and unaffected by the flag. Prefer the quiet variant when you don't need to eyeball passing output, to keep verification runs out of the context window.

**A task is not complete until `pnpm ci:all` (or `ci:all:quiet`) reports a full clear signal.** Don't stop at "I ran it and saw some warnings" or "the failures are pre-existing" without re-confirming — re-run after every fix until every stage passes (or the only failure is a known, separately-tracked issue that the user has explicitly told you to ignore). Partial verification is not verification.

**`pnpm ci:all` doesn't cover every script.** Dev-utility scripts like `ts:clean` aren't wired into the CI pipeline. When you rename, remove, or re-alias a shared tool/binary, grep the affected `package.json`'s full `scripts` block for every reference to the old invocation, not just the ones `ci:all` exercises, and verify each one still resolves correctly.

## Preparing a PR

**Never squash-merge PRs on this repo — preserve full commit history.** Group work into clean, logical commits rather than squashing unrelated changes together, and merge PRs with merge commits or rebase (never `gh pr merge --squash` or GitHub's "Squash and merge").

**`ci:audit` (`pnpm audit`) is deliberately not part of `ci:all`.** It's a different flavor of check than the rest of the pipeline — it hits the npm registry's audit endpoint over the network to check for security advisories, rather than validating anything in this codebase, and can fail on registry/network issues unrelated to your change. Before opening a PR, run it once alongside your final verification pass: `pnpm ci:all` (or `ci:all:quiet`) followed by `pnpm ci:audit`. CI also runs `ci:audit` as its own separate job on every PR, so this isn't your only safety net — it's just a chance to catch new advisories before they show up in review.

## Deployment

**Deploys only ever run in Cloudflare Workers Builds, from GitHub — locally initiated deploys are deliberately unsupported.** Never run a deploy command yourself (`cf deploy`, `pnpm run deploy`, `wrangler deploy`), and don't add deploy shortcuts anywhere else (no root `deploy*` scripts), even when `cf migrate` or Cloudflare's docs suggest them.

Each app's `deploy` script exists only for Workers Builds, whose deploy command calls it: `pnpm run deploy` for gw2w2w, `pnpm --filter <name> run deploy` for the services. Each app pairs it with `"predeploy": "node ../../scripts/predeploy.mjs"`, which pnpm runs first and which refuses unless `WORKERS_CI=1` (set by Workers Builds), so `deploy` never runs locally. Keep a `predeploy` guard next to every `deploy` script, and keep `enablePrePostScripts: true` in `pnpm-workspace.yaml` — with pre/post scripts off, pnpm would skip the guard and run `deploy` anyway. The scripts keep the real `cf deploy` command and flags in the repo, so changing how a Worker deploys is a reviewed code change rather than a dashboard edit. gw2w2w's uses `--prebuilt` because its Builds build command (`pnpm run build`) already produced the output; the services have no Builds build command, so theirs build as they deploy.

The rest of each Worker's Builds settings — build command, root directory, watch paths, build variables — live in the Cloudflare dashboard, not in this repo (read them with `cf builds workers get <script-tag>`; the tag is the `id` from `cf workers list`). Builds takes Node from the root `.nvmrc` and pnpm from `packageManager`. A change to those, to the `build`/`deploy` scripts, or to `cloudflare.config.ts` can break production builds on the next push to `main` — flag that before such a change is merged.

## Code Formatting

This repo uses Oxfmt (`oxfmt.json` covers formatting rules, Tailwind class sorting, and import sorting).

- **Format all files**: `pnpm format`
- **Check without writing**: `pnpm ci:format`

## Linting Configuration

Primary linting is OXC-based. See `linting.md` for the active lint architecture, preset ownership (`packages/oxlint-config`), JS plugin requirements, parity notes, and rule verification workflow.

## Type Checking

- **Check all packages**: `pnpm ci:types` (TypeScript 7's native `tsc`)

## Import Specifiers

Local imports never carry a file extension (no `.ts` / `.tsx`) — relative (`./matches`) or `#` subpath (`#lib/resources/guild`). `tsc` enforces this: `allowImportingTsExtensions` is deliberately off in `base.json`, so an import naming a `.ts` file fails `ci:types`. Don't turn it back on to silence that error — drop the extension.

- **Type-checking uses `moduleResolution: "Bundler"`**, set once in `@repo/typescript-config/base.json`. Everything here is bundled by Vite (the Cloudflare Vite plugin, behind `cf build` / `cf dev`) before it runs — Cloudflare only ever receives the bundled JavaScript — so import resolution is the bundler's job, not Node's.
- **Exception: `packages/vitest-config` keeps `NodeNext`**, because Node loads its `base.config.ts` directly. The same goes for any file Node itself runs (each app's `cloudflare.config.ts`, which `cf` loads with Node, and the `.mjs` scripts): relative imports there need real extensions.
- **`service-api`, `service-emblem`** map `"#*": "./src/*.ts"` — the mapping supplies the extension. Node and esbuild take mapped paths literally (unlike Vite), so this keeps them resolvable outside Vite too. Folder imports therefore need an explicit `/index` (`#routes/gw2/index`), and `#` can only reach TypeScript files: `#data/foo.json` would resolve to `foo.json.ts`. Import JSON, SQL, WASM and other non-TS files with a relative path.
- **`gw2w2w`** maps `#*` to a fallback array (`./src/*`, `./src/*.ts`, `./src/*/index.ts`, …). That only works because Vite resolves it. Node and esbuild don't move on to the next array entry when a file is missing, and `tsc` accepts the array anyway, so `ci:types` won't catch it. Don't copy it into the services.
- Vite and Vitest resolve these mappings natively, using the importing file's nearest `package.json`. That covers service-api source loaded from service-emblem's tests too, so don't add custom `#` resolver plugins or aliases to Vitest configs.

## Package Boundaries

Architectural rules enforced across the monorepo:

- `app` packages (`gw2w2w`) — nothing may import them
- `service` packages (`service-api`, `service-emblem`) — cannot import `app` packages
- `library` packages (`cloudflare-resources`, `emblem-renderer`, `utils`) — cannot import `app` packages

Do not suppress boundary violations — fix the dependency or the package tag.

- **Check boundaries**: `pnpm ci:boundaries`

## Testing

Tests use [Vitest](https://vitest.dev/). All Vitest CLI flags are available after the package filter.

- **Run all tests**: `pnpm ci:test`
- **Run tests for a specific package**: `pnpm --filter <package-name> test`
- **Run a specific test file**: `pnpm --filter <package-name> test <filename>`
- **Run tests matching a name**: `pnpm --filter <package-name> test -t "<test name>"`

If you add or change logic covered by tests, update the tests to match.

**Unit tests are guardrails for AI-agent-driven changes, not just QA — fast execution matters more than exhaustive coverage.** Default `environment` (`packages/vitest-config/base.config.ts`) is `node` for speed; add `// @vitest-environment happy-dom` as the first line of a specific test file only when it renders React components, rather than flipping the global default (a DOM environment costs roughly +300ms per test _file_, not per suite — confirmed empirically, since each file runs in its own forked VM under `pool: 'vmForks'`).

**Mocking:**

- Use `vi.*` (`vi.fn()`, `vi.spyOn()`), never `jest.*` — this is Vitest, not Jest.
- `restoreMocks: true` is set globally — mock call counts/implementations reset automatically before each test. Don't add manual `.mockClear()`/`.mockReset()` calls; they're redundant.

**Before writing a new test file**, check a sibling test file in the same directory (or the file being tested's nearest existing test) for established fixture and naming conventions — this repo does not use snapshot testing anywhere, and keeps test names as concise present-tense behavior statements (`'renders X'`, `'omits Y when Z'`) rather than `'should ... when ...'` phrasing.

**Component tests** using `@testing-library/react`: assert on rendered output (`getByText`, `getByRole`, attributes) a real user/consumer would observe, not on implementation details like internal state or which sub-function got called. Call `cleanup()` in `afterEach` (globals are not enabled, so import it explicitly from `@testing-library/react`).

## Documentation Maintenance

**Always keep `README.md` up to date.** When you add, remove, or significantly change a feature, architecture decision, or package, update the relevant sections of `README.md` in the same change. This includes:

- The **Features** list
- The **Architecture** diagram and tables
- The **Rendering Engine** section
- The **Key Design Decisions** section
- The **Tech Stack** section

**When renaming or removing a tool, package, or config knob** (not just adding a feature), grep `README.md` and every `AGENTS.md` in the repo — there's one per app/package in addition to this root one (`find . -iname AGENTS.md -not -path '*/node_modules/*'`) — plus other markdown docs, for the old name before considering the change complete. `pnpm ci:all` does not check prose documentation.

## Core Rendering Logic

The compositing pipeline is split by platform:

- **`packages/emblem-renderer/src/pixels.ts`** — Platform-independent. Takes pre-decoded `DecodedLayer` objects (`Uint32Array` pixel buffers) and `RenderOptions` (`ColorRGB` + `flags`). Single-pass premultiplied-float Porter-Duff "over" compositing loop with coordinate-based flip handling. Supports isolated layer rendering (bg-only, fg-only, etc.).
- **`packages/emblem-renderer/src/server.ts`** — Server only (`@repo/emblem-renderer/server`). Uses `@cf-wasm/photon` WASM to decode PNGs, calls `pixels.ts` to composite into a plain JS `DecodedLayer`, and encodes/resizes to WebP (keeping all `PhotonImage` lifetimes internal via `using`).
- **`packages/emblem-renderer/src/browser.ts`** — Browser (`@repo/emblem-renderer/browser`). Decodes 8-bit RGBA PNGs in pure JS via `fast-png` (preserving un-premultiplied red masks on partial/zero-alpha background pixels; cached in memory by URL in `apps/gw2w2w/src/ui/designer/TextureCacheManager/textureCache.ts`), returning a `DecodedLayer` for `pixels.ts`.

**Layer indices** (from the GW2 API emblem layer arrays):

- Background: index `[0]`
- Foreground primary fill: index `[1]`
- Foreground secondary fill: index `[2]`

**Flip flags**: `FlipBackgroundHorizontal`, `FlipBackgroundVertical`, `FlipForegroundHorizontal`, `FlipForegroundVertical`

**Color blending**: GW2 texture red channel acts as an opacity mask for a flat RGB color (not a standard multiply blend). Foreground layers use the alpha channel normally.

## Caching Strategy

### Build ID Invalidation (`service-api`)

Static GW2 game data (colors, objectives, abilities, ranks, upgrades, emblem layers) is cached in R2 with a 30-day TTL (`CACHE_TTL.patch`). These collections are invalidated when ArenaNet releases a game patch.

**How it works:**

1. A Cron Trigger fires every 15 minutes (`*/15 * * * *`) and calls `checkBuildId` in `src/cron/buildWatcher.ts`
2. `checkBuildId` fetches `GET /v2/build` and compares the returned ID against `meta:build_id` in KV
3. If the ID changed: deletes all R2 keys in `STATIC_CACHE_KEYS`, purges edge-cached responses tagged `gw2-static` via `purgeStaticCache(ctx.cache)`, persists the new build ID to KV only if the purge succeeded (so failed or rate-limited purges retry on the next 15-minute run), and returns `true`
4. The `scheduled` handler in `src/index.ts` calls `ctx.waitUntil(warmStaticCaches(env))` when `true` is returned — re-fetching all collections fire-and-forget so no user ever sees a cold miss

**To add a new build-invalidated resource**, edit `src/cron/buildWatcher.ts` and the route:

- Add the R2 key string to `STATIC_CACHE_KEYS`
- Add the corresponding `(env) => getMyResource('all', env)` entry to `WARM_CACHE_FNS`
- Use `CACHE_TTL.patch` as the TTL in the resource's `withFilteredObjectCache` call
- Return the route response with `cachedJson(c, CACHE_TTL.patch.http, data, { tags: [STATIC_CACHE_TAG] })` so `purgeStaticCache` invalidates its edge cache entries on patch day

**To test locally:**

```
curl "http://127.0.0.1:8788/cdn-cgi/local/scheduled?cron=*/15+*+*+*+*"
```

(`cf dev` exposes this endpoint by default; `pnpm dev:seed` uses it to bootstrap MatchupPoller.)

### Native Workers Cache (`service-api`, `service-emblem`)

Both `service-api` and `service-emblem` enable Cloudflare's native **Workers Cache** in their `cloudflare.config.ts`, sitting in front of each Worker with automatic tiered caching, request collapsing, Service Binding caching, and per-version cache partitioning (so deploys never need manual cache version bumps). `gw2w2w` deliberately keeps Workers Cache **off** so static asset requests remain unbilled.

- **Opt-in by default**: Because Workers Cache applies RFC 9111 heuristic freshness (`200` → 2h, `404` → 3m) when `Cache-Control` is omitted, both Workers run a fail-safe middleware that sets `Cache-Control: no-store` on any response lacking an explicit `Cache-Control` header (and SSE streams in `MatchupPoller` explicitly return `Cache-Control: no-store`, since `no-cache` is not a bypass).
- **Build-tag and guild-tag purging**: `service-api` patch-cycle routes use `cachedJson(..., { tags: [STATIC_CACHE_TAG] })` from `src/lib/http-cache.ts` (`Cache-Tag: gw2-static`), purged via `ctx.cache.purge({ tags: ['gw2-static'] })` when `buildWatcher` detects a new GW2 build ID. Guild endpoints (`service-api` `/gw2/guild/:guildId` & `/gw2/guild/search`, `service-emblem` `/:guildId`) emit `Cache-Tag: guild-<lowercase-uuid>` (`guildCacheTag` in `@repo/utils`), purged via private `WorkerEntrypoint.purgeGuild(guildId)` Service Binding RPC triggered from `gw2w2w`'s rate-limited `/guilds/:guildId` `POST` action.
- **Single-host isolation on `service-emblem`**: Workers Cache keys do not include `Host`. `service-emblem` binds only `emblem.gw2w2w.com`; legacy `guilds.gw2w2w.com` redirects are handled by Cloudflare Zone Redirect Rules so two hostnames never share a cached entrypoint.

### Server-side (R2 key format)

- `textures:<encodeURIComponent(gw2RenderUrl)>` — raw PNG ArrayBuffers, 1-year TTL
- `emblems:<guildId>:<size>` — rendered WebP bytes, 24h TTL. Every cold render writes `:128` (and encodes a requested non-128px size directly from the live composite); subsequent derived-size requests resize from the cached `:128` entry. Derived sizes copy the `:128` entry's expiry
- `guild:<guildId>` — Guild JSON, 24h TTL
- `backgrounds.json` / `foregrounds.json` — emblem layer definitions, 24h TTL
- KV: `guild-name:<name>` → guild ID, 24h TTL; `refresh-cooldown:<guildId>` → epoch-ms expiry, fixed 5-minute TTL (enforces per-guild Refresh Guild cooldown; excluded from jitter)

All cache TTLs use ±10% random jitter to prevent thundering herd on mass expiry.

### Browser-side (designer)

- **Cache API** (`caches.open('gw2-textures-v1')`) — stores raw PNG responses from `/api/texture`
- **In-memory decoded-layer cache** (`decodedLayerCache` in `TextureCacheManager/textureCache.ts`) — caches decoded `DecodedLayer` promises by URL, coalescing concurrent preview renders and cleared by `clearTextureCache()`
- **`localStorage` key** `gw2-textures-cached` — marks when the full texture set has been downloaded, gates designer access

## Texture Proxy Route

`GET /api/texture?url=<encoded-url>` in `apps/gw2w2w` serves texture PNGs for the browser designer.

- Validates `url` is strictly `https://render.guildwars2.com/file/...` (SSRF prevention)
- Reads from `EMBLEM_ASSETS` R2 (shared with `service-emblem` — cache is pre-warmed by hotlink renders)
- Falls back to GW2 CDN on miss and writes to R2
