// @vitest-environment happy-dom
import type { FetcherWithComponents } from 'react-router';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { GuildRefreshActionData } from '#lib/guild-refresh.server';
import { useClockStore } from '#lib/store/useClock';

import { GuildRefreshCard } from './GuildRefreshCard';

afterEach(() => {
  cleanup();
  useClockStore.setState({ nowSecond: null, nowMinute: null });
});

const GUILD_ID = '4BBB52AA-D768-4FC6-8EDE-C299F2822F0F';
const NOW_MS = Temporal.Instant.from('2026-12-26T18:15:00Z').epochMilliseconds;

function StubForm({ children }: { children?: React.ReactNode }) {
  return <form>{children}</form>;
}

function makeFetcher(
  overrides: Partial<Pick<FetcherWithComponents<GuildRefreshActionData>, 'state' | 'data'>> = {},
): FetcherWithComponents<GuildRefreshActionData> {
  return {
    state: 'idle',
    data: undefined,
    Form: StubForm,
    ...overrides,
  } as unknown as FetcherWithComponents<GuildRefreshActionData>;
}

describe('GuildRefreshCard', () => {
  it('renders cache freshness via Temporal/Intl, active button, and ArenaNet API link', () => {
    render(
      <GuildRefreshCard
        guildId={GUILD_ID}
        cooldownUntil={null}
        cacheInfo={{
          cachedAt: '2026-12-26T12:03:00Z',
          expiresAt: '2026-12-27T12:27:00Z',
        }}
        initialNow={NOW_MS}
        fetcher={makeFetcher()}
      />,
    );

    const button = screen.getByRole('button', { name: 'Refresh Guild' });
    const apiLink = screen.getByRole('link', { name: /View raw ArenaNet API/u });

    expect(button.hasAttribute('disabled')).toBe(false);
    expect(apiLink.getAttribute('href')).toBe(`https://api.guildwars2.com/v2/guild/${GUILD_ID}`);
    expect(screen.getByText('6h 12m ago')).toBeDefined();
    expect(screen.getByText('in 18h 12m')).toBeDefined();
  });

  it('disables the button with a formatted Temporal cooldown countdown and shows Just now for fresh caches', () => {
    render(
      <GuildRefreshCard
        guildId={GUILD_ID}
        cooldownUntil={NOW_MS + 272_000}
        cacheInfo={{
          cachedAt: '2026-12-26T18:14:40Z',
          expiresAt: '2026-12-26T18:14:00Z',
        }}
        initialNow={NOW_MS}
        fetcher={makeFetcher()}
      />,
    );

    const button = screen.getByRole('button', { name: 'Refresh available in 04:32' });

    expect(button.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('Just now')).toBeDefined();
    expect(screen.getByText('On next request')).toBeDefined();
  });

  it('re-enables the button once the global clock store passes the cooldown boundary', () => {
    render(
      <GuildRefreshCard
        guildId={GUILD_ID}
        cooldownUntil={NOW_MS + 5000}
        cacheInfo={null}
        initialNow={NOW_MS}
        fetcher={makeFetcher()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Refresh available in 00:05' }).hasAttribute('disabled')).toBe(true);

    act(() => {
      useClockStore.setState({
        nowSecond: Temporal.Instant.fromEpochMilliseconds(NOW_MS + 5000),
        nowMinute: Temporal.Instant.fromEpochMilliseconds(NOW_MS),
      });
    });

    expect(screen.getByRole('button', { name: 'Refresh Guild' }).hasAttribute('disabled')).toBe(false);
  });

  it('never steps effectiveNow backwards on a truncated nowMinute tick', () => {
    const loadedAt = Temporal.Instant.from('2026-12-26T18:15:50Z').epochMilliseconds;
    render(
      <GuildRefreshCard
        guildId={GUILD_ID}
        cooldownUntil={null}
        cacheInfo={{ cachedAt: '2026-12-26T18:14:20Z', expiresAt: null }}
        initialNow={loadedAt}
        fetcher={makeFetcher()}
      />,
    );

    expect(screen.getByText('1m ago')).toBeDefined();

    act(() => {
      useClockStore.setState({
        nowSecond: Temporal.Instant.from('2026-12-26T18:15:51Z'),
        nowMinute: Temporal.Instant.from('2026-12-26T18:15:00Z'),
      });
    });

    expect(screen.getByText('1m ago')).toBeDefined();
  });

  it('prefers a newer loader cooldown over an expired action cooldown and hides expired cooldown banners', () => {
    render(
      <GuildRefreshCard
        guildId={GUILD_ID}
        cooldownUntil={NOW_MS + 60_000}
        cacheInfo={null}
        initialNow={NOW_MS}
        fetcher={makeFetcher({
          data: { ok: true, refreshedAt: NOW_MS - 360_000, cooldownUntil: NOW_MS - 60_000, edgePurged: true },
        })}
      />,
    );

    expect(screen.getByRole('button', { name: 'Refresh available in 01:00' }).hasAttribute('disabled')).toBe(true);

    cleanup();
    render(
      <GuildRefreshCard
        guildId={GUILD_ID}
        cooldownUntil={null}
        cacheInfo={null}
        initialNow={NOW_MS}
        fetcher={makeFetcher({
          data: {
            ok: false,
            reason: 'cooldown',
            cooldownUntil: NOW_MS - 1000,
            message: 'This guild was refreshed recently. Please wait before refreshing again.',
          },
        })}
      />,
    );

    expect(screen.getByRole('button', { name: 'Refresh Guild' }).hasAttribute('disabled')).toBe(false);
    expect(screen.queryByText(/refreshed recently/u)).toBeNull();
  });

  it('shows an accurate retryable warning without locking cooldown when edgePurged is false', () => {
    render(
      <GuildRefreshCard
        guildId={GUILD_ID}
        cooldownUntil={null}
        cacheInfo={null}
        initialNow={NOW_MS}
        fetcher={makeFetcher({
          data: { ok: true, refreshedAt: NOW_MS, cooldownUntil: null, edgePurged: false },
        })}
      />,
    );

    expect(screen.getByRole('button', { name: 'Refresh Guild' }).hasAttribute('disabled')).toBe(false);
    expect(screen.getByText(/edge cache invalidation did not complete/u)).toBeDefined();
  });

  it('shows in-flight duplicate cooldown message even when cooldownUntil is omitted', () => {
    render(
      <GuildRefreshCard
        guildId={GUILD_ID}
        cooldownUntil={null}
        cacheInfo={null}
        initialNow={NOW_MS}
        fetcher={makeFetcher({
          data: {
            ok: false,
            reason: 'cooldown',
            message: 'A refresh for this guild is already in progress. Please wait a moment.',
          },
        })}
      />,
    );

    expect(screen.getByText(/already in progress/u)).toBeDefined();
  });
});
