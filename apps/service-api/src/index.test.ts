import { describe, expect, it, vi } from 'vitest';

import worker from './index';
import { GW2RateLimitError } from './lib/resources/api';

describe('service-api smoke tests', () => {
  it('GET /robots.txt returns 200 text/plain with cache headers and Vary: Origin', async () => {
    const res = await worker.fetch(new Request('http://localhost/robots.txt'));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
    expect(res.headers.get('vary')).toContain('Origin');
  });

  it('GET /doc returns 200 JSON with 1h Cache-Control', async () => {
    const res = await worker.fetch(new Request('http://localhost/doc'));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('cache-control')).toBe('public, max-age=3600');
  });

  it('GET /scalar returns 200 HTML with 1h Cache-Control', async () => {
    const res = await worker.fetch(new Request('http://localhost/scalar'));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toBe('public, max-age=3600');
  });

  it('GET /favicon.ico returns 404 with no-store', async () => {
    const res = await worker.fetch(new Request('http://localhost/favicon.ico'));

    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('GET unknown route returns 404 JSON with expected shape and no-store', async () => {
    const res = await worker.fetch(new Request('http://localhost/does-not-exist'));

    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');

    const body = await res.json();

    expect(body).toHaveProperty('message');
    expect(body).toHaveProperty('statusCode', 404);
    expect(body).toHaveProperty('service', 'service-api');
  });

  it('returns 500 with Cache-Control: no-store when a route throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = {
      WVW_DB: {
        prepare: () => {
          throw new Error('D1 unavailable');
        },
      },
    };

    const res = await worker.fetch(new Request('http://localhost/wvw/matches'), env);

    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(JSON.parse(await res.text())).toMatchObject({ statusCode: 500, service: 'service-api' });
  });

  it('returns 503 with Cache-Control: no-store and Retry-After on GW2RateLimitError', async () => {
    const env = {
      WVW_DB: {
        prepare: () => {
          throw new GW2RateLimitError(5000);
        },
      },
    };

    const res = await worker.fetch(new Request('http://localhost/wvw/matches'), env);

    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('retry-after')).toBe('5');
    expect(JSON.parse(await res.text())).toMatchObject({ statusCode: 503, service: 'service-api' });
  });
});
