// Renamed because import/no-commonjs reads a bare `exports.x(...)` call as CommonJS.
import { bindings, defineConfig, exports as workerExports, triggers } from 'cf/config';

import {
  EMBLEM_ASSETS_BUCKET,
  GUILD_LOOKUP_KV_ID,
  GW2_API_BASE,
  WVW_EVENTS_DB_ID,
  WVW_EVENTS_DB_NAME,
} from '@repo/cloudflare-resources';

export default defineConfig({
  worker: {
    name: 'service-api',
    compatibilityDate: '2026-01-01',
    compatibilityFlags: ['temporal'],
    entrypoint: 'src/index.ts',
    cache: {
      enabled: true,
    },
    // Route cache-miss invocations near R2, D1, MatchupPoller DO, and upstream/proxy endpoints;
    // cache hits stay at the edge via Workers Cache.
    placement: {
      mode: 'smart',
    },
    observability: {
      logs: {
        enabled: true,
        invocationLogs: true,
      },
    },
    domains: ['api.gw2w2w.com'],
    triggers: [triggers.scheduled({ schedule: '*/15 * * * *' }), triggers.scheduled({ schedule: '*/1 * * * *' })],
    env: {
      GW2_API_BASE: bindings.text(GW2_API_BASE),
      GW2_PROXY_BASE: bindings.text('https://czt-proxy.gw2w2w.com/v2'),
      // Secrets: values come from .dev.vars locally and from `cf workers secrets update <NAME>
      // --worker service-api` in production. They must be declared here — unlike wrangler dev,
      // cf dev only passes .dev.vars entries that the config declares.
      GW2_API_KEY: bindings.secret(), // GW2 API key
      GW2_PROXY_SHARED_KEY: bindings.secret(), // shared key for the czt-proxy GW2 API proxy
      // Turns off hono/logger's ANSI colours (Hono checks the binding exists, not its value). Since
      // wrangler 4.172 the runtime escapes ESC in console output, so dev printed the codes as
      // literal "\u001b[32m", and Workers Logs stores them as raw escape text either way.
      NO_COLOR: bindings.text('1'),
      // Migrations live in ./migrations, the default for `cf d1 migrations apply`.
      WVW_DB: bindings.d1({
        name: WVW_EVENTS_DB_NAME,
        id: WVW_EVENTS_DB_ID,
      }),
      EMBLEM_ENGINE_GUILD_LOOKUP: bindings.kv({
        id: GUILD_LOOKUP_KV_ID,
      }),
      EMBLEM_ASSETS: bindings.r2({
        name: EMBLEM_ASSETS_BUCKET,
      }),
      // Named-Worker binding to this Worker's own Durable Object. In a Worker Preview it still
      // targets the production namespace (per the cf docs), so previews would share the live
      // MatchupPoller. `ctx.exports.MatchupPoller` stays inside the Preview — switch to it before
      // enabling preview builds for this Worker.
      MATCHUP_POLLER: bindings.durableObject({
        worker: 'service-api',
        exportName: 'MatchupPoller',
      }),
    },
    // Replaces wrangler's `[[migrations]] tag = "v1", new_sqlite_classes = ["MatchupPoller"]`.
    // Storage must stay "sqlite": a namespace's storage type can't change once it exists.
    exports: {
      MatchupPoller: workerExports.durableObject({ storage: 'sqlite' }),
    },
  },
});
