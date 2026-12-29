import type { ShouldRevalidateFunctionArgs } from 'react-router';
import { data } from 'react-router';

import type { Guild } from '@repo/service-api/types';
import { isPresent, validateArenaNetUuid } from '@repo/utils';

import type { GuildLookupResult } from '#lib/api/gw2/guild';
import type { GuildEmblemColor } from '#lib/guild-refresh.server';
import { getApi } from '#lib/api/api.server';
import { fetchColor } from '#lib/api/gw2/color';
import { fetchGuildByNameWithMeta, fetchGuildWithMeta } from '#lib/api/gw2/guild';
import { cloudflareContext } from '#lib/cloudflare-context';
import { getEmblemSrc } from '#lib/emblems';
import { handleGuildRefreshRequest, readGuildRefreshCooldown } from '#lib/guild-refresh.server';
import { decodeRouteParam } from '#lib/utils/decodeRouteParam';
import { GuildSearch } from '#ui/guilds/guild-search/GuildSearch';
import { GuildDetail } from '#ui/guilds/GuildDetail';
import { GuildLoadError } from '#ui/guilds/GuildLoadError';
import { GuildNotFound } from '#ui/guilds/GuildNotFound';
import { SiteLayout } from '#ui/layout/SiteLayout';

import type { Route } from './+types/guild-detail';

async function getData(guildId: string, env: CloudflareEnv): Promise<GuildLookupResult | null> {
  const decoded = decodeRouteParam(guildId);
  const isUuid = validateArenaNetUuid(decoded);

  const api = getApi(env);
  const fn = isUuid ? fetchGuildWithMeta : fetchGuildByNameWithMeta;
  return fn(api, decoded);
}

async function fetchEmblemColors(
  emblem: Guild['emblem'],
  env: CloudflareEnv,
): Promise<Record<number, GuildEmblemColor>> {
  if (!emblem) return {};
  const uniqueIds = [
    ...new Set([...emblem.background.colors, ...emblem.foreground.colors].filter((id) => Number.isInteger(id))),
  ];
  if (uniqueIds.length === 0) return {};

  const api = getApi(env);
  const resolved = await Promise.all(uniqueIds.map(async (id) => fetchColor(api, id)));
  const colors: Record<number, GuildEmblemColor> = {};
  for (const color of resolved) {
    if (color !== null) {
      colors[color.id] = { id: color.id, name: color.name, rgb: color.cloth.rgb };
    }
  }
  return colors;
}

/**
 * Runs once per request; its result feeds both `meta` and the component, so the guild is fetched a
 * single time and needs no dedupe wrapper. Errors are caught rather than thrown so `meta` can emit
 * noindex tags for the failure case instead of handing off to the ErrorBoundary.
 *
 * Three outcomes, three statuses: 200 with a guild, 404 for one that genuinely does not exist,
 * 503 when the lookup itself failed. An outage is not the same answer as "no such guild", and a
 * 200 on either would assert to users, crawlers and link unfurlers something never established.
 * `data()` sets the status without throwing, so `meta` still runs and the page still renders its
 * soft landing with a search box rather than a bare error screen.
 */
export async function loader({ params, context }: Route.LoaderArgs) {
  try {
    const { env } = context.get(cloudflareContext);
    const lookup = await getData(params.guildId, env);
    const serverNow = Date.now();
    if (lookup === null) {
      return data(
        { guild: null, failed: false, cooldownUntil: null, cacheInfo: null, emblemColors: {}, serverNow },
        { status: 404 },
      );
    }

    const { guild, cacheInfo } = lookup;
    const [cooldownUntil, emblemColors] = await Promise.all([
      readGuildRefreshCooldown(guild.id, env, serverNow),
      fetchEmblemColors(guild.emblem, env),
    ]);
    return data({ guild, failed: false, cooldownUntil, cacheInfo, emblemColors, serverNow });
  } catch (error) {
    console.error(error);
    return data(
      { guild: null, failed: true, cooldownUntil: null, cacheInfo: null, emblemColors: {}, serverNow: Date.now() },
      { status: 503 },
    );
  }
}

export async function action({ request, params, context }: Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  const result = await handleGuildRefreshRequest(request, params.guildId, env);
  return data(result.body, { status: result.status });
}

export function shouldRevalidate({ actionResult, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs): boolean {
  const result: unknown = actionResult;
  if (typeof result === 'object' && result !== null && 'ok' in result && result.ok === false) {
    return false;
  }
  return defaultShouldRevalidate;
}

export const meta: Route.MetaFunction = ({ loaderData, params }) => {
  const { guildId } = params;

  if (loaderData.failed) {
    return [
      { title: `Error Loading Guild - GW2W2W` },
      {
        name: 'description',
        content: `Unable to load guild information for ${guildId}. The guild may not exist or there may be a temporary service issue.`,
      },
      { name: 'robots', content: 'noindex, nofollow' },
    ];
  }

  const { guild } = loaderData;
  if (!guild) return [{ title: `Not Found - GW2W2W` }];

  // Plural /guilds/ — must match the `guilds/:guildId` route, or the canonical points at a 404.
  // Uses the guild id rather than params.guildId, since the route also accepts a guild name.
  const canonical = `https://gw2w2w.com/guilds/${guild.id}`;
  const emblemUrl = guild.emblem ? getEmblemSrc(guild.id) : undefined;
  const title = `${guild.name} [${guild.tag}] - GW2W2W`;
  const description = `${guild.name} [${guild.tag}] guild emblem`;

  return [
    { title },
    { name: 'description', content: description },
    {
      name: 'keywords',
      content: `Guild Wars 2, GW2, guild, ${guild.name}, ${guild.tag}, gaming, MMORPG`,
    },
    { tagName: 'link', rel: 'canonical', href: canonical },

    { property: 'og:title', content: title },
    { property: 'og:description', content: description },
    { property: 'og:url', content: canonical },
    { property: 'og:site_name', content: 'GW2W2W' },
    { property: 'og:type', content: 'website' },

    { name: 'twitter:card', content: 'summary' },
    { name: 'twitter:title', content: title },
    { name: 'twitter:description', content: description },

    ...(isPresent(emblemUrl)
      ? [
          { tagName: 'link', rel: 'icon', href: emblemUrl },
          { tagName: 'link', rel: 'apple-touch-icon', href: emblemUrl },
          { property: 'og:image', content: emblemUrl },
          { property: 'og:image:width', content: '128' },
          { property: 'og:image:height', content: '128' },
          {
            property: 'og:image:alt',
            content: `${guild.name} [${guild.tag}] Guild Emblem`,
          },
          { name: 'twitter:image', content: emblemUrl },
        ]
      : []),
  ];
};

export default function GuildPage({ loaderData, params }: Route.ComponentProps) {
  const { guild, failed, cooldownUntil, cacheInfo, emblemColors, serverNow } = loaderData;

  // "We could not ask" is a different answer from "we asked and there is no such guild".
  if (failed) {
    return (
      <SiteLayout pageHeader="Guild Unavailable" headerActions={<GuildSearch />}>
        <GuildLoadError guildId={params.guildId} />
      </SiteLayout>
    );
  }

  if (!guild) {
    return (
      <SiteLayout pageHeader="Guild Not Found" headerActions={<GuildSearch />}>
        <GuildNotFound guildId={params.guildId} />
      </SiteLayout>
    );
  }

  return (
    <SiteLayout pageHeader="Guild Emblems" headerActions={<GuildSearch />}>
      <GuildDetail
        key={guild.id}
        guild={guild}
        cooldownUntil={cooldownUntil}
        cacheInfo={cacheInfo}
        emblemColors={emblemColors}
        serverNow={serverNow}
      />
    </SiteLayout>
  );
}
