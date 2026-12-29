import { bindings, defineConfig } from 'cf/config';

import { EMBLEM_ASSETS_BUCKET, GUILD_LOOKUP_KV_ID, GW2_API_BASE } from '@repo/cloudflare-resources';

export default defineConfig({
  worker: {
    name: 'service-emblem',
    compatibilityDate: '2026-03-10',
    compatibilityFlags: ['temporal'],
    entrypoint: 'src/index.ts',
    cache: {
      enabled: true,
    },
    // Route cache-miss invocations closer to R2 and service-api; cache hits stay at the edge via Workers Cache.
    placement: {
      mode: 'smart',
    },
    observability: {
      logs: {
        enabled: true,
        invocationLogs: true,
      },
    },
    domains: ['emblem.gw2w2w.com'],
    env: {
      GW2_API_BASE: bindings.text(GW2_API_BASE),
      // Turns off hono/logger's ANSI colours (Hono checks the binding exists, not its value). Since
      // wrangler 4.172 the runtime escapes ESC in console output, so dev printed the codes as
      // literal "\u001b[32m", and Workers Logs stores them as raw escape text either way.
      NO_COLOR: bindings.text('1'),
      EMBLEM_ENGINE_GUILD_LOOKUP: bindings.kv({
        id: GUILD_LOOKUP_KV_ID,
      }),
      EMBLEM_ASSETS: bindings.r2({
        name: EMBLEM_ASSETS_BUCKET,
      }),
      SERVICE_API: bindings.worker({
        worker: 'service-api',
      }),
    },
  },
});
