# @repo/cloudflare-resources

Static identifiers for the Cloudflare resources the Workers and dev scripts share: the `wvw-events` D1 database name and ID, the guild-lookup KV namespace ID, the `EMBLEM_ASSETS` R2 bucket name, and the GW2 API base URL.

Plain values only — each app's `cloudflare.config.ts` still declares its own bindings and imports the IDs from here, as do `scripts/setup.mjs` and service-api's `db:query` / `db:replicate` scripts.

Node loads this package directly (`cf` reads `cloudflare.config.ts` with Node), so `src/index.ts` must stay erasable TypeScript with no imports.
