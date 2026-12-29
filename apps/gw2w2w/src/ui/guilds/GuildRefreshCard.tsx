import type { FetcherWithComponents } from 'react-router';
import { ArrowPathIcon, ArrowTopRightOnSquareIcon } from '@heroicons/react/24/outline';
import { clsx } from 'clsx';

import type { GuildCacheInfo, GuildRefreshActionData } from '#lib/guild-refresh.server';
import { useClockStore } from '#lib/store/useClock';
import { formatCountdown, formatTimeAgo, formatTimeUntil } from '#lib/utils/time';
import { Card } from '#ui/Card';

interface GuildRefreshCardProps {
  guildId: string;
  cooldownUntil: number | null;
  cacheInfo: GuildCacheInfo | null;
  initialNow: number;
  fetcher: FetcherWithComponents<GuildRefreshActionData>;
}

function getButtonLabel(isSubmitting: boolean, remainingLabel: string | null): string {
  if (isSubmitting) return 'Refreshing…';
  if (remainingLabel === null) return 'Refresh Guild';
  return `Refresh available in ${remainingLabel}`;
}

function getActionCooldownUntil(actionData: GuildRefreshActionData | undefined): number | null {
  if (actionData === undefined) return null;
  if (actionData.ok) return actionData.cooldownUntil;
  return actionData.cooldownUntil ?? null;
}

function getEffectiveCooldownMs(actionCooldownMs: number | null, loaderCooldownMs: number | null): number | null {
  if (actionCooldownMs === null) return loaderCooldownMs;
  if (loaderCooldownMs === null) return actionCooldownMs;
  return Math.max(actionCooldownMs, loaderCooldownMs);
}

function GuildCacheMetadata({ cacheInfo, now }: { cacheInfo: GuildCacheInfo | null; now: Temporal.Instant }) {
  if (cacheInfo === null) return null;
  if (cacheInfo.cachedAt === null && cacheInfo.expiresAt === null) return null;

  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-gray-600">
      {cacheInfo.cachedAt === null ? null : (
        <div className="flex items-center gap-1.5">
          <dt className="font-medium text-gray-500">Last cached:</dt>
          <dd className="font-medium text-gray-900">
            <time dateTime={cacheInfo.cachedAt} title={cacheInfo.cachedAt}>
              {formatTimeAgo(cacheInfo.cachedAt, now, 'Just now')}
            </time>
          </dd>
        </div>
      )}
      {cacheInfo.expiresAt === null ? null : (
        <div className="flex items-center gap-1.5">
          <dt className="font-medium text-gray-500">Next automatic refresh:</dt>
          <dd className="font-medium text-gray-900">
            <time dateTime={cacheInfo.expiresAt} title={cacheInfo.expiresAt}>
              {formatTimeUntil(cacheInfo.expiresAt, now, 'On next request')}
            </time>
          </dd>
        </div>
      )}
    </dl>
  );
}

function GuildRefreshStatus({
  actionData,
  isOnCooldown,
}: {
  actionData: GuildRefreshActionData | undefined;
  isOnCooldown: boolean;
}) {
  if (actionData === undefined) return null;

  if (actionData.ok) {
    if (!actionData.edgePurged) {
      return (
        <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Guild origin cache cleared, but edge cache invalidation did not complete. Try refreshing again in a moment if
          the emblem looks unchanged.
        </p>
      );
    }

    return (
      <p className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
        Guild cache cleared. The previews above are reloading from the Guild Wars 2 API.
      </p>
    );
  }

  if (actionData.reason === 'cooldown') {
    if (actionData.cooldownUntil !== undefined && !isOnCooldown) return null;
    return (
      <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
        {actionData.message}
      </p>
    );
  }

  if (actionData.reason === 'rate_limited') {
    return (
      <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
        {actionData.message}
      </p>
    );
  }

  return (
    <p className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{actionData.message}</p>
  );
}

export function GuildRefreshCard({ guildId, cooldownUntil, cacheInfo, initialNow, fetcher }: GuildRefreshCardProps) {
  const actionData = fetcher.data;
  const isSubmitting = fetcher.state !== 'idle';

  const effectiveCooldownMs = getEffectiveCooldownMs(getActionCooldownUntil(actionData), cooldownUntil);
  const clockNow = useClockStore((s) => {
    if (effectiveCooldownMs === null) return s.nowMinute;
    // Stay on 1s ticks until the minute cursor itself has passed the cooldown boundary so
    // `effectiveNow` never steps backwards when dropping back to minute-level updates.
    if (s.nowMinute !== null && s.nowMinute.epochMilliseconds >= effectiveCooldownMs) {
      return s.nowMinute;
    }
    return s.nowSecond;
  });

  const refreshedAt = actionData?.ok === true ? actionData.refreshedAt : 0;
  // Floor at `initialNow` so the first truncated `nowMinute` tick never steps `effectiveNow` backwards.
  const effectiveNow = Temporal.Instant.fromEpochMilliseconds(
    Math.max(clockNow?.epochMilliseconds ?? initialNow, initialNow, refreshedAt),
  );
  const remainingLabel =
    effectiveCooldownMs === null
      ? null
      : formatCountdown(effectiveNow, Temporal.Instant.fromEpochMilliseconds(effectiveCooldownMs));
  const isOnCooldown = remainingLabel !== null;
  const isDisabled = isSubmitting || isOnCooldown;
  const arenaNetApiUrl = `https://api.guildwars2.com/v2/guild/${encodeURIComponent(guildId)}`;

  return (
    <Card title="Refresh Guild Data">
      <p className="text-sm text-gray-600">
        Recently updated your guild&apos;s emblem, name, or tag in-game? Clear our cached guild data and rendered
        emblems so they re-fetch from the Guild Wars 2 API.
      </p>

      <GuildCacheMetadata cacheInfo={cacheInfo} now={effectiveNow} />

      <div className="flex flex-wrap items-center gap-4">
        <fetcher.Form method="post">
          <input type="hidden" name="guildId" value={guildId} />
          <button
            type="submit"
            disabled={isDisabled}
            className={clsx(
              'inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold tabular-nums shadow-sm focus:ring-2 focus:ring-rose-500 focus:ring-offset-2 focus:outline-none',
              isDisabled
                ? 'cursor-not-allowed bg-gray-200 text-gray-500'
                : 'cursor-pointer bg-rose-900 text-white hover:bg-rose-700',
            )}
          >
            <ArrowPathIcon className={clsx('size-4', isSubmitting && 'animate-spin')} />
            {getButtonLabel(isSubmitting, remainingLabel)}
          </button>
        </fetcher.Form>

        <a
          href={arenaNetApiUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-rose-900 hover:text-rose-700 hover:underline"
        >
          View raw ArenaNet API
          <ArrowTopRightOnSquareIcon className="size-4" />
        </a>
      </div>

      <div aria-live="polite" className="empty:hidden">
        <GuildRefreshStatus actionData={actionData} isOnCooldown={isOnCooldown} />
      </div>

      <p className="rounded border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600">
        <strong>Note:</strong> ArenaNet&apos;s API can take about 5 minutes to reflect in-game changes. Refreshing
        clears our servers immediately, but other browsers and embeds can cache the previous emblem for up to 24 hours
        unless they hard reload.
      </p>
    </Card>
  );
}
