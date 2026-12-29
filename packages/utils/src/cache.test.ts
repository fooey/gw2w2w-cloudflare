import { describe, expect, it } from 'vitest';

import { guildCacheTag } from './cache';

describe('guildCacheTag', () => {
  it('prefixes and lowercases guild UUIDs', () => {
    expect(guildCacheTag('4BBB52AA-D768-4FC6-8EDE-C299F2822F0F')).toBe('guild-4bbb52aa-d768-4fc6-8ede-c299f2822f0f');
    expect(guildCacheTag('4bbb52aa-d768-4fc6-8ede-c299f2822f0f')).toBe('guild-4bbb52aa-d768-4fc6-8ede-c299f2822f0f');
  });
});
