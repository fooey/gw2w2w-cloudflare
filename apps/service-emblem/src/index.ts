import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { csrf } from 'hono/csrf';
import { etag } from 'hono/etag';
import { logger } from 'hono/logger';
import { secureHeaders } from 'hono/secure-headers';

import { days } from '@repo/service-api/lib/resources/constants';
import { allowedCsrf, allowedOrigin } from '@repo/utils/routing/security';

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
    // Workers Cache keys do not include Host, and responses without Cache-Control default to
    // RFC 9111 heuristic freshness (2h on 200, 3m on 404). Default unannotated responses to
    // `no-store` and always vary on Host so emblem.gw2w2w.com and guilds.gw2w2w.com never collide.
    const needsNoStore = !c.res.headers.has('Cache-Control');
    const vary = c.res.headers.get('Vary') ?? '';
    const needsVaryHost = !vary.split(',').some((token) => token.trim().toLowerCase() === 'host');

    if (needsNoStore || needsVaryHost) {
      c.res = new Response(c.res.body, c.res);
      if (needsNoStore) c.header('Cache-Control', 'no-store');
      if (needsVaryHost) c.header('Vary', 'Host', { append: true });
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
  .get('*', async (c, next) => {
    const host = c.req.header('host');

    if (host === 'guilds.gw2w2w.com') {
      c.header('Cache-Control', DAILY_CACHE_CONTROL);
      if (c.req.path.startsWith('/guilds/')) {
        const url = new URL(c.req.url);
        url.host = 'gw2w2w.com';
        return c.redirect(url.toString(), 301);
      }
      const url = new URL(c.req.url);
      url.host = 'emblem.gw2w2w.com';
      return c.redirect(url.toString(), 302);
    }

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
  .get('/guilds/*', (c) => {
    const [guildId] = c.req.path.replace(/^\/guilds\//u, '').split('/');
    c.header('Cache-Control', DAILY_CACHE_CONTROL);
    return c.redirect(`https://emblem.gw2w2w.com/${guildId}`, 308);
  })
  .get('/short/:guildId', (c) => {
    const { guildId } = c.req.param();
    c.header('Cache-Control', DAILY_CACHE_CONTROL);
    return c.redirect(`/${guildId}`, 308);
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

// EXPORT THE APP TYPE (Crucial for RPC)
export type ServiceEmblemAppType = typeof app;

// Default Export for Cloudflare
export default app;
