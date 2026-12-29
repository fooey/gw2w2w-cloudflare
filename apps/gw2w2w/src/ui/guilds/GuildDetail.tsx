import { useState } from 'react';
import { href, useFetcher } from 'react-router';

import type { Guild } from '@repo/service-api/types';

import type { GuildCacheInfo, GuildEmblemColor, GuildRefreshActionData } from '#lib/guild-refresh.server';
import { Card } from '#ui/Card';
import { GuildEmblemDetails } from '#ui/guilds/GuildEmblemDetails';
import { GuildEmblemGrid } from '#ui/guilds/GuildEmblemGrid';
import { GuildEmblemUsage } from '#ui/guilds/GuildEmblemUsage';
import { GuildId } from '#ui/guilds/GuildId';
import { GuildOpenInDesigner } from '#ui/guilds/GuildOpenInDesigner';
import { GuildRefreshCard } from '#ui/guilds/GuildRefreshCard';
import { Link } from '#ui/Link';

interface GuildDetailProps {
  guild: Guild;
  cooldownUntil: number | null;
  cacheInfo: GuildCacheInfo | null;
  emblemColors: Record<number, GuildEmblemColor>;
  serverNow: number;
}

export function GuildDetail({ guild, cooldownUntil, cacheInfo, emblemColors, serverNow }: GuildDetailProps) {
  const refreshFetcher = useFetcher<GuildRefreshActionData>();
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | undefined>();
  const latestRefreshedAt = refreshFetcher.data?.ok === true ? refreshFetcher.data.refreshedAt : undefined;
  if (latestRefreshedAt !== undefined && latestRefreshedAt !== lastRefreshedAt) {
    setLastRefreshedAt(latestRefreshedAt);
  }
  const cacheBuster = latestRefreshedAt ?? lastRefreshedAt;

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-2">
        <h2 className="text-2xl font-bold tracking-tight text-gray-900">
          <Link href={href('/guilds/:guildId', { guildId: guild.name })}>
            {guild.name} [{guild.tag}]
          </Link>
        </h2>
        <h3 className="flex flex-col">
          <GuildId guildId={guild.id} />
        </h3>
      </header>

      {guild.emblem ? (
        <GuildEmblemGrid guildId={guild.id} cacheBuster={cacheBuster} />
      ) : (
        <Card title="No Emblem">
          <p className="text-sm text-gray-500">This guild has not set a custom emblem.</p>
        </Card>
      )}

      {guild.emblem && <GuildEmblemDetails emblem={guild.emblem} colors={emblemColors} />}

      {guild.emblem && <GuildOpenInDesigner emblem={guild.emblem} />}

      <GuildEmblemUsage guildId={guild.id} guildName={guild.name} />

      <GuildRefreshCard
        guildId={guild.id}
        cooldownUntil={cooldownUntil}
        cacheInfo={cacheInfo}
        initialNow={serverNow}
        fetcher={refreshFetcher}
      />
    </div>
  );
}
