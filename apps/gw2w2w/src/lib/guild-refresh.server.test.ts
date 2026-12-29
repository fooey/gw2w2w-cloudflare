import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { GuildRefreshEnv } from './guild-refresh.server';
import {
  GUILD_REFRESH_COOLDOWN_SECONDS,
  guildRefreshCooldownKey,
  handleGuildRefreshRequest,
  isSameOriginRefreshRequest,
  readGuildRefreshCooldown,
} from './guild-refresh.server';

const GUILD_ID = '4BBB52AA-D768-4FC6-8EDE-C299F2822F0F';

interface MockEnvOptions {
  rateLimitSuccess?: boolean;
  existingCooldown?: string | null;
  apiPurge?: { purged: boolean; edgePurged: boolean };
  emblemPurge?: { purged: boolean; edgePurged: boolean };
}

function makeEnv(options: MockEnvOptions = {}) {
  const {
    rateLimitSuccess = true,
    existingCooldown = null,
    apiPurge = { purged: true, edgePurged: true },
    emblemPurge = { purged: true, edgePurged: true },
  } = options;

  const kvGet = vi.fn<() => Promise<string | null>>(async () => existingCooldown);
  const kvPut = vi.fn<() => Promise<void>>(async () => {});
  const kvDelete = vi.fn<() => Promise<void>>(async () => {});
  const limit = vi.fn<RateLimit['limit']>(async () => ({ success: rateLimitSuccess }));
  const apiPurgeGuild = vi.fn<(guildId: string) => Promise<{ purged: boolean; edgePurged: boolean }>>(
    async () => apiPurge,
  );
  const emblemPurgeGuild = vi.fn<(guildId: string) => Promise<{ purged: boolean; edgePurged: boolean }>>(
    async () => emblemPurge,
  );

  const env = {
    EMBLEM_ENGINE_GUILD_LOOKUP: { get: kvGet, put: kvPut, delete: kvDelete },
    GUILD_REFRESH_LIMITER: { limit },
    SERVICE_API: { purgeGuild: apiPurgeGuild },
    SERVICE_EMBLEM: { purgeGuild: emblemPurgeGuild },
  };

  return {
    env: env as unknown as GuildRefreshEnv,
    kvGet,
    kvPut,
    kvDelete,
    limit,
    apiPurgeGuild,
    emblemPurgeGuild,
  };
}

function makePostRequest(
  path: string,
  options: { origin?: string | null; secFetchSite?: string | null; ip?: string; body?: URLSearchParams } = {},
): Request {
  const { origin = 'https://gw2w2w.com', secFetchSite = 'same-origin', ip = '203.0.113.10', body } = options;
  const headers = new Headers();
  if (origin !== null) headers.set('origin', origin);
  if (secFetchSite !== null) headers.set('sec-fetch-site', secFetchSite);
  if (ip) headers.set('cf-connecting-ip', ip);

  return new Request(`https://gw2w2w.com${path}`, {
    method: 'POST',
    headers,
    ...(body ? { body } : {}),
  });
}

describe('isSameOriginRefreshRequest', () => {
  it('accepts matching Origin with same-origin Sec-Fetch-Site', () => {
    expect(isSameOriginRefreshRequest(makePostRequest(`/guilds/${GUILD_ID}`))).toBe(true);
  });

  it('rejects missing Origin, mismatched Origin, or cross-site Sec-Fetch-Site', () => {
    expect(isSameOriginRefreshRequest(makePostRequest(`/guilds/${GUILD_ID}`, { origin: null }))).toBe(false);
    expect(isSameOriginRefreshRequest(makePostRequest(`/guilds/${GUILD_ID}`, { origin: 'https://evil.example' }))).toBe(
      false,
    );
    expect(isSameOriginRefreshRequest(makePostRequest(`/guilds/${GUILD_ID}`, { secFetchSite: 'cross-site' }))).toBe(
      false,
    );
  });
});

describe('readGuildRefreshCooldown', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockReturnValue();
  });

  it('returns an active future cooldown timestamp and null when expired or missing', async () => {
    const now = 1_700_000_000_000;
    const future = now + 60_000;
    const active = makeEnv({ existingCooldown: String(future) });
    const expired = makeEnv({ existingCooldown: String(now - 1000) });
    const missing = makeEnv({ existingCooldown: null });

    await expect(readGuildRefreshCooldown(GUILD_ID, active.env, now)).resolves.toBe(future);
    await expect(readGuildRefreshCooldown(GUILD_ID, expired.env, now)).resolves.toBeNull();
    await expect(readGuildRefreshCooldown(GUILD_ID, missing.env, now)).resolves.toBeNull();
    await expect(readGuildRefreshCooldown('not-a-uuid', active.env, now)).resolves.toBeNull();
  });
});

describe('handleGuildRefreshRequest', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockReturnValue();
    vi.spyOn(console, 'error').mockReturnValue();
  });

  it('rejects non-POST requests with 405', async () => {
    const { env, limit } = makeEnv();
    const req = new Request(`https://gw2w2w.com/guilds/${GUILD_ID}`, { method: 'DELETE' });

    const res = await handleGuildRefreshRequest(req, GUILD_ID, env);

    expect(res.status).toBe(405);
    expect(res.body).toMatchObject({ ok: false, reason: 'method_not_allowed' });
    expect(limit).not.toHaveBeenCalled();
  });

  it('rejects cross-origin requests with 403 before consuming rate limit quota', async () => {
    const { env, limit } = makeEnv();
    const req = makePostRequest(`/guilds/${GUILD_ID}`, { origin: 'https://attacker.example' });

    const res = await handleGuildRefreshRequest(req, GUILD_ID, env);

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ ok: false, reason: 'forbidden' });
    expect(limit).not.toHaveBeenCalled();
  });

  it('rejects invalid guild IDs with 400', async () => {
    const { env, limit } = makeEnv();
    const req = makePostRequest('/guilds/ArenaNet', { body: new URLSearchParams({ guildId: 'bad-id' }) });

    const res = await handleGuildRefreshRequest(req, 'ArenaNet', env);

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ ok: false, reason: 'invalid_guild' });
    expect(limit).not.toHaveBeenCalled();
  });

  it('enforces the per-IP rate limit with 429 before reading KV or calling RPCs', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockReturnValue();
    const { env, limit, kvGet, apiPurgeGuild, emblemPurgeGuild } = makeEnv({ rateLimitSuccess: false });
    const req = makePostRequest(`/guilds/${GUILD_ID}`, { ip: '198.51.100.42' });

    const res = await handleGuildRefreshRequest(req, GUILD_ID, env);

    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ ok: false, reason: 'rate_limited' });
    expect(limit).toHaveBeenCalledWith({ key: 'guild-refresh:198.51.100.42' });
    expect(warnSpy).toHaveBeenCalledWith({
      event: 'guild_refresh_rate_limited',
      guildId: GUILD_ID,
      ip: '198.51.100.42',
      message: `[guild-refresh] rate_limited guildId=${GUILD_ID} ip=198.51.100.42`,
    });
    expect(kvGet).not.toHaveBeenCalled();
    expect(apiPurgeGuild).not.toHaveBeenCalled();
    expect(emblemPurgeGuild).not.toHaveBeenCalled();
  });

  it('enforces the 5-minute per-guild KV cooldown with 429', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockReturnValue();
    const cooldownUntil = Date.now() + 120_000;
    const { env, apiPurgeGuild, emblemPurgeGuild } = makeEnv({ existingCooldown: String(cooldownUntil) });
    const req = makePostRequest(`/guilds/${GUILD_ID}`);

    const res = await handleGuildRefreshRequest(req, GUILD_ID, env);

    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ ok: false, reason: 'cooldown', cooldownUntil });
    expect(warnSpy).not.toHaveBeenCalled();
    expect(apiPurgeGuild).not.toHaveBeenCalled();
    expect(emblemPurgeGuild).not.toHaveBeenCalled();
  });

  it('purges service-api before service-emblem, canonicalizes UUID casing, and writes a 5-minute KV cooldown', async () => {
    const order: string[] = [];
    const { env, kvPut, apiPurgeGuild, emblemPurgeGuild } = makeEnv();
    apiPurgeGuild.mockImplementationOnce(async () => {
      order.push('api');
      return { purged: true, edgePurged: true };
    });
    emblemPurgeGuild.mockImplementationOnce(async () => {
      order.push('emblem');
      return { purged: true, edgePurged: true };
    });
    const mixedCase = '4bbb52AA-d768-4fc6-8ede-c299f2822f0f';
    const req = makePostRequest('/guilds/ArenaNet', { body: new URLSearchParams({ guildId: mixedCase }) });

    const res = await handleGuildRefreshRequest(req, 'ArenaNet', env);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, edgePurged: true });
    expect(order).toStrictEqual(['api', 'emblem']);
    expect(apiPurgeGuild).toHaveBeenCalledWith(GUILD_ID);
    expect(emblemPurgeGuild).toHaveBeenCalledWith(GUILD_ID);
    expect(kvPut).toHaveBeenCalledWith(guildRefreshCooldownKey(GUILD_ID), expect.any(String), {
      expirationTtl: GUILD_REFRESH_COOLDOWN_SECONDS,
    });
  });

  it('rolls back KV cooldown and returns cooldownUntil=null when edge cache purge fails', async () => {
    const { env, kvPut, kvDelete } = makeEnv({ apiPurge: { purged: true, edgePurged: false } });
    const req = makePostRequest(`/guilds/${GUILD_ID}`);

    const res = await handleGuildRefreshRequest(req, GUILD_ID, env);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, edgePurged: false, cooldownUntil: null });
    expect(kvPut).toHaveBeenCalledTimes(1);
    expect(kvDelete).toHaveBeenCalledWith(guildRefreshCooldownKey(GUILD_ID));
  });

  it('rejects concurrent duplicate refreshes for the same guild in one isolate', async () => {
    const pending = Promise.withResolvers<{ purged: boolean; edgePurged: boolean }>();
    const { env, apiPurgeGuild, emblemPurgeGuild } = makeEnv();
    apiPurgeGuild.mockImplementationOnce(async () => pending.promise);

    const first = handleGuildRefreshRequest(makePostRequest(`/guilds/${GUILD_ID}`), GUILD_ID, env);
    await vi.waitFor(() => {
      expect(apiPurgeGuild).toHaveBeenCalledTimes(1);
    });
    const duplicate = await handleGuildRefreshRequest(makePostRequest(`/guilds/${GUILD_ID}`), GUILD_ID, env);
    pending.resolve({ purged: true, edgePurged: true });
    const firstRes = await first;

    expect(duplicate.status).toBe(429);
    expect(duplicate.body).toMatchObject({ ok: false, reason: 'cooldown' });
    expect(firstRes.status).toBe(200);
    expect(emblemPurgeGuild).toHaveBeenCalledTimes(1);
  });

  it('returns 500 inline error when the rate limiter throws and ignores spoofed X-Forwarded-For', async () => {
    const { env, limit } = makeEnv();
    limit.mockRejectedValueOnce(new Error('limiter unavailable'));
    const headers = new Headers({
      'origin': 'https://gw2w2w.com',
      'sec-fetch-site': 'same-origin',
      'x-forwarded-for': '198.51.100.99',
    });
    const req = new Request(`https://gw2w2w.com/guilds/${GUILD_ID}`, { method: 'POST', headers });

    const res = await handleGuildRefreshRequest(req, GUILD_ID, env);

    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ ok: false, reason: 'error' });
    expect(limit).toHaveBeenCalledWith({ key: 'guild-refresh:unknown' });
  });

  it('returns 500 and rolls back KV cooldown when an RPC throws', async () => {
    const { env, kvDelete, apiPurgeGuild } = makeEnv();
    apiPurgeGuild.mockRejectedValueOnce(new Error('RPC unavailable'));
    const req = makePostRequest(`/guilds/${GUILD_ID}`);

    const res = await handleGuildRefreshRequest(req, GUILD_ID, env);

    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ ok: false, reason: 'error' });
    expect(kvDelete).toHaveBeenCalledWith(guildRefreshCooldownKey(GUILD_ID));
  });

  it('fails closed with 500 without calling purge RPCs when the KV cooldown write fails', async () => {
    const { env, kvPut, kvDelete, apiPurgeGuild, emblemPurgeGuild } = makeEnv();
    kvPut.mockRejectedValueOnce(new Error('KV outage'));
    const req = makePostRequest(`/guilds/${GUILD_ID}`);

    const res = await handleGuildRefreshRequest(req, GUILD_ID, env);

    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ ok: false, reason: 'error' });
    expect(apiPurgeGuild).not.toHaveBeenCalled();
    expect(emblemPurgeGuild).not.toHaveBeenCalled();
    expect(kvDelete).not.toHaveBeenCalled();
  });
});
