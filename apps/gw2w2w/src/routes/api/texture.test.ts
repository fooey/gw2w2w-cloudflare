import { RouterContextProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { cloudflareContext } from '#lib/cloudflare-context';

import { loader } from './texture';

// Valid minimal 1x1 transparent PNG (67 bytes).
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49,
  0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00,
  0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

const TEXTURE_URL = 'https://render.guildwars2.com/file/ABC123/455157.png';

function makeContext(cachedBytes?: ArrayBuffer | null, putImpl?: () => Promise<unknown>) {
  const get = vi.fn<() => Promise<{ arrayBuffer: () => Promise<ArrayBuffer> } | null>>(async () =>
    cachedBytes === undefined || cachedBytes === null ? null : { arrayBuffer: async () => cachedBytes },
  );
  const put = vi.fn<() => Promise<unknown>>(putImpl ?? (async () => null));
  const pending: Promise<unknown>[] = [];
  const waitUntil = vi.fn<(promise: Promise<unknown>) => void>((promise) => {
    pending.push(promise);
  });
  const ctx = {
    waitUntil,
  } as unknown as ExecutionContext;
  const env = {
    EMBLEM_ASSETS: { get, put },
  } as unknown as CloudflareEnv;

  const context = new RouterContextProvider();
  context.set(cloudflareContext, { env, ctx });

  return {
    context,
    get,
    put,
    waitUntil,
    flushWaitUntil: async () => Promise.all(pending),
  };
}

function makeRequest(urlParam?: string): Request {
  const target = new URL('https://gw2w2w.com/api/texture');
  if (urlParam !== undefined) {
    target.searchParams.set('url', urlParam);
  }
  return new Request(target);
}

describe('api/texture loader', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects missing, non-GW2, or traversal texture URLs with 400', async () => {
    const { context } = makeContext();

    const missing = await loader({ request: makeRequest(), context } as never);
    const wrongHost = await loader({ request: makeRequest('https://example.com/file/a.png'), context } as never);
    const traversal = await loader({
      request: makeRequest('https://render.guildwars2.com/file/%2e%2e%2fsecret.png'),
      context,
    } as never);

    expect(missing.status).toBe(400);
    expect(wrongHost.status).toBe(400);
    expect(traversal.status).toBe(400);
  });

  it('serves a valid cached PNG from R2 without calling fetch', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const { context, put } = makeContext(new Uint8Array(PNG_BYTES).buffer);

    const res = await loader({ request: makeRequest(TEXTURE_URL), context } as never);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toContain('immutable');
    expect([...new Uint8Array(await res.arrayBuffer())]).toStrictEqual([...PNG_BYTES]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it('refetches from CDN and updates R2 when the cached entry is empty', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(PNG_BYTES, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { context, put, waitUntil, flushWaitUntil } = makeContext(new ArrayBuffer(0));

    const res = await loader({ request: makeRequest(TEXTURE_URL), context } as never);

    expect(waitUntil).toHaveBeenCalledTimes(1);

    await flushWaitUntil();

    expect(res.status).toBe(200);
    expect([...new Uint8Array(await res.arrayBuffer())]).toStrictEqual([...PNG_BYTES]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('refetches from CDN and updates R2 when the cached entry is a truncated PNG', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(PNG_BYTES, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const truncated = new Uint8Array(PNG_BYTES.subarray(0, -4)).buffer;
    const { context, put, waitUntil, flushWaitUntil } = makeContext(truncated);

    const res = await loader({ request: makeRequest(TEXTURE_URL), context } as never);

    expect(waitUntil).toHaveBeenCalledTimes(1);

    await flushWaitUntil();

    expect(res.status).toBe(200);
    expect([...new Uint8Array(await res.arrayBuffer())]).toStrictEqual([...PNG_BYTES]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('returns 404 when the upstream CDN responds with a non-OK status', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('Not Found', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    const { context, put } = makeContext(null);

    const res = await loader({ request: makeRequest(TEXTURE_URL), context } as never);

    expect(res.status).toBe(404);
    expect(put).not.toHaveBeenCalled();
  });

  it('returns 502 without writing to R2 when the upstream returns invalid PNG bytes', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('<html>503</html>', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { context, put } = makeContext(null);

    const res = await loader({ request: makeRequest(TEXTURE_URL), context } as never);

    expect(res.status).toBe(502);
    expect(put).not.toHaveBeenCalled();
  });

  it('logs a warning and still returns the texture when the background R2 write fails', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(PNG_BYTES, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { context, waitUntil, flushWaitUntil } = makeContext(null, async () => {
      throw new Error('R2 internal error (10001)');
    });

    const res = await loader({ request: makeRequest(TEXTURE_URL), context } as never);

    expect(waitUntil).toHaveBeenCalledTimes(1);

    await flushWaitUntil();

    expect(res.status).toBe(200);
    expect([...new Uint8Array(await res.arrayBuffer())]).toStrictEqual([...PNG_BYTES]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});
