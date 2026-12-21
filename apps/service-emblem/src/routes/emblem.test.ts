import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resizeEmblemWebp } from '@repo/emblem-renderer';

import type { CachedEmblem, EmblemStore } from '#lib/emblem-cache';
import { getEmblemBytesByGuildId } from '#lib/api';

import { serviceEmblemRoute } from './emblem';

vi.mock(import('#lib/api'), async (importOriginal) => ({
  ...(await importOriginal()),
  getEmblemBytesByGuildId: vi.fn<typeof getEmblemBytesByGuildId>(async (_api, _guild, _cache, size = 128) => ({
    base: new Uint8Array([128]),
    bytes: new Uint8Array([size]),
  })),
}));
vi.mock(import('@repo/emblem-renderer'), async (importOriginal) => ({
  ...(await importOriginal()),
  resizeEmblemWebp: vi.fn<typeof resizeEmblemWebp>((_webp, size) => new Uint8Array([size])),
}));

const GUILD = '4BBB52AA-D768-4FC6-8EDE-C299F2822F0F';
const BASE_EXPIRY = new Date(Date.now() + 60 * 60 * 1000).toISOString();

/** An R2 bucket holding `entries`, recording writes. */
function makeStore(entries: Record<string, CachedEmblem>) {
  const put = vi.fn<EmblemStore['put']>(async () => null);
  const get = vi.fn<EmblemStore['get']>(async (key) => {
    const entry = entries[key];
    return entry
      ? { customMetadata: { expiresAt: entry.expiresAt }, arrayBuffer: async () => new Uint8Array(entry.bytes).buffer }
      : null;
  });
  return { get, put };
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
  return { status: res.status, body: [...new Uint8Array(await res.arrayBuffer())], writes };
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

    expect(result).toStrictEqual({ status: 200, body: [7], writes: [] });
    expect(getEmblemBytesByGuildId).not.toHaveBeenCalled();
  });

  it('resizes other sizes from a cached 128px emblem, skipping service-api and keeping its expiry', async () => {
    const store = makeStore({ [`emblems:${GUILD}:128`]: { bytes: new Uint8Array([128]), expiresAt: BASE_EXPIRY } });
    const result = await requestEmblem(store, 48);

    expect(result).toStrictEqual({
      status: 200,
      body: [48],
      writes: [{ key: `emblems:${GUILD}:48`, bytes: [48], expiresAt: BASE_EXPIRY }],
    });
    expect(getEmblemBytesByGuildId).not.toHaveBeenCalled();
  });

  it('renders and caches 128px first when nothing is cached, giving the derived size the same expiry', async () => {
    const store = makeStore({});
    const result = await requestEmblem(store, 48);
    const [base, derived] = result.writes;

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
});
