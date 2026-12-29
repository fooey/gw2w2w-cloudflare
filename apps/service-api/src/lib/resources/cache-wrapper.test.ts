import { describe, expect, it, vi } from 'vitest';

import type { CacheProviders } from '#lib/resources/index';
import { GW2RateLimitError } from '#lib/resources/api';

import { invalidateObjectCacheInflight, withKvCache, withObjectCache, withObjectCacheWithMeta } from './cache-wrapper';

function makeProviders(overrides?: {
  kvGet?: () => Promise<string | null>;
  kvPut?: () => Promise<void>;
  objectGet?: () => Promise<{ customMetadata?: Record<string, string>; json: () => Promise<unknown> } | null>;
  objectPut?: () => Promise<unknown>;
}) {
  const kvStore = {
    get: vi.fn<() => Promise<string | null>>(overrides?.kvGet ?? (async () => null)),
    put: vi.fn<() => Promise<void>>(overrides?.kvPut ?? (async () => {})),
  };
  const objectStore = {
    get: vi.fn<() => Promise<{ customMetadata?: Record<string, string>; json: () => Promise<unknown> } | null>>(
      overrides?.objectGet ?? (async () => null),
    ),
    put: vi.fn<() => Promise<unknown>>(overrides?.objectPut ?? (async () => null)),
  };
  return {
    providers: { kvStore, objectStore } as unknown as CacheProviders,
    kvStore,
    objectStore,
  };
}

describe('withKvCache', () => {
  it('coalesces concurrent misses into a single upstream call', async () => {
    const { providers } = makeProviders();
    const pending = Promise.withResolvers<string>();
    const apiCall = vi.fn<() => Promise<string>>(async () => pending.promise);

    const calls = Promise.all([
      withKvCache('kv-coalesce-key', apiCall, providers, { enableLogging: false }),
      withKvCache('kv-coalesce-key', apiCall, providers, { enableLogging: false }),
    ]);

    pending.resolve('guild-123');

    await expect(calls).resolves.toStrictEqual(['guild-123', 'guild-123']);
    expect(apiCall).toHaveBeenCalledTimes(1);
  });

  it('returns fresh data when kvStore.put throws a transient error', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { providers } = makeProviders({
      kvPut: async () => {
        throw new Error('KV write failed');
      },
    });

    const result = await withKvCache('kv-write-fail', async () => 'guild-456', providers, { enableLogging: false });

    expect(result).toBe('guild-456');
    expect(warnSpy).toHaveBeenCalledWith(
      'kv write [kv-write-fail] failed (serving fresh data anyway):',
      expect.any(Error),
    );
  });

  it('uses a short 60s negative TTL when caching null lookups', async () => {
    const { providers, kvStore } = makeProviders();

    const result = await withKvCache('kv-null-lookup', async () => null, providers, {
      ttl: 86_400,
      enableLogging: false,
    });

    expect(result).toBeNull();
    expect(kvStore.put).toHaveBeenCalledWith('kv-null-lookup', 'null', { expirationTtl: 60 });
  });
});

describe('withObjectCache', () => {
  it('coalesces concurrent misses into a single upstream call', async () => {
    const { providers } = makeProviders();
    const pending = Promise.withResolvers<{ id: string }>();
    const apiCall = vi.fn<() => Promise<{ id: string }>>(async () => pending.promise);

    const calls = Promise.all([
      withObjectCache('obj-coalesce-key', apiCall, providers, { enableLogging: false }),
      withObjectCache('obj-coalesce-key', apiCall, providers, { enableLogging: false }),
    ]);

    pending.resolve({ id: 'abc' });

    await expect(calls).resolves.toStrictEqual([{ id: 'abc' }, { id: 'abc' }]);
    expect(apiCall).toHaveBeenCalledTimes(1);
  });

  it('returns fresh data when objectStore.put throws a transient R2 error', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { providers } = makeProviders({
      objectPut: async () => {
        throw new Error('put: We encountered an internal error. Please try again. (10001)');
      },
    });

    const result = await withObjectCache('obj-r2-write-fail', async () => ({ id: 'ok' }), providers, {
      enableLogging: false,
    });

    expect(result).toStrictEqual({ id: 'ok' });
    expect(warnSpy).toHaveBeenCalledWith(
      'object write [obj-r2-write-fail] failed (serving fresh data anyway):',
      expect.any(Error),
    );
  });

  it('serves stale R2 data when upstream throws GW2RateLimitError', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const expiredAt = new Date(Date.now() - 60_000).toISOString();
    const { providers } = makeProviders({
      objectGet: async () => ({
        customMetadata: { expiresAt: expiredAt },
        json: async () => ({ id: 'stale-copy' }),
      }),
    });

    const result = await withObjectCache(
      'obj-stale-fallback',
      async () => {
        throw new GW2RateLimitError(30_000);
      },
      providers,
      { enableLogging: false },
    );

    expect(result).toStrictEqual({ id: 'stale-copy' });
  });

  it('marks stale 429 fallbacks with meta.stale=true and recovers from malformed expiresAt metadata', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const expiredAt = new Date(Date.now() - 60_000).toISOString();
    const staleProviders = makeProviders({
      objectGet: async () => ({
        customMetadata: { expiresAt: expiredAt },
        json: async () => ({ id: 'stale-copy' }),
      }),
    });

    const staleRes = await withObjectCacheWithMeta(
      'obj-stale-meta',
      async () => {
        throw new GW2RateLimitError(30_000);
      },
      staleProviders.providers,
      { enableLogging: false },
    );

    expect(staleRes.data).toStrictEqual({ id: 'stale-copy' });
    expect(staleRes.meta.stale).toBe(true);

    const malformedProviders = makeProviders({
      objectGet: async () => ({
        customMetadata: { expiresAt: 'not-a-date' },
        json: async () => ({ id: 'bad-meta' }),
      }),
    });

    const freshRes = await withObjectCacheWithMeta(
      'obj-bad-expires',
      async () => ({ id: 'refetched' }),
      malformedProviders.providers,
      { enableLogging: false },
    );

    expect(freshRes.data).toStrictEqual({ id: 'refetched' });
    expect(freshRes.meta.stale).toBe(false);
  });

  it('skips R2 write when an in-flight load is invalidated by a concurrent purge', async () => {
    const { providers, objectStore } = makeProviders();
    const apiStarted = Promise.withResolvers<boolean>();
    const pending = Promise.withResolvers<{ id: string }>();

    const firstCall = withObjectCacheWithMeta(
      'obj-purged-inflight',
      async () => {
        apiStarted.resolve(true);
        return pending.promise;
      },
      providers,
      { enableLogging: false },
    );

    await apiStarted.promise;
    invalidateObjectCacheInflight(['obj-purged-inflight']);
    pending.resolve({ id: 'pre-purge' });

    await expect(firstCall).resolves.toMatchObject({ data: { id: 'pre-purge' } });
    expect(objectStore.put).not.toHaveBeenCalled();
  });
});
