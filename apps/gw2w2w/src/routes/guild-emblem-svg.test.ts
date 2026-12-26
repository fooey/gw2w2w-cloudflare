import { describe, expect, it } from 'vitest';

import { loader } from './guild-emblem-svg';

describe('guild-emblem-svg route', () => {
  it('percent-encodes non-ASCII and space characters in the redirect Location header', () => {
    const umlaut = loader({ params: { guildId: 'einhärjar', size: '256' } } as never);
    const spaced = loader({ params: { guildId: 'Who Turned You Into A Sock', size: '128' } } as never);

    expect(umlaut.status).toBe(307);
    expect(umlaut.headers.get('location')).toMatch(/\/einh%C3%A4rjar$/u);
    expect(spaced.status).toBe(307);
    expect(spaced.headers.get('location')).toMatch(/\/Who%20Turned%20You%20Into%20A%20Sock$/u);
  });

  it('does not double-encode %2F while preserving literal % characters', () => {
    const withSlash = loader({ params: { guildId: 'Foo%2FBar', size: '256' } } as never);
    const withPercent = loader({ params: { guildId: '100% Pure', size: '256' } } as never);

    expect(withSlash.headers.get('location')).toMatch(/\/Foo%2FBar$/u);
    expect(withPercent.headers.get('location')).toMatch(/\/100%25%20Pure$/u);
  });
});
