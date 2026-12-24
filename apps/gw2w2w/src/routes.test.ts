import { describe, expect, it } from 'vitest';

import routes from './routes';
import { action, loader, meta } from './routes/not-found';

describe('not-found catch-all route', () => {
  it('is registered as the final wildcard route', () => {
    const lastRoute = routes.at(-1);

    expect(lastRoute).toMatchObject({ path: '*', file: 'routes/not-found.tsx' });
  });

  it('returns HTTP 404 from loader and action without throwing', () => {
    const loaderResult = loader();
    const actionResult = action();

    expect(loaderResult.init).toMatchObject({ status: 404 });
    expect(loaderResult.data).toBeNull();
    expect(actionResult.init).toMatchObject({ status: 404 });
    expect(actionResult.data).toBeNull();
  });

  it('sets noindex, nofollow robots metadata', () => {
    expect(meta()).toContainEqual({ name: 'robots', content: 'noindex, nofollow' });
  });
});
