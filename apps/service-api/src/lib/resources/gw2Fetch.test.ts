import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  GW2_DIRECT_UNHEALTHY_KV_KEY,
  GW2_PROXY_UNHEALTHY_KV_KEY,
  LOCAL_DIRECT_COOLDOWN_MS,
  getGw2Health,
  gw2Fetch,
  resetGw2FetchState,
} from './gw2Fetch';

interface FakeEnv {
  GW2_API_BASE: string;
  GW2_PROXY_BASE: string;
  GW2_PROXY_SHARED_KEY?: string;
  EMBLEM_ENGINE_GUILD_LOOKUP: {
    get: ReturnType<typeof vi.fn<(key: string) => Promise<string | null>>>;
  };
}

function createEnv(kvValues: { direct?: string | null; proxy?: string | null } = {}): FakeEnv {
  const { direct = null, proxy = null } = kvValues;
  return {
    GW2_API_BASE: 'https://api.guildwars2.com/v2',
    GW2_PROXY_BASE: 'https://czt-proxy.gw2w2w.com/v2',
    GW2_PROXY_SHARED_KEY: 'test-proxy-key',
    EMBLEM_ENGINE_GUILD_LOOKUP: {
      get: vi.fn<(key: string) => Promise<string | null>>(async (key) => {
        if (key === GW2_DIRECT_UNHEALTHY_KV_KEY) return direct;
        if (key === GW2_PROXY_UNHEALTHY_KV_KEY) return proxy;
        return null;
      }),
    },
  };
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockReturnValue();
});

afterEach(() => {
  resetGw2FetchState();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('getGw2Health', () => {
  it('reports healthy when no circuit-breaker key is set', async () => {
    const env = createEnv();

    await expect(getGw2Health(env as never)).resolves.toStrictEqual({ directHealthy: true, proxyHealthy: true });
  });

  it('reports unhealthy when the stored unhealthy-until timestamp is in the future', async () => {
    const future = String(Date.now() + 60_000);
    const env = createEnv({ direct: future, proxy: future });

    await expect(getGw2Health(env as never)).resolves.toStrictEqual({ directHealthy: false, proxyHealthy: false });
  });

  it('reports healthy again once the stored timestamp is in the past', async () => {
    const past = String(Date.now() - 1000);
    const env = createEnv({ direct: past, proxy: past });

    await expect(getGw2Health(env as never)).resolves.toStrictEqual({ directHealthy: true, proxyHealthy: true });
  });
});

describe('gw2Fetch', () => {
  it('returns the direct response directly when it succeeds', async () => {
    const env = createEnv();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await gw2Fetch(env as never, '/build', { headers: { 'User-Agent': 'gw2w2w.com' } });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [calledUrl] = fetchMock.mock.calls[0] as [URL, RequestInit];

    expect(calledUrl.toString()).toBe('https://api.guildwars2.com/v2/build');
  });

  it('strips X-Proxy-Key from the direct attempt even if a caller mistakenly included it', async () => {
    const env = createEnv();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await gw2Fetch(env as never, '/build', {
      headers: { 'User-Agent': 'gw2w2w.com', 'X-Proxy-Key': 'leaked-by-mistake' },
    });

    const [, directInit] = fetchMock.mock.calls[0] as [URL, RequestInit];

    expect(new Headers(directInit.headers).has('X-Proxy-Key')).toBe(false);
  });

  it('falls back to the proxy when direct returns 429, adding X-Proxy-Key only on the proxy attempt', async () => {
    const env = createEnv();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 429 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await gw2Fetch(env as never, '/build', { headers: { 'User-Agent': 'gw2w2w.com' } });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [directUrl, directInit] = fetchMock.mock.calls[0] as [URL, RequestInit];

    expect(directUrl.toString()).toBe('https://api.guildwars2.com/v2/build');
    expect(new Headers(directInit.headers).has('X-Proxy-Key')).toBe(false);

    const [proxyUrl, proxyInit] = fetchMock.mock.calls[1] as [URL, RequestInit];

    expect(proxyUrl.toString()).toBe('https://czt-proxy.gw2w2w.com/v2/build');
    expect(new Headers(proxyInit.headers).get('X-Proxy-Key')).toBe('test-proxy-key');
  });

  it("returns direct's 429 response when the proxy also fails outright, instead of throwing", async () => {
    const env = createEnv();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockRejectedValueOnce(new Error('proxy unreachable'));
    vi.stubGlobal('fetch', fetchMock);

    const response = await gw2Fetch(env as never, '/build', { headers: { 'User-Agent': 'gw2w2w.com' } });

    expect(response.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('falls back to the proxy when the direct fetch throws outright', async () => {
    const env = createEnv();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await gw2Fetch(env as never, '/build', { headers: { 'User-Agent': 'gw2w2w.com' } });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [proxyUrl] = fetchMock.mock.calls[1] as [URL, RequestInit];

    expect(proxyUrl.toString()).toBe('https://czt-proxy.gw2w2w.com/v2/build');
  });

  it('skips straight to the proxy when direct is already marked unhealthy', async () => {
    const env = createEnv({ direct: String(Date.now() + 60_000) });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await gw2Fetch(env as never, '/build', { headers: { 'User-Agent': 'gw2w2w.com' } });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [calledUrl] = fetchMock.mock.calls[0] as [URL, RequestInit];

    expect(calledUrl.toString()).toBe('https://czt-proxy.gw2w2w.com/v2/build');
  });

  it("returns direct's 429 immediately, without attempting the proxy, when the proxy is already marked unhealthy", async () => {
    const env = createEnv({ proxy: String(Date.now() + 60_000) });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('rate limited', { status: 429 }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await gw2Fetch(env as never, '/build', { headers: { 'User-Agent': 'gw2w2w.com' } });

    expect(response.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("prefers direct's 429 over a less-useful proxy failure (5xx) when the proxy is attempted anyway", async () => {
    const env = createEnv();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await gw2Fetch(env as never, '/build', { headers: { 'User-Agent': 'gw2w2w.com' } });

    expect(response.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('gives the direct and proxy attempts independent timeout signals, not a shared/caller one', async () => {
    const env = createEnv();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 429 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    // A signal a caller might mistakenly still pass — gw2Fetch must not reuse this for either
    // attempt, since AbortSignal.timeout() fires once and stays aborted permanently: reusing
    // one signal across both attempts would let a direct-side timeout poison the proxy fetch too.
    const callerSignal = new AbortController().signal;

    await gw2Fetch(env as never, '/build', { headers: { 'User-Agent': 'gw2w2w.com' }, signal: callerSignal }, 5000);

    const [, directInit] = fetchMock.mock.calls[0] as [URL, RequestInit];
    const [, proxyInit] = fetchMock.mock.calls[1] as [URL, RequestInit];

    expect(directInit.signal).toBeInstanceOf(AbortSignal);
    expect(proxyInit.signal).toBeInstanceOf(AbortSignal);
    expect(directInit.signal).not.toBe(callerSignal);
    expect(proxyInit.signal).not.toBe(callerSignal);
    expect(directInit.signal).not.toBe(proxyInit.signal);
  });

  it('opens a per-isolate cooldown after a direct 429 and retries direct once it expires', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-29T18:00:00Z'));

    const env = createEnv();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 429 }))
      .mockResolvedValueOnce(new Response('proxy-1', { status: 200 }))
      .mockResolvedValueOnce(new Response('proxy-2', { status: 200 }))
      .mockResolvedValueOnce(new Response('direct-recovered', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    // First call hits direct 429 -> falls back to proxy and opens local circuit breaker
    const first = await gw2Fetch(env as never, '/build');

    expect(first.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Second call within 60s skips direct entirely and makes no KV reads at all
    env.EMBLEM_ENGINE_GUILD_LOOKUP.get.mockClear();
    const second = await gw2Fetch(env as never, '/build');

    expect(second.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(env.EMBLEM_ENGINE_GUILD_LOOKUP.get).not.toHaveBeenCalled();

    const [secondUrl] = fetchMock.mock.calls[2] as [URL, RequestInit];

    expect(secondUrl.toString()).toBe('https://czt-proxy.gw2w2w.com/v2/build');

    // After LOCAL_DIRECT_COOLDOWN_MS elapses, direct is attempted again
    vi.advanceTimersByTime(LOCAL_DIRECT_COOLDOWN_MS);
    const third = await gw2Fetch(env as never, '/build');

    expect(third.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(4);

    const [thirdUrl] = fetchMock.mock.calls[3] as [URL, RequestInit];

    expect(thirdUrl.toString()).toBe('https://api.guildwars2.com/v2/build');
  });

  it('opens a per-isolate cooldown when direct fetch throws and proxy succeeds', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockReturnValue();
    const env = createEnv();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('network timeout'))
      .mockResolvedValueOnce(new Response('proxy-1', { status: 200 }))
      .mockResolvedValueOnce(new Response('proxy-2', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await gw2Fetch(env as never, '/build?access_token=secret-key');
    await gw2Fetch(env as never, '/build');

    expect(fetchMock).toHaveBeenCalledTimes(3);

    const [thirdUrl] = fetchMock.mock.calls[2] as [URL, RequestInit];

    expect(thirdUrl.toString()).toBe('https://czt-proxy.gw2w2w.com/v2/build');

    const [logged] = warnSpy.mock.calls[0] as [Record<string, unknown>];

    expect(JSON.stringify(logged)).not.toContain('access_token');
    expect(JSON.stringify(logged)).not.toContain('secret-key');
    expect(logged).toMatchObject({
      event: 'gw2_direct_fallback',
      reason: 'error',
      errorName: 'TypeError',
      proxyStatus: 200,
      path: '/build',
    });
    expect(logged.directMs).toBeTypeOf('number');
  });

  it('does not open the per-isolate cooldown when proxy is unhealthy in KV, returns 5xx, or throws', async () => {
    // 1. Proxy marked unhealthy in KV -> direct 429 is preserved on consecutive calls
    const unhealthyProxyEnv = createEnv({ proxy: String(Date.now() + 60_000) });
    const unhealthyProxyFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('rate limited 1', { status: 429 }))
      .mockResolvedValueOnce(new Response('rate limited 2', { status: 429 }));
    vi.stubGlobal('fetch', unhealthyProxyFetch);

    const r1 = await gw2Fetch(unhealthyProxyEnv as never, '/build');
    const r2 = await gw2Fetch(unhealthyProxyEnv as never, '/build');

    expect(r1.status).toBe(429);
    expect(r2.status).toBe(429);
    expect(unhealthyProxyFetch).toHaveBeenCalledTimes(2);

    // 2. Proxy returns 502 -> direct 429 is preserved on consecutive calls
    const env = createEnv();
    const proxy502Fetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('rate limited 1', { status: 429 }))
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      .mockResolvedValueOnce(new Response('rate limited 2', { status: 429 }))
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }));
    vi.stubGlobal('fetch', proxy502Fetch);

    const r3 = await gw2Fetch(env as never, '/build');
    const r4 = await gw2Fetch(env as never, '/build');

    expect(r3.status).toBe(429);
    expect(r4.status).toBe(429);
    expect(proxy502Fetch).toHaveBeenCalledTimes(4);

    // 3. Proxy throws -> direct 429 is preserved on consecutive calls
    const proxyThrowFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('rate limited 1', { status: 429 }))
      .mockRejectedValueOnce(new Error('proxy down'))
      .mockResolvedValueOnce(new Response('rate limited 2', { status: 429 }))
      .mockRejectedValueOnce(new Error('proxy down'));
    vi.stubGlobal('fetch', proxyThrowFetch);

    const r5 = await gw2Fetch(env as never, '/build');
    const r6 = await gw2Fetch(env as never, '/build');

    expect(r5.status).toBe(429);
    expect(r6.status).toBe(429);
    expect(proxyThrowFetch).toHaveBeenCalledTimes(4);
  });

  it('returns proxy 404 and opens the per-isolate cooldown after a direct 429', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockReturnValue();
    const env = createEnv();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const first = await gw2Fetch(env as never, '/guild/missing-id');

    expect(first.status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [logged] = warnSpy.mock.calls[0] as [Record<string, unknown>];

    expect(logged).toMatchObject({
      event: 'gw2_direct_fallback',
      reason: '429',
      status: 429,
      proxyStatus: 404,
      path: '/guild/missing-id',
    });
    expect(logged.directMs).toBeTypeOf('number');

    const second = await gw2Fetch(env as never, '/build');

    expect(second.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const [thirdUrl] = fetchMock.mock.calls[2] as [URL, RequestInit];

    expect(thirdUrl.toString()).toBe('https://czt-proxy.gw2w2w.com/v2/build');
  });

  it('logs a structured warning with query params stripped when falling back on direct 429', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockReturnValue();
    const env = createEnv();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 429 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await gw2Fetch(env as never, '/wvw/matches?ids=all&access_token=secret-key');

    const [logged] = warnSpy.mock.calls[0] as [Record<string, unknown>];

    expect(JSON.stringify(logged)).not.toContain('access_token');
    expect(JSON.stringify(logged)).not.toContain('secret-key');
    expect(logged).toMatchObject({
      event: 'gw2_direct_fallback',
      reason: '429',
      status: 429,
      proxyStatus: 200,
      path: '/wvw/matches',
    });
    expect(logged.directMs).toBeTypeOf('number');
  });
});
