// Minimal stub so `cloudflare:workers` resolves in plain Node/Vitest.
// MatchupPoller.ts imports `DurableObject` at module-evaluation time (none of the smoke-tested
// routes call into the DO at runtime); lib/resources/inflight.ts imports `waitUntil`.
export class DurableObject<Env = unknown> {
  protected ctx: DurableObjectState;
  protected env: Env;

  public constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}
export class WorkerEntrypoint<Env = unknown> {
  protected ctx: ExecutionContext;
  protected env: Env;

  public constructor(ctx: ExecutionContext, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}

/** No request context to extend in Node; tests that care pass their own keep-alive. */
export function waitUntil(_promise: Promise<unknown>): void {
  // Intentionally empty.
}

interface DurableObjectStorage {
  getAlarm: () => Promise<number | null | undefined>;
  setAlarm: (value: number) => Promise<void>;
}

interface DurableObjectState {
  storage: DurableObjectStorage;
  blockConcurrencyWhile: <T>(callback: () => Promise<T>) => Promise<T>;
  waitUntil: (promise: Promise<unknown>) => void;
}
