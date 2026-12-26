import { describe, expect, it, vi } from 'vitest';

import type { CacheProviders } from '#lib/resources/index';
import { GW2RateLimitError } from '#lib/resources/api';

import { withKvCache, withObjectCache } from './cache-wrapper';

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
});
