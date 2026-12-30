import { isNonEmptyString } from '@repo/utils';

import type { CloudflareEnv } from '#index';
import { GW2_DIRECT_UNHEALTHY_KV_KEY, GW2_PROXY_UNHEALTHY_KV_KEY } from '#lib/resources/gw2Fetch';

const HEALTH_CHECK_PATH = '/build';
// Longer than the 1-minute cron interval + Cloudflare KV's 60-second edge read cache
// (120s worst-case staleness), with an extra 60s margin so a delayed/missed tick
// doesn't flip status back to "healthy" before the next probe refreshes the timestamp.
// Recovery begins when a healthy probe deletes the key; other locations may continue seeing cached data.
export const UNHEALTHY_COOLDOWN_MS = 180_000;
const HEALTH_CHECK_TIMEOUT_MS = 5000;

interface ProbeResult {
  ok: boolean;
  status: number | null;
  durationMs: number;
}

async function updateHealthKey(env: CloudflareEnv, kvKey: string, ok: boolean): Promise<void> {
  try {
    // Any non-OK response (429, 5xx, network error, etc.) marks the endpoint unhealthy.
    await (ok
      ? env.EMBLEM_ENGINE_GUILD_LOOKUP.delete(kvKey)
      : env.EMBLEM_ENGINE_GUILD_LOOKUP.put(kvKey, String(Date.now() + UNHEALTHY_COOLDOWN_MS), { expirationTtl: 300 }));
  } catch (error) {
    const errorName = error instanceof Error ? error.name : 'UnknownError';
    console.warn({
      event: 'gw2_health_check_kv_error',
      kvKey,
      ok,
      errorName,
      message: `[gw2HealthCheck] KV update failed (${errorName}) key=${kvKey}`,
    });
  }
}

async function probeEndpoint(
  env: CloudflareEnv,
  url: string,
  headers: Record<string, string>,
  kvKey: string,
): Promise<ProbeResult> {
  const startMs = Date.now();
  let result: ProbeResult;
  try {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(HEALTH_CHECK_TIMEOUT_MS) });
    result = { ok: response.ok, status: response.status, durationMs: Math.max(0, Date.now() - startMs) };
  } catch {
    result = { ok: false, status: null, durationMs: Math.max(0, Date.now() - startMs) };
  }

  await updateHealthKey(env, kvKey, result.ok);
  return result;
}

/**
 * Probes both the direct and proxy GW2 API paths independently of any in-flight request,
 * writing circuit-breaker state to KV that gw2Fetch() reads to decide routing. Runs on its
 * own cron schedule (not attached to real traffic) so there's exactly one writer for this
 * shared state, and in-flight requests never pay the cost of a full-timeout probe themselves.
 */
export async function checkGw2Health(env: CloudflareEnv): Promise<void> {
  const proxyHeaders: Record<string, string> = { 'User-Agent': 'gw2w2w.com' };
  if (isNonEmptyString(env.GW2_PROXY_SHARED_KEY)) {
    proxyHeaders['X-Proxy-Key'] = env.GW2_PROXY_SHARED_KEY;
  }

  const [direct, proxy] = await Promise.all([
    probeEndpoint(
      env,
      `${env.GW2_API_BASE}${HEALTH_CHECK_PATH}`,
      { 'User-Agent': 'gw2w2w.com' },
      GW2_DIRECT_UNHEALTHY_KV_KEY,
    ),
    probeEndpoint(env, `${env.GW2_PROXY_BASE}${HEALTH_CHECK_PATH}`, proxyHeaders, GW2_PROXY_UNHEALTHY_KV_KEY),
  ]);

  const deltaMs = direct.ok && proxy.ok ? proxy.durationMs - direct.durationMs : null;
  const payload = {
    event: 'gw2_health_check',
    directOk: direct.ok,
    directStatus: direct.status,
    directMs: direct.durationMs,
    proxyOk: proxy.ok,
    proxyStatus: proxy.status,
    proxyMs: proxy.durationMs,
    deltaMs,
    message: `[gw2HealthCheck] direct=${direct.status ?? 'ERR'} (${direct.durationMs}ms) proxy=${proxy.status ?? 'ERR'} (${proxy.durationMs}ms)${deltaMs === null ? '' : ` delta=${deltaMs}ms`}`,
  };

  if (!direct.ok || !proxy.ok) {
    console.warn(payload);
  } else {
    console.info(payload);
  }
}
