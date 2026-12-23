import { describe, expect, it, vi } from 'vitest';

import type { CloudflareEnv } from '#index';
import { STATIC_CACHE_TAG } from '#lib/http-cache';
import { gw2Fetch } from '#lib/resources/gw2Fetch';

import { checkBuildId, purgeStaticCache, STATIC_CACHE_KEYS } from './buildWatcher';

vi.mock(import('#lib/resources/gw2Fetch'), () => ({
  gw2Fetch: vi.fn<typeof gw2Fetch>(),
}));

function makeEnv(storedBuildId: string | null) {
  const kvGet = vi.fn<(key: string) => Promise<string | null>>(async () => storedBuildId);
  const kvPut = vi.fn<(key: string, value: string) => Promise<void>>(async () => {});
  const r2Delete = vi.fn<(key: string) => Promise<void>>(async () => {});

  const env = {
    EMBLEM_ENGINE_GUILD_LOOKUP: { get: kvGet, put: kvPut },
    EMBLEM_ASSETS: { delete: r2Delete },
  } as unknown as CloudflareEnv;

  return { env, kvGet, kvPut, r2Delete };
}

describe('purgeStaticCache', () => {
  it('purges the static Cache-Tag and returns true when ctx.cache succeeds', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const purge = vi.fn<CacheContext['purge']>(async () => ({ success: true, errors: [] }));
    const invalidate = vi.fn<CacheContext['invalidate']>();

    await expect(purgeStaticCache({ purge, invalidate })).resolves.toBe(true);
    expect(purge).toHaveBeenCalledWith({ tags: [STATIC_CACHE_TAG] });
  });

  it('logs an error and returns false when Workers Cache purge reports failure', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const purge = vi.fn<CacheContext['purge']>(async () => ({
      success: false,
      errors: [{ code: 1000, message: 'rate limited' }],
    }));
    const invalidate = vi.fn<CacheContext['invalidate']>();

    await expect(purgeStaticCache({ purge, invalidate })).resolves.toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(`Failed to purge Workers Cache tag ${STATIC_CACHE_TAG}:`, [
      { code: 1000, message: 'rate limited' },
    ]);
  });

  it('catches rejections, logs an error, and returns false when purge throws', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const boom = new Error('network error');
    const purge = vi.fn<CacheContext['purge']>(async () => {
      throw boom;
    });
    const invalidate = vi.fn<CacheContext['invalidate']>();

    await expect(purgeStaticCache({ purge, invalidate })).resolves.toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(`Failed to purge Workers Cache tag ${STATIC_CACHE_TAG}:`, boom);
  });

  it('returns true without side effects when ctx.cache is undefined', async () => {
    await expect(purgeStaticCache()).resolves.toBe(true);
  });
});

describe('checkBuildId', () => {
  it('returns false without invalidating when build ID has not changed', async () => {
    vi.mocked(gw2Fetch).mockResolvedValueOnce(Response.json({ id: 12_345 }));
    const { env, kvPut, r2Delete } = makeEnv('12345');
    const purge = vi.fn<CacheContext['purge']>();
    const invalidate = vi.fn<CacheContext['invalidate']>();

    await expect(checkBuildId(env, { purge, invalidate })).resolves.toBe(false);
    expect(r2Delete).not.toHaveBeenCalled();
    expect(purge).not.toHaveBeenCalled();
    expect(kvPut).not.toHaveBeenCalled();
  });

  it('deletes R2 keys, purges Workers Cache, and persists build ID when purge succeeds', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.mocked(gw2Fetch).mockResolvedValueOnce(Response.json({ id: 20_000 }));
    const { env, kvPut, r2Delete } = makeEnv('19999');
    const purge = vi.fn<CacheContext['purge']>(async () => ({ success: true, errors: [] }));
    const invalidate = vi.fn<CacheContext['invalidate']>();

    await expect(checkBuildId(env, { purge, invalidate })).resolves.toBe(true);
    expect(r2Delete).toHaveBeenCalledTimes(STATIC_CACHE_KEYS.length);
    expect(purge).toHaveBeenCalledWith({ tags: [STATIC_CACHE_TAG] });
    expect(kvPut).toHaveBeenCalledWith('meta:build_id', '20000');
  });

  it('keeps previous build ID in KV so next cron retries when purge reports failure', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(gw2Fetch).mockResolvedValueOnce(Response.json({ id: 20_000 }));
    const { env, kvPut, r2Delete } = makeEnv('19999');
    const purge = vi.fn<CacheContext['purge']>(async () => ({
      success: false,
      errors: [{ code: 1000, message: 'rate limited' }],
    }));
    const invalidate = vi.fn<CacheContext['invalidate']>();

    await expect(checkBuildId(env, { purge, invalidate })).resolves.toBe(true);
    expect(r2Delete).toHaveBeenCalledTimes(STATIC_CACHE_KEYS.length);
    expect(purge).toHaveBeenCalledWith({ tags: [STATIC_CACHE_TAG] });
    expect(kvPut).not.toHaveBeenCalled();
  });

  it('keeps previous build ID in KV so next cron retries when purge rejects', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(gw2Fetch).mockResolvedValueOnce(Response.json({ id: 20_000 }));
    const { env, kvPut, r2Delete } = makeEnv('19999');
    const purge = vi.fn<CacheContext['purge']>(async () => {
      throw new Error('purge unavailable');
    });
    const invalidate = vi.fn<CacheContext['invalidate']>();

    await expect(checkBuildId(env, { purge, invalidate })).resolves.toBe(true);
    expect(r2Delete).toHaveBeenCalledTimes(STATIC_CACHE_KEYS.length);
    expect(kvPut).not.toHaveBeenCalled();
  });
});
