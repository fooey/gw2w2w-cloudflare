import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resizeEmblemWebp } from '@repo/emblem-renderer/server';
import { guildCacheTag } from '@repo/utils';

import type { CachedEmblem, EmblemStore } from '#lib/emblem-cache';
import { getEmblemBytes, getEmblemBytesByGuildId, HttpError, searchGuild } from '#lib/api';

import { serviceEmblemRoute } from './emblem';

vi.mock(import('#lib/api'), async (importOriginal) => ({
  ...(await importOriginal()),
  getEmblemBytes: vi.fn<typeof getEmblemBytes>(async (_api, _emblem, _cache, size = 128) => new Uint8Array([size])),
  getEmblemBytesByGuildId: vi.fn<typeof getEmblemBytesByGuildId>(async (_api, _guild, _cache, size = 128) => ({
    base: new Uint8Array([128]),
    bytes: new Uint8Array([size]),
  })),
  searchGuild: vi.fn<typeof searchGuild>(),
}));
vi.mock(import('@repo/emblem-renderer/server'), async (importOriginal) => ({
  ...(await importOriginal()),
  resizeEmblemWebp: vi.fn<typeof resizeEmblemWebp>((_webp, size) => new Uint8Array([size])),
}));

const GUILD = '4BBB52AA-D768-4FC6-8EDE-C299F2822F0F';
const BASE_EXPIRY = new Date(Date.now() + 60 * 60 * 1000).toISOString();

/** An R2 bucket holding `entries`, recording writes. */
function makeStore(entries: Record<string, CachedEmblem>) {
  const put = vi.fn<EmblemStore['put']>(async () => null);
  const del = vi.fn<EmblemStore['delete']>(async () => {});
  const get = vi.fn<EmblemStore['get']>(async (key) => {
    const entry = entries[key];
    return entry
      ? { customMetadata: { expiresAt: entry.expiresAt }, arrayBuffer: async () => new Uint8Array(entry.bytes).buffer }
      : null;
  });
  return { get, put, delete: del };
}

function makeEnv(store: ReturnType<typeof makeStore> = makeStore({})) {
  return {
    EMBLEM_ASSETS: store,
    EMBLEM_ENGINE_GUILD_LOOKUP: {},
    SERVICE_API: { fetch: vi.fn<typeof fetch>() },
  };
}

/** Requests the guild route at `size`, then waits for every waitUntil write to land. */
async function requestEmblem(store: ReturnType<typeof makeStore>, size: number) {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (p: Promise<unknown>) => pending.push(p),
    passThroughOnException: vi.fn<() => void>(),
    props: {},
  };
  const env = { EMBLEM_ASSETS: store, EMBLEM_ENGINE_GUILD_LOOKUP: {}, SERVICE_API: { fetch: vi.fn<typeof fetch>() } };
  const res = await serviceEmblemRoute.request(`/${GUILD}?size=${size}`, {}, env, ctx);
  await Promise.all(pending);
  const writes = store.put.mock.calls.map(([key, value, options]) => ({
    key,
    bytes: [...value],
    expiresAt: options.customMetadata?.expiresAt,
  }));
  return {
    status: res.status,
    cacheControl: res.headers.get('cache-control'),
    cacheTag: res.headers.get('cache-tag'),
    body: [...new Uint8Array(await res.arrayBuffer())],
    writes,
  };
}

describe('guild emblem route', () => {
  beforeEach(() => {
    // The route logs every cache hit and miss, and warns when it re-renders.
    vi.spyOn(console, 'info').mockReturnValue();
    vi.spyOn(console, 'warn').mockReturnValue();
  });

  it('serves a cached size directly', async () => {
    const store = makeStore({ [`emblems:${GUILD}:48`]: { bytes: new Uint8Array([7]), expiresAt: BASE_EXPIRY } });
    const result = await requestEmblem(store, 48);

    expect(result).toStrictEqual({
      status: 200,
      cacheControl: 'public, max-age=86400',
      cacheTag: guildCacheTag(GUILD),
      body: [7],
      writes: [],
    });
    expect(getEmblemBytesByGuildId).not.toHaveBeenCalled();
  });

  it('resizes other sizes from a cached 128px emblem, skipping service-api and keeping its expiry', async () => {
    const store = makeStore({ [`emblems:${GUILD}:128`]: { bytes: new Uint8Array([128]), expiresAt: BASE_EXPIRY } });
    const result = await requestEmblem(store, 48);

    expect(result).toStrictEqual({
      status: 200,
      cacheControl: 'public, max-age=86400',
      cacheTag: guildCacheTag(GUILD),
      body: [48],
      writes: [{ key: `emblems:${GUILD}:48`, bytes: [48], expiresAt: BASE_EXPIRY }],
    });
    expect(getEmblemBytesByGuildId).not.toHaveBeenCalled();
  });

  it('renders and caches 128px first when nothing is cached, giving the derived size the same expiry', async () => {
    const store = makeStore({});
    const result = await requestEmblem(store, 48);
    const [base, derived] = result.writes;

    expect(result.cacheControl).toBe('public, max-age=86400');
    expect(result.cacheTag).toBe(guildCacheTag(GUILD));
    expect(result.body).toStrictEqual([48]);
    expect(getEmblemBytesByGuildId).toHaveBeenCalledTimes(1);
    expect(resizeEmblemWebp).not.toHaveBeenCalled();
    expect(base).toMatchObject({ key: `emblems:${GUILD}:128`, bytes: [128] });
    expect(derived).toStrictEqual({ key: `emblems:${GUILD}:48`, bytes: [48], expiresAt: base?.expiresAt });
  });

  it('renders afresh when the cached 128px emblem cannot be decoded', async () => {
    vi.mocked(resizeEmblemWebp).mockImplementationOnce(() => {
      throw new Error('RuntimeError: unreachable');
    });
    const store = makeStore({ [`emblems:${GUILD}:128`]: { bytes: new Uint8Array([0]), expiresAt: BASE_EXPIRY } });
    const result = await requestEmblem(store, 48);

    expect(result.status).toBe(200);
    expect(getEmblemBytesByGuildId).toHaveBeenCalledTimes(1);
    expect(result.writes.map((w) => w.key)).toStrictEqual([`emblems:${GUILD}:128`, `emblems:${GUILD}:48`]);
  });

  it('strips known file extensions without matching non-dot suffixes', async () => {
    const store = makeStore({ [`emblems:${GUILD}:128`]: { bytes: new Uint8Array([9]), expiresAt: BASE_EXPIRY } });
    const env = { EMBLEM_ASSETS: store, EMBLEM_ENGINE_GUILD_LOOKUP: {}, SERVICE_API: { fetch: vi.fn<typeof fetch>() } };

    const withExt = await serviceEmblemRoute.request(`/${GUILD}.png`, {}, env);

    expect(withExt.status).toBe(200);
    expect([...new Uint8Array(await withExt.arrayBuffer())]).toStrictEqual([9]);

    vi.mocked(searchGuild).mockRejectedValueOnce(new Error('not found'));
    const nonDot = await serviceEmblemRoute.request('/GuildXpng', {}, env);

    expect(nonDot.status).toBe(404);
    expect(searchGuild).toHaveBeenCalledWith(expect.anything(), 'GuildXpng');
  });

  it('canonicalizes mixed-case guild UUIDs to uppercase for R2 cache lookups', async () => {
    const store = makeStore({ [`emblems:${GUILD}:48`]: { bytes: new Uint8Array([7]), expiresAt: BASE_EXPIRY } });
    const env = makeEnv(store);
    const mixedCase = '4bbb52AA-d768-4fc6-8ede-c299f2822f0f';

    const res = await serviceEmblemRoute.request(`/${mixedCase}?size=48`, {}, env);

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-tag')).toBe(guildCacheTag(GUILD));
    expect(store.get).toHaveBeenCalledWith(`emblems:${GUILD}:48`);
    expect(getEmblemBytesByGuildId).not.toHaveBeenCalled();
  });
});

describe('legacy size redirect route', () => {
  it('URL-encodes guildId in the redirect Location header and sets 24h Cache-Control', async () => {
    const res = await serviceEmblemRoute.request('/Foo%20Bar%231/64.webp');

    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/Foo%20Bar%231?size=64');
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
  });
});

describe('custom emblem route', () => {
  it('preserves foreground secondary color slot when primary color is omitted and emits immutable Cache-Control', async () => {
    const res = await serviceEmblemRoute.request(
      '/custom?background_id=2&foreground_id=5&foreground_secondary_color_id=473',
      {},
      makeEnv(),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(getEmblemBytes).toHaveBeenCalledWith(
      expect.anything(),
      {
        background: { id: 2, colors: [undefined] },
        foreground: { id: 5, colors: [undefined, 473] },
        flags: [],
      },
      expect.anything(),
      128,
    );
  });

  it('treats empty, true, and 1 flip flags as enabled and false, FALSE, and 0 as disabled', async () => {
    const res = await serviceEmblemRoute.request(
      '/custom?flags_flip_bg_horizontal=&flags_flip_bg_vertical=false&flags_flip_fg_horizontal=0&flags_flip_fg_vertical=1',
      {},
      makeEnv(),
    );

    expect(res.status).toBe(200);
    expect(getEmblemBytes).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        flags: ['FlipBackgroundHorizontal', 'FlipForegroundVertical'],
      }),
      expect.anything(),
      128,
    );

    const uppercaseFalseAndTrue = await serviceEmblemRoute.request(
      '/custom?flags_flip_bg_horizontal=%20FALSE%20&flags_flip_fg_horizontal=true',
      {},
      makeEnv(),
    );

    expect(uppercaseFalseAndTrue.status).toBe(200);
    expect(getEmblemBytes).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ flags: ['FlipForegroundHorizontal'] }),
      expect.anything(),
      128,
    );
  });

  it('returns 404 JSON when getEmblemBytes throws an HttpError(404)', async () => {
    vi.mocked(getEmblemBytes).mockRejectedValueOnce(new HttpError(404, 'Color not found'));
    const res = await serviceEmblemRoute.request('/custom?background_color_id=999999', {}, makeEnv());

    expect(res.status).toBe(404);
    expect(JSON.parse(await res.text())).toStrictEqual({ error: { message: 'Color not found', status: 404 } });
  });
});
