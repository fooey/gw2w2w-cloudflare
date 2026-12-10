/**
 * Static identifiers for Cloudflare resources shared by the Workers and dev scripts — plain values
 * only. Each app's cloudflare.config.ts still declares its own bindings; this keeps the IDs and
 * names they point at in one place, since all three Workers share the KV namespace and R2 bucket.
 *
 * Node imports this directly (cf loads cloudflare.config.ts with Node, and the .mjs scripts import
 * it), so keep it to erasable TypeScript with no imports of its own.
 */

/** D1 database holding the WvW event log and match state (service-api's WVW_DB). */
export const WVW_EVENTS_DB_NAME = 'wvw-events';
/** cf addresses D1 by ID, not name — this is what the `cf d1` commands take. */
export const WVW_EVENTS_DB_ID = 'c83a8a7e-a642-404a-b44b-e1b59d4b5999';

/** KV namespace behind EMBLEM_ENGINE_GUILD_LOOKUP, shared by all three Workers. */
export const GUILD_LOOKUP_KV_ID = '24797f12df1d4f8197edadc01d10535c';

/** R2 bucket behind EMBLEM_ASSETS (GW2 textures, rendered emblems), shared by all three Workers. */
export const EMBLEM_ASSETS_BUCKET = 'emblem-assets-dev';

/** The GW2_API_BASE var, shared by all three Workers. */
export const GW2_API_BASE = 'https://api.guildwars2.com/v2';
