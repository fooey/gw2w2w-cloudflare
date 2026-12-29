import type { Guild } from '@repo/service-api/types';
import { isNonEmptyString } from '@repo/utils';

import type { ServiceApiClient } from '#lib/api/api.client';
import type { GuildCacheInfo } from '#lib/guild-refresh.server';

/**
 * A 4xx is a real answer: service-api returns 404 for a guild that does not exist and 400 for a
 * malformed id, and neither is fixed by asking again. A 5xx is not an answer at all — it is
 * service-api erroring, or the SERVICE_API binding failing because the Worker is down, which
 * the runtime surfaces as a synthesised 5xx response rather than a thrown error.
 *
 * Flattening a 5xx to `null` makes the caller render "No guild found", stating as established fact
 * something that was never established. Throwing instead lets the route return a 503. The 500
 * threshold matches `interpretErrorStatus` in lib/api/wvw/matches.ts.
 */
function assertAnswered(res: { status: number }): void {
  if (res.status >= 500) throw new Error(`guild lookup failed upstream (${res.status.toString()})`);
}

function parseIsoHeader(value: string | null): string | null {
  if (!isNonEmptyString(value)) return null;
  try {
    return Temporal.Instant.from(value).toString();
  } catch {
    return null;
  }
}

export function extractGuildCacheInfo(headers: Headers): GuildCacheInfo | null {
  const cachedAt = parseIsoHeader(headers.get('x-cache-updated'));
  const expiresAt = parseIsoHeader(headers.get('x-cache-expires'));
  if (cachedAt === null && expiresAt === null) return null;
  return { cachedAt, expiresAt };
}

export interface GuildLookupResult {
  readonly guild: Guild;
  readonly cacheInfo: GuildCacheInfo | null;
}

export async function fetchGuildWithMeta(api: ServiceApiClient, guildId: string): Promise<GuildLookupResult | null> {
  const res = await api.gw2.guild[':guildId'].$get({ param: { guildId } });
  assertAnswered(res);
  if (!res.ok) return null;
  return {
    guild: await res.json(),
    cacheInfo: extractGuildCacheInfo(res.headers),
  };
}

export async function fetchGuildByNameWithMeta(api: ServiceApiClient, name: string): Promise<GuildLookupResult | null> {
  const res = await api.gw2.guild.search.$get({ query: { name: name.toLocaleLowerCase() } });
  assertAnswered(res);
  if (!res.ok) return null;
  return {
    guild: await res.json(),
    cacheInfo: extractGuildCacheInfo(res.headers),
  };
}

export async function fetchGuild(api: ServiceApiClient, guildId: string) {
  const result = await fetchGuildWithMeta(api, guildId);
  return result?.guild ?? null;
}

export async function fetchGuildByName(api: ServiceApiClient, name: string) {
  const result = await fetchGuildByNameWithMeta(api, name);
  return result?.guild ?? null;
}
