// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { Guild } from '@repo/service-api/types';

import { GuildEmblemDetails } from './GuildEmblemDetails';

afterEach(cleanup);

const SAMPLE_EMBLEM: NonNullable<Guild['emblem']> = {
  background: { id: 27, colors: [473] },
  foreground: { id: 114, colors: [1, 673] },
  flags: ['FlipBackgroundHorizontal', 'FlipForegroundVertical'],
};

describe('GuildEmblemDetails', () => {
  it('renders layer IDs, resolved dye names and hex values, and active flip flags', () => {
    render(
      <GuildEmblemDetails
        emblem={SAMPLE_EMBLEM}
        colors={{
          473: { id: 473, name: 'Abyss', rgb: [24, 24, 24] },
          1: { id: 1, name: 'Dye Remover', rgb: [128, 26, 26] },
          673: { id: 673, name: 'Celestial', rgb: [239, 240, 240] },
        }}
      />,
    );

    expect(screen.getByText('#27')).toBeDefined();
    expect(screen.getByText('#114')).toBeDefined();
    expect(screen.getByText('Abyss')).toBeDefined();
    expect(screen.getByText('#181818')).toBeDefined();
    expect(screen.getByText('Celestial')).toBeDefined();
    expect(screen.getByText('#EFF0F0')).toBeDefined();
    expect(screen.getByText('Flip Background Horizontal')).toBeDefined();
    expect(screen.getByText('Flip Foreground Vertical')).toBeDefined();
  });

  it('falls back to Dye ID when a color lookup is missing and shows None for absent slots or flags', () => {
    render(
      <GuildEmblemDetails
        emblem={{
          background: { id: 5, colors: [999] },
          foreground: { id: 12, colors: [473] },
          flags: [],
        }}
        colors={{
          473: { id: 473, name: 'Abyss', rgb: [24, 24, 24] },
        }}
      />,
    );

    expect(screen.getByText('Dye #999')).toBeDefined();
    expect(screen.getByText('Abyss')).toBeDefined();
    expect(screen.getAllByText('None')).toHaveLength(2);
  });
});
