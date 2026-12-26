import { hc } from 'hono/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ServiceApiAppType } from '@repo/service-api';
import type { createCacheProviders } from '@repo/service-api/lib/cache-providers';
import { getTextureArrayBuffer } from '@repo/service-api/lib/resources';

import { clearIsolateCaches, getEmblemBytes, HttpError } from './api';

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
});
