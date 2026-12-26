import { hc } from 'hono/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ServiceApiAppType } from '@repo/service-api';
import type { createCacheProviders } from '@repo/service-api/lib/cache-providers';
import { getTextureArrayBuffer } from '@repo/service-api/lib/resources';

import { clearIsolateCaches, getEmblemBytes, getEmblemBytesByGuildId, HttpError } from './api';

vi.mock(import('@repo/service-api/lib/resources'), async (importOriginal) => ({
  ...(await importOriginal()),
  getTextureArrayBuffer: vi.fn<() => Promise<ArrayBuffer | null>>(async () => null),
}));

function extractPathname(input: RequestInfo | URL): string {
  if (typeof input === 'string') return new URL(input).pathname;
  if (input instanceof URL) return input.pathname;
  return new URL(input.url).pathname;
}

function makeApiClient(routes: Readonly<Record<string, () => Response>>) {
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const pathname = extractPathname(input);
    const responder = routes[pathname];
    return responder ? responder() : Response.json({ id: 1, layers: [] });
  });
  return {
    apiClient: hc<ServiceApiAppType>('http://127.0.0.1:8788', { fetch: fetcher }),
    fetcher,
  };
}

function makeCacheProviders(): ReturnType<typeof createCacheProviders> {
  // getTextureArrayBuffer is mocked above, so the R2/KV bindings are never accessed in this suite.
  return {} as unknown as ReturnType<typeof createCacheProviders>;
}

function mockTextureLookup(responders: Readonly<Record<string, () => Promise<ArrayBuffer>>>): void {
  vi.mocked(getTextureArrayBuffer).mockImplementation(async (url) => {
    const responder = url === null ? undefined : responders[url];
    return responder ? responder() : null;
  });
}

describe('getEmblemBytes', () => {
  beforeEach(() => {
    clearIsolateCaches();
  });

  it('renders using fallback colors without fetching /gw2/color when all color ids are omitted', async () => {
    const { apiClient, fetcher } = makeApiClient({
      '/gw2/emblem/background/1': () => Response.json({ id: 1, layers: [] }),
      '/gw2/emblem/foreground/1': () => Response.json({ id: 1, layers: [] }),
    });

    const bytes = await getEmblemBytes(
      apiClient,
      { background: { id: 1, colors: [undefined] }, foreground: { id: 1, colors: [undefined, undefined] }, flags: [] },
      makeCacheProviders(),
    );

    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('throws HttpError(404) when the background emblem layer is not found', async () => {
    const { apiClient } = makeApiClient({
      '/gw2/emblem/background/999': () => Response.json({ error: 'Not found' }, { status: 404 }),
    });

    await expect(
      getEmblemBytes(
        apiClient,
        { background: { id: 999, colors: [] }, foreground: { id: 1, colors: [] }, flags: [] },
        makeCacheProviders(),
      ),
    ).rejects.toStrictEqual(new HttpError(404, 'Background emblem not found'));
  });

  it('throws HttpError(404) when the foreground emblem layer is not found', async () => {
    const { apiClient } = makeApiClient({
      '/gw2/emblem/foreground/999': () => Response.json({ error: 'Not found' }, { status: 404 }),
    });

    await expect(
      getEmblemBytes(
        apiClient,
        { background: { id: 1, colors: [] }, foreground: { id: 999, colors: [] }, flags: [] },
        makeCacheProviders(),
      ),
    ).rejects.toStrictEqual(new HttpError(404, 'Foreground emblem not found'));
  });

  it('throws HttpError(404) when a color id is not found', async () => {
    const { apiClient } = makeApiClient({
      '/gw2/color/999': () => Response.json({ error: 'Not found' }, { status: 404 }),
    });

    await expect(
      getEmblemBytes(
        apiClient,
        { background: { id: 1, colors: [999] }, foreground: { id: 1, colors: [] }, flags: [] },
        makeCacheProviders(),
      ),
    ).rejects.toStrictEqual(new HttpError(404, 'Color not found'));
  });

  it('throws HttpError(502) when loading an emblem texture fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(getTextureArrayBuffer).mockRejectedValueOnce(new Error('Upstream returned invalid PNG texture'));
    const { apiClient } = makeApiClient({
      '/gw2/emblem/background/1': () =>
        Response.json({ id: 1, layers: ['https://render.guildwars2.com/file/abc/bg.png'] }),
      '/gw2/emblem/foreground/1': () => Response.json({ id: 1, layers: [] }),
    });

    await expect(
      getEmblemBytes(
        apiClient,
        { background: { id: 1, colors: [] }, foreground: { id: 1, colors: [] }, flags: [] },
        makeCacheProviders(),
      ),
    ).rejects.toStrictEqual(new HttpError(502, 'Failed to load emblem texture'));
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it('reuses isolate-cached layers, colors, and textures across renders without re-fetching', async () => {
    const texBytes = new Uint8Array([1, 2, 3, 4]).buffer;
    vi.mocked(getTextureArrayBuffer).mockResolvedValue(texBytes);
    const { apiClient, fetcher } = makeApiClient({
      '/gw2/emblem/background/1': () =>
        Response.json({ id: 1, layers: ['https://render.guildwars2.com/file/abc/bg.png'] }),
      '/gw2/emblem/foreground/2': () =>
        Response.json({
          id: 2,
          layers: [
            'https://render.guildwars2.com/file/abc/fg0.png',
            'https://render.guildwars2.com/file/abc/fg1.png',
            'https://render.guildwars2.com/file/abc/fg2.png',
          ],
        }),
      '/gw2/color/473': () => Response.json({ id: 473, name: 'Celestial', cloth: { rgb: [255, 255, 255] } }),
    });
    const emblem = {
      background: { id: 1, colors: [473] },
      foreground: { id: 2, colors: [473, 473] },
      flags: [],
    };

    await getEmblemBytes(apiClient, emblem, makeCacheProviders());
    await getEmblemBytes(apiClient, emblem, makeCacheProviders());

    // 2 layer definitions + 1 color on the first render; 0 on the second render.
    expect(fetcher).toHaveBeenCalledTimes(3);
    // 1 background texture + 2 foreground textures on the first render; 0 on the second render.
    expect(getTextureArrayBuffer).toHaveBeenCalledTimes(3);
  });

  it('does not cache 404 metadata responses or failed texture loads', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const texBytes = new Uint8Array([1, 2, 3, 4]).buffer;
    vi.mocked(getTextureArrayBuffer)
      .mockRejectedValueOnce(new Error('transient CDN failure'))
      .mockResolvedValue(texBytes);

    const backgroundResponder = vi
      .fn<() => Response>()
      .mockReturnValueOnce(Response.json({ error: 'Not found' }, { status: 404 }))
      .mockReturnValueOnce(Response.json({ id: 7, layers: ['https://render.guildwars2.com/file/abc/bg7.png'] }));
    const { apiClient } = makeApiClient({
      '/gw2/emblem/background/7': backgroundResponder,
      '/gw2/emblem/foreground/1': () => Response.json({ id: 1, layers: [] }),
    });
    const emblem = { background: { id: 7, colors: [] }, foreground: { id: 1, colors: [] }, flags: [] };

    // First call: 404 on background definition (not cached).
    await expect(getEmblemBytes(apiClient, emblem, makeCacheProviders())).rejects.toStrictEqual(
      new HttpError(404, 'Background emblem not found'),
    );

    // Second call: background definition succeeds, texture fetch fails (502, not cached).
    await expect(getEmblemBytes(apiClient, emblem, makeCacheProviders())).rejects.toStrictEqual(
      new HttpError(502, 'Failed to load emblem texture'),
    );

    // Third call: succeeds using cached background definition and fresh texture fetch.
    const bytes = await getEmblemBytes(apiClient, emblem, makeCacheProviders());

    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(backgroundResponder).toHaveBeenCalledTimes(2);
    expect(getTextureArrayBuffer).toHaveBeenCalledTimes(2);
  });

  it('expires cached colors and emblem definitions after 30 minutes while keeping immutable textures cached', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const texBytes = new Uint8Array([1, 2, 3, 4]).buffer;
    vi.mocked(getTextureArrayBuffer).mockResolvedValue(texBytes);
    const { apiClient, fetcher } = makeApiClient({
      '/gw2/emblem/background/1': () =>
        Response.json({ id: 1, layers: ['https://render.guildwars2.com/file/abc/bg.png'] }),
      '/gw2/emblem/foreground/1': () => Response.json({ id: 1, layers: [] }),
      '/gw2/color/473': () => Response.json({ id: 473, name: 'Celestial', cloth: { rgb: [255, 255, 255] } }),
    });
    const emblem = { background: { id: 1, colors: [473] }, foreground: { id: 1, colors: [] }, flags: [] };

    await getEmblemBytes(apiClient, emblem, makeCacheProviders());
    // Still fresh just before 30 minutes.
    now += 30 * 60 * 1000 - 1;
    await getEmblemBytes(apiClient, emblem, makeCacheProviders());

    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(getTextureArrayBuffer).toHaveBeenCalledTimes(1);

    // At 30 minutes, metadata re-fetches while the immutable texture remains cached.
    now += 1;
    await getEmblemBytes(apiClient, emblem, makeCacheProviders());

    expect(fetcher).toHaveBeenCalledTimes(6);
    expect(getTextureArrayBuffer).toHaveBeenCalledTimes(1);
  });

  it('enforces the 8 MiB texture ceiling without double-counting concurrent misses', async () => {
    const fiveMib = new ArrayBuffer(5 * 1024 * 1024);
    const threeMib = new ArrayBuffer(3 * 1024 * 1024);
    const oneByte = new ArrayBuffer(1);
    const pendingFirst = Promise.withResolvers<ArrayBuffer>();

    mockTextureLookup({
      'https://render.guildwars2.com/file/abc/a.png': async () => pendingFirst.promise,
      'https://render.guildwars2.com/file/abc/b.png': async () => threeMib,
      'https://render.guildwars2.com/file/abc/c.png': async () => oneByte,
    });

    const { apiClient } = makeApiClient({
      '/gw2/emblem/background/1': () =>
        Response.json({ id: 1, layers: ['https://render.guildwars2.com/file/abc/a.png'] }),
      '/gw2/emblem/background/2': () =>
        Response.json({ id: 2, layers: ['https://render.guildwars2.com/file/abc/b.png'] }),
      '/gw2/emblem/background/3': () =>
        Response.json({ id: 3, layers: ['https://render.guildwars2.com/file/abc/c.png'] }),
      '/gw2/emblem/foreground/1': () => Response.json({ id: 1, layers: [] }),
    });

    // Two concurrent misses for a.png (5 MiB) must only count 5 MiB once, leaving 3 MiB free.
    const emblemA = { background: { id: 1, colors: [] }, foreground: { id: 1, colors: [] }, flags: [] };
    const concurrentA = Promise.all([
      getEmblemBytes(apiClient, emblemA, makeCacheProviders()),
      getEmblemBytes(apiClient, emblemA, makeCacheProviders()),
    ]);
    pendingFirst.resolve(fiveMib);
    await concurrentA;

    // b.png (3 MiB) brings total to exactly 8 MiB and is cached on the second call.
    const emblemB = { background: { id: 2, colors: [] }, foreground: { id: 1, colors: [] }, flags: [] };
    await getEmblemBytes(apiClient, emblemB, makeCacheProviders());
    await getEmblemBytes(apiClient, emblemB, makeCacheProviders());

    // c.png (1 byte) would exceed 8 MiB, so it renders cleanly without being cached.
    const emblemC = { background: { id: 3, colors: [] }, foreground: { id: 1, colors: [] }, flags: [] };
    const firstC = await getEmblemBytes(apiClient, emblemC, makeCacheProviders());
    const secondC = await getEmblemBytes(apiClient, emblemC, makeCacheProviders());

    expect(firstC).toBeInstanceOf(Uint8Array);
    expect(secondC).toBeInstanceOf(Uint8Array);
    // 2 concurrent calls for a.png + 1 for b.png (second hit cache) + 2 for c.png (not cached).
    expect(getTextureArrayBuffer).toHaveBeenCalledTimes(5);
  });

  it('does not isolate-cache guild lookups in getEmblemBytesByGuildId', async () => {
    const guildId = '4BBB52AA-D768-4FC6-8EDE-C299F2822F0F';
    const guildResponder = vi
      .fn<() => Response>()
      .mockReturnValueOnce(
        Response.json({
          id: guildId,
          name: 'ArenaNet',
          tag: 'ANet',
          emblem: { background: { id: 1, colors: [] }, foreground: { id: 1, colors: [] }, flags: [] },
        }),
      )
      .mockReturnValueOnce(
        Response.json({
          id: guildId,
          name: 'ArenaNet',
          tag: 'ANet',
          emblem: { background: { id: 1, colors: [] }, foreground: { id: 1, colors: [] }, flags: [] },
        }),
      );
    const { apiClient, fetcher } = makeApiClient({
      [`/gw2/guild/${guildId}`]: guildResponder,
      '/gw2/emblem/background/1': () => Response.json({ id: 1, layers: [] }),
      '/gw2/emblem/foreground/1': () => Response.json({ id: 1, layers: [] }),
    });

    await getEmblemBytesByGuildId(apiClient, guildId, makeCacheProviders());
    await getEmblemBytesByGuildId(apiClient, guildId, makeCacheProviders());

    expect(guildResponder).toHaveBeenCalledTimes(2);
    // 2 guild fetches + 2 initial emblem layer fetches (layers are reused on the second call).
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
});
