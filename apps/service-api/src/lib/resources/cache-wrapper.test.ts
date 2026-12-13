import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CacheProviders } from '#lib/resources/index';

import { MEMORY_CACHE_MS, MIN_MEMORY_CACHE_TTL_SECONDS, withFilteredObjectCache } from './cache-wrapper';

interface Item {
  id: number;
}

interface FreshObject {
  customMetadata: { expiresAt: string };
  json: () => Promise<Item[]>;
}

let keyCounter = 0;
/** The memory cache is module-level, so every test uses its own collection key. */
function uniqueKey(): string {
  keyCounter++;
  return `test-collection-${keyCounter}.json`;
}

/** The upstream API call; never reached here, since every read is a fresh R2 hit. */
function makeApiCall() {
  return vi.fn<() => Promise<Item[] | null>>(async () => null);
}

function makeProviders(items: Item[]) {
  const get = vi.fn<() => Promise<FreshObject>>(async () => ({
    customMetadata: { expiresAt: '2999-01-01T00:00:00Z' },
    json: async () => items,
  }));
  const providers = { objectStore: { get, put: vi.fn<() => Promise<null>>() } } as unknown as CacheProviders;
  return { get, providers };
}

describe('withFilteredObjectCache memory cache', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads a collection from R2 once while it is held in memory', async () => {
    const key = uniqueKey();
    const { get, providers } = makeProviders([{ id: 1 }, { id: 2 }]);
    const apiCall = makeApiCall();

    await expect(withFilteredObjectCache(key, 1, apiCall, providers)).resolves.toStrictEqual([{ id: 1 }]);
    await expect(withFilteredObjectCache(key, 2, apiCall, providers)).resolves.toStrictEqual([{ id: 2 }]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('shares one R2 read between concurrent lookups', async () => {
    const key = uniqueKey();
    const { get, providers } = makeProviders([{ id: 1 }, { id: 2 }]);
    const apiCall = makeApiCall();
    await Promise.all([1, 2, 1].map(async (id) => withFilteredObjectCache(key, id, apiCall, providers)));

    expect(get).toHaveBeenCalledTimes(1);
  });

  it('reads R2 again once the memory entry expires', async () => {
    vi.useFakeTimers();
    const key = uniqueKey();
    const { get, providers } = makeProviders([{ id: 1 }]);
    const apiCall = makeApiCall();
    await withFilteredObjectCache(key, 'all', apiCall, providers);
    vi.advanceTimersByTime(MEMORY_CACHE_MS + 1);
    await withFilteredObjectCache(key, 'all', apiCall, providers);

    expect(get).toHaveBeenCalledTimes(2);
  });

  it('does not keep a failed load', async () => {
    const key = uniqueKey();
    const { get, providers } = makeProviders([{ id: 1 }]);
    const apiCall = makeApiCall();
    get.mockRejectedValueOnce(new Error('r2 unavailable'));

    await expect(withFilteredObjectCache(key, 'all', apiCall, providers)).rejects.toThrow('r2 unavailable');
    await expect(withFilteredObjectCache(key, 'all', apiCall, providers)).resolves.toStrictEqual([{ id: 1 }]);
  });

  it('does not keep an empty collection', async () => {
    const key = uniqueKey();
    const { get, providers } = makeProviders([]);
    const apiCall = makeApiCall();
    await withFilteredObjectCache(key, 'all', apiCall, providers);
    await withFilteredObjectCache(key, 'all', apiCall, providers);

    expect(get).toHaveBeenCalledTimes(2);
  });

  it('skips memory for collections with a TTL under MIN_MEMORY_CACHE_TTL_SECONDS', async () => {
    const key = uniqueKey();
    const { get, providers } = makeProviders([{ id: 1 }]);
    const apiCall = makeApiCall();
    const config = { ttl: MIN_MEMORY_CACHE_TTL_SECONDS - 1 };
    await withFilteredObjectCache(key, 'all', apiCall, providers, config);
    await withFilteredObjectCache(key, 'all', apiCall, providers, config);

    expect(get).toHaveBeenCalledTimes(2);
  });
});
