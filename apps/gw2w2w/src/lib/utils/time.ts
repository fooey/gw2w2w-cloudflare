let narrowDurationFormatter: Intl.DurationFormat | undefined;
let digitalDurationFormatter: Intl.DurationFormat | undefined;

function getNarrowFormatter(): Intl.DurationFormat {
  return (narrowDurationFormatter ??= new Intl.DurationFormat('en', { style: 'narrow' }));
}

function getDigitalFormatter(): Intl.DurationFormat {
  return (digitalDurationFormatter ??= new Intl.DurationFormat('en', { style: 'digital', hoursDisplay: 'auto' }));
}

type DurationInput = Parameters<Intl.DurationFormat['format']>[0];

/** Formats a duration with compact units (e.g. `15m`, `2h`, `6h 12m`). */
export function formatNarrowDuration(duration: DurationInput): string {
  return getNarrowFormatter().format(duration);
}

/** Formats a duration as zero-padded `MM:SS` (or `HH:MM:SS` when hours > 0) for jitter-free timers. */
export function formatDigitalDuration(duration: DurationInput): string {
  return getDigitalFormatter().format(duration);
}

/**
 * Formats a remaining countdown from `now` until `target` as zero-padded `MM:SS`,
 * or `null` once `target` has been reached.
 */
export function formatCountdown(now: Temporal.Instant, target: Temporal.Instant): string | null {
  const remaining = now.until(target, {
    largestUnit: 'minute',
    smallestUnit: 'second',
    roundingMode: 'ceil',
  });
  return remaining.sign > 0 ? formatDigitalDuration(remaining) : null;
}

/**
 * Formats an elapsed ISO timestamp relative to `now` (e.g. `15m ago`, `2h 15m ago`),
 * returning `underOneMinuteLabel` when less than a minute has elapsed or parsing fails.
 */
export function formatTimeAgo(isoTimestamp: string, now: Temporal.Instant, underOneMinuteLabel = 'just now'): string {
  try {
    const elapsed = Temporal.Instant.from(isoTimestamp).until(now, {
      largestUnit: 'hour',
      smallestUnit: 'minute',
      roundingMode: 'trunc',
    });
    if (elapsed.sign <= 0 || elapsed.total('minutes') < 1) return underOneMinuteLabel;
    return `${formatNarrowDuration(elapsed)} ago`;
  } catch {
    return underOneMinuteLabel;
  }
}

/**
 * Formats a future ISO timestamp relative to `now` (e.g. `in 18h 12m`),
 * returning `pastLabel` once the timestamp has passed or if parsing fails.
 */
export function formatTimeUntil(isoTimestamp: string, now: Temporal.Instant, pastLabel = 'now'): string {
  try {
    const remaining = now.until(Temporal.Instant.from(isoTimestamp), {
      largestUnit: 'hour',
      smallestUnit: 'minute',
      roundingMode: 'ceil',
    });
    if (remaining.sign <= 0) return pastLabel;
    return `in ${formatNarrowDuration(remaining)}`;
  } catch {
    return pastLabel;
  }
}
