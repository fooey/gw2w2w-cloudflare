import type { EmblemSize } from '@repo/emblem-renderer/sizes';
import { CACHE_TTL } from '@repo/service-api/lib/resources/constants';
import { isNonEmptyString, withJitter } from '@repo/utils';

/** The parts of R2Bucket this module uses (a real bucket satisfies it), so tests can pass a plain fake. */
export interface EmblemStore {
  get: (key: string) => Promise<Pick<R2ObjectBody, 'arrayBuffer' | 'customMetadata'> | null>;
  put: (key: string, value: Uint8Array, options: R2PutOptions) => Promise<unknown>;
}

export interface CachedEmblem {
  readonly bytes: Uint8Array;
  /** ISO 8601 timestamp after which the entry is treated as missing. */
  readonly expiresAt: string;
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

export async function writeCachedEmblem(objectStore: EmblemStore, key: string, emblem: CachedEmblem): Promise<unknown> {
  return objectStore.put(key, emblem.bytes, {
    customMetadata: { expiresAt: emblem.expiresAt },
    httpMetadata: { contentType: 'image/webp' },
  });
}
