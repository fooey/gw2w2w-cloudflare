import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DecodedLayer } from '@repo/emblem-renderer/pixels';
import { decodeLayer } from '@repo/emblem-renderer/browser';

import { clearTextureCache, fetchDecodedLayer } from './textureCache';

vi.mock(import('@repo/emblem-renderer/browser'), () => ({
  decodeLayer: vi.fn<typeof decodeLayer>(),
}));

function makeDecodedLayer(marker: number): DecodedLayer {
  const data = new Uint8Array([marker, 0, 0, 255]);
  return { data, u32: new Uint32Array(data.buffer), width: 1, height: 1 };
}

function stubBrowserCaches(entries: ReadonlyMap<string, ArrayBuffer> = new Map()) {
  const match = vi.fn<(req: string) => Promise<Response | undefined>>(async (req) => {
    const buf = entries.get(req);
    return buf ? new Response(buf) : undefined;
  });
  const put = vi.fn<() => Promise<void>>(async () => {});
  const open = vi.fn<() => Promise<{ match: typeof match; put: typeof put }>>(async () => ({ match, put }));
  const del = vi.fn<() => Promise<boolean>>(async () => true);

  vi.stubGlobal('caches', { open, delete: del });
  vi.stubGlobal('localStorage', {
    getItem: vi.fn<() => string | null>(() => null),
    setItem: vi.fn<() => void>(),
    removeItem: vi.fn<() => void>(),
  });
  return { match, put, open, del };
}

describe('fetchDecodedLayer', () => {
  beforeEach(() => {
    stubBrowserCaches();
  });

  afterEach(async () => {
    await clearTextureCache();
    vi.unstubAllGlobals();
  });

  it('returns null for a null URL', async () => {
    await expect(fetchDecodedLayer(null)).resolves.toBeNull();
  });

  it('coalesces concurrent requests and caches decoded layers until clearTextureCache is called', async () => {
    const url = 'https://render.guildwars2.com/file/TEST/1.png';
    const proxyUrl = `/api/texture?url=${encodeURIComponent(url)}`;
    const { match, open } = stubBrowserCaches(new Map([[proxyUrl, new Uint8Array([1, 2, 3]).buffer]]));
    const layerA = makeDecodedLayer(10);
    const layerB = makeDecodedLayer(20);
    vi.mocked(decodeLayer).mockReturnValueOnce(layerA).mockReturnValueOnce(layerB);

    const [first, second] = await Promise.all([fetchDecodedLayer(url), fetchDecodedLayer(url)]);
    const third = await fetchDecodedLayer(url);

    expect(first).toBe(layerA);
    expect(second).toBe(layerA);
    expect(third).toBe(layerA);
    expect(open).toHaveBeenCalledTimes(1);
    expect(match).toHaveBeenCalledTimes(1);
    expect(decodeLayer).toHaveBeenCalledTimes(1);

    await clearTextureCache();
    const afterClear = await fetchDecodedLayer(url);

    expect(afterClear).toBe(layerB);
    expect(decodeLayer).toHaveBeenCalledTimes(2);
  });

  it('evicts failed decodes from the in-memory cache so later attempts can retry', async () => {
    const url = 'https://render.guildwars2.com/file/TEST/2.png';
    const proxyUrl = `/api/texture?url=${encodeURIComponent(url)}`;
    stubBrowserCaches(new Map([[proxyUrl, new Uint8Array([1, 2, 3]).buffer]]));
    const recovered = makeDecodedLayer(99);
    vi.mocked(decodeLayer)
      .mockImplementationOnce(() => {
        throw new Error('transient decode error');
      })
      .mockReturnValueOnce(recovered);

    await expect(fetchDecodedLayer(url)).rejects.toThrow('transient decode error');
    await expect(fetchDecodedLayer(url)).resolves.toBe(recovered);
    expect(decodeLayer).toHaveBeenCalledTimes(2);
  });

  it('recovers after a transient caches.open rejection', async () => {
    const url = 'https://render.guildwars2.com/file/TEST/3.png';
    const proxyUrl = `/api/texture?url=${encodeURIComponent(url)}`;
    const { open } = stubBrowserCaches(new Map([[proxyUrl, new Uint8Array([1, 2, 3]).buffer]]));
    const recovered = makeDecodedLayer(77);
    open.mockRejectedValueOnce(new Error('storage busy'));
    vi.mocked(decodeLayer).mockReturnValueOnce(recovered);

    await expect(fetchDecodedLayer(url)).rejects.toThrow('storage busy');
    await expect(fetchDecodedLayer(url)).resolves.toBe(recovered);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('serializes cache opens behind an in-flight clearTextureCache and skips persisting pre-clear fetches', async () => {
    const url = 'https://render.guildwars2.com/file/TEST/4.png';
    const { put, open, del } = stubBrowserCaches();
    const layerA = makeDecodedLayer(1);
    const layerB = makeDecodedLayer(2);
    vi.mocked(decodeLayer).mockReturnValueOnce(layerA).mockReturnValueOnce(layerB);

    // 1. Pre-clear fetch in flight when clearTextureCache runs must not write back to the deleted cache.
    const { promise: fetchPromise, resolve: resolveFetch } = Promise.withResolvers<Response>();
    const fetchStub = vi.fn<typeof fetch>(async () => fetchPromise);
    vi.stubGlobal('fetch', fetchStub);

    const preClearLoad = fetchDecodedLayer(url);
    await vi.waitFor(() => {
      expect(fetchStub).toHaveBeenCalledTimes(1);
    });

    const { promise: deletePromise, resolve: resolveDelete } = Promise.withResolvers<boolean>();
    del.mockImplementationOnce(async () => deletePromise);

    const clearing = clearTextureCache();
    // 2. A load started while caches.delete is still pending must wait before re-opening the cache.
    const postClearLoad = fetchDecodedLayer(url);
    await Promise.resolve();

    expect(open).toHaveBeenCalledTimes(1);

    resolveFetch(new Response(new Uint8Array([1, 2, 3])));

    await expect(preClearLoad).resolves.toBe(layerA);
    expect(put).not.toHaveBeenCalled();

    fetchStub.mockResolvedValueOnce(new Response(new Uint8Array([4, 5, 6])));
    resolveDelete(true);
    await clearing;

    await expect(postClearLoad).resolves.toBe(layerB);
    expect(open).toHaveBeenCalledTimes(2);
    expect(put).toHaveBeenCalledTimes(1);
  });
});
