import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CacheProviders } from '#lib/resources/index';
import { withFilteredObjectCache } from '#lib/resources/cache-wrapper';

import { checkBuildId } from './buildWatcher';

function createEnv(storedBuildId: string) {
  return {
    GW2_API_BASE: 'https://api.guildwars2.com/v2',
    GW2_PROXY_BASE: 'https://czt-proxy.gw2w2w.com/v2',
    GW2_PROXY_SHARED_KEY: 'test-proxy-key',
    EMBLEM_ENGINE_GUILD_LOOKUP: {
      get: vi.fn<(key: string) => Promise<string | null>>(async (key) =>
        key === 'meta:build_id' ? storedBuildId : null,
      ),
      put: vi.fn<() => Promise<void>>(async () => {}),
      delete: vi.fn<() => Promise<void>>(async () => {}),
    },
    EMBLEM_ASSETS: { delete: vi.fn<() => Promise<void>>(async () => {}) },
  };
}

/** colors.json as a fresh R2 object, counting reads. */
function makeColorStore() {
  const get = vi.fn<() => Promise<{ customMetadata: { expiresAt: string }; json: () => Promise<{ id: number }[]> }>>(
    async () => ({ customMetadata: { expiresAt: '2999-01-01T00:00:00Z' }, json: async () => [{ id: 1 }] }),
  );
  const providers = { objectStore: { get, put: vi.fn<() => Promise<null>>() } } as unknown as CacheProviders;
  return { get, providers };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('checkBuildId', () => {
  it('clears invalidated collections from memory, so the warm-up reads R2 again', async () => {
    const { get, providers } = makeColorStore();
    const apiCall = vi.fn<() => Promise<{ id: number }[] | null>>(async () => null);
    await withFilteredObjectCache('colors.json', 'all', apiCall, providers);
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 2 })));

    const buildChanged = await checkBuildId(createEnv('1') as never);
    await withFilteredObjectCache('colors.json', 'all', apiCall, providers);

    expect(buildChanged).toBe(true);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
