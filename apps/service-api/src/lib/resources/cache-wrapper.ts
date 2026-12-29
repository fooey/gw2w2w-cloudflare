import { isNonEmptyString, withJitter } from '@repo/utils';

import type { CacheProviders } from '#lib/resources/index';
import { GW2RateLimitError } from '#lib/resources/api';

import { CACHE_TTL, getEnableCacheLogging, NOT_FOUND_CACHE_VALUE } from './constants';
import { InflightLoads } from './inflight';

// Module-scope in-flight registries for request coalescing.
// Within a single Worker isolate, concurrent requests for the same cache key
// share one in-flight Promise via InflightLoads (which extends the starting
// request's lifetime with waitUntil and recovers if that request ends early).
const kvInflight = new InflightLoads<unknown>();
const objectInflight = new InflightLoads<ObjectCacheResult<unknown>>();

// Minimum Cloudflare KV TTL (60s) used when caching negative (`null`) lookups so newly created
// or renamed entities aren't stuck returning 404 for 24 hours.
const NEGATIVE_KV_TTL_SECONDS = 60;

export interface CacheConfig {
  /** TTL for successful cache entries (seconds) */
  ttl?: number;
  /** Enable/disable cache logging for this operation */
  enableLogging?: boolean;
}

export interface ObjectCacheMeta {
  readonly cachedAt: string | null;
  readonly expiresAt: string | null;
  readonly stale: boolean;
}

export interface ObjectCacheResult<T> {
  readonly data: T;
  readonly meta: ObjectCacheMeta;
}

export function invalidateKvCacheInflight(keys: readonly string[]): void {
  for (const key of keys) {
    kvInflight.invalidate(key);
  }
}

export function invalidateObjectCacheInflight(keys: readonly string[]): void {
  for (const key of keys) {
    objectInflight.invalidate(key);
  }
}

function parseInstant(value: string | undefined): Temporal.Instant | null {
  if (!isNonEmptyString(value)) return null;
  try {
    return Temporal.Instant.from(value);
  } catch {
    return null;
  }
}

/**
 * Generic cache wrapper for KV store pattern (individual items by key)
 *
 * @param key - Cache key
 * @param apiCall - Function that fetches data from API
 * @param cacheProviders - Cache providers (kvStore, objectStore)
 * @param config - Cache configuration options
 * @returns Cached or fresh data, null if not found
 */
export async function withKvCache<T>(
  key: string,
  apiCall: () => Promise<T>,
  cacheProviders: CacheProviders,
  config: CacheConfig = {},
): Promise<T | null> {
  const { kvStore } = cacheProviders;
  const { ttl = CACHE_TTL.patch.kv, enableLogging = getEnableCacheLogging() } = config;

  // 1. Check cache
  const cached = await kvStore.get(key, 'text');

  if (cached !== null) {
    if (enableLogging) {
      console.info(`kv HIT for [${key}]`);
    }

    if (cached === NOT_FOUND_CACHE_VALUE) {
      return null;
    }

    // Generic cache layer trusts that data previously cached under this key matches T.
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    return JSON.parse(cached) as T;
  }

  if (enableLogging) {
    console.info(`kv MISS for [${key}]`);
    console.info(`kv fetching [${key}]`);
  }

  // 2. Fetch from API — coalesce concurrent misses so only one call goes upstream.
  const result = await kvInflight.run(
    key,
    async (isStale) => {
      try {
        const freshData = await apiCall();

        if (enableLogging) {
          console.info(`kv fetch [${key}] → ok`);
        }

        // 3. Store in cache unless this in-flight load was invalidated by a purge (non-fatal on KV error)
        if (!isStale()) {
          const expirationTtl = freshData === null ? NEGATIVE_KV_TTL_SECONDS : withJitter(ttl);
          try {
            await kvStore.put(key, JSON.stringify(freshData), {
              expirationTtl,
            });
          } catch (writeError) {
            console.warn(`kv write [${key}] failed (serving fresh data anyway):`, writeError);
          }
        }

        return freshData;
      } catch (error) {
        if (error instanceof GW2RateLimitError) {
          console.warn(`kv fetch [${key}] → 429: skipping cache write`);
        } else {
          // Transient API errors (5xx, network failures) — do not poison the cache.
          // The next request will retry. Caching NOT_FOUND here would silently drop
          // valid resources for up to notFoundTtl (e.g. 1 hour) on patch day.
          console.warn(`kv fetch [${key}] → error: skipping cache write:`, error);
        }
        return null;
      }
    },
    () => {
      if (enableLogging) console.info(`kv coalesced [${key}]`);
    },
  );

  // In-flight promises are keyed the same as the cache itself, so this always resolves to T | null.
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  return result as T | null;
}

/**
 * Generic cache wrapper for Object store pattern, returning both the value and its cache timestamps.
 */
export async function withObjectCacheWithMeta<T>(
  objectKey: string,
  apiCall: (isStale: () => boolean) => Promise<T>,
  cacheProviders: CacheProviders,
  config: CacheConfig = {},
): Promise<ObjectCacheResult<T>> {
  const { objectStore } = cacheProviders;
  const { ttl = CACHE_TTL.patch.kv, enableLogging = getEnableCacheLogging() } = config;

  // 1. Check cache with expiration
  let cachedResult: ObjectCacheResult<T> | null = null;
  let staleResult: ObjectCacheResult<T> | null = null;
  const object = await objectStore.get(objectKey);

  if (object === null) {
    if (enableLogging) {
      console.info(`object MISS for ${objectKey}`);
    }
  } else {
    const rawExpiresAt = object.customMetadata?.expiresAt;
    const expiresInstant = parseInstant(rawExpiresAt);
    const cachedAt = object.uploaded instanceof Date ? object.uploaded.toISOString() : null;
    if (expiresInstant !== null && Temporal.Instant.compare(expiresInstant, Temporal.Now.instant()) > 0) {
      if (enableLogging) {
        console.info(`object HIT for ${objectKey}`);
      }
      cachedResult = {
        data: await object.json<T>(),
        meta: { cachedAt, expiresAt: expiresInstant.toString(), stale: false },
      };
    } else {
      if (enableLogging) {
        console.info(`object STALE for ${objectKey}`);
      }
      // Retain stale data as fallback in case the API is rate-limited.
      staleResult = {
        data: await object.json<T>(),
        meta: { cachedAt, expiresAt: expiresInstant?.toString() ?? null, stale: true },
      };
    }
  }

  // 2. Fetch fresh data if cache miss or stale — coalesce concurrent misses.
  if (cachedResult === null) {
    if (enableLogging) {
      console.info(`object fetching [${objectKey}]`);
    }

    const result = await objectInflight.run(
      objectKey,
      async (isStale) => {
        try {
          const data = await apiCall(isStale);
          if (enableLogging) {
            console.info(`object fetch [${objectKey}] → ok`);
          }
          const now = Temporal.Now.instant();
          const expiresAt = now.add({ seconds: withJitter(ttl) }).toString();
          // 3. Store with expiration metadata unless invalidated by a concurrent purge (non-fatal:
          //    a transient R2 write error like 10001 should not turn a valid fetch into a 500).
          if (!isStale()) {
            try {
              await objectStore.put(objectKey, JSON.stringify(data), {
                customMetadata: { expiresAt },
              });
            } catch (writeError) {
              console.warn(`object write [${objectKey}] failed (serving fresh data anyway):`, writeError);
            }
          }
          return { data, meta: { cachedAt: now.toString(), expiresAt, stale: false } };
        } catch (error) {
          if (error instanceof GW2RateLimitError && staleResult !== null) {
            // Serve stale data rather than letting the request fail.
            console.warn(`object fetch [${objectKey}] → 429: serving stale data`);
            return staleResult;
          }
          if (enableLogging) {
            console.warn(`object fetch [${objectKey}] → error:`, error);
          }
          throw error;
        }
      },
      () => {
        if (enableLogging) console.info(`object coalesced [${objectKey}]`);
      },
    );

    // In-flight promises are keyed the same as the cache itself, so this always resolves to ObjectCacheResult<T>.
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    cachedResult = result as ObjectCacheResult<T>;
  }

  return cachedResult;
}

/**
 * Generic cache wrapper for Object store pattern (collections in single file)
 *
 * @param objectKey - Object storage key (filename)
 * @param apiCall - Function that fetches data from API
 * @param cacheProviders - Cache providers (kvStore, objectStore)
 * @param config - Cache configuration options
 * @returns Cached or fresh data
 */
export async function withObjectCache<T>(
  objectKey: string,
  apiCall: () => Promise<T>,
  cacheProviders: CacheProviders,
  config: CacheConfig = {},
): Promise<T> {
  const result = await withObjectCacheWithMeta(objectKey, apiCall, cacheProviders, config);
  return result.data;
}

/**
 * Wrapper for APIs that return arrays and need filtering by ID
 *
 * @param objectKey - Object storage key
 * @param ids - ID or array of IDs to filter by ('all' for everything)
 * @param apiCall - Function that fetches full array from API
 * @param cacheProviders - Cache providers
 * @param config - Cache configuration
 * @returns Filtered array based on requested IDs
 */
export async function withFilteredObjectCache<T extends { id: number | string }>(
  objectKey: string,
  ids: number | number[] | string | string[],
  apiCall: () => Promise<T[] | null>,
  cacheProviders: CacheProviders,
  config: CacheConfig = {},
): Promise<T[]> {
  const allItems = (await withObjectCache(objectKey, apiCall, cacheProviders, config)) ?? [];

  if (ids === 'all') {
    return allItems;
  }

  const idArray = Array.isArray(ids) ? ids : [ids];
  const idSet = new Set(idArray);

  return allItems.filter((item) => idSet.has(item.id));
}
