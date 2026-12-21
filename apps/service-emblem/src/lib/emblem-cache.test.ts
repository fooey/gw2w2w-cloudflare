import type { Mock } from 'vitest';
import { describe, expect, it, vi } from 'vitest';

import type { CachedEmblem, EmblemStore } from './emblem-cache';
import { emblemCacheKey, newEmblemExpiry, readCachedEmblem, writeCachedEmblem } from './emblem-cache';

const DAY_MS = 24 * 60 * 60 * 1000;

function makeStore(entry: { bytes: number[]; expiresAt?: string } | null): EmblemStore & {
  put: Mock<EmblemStore['put']>;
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
