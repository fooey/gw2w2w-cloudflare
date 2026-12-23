import { isPresent } from '@repo/utils';

import type { DemoGuild } from '#ui/guilds/DemoGuildList';
import { getApi } from '#lib/api/api.server';
import { fetchGuild } from '#lib/api/gw2/guild';
import { cloudflareContext } from '#lib/cloudflare-context';
import { demoGuildIds } from '#lib/definitions/demo-guilds';
import { DemoGuildList } from '#ui/guilds/DemoGuildList';
import { GuildSearch } from '#ui/guilds/guild-search/GuildSearch';
import { SiteLayout } from '#ui/layout/SiteLayout';

import type { Route } from './+types/guilds';

export async function loader({ context }: Route.LoaderArgs) {
  const api = getApi(context.get(cloudflareContext).env);
  const results = await Promise.all(
    demoGuildIds.map(async (guildId): Promise<DemoGuild | null> => {
      try {
        const guild = await fetchGuild(api, guildId);
        return guild ? { id: guild.id, name: guild.name, tag: guild.tag } : null;
      } catch (error) {
        console.error(`Failed to load demo guild ${guildId}:`, error);
        return { id: guildId };
      }
    }),
  );

  return { guilds: results.filter((guild) => isPresent(guild)) };
}

export default function EmblemsPage({ loaderData }: Route.ComponentProps) {
  return (
    <SiteLayout pageHeader="Guild Emblems" headerActions={<GuildSearch />}>
      <DemoGuildList guilds={loaderData.guilds} />
    </SiteLayout>
  );
}
