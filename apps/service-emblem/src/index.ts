import { WorkerEntrypoint } from 'cloudflare:workers';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { csrf } from 'hono/csrf';
import { etag } from 'hono/etag';
import { logger } from 'hono/logger';
import { secureHeaders } from 'hono/secure-headers';

import type { GuildPurgeResult } from '@repo/utils';
import { days } from '@repo/service-api/lib/resources/constants';
import { allowedCsrf, allowedOrigin } from '@repo/utils/routing/security';

import { purgeEmblemCache } from '#lib/emblem-cache';
import { serviceEmblemRoute } from '#routes/emblem';

export interface ErrorPayload {
  message: string;
  status: number;
}

export interface CloudflareEnv {
  EMBLEM_ENGINE_GUILD_LOOKUP: KVNamespace;
  EMBLEM_ASSETS: R2Bucket;
  SERVICE_API: Fetcher;
}

const DAILY_CACHE_CONTROL = `public, max-age=${days(1)}`;

const app = new Hono<{ Bindings: CloudflareEnv }>()
  .use(logger())
  .use('*', async (c, next) => {
    // eslint-disable-next-line node/callback-return -- Hono's async middleware `next()` isn't a Node-style callback; code after it is expected.
    await next();
    // Workers Cache applies RFC 9111 heuristic freshness (2h on 200, 3m on 404) when Cache-Control
    // is omitted. Default unannotated responses to `no-store` so caching is strictly opt-in.
    if (!c.res.headers.has('Cache-Control')) {
      c.res = new Response(c.res.body, c.res);
      c.header('Cache-Control', 'no-store');
    }
  })
  .use('*', etag())
  .use(
    '*',
    secureHeaders({
      crossOriginResourcePolicy: 'cross-origin', // Required for serving images to other origins
    }),
  )
  .use(
    '*',
    cors({
      origin: (origin, c) => allowedOrigin(origin, c.req.header('host')),
    }),
  )
  .use(
    csrf({
      origin: (origin, c) => allowedCsrf(origin, c.req.header('host')),
    }),
  )
  .use('*', async (c, next) => {
    c.header('X-Robots-Tag', 'noindex, nofollow');
    return next();
  })
  .get('/robots.txt', (c) => {
    c.header('Cache-Control', DAILY_CACHE_CONTROL);
    return c.text('User-agent: *\nDisallow: /\n');
  })
  .get('/favicon.ico', (c) => {
    c.header('Cache-Control', DAILY_CACHE_CONTROL);
    return c.redirect('/97C007DC-87D5-E311-9621-AC162DAE8ACD', 302);
  })
  .get('/guilds/:guildId/*', (c) => {
    const { guildId } = c.req.param();
    c.header('Cache-Control', DAILY_CACHE_CONTROL);
    return c.redirect(`https://emblem.gw2w2w.com/${encodeURIComponent(guildId)}`, 308);
  })
  .get('/short/:guildId', (c) => {
    const { guildId } = c.req.param();
    c.header('Cache-Control', DAILY_CACHE_CONTROL);
    return c.redirect(`/${encodeURIComponent(guildId)}`, 308);
  })
  .get('/api/emblem', (c) => {
    const url = new URL(c.req.url);
    url.pathname = '/custom';
    c.header('Cache-Control', DAILY_CACHE_CONTROL);
    return c.redirect(url.toString(), 308);
  })
  .route('/', serviceEmblemRoute);

app.notFound((c) => c.json({ error: { message: 'Not Found', status: 404 } }, 404));

// eslint-disable-next-line promise/prefer-await-to-callbacks -- Hono's .onError() is a synchronous handler-registration API, not callback-style async code.
app.onError((err, c) => {
  console.error(err);
  c.header('Cache-Control', 'no-store');
  return c.json({ error: { message: 'Internal Server Error', status: 500 } }, 500);
});

export { app };

// EXPORT THE APP TYPE (Crucial for RPC)
export type ServiceEmblemAppType = typeof app;

export default class ServiceEmblemWorker extends WorkerEntrypoint<CloudflareEnv> {
  public override fetch(request: Request): Response | Promise<Response> {
    return app.fetch(request, this.env, this.ctx);
  }

  /**
   * Private Service Binding RPC entrypoint for targeted emblem invalidation.
   * Bypassed by Workers Cache automatically (only HTTP `fetch` is cached).
   */
  public async purgeGuild(guildId: string): Promise<GuildPurgeResult> {
    return purgeEmblemCache(guildId, this.env.EMBLEM_ASSETS, this.ctx.cache);
  }
}
