// Minimal stub so `cloudflare:workers` resolves in plain Node/Vitest.
// service-api's lib/resources/inflight.ts (reached through getTextureArrayBuffer) imports
// `waitUntil`; index.ts extends `WorkerEntrypoint` for private Service Binding RPC.
export class WorkerEntrypoint<Env = unknown> {
  protected ctx: ExecutionContext;
  protected env: Env;

  public constructor(ctx: ExecutionContext, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}

export function waitUntil(_promise: Promise<unknown>): void {
  // Intentionally empty.
}
