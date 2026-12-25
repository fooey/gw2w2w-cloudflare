import { Temporal } from '@js-temporal/polyfill';

import { isEmpty, isPngBuffer, withJitter } from '@repo/utils';

import type { CacheProviders } from '#lib/resources/index';
import { CACHE_TTL, getEnableCacheLogging } from '#lib/resources/constants';

import { InflightLoads } from './inflight';

const textureInflight = new InflightLoads<ArrayBuffer | null>();

async function loadTexture(url: string, objectStore: CacheProviders['objectStore']): Promise<ArrayBuffer | null> {
  const objectKey = `textures:${encodeURIComponent(url)}`;

  // Only accept complete PNGs (rejects 0-byte bodies, HTML error pages, and truncated downloads).
  const object = await objectStore.get(objectKey);
  const cached = object === null ? null : await object.arrayBuffer();
  if (cached !== null && isPngBuffer(cached)) {
    if (getEnableCacheLogging()) console.info(`object HIT for ${objectKey}`);
    return cached;
  }

  if (getEnableCacheLogging()) console.info(`object MISS for ${objectKey}`);

  const response = await fetch(url, { headers: { 'User-Agent': 'gw2w2w.com' } });
  if (!response.ok) return null;
  const buffer = await response.arrayBuffer();
  if (!isPngBuffer(buffer)) return null;

  try {
    await objectStore.put(objectKey, buffer, {
      customMetadata: {
        expiresAt: Temporal.Now.instant()
          .add({ seconds: withJitter(CACHE_TTL.immutable.kv) })
          .toString(),
      },
    });
  } catch (writeError) {
    console.warn(`texture write [${objectKey}] failed (serving fresh texture anyway):`, writeError);
  }

  return buffer;
}

export async function getTextureArrayBuffer(
  url: string | null,
  objectStore: CacheProviders['objectStore'],
): Promise<ArrayBuffer | null> {
  if (isEmpty(url)) return null;
  return textureInflight.run(url, async () => loadTexture(url, objectStore));
}
