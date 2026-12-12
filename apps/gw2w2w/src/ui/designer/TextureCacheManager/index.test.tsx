import { cleanup, render } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

// @vitest-environment happy-dom
import { TextureCacheManager } from '.';
import { isTextureCacheMarked } from './textureCache';

vi.mock(import('./textureCache'));

afterEach(cleanup);

const ui = (
  <TextureCacheManager backgrounds={[]} foregrounds={[]}>
    <p>Designer</p>
  </TextureCacheManager>
);

/**
 * Renders on the "server", where the localStorage mark is never visible, then hydrates that HTML in a
 * browser where the mark is `marked` — the returning-visitor case that used to mismatch. The container
 * stays detached from `document` (React hydrates it all the same), so queries come from `render`.
 */
function serverRenderThenHydrate(marked: boolean) {
  vi.mocked(isTextureCacheMarked).mockReturnValue(false);
  const container = document.createElement('div');
  container.innerHTML = renderToString(ui);

  vi.mocked(isTextureCacheMarked).mockReturnValue(marked);
  const onRecoverableError = vi.fn<(error: unknown) => void>();
  const view = render(ui, { container, hydrate: true, onRecoverableError });
  return { onRecoverableError, view };
}

describe('TextureCacheManager', () => {
  it('server-renders neither the download prompt nor the designer', () => {
    vi.mocked(isTextureCacheMarked).mockReturnValue(false);
    const html = renderToString(ui);

    expect(html).not.toContain('Download textures');
    expect(html).not.toContain('Designer');
  });

  it('hydrates without a mismatch and shows the designer when textures are cached', () => {
    const { onRecoverableError, view } = serverRenderThenHydrate(true);

    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(view.getByText('Designer')).toBeDefined();
  });

  it('hydrates without a mismatch and shows the download prompt when textures are not cached', () => {
    const { onRecoverableError, view } = serverRenderThenHydrate(false);

    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(view.getByRole('button', { name: 'Download textures' })).toBeDefined();
  });
});
