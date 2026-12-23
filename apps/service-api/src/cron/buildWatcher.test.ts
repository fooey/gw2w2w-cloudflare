import { describe, expect, it, vi } from 'vitest';

import { STATIC_CACHE_TAG } from '#lib/http-cache';

import { purgeStaticCache } from './buildWatcher';

describe('purgeStaticCache', () => {
  it('purges the static Cache-Tag when ctx.cache is available', async () => {
    const purge = vi.fn<CacheContext['purge']>(async () => ({ success: true, errors: [] }));
    const invalidate = vi.fn<CacheContext['invalidate']>();

    await purgeStaticCache({ purge, invalidate });

    expect(purge).toHaveBeenCalledWith({ tags: [STATIC_CACHE_TAG] });
  });

  it('logs an error when Workers Cache purge reports failure', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const purge = vi.fn<CacheContext['purge']>(async () => ({
      success: false,
      errors: [{ code: 1000, message: 'rate limited' }],
    }));
    const invalidate = vi.fn<CacheContext['invalidate']>();

    await purgeStaticCache({ purge, invalidate });

    expect(errorSpy).toHaveBeenCalledWith(`Failed to purge Workers Cache tag ${STATIC_CACHE_TAG}:`, [
      { code: 1000, message: 'rate limited' },
    ]);
  });

  it('is a no-op when ctx.cache is undefined', async () => {
    await expect(purgeStaticCache()).resolves.toBeUndefined();
  });
});
