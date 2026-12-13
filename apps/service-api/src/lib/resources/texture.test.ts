import { describe, expect, it, vi } from 'vitest';

import type { CacheProviders } from '#lib/resources/index';

import { getTextureArrayBuffer, MAX_MEMORY_TEXTURES } from './texture';

let urlCounter = 0;
/** The memory cache is module-level, so every test uses its own texture URLs. */
function uniqueUrl(): string {
  urlCounter++;
  return `https://render.guildwars2.com/file/TEST/${urlCounter}.png`;
}

/** A fake R2 bucket holding a texture of `storedBytes` bytes, or nothing when null. */
function makeObjectStore(storedBytes: number | null) {
  const get = vi.fn<() => Promise<{ arrayBuffer: () => Promise<ArrayBuffer> } | null>>(async () =>
    storedBytes === null ? null : { arrayBuffer: async () => new ArrayBuffer(storedBytes) },
  );
  const put = vi.fn<() => Promise<null>>(async () => null);
  const objectStore = { get, put } as unknown as CacheProviders['objectStore'];
  return { get, put, objectStore };
}

describe('getTextureArrayBuffer memory cache', () => {
  it('serves a texture from memory after the first read', async () => {
    const url = uniqueUrl();
    const { get, objectStore } = makeObjectStore(4);
    const first = await getTextureArrayBuffer(url, objectStore);

    await expect(getTextureArrayBuffer(url, objectStore)).resolves.toBe(first);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('does not keep a texture the CDN could not serve', async () => {
    const url = uniqueUrl();
    const { get, objectStore } = makeObjectStore(null);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));

    await expect(getTextureArrayBuffer(url, objectStore)).resolves.toBeNull();
    await expect(getTextureArrayBuffer(url, objectStore)).resolves.toBeNull();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('treats an empty CDN response as missing and stores it nowhere', async () => {
    const url = uniqueUrl();
    const { get, put, objectStore } = makeObjectStore(null);
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(new Uint8Array(0), { status: 200 }))
      .mockResolvedValueOnce(new Response(new Uint8Array(0), { status: 200 }));

    await expect(getTextureArrayBuffer(url, objectStore)).resolves.toBeNull();
    await expect(getTextureArrayBuffer(url, objectStore)).resolves.toBeNull();
    expect(put).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('refetches a texture that was stored empty in R2', async () => {
    const url = uniqueUrl();
    const { put, objectStore } = makeObjectStore(0);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 }));
    const buffer = await getTextureArrayBuffer(url, objectStore);

    expect(buffer?.byteLength).toBe(4);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('evicts the oldest texture once the cap is reached', async () => {
    const { get, objectStore } = makeObjectStore(4);
    const oldest = uniqueUrl();
    await getTextureArrayBuffer(oldest, objectStore);
    // Every fake load takes the same number of microtask ticks, so entries are inserted in call order.
    await Promise.all(
      Array.from({ length: MAX_MEMORY_TEXTURES }, async () => getTextureArrayBuffer(uniqueUrl(), objectStore)),
    );
    const readsBefore = get.mock.calls.length;
    await getTextureArrayBuffer(oldest, objectStore);

    expect(get).toHaveBeenCalledTimes(readsBefore + 1);
  });
});
