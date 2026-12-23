import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import { buildCacheControl, cachedJson, STATIC_CACHE_TAG } from './http-cache';

describe('buildCacheControl', () => {
  it('formats max-age and optional stale directives', () => {
    expect(buildCacheControl(60)).toBe('public, max-age=60');
    expect(buildCacheControl(20, { staleWhileRevalidate: 20, staleIfError: 300 })).toBe(
      'public, max-age=20, stale-while-revalidate=20, stale-if-error=300',
    );
  });
});

describe('cachedJson', () => {
  it('sets Cache-Control and optional Cache-Tag on JSON responses', async () => {
    const app = new Hono()
      .get('/static', (c) => cachedJson(c, 86_400, { ok: true }, { tags: [STATIC_CACHE_TAG] }))
      .get('/live', (c) => cachedJson(c, 20, { live: true }, { staleWhileRevalidate: 20, staleIfError: 300 }));

    const staticRes = await app.request('/static');

    expect(staticRes.status).toBe(200);
    expect(staticRes.headers.get('Cache-Control')).toBe('public, max-age=86400');
    expect(staticRes.headers.get('Cache-Tag')).toBe('gw2-static');
    expect(JSON.parse(await staticRes.text())).toStrictEqual({ ok: true });

    const liveRes = await app.request('/live');

    expect(liveRes.status).toBe(200);
    expect(liveRes.headers.get('Cache-Control')).toBe(
      'public, max-age=20, stale-while-revalidate=20, stale-if-error=300',
    );
    expect(liveRes.headers.get('Cache-Tag')).toBeNull();
    expect(JSON.parse(await liveRes.text())).toStrictEqual({ live: true });
  });
});
