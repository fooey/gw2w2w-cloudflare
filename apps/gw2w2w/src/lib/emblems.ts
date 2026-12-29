import type { EmblemSize } from '@repo/emblem-renderer/sizes';
import type { Guild } from '@repo/service-api/types';
import { DEFAULT_EMBLEM_SIZE } from '@repo/emblem-renderer/sizes';
import { isPresent } from '@repo/utils';

import type { EmblemState } from '#ui/designer/types';

const EMBLEM_HOST_PRODUCTION = 'https://emblem.gw2w2w.com';
// 127.0.0.1 rather than localhost: service-emblem's dev server binds IPv4 only (server.host in its
// vite.config.ts), so a browser that resolves localhost to ::1 first stalls ~2s per connection and
// the emblem images fail outright.
const EMBLEM_HOST_DEVELOPMENT = 'http://127.0.0.1:8787';

const emblemHost = import.meta.env.PROD ? EMBLEM_HOST_PRODUCTION : EMBLEM_HOST_DEVELOPMENT;

export const getEmblemSrc = (guildId: string, size?: EmblemSize, cacheBuster?: number) => {
  const url = `${emblemHost}/${encodeURIComponent(guildId)}`;
  const qs = new URLSearchParams();
  if (size !== undefined && size !== DEFAULT_EMBLEM_SIZE) qs.set('size', String(size));
  if (cacheBuster !== undefined) qs.set('v', String(cacheBuster));
  const query = qs.toString();
  return query ? `${url}?${query}` : url;
};

export const getCustomEmblemSrc = (emblem: EmblemState, size?: EmblemSize) => {
  const qs = new URLSearchParams();
  if (isPresent(emblem.background.id)) qs.set('background_id', String(emblem.background.id));
  if (isPresent(emblem.background.colors[0])) qs.set('background_color_id', String(emblem.background.colors[0]));
  if (isPresent(emblem.foreground.id)) qs.set('foreground_id', String(emblem.foreground.id));
  if (isPresent(emblem.foreground.colors[0]))
    qs.set('foreground_primary_color_id', String(emblem.foreground.colors[0]));
  if (isPresent(emblem.foreground.colors[1]))
    qs.set('foreground_secondary_color_id', String(emblem.foreground.colors[1]));
  if (emblem.flags.includes('FlipBackgroundHorizontal')) qs.set('flags_flip_bg_horizontal', '');
  if (emblem.flags.includes('FlipBackgroundVertical')) qs.set('flags_flip_bg_vertical', '');
  if (emblem.flags.includes('FlipForegroundHorizontal')) qs.set('flags_flip_fg_horizontal', '');
  if (emblem.flags.includes('FlipForegroundVertical')) qs.set('flags_flip_fg_vertical', '');
  if (size !== undefined && size !== DEFAULT_EMBLEM_SIZE) qs.set('size', String(size));
  const query = qs.toString();
  return `${emblemHost}/custom${query ? `?${query}` : ''}`;
};

export const getDesignerSrc = (emblem: NonNullable<Guild['emblem']>) => {
  const qs = new URLSearchParams();
  qs.set('background_id', String(emblem.background.id));
  if (isPresent(emblem.background.colors[0])) qs.set('background_color_id', String(emblem.background.colors[0]));
  qs.set('foreground_id', String(emblem.foreground.id));
  if (isPresent(emblem.foreground.colors[0]))
    qs.set('foreground_primary_color_id', String(emblem.foreground.colors[0]));
  if (isPresent(emblem.foreground.colors[1]))
    qs.set('foreground_secondary_color_id', String(emblem.foreground.colors[1]));
  if (emblem.flags.includes('FlipBackgroundHorizontal')) qs.set('flags_flip_bg_horizontal', '');
  if (emblem.flags.includes('FlipBackgroundVertical')) qs.set('flags_flip_bg_vertical', '');
  if (emblem.flags.includes('FlipForegroundHorizontal')) qs.set('flags_flip_fg_horizontal', '');
  if (emblem.flags.includes('FlipForegroundVertical')) qs.set('flags_flip_fg_vertical', '');
  return `/designer?${qs.toString()}`;
};
