/// <reference types="vite/client" />

import type { GuildPurgeResult } from '@repo/utils';

interface ServiceApiGuildPurgeRpc {
  purgeGuild: (guildId: string, guildName?: string) => Promise<GuildPurgeResult>;
}

interface ServiceEmblemGuildPurgeRpc {
  purgeGuild: (guildId: string) => Promise<GuildPurgeResult>;
}

declare global {
  /** The Worker's bindings, as generated into .cloudflare/types from cloudflare.config.ts. */
  type CloudflareEnv = Omit<Cloudflare.Env, 'SERVICE_API' | 'SERVICE_EMBLEM'> & {
    SERVICE_API: Cloudflare.Env['SERVICE_API'] & ServiceApiGuildPurgeRpc;
    SERVICE_EMBLEM: Cloudflare.Env['SERVICE_EMBLEM'] & ServiceEmblemGuildPurgeRpc;
  };

  /** Build stamps injected at build time by `define` in vite.config.ts. */
  interface ImportMetaEnv {
    readonly VITE_BUILD_HASH: string;
    readonly VITE_BUILD_TIMESTAMP: string;
  }
}
