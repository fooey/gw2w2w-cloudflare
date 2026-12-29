import type { EmblemSize } from '@repo/emblem-renderer/sizes';
import type { GuildPurgeResult } from '@repo/utils';
import { EMBLEM_SIZES } from '@repo/emblem-renderer/sizes';
import { CACHE_TTL } from '@repo/service-api/lib/resources/constants';
import { guildCacheTag, isNonEmptyString, validateArenaNetUuid, withJitter } from '@repo/utils';

/** The parts of R2Bucket this module uses (a real bucket satisfies it), so tests can pass a plain fake. */
export interface EmblemStore {
  get: (key: string) => Promise<Pick<R2ObjectBody, 'arrayBuffer' | 'customMetadata'> | null>;
  put: (key: string, value: Uint8Array, options: R2PutOptions) => Promise<unknown>;
  delete: (keys: string | string[]) => Promise<void>;
}

export interface CachedEmblem {
  readonly bytes: Uint8Array;
  /** ISO 8601 timestamp after which the entry is treated as missing. */
  readonly expiresAt: string;
}

export interface PurgeGenerationGuard {
  readonly guildId: string;
  readonly generation: number;
}

// Per-isolate monotonic purge generation keyed by canonical uppercase guild UUID.
// Checked before committing non-blocking `waitUntil` R2 writes so a render that started before
// `purgeEmblemCache` cannot repopulate deleted R2 keys after the purge completes.
const purgeGenerations = new Map<string, number>();

export function getEmblemPurgeGeneration(guildId: string): number {
  return purgeGenerations.get(guildId.toUpperCase()) ?? 0;
}

export function emblemCacheKey(guildId: string, size: EmblemSize): string {
  return `emblems:${guildId}:${size}`;
}

/** Expiry for a freshly rendered emblem: the guild TTL, with jitter so entries don't expire together. */
export function newEmblemExpiry(): string {
  return new Date(Date.now() + withJitter(CACHE_TTL.user.kv) * 1000).toISOString();
}

/** Reads a rendered emblem from R2, or null when it's missing or past its expiresAt. */
export async function readCachedEmblem(objectStore: EmblemStore, key: string): Promise<CachedEmblem | null> {
  const object = await objectStore.get(key);
  const expiresAt = object?.customMetadata?.expiresAt;
  if (object === null || !isNonEmptyString(expiresAt)) return null;

  const expiresAtTimestamp = Date.parse(expiresAt);
  if (!Number.isFinite(expiresAtTimestamp) || expiresAtTimestamp <= Date.now()) return null;

  const bytes = new Uint8Array(await object.arrayBuffer());
  if (bytes.byteLength === 0) return null;

  return { bytes, expiresAt };
}

export async function writeCachedEmblem(
  objectStore: EmblemStore,
  key: string,
  emblem: CachedEmblem,
  guard?: PurgeGenerationGuard,
): Promise<unknown> {
  if (guard !== undefined && getEmblemPurgeGeneration(guard.guildId) !== guard.generation) {
    return null;
  }
  return objectStore.put(key, emblem.bytes, {
    customMetadata: { expiresAt: emblem.expiresAt },
    httpMetadata: { contentType: 'image/webp' },
  });
}

/**
 * Deletes every rendered size of a guild's emblem from R2 and purges its Workers Cache tag.
 */
export async function purgeEmblemCache(
  guildId: string,
  objectStore: Pick<EmblemStore, 'delete'>,
  cache?: CacheContext,
): Promise<GuildPurgeResult> {
  if (!validateArenaNetUuid(guildId)) {
    return { purged: false, edgePurged: false };
  }

  const canonicalId = guildId.toUpperCase();
  purgeGenerations.set(canonicalId, getEmblemPurgeGeneration(canonicalId) + 1);
  // Delete both canonical uppercase and legacy lowercase variants during rollout.
  const idVariants = [...new Set([canonicalId, canonicalId.toLowerCase(), guildId])];
  const r2Keys = idVariants.flatMap((id) => EMBLEM_SIZES.map((size) => emblemCacheKey(id, size)));

  await objectStore.delete(r2Keys);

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

  console.info(`Purged emblem cache for ${guildId}: ${r2Keys.length.toString()} r2 keys, edge=${String(edgePurged)}`);
  return { purged: true, edgePurged };
}
