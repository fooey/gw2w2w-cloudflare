/**
 * Runs SQL against the production wvw-events D1 database through your `pnpm cf:login` session.
 * Anything after the SQL is passed to `cf d1 query` as-is (e.g. `--dry-run`).
 *
 * Usage: pnpm db:query "SELECT COUNT(*) FROM events"
 */

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { argv, exit } from 'node:process';
import { fileURLToPath } from 'node:url';

import { WVW_EVENTS_DB_ID } from '@repo/cloudflare-resources';

const [sql = '', ...flags] = argv.slice(2);
if (sql.trim() === '') {
  console.error('Usage: pnpm db:query "<SQL>" [cf d1 query flags]');
  exit(1);
}

const CF_BIN = path.resolve(fileURLToPath(new URL('..', import.meta.url)), 'node_modules/cf/bin/cf');
const { status } = spawnSync(process.execPath, [CF_BIN, 'd1', 'query', WVW_EVENTS_DB_ID, '--sql', sql, ...flags], {
  stdio: 'inherit',
});
exit(status ?? 1);
