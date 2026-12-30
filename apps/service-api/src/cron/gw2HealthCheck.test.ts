import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GW2_DIRECT_UNHEALTHY_KV_KEY, GW2_PROXY_UNHEALTHY_KV_KEY } from '#lib/resources/gw2Fetch';

import { UNHEALTHY_COOLDOWN_MS, checkGw2Health } from './gw2HealthCheck';

interface FakeEnv {
  GW2_API_BASE: string;
  GW2_PROXY_BASE: string;
  GW2_PROXY_SHARED_KEY?: string;
  EMBLEM_ENGINE_GUILD_LOOKUP: {
    put: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };
}

function createEnv(): FakeEnv {
  return {
    GW2_API_BASE: 'https://api.guildwars2.com/v2',
    GW2_PROXY_BASE: 'https://czt-proxy.gw2w2w.com/v2',
    GW2_PROXY_SHARED_KEY: 'test-proxy-key',
    EMBLEM_ENGINE_GUILD_LOOKUP: {
      put: vi.fn<() => Promise<void>>(async () => {}),
      delete: vi.fn<() => Promise<void>>(async () => {}),
    },
  };
}

beforeEach(() => {
  vi.spyOn(console, 'info').mockReturnValue();
  vi.spyOn(console, 'warn').mockReturnValue();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('checkGw2Health', () => {
  it('clears the circuit-breaker key for a healthy endpoint', async () => {
    const env = createEnv();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 200 })));

    await checkGw2Health(env as never);

    expect(env.EMBLEM_ENGINE_GUILD_LOOKUP.delete).toHaveBeenCalledWith(GW2_DIRECT_UNHEALTHY_KV_KEY);
    expect(env.EMBLEM_ENGINE_GUILD_LOOKUP.delete).toHaveBeenCalledWith(GW2_PROXY_UNHEALTHY_KV_KEY);
    expect(env.EMBLEM_ENGINE_GUILD_LOOKUP.put).not.toHaveBeenCalled();
  });

  it('marks an endpoint unhealthy on a 429', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T20:00:00Z'));

    const env = createEnv();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 })));

    await checkGw2Health(env as never);

    const expectedUntil = String(Date.now() + UNHEALTHY_COOLDOWN_MS);

    expect(env.EMBLEM_ENGINE_GUILD_LOOKUP.put).toHaveBeenCalledWith(GW2_DIRECT_UNHEALTHY_KV_KEY, expectedUntil, {
      expirationTtl: 300,
    });
    expect(env.EMBLEM_ENGINE_GUILD_LOOKUP.put).toHaveBeenCalledWith(GW2_PROXY_UNHEALTHY_KV_KEY, expectedUntil, {
      expirationTtl: 300,
    });
    expect(env.EMBLEM_ENGINE_GUILD_LOOKUP.delete).not.toHaveBeenCalled();
  });

  it('marks an endpoint unhealthy on a 503, not just a 429', async () => {
    const env = createEnv();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 503 })));

    await checkGw2Health(env as never);

    expect(env.EMBLEM_ENGINE_GUILD_LOOKUP.put).toHaveBeenCalledWith(GW2_DIRECT_UNHEALTHY_KV_KEY, expect.any(String), {
      expirationTtl: 300,
    });
    expect(env.EMBLEM_ENGINE_GUILD_LOOKUP.put).toHaveBeenCalledWith(GW2_PROXY_UNHEALTHY_KV_KEY, expect.any(String), {
      expirationTtl: 300,
    });
    expect(env.EMBLEM_ENGINE_GUILD_LOOKUP.delete).not.toHaveBeenCalled();
  });

  it('marks an endpoint unhealthy when the probe itself throws (network error, timeout)', async () => {
    const env = createEnv();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new Error('network down')));

    await checkGw2Health(env as never);

    expect(env.EMBLEM_ENGINE_GUILD_LOOKUP.put).toHaveBeenCalledWith(GW2_DIRECT_UNHEALTHY_KV_KEY, expect.any(String), {
      expirationTtl: 300,
    });
    expect(env.EMBLEM_ENGINE_GUILD_LOOKUP.put).toHaveBeenCalledWith(GW2_PROXY_UNHEALTHY_KV_KEY, expect.any(String), {
      expirationTtl: 300,
    });
  });

  it('sends X-Proxy-Key only on the proxy probe, never the direct one', async () => {
    const env = createEnv();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await checkGw2Health(env as never);

    expect(fetchMock).toHaveBeenCalledTimes(2);

    const calls = fetchMock.mock.calls as [string, RequestInit][];
    const directCall = calls.find(([url]) => new URL(url).hostname === 'api.guildwars2.com');
    const proxyCall = calls.find(([url]) => new URL(url).hostname === 'czt-proxy.gw2w2w.com');

    expect(directCall?.[1].headers).not.toHaveProperty('X-Proxy-Key');
    expect(proxyCall?.[1].headers).toMatchObject({ 'X-Proxy-Key': 'test-proxy-key' });
  });

  it('logs structured latency telemetry at info when both endpoints succeed and warn when either fails', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockReturnValue();
    const warnSpy = vi.spyOn(console, 'warn').mockReturnValue();
    const env = createEnv();

    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 200 })));
    await checkGw2Health(env as never);

    const [okPayload] = infoSpy.mock.calls[0] as [Record<string, unknown>];

    expect(okPayload).toMatchObject({
      event: 'gw2_health_check',
      directOk: true,
      directStatus: 200,
      proxyOk: true,
      proxyStatus: 200,
    });
    expect(okPayload.directMs).toBeTypeOf('number');
    expect(okPayload.proxyMs).toBeTypeOf('number');
    expect(okPayload.deltaMs).toBeTypeOf('number');
    expect(warnSpy).not.toHaveBeenCalled();

    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('', { status: 429 }))
        .mockResolvedValueOnce(new Response('', { status: 200 })),
    );
    await checkGw2Health(env as never);

    const [warnPayload] = warnSpy.mock.calls[0] as [Record<string, unknown>];

    expect(warnPayload).toMatchObject({
      event: 'gw2_health_check',
      directOk: false,
      directStatus: 429,
      proxyOk: true,
      proxyStatus: 200,
      deltaMs: null,
    });
  });

  it('logs status=null and ERR in message when a probe fetch throws', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockReturnValue();
    const env = createEnv();
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockRejectedValueOnce(new Error('network down'))
        .mockResolvedValueOnce(new Response('', { status: 200 })),
    );

    await checkGw2Health(env as never);

    const [warnPayload] = warnSpy.mock.calls[0] as [Record<string, unknown>];

    expect(warnPayload).toMatchObject({
      event: 'gw2_health_check',
      directOk: false,
      directStatus: null,
      proxyOk: true,
      proxyStatus: 200,
      deltaMs: null,
    });
    expect(warnPayload.message).toContain('direct=ERR');
  });

  it('preserves healthy probe telemetry and does not call KV put when KV delete throws', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockReturnValue();
    const warnSpy = vi.spyOn(console, 'warn').mockReturnValue();
    const env = createEnv();
    env.EMBLEM_ENGINE_GUILD_LOOKUP.delete.mockRejectedValueOnce(new Error('kv unavailable'));
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 200 })));

    await checkGw2Health(env as never);

    expect(env.EMBLEM_ENGINE_GUILD_LOOKUP.put).not.toHaveBeenCalled();

    const [kvWarn] = warnSpy.mock.calls[0] as [Record<string, unknown>];

    expect(kvWarn).toMatchObject({
      event: 'gw2_health_check_kv_error',
      kvKey: GW2_DIRECT_UNHEALTHY_KV_KEY,
      ok: true,
    });

    const [okPayload] = infoSpy.mock.calls[0] as [Record<string, unknown>];

    expect(okPayload).toMatchObject({
      event: 'gw2_health_check',
      directOk: true,
      directStatus: 200,
      proxyOk: true,
      proxyStatus: 200,
    });
  });
});
