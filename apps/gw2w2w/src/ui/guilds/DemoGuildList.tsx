import { href } from 'react-router';

import { isNonEmptyString } from '@repo/utils';

import { Link } from '#ui/Link';

import { GuildEmblemGrid } from './GuildEmblemGrid';

export interface DemoGuild {
  id: string;
  name?: string;
  tag?: string;
}

interface DemoGuildListProps {
  guilds: DemoGuild[];
}

export function DemoGuildList({ guilds }: DemoGuildListProps) {
  return (
    <main>
      <h2 className="mb-4 text-2xl font-bold tracking-tight text-gray-900">Examples</h2>
      <ul>
        {guilds.map((guild) => {
          const linkTarget = isNonEmptyString(guild.name) ? guild.name : guild.id;
          return (
            <li key={guild.id} className="my-8">
              <GuildEmblemGrid
                guildId={guild.id}
                linkHref={href('/guilds/:guildId', { guildId: linkTarget })}
                title={
                  <>
                    <Link href={href('/guilds/:guildId', { guildId: linkTarget })} className="hover:text-indigo-600">
                      {linkTarget}
                    </Link>
                    {isNonEmptyString(guild.tag) && (
                      <span className="ml-2 text-sm font-medium text-gray-400">[{guild.tag}]</span>
                    )}
                  </>
                }
              />
            </li>
          );
        })}
      </ul>
    </main>
  );
}
