import { isNil } from '@repo/utils';

import { formatTimeAgo } from '#lib/utils/time';

export const TIER_ROMAN: Record<number, string> = { 1: 'I', 2: 'II', 3: 'III' };

export const TIER_CLASS: Record<number, string> = {
  1: 'bg-amber-800 text-amber-100',
  2: 'bg-slate-400 text-slate-900',
  3: 'bg-yellow-400 text-yellow-900',
};

export function getEtaDisplay(
  yaksRequired: number,
  yaksDelivered: number,
  lastFlipped: string | null | undefined,
  now: Temporal.Instant | null | undefined,
): string | null {
  if (isNil(now) || isNil(lastFlipped) || yaksDelivered === 0) return null;
  const elapsedSeconds = Math.max(0, Math.floor(Temporal.Instant.from(lastFlipped).until(now).total('seconds')));
  const remaining = yaksRequired - yaksDelivered;
  if (remaining <= 0 || elapsedSeconds === 0) return null;
  const yaksPerSecond = yaksDelivered / elapsedSeconds;
  const etaSeconds = Math.ceil(remaining / yaksPerSecond);
  const totalMins = Math.ceil(etaSeconds / 60);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return hours > 0 ? `~${hours.toString()}h ${mins.toString()}m` : `~${totalMins.toString()}m`;
}

export function formatRelative(isoString: string, now: Temporal.Instant | null | undefined): string {
  if (!now) return '';
  return formatTimeAgo(isoString, now);
}

export function formatLocalized(isoString: string): string {
  return new Date(isoString).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
