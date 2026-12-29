import { beforeEach, describe, expect, it, vi } from 'vitest';

import { guildCacheTag } from '@repo/utils';

import type { CloudflareEnv } from '#index';
import ServiceApiWorker, { app } from '#index';

import { CACHE_TTL } from './constants';
import { purgeGuildCache } from './guild';

const GUILD_ID = '4BBB52AA-D768-4FC6-8EDE-C299F2822F0F';
const GUILD_ID_LOWER = GUILD_ID.toLowerCase();
const SAMPLE_UPLOADED = new Date('2026-12-26T12:00:00.000Z');

const DEFAULT_PURGE_RESULT: CachePurgeResult = { success: true, errors: [] };

function parseMaxAge(res: Response): number {
  const match = /max-age=(?<seconds>\d+)/u.exec(res.headers.get('cache-control') ?? '');
  return Number(match?.groups?.seconds ?? Number.NaN);
}

function makeMockEnv(
  r2Entries: Record<string, unknown> = {},
  kvEntries: Record<string, string> = {},
  options: { expiresInSeconds?: number; kvDeleteError?: Error } = {},
) {
  const { expiresInSeconds = 3600, kvDeleteError } = options;
  const expiresAt = Temporal.Now.instant().add({ seconds: expiresInSeconds }).toString();
  const r2Get = vi.fn<
    (key: string) => Promise<{
      uploaded: Date;
      customMetadata: { expiresAt: string };
      json: () => Promise<unknown>;
    } | null>
  >(async (key) => {
    const value = r2Entries[key];
    if (value === undefined) return null;
    return {
      uploaded: SAMPLE_UPLOADED,
      customMetadata: { expiresAt },
      json: async () => value,
    };
  });
  const r2Delete = vi.fn<(keys: string | string[]) => Promise<void>>(async () => {});
  const kvGet = vi.fn<(key: string) => Promise<string | null>>(async (key) => kvEntries[key] ?? null);
  const kvDelete = vi.fn<(key: string) => Promise<void>>(async () => {
    if (kvDeleteError) throw kvDeleteError;
  });

  const env = {
    EMBLEM_ASSETS: { get: r2Get, delete: r2Delete },
    EMBLEM_ENGINE_GUILD_LOOKUP: { get: kvGet, delete: kvDelete },
  };

  return {
    env: env as unknown as CloudflareEnv,
    expiresAt,
    r2Get,
    r2Delete,
    kvDelete,
  };
}

function makeMockCache(result: CachePurgeResult = DEFAULT_PURGE_RESULT) {
  const purge = vi.fn<CacheContext['purge']>(async () => result);
  const invalidate = vi.fn<CacheContext['invalidate']>(async () => result);
  return { cache: { purge, invalidate } satisfies CacheContext, purge };
}

describe('purgeGuildCache', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockReturnValue();
    vi.spyOn(console, 'warn').mockReturnValue();
    vi.spyOn(console, 'error').mockReturnValue();
  });

  it('rejects invalid guild UUIDs without touching storage or edge cache', async () => {
    const { env, r2Delete, kvDelete } = makeMockEnv();
    const { cache, purge } = makeMockCache();

    const result = await purgeGuildCache('not-a-uuid', env, 'Some Guild', cache);

    expect(result).toStrictEqual({ purged: false, edgePurged: false });
    expect(r2Delete).not.toHaveBeenCalled();
    expect(kvDelete).not.toHaveBeenCalled();
    expect(purge).not.toHaveBeenCalled();
  });

  it('deletes R2 guild keys, discovered KV name keys, and purges the guild Workers Cache tag', async () => {
    const { env, r2Delete, kvDelete } = makeMockEnv({
      [`guild:${GUILD_ID}`]: { id: GUILD_ID, name: 'ArenaNet', tag: 'ANet' },
    });
    const { cache, purge } = makeMockCache();

    const result = await purgeGuildCache(GUILD_ID, env, 'Old Guild Name', cache);

    expect(result).toStrictEqual({ purged: true, edgePurged: true });
    expect(r2Delete).toHaveBeenCalledWith([`guild:${GUILD_ID}`, `guild:${GUILD_ID_LOWER}`]);
    expect(kvDelete).toHaveBeenCalledWith('guild-name:old guild name');
    expect(kvDelete).toHaveBeenCalledWith('guild-name:arenanet');
    expect(purge).toHaveBeenCalledWith({ tags: [guildCacheTag(GUILD_ID)] });
  });

  it('still deletes R2 and KV and reports edgePurged=false when edge cache purge fails', async () => {
    const { env, r2Delete, kvDelete } = makeMockEnv({
      [`guild:${GUILD_ID}`]: { id: GUILD_ID, name: 'ArenaNet', tag: 'ANet' },
    });
    const { cache, purge } = makeMockCache({ success: false, errors: [{ code: 1000, message: 'rate limited' }] });

    const result = await purgeGuildCache(GUILD_ID, env, undefined, cache);

    expect(r2Delete).toHaveBeenCalledTimes(1);
    expect(kvDelete).toHaveBeenCalledWith('guild-name:arenanet');
    expect(purge).toHaveBeenCalledWith({ tags: [guildCacheTag(GUILD_ID)] });
    expect(result).toStrictEqual({ purged: true, edgePurged: false });
  });

  it('succeeds when ExecutionContext.cache is unavailable (local dev)', async () => {
    const { env, r2Delete } = makeMockEnv();

    const result = await purgeGuildCache(GUILD_ID, env);

    expect(r2Delete).toHaveBeenCalledTimes(1);
    expect(result).toStrictEqual({ purged: true, edgePurged: true });
  });

  it('still purges Workers Cache when a KV reverse-index delete throws', async () => {
    const { env, r2Delete } = makeMockEnv(
      { [`guild:${GUILD_ID}`]: { id: GUILD_ID, name: 'ArenaNet', tag: 'ANet' } },
      {},
      { kvDeleteError: new Error('KV transient error') },
    );
    const { cache, purge } = makeMockCache();

    const result = await purgeGuildCache(GUILD_ID, env, undefined, cache);

    expect(r2Delete).toHaveBeenCalledTimes(1);
    expect(purge).toHaveBeenCalledWith({ tags: [guildCacheTag(GUILD_ID)] });
    expect(result).toStrictEqual({ purged: true, edgePurged: true });
  });
});

describe('ServiceApiWorker guild cache tags and RPC', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockReturnValue();
  });

  it('rejects path-traversal and non-UUID guildId params with 400', async () => {
    const { env, r2Get } = makeMockEnv();

    const traversalRes = await app.fetch(new Request('http://localhost/gw2/guild/..%2Faccount'), env);
    const invalidRes = await app.fetch(new Request('http://localhost/gw2/guild/not-a-uuid'), env);

    expect(traversalRes.status).toBe(400);
    expect(invalidRes.status).toBe(400);
    expect(r2Get).not.toHaveBeenCalled();
  });

  it('canonicalizes mixed-case UUIDs to uppercase and clamps HTTP max-age to remaining R2 TTL', async () => {
    const { env, r2Get } = makeMockEnv(
      { [`guild:${GUILD_ID}`]: { id: GUILD_ID, name: 'ArenaNet', tag: 'ANet' } },
      {},
      { expiresInSeconds: 300 },
    );
    const mixedCase = '4bbb52AA-d768-4fc6-8ede-c299f2822f0f';

    const res = await app.fetch(new Request(`http://localhost/gw2/guild/${mixedCase}`), env);
    const maxAge = parseMaxAge(res);

    expect(res.status).toBe(200);
    expect(r2Get).toHaveBeenCalledWith(`guild:${GUILD_ID}`);
    expect(maxAge).toBeGreaterThanOrEqual(290);
    expect(maxAge).toBeLessThanOrEqual(300);
  });

  it('emits Cache-Tag and cache timestamp headers on GET /gw2/guild/:guildId and GET /gw2/guild/search', async () => {
    const { env, expiresAt } = makeMockEnv(
      { [`guild:${GUILD_ID}`]: { id: GUILD_ID, name: 'ArenaNet', tag: 'ANet' } },
      { 'guild-name:arenanet': JSON.stringify(GUILD_ID) },
      { expiresInSeconds: CACHE_TTL.user.http + 3600 },
    );

    const byIdRes = await app.fetch(new Request(`http://localhost/gw2/guild/${GUILD_ID}`), env);
    const searchRes = await app.fetch(new Request('http://localhost/gw2/guild/search?name=ArenaNet'), env);

    expect(byIdRes.status).toBe(200);
    expect(byIdRes.headers.get('cache-tag')).toBe(guildCacheTag(GUILD_ID));
    expect(byIdRes.headers.get('cache-control')).toBe(`public, max-age=${CACHE_TTL.user.http.toString()}`);
    expect(byIdRes.headers.get('x-cache-updated')).toBe(SAMPLE_UPLOADED.toISOString());
    expect(byIdRes.headers.get('x-cache-expires')).toBe(expiresAt);

    expect(searchRes.status).toBe(200);
    expect(searchRes.headers.get('cache-tag')).toBe(guildCacheTag(GUILD_ID));
    expect(searchRes.headers.get('cache-control')).toBe(`public, max-age=${CACHE_TTL.user.http.toString()}`);
    expect(searchRes.headers.get('x-cache-updated')).toBe(SAMPLE_UPLOADED.toISOString());
    expect(searchRes.headers.get('x-cache-expires')).toBe(expiresAt);
  });

  it('exposes purgeGuild on ServiceApiWorker entrypoint', async () => {
    const { env, r2Delete } = makeMockEnv();
    const { cache, purge } = makeMockCache();
    const ctx = { cache } as unknown as ExecutionContext;
    const worker = new ServiceApiWorker(ctx, env);

    const result = await worker.purgeGuild(GUILD_ID);

    expect(result).toStrictEqual({ purged: true, edgePurged: true });
    expect(r2Delete).toHaveBeenCalledTimes(1);
    expect(purge).toHaveBeenCalledWith({ tags: [guildCacheTag(GUILD_ID)] });
  });
});
