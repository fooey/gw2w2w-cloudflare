import { waitUntil } from 'cloudflare:workers';

/**
 * In-flight loads shared by concurrent requests in one isolate, so N requests that miss the same
 * key at once trigger one load instead of N.
 *
 * workerd only lets a promise settle inside the request that created it (the
 * `handle_cross_request_promise_resolution` compatibility flag): once that request has ended, any
 * other request awaiting the promise is rejected with "This promise was created by a request that
 * has since ended, so it can never settle", and the promise itself never settles. Two safeguards:
 *
 * - Each load is registered with `waitUntil`, which keeps the request that started it alive until
 *   the load settles, even if its handler returns early (e.g. a sibling lookup failed) or the
 *   client disconnects.
 * - If a waiting request still sees the shared load fail while it's registered (it can't have
 *   settled, or its cleanup would have removed it), it runs the load itself.
 *
 * Only share the in-flight promise here; keep finished values in plain maps, never promises.
 */
interface InflightEntry<T> {
  promise: Promise<T>;
  settled: boolean;
  state: { invalidated: boolean };
}

export class InflightLoads<T> {
  readonly #pending = new Map<string, InflightEntry<T>>();
  readonly #keepAlive: (promise: Promise<unknown>) => void;

  public constructor(keepAlive: (promise: Promise<unknown>) => void = keepRequestAlive) {
    this.#keepAlive = keepAlive;
  }

  /**
   * Detaches any in-flight load for `key` so subsequent callers start a fresh load instead of
   * coalescing onto pre-purge data, and signals the running load via `isStale()` to skip cache writes.
   */
  public invalidate(key: string): void {
    const entry = this.#pending.get(key);
    if (entry) {
      entry.state.invalidated = true;
      this.#pending.delete(key);
    }
  }

  /** Runs `load` for `key`, or joins the load already in flight for it. `onJoin` runs on joining. */
  public async run(key: string, load: (isStale: () => boolean) => Promise<T>, onJoin?: () => void): Promise<T> {
    const entry = this.#pending.get(key);
    if (entry) {
      onJoin?.();
      try {
        return await entry.promise;
      } catch (error) {
        // A load that really failed has already marked itself settled (its cleanup runs before
        // this continuation): report the same error rather than retrying a rate-limited upstream.
        if (entry.settled) throw error;
        // Never settled: the request that started it ended. Remove it if still registered and
        // re-enter run() so sibling waiters coalesce onto whichever replacement load starts first.
        if (this.#pending.get(key) === entry) this.#pending.delete(key);
        return this.run(key, load, onJoin);
      }
    }
    return this.#start(key, load);
  }

  async #start(key: string, load: (isStale: () => boolean) => Promise<T>): Promise<T> {
    const state = { invalidated: false };
    const promise = load(() => state.invalidated);
    const entry: InflightEntry<T> = { promise, settled: false, state };
    this.#pending.set(key, entry);
    // This await is registered before any joiner's, so the cleanup runs first when the load settles.
    const cleanup = (async () => {
      try {
        await promise;
      } catch {
        // The caller that started the load reports its error.
      } finally {
        entry.settled = true;
        if (this.#pending.get(key) === entry) this.#pending.delete(key);
      }
    })();
    this.#keepAlive(cleanup);
    return promise;
  }
}

/** `waitUntil` for the current request; a no-op where there's no request context to extend. */
function keepRequestAlive(promise: Promise<unknown>): void {
  try {
    waitUntil(promise);
  } catch {
    // Without a request context there's nothing to keep alive; the fallback in run() still applies.
  }
}
