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

  it('passes every other request to React Router', async () => {
    handleRequest.mockResolvedValue(new Response('page'));

    const response = await fetchPath('/wvw/matchups/1-1');

    await expect(response.text()).resolves.toBe('page');
    expect(handleRequest).toHaveBeenCalledTimes(1);
  });
});
