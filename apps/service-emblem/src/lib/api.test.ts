import { hc } from 'hono/client';
import { describe, expect, it, vi } from 'vitest';

import type { ServiceApiAppType } from '@repo/service-api';
import type { createCacheProviders } from '@repo/service-api/lib/cache-providers';
import { getTextureArrayBuffer } from '@repo/service-api/lib/resources';

import { getEmblemBytes, HttpError } from './api';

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
});
