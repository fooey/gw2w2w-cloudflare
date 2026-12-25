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
export class InflightLoads<T> {
  readonly #pending = new Map<string, Promise<T>>();
  readonly #keepAlive: (promise: Promise<unknown>) => void;

  public constructor(keepAlive: (promise: Promise<unknown>) => void = keepRequestAlive) {
    this.#keepAlive = keepAlive;
  }

  /** Runs `load` for `key`, or joins the load already in flight for it. `onJoin` runs on joining. */
  public async run(key: string, load: () => Promise<T>, onJoin?: () => void): Promise<T> {
    const pending = this.#pending.get(key);
    if (pending) {
      onJoin?.();
      try {
        return await pending;
      } catch (error) {
        // A load that really failed has already removed itself (its cleanup runs before this
        // continuation): report the same error rather than retrying a rate-limited upstream.
        if (this.#pending.get(key) !== pending) throw error;
        // Still registered, so it never settled: the request that started it ended. Run our own.
        this.#pending.delete(key);
      }
    }
    return this.#start(key, load);
  }

  async #start(key: string, load: () => Promise<T>): Promise<T> {
    const promise = load();
    this.#pending.set(key, promise);
    // This await is registered before any joiner's, so the cleanup runs first when the load settles.
    const cleanup = (async () => {
      try {
        await promise;
      } catch {
        // The caller that started the load reports its error.
      } finally {
        if (this.#pending.get(key) === promise) this.#pending.delete(key);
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
