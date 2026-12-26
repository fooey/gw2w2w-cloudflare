import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CacheProviders } from '#lib/resources/index';

import { getTextureArrayBuffer } from './texture';

// Valid minimal 1x1 transparent PNG (67 bytes).
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49,
  0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00,
  0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

function toBytes(buffer: ArrayBuffer | null): number[] {
  return buffer === null ? [] : [...new Uint8Array(buffer)];
}

function makeStore(initial?: ArrayBuffer | null, putImpl?: () => Promise<unknown>) {
  const get = vi.fn<() => Promise<{ arrayBuffer: () => Promise<ArrayBuffer> } | null>>(async () =>
    initial === undefined || initial === null ? null : { arrayBuffer: async () => initial },
  );
  const put = vi.fn<() => Promise<unknown>>(putImpl ?? (async () => null));
  return {
    objectStore: { get, put } as unknown as CacheProviders['objectStore'],
    get,
    put,
  };
}

describe('getTextureArrayBuffer', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns null for null or empty url', async () => {
    const { objectStore, get } = makeStore();

    await expect(getTextureArrayBuffer(null, objectStore)).resolves.toBeNull();
    await expect(getTextureArrayBuffer('', objectStore)).resolves.toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it('returns cached non-empty bytes from R2 without calling fetch', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const { objectStore } = makeStore(new Uint8Array(PNG_BYTES).buffer);

    const result = await getTextureArrayBuffer('https://render.guildwars2.com/file/abc/hit.png', objectStore);

    expect(toBytes(result)).toStrictEqual([...PNG_BYTES]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refetches from CDN when cached R2 entry is empty (0 bytes)', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(PNG_BYTES, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { objectStore, put } = makeStore(new ArrayBuffer(0));

    const result = await getTextureArrayBuffer('https://render.guildwars2.com/file/abc/zero-r2.png', objectStore);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledTimes(1);
    expect(toBytes(result)).toStrictEqual([...PNG_BYTES]);
  });

  it('throws without writing to R2 when CDN returns a non-OK status', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('Unavailable', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    const { objectStore, put } = makeStore(null);

    await expect(
      getTextureArrayBuffer('https://render.guildwars2.com/file/abc/error-cdn.png', objectStore),
    ).rejects.toThrow('Failed to fetch texture');
    expect(put).not.toHaveBeenCalled();
  });

  it('throws without writing to R2 when CDN returns an empty 200 body', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(new Uint8Array(0), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { objectStore, put } = makeStore(null);

    await expect(
      getTextureArrayBuffer('https://render.guildwars2.com/file/abc/zero-cdn.png', objectStore),
    ).rejects.toThrow('Upstream returned invalid PNG texture');
    expect(put).not.toHaveBeenCalled();
  });

  it('throws without writing to R2 when CDN returns HTML or a truncated PNG', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('<html><body>Maintenance</body></html>', { status: 200 }))
      .mockResolvedValueOnce(new Response(PNG_BYTES.subarray(0, -4), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { objectStore, put } = makeStore(null);

    await expect(
      getTextureArrayBuffer('https://render.guildwars2.com/file/abc/html-cdn.png', objectStore),
    ).rejects.toThrow('Upstream returned invalid PNG texture');
    await expect(
      getTextureArrayBuffer('https://render.guildwars2.com/file/abc/truncated-cdn.png', objectStore),
    ).rejects.toThrow('Upstream returned invalid PNG texture');
    expect(put).not.toHaveBeenCalled();
  });

  it('still returns fetched bytes when R2 put throws a transient error', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(PNG_BYTES, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { objectStore } = makeStore(null, async () => {
      throw new Error('R2 internal error (10001)');
    });

    const result = await getTextureArrayBuffer('https://render.guildwars2.com/file/abc/put-fail.png', objectStore);

    expect(toBytes(result)).toStrictEqual([...PNG_BYTES]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('coalesces concurrent loads for the same texture url', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const pending = Promise.withResolvers<Response>();
    const fetchMock = vi.fn<typeof fetch>(async () => pending.promise);
    vi.stubGlobal('fetch', fetchMock);
    const { objectStore } = makeStore(null);
    const url = 'https://render.guildwars2.com/file/abc/coalesce.png';

    const calls = Promise.all([getTextureArrayBuffer(url, objectStore), getTextureArrayBuffer(url, objectStore)]);
    pending.resolve(new Response(PNG_BYTES, { status: 200 }));

    const [a, b] = await calls;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(toBytes(a)).toStrictEqual([...PNG_BYTES]);
    expect(toBytes(b)).toStrictEqual([...PNG_BYTES]);
  });
});
