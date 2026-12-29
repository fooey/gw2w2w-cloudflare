import type { GuildPurgeResult } from '@repo/utils';
import { guildCacheTag, isNonEmptyString, normalizeGuildName, validateArenaNetUuid } from '@repo/utils';

import type { CloudflareEnv } from '#index';
import type { Guild } from '#lib/types/Guild';
import { createCacheProviders } from '#lib/cache-providers/index';
import { apiFetch } from '#lib/resources/api';

import type { ObjectCacheResult } from './cache-wrapper';
import {
  invalidateKvCacheInflight,
  invalidateObjectCacheInflight,
  withKvCache,
  withObjectCacheWithMeta,
} from './cache-wrapper';
import { CACHE_TTL } from './constants';

export async function getGuildFromApi(guildId: string, env: CloudflareEnv): Promise<Guild | null> {
  if (!validateArenaNetUuid(guildId)) {
    return null;
  }
  const canonicalId = guildId.toUpperCase();
  const response = await apiFetch(env, `/guild/${canonicalId}`);
  if (!response.ok) {
    if (response.status === 404) {
      return null; // Guild not found
    }
    throw new Error(`API error: ${response.status.toString()} ${response.statusText}`);
  }
  return response.json();
}

export async function searchGuildFromApi(name: string, env: CloudflareEnv): Promise<Guild['id'] | null> {
  const response = await apiFetch(env, `/guild/search?name=${encodeURIComponent(name)}`);
  if (!response.ok) {
    if (response.status === 404) {
      return null; // Guild not found
    }
    throw new Error(`API error: ${response.status.toString()} ${response.statusText}`);
  }

  const result: unknown = await response.json();

  if (Array.isArray(result) && result.length > 0 && typeof result[0] === 'string') {
    // result is genuinely `unknown` here (tsgo confirms it) — oxlint's own type-aware pass
    // doesn't track the explicit annotation through this destructure and reports it as `any`.
    // eslint-disable-next-line typescript/no-unsafe-assignment
    const [guildId] = result;

    if (typeof guildId !== 'string' || !validateArenaNetUuid(guildId)) {
      return null;
    }
    return guildId;
  }

  return null;
}

function getGuildNameKey(name: string): string {
  return `guild-name:${normalizeGuildName(name)}`;
}

export async function getGuildWithMeta(guildId: string, env: CloudflareEnv): Promise<ObjectCacheResult<Guild> | null> {
  if (!validateArenaNetUuid(guildId)) {
    return null;
  }
  const canonicalId = guildId.toUpperCase();
  const key = `guild:${canonicalId}`;
  const cacheProviders = createCacheProviders(env);

  const result = await withObjectCacheWithMeta(
    key,
    async (isStale) => {
      const freshGuild = await getGuildFromApi(canonicalId, env);

      if (!freshGuild) {
        return null;
      }

      // After fetching, create reverse index by name for searchability unless invalidated by a concurrent purge.
      if (!isStale()) {
        const { kvStore } = cacheProviders;
        const kvOptions = { expirationTtl: CACHE_TTL.user.kv };

        // Store reverse index: guild name -> guild id (best-effort; don't fail the guild fetch on KV error)
        const nameKey = getGuildNameKey(freshGuild.name);
        try {
          await kvStore.put(nameKey, JSON.stringify(freshGuild.id), kvOptions);
        } catch (writeError) {
          console.warn(`kv write [${nameKey}] failed (serving fresh guild anyway):`, writeError);
        }
      }

      return freshGuild;
    },
    cacheProviders,
    { ttl: CACHE_TTL.user.kv },
  );

  if (result.data === null) return null;
  return { data: result.data, meta: result.meta };
}

export async function getGuild(guildId: string, env: CloudflareEnv): Promise<Guild | null> {
  const result = await getGuildWithMeta(guildId, env);
  return result?.data ?? null;
}

export async function searchGuild(name: string, env: CloudflareEnv): Promise<Guild['id'] | null> {
  const kvKey = getGuildNameKey(name);

  const cacheProviders = createCacheProviders(env);

  return withKvCache(kvKey, async () => searchGuildFromApi(name, env), cacheProviders, {
    ttl: CACHE_TTL.user.kv,
  });
}

/**
 * Invalidates a single guild across R2 (`guild:<id>`), KV (`guild-name:<normalizedName>`),
 * and Cloudflare's native Workers Cache (`Cache-Tag: guild-<id>`).
 */
export async function purgeGuildCache(
  guildId: string,
  env: CloudflareEnv,
  guildName?: string,
  cache?: CacheContext,
): Promise<GuildPurgeResult> {
  if (!validateArenaNetUuid(guildId)) {
    return { purged: false, edgePurged: false };
  }

  const canonicalId = guildId.toUpperCase();
  // Delete both canonical uppercase and legacy lowercase variants during rollout.
  const idVariants = [...new Set([canonicalId, canonicalId.toLowerCase(), guildId])];
  const r2Keys = idVariants.map((id) => `guild:${id}`);

  const kvKeys = new Set<string>();
  if (isNonEmptyString(guildName)) {
    kvKeys.add(getGuildNameKey(guildName));
  }

  // Discover any cached guild name from R2 before deleting so name lookups are invalidated too.
  const cachedNames = await Promise.all(
    r2Keys.map(async (key) => {
      try {
        const obj = await env.EMBLEM_ASSETS.get(key);
        if (obj === null) return null;
        const parsed: unknown = await obj.json();
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          'name' in parsed &&
          typeof parsed.name === 'string' &&
          isNonEmptyString(parsed.name)
        ) {
          return parsed.name;
        }
        return null;
      } catch (error) {
        console.warn(`r2 read [${key}] failed during guild purge:`, error);
        return null;
      }
    }),
  );

  for (const name of cachedNames) {
    if (name !== null) kvKeys.add(getGuildNameKey(name));
  }

  const kvKeyList = [...kvKeys];
  // Detach any pre-purge in-flight loads so post-purge misses start fresh and pre-purge writes are skipped.
  invalidateObjectCacheInflight(r2Keys);
  invalidateKvCacheInflight(kvKeyList);

  await env.EMBLEM_ASSETS.delete(r2Keys);

  // Best-effort KV reverse-index deletes: never let a transient KV error skip Workers Cache purge.
  await Promise.all(
    kvKeyList.map(async (kvKey) => {
      try {
        await env.EMBLEM_ENGINE_GUILD_LOOKUP.delete(kvKey);
      } catch (error) {
        console.warn(`kv delete [${kvKey}] failed during guild purge:`, error);
      }
    }),
  );

  const tag = guildCacheTag(canonicalId);
  let edgePurged = true;
  if (cache) {
    try {
      const result = await cache.purge({ tags: [tag] });
      edgePurged = result.success;
      if (!result.success) {
        console.error(`Failed to purge Workers Cache tag ${tag}:`, result.errors);
      }
    } catch (error) {
      console.error(`Failed to purge Workers Cache tag ${tag}:`, error);
      edgePurged = false;
    }
  }

  console.info(
    `Purged guild cache for ${canonicalId}: r2=[${r2Keys.join(', ')}] kv=[${kvKeyList.join(', ')}] edge=${String(edgePurged)}`,
  );
  return { purged: true, edgePurged };
}
