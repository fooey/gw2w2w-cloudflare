import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { WorkerEntrypoint } from 'cloudflare:workers';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { csrf } from 'hono/csrf';
import { logger } from 'hono/logger';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';

import type { GuildPurgeResult } from '@repo/utils';
import { allowedCsrf, allowedOrigin } from '@repo/utils';

import { checkBuildId, warmStaticCaches } from './cron/buildWatcher';
import { checkGw2Health } from './cron/gw2HealthCheck';
import { GW2RateLimitError } from './lib/resources/api';
import { days } from './lib/resources/constants';
import { purgeGuildCache } from './lib/resources/guild';
import { apiGw2Route } from './routes/gw2';
import { createOpenAPIRoutes } from './routes/openapi';
import { apiWvwRoute } from './routes/wvw';

export { MatchupPoller } from './durable-objects/MatchupPoller';

export const ErrorPayloadSchema = z.object({
  message: z.string(),
  // zod can only runtime-check the numeric range; asserting the precise ContentfulStatusCode
  // literal union would require listing every valid HTTP status code explicitly.
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  statusCode: z.number().int().min(100).max(599) as z.ZodType<ContentfulStatusCode>,
  url: z.string(),
  service: z.string(),
});

export type ErrorPayload = z.infer<typeof ErrorPayloadSchema>;

export interface CloudflareEnv {
  EMBLEM_ENGINE_GUILD_LOOKUP: KVNamespace;
  EMBLEM_ASSETS: R2Bucket;
  GW2_API_BASE: string;
  GW2_API_KEY?: string;
  GW2_PROXY_BASE: string;
  GW2_PROXY_SHARED_KEY?: string;
  WVW_DB: D1Database;
  MATCHUP_POLLER: DurableObjectNamespace;
}

const app = new Hono<{ Bindings: CloudflareEnv }>()
  .use(logger())
  .use('*', async (c, next) => {
    // eslint-disable-next-line node/callback-return -- Hono's async middleware `next()` isn't a Node-style callback; code after it is expected.
    await next();
    // Workers Cache applies RFC 9111 heuristic freshness (2h on 200, 3m on 404) when Cache-Control
    // is omitted. Default unannotated responses to `no-store` so caching is strictly opt-in, and
    // clone when mutating headers so immutable responses (e.g. DO stub.fetch) stay safe.
    const needsNoStore = !c.res.headers.has('Cache-Control');
    const vary = c.res.headers.get('Vary') ?? '';
    const needsVaryOrigin = !vary.split(',').some((token) => token.trim().toLowerCase() === 'origin');

    if (needsNoStore || needsVaryOrigin) {
      c.res = new Response(c.res.body, c.res);
      if (needsNoStore) c.header('Cache-Control', 'no-store');
      if (needsVaryOrigin) c.header('Vary', 'Origin', { append: true });
    }
  })
  .use('*', secureHeaders())
  .use('*', cors({ origin: (origin, c) => allowedOrigin(origin, c.req.header('host')) }))
  .use(csrf({ origin: (origin, c) => allowedCsrf(origin, c.req.header('host')) }))
  .use('*', async (c, next) => {
    c.header('X-Robots-Tag', 'noindex, nofollow');
    return next();
  })
  .get('/robots.txt', (c) => {
    c.header('Cache-Control', `public, max-age=${days(1)}`);
    return c.text('User-agent: *\nDisallow: /\n');
  })
  .get('/favicon.ico', (c) => c.newResponse(null, 404))
  .route('/gw2', apiGw2Route)
  .route('/wvw', apiWvwRoute)
  .notFound((c) => {
    const payload: ErrorPayload = {
      message: 'Not Found',
      statusCode: 404,
      url: new URL(c.req.url).pathname,
      service: 'service-api',
    };
    return c.json(payload, payload.statusCode);
  })
  // eslint-disable-next-line promise/prefer-await-to-callbacks -- Hono's .onError() is a synchronous handler-registration API, not callback-style async code.
  .onError((err, c) => {
    c.header('Cache-Control', 'no-store');
    if (err instanceof GW2RateLimitError) {
      const retryAfter = Math.ceil(err.retryAfterMs / 1000);
      c.header('Retry-After', String(retryAfter));
      const payload: ErrorPayload = {
        message: 'GW2 API rate limited — try again later',
        statusCode: 503,
        url: new URL(c.req.url).pathname,
        service: 'service-api',
      };
      return c.json(payload, 503);
    }
    console.error(err);
    const payload: ErrorPayload = {
      message: 'Internal Server Error',
      statusCode: 500,
      url: new URL(c.req.url).pathname,
      service: 'service-api',
    };
    return c.json(payload, payload.statusCode);
  });

// eslint-disable-next-line typescript/no-unsafe-class-instance-assignment -- `app` is the `new Hono()` instance; Hono's chained builder methods return that same object, which this rule can't see through.
app.route('', createOpenAPIRoutes(app));

export { app };
export type ServiceApiAppType = typeof app;

export default class ServiceApiWorker extends WorkerEntrypoint<CloudflareEnv> {
  public override fetch(request: Request): Response | Promise<Response> {
    return app.fetch(request, this.env, this.ctx);
  }

  public override async scheduled(controller: ScheduledController): Promise<void> {
    if (controller.cron === '*/1 * * * *') {
      this.ctx.waitUntil(checkGw2Health(this.env));
      return;
    }

    if (controller.cron === '*/15 * * * *') {
      const didInvalidate = await checkBuildId(this.env, this.ctx.cache);
      if (didInvalidate) {
        this.ctx.waitUntil(warmStaticCaches(this.env));
      }
      // Ensure the MatchupPoller DO is awake. The DO schedules its own alarm loop;
      // this fetch is only needed if the DO has been evicted and the alarm has lapsed.
      // Waking it is the constructor's job, so any request does; /status is a handled,
      // side-effect-free path, so the ping logs a 200 instead of a 404 every 15 minutes.
      this.ctx.waitUntil(this.env.MATCHUP_POLLER.getByName('global').fetch('https://internal/status'));
      return;
    }

    console.warn(`[scheduled] Unrecognized cron pattern: ${controller.cron}`);
  }

  /**
   * Private Service Binding RPC entrypoint for targeted guild invalidation.
   * Bypassed by Workers Cache automatically (only HTTP `fetch` is cached).
   */
  public async purgeGuild(guildId: string, guildName?: string): Promise<GuildPurgeResult> {
    return purgeGuildCache(guildId, this.env, guildName, this.ctx.cache);
  }
}
