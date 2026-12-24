import { describe, expect, it, vi } from 'vitest';

import worker from './app';

const { handleRequest } = vi.hoisted(() => ({
  handleRequest: vi.fn<(request: Request) => Promise<Response>>(),
}));

vi.mock(import('react-router'), async (importOriginal) => ({
  ...(await importOriginal()),
  createRequestHandler: () => handleRequest,
}));

async function fetchPath(path: string) {
  // The runtime types want an incoming request (with request.cf); a plain Request stands in for it.
  const request = new Request(`https://gw2w2w.com${path}`) as never;
  const response = await worker.fetch(request, {} as never, {} as never);
  return response;
}

describe('worker fetch', () => {
  it('answers 404 for a missing /assets/ file without invoking React Router', async () => {
    const response = await fetchPath('/assets/root-OLDHASH1.js');

    expect(response.status).toBe(404);
    expect(handleRequest).toHaveBeenCalledTimes(0);
  });

  it.each([
    '/wp-login.php',
    '/wp-login%2ephp',
    '/wp-admin/install.php',
    '/wp-content/uploads/shell.php',
    '/xmlrpc.php',
    '/.env',
    '/%2eenv',
    '/.git/config',
    '/%2egit/config',
    '/api/.git/config',
    '/.well-known/atproto-did',
    '/phpmyadmin/',
    '/cgi-bin/status',
    '/config.php',
    '/config.js',
    '/config.json',
    '/api/runtime-config.json',
    '/api/env.js',
    '/api/appsettings.json',
    '/api/health',
    '/backup.sql',
  ])('answers 404 for scanner probe %s without invoking React Router', async (path) => {
    const response = await fetchPath(path);

    expect(response.status).toBe(404);
    expect(handleRequest).toHaveBeenCalledTimes(0);
  });

  it.each([
    '/wvw/matchups/1-1',
    '/wvw/matchups.data',
    '/api/version',
    '/api/version/',
    '/api/texture',
    '/api/texture/',
    '/guilds/Team.php',
    '/Guilds/Team.php',
    '/Guild/Team.php',
    '/some-typo',
  ])('passes non-probe request %s to React Router', async (path) => {
    handleRequest.mockResolvedValue(new Response('page'));

    const response = await fetchPath(path);

    await expect(response.text()).resolves.toBe('page');
    expect(handleRequest).toHaveBeenCalledTimes(1);
  });
});
