import type { CloudflareEnv } from '#index';
import { STATIC_CACHE_TAG } from '#lib/http-cache';
import { getColor } from '#lib/resources/color';
import { getEmblemBackground, getEmblemForeground } from '#lib/resources/emblem';
import { getGuildUpgrades } from '#lib/resources/guild/upgrades';
import { gw2Fetch } from '#lib/resources/gw2Fetch';
import { getWvWAbility } from '#lib/resources/wvw/abilities';
import { getWvWObjective } from '#lib/resources/wvw/objectives';
import { getWvWRank } from '#lib/resources/wvw/ranks';
import { getWvWUpgrade } from '#lib/resources/wvw/upgrades';

// Appended directly to GW2_API_BASE / GW2_PROXY_BASE via gw2Fetch — both already include `/v2`.
const GW2_BUILD_PATH = '/build';
const BUILD_ID_KV_KEY = 'meta:build_id';

/**
 * R2 object keys that should be invalidated when the GW2 build ID changes.
 * Add keys here to opt a cached collection into build-aware invalidation.
 *
 * Keep this list in sync with WARM_CACHE_FNS below.
 */
export const STATIC_CACHE_KEYS: string[] = [
  'colors.json',
  'wvw-objectives.json',
  'wvw-abilities.json',
  'wvw-ranks.json',
  'wvw-upgrades.json',
  'guild-upgrades.json',
  'backgrounds.json',
  'foregrounds.json',
];

/**
 * Cache warm-up functions paired with STATIC_CACHE_KEYS.
 * Each fetches its full collection, repopulating the R2 object deleted on invalidation.
 * Called via ctx.waitUntil after a build change — fire-and-forget, not awaited.
 *
 * Keep this list in sync with STATIC_CACHE_KEYS above.
 */
const WARM_CACHE_FNS: ((env: CloudflareEnv) => Promise<unknown>)[] = [
  async (env) => getColor('all', env),
  async (env) => getWvWObjective('all', env),
  async (env) => getWvWAbility('all', env),
  async (env) => getWvWRank('all', env),
  async (env) => getWvWUpgrade('all', env),
  async (env) => getGuildUpgrades('all', env),
  async (env) => getEmblemBackground('all', env),
  async (env) => getEmblemForeground('all', env),
];

export async function warmStaticCaches(env: CloudflareEnv): Promise<void> {
  await Promise.allSettled(WARM_CACHE_FNS.map(async (fn) => fn(env)));
  console.info(`Warmed ${WARM_CACHE_FNS.length.toString()} static caches`);
}

/**
 * Purges edge-cached responses tagged with `STATIC_CACHE_TAG` from Cloudflare's native
 * Workers Cache after a GW2 build ID change invalidates R2.
 *
 * Returns `true` when the purge succeeded (or when `cache` is unavailable, e.g. local dev),
 * and `false` when the purge failed or rejected so callers can retry on the next cron tick.
 */
export async function purgeStaticCache(cache?: CacheContext): Promise<boolean> {
  if (!cache) return true;
  try {
    const result = await cache.purge({ tags: [STATIC_CACHE_TAG] });
    if (result.success) {
      console.info(`Purged Workers Cache tag: ${STATIC_CACHE_TAG}`);
      return true;
    }
    console.error(`Failed to purge Workers Cache tag ${STATIC_CACHE_TAG}:`, result.errors);
    return false;
  } catch (error) {
    console.error(`Failed to purge Workers Cache tag ${STATIC_CACHE_TAG}:`, error);
    return false;
  }
}

/**
 * Returns true if the build ID changed and R2 caches were invalidated.
 */
export async function checkBuildId(env: CloudflareEnv, cache?: CacheContext): Promise<boolean> {
  // Timeout is managed by gw2Fetch itself (per-attempt, not shared across direct+proxy) — don't set signal here.
  const response = await gw2Fetch(env, GW2_BUILD_PATH, { headers: { 'User-Agent': 'gw2w2w.com' } }, 20_000);

  if (!response.ok) {
    console.error(`Build ID check failed: ${response.status.toString()} ${response.statusText}`);
    return false;
  }

  const { id } = await response.json<{ id: number }>();
  const buildId = String(id);

  const stored = await env.EMBLEM_ENGINE_GUILD_LOOKUP.get(BUILD_ID_KV_KEY);

  if (stored === buildId) {
    return false;
  }

  console.info(`GW2 build changed: ${stored ?? 'none'} → ${buildId}`);

  await Promise.all(STATIC_CACHE_KEYS.map(async (key) => env.EMBLEM_ASSETS.delete(key)));
  console.info(`Invalidated ${STATIC_CACHE_KEYS.length.toString()} R2 cache keys: ${STATIC_CACHE_KEYS.join(', ')}`);

  const purged = await purgeStaticCache(cache);
  if (!purged) {
    // Keep the previous build ID in KV so the next 15-minute cron retries the edge cache purge.
    // Still return true so the caller re-warms the deleted R2 keys.
    return true;
  }

  await env.EMBLEM_ENGINE_GUILD_LOOKUP.put(BUILD_ID_KV_KEY, buildId);
  return true;
}
