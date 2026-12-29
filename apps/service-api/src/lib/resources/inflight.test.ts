import { describe, expect, it, vi } from 'vitest';

import { InflightLoads } from './inflight';

const ENDED = 'This promise was created by a request that has since ended, so it can never settle.';

/** These tests don't run inside a request, so there's nothing to keep alive. */
function noKeepAlive(): void {
  // Nothing to extend outside workerd.
}

/** What the request that started a load sees: its result, or that it went away. */
async function outcome(promise: Promise<string>): Promise<string> {
  try {
    return await promise;
  } catch {
    return 'starter ended';
  }
}

/**
 * Mimics workerd's view of a load whose request has ended: the first reaction registered on it
 * (InflightLoads' own cleanup, in the ended request) never runs, and every later `await` (from
 * other requests) is rejected. `settleLate` fires the captured cleanup, as if it settled after all.
 */
function droppedLoad(): { promise: Promise<string>; settleLate: () => void } {
  let reactions = 0;
  let cleanup: ((value: string) => unknown) | undefined;
  const dropped = {
    // eslint-disable-next-line unicorn/no-thenable -- deliberately a thenable: it stands in for a promise workerd will never settle
    then(onFulfilled?: (value: string) => unknown, onRejected?: (reason: unknown) => unknown) {
      reactions++;
      if (reactions === 1) cleanup = onFulfilled;
      else onRejected?.(new Error(ENDED));
      return dropped;
    },
  };
  return {
    promise: dropped as unknown as Promise<string>,
    settleLate: () => {
      cleanup?.('late');
    },
  };
}

describe('InflightLoads', () => {
  it('shares one load between concurrent callers', async () => {
    const loads = new InflightLoads<string>(noKeepAlive);
    const load = vi.fn<() => Promise<string>>(async () => 'value');
    const results = await Promise.all([loads.run('k', load), loads.run('k', load), loads.run('k', load)]);

    expect(results).toStrictEqual(['value', 'value', 'value']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('keeps the starting request alive until its load settles', async () => {
    let keepAliveSettled = false;
    const keepAlive = vi.fn<(promise: Promise<unknown>) => void>((promise) => {
      void (async () => {
        await promise;
        keepAliveSettled = true;
      })();
    });
    const loads = new InflightLoads<string>(keepAlive);
    const pending = Promise.withResolvers<string>();

    const running = loads.run('k', async () => pending.promise);
    await Promise.resolve();

    expect(keepAlive).toHaveBeenCalledTimes(1);
    expect(keepAliveSettled).toBe(false);

    pending.resolve('value');

    await expect(running).resolves.toBe('value');

    await vi.waitFor(() => {
      expect(keepAliveSettled).toBe(true);
    });
  });

  it('reports a real failure to joiners without running the load again', async () => {
    const loads = new InflightLoads<string>(noKeepAlive);
    const load = vi.fn<() => Promise<string>>(async () => {
      throw new Error('upstream 429');
    });
    const results = await Promise.allSettled([loads.run('k', load), loads.run('k', load)]);

    expect(results.map((r) => r.status)).toStrictEqual(['rejected', 'rejected']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('runs its own load when the shared one belonged to a request that ended', async () => {
    const loads = new InflightLoads<string>(noKeepAlive);
    const { promise } = droppedLoad();
    const load = vi.fn<() => Promise<string>>().mockReturnValueOnce(promise).mockResolvedValueOnce('fresh');
    const starter = outcome(loads.run('k', load));

    await expect(loads.run('k', load)).resolves.toBe('fresh');
    await expect(starter).resolves.toBe('starter ended');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('coalesces multiple joiners onto a single replacement load when the starter request ends', async () => {
    const loads = new InflightLoads<string>(noKeepAlive);
    const { promise } = droppedLoad();
    const replacement = Promise.withResolvers<string>();
    const load = vi.fn<() => Promise<string>>().mockReturnValueOnce(promise).mockReturnValueOnce(replacement.promise);
    const starter = outcome(loads.run('k', load));
    const joiner1 = loads.run('k', load);
    const joiner2 = loads.run('k', load);

    await vi.waitFor(() => {
      expect(load).toHaveBeenCalledTimes(2);
    });
    replacement.resolve('fresh');

    await expect(Promise.all([starter, joiner1, joiner2])).resolves.toStrictEqual(['starter ended', 'fresh', 'fresh']);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('keeps a newer load registered when a dropped one settles late', async () => {
    const loads = new InflightLoads<string>(noKeepAlive);
    const dropped = droppedLoad();
    const fresh = Promise.withResolvers<string>();
    const load = vi.fn<() => Promise<string>>().mockReturnValueOnce(dropped.promise).mockReturnValueOnce(fresh.promise);
    const starter = outcome(loads.run('k', load));
    const replacement = loads.run('k', load);
    await vi.waitFor(() => {
      expect(load).toHaveBeenCalledTimes(2);
    });
    dropped.settleLate();
    const joiner = loads.run('k', load);
    fresh.resolve('fresh');

    await expect(Promise.all([starter, replacement, joiner])).resolves.toStrictEqual([
      'starter ended',
      'fresh',
      'fresh',
    ]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('detaches an in-flight load on invalidate so subsequent callers start fresh and pre-purge loads see isStale', async () => {
    const loads = new InflightLoads<string>(noKeepAlive);
    const first = Promise.withResolvers<string>();
    let firstSawStale = false;
    let secondSawStale = true;

    const firstRun = loads.run('k', async (isStale) => {
      const val = await first.promise;
      firstSawStale = isStale();
      return val;
    });

    loads.invalidate('k');

    const secondRun = loads.run('k', async (isStale) => {
      secondSawStale = isStale();
      return 'post-purge';
    });

    first.resolve('pre-purge');

    await expect(Promise.all([firstRun, secondRun])).resolves.toStrictEqual(['pre-purge', 'post-purge']);
    expect(firstSawStale).toBe(true);
    expect(secondSawStale).toBe(false);
  });
});
