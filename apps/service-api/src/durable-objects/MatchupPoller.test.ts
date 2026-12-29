import { afterEach, describe, expect, it, vi } from 'vitest';

import { resetGw2FetchState } from '#lib/resources/gw2Fetch';

import { MatchupPoller } from './MatchupPoller';

interface FakeStorage {
  getAlarm: ReturnType<typeof vi.fn<() => Promise<number | null | undefined>>>;
  setAlarm: ReturnType<typeof vi.fn<(value: number) => Promise<void>>>;
  alarm: number | null | undefined;
}

interface FakeState {
  storage: FakeStorage;
  blockConcurrencyWhile: <T>(callback: () => Promise<T>) => Promise<T>;
  waitUntil: ReturnType<typeof vi.fn<(promise: Promise<unknown>) => void>>;
}

interface FakeEnv {
  GW2_API_KEY?: string;
  GW2_API_BASE: string;
  GW2_PROXY_BASE: string;
  GW2_PROXY_SHARED_KEY?: string;
  EMBLEM_ENGINE_GUILD_LOOKUP: {
    get: ReturnType<typeof vi.fn<(key: string) => Promise<string | null>>>;
  };
  WVW_DB: {
    prepare: ReturnType<typeof vi.fn<() => unknown>>;
  };
}

function createHarness(initialAlarm: number | null | undefined): { state: FakeState; env: FakeEnv } {
  const storage: FakeStorage = {
    alarm: initialAlarm,
    getAlarm: vi.fn<() => Promise<number | null | undefined>>(async () => storage.alarm),
    setAlarm: vi.fn<(value: number) => Promise<void>>(async (value: number) => {
      storage.alarm = value;
    }),
  };

  const state: FakeState = {
    storage,
    // eslint-disable-next-line promise/prefer-await-to-callbacks -- mocking DurableObjectState's blockConcurrencyWhile(callback) interface signature.
    blockConcurrencyWhile: async <T>(callback: () => Promise<T>) => callback(),
    waitUntil: vi.fn<(promise: Promise<unknown>) => void>(),
  };

  const env: FakeEnv = {
    // Matches cloudflare.config.ts's vars — both bases already include /v2, same as production.
    GW2_API_BASE: 'https://api.guildwars2.com/v2',
    GW2_PROXY_BASE: 'https://czt-proxy.gw2w2w.com/v2',
    // Defaults to "healthy" (no circuit-breaker key set) so gw2Fetch tries direct first, matching prod defaults.
    EMBLEM_ENGINE_GUILD_LOOKUP: {
      get: vi.fn<(key: string) => Promise<string | null>>(async () => null),
    },
    WVW_DB: {
      prepare: vi.fn<() => { all: () => Promise<{ results: unknown[] }> }>(() => ({
        all: async () => ({ results: [] }),
      })),
    },
  };

  return { state, env };
}

async function flushConstructorWork(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('MatchupPoller constructor alarm scheduling', () => {
  it('schedules an alarm when existing alarm is undefined', async () => {
    // eslint-disable-next-line unicorn/no-useless-undefined -- createHarness's parameter is required, not optional.
    const { state, env } = createHarness(undefined);

    // eslint-disable-next-line no-new -- constructing triggers the alarm-scheduling side effect under test.
    new MatchupPoller(state as never, env as never);
    await flushConstructorWork();

    expect(state.storage.setAlarm).toHaveBeenCalledTimes(1);
    expect(state.storage.setAlarm.mock.calls[0]?.[0]).toStrictEqual(expect.any(Number));
  });

  it('does not reschedule when an alarm is already in the future', async () => {
    const { state, env } = createHarness(Date.now() + 60_000);

    // eslint-disable-next-line no-new -- constructing triggers the alarm-scheduling side effect under test.
    new MatchupPoller(state as never, env as never);
    await flushConstructorWork();

    expect(state.storage.setAlarm).not.toHaveBeenCalled();
  });
});

describe('MatchupPoller status endpoint alarm fields', () => {
  it('returns null ISO and non-stale when alarm is undefined', async () => {
    const { state, env } = createHarness(Date.now() + 60_000);
    const poller = new MatchupPoller(state as never, env as never);
    await flushConstructorWork();

    state.storage.alarm = undefined;

    const res = await poller.fetch(new Request('http://localhost/status'));
    const body = await res.json<{ nextAlarmAtISO: string | null; alarmIsStale: boolean }>();

    expect(res.status).toBe(200);
    expect(body.nextAlarmAtISO).toBeNull();
    expect(body.alarmIsStale).toBe(false);
  });

  it('reports stale alarm when next alarm is in the past', async () => {
    const { state, env } = createHarness(Date.now() + 60_000);
    const poller = new MatchupPoller(state as never, env as never);
    await flushConstructorWork();

    state.storage.alarm = Date.now() - 1000;

    const res = await poller.fetch(new Request('http://localhost/status'));
    const body = await res.json<{ alarmIsStale: boolean }>();

    expect(res.status).toBe(200);
    expect(body.alarmIsStale).toBe(true);
  });
});

describe('MatchupPoller subscribe endpoint', () => {
  it('returns SSE stream with Cache-Control: no-store', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const { state, env } = createHarness(Date.now() + 60_000);

    const poller = new MatchupPoller(state as never, env as never);
    await flushConstructorWork();

    env.WVW_DB.prepare.mockReturnValueOnce({
      bind: () => ({
        first: async () => ({ data: '{"id":"1-1"}', end_time: '2026-06-29T00:00:00Z' }),
      }),
    });

    const controller = new AbortController();
    const res = await poller.fetch(
      new Request('http://localhost/subscribe?matchId=1-1', { signal: controller.signal }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-store');

    const reader = res.body?.pipeThrough(new TextDecoderStream()).getReader();
    const firstChunk = await reader?.read();

    expect(firstChunk?.value).toContain('event: match-state');

    controller.abort();
    await reader?.cancel();
    await Promise.all(state.waitUntil.mock.calls.map(async ([p]) => p));
  });
});

describe('MatchupPoller alarm backoff', () => {
  afterEach(() => {
    resetGw2FetchState();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('uses Retry-After seconds to reschedule after 429', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-22T12:00:00.000Z'));

    const fetchMock = vi
      .fn<typeof fetch>()
      // direct attempt — 429, gw2Fetch falls through to proxy
      .mockResolvedValueOnce(new Response('', { status: 429 }))
      // proxy attempt — also 429; this is the response #fetchMatches/#handleRateLimit actually sees
      .mockResolvedValueOnce(
        new Response('', {
          status: 429,
          headers: {
            'Retry-After': '30',
            'x-rate-limit-limit': '600',
          },
        }),
      )
      // 1.1.1.1/cdn-cgi/trace egress-IP diagnostic inside #handleRateLimit
      .mockResolvedValueOnce(new Response('ip=203.0.113.10\n', { status: 200 }));

    vi.stubGlobal('fetch', fetchMock);

    const { state, env } = createHarness(Date.now() + 60_000);
    env.GW2_API_KEY = 'test-key';
    env.GW2_PROXY_SHARED_KEY = 'test-proxy-key';

    const poller = new MatchupPoller(state as never, env as never);
    await flushConstructorWork();

    state.storage.setAlarm.mockClear();
    await poller.alarm();

    expect(state.storage.setAlarm).toHaveBeenCalledTimes(2);
    expect(state.storage.setAlarm.mock.calls[1]?.[0]).toBe(Date.now() + 30_000);

    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('falls back to default backoff when Retry-After is missing', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-22T12:00:00.000Z'));

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 429 }))
      .mockResolvedValueOnce(
        new Response('', {
          status: 429,
          headers: {
            'x-rate-limit-limit': '600',
          },
        }),
      )
      .mockResolvedValueOnce(new Response('ip=203.0.113.10\n', { status: 200 }));

    vi.stubGlobal('fetch', fetchMock);

    const { state, env } = createHarness(Date.now() + 60_000);
    env.GW2_API_KEY = 'test-key';
    env.GW2_PROXY_SHARED_KEY = 'test-proxy-key';

    const poller = new MatchupPoller(state as never, env as never);
    await flushConstructorWork();

    state.storage.setAlarm.mockClear();
    await poller.alarm();

    expect(state.storage.setAlarm).toHaveBeenCalledTimes(2);
    expect(state.storage.setAlarm.mock.calls[1]?.[0]).toBe(Date.now() + 60_000);

    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});
