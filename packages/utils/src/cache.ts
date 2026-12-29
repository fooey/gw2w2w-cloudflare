export interface GuildPurgeResult {
  readonly purged: boolean;
  readonly edgePurged: boolean;
}

/**
 * Shared `Cache-Tag` emitted on guild JSON and emblem WebP responses and purged
 * via `ctx.cache.purge({ tags: [guildCacheTag(guildId)] })`. Lowercased so
 * mixed-case UUID URLs share a single tag.
 */
export function guildCacheTag(guildId: string): string {
  return `guild-${guildId.toLowerCase()}`;
}
