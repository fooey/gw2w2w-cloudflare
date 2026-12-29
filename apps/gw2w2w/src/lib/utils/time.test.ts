import { describe, expect, it } from 'vitest';

import { formatCountdown, formatDigitalDuration, formatNarrowDuration, formatTimeAgo, formatTimeUntil } from './time';

const NOW = Temporal.Instant.from('2026-12-26T18:15:00Z');

describe('formatNarrowDuration', () => {
  it('formats compact hour and minute durations', () => {
    expect(formatNarrowDuration({ minutes: 15 })).toBe('15m');
    expect(formatNarrowDuration({ hours: 6, minutes: 12 })).toBe('6h 12m');
  });
});

describe('formatDigitalDuration', () => {
  it('formats zero-padded MM:SS durations', () => {
    expect(formatDigitalDuration({ minutes: 5, seconds: 0 })).toBe('05:00');
    expect(formatDigitalDuration({ minutes: 0, seconds: 5 })).toBe('00:05');
  });
});

describe('formatCountdown', () => {
  it('returns zero-padded MM:SS until target and null once reached', () => {
    expect(formatCountdown(NOW, NOW.add({ seconds: 300 }))).toBe('05:00');
    expect(formatCountdown(NOW, NOW.add({ seconds: 272 }))).toBe('04:32');
    expect(formatCountdown(NOW, NOW.add({ seconds: 5 }))).toBe('00:05');
    expect(formatCountdown(NOW, NOW)).toBeNull();
    expect(formatCountdown(NOW, NOW.subtract({ seconds: 10 }))).toBeNull();
  });
});

describe('formatTimeAgo', () => {
  it('formats elapsed timestamps and falls back for sub-minute or invalid values', () => {
    expect(formatTimeAgo('2026-12-26T12:03:00Z', NOW)).toBe('6h 12m ago');
    expect(formatTimeAgo('2026-12-26T18:14:40Z', NOW)).toBe('just now');
    expect(formatTimeAgo('2026-12-26T18:14:40Z', NOW, 'Just now')).toBe('Just now');
    expect(formatTimeAgo('not-a-timestamp', NOW, 'Just now')).toBe('Just now');
  });
});

describe('formatTimeUntil', () => {
  it('formats future timestamps and falls back when past or invalid', () => {
    expect(formatTimeUntil('2026-12-27T12:27:00Z', NOW)).toBe('in 18h 12m');
    expect(formatTimeUntil('2026-12-26T18:14:00Z', NOW, 'On next request')).toBe('On next request');
    expect(formatTimeUntil('not-a-timestamp', NOW, 'On next request')).toBe('On next request');
  });
});
