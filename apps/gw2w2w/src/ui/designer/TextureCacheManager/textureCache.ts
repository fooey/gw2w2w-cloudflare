import type { DecodedLayer } from '@repo/emblem-renderer/pixels';
import type { Emblem } from '@repo/service-api/types';
import { decodeLayer } from '@repo/emblem-renderer/browser';
import { isPresent } from '@repo/utils';

const CACHE_NAME = 'gw2-textures-v1';
const STORAGE_KEY = 'gw2-textures-cached';

let cacheGeneration = 0;
let cachePromise: Promise<Cache> | null = null;
let clearPromise: Promise<void> | null = null;
const decodedLayerCache = new Map<string, Promise<DecodedLayer>>();

async function getOrCreateCachePromise(): Promise<Cache> {
  if (cachePromise) return cachePromise;

  const open = async (): Promise<Cache> => {
    try {
      return await caches.open(CACHE_NAME);
    } catch (error) {
      if (cachePromise === pending) cachePromise = null;
      throw error;
    }
  };
  const pending = open();
  cachePromise = pending;
  return pending;
}

async function openTextureCache(): Promise<{ readonly cache: Cache; readonly generation: number }> {
  if (clearPromise) {
    await clearPromise;
    return openTextureCache();
  }
  const generation = cacheGeneration;
  const cache = await getOrCreateCachePromise();
  if (generation !== cacheGeneration) {
    return openTextureCache();
  }
  return { cache, generation };
}

/** Returns the /api/texture proxy URL for a given GW2 render URL */
export function textureProxyUrl(gw2Url: string): string {
  return `/api/texture?url=${encodeURIComponent(gw2Url)}`;
}

/** Returns true if textures have been fully downloaded in a previous session */
export function isTextureCacheMarked(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === CACHE_NAME;
  } catch {
    return false;
  }
}

function markTextureCacheComplete() {
  try {
    localStorage.setItem(STORAGE_KEY, CACHE_NAME);
  } catch {
    // ignore – private browsing mode
  }
}

export function clearTextureCacheMark() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

/** Deletes all cached textures from the Cache API and clears in-memory caches and the completion mark. */
export async function clearTextureCache(): Promise<void> {
  cacheGeneration++;
  decodedLayerCache.clear();
  cachePromise = null;

  const previousClear = clearPromise;
  const runClear = async (): Promise<void> => {
    try {
      await previousClear;
    } catch {
      // A prior delete failure must not block a subsequent clear attempt.
    }
    try {
      await caches.delete(CACHE_NAME);
    } finally {
      decodedLayerCache.clear();
      cachePromise = null;
      clearTextureCacheMark();
    }
  };

  const pending = runClear();
  clearPromise = pending;
  try {
    await pending;
  } finally {
    if (clearPromise === pending) clearPromise = null;
  }
}

/**
 * Fetches a single texture via the proxy, storing it in the Cache API.
 * Returns the ArrayBuffer for immediate use.
 */
export async function fetchTexture(gw2Url: string): Promise<ArrayBuffer> {
  const proxyUrl = textureProxyUrl(gw2Url);
  const { cache, generation } = await openTextureCache();

  const existing = await cache.match(proxyUrl);
  if (existing) return existing.arrayBuffer();

  const response = await fetch(proxyUrl);
  if (!response.ok) throw new Error(`Texture fetch failed: ${response.status}`);

  // Skip persisting if clearTextureCache invalidated this generation while the fetch was in flight.
  if (generation === cacheGeneration) {
    // Clone before consuming — cache.put needs a fresh response
    await cache.put(proxyUrl, response.clone());
  }
  return response.arrayBuffer();
}

/**
 * Loads and decodes a single GW2 texture layer, caching the decoded pixels in memory by URL.
 * Storing the in-flight promise also coalesces concurrent decodes across multiple preview tiles.
 */
export async function fetchDecodedLayer(gw2Url: string | null): Promise<DecodedLayer | null> {
  if (gw2Url === null) return null;

  const cached = decodedLayerCache.get(gw2Url);
  if (cached) return cached;

  const load = async (): Promise<DecodedLayer> => {
    try {
      const buf = await fetchTexture(gw2Url);
      const layer = decodeLayer(buf);
      if (!layer) throw new Error('Failed to decode texture layer');
      return layer;
    } catch (error) {
      if (decodedLayerCache.get(gw2Url) === pending) {
        decodedLayerCache.delete(gw2Url);
      }
      throw error;
    }
  };
  const pending = load();
  decodedLayerCache.set(gw2Url, pending);
  return pending;
}

export interface PrefetchProgress {
  completed: number;
  total: number;
}

/**
 * Downloads all emblem textures (backgrounds layer[0], foregrounds layers[1,2])
 * and stores them in the Cache API. Calls onProgress after each successful fetch.
 *
 * Already-cached entries are skipped without a network request.
 * Failed individual textures are tolerated (reported in the returned failedUrls array).
 */
export async function prefetchAllTextures(
  backgrounds: Emblem[],
  foregrounds: Emblem[],
  onProgress: (p: PrefetchProgress) => void,
): Promise<{ failedUrls: string[] }> {
  const { cache, generation } = await openTextureCache();
  const failedUrls: string[] = [];

  const urls: string[] = [
    ...backgrounds.flatMap((b) => (isPresent(b.layers[0]) ? [b.layers[0]] : [])),
    ...foregrounds.flatMap((f) => [f.layers[1], f.layers[2]].filter((l) => isPresent(l))),
  ];

  const total = urls.length;
  let completed = 0;

  const BATCH_SIZE = 20;
  for (let i = 0; i < urls.length; i += BATCH_SIZE) {
    if (generation !== cacheGeneration) break;
    const batch = urls.slice(i, i + BATCH_SIZE);
    // Awaiting per-batch is the point here — it caps concurrent fetches at BATCH_SIZE
    // instead of firing all of them at once.
    // eslint-disable-next-line no-await-in-loop
    await Promise.allSettled(
      // `completed` is a running counter across the whole call, incremented one batch at a time;
      // each batch's Promise.allSettled always resolves before the next iteration starts, so there's
      // no stale-closure risk despite closing over a variable mutated across loop iterations.
      // eslint-disable-next-line no-loop-func
      batch.map(async (gw2Url) => {
        const proxyUrl = textureProxyUrl(gw2Url);
        try {
          const existing = await cache.match(proxyUrl);
          if (!existing) {
            const response = await fetch(proxyUrl);
            if (!response.ok) throw new Error(`${response.status}`);
            if (generation === cacheGeneration) {
              await cache.put(proxyUrl, response);
            }
          }
        } catch {
          failedUrls.push(gw2Url);
        }
        completed++;
        onProgress({ completed, total });
      }),
    );
  }

  if (failedUrls.length === 0 && generation === cacheGeneration) {
    markTextureCacheComplete();
  }

  return { failedUrls };
}
