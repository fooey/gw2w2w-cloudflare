import { describe, expect, it, vi } from 'vitest';

import type { CacheProviders } from '#lib/resources/index';

import { getTextureArrayBuffer, MAX_MEMORY_TEXTURES } from './texture';

let urlCounter = 0;
/** The memory cache is module-level, so every test uses its own texture URLs. */
function uniqueUrl(): string {
  urlCounter++;
  return `https://render.guildwars2.com/file/TEST/${urlCounter}.png`;
}

function makeObjectStore(hit: boolean) {
  const get = vi.fn<() => Promise<{ arrayBuffer: () => Promise<ArrayBuffer> } | null>>(async () =>
    hit ? { arrayBuffer: async () => new ArrayBuffer(4) } : null,
  );
  const objectStore = {
    get,
    put: vi.fn<() => Promise<null>>(async () => null),
  } as unknown as CacheProviders['objectStore'];
  return { get, objectStore };
}

describe('getTextureArrayBuffer memory cache', () => {
  it('serves a texture from memory after the first read', async () => {
    const url = uniqueUrl();
    const { get, objectStore } = makeObjectStore(true);
    const first = await getTextureArrayBuffer(url, objectStore);

    await expect(getTextureArrayBuffer(url, objectStore)).resolves.toBe(first);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('does not keep a texture the CDN could not serve', async () => {
    const url = uniqueUrl();
    const { get, objectStore } = makeObjectStore(false);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));

    await expect(getTextureArrayBuffer(url, objectStore)).resolves.toBeNull();
    await expect(getTextureArrayBuffer(url, objectStore)).resolves.toBeNull();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('evicts the oldest texture once the cap is reached', async () => {
    const { get, objectStore } = makeObjectStore(true);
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
