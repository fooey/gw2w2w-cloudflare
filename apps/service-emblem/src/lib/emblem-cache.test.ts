import type { Mock } from 'vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EMBLEM_SIZES } from '@repo/emblem-renderer/sizes';
import { guildCacheTag } from '@repo/utils';

import type { CachedEmblem, EmblemStore } from './emblem-cache';
import {
  emblemCacheKey,
  getEmblemPurgeGeneration,
  newEmblemExpiry,
  purgeEmblemCache,
  readCachedEmblem,
  writeCachedEmblem,
} from './emblem-cache';

const DAY_MS = 24 * 60 * 60 * 1000;
const GUILD_ID = '4BBB52AA-D768-4FC6-8EDE-C299F2822F0F';

function makeStore(entry: { bytes: number[]; expiresAt?: string } | null): EmblemStore & {
  put: Mock<EmblemStore['put']>;
  delete: Mock<EmblemStore['delete']>;
} {
  return {
    get: vi.fn<EmblemStore['get']>(async () =>
      entry === null
        ? null
        : {
            customMetadata: entry.expiresAt === undefined ? {} : { expiresAt: entry.expiresAt },
            arrayBuffer: async () => new Uint8Array(entry.bytes).buffer,
          },
    ),
    put: vi.fn<EmblemStore['put']>(async () => null),
    delete: vi.fn<EmblemStore['delete']>(async () => {}),
  };
}

describe('emblemCacheKey', () => {
  it('combines the guild id and size', () => {
    expect(emblemCacheKey('ABC', 48)).toBe('emblems:ABC:48');
  });
});

describe('readCachedEmblem', () => {
  it('returns the bytes and expiry of an unexpired entry', async () => {
    const expiresAt = new Date(Date.now() + DAY_MS).toISOString();

    await expect(readCachedEmblem(makeStore({ bytes: [1, 2, 3], expiresAt }), 'k')).resolves.toStrictEqual({
      bytes: new Uint8Array([1, 2, 3]),
      expiresAt,
    });
  });

  it('treats an expired entry as missing', async () => {
    const expiresAt = new Date(Date.now() - 1000).toISOString();

    await expect(readCachedEmblem(makeStore({ bytes: [1], expiresAt }), 'k')).resolves.toBeNull();
  });

  it('treats an entry without an expiry as missing', async () => {
    await expect(readCachedEmblem(makeStore({ bytes: [1] }), 'k')).resolves.toBeNull();
  });

  it('treats an unparseable expiry as missing', async () => {
    await expect(readCachedEmblem(makeStore({ bytes: [1], expiresAt: 'not-a-date' }), 'k')).resolves.toBeNull();
  });

  it('treats an empty R2 body as missing', async () => {
    const expiresAt = new Date(Date.now() + DAY_MS).toISOString();

    await expect(readCachedEmblem(makeStore({ bytes: [], expiresAt }), 'k')).resolves.toBeNull();
  });

  it('returns null for a missing key', async () => {
    await expect(readCachedEmblem(makeStore(null), 'k')).resolves.toBeNull();
  });
});

describe('writeCachedEmblem', () => {
  it('stores the bytes as image/webp with the given expiry', async () => {
    const store = makeStore(null);
    const emblem: CachedEmblem = { bytes: new Uint8Array([9]), expiresAt: '2030-01-01T00:00:00.000Z' };
    await writeCachedEmblem(store, 'emblems:ABC:48', emblem);

    expect(store.put).toHaveBeenCalledWith('emblems:ABC:48', emblem.bytes, {
      customMetadata: { expiresAt: emblem.expiresAt },
      httpMetadata: { contentType: 'image/webp' },
    });
  });
});

describe('newEmblemExpiry', () => {
  it('expires one day from now, within the ±10% jitter', () => {
    const msFromNow = Date.parse(newEmblemExpiry()) - Date.now();

    expect(msFromNow).toBeGreaterThan(0.89 * DAY_MS);
    expect(msFromNow).toBeLessThan(1.11 * DAY_MS);
  });
});

describe('purgeEmblemCache', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockReturnValue();
    vi.spyOn(console, 'error').mockReturnValue();
  });

  it('rejects invalid guild UUIDs without calling R2 or edge cache', async () => {
    const store = makeStore(null);
    const purge = vi.fn<CacheContext['purge']>(async () => ({ success: true, errors: [] }));
    const cache: CacheContext = { purge, invalidate: purge };

    const result = await purgeEmblemCache('invalid-id', store, cache);

    expect(result).toStrictEqual({ purged: false, edgePurged: false });
    expect(store.delete).not.toHaveBeenCalled();
    expect(purge).not.toHaveBeenCalled();
  });

  it('batch-deletes all emblem sizes for upper/lower UUID casings and purges the guild cache tag', async () => {
    const store = makeStore(null);
    const purge = vi.fn<CacheContext['purge']>(async () => ({ success: true, errors: [] }));
    const cache: CacheContext = { purge, invalidate: purge };

    const result = await purgeEmblemCache(GUILD_ID, store, cache);

    expect(result).toStrictEqual({ purged: true, edgePurged: true });
    expect(store.delete).toHaveBeenCalledWith([
      ...EMBLEM_SIZES.map((size) => emblemCacheKey(GUILD_ID, size)),
      ...EMBLEM_SIZES.map((size) => emblemCacheKey(GUILD_ID.toLowerCase(), size)),
    ]);
    expect(purge).toHaveBeenCalledWith({ tags: [guildCacheTag(GUILD_ID)] });
  });

  it('reports edgePurged=false when edge cache purge returns errors', async () => {
    const store = makeStore(null);
    const purge = vi.fn<CacheContext['purge']>(async () => ({
      success: false,
      errors: [{ code: 1000, message: 'failed' }],
    }));
    const cache: CacheContext = { purge, invalidate: purge };

    const result = await purgeEmblemCache(GUILD_ID, store, cache);

    expect(store.delete).toHaveBeenCalledTimes(1);
    expect(result).toStrictEqual({ purged: true, edgePurged: false });
  });

  it('skips stale writeCachedEmblem calls whose purge generation was bumped before writing', async () => {
    const store = makeStore(null);
    const generation = getEmblemPurgeGeneration(GUILD_ID);
    await purgeEmblemCache(GUILD_ID, store);

    const emblem: CachedEmblem = { bytes: new Uint8Array([9]), expiresAt: '2030-01-01T00:00:00.000Z' };
    await writeCachedEmblem(store, emblemCacheKey(GUILD_ID, 128), emblem, { guildId: GUILD_ID, generation });

    expect(store.put).not.toHaveBeenCalled();
  });
});
