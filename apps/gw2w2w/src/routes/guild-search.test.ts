import { describe, expect, it } from 'vitest';

import { action, loader } from './guild-search';

describe('guild-search route', () => {
  it('redirects GET requests to /guilds', () => {
    const res = loader();

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/guilds');
  });

  it('redirects POST with a guild query to the guild detail page', async () => {
    const body = new URLSearchParams({ guild: '  ArenaNet  ' });
    const request = new Request('https://gw2w2w.com/guild-search', { method: 'POST', body });

    const res = await action({ request } as never);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/guilds/ArenaNet');
  });

  it('redirects POST with an empty guild query back to /guilds', async () => {
    const body = new URLSearchParams({ guild: '   ' });
    const request = new Request('https://gw2w2w.com/guild-search', { method: 'POST', body });

    const res = await action({ request } as never);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/guilds');
  });
});
