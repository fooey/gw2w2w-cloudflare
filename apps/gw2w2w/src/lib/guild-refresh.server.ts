import { isNonEmptyString, validateArenaNetUuid } from '@repo/utils';

import { decodeRouteParam } from '#lib/utils/decodeRouteParam';

/** Minimum interval between manual refreshes for the same guild (5 minutes). */
export const GUILD_REFRESH_COOLDOWN_SECONDS = 300;

// Isolate-local guard preventing concurrent duplicate POSTs for the same guild from fanning out
// parallel purge RPCs while the first request's KV write / RPCs are still in flight.
const inflightRefreshes = new Set<string>();

export type GuildRefreshActionData =
  | {
      readonly ok: true;
      readonly refreshedAt: number;
      readonly cooldownUntil: number | null;
      readonly edgePurged: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: 'forbidden' | 'method_not_allowed' | 'invalid_guild' | 'rate_limited' | 'cooldown' | 'error';
      readonly message: string;
      readonly cooldownUntil?: number;
    };

export interface GuildRefreshResponse {
  readonly status: number;
  readonly body: GuildRefreshActionData;
}

export interface GuildCacheInfo {
  readonly cachedAt: string | null;
  readonly expiresAt: string | null;
}

export interface GuildEmblemColor {
  readonly id: number;
  readonly name: string;
  readonly rgb: readonly [number, number, number];
}

export function guildRefreshCooldownKey(guildId: string): string {
  return `refresh-cooldown:${guildId.toLowerCase()}`;
}

/**
 * Reads the active cooldown expiry timestamp (epoch ms) for a guild, or `null` if none is active.
 * Non-fatal on KV errors so page loads never break.
 */
export async function readGuildRefreshCooldown(
  guildId: string,
  env: Pick<CloudflareEnv, 'EMBLEM_ENGINE_GUILD_LOOKUP'>,
  now: number = Date.now(),
): Promise<number | null> {
  if (!validateArenaNetUuid(guildId)) return null;
  try {
    const raw = await env.EMBLEM_ENGINE_GUILD_LOOKUP.get(guildRefreshCooldownKey(guildId));
    if (raw === null) return null;
    const timestamp = Number(raw);
    if (!Number.isFinite(timestamp) || timestamp <= now) return null;
    return timestamp;
  } catch (error) {
    console.warn(`Failed to read guild refresh cooldown for ${guildId}:`, error);
    return null;
  }
}

export function isSameOriginRefreshRequest(request: Request): boolean {
  const secFetchSite = request.headers.get('sec-fetch-site');
  if (secFetchSite !== null && secFetchSite !== 'same-origin') {
    return false;
  }

  const origin = request.headers.get('origin');
  if (origin === null) {
    return false;
  }

  try {
    return origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function getClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (isNonEmptyString(cfIp)) return cfIp;

  return 'unknown';
}

async function clearCooldownBestEffort(
  guildId: string,
  env: Pick<CloudflareEnv, 'EMBLEM_ENGINE_GUILD_LOOKUP'>,
): Promise<void> {
  try {
    await env.EMBLEM_ENGINE_GUILD_LOOKUP.delete(guildRefreshCooldownKey(guildId));
  } catch (deleteError) {
    console.warn(`Failed to roll back guild refresh cooldown for ${guildId}:`, deleteError);
  }
}

export type GuildRefreshEnv = Pick<
  CloudflareEnv,
  'EMBLEM_ENGINE_GUILD_LOOKUP' | 'GUILD_REFRESH_LIMITER' | 'SERVICE_API' | 'SERVICE_EMBLEM'
>;

async function resolveGuildId(request: Request, routeGuildParam: string): Promise<string | null> {
  const decodedParam = decodeRouteParam(routeGuildParam);
  if (validateArenaNetUuid(decodedParam)) {
    return decodedParam.toUpperCase();
  }

  try {
    const formData = await request.formData();
    const submitted = formData.get('guildId');
    if (typeof submitted === 'string' && validateArenaNetUuid(submitted)) {
      return submitted.toUpperCase();
    }
  } catch {
    return null;
  }

  return null;
}

async function executeGuildPurge(guildId: string, env: GuildRefreshEnv): Promise<GuildRefreshResponse> {
  inflightRefreshes.add(guildId);
  const startedInstant = Temporal.Now.instant();
  const pendingCooldownUntil = startedInstant.add({ seconds: GUILD_REFRESH_COOLDOWN_SECONDS }).epochMilliseconds;
  let cooldownWritten = false;

  try {
    // Claim the KV cooldown before starting the cross-Worker RPCs (fail closed if KV cannot store it
    // so a KV outage never disables cooldown protection).
    await env.EMBLEM_ENGINE_GUILD_LOOKUP.put(guildRefreshCooldownKey(guildId), String(pendingCooldownUntil), {
      expirationTtl: GUILD_REFRESH_COOLDOWN_SECONDS,
    });
    cooldownWritten = true;

    // Purge service-api strictly before service-emblem so an incoming emblem request during the
    // purge cannot miss service-emblem, read stale guild JSON from service-api, and re-cache it.
    const apiResult = await env.SERVICE_API.purgeGuild(guildId);
    if (!apiResult.purged) {
      await clearCooldownBestEffort(guildId, env);
      return {
        status: 400,
        body: { ok: false, reason: 'invalid_guild', message: 'Invalid guild ID.' },
      };
    }

    const emblemResult = await env.SERVICE_EMBLEM.purgeGuild(guildId);
    if (!emblemResult.purged) {
      await clearCooldownBestEffort(guildId, env);
      return {
        status: 400,
        body: { ok: false, reason: 'invalid_guild', message: 'Invalid guild ID.' },
      };
    }

    const edgePurged = apiResult.edgePurged && emblemResult.edgePurged;
    const refreshedAt = Temporal.Now.instant().epochMilliseconds;

    if (!edgePurged) {
      // Do not lock the user out for 5 minutes when edge cache invalidation did not complete.
      await clearCooldownBestEffort(guildId, env);
      return {
        status: 200,
        body: { ok: true, refreshedAt, cooldownUntil: null, edgePurged: false },
      };
    }

    return {
      status: 200,
      body: { ok: true, refreshedAt, cooldownUntil: pendingCooldownUntil, edgePurged: true },
    };
  } catch (error) {
    if (cooldownWritten) await clearCooldownBestEffort(guildId, env);
    console.error(`Guild refresh purge failed for ${guildId}:`, error);
    return {
      status: 500,
      body: {
        ok: false,
        reason: 'error',
        message: 'Unable to refresh guild cache right now. Please try again shortly.',
      },
    };
  } finally {
    inflightRefreshes.delete(guildId);
  }
}

export async function handleGuildRefreshRequest(
  request: Request,
  routeGuildParam: string,
  env: GuildRefreshEnv,
): Promise<GuildRefreshResponse> {
  if (request.method !== 'POST') {
    return {
      status: 405,
      body: { ok: false, reason: 'method_not_allowed', message: 'Method not allowed.' },
    };
  }

  if (!isSameOriginRefreshRequest(request)) {
    return {
      status: 403,
      body: { ok: false, reason: 'forbidden', message: 'Cross-origin refresh requests are not allowed.' },
    };
  }

  const guildId = await resolveGuildId(request, routeGuildParam);
  if (guildId === null) {
    return {
      status: 400,
      body: { ok: false, reason: 'invalid_guild', message: 'Invalid guild ID.' },
    };
  }

  const clientIp = getClientIp(request);
  try {
    const rateLimit = await env.GUILD_REFRESH_LIMITER.limit({ key: `guild-refresh:${clientIp}` });
    if (!rateLimit.success) {
      console.warn({
        event: 'guild_refresh_rate_limited',
        guildId,
        ip: clientIp,
        message: `[guild-refresh] rate_limited guildId=${guildId} ip=${clientIp}`,
      });
      return {
        status: 429,
        body: {
          ok: false,
          reason: 'rate_limited',
          message: 'Too many refresh requests from your connection. Please wait a minute and try again.',
        },
      };
    }
  } catch (limitError) {
    console.error(`Guild refresh rate limiter failed for ${guildId}:`, limitError);
    return {
      status: 500,
      body: {
        ok: false,
        reason: 'error',
        message: 'Unable to refresh guild cache right now. Please try again shortly.',
      },
    };
  }

  if (inflightRefreshes.has(guildId)) {
    return {
      status: 429,
      body: {
        ok: false,
        reason: 'cooldown',
        message: 'A refresh for this guild is already in progress. Please wait a moment.',
      },
    };
  }

  const existingCooldown = await readGuildRefreshCooldown(guildId, env, Date.now());
  if (existingCooldown !== null) {
    return {
      status: 429,
      body: {
        ok: false,
        reason: 'cooldown',
        cooldownUntil: existingCooldown,
        message: 'This guild was refreshed recently. Please wait before refreshing again.',
      },
    };
  }

  return executeGuildPurge(guildId, env);
}
