import { describe, expect, it } from 'vitest';

import { getEmblemSrc } from './emblems';

describe('getEmblemSrc', () => {
  it('percent-encodes guild names and omits the default 128px size query param', () => {
    expect(getEmblemSrc('einhärjar')).toMatch(/\/einh%C3%A4rjar$/u);
    expect(getEmblemSrc('einhärjar', 128)).toMatch(/\/einh%C3%A4rjar$/u);
  });

  it('appends the size query param after the encoded guild segment for non-default sizes', () => {
    expect(getEmblemSrc('Who Turned You Into A Sock', 64)).toMatch(/\/Who%20Turned%20You%20Into%20A%20Sock\?size=64$/u);
    expect(getEmblemSrc('Foo#1', 256)).toMatch(/\/Foo%231\?size=256$/u);
  });

  it('appends the cache-buster query param alongside optional size when provided', () => {
    expect(getEmblemSrc('4BBB52AA-D768-4FC6-8EDE-C299F2822F0F', 128, 1_700_000_000_000)).toMatch(
      /\/4BBB52AA-D768-4FC6-8EDE-C299F2822F0F\?v=1700000000000$/u,
    );
    expect(getEmblemSrc('4BBB52AA-D768-4FC6-8EDE-C299F2822F0F', 64, 1_700_000_000_000)).toMatch(
      /\/4BBB52AA-D768-4FC6-8EDE-C299F2822F0F\?size=64&v=1700000000000$/u,
    );
  });
});
