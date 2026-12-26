# service-emblem

Hono Worker that renders Guild Wars 2 guild emblems as WebP images. Fetches guild and layer data from `service-api` via Service Binding, composites emblems using Photon WASM, and caches results in R2.

**Production:** `emblem.gw2w2w.com` (legacy `guilds.gw2w2w.com` redirects are handled by Cloudflare Zone Redirect Rules)

## Local Development

```sh
pnpm dev    # starts cf dev (Vite + the Cloudflare Vite plugin) on 127.0.0.1:8787
```

Worker configuration lives in `cloudflare.config.ts` (the cf CLI); dev-server settings in `vite.config.ts`. Requires `service-api` running on port 8788 (accessed via Service Binding in production, RPC client locally).

## Endpoints

| Route                  | Description                                                                                                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/:guildId`            | Render emblem by guild ID (UUID) or guild name                                                                                                                                          |
| `/:guildId/:size.webp` | Redirects to canonical URL with `?size=` query param                                                                                                                                    |
| `/custom`              | Render custom emblem from query params: `background_id`, `background_color_id`, `foreground_id`, `foreground_primary_color_id`, `foreground_secondary_color_id`, `flags_flip_*`, `size` |
| `/guilds/*`            | Legacy redirect to `/:guildId`                                                                                                                                                          |
| `/short/:guildId`      | Short URL redirect                                                                                                                                                                      |

## Architecture

### Rendering Pipeline

1. Resolve guild ID (UUID passthrough or name search via `service-api`)
2. Check R2 cache (`EMBLEM_ASSETS`) by key `emblems:{guildId}:{size}` with TTL in `customMetadata.expiresAt`
3. On miss: fetch guild spec + emblem layers + colors from `service-api`
4. Composite and encode layers using `@repo/emblem-renderer/server` (Photon WASM PNG decode/resize/WebP encode + `pixels.ts` compositor)
5. Write rendered WebP to R2 via `waitUntil` (non-blocking), return to client immediately

### Bindings

| Binding                      | Type    | Purpose                         |
| ---------------------------- | ------- | ------------------------------- |
| `SERVICE_API`                | Service | Fetches guild/emblem/color data |
| `EMBLEM_ENGINE_GUILD_LOOKUP` | KV      | Guild emblem spec cache         |
| `EMBLEM_ASSETS`              | R2      | Rendered emblem cache           |

### Service API Integration

Uses Hono RPC (`hc`) via the `SERVICE_API` Service Binding for typed, zero-latency calls to `service-api`. The `getApiClient()` helper configures `SERVICE_API.fetch` as the custom fetch implementation.

### Caching & Placement

- **Native Workers Cache:** Tiered, request-collapsing edge cache in front of the Worker (unannotated errors default to `no-store`)
- **Smart Placement:** Enabled (`placement: { mode: 'smart' }`) so cache-miss renders execute closer to R2 and `service-api`, while cache hits stay at the edge
- **In-isolate memory caches (`lib/api.ts`):** Warm isolates retain immutable raw PNG textures in a plain `Map` (hard-capped at 8 MiB; full catalog is ~3.1 MB) and static `Color` / `Emblem` layer definitions in 30-minute TTL `Map`s (~220 KB total); mutable guild specs and rendered WebPs are never isolate-cached
- **R2 object cache:** Rendered emblems stored with `expiresAt` in custom metadata
- **Guild emblems (`/:guildId`):** Served with `Cache-Control: public, max-age=86400` (24h)
- **Custom emblems (`/custom`):** Served with `Cache-Control: public, max-age=31536000, immutable` (1 year)

## Testing

```sh
pnpm test         # run once
pnpm test:watch   # watch mode
```

Tests cover `/robots.txt` and `/favicon.ico` smoke checks, `lib/api` error/fallback handling, `lib/emblem-cache` R2 expiry logic, and `routes/emblem` caching, `/custom`, and redirect behavior. Photon WASM is stubbed via `__mocks__/cf-wasm-photon.ts`.
