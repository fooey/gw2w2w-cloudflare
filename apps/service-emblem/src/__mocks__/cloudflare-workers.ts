// Minimal stub so `cloudflare:workers` resolves in plain Node/Vitest.
// service-api's lib/resources/inflight.ts (reached through getTextureArrayBuffer) imports
// `waitUntil`; there's no request context to extend in Node.
export function waitUntil(_promise: Promise<unknown>): void {
  // Intentionally empty.
}
