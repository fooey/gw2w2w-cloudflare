import { Temporal } from '@js-temporal/polyfill';

import { isNonEmptyString, withJitter } from '@repo/utils';

import type { CacheProviders } from '#lib/resources/index';
import { GW2RateLimitError } from '#lib/resources/api';

import { CACHE_TTL, getEnableCacheLogging, NOT_FOUND_CACHE_VALUE } from './constants';
import { InflightLoads } from './inflight';

// Request coalescing: within one isolate, concurrent requests that miss the same key share one
// upstream call rather than each racing to make it (see InflightLoads for why that's safe in
// workerd). The waiter counts only feed the "(+ N coalesced)" log lines.
const kvLoads = new InflightLoads<unknown>();
const kvInflightWaiters = new Map<string, number>();
const objectLoads = new InflightLoads<unknown>();
const objectInflightWaiters = new Map<string, number>();

export interface CacheConfig {
  /** TTL for successful cache entries (seconds) */
  ttl?: number;
  /** Enable/disable cache logging for this operation */
  enableLogging?: boolean;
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
  }

  // 2. Fetch from API — coalesce concurrent misses so only one call goes upstream.
  if (enableLogging) {
    console.info(`kv fetching [${key}]`);
  }

  // coalesce concurrent misses per key to prevent thundering herd
  const onJoin = () => {
    kvInflightWaiters.set(key, (kvInflightWaiters.get(key) ?? 0) + 1);
    if (enableLogging) console.info(`kv coalesced [${key}]`);
  };

  const result = await kvLoads.run(
    key,
    async () => {
      try {
        const freshData = await apiCall();

        if (enableLogging) {
          console.info(`kv fetch [${key}] → ok`);
        }

        // 3. Store in cache
        await kvStore.put(key, JSON.stringify(freshData), {
          expirationTtl: withJitter(ttl),
        });

        return freshData;
      } catch (error) {
        const waiters = kvInflightWaiters.get(key) ?? 0;
        const coalition = waiters > 0 ? ` (+ ${waiters} coalesced)` : '';
        if (error instanceof GW2RateLimitError) {
          console.warn(`kv fetch [${key}] → 429: skipping cache write${coalition}`);
        } else {
          // Transient API errors (5xx, network failures) — do not poison the cache.
          // The next request will retry. Caching NOT_FOUND here would silently drop
          // valid resources for up to notFoundTtl (e.g. 1 hour) on patch day.
          console.warn(`kv fetch [${key}] → error: skipping cache write${coalition}:`, error);
        }
        return null;
      } finally {
        kvInflightWaiters.delete(key);
      }
    },
    onJoin,
  );

  // Loads are keyed the same as the cache itself, so this always resolves to T | null.
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  return result as T | null;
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
  const { objectStore } = cacheProviders;
  const { ttl = CACHE_TTL.patch.kv, enableLogging = getEnableCacheLogging() } = config;

  // 1. Check cache with expiration
  let cachedData: T | null = null;
  let staleData: T | null = null;
  const object = await objectStore.get(objectKey);

  if (object === null) {
    if (enableLogging) {
      console.info(`object MISS for ${objectKey}`);
    }
  } else {
    const expiresAt = object.customMetadata?.expiresAt;
    if (
      isNonEmptyString(expiresAt) &&
      Temporal.Instant.compare(Temporal.Instant.from(expiresAt), Temporal.Now.instant()) > 0
    ) {
      if (enableLogging) {
        console.info(`object HIT for ${objectKey}`);
      }
      cachedData = await object.json<T>();
    } else {
      if (enableLogging) {
        console.info(`object STALE for ${objectKey}`);
      }
      // Retain stale data as fallback in case the API is rate-limited.
      staleData = await object.json<T>();
    }
  }

  // 2. Fetch fresh data if cache miss or stale — coalesce concurrent misses.
  if (cachedData === null) {
    if (enableLogging) {
      console.info(`object fetching [${objectKey}]`);
    }

    // coalesce concurrent misses per key to prevent thundering herd
    const onJoin = () => {
      objectInflightWaiters.set(objectKey, (objectInflightWaiters.get(objectKey) ?? 0) + 1);
      if (enableLogging) console.info(`object coalesced [${objectKey}]`);
    };

    const data = await objectLoads.run(
      objectKey,
      async () => {
        try {
          const fresh = await apiCall();
          if (enableLogging) {
            console.info(`object fetch [${objectKey}] → ok`);
          }
          // 3. Store with expiration metadata
          await objectStore.put(objectKey, JSON.stringify(fresh), {
            customMetadata: {
              expiresAt: Temporal.Now.instant()
                .add({ seconds: withJitter(ttl) })
                .toString(),
            },
          });
          return fresh;
        } catch (error) {
          const waiters = objectInflightWaiters.get(objectKey) ?? 0;
          const coalition = waiters > 0 ? ` (+ ${waiters} coalesced)` : '';
          if (error instanceof GW2RateLimitError && staleData !== null) {
            // Serve stale data rather than letting the request fail.
            console.warn(`object fetch [${objectKey}] → 429: serving stale data${coalition}`);
            return staleData;
          }
          if (enableLogging) {
            console.warn(`object fetch [${objectKey}] → error${coalition}:`, error);
          }
          throw error;
        } finally {
          objectInflightWaiters.delete(objectKey);
        }
      },
      onJoin,
    );

    // Loads are keyed the same as the cache itself, so this always resolves to T.
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    cachedData = data as T;
  }

  return cachedData;
}

/**
 * How long a parsed collection stays in isolate memory. Kept short so a game patch (which the
 * build watcher handles by deleting the R2 keys) reaches every isolate within minutes.
 */
export const MEMORY_CACHE_MS = 5 * 60 * 1000;
/**
 * Collections whose R2 TTL is shorter than this skip the memory cache, which could add up to
 * MEMORY_CACHE_MS of staleness on top of their TTL (e.g. wvw-matches.json, 5 minutes).
 */
export const MIN_MEMORY_CACHE_TTL_SECONDS = 60 * 60;
/** Finished collections only — never promises, which can't settle outside their own request. */
const memoryCache = new Map<string, { expiresAt: number; items: unknown[] }>();
const memoryLoads = new InflightLoads<unknown[]>();

/**
 * Keeps a parsed collection in isolate memory, so repeat lookups skip the R2 read and the JSON
 * parse (colors.json is ~650 KB, and one emblem render looks up three colours). Concurrent callers
 * share one load; failed or empty loads aren't kept.
 */
async function withMemoryCache<T>(key: string, load: () => Promise<T[]>): Promise<T[]> {
  const now = Date.now();
  // Free expired collections even if nothing asks for them again (the map holds a dozen at most).
  for (const [cachedKey, entry] of memoryCache) {
    if (entry.expiresAt <= now) memoryCache.delete(cachedKey);
  }

  const items = memoryCache.get(key)?.items ?? (await memoryLoads.run(key, load));
  if (items.length > 0 && !memoryCache.has(key)) {
    memoryCache.set(key, { expiresAt: Date.now() + MEMORY_CACHE_MS, items });
  }
  // Each key only ever holds the collection its own loader produced.
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  return items as T[];
}

/**
 * Drops collections from this isolate's memory cache, so the next lookup reads R2 (and refills it
 * from upstream if the object is gone). Other isolates keep their copies until MEMORY_CACHE_MS.
 */
export function clearMemoryCache(keys: readonly string[]): void {
  for (const key of keys) memoryCache.delete(key);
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
  const { ttl = CACHE_TTL.patch.kv } = config;
  const loadAll = async () => (await withObjectCache(objectKey, apiCall, cacheProviders, config)) ?? [];
  const allItems = ttl >= MIN_MEMORY_CACHE_TTL_SECONDS ? await withMemoryCache(objectKey, loadAll) : await loadAll();

  if (ids === 'all') {
    return allItems;
  }

  const idArray = Array.isArray(ids) ? ids : [ids];
  const idSet = new Set(idArray);

  return allItems.filter((item) => idSet.has(item.id));
}
