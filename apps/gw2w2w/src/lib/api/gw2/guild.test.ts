import { describe, expect, it } from 'vitest';

import { extractGuildCacheInfo } from './guild';

describe('extractGuildCacheInfo', () => {
  it('extracts valid X-Cache-Updated and X-Cache-Expires headers', () => {
    const headers = new Headers({
      'x-cache-updated': '2026-12-26T12:00:00.000Z',
      'x-cache-expires': '2026-12-27T12:00:00.000Z',
    });

    expect(extractGuildCacheInfo(headers)).toStrictEqual({
      cachedAt: '2026-12-26T12:00:00Z',
      expiresAt: '2026-12-27T12:00:00Z',
    });
  });

  it('ignores non-ISO or malformed timestamps and returns null when neither header is valid', () => {
    const partial = new Headers({
      'x-cache-updated': '2026-12-26T12:00:00.000Z',
      'x-cache-expires': 'Dec 27, 2026',
    });

    expect(extractGuildCacheInfo(partial)).toStrictEqual({
      cachedAt: '2026-12-26T12:00:00Z',
      expiresAt: null,
    });
    expect(extractGuildCacheInfo(new Headers())).toBeNull();
  });
});
