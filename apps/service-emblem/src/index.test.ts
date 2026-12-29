import { describe, expect, it, vi } from 'vitest';

import { guildCacheTag } from '@repo/utils';

import type { CloudflareEnv } from './index';
import ServiceEmblemWorker, { app } from './index';

describe('service-emblem smoke tests', () => {
  it('GET /robots.txt returns 200 text/plain with cache headers and Vary: Origin', async () => {
    const res = await app.request('/robots.txt');

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
    expect(res.headers.get('vary')).toContain('Origin');
  });

  it('GET /favicon.ico redirects with cache headers', async () => {
    const res = await app.request('/favicon.ico');

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('97C007DC-87D5-E311-9621-AC162DAE8ACD');
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
  });

  it('defaults unannotated error responses to Cache-Control: no-store', async () => {
    const res = await app.request('/some-guild/999.webp');

    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('percent-encodes non-ASCII guild names in legacy /guilds/* and /short/:guildId redirects', async () => {
    const guildsRes = await app.request('/guilds/einh%C3%A4rjar/256.svg');
    const bareGuildRes = await app.request('/guilds/einh%C3%A4rjar');
    const shortRes = await app.request('/short/valkyrja-s%C3%B6ngur');

    expect(guildsRes.status).toBe(308);
    expect(guildsRes.headers.get('location')).toBe('https://emblem.gw2w2w.com/einh%C3%A4rjar');
    expect(bareGuildRes.status).toBe(308);
    expect(bareGuildRes.headers.get('location')).toBe('https://emblem.gw2w2w.com/einh%C3%A4rjar');
    expect(shortRes.status).toBe(308);
    expect(shortRes.headers.get('location')).toBe('/valkyrja-s%C3%B6ngur');
  });

  it('does not double-encode % or reserved URI characters in legacy /guilds/* redirects', async () => {
    const hashRes = await app.request('/guilds/Foo%20Bar%231/256.svg');
    const percentRes = await app.request('/guilds/100%25%20Pure/256.svg');
    const slashRes = await app.request('/guilds/Foo%2FBar/256.svg');
    const emptyRes = await app.request('/guilds/');

    expect(hashRes.status).toBe(308);
    expect(hashRes.headers.get('location')).toBe('https://emblem.gw2w2w.com/Foo%20Bar%231');
    expect(percentRes.status).toBe(308);
    expect(percentRes.headers.get('location')).toBe('https://emblem.gw2w2w.com/100%25%20Pure');
    expect(slashRes.status).toBe(308);
    expect(slashRes.headers.get('location')).toBe('https://emblem.gw2w2w.com/Foo%2FBar');
    expect(emptyRes.status).toBe(404);
  });

  it('exposes purgeGuild on ServiceEmblemWorker entrypoint', async () => {
    vi.spyOn(console, 'info').mockReturnValue();
    const guildId = '4BBB52AA-D768-4FC6-8EDE-C299F2822F0F';
    const del = vi.fn<(keys: string | string[]) => Promise<void>>(async () => {});
    const purge = vi.fn<CacheContext['purge']>(async () => ({ success: true, errors: [] }));
    const ctx = { cache: { purge, invalidate: purge } } as unknown as ExecutionContext;
    const env = { EMBLEM_ASSETS: { delete: del } } as unknown as CloudflareEnv;
    const worker = new ServiceEmblemWorker(ctx, env);

    const result = await worker.purgeGuild(guildId);

    expect(result).toStrictEqual({ purged: true, edgePurged: true });
    expect(del).toHaveBeenCalledTimes(1);
    expect(purge).toHaveBeenCalledWith({ tags: [guildCacheTag(guildId)] });
  });
});
