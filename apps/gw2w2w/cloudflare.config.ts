import { bindings, defineConfig } from 'cf/config';

import { EMBLEM_ASSETS_BUCKET, GUILD_LOOKUP_KV_ID, GW2_API_BASE } from '@repo/cloudflare-resources';

export default defineConfig({
  worker: {
    name: 'gw2w2w-cloudflare',
    compatibilityDate: '2026-01-01',
    compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public', 'temporal'],
    entrypoint: './workers/app.ts',
    limits: {
      cpuMs: 100,
      subrequests: 1000,
    },
    observability: {
      enabled: false,
      headSamplingRate: 1,
      logs: {
        enabled: true,
        headSamplingRate: 1,
        persist: true,
        invocationLogs: true,
      },
      traces: {
        enabled: false,
        persist: true,
        headSamplingRate: 1,
      },
    },
    domains: ['gw2w2w.com', 'www.gw2w2w.com'],
    env: {
      GW2_API_BASE: bindings.text(GW2_API_BASE),
      EMBLEM_ENGINE_GUILD_LOOKUP: bindings.kv({
        id: GUILD_LOOKUP_KV_ID,
      }),
      EMBLEM_ASSETS: bindings.r2({
        name: EMBLEM_ASSETS_BUCKET,
      }),
      // Not referenced by any code today. Carried over from wrangler.toml for parity; if it comes
      // back into use, prefer `ctx.exports.default`, which (unlike a named-Worker binding) stays
      // inside a Worker Preview instead of reaching the production deployment.
      WORKER_SELF_REFERENCE: bindings.worker({
        worker: 'gw2w2w-cloudflare',
      }),
      SERVICE_EMBLEM: bindings.worker({
        worker: 'service-emblem',
      }),
      SERVICE_API: bindings.worker({
        worker: 'service-api',
      }),
      // Scoped strictly to POST /guilds/:guildId guild-refresh actions (not applied globally).
      GUILD_REFRESH_LIMITER: bindings.rateLimit({
        namespace: '1001',
        simple: {
          limit: 5,
          period: 60,
        },
      }),
    },
  },
});
