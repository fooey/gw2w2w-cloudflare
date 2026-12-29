import { isEmpty, isNonEmptyString } from '@repo/utils';

import type { CloudflareEnv } from '#index';

// KV keys written by the gw2HealthCheck cron (not by gw2Fetch itself) — see cron/gw2HealthCheck.ts.
// Value is a timestamp (ms since epoch, UTC) up to which the endpoint should be treated as unhealthy.
export const GW2_DIRECT_UNHEALTHY_KV_KEY = 'circuit-breaker:gw2-direct-unhealthy-until';
export const GW2_PROXY_UNHEALTHY_KV_KEY = 'circuit-breaker:gw2-proxy-unhealthy-until';

// Per-isolate circuit breaker cooldown. Because the 1-minute gw2HealthCheck cron can run in a
// different Cloudflare PoP (with a different egress IP) than live service-api / MatchupPoller
// isolates, a local cooldown prevents a rate-limited isolate from wasting a direct 429 round-trip
// on every request while KV reports another PoP's healthy result.
export const LOCAL_DIRECT_COOLDOWN_MS = 60_000;
let localDirectUnhealthyUntil = 0;

export function resetGw2FetchState(): void {
  localDirectUnhealthyUntil = 0;
}

function sanitizePath(path: string): string {
  const queryIndex = path.indexOf('?');
  return queryIndex === -1 ? path : path.slice(0, queryIndex);
}

type DirectFailureDetail = { reason: '429'; status: 429 } | { reason: 'error'; errorName: string };

interface DirectFailure {
  directMs: number;
  detail: DirectFailureDetail;
}

function logDirectFallback(path: string, failure: DirectFailure, proxyStatus: number): void {
  const cleanPath = sanitizePath(path);
  const label = failure.detail.reason === '429' ? '429' : failure.detail.errorName;
  console.warn({
    event: 'gw2_direct_fallback',
    ...failure.detail,
    proxyStatus,
    path: cleanPath,
    directMs: failure.directMs,
    message: `[gw2Fetch] direct fallback (${label}) path=${cleanPath} directMs=${failure.directMs} proxyStatus=${proxyStatus}`,
  });
}

type DirectAttempt =
  | { kind: 'ok'; response: Response }
  | { kind: 'fallback'; response: Response | null; failure: DirectFailure };

async function attemptDirectFetch(
  env: CloudflareEnv,
  path: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<DirectAttempt> {
  const directUrl = new URL(`${env.GW2_API_BASE}${path}`);
  // Strip X-Proxy-Key unconditionally, regardless of what a caller's init happens to
  // contain — ArenaNet must never see it, and this shouldn't depend on every caller
  // remembering not to include it.
  const directHeaders = new Headers(init.headers);
  directHeaders.delete('X-Proxy-Key');
  const directStart = Date.now();
  try {
    const response = await fetch(directUrl, {
      ...init,
      headers: directHeaders,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status !== 429) return { kind: 'ok', response };
    return {
      kind: 'fallback',
      response,
      failure: { directMs: Math.max(0, Date.now() - directStart), detail: { reason: '429', status: 429 } },
    };
  } catch (directError) {
    // Direct connection failed outright (network error, timeout, etc.) — fall through to the
    // proxy the same as a 429; the per-isolate cooldown opens only if the proxy handles it.
    const errorName = directError instanceof Error ? directError.name : 'UnknownError';
    return {
      kind: 'fallback',
      response: null,
      failure: { directMs: Math.max(0, Date.now() - directStart), detail: { reason: 'error', errorName } },
    };
  }
}

async function isMarkedHealthy(env: CloudflareEnv, kvKey: string): Promise<boolean> {
  const unhealthyUntil = await env.EMBLEM_ENGINE_GUILD_LOOKUP.get(kvKey);
  if (isEmpty(unhealthyUntil)) return true;
  return Number(unhealthyUntil) <= Date.now();
}

export interface Gw2Health {
  directHealthy: boolean;
  proxyHealthy: boolean;
}

/**
 * Reads the health flags maintained by the gw2HealthCheck cron, for status reporting
 * (e.g. surfacing a "data may be stale" warning). Does not affect gw2Fetch's own routing.
 */
export async function getGw2Health(env: CloudflareEnv): Promise<Gw2Health> {
  const [directHealthy, proxyHealthy] = await Promise.all([
    isMarkedHealthy(env, GW2_DIRECT_UNHEALTHY_KV_KEY),
    isMarkedHealthy(env, GW2_PROXY_UNHEALTHY_KV_KEY),
  ]);
  return { directHealthy, proxyHealthy };
}

/**
 * Fetches a GW2 API path, preferring the direct connection and falling back to the
 * home-network proxy (czt-proxy.gw2w2w.com) when direct is either known-unhealthy
 * (per the gw2HealthCheck cron, checked every minute) or returns a 429 for this call.
 *
 * If direct returns a 429 and the proxy is *also* known-unhealthy, the proxy attempt is
 * skipped entirely and direct's 429 is returned as-is — a real, recognized rate-limit
 * response beats a proxy attempt unlikely to do better. The same preference applies if the
 * proxy is attempted anyway but returns something less useful than a 429 (5xx, 401, etc.).
 *
 * `path` is appended directly to GW2_API_BASE / GW2_PROXY_BASE (both already include
 * the `/v2` prefix) — callers should NOT include a leading `/v2`.
 *
 * Callers are responsible for their own Authorization/User-Agent headers via `init`;
 * this function only adds X-Proxy-Key when the proxy path is actually used, since ArenaNet
 * must never see that header (Caddy also strips it, but it's not sent at all from here).
 *
 * Timeout is managed internally via `timeoutMs`, giving the direct and proxy attempts their
 * own independent budgets — callers must NOT pass their own `init.signal`. AbortSignal.timeout()
 * fires once and stays aborted permanently; reusing one caller-supplied signal across both
 * attempts would mean a direct-side timeout poisons the proxy fetch too (it'd reject instantly
 * on the already-aborted signal), defeating the fallback in exactly the case it exists for.
 */
export async function gw2Fetch(
  env: CloudflareEnv,
  path: string,
  init: RequestInit = {},
  timeoutMs = 10_000,
): Promise<Response> {
  if (!path.startsWith('/')) {
    throw new Error(`gw2Fetch: path must start with "/", got "${path}"`);
  }

  const directHealthy =
    localDirectUnhealthyUntil <= Date.now() && (await isMarkedHealthy(env, GW2_DIRECT_UNHEALTHY_KV_KEY));
  let directResponse: Response | null = null;
  let directFailure: DirectFailure | null = null;

  if (directHealthy) {
    const attempt = await attemptDirectFetch(env, path, init, timeoutMs);
    if (attempt.kind === 'ok') return attempt.response;
    directResponse = attempt.response;
    directFailure = attempt.failure;
  }

  // Direct already gave us a real, recognized 429 (Retry-After, GW2RateLimitError handling
  // downstream). Only read proxy health in that branch so bypassed calls during cooldown don't
  // waste a KV lookup; if the proxy is also known-unhealthy, preserve direct's 429 without
  // opening the per-isolate direct cooldown.
  if (directResponse?.status === 429 && !(await isMarkedHealthy(env, GW2_PROXY_UNHEALTHY_KV_KEY))) {
    return directResponse;
  }

  const proxyUrl = new URL(`${env.GW2_PROXY_BASE}${path}`);
  const proxyHeaders = new Headers(init.headers);
  if (isNonEmptyString(env.GW2_PROXY_SHARED_KEY)) {
    proxyHeaders.set('X-Proxy-Key', env.GW2_PROXY_SHARED_KEY);
  }

  try {
    const proxyResponse = await fetch(proxyUrl, {
      ...init,
      headers: proxyHeaders,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const proxyUsable = proxyResponse.ok || proxyResponse.status === 404;
    // Don't let a less-useful proxy failure (5xx, 401, etc.) replace a direct 429 we already
    // have in hand — a usable upstream response (2xx or 404) or a 429 from either path is a
    // recognized, handleable response; anything else from the proxy is strictly worse than
    // the 429 we're about to discard.
    if (directResponse && !proxyUsable && proxyResponse.status !== 429) {
      return directResponse;
    }
    if (directFailure !== null) {
      // Only lock this isolate onto the proxy for 60s when the proxy actually returned a
      // usable upstream response (2xx or 404). Leaving the cooldown closed on proxy 429/5xx
      // preserves direct-429 fallback and lets whichever path recovers first win.
      if (proxyUsable) {
        localDirectUnhealthyUntil = Date.now() + LOCAL_DIRECT_COOLDOWN_MS;
      }
      logDirectFallback(path, directFailure, proxyResponse.status);
    }
    return proxyResponse;
  } catch (proxyError) {
    // Both paths failed outright — surface direct's real response (e.g. its 429) rather than
    // an opaque network error the caller has no existing handling for, if we have one to give.
    if (directResponse) return directResponse;
    throw proxyError;
  }
}
