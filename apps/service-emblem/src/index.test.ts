import { describe, expect, it } from 'vitest';

import app from './index';

describe('service-emblem smoke tests', () => {
  it('GET /robots.txt returns 200 text/plain with cache headers and Vary: Host', async () => {
    const res = await app.request('/robots.txt');

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
    expect(res.headers.get('vary')).toContain('Host');
  });

  it('GET /favicon.ico redirects with cache headers', async () => {
    const res = await app.request('/favicon.ico');

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('97C007DC-87D5-E311-9621-AC162DAE8ACD');
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
  });

  it('redirects legacy guilds.gw2w2w.com requests and varies on Host', async () => {
    const res = await app.request('https://guilds.gw2w2w.com/97C007DC-87D5-E311-9621-AC162DAE8ACD', {
      headers: { host: 'guilds.gw2w2w.com' },
    });

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://emblem.gw2w2w.com/97C007DC-87D5-E311-9621-AC162DAE8ACD');
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
    expect(res.headers.get('vary')).toContain('Host');
  });

  it('defaults unannotated error responses to Cache-Control: no-store', async () => {
    const res = await app.request('/some-guild/999.webp');

    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
