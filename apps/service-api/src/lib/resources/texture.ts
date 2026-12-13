import { Temporal } from '@js-temporal/polyfill';

import { isEmpty, withJitter } from '@repo/utils';

import type { CacheProviders } from '#lib/resources/index';
import { CACHE_TTL, getEnableCacheLogging } from '#lib/resources/constants';
import { InflightLoads } from '#lib/resources/inflight';

/**
 * Texture PNGs kept in isolate memory. Their URLs embed a content hash, so an entry never goes
 * stale, and the whole GW2 emblem set is only a few MB. Capped anyway, oldest entry evicted first.
 */
export const MAX_MEMORY_TEXTURES = 1024;
/** Finished buffers only — never promises, which can't settle outside their own request. */
const memoryTextures = new Map<string, ArrayBuffer>();
const textureLoads = new InflightLoads<ArrayBuffer | null>();

/**
 * Returns a texture PNG from isolate memory, R2, or the GW2 render CDN (in that order).
 * The buffer is shared across requests: callers must treat it as read-only.
 */
export async function getTextureArrayBuffer(
  url: string | null,
  objectStore: CacheProviders['objectStore'],
): Promise<ArrayBuffer | null> {
  if (isEmpty(url)) return null;

  const cached = memoryTextures.get(url);
  if (cached) return cached;

  const buffer = await textureLoads.run(url, async () => loadTexture(url, objectStore));
  if (buffer !== null && !memoryTextures.has(url)) {
    if (memoryTextures.size >= MAX_MEMORY_TEXTURES) {
      const [oldest] = memoryTextures.keys();
      if (oldest !== undefined) memoryTextures.delete(oldest);
    }
    memoryTextures.set(url, buffer);
  }
  return buffer;
}

async function loadTexture(url: string, objectStore: CacheProviders['objectStore']): Promise<ArrayBuffer | null> {
  const OBJECT_KEY = `textures:${encodeURIComponent(url)}`;

  let buffer: ArrayBuffer | null;
  const object = await objectStore.get(OBJECT_KEY);

  if (object === null) {
    if (getEnableCacheLogging()) console.info(`object MISS for ${OBJECT_KEY}`);

    const r = await fetch(url, { headers: { 'User-Agent': 'gw2w2w.com' } });
    if (!r.ok) return null;
    buffer = await r.arrayBuffer();

    await objectStore.put(OBJECT_KEY, buffer, {
      customMetadata: {
        expiresAt: Temporal.Now.instant()
          .add({ seconds: withJitter(CACHE_TTL.immutable.kv) })
          .toString(),
      },
    });
  } else {
    if (getEnableCacheLogging()) console.info(`object HIT for ${OBJECT_KEY}`);
    buffer = await object.arrayBuffer();
  }

  return buffer;
}
