import type { Guild } from '@repo/service-api/types';

import type { GuildEmblemColor } from '#lib/guild-refresh.server';
import { Card } from '#ui/Card';

interface GuildEmblemDetailsProps {
  emblem: NonNullable<Guild['emblem']>;
  colors: Record<number, GuildEmblemColor>;
}

const FLAG_LABELS: Record<NonNullable<Guild['emblem']>['flags'][number], string> = {
  FlipBackgroundHorizontal: 'Flip Background Horizontal',
  FlipBackgroundVertical: 'Flip Background Vertical',
  FlipForegroundHorizontal: 'Flip Foreground Horizontal',
  FlipForegroundVertical: 'Flip Foreground Vertical',
};

function rgbToHex(rgb: readonly [number, number, number]): string {
  return `#${rgb.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

function DyeColorValue({ colorId, colors }: { colorId: number | undefined; colors: Record<number, GuildEmblemColor> }) {
  if (colorId === undefined) {
    return <span className="text-sm text-gray-400">None</span>;
  }

  const color = colors[colorId];
  if (color === undefined) {
    return <span className="text-sm font-medium text-gray-900">Dye #{colorId}</span>;
  }

  const hex = rgbToHex(color.rgb);
  return (
    <span className="inline-flex items-center gap-2 text-sm text-gray-900">
      <span
        className="size-4 shrink-0 rounded border border-black/15 shadow-xs"
        style={{ backgroundColor: hex }}
        aria-hidden="true"
      />
      <span className="font-medium">{color.name}</span>
      <span className="font-mono text-xs text-gray-500">{hex}</span>
    </span>
  );
}

export function GuildEmblemDetails({ emblem, colors }: GuildEmblemDetailsProps) {
  const [bgColorId] = emblem.background.colors;
  const [fgPrimaryColorId, fgSecondaryColorId] = emblem.foreground.colors;

  return (
    <Card title="Emblem Details">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <dt className="text-xs font-medium text-gray-500">Background Layer</dt>
          <dd className="mt-1 text-sm font-medium text-gray-900">#{emblem.background.id}</dd>
        </div>

        <div>
          <dt className="text-xs font-medium text-gray-500">Foreground Layer</dt>
          <dd className="mt-1 text-sm font-medium text-gray-900">#{emblem.foreground.id}</dd>
        </div>

        <div>
          <dt className="text-xs font-medium text-gray-500">Flip Flags</dt>
          <dd className="mt-1">
            {emblem.flags.length === 0 ? (
              <span className="text-sm text-gray-400">None</span>
            ) : (
              <ul className="flex flex-wrap gap-1.5">
                {emblem.flags.map((flag) => (
                  <li key={flag} className="rounded bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">
                    {FLAG_LABELS[flag]}
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </div>

        <div>
          <dt className="text-xs font-medium text-gray-500">Background Dye</dt>
          <dd className="mt-1">
            <DyeColorValue colorId={bgColorId} colors={colors} />
          </dd>
        </div>

        <div>
          <dt className="text-xs font-medium text-gray-500">Foreground Primary Dye</dt>
          <dd className="mt-1">
            <DyeColorValue colorId={fgPrimaryColorId} colors={colors} />
          </dd>
        </div>

        <div>
          <dt className="text-xs font-medium text-gray-500">Foreground Secondary Dye</dt>
          <dd className="mt-1">
            <DyeColorValue colorId={fgSecondaryColorId} colors={colors} />
          </dd>
        </div>
      </dl>
    </Card>
  );
}
