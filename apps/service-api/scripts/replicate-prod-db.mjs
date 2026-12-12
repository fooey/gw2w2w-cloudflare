/**
 * Replicates the production D1 database (wvw-events) into service-api's local D1.
 *
 * Production is only ever read: plain SELECTs through `cf d1 raw`, authenticated by your
 * `pnpm cf:login` session — no API token. Unlike D1's export API, ordinary reads don't lock the
 * production database, so the live MatchupPoller keeps writing while this runs.
 *
 * Steps:
 *   1. Reads match_state, then events in id-ordered pages, from production.
 *   2. Wipes the local D1 store (only D1 — local KV, R2 and Durable Object state are kept; the
 *      MatchupPoller rebuilds from D1 on its next cold start) and recreates the schema from
 *      ./migrations, so local migration history stays accurate.
 *   3. Writes the rows as INSERTs to a temp .sql file and loads it with `cf d1 migrations apply
 *      --local`, which reads from disk rather than the size-limited command line. Its throwaway
 *      bookkeeping table is dropped afterwards.
 *
 * Production is read in full before anything local is touched, so a login or network failure
 * leaves the local database as it was.
 *
 * Usage: pnpm db:replicate   (with `pnpm dev` stopped — it holds the local database open)
 */

import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exit } from 'node:process';
import { fileURLToPath } from 'node:url';

import { WVW_EVENTS_DB_ID as DB_ID } from '@repo/cloudflare-resources';

const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CF_BIN = path.resolve(PKG_ROOT, 'node_modules/cf/bin/cf');
const LOCAL_D1_DIR = path.resolve(PKG_ROOT, '.cloudflare/state/v3/d1');
const IMPORT_TABLE = '_replicate_import';
const EVENTS_PAGE_SIZE = 20_000;
// D1 caps a single SQL statement at 100,000 bytes; stay well under it when batching rows.
const MAX_STATEMENT_CHARS = 90_000;

/**
 * Runs cf directly with node (no shell, so SQL arguments need no quoting) and parses its JSON
 * output. Its stderr — progress, and the "database may not be available" migration prompt it
 * auto-accepts in non-interactive runs — is only shown when the command fails.
 */
function cf(...args) {
  try {
    const stdout = execFileSync(process.execPath, [CF_BIN, ...args], {
      cwd: PKG_ROOT,
      encoding: 'utf8',
      maxBuffer: 512 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(stdout);
  } catch (error) {
    const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : '';
    throw new Error(`cf ${args.slice(0, 3).join(' ')} failed:\n${stderr === '' ? String(error) : stderr}`, {
      cause: error,
    });
  }
}

/** Runs one SQL query through `cf d1 raw` and returns `{ columns, rows }`. */
function query(sql, { local = false } = {}) {
  const [result] = cf('d1', 'raw', DB_ID, '--sql', sql, ...(local ? ['--local'] : []));
  if (result?.success !== true) throw new Error(`Query failed: ${sql}\n${JSON.stringify(result)}`);
  return result.results;
}

function sqlLiteral(value) {
  if (value === null) return 'NULL';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
  throw new Error(`Unexpected ${typeof value} value from D1: ${JSON.stringify(value)}`);
}

/** Multi-row INSERTs for one table, each kept under D1's statement size limit. */
function insertStatements(table, { columns, rows }) {
  const head = `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(', ')}) VALUES\n`;
  const statements = [];
  let values = [];
  let size = head.length;
  for (const row of rows) {
    const tuple = `(${row.map((value) => sqlLiteral(value)).join(', ')})`;
    if (values.length > 0 && size + tuple.length + 2 > MAX_STATEMENT_CHARS) {
      statements.push(`${head}${values.join(',\n')};`);
      values = [];
      size = head.length;
    }
    values.push(tuple);
    size += tuple.length + 2;
  }
  if (values.length > 0) statements.push(`${head}${values.join(',\n')};`);
  return statements;
}

/** True when something (normally `cf dev`) is listening on service-api's dev port. */
async function devServerRunning() {
  const socket = createConnection({ host: '127.0.0.1', port: 8788 });
  try {
    await once(socket, 'connect');
    return true;
  } catch {
    return false;
  } finally {
    socket.destroy();
  }
}

if (await devServerRunning()) {
  console.error('[replicate-prod-db] Stop `pnpm dev` first — the running dev server holds the local database open.');
  exit(1);
}

console.info('[replicate-prod-db] Reading production (read-only)...');
const matchState = query('SELECT * FROM match_state');
console.info(`  match_state: ${matchState.rows.length} rows`);

const events = { columns: [], rows: [] };
for (let lastId = 0; ;) {
  const page = query(`SELECT * FROM events WHERE id > ${lastId} ORDER BY id LIMIT ${EVENTS_PAGE_SIZE}`);
  events.columns = page.columns;
  events.rows.push(...page.rows);
  if (page.rows.length < EVENTS_PAGE_SIZE) break;
  lastId = page.rows.at(-1)[page.columns.indexOf('id')];
}
console.info(`  events: ${events.rows.length} rows`);

const tempDir = mkdtempSync(path.join(tmpdir(), 'replicate-prod-db-'));
try {
  writeFileSync(
    path.join(tempDir, '0001_replicate.sql'),
    [...insertStatements('match_state', matchState), ...insertStatements('events', events)].join('\n'),
  );

  console.info('[replicate-prod-db] Recreating the local database from ./migrations...');
  rmSync(LOCAL_D1_DIR, { recursive: true, force: true });
  cf('d1', 'migrations', 'apply', DB_ID, '--local');

  console.info('[replicate-prod-db] Loading production rows...');
  cf('d1', 'migrations', 'apply', DB_ID, '--local', '--dir', tempDir, '--table', IMPORT_TABLE);
  query(`DROP TABLE "${IMPORT_TABLE}"`, { local: true });
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}

const [[localMatchState, localEvents]] = query(
  'SELECT (SELECT COUNT(*) FROM match_state), (SELECT COUNT(*) FROM events)',
  { local: true },
).rows;
if (localMatchState !== matchState.rows.length || localEvents !== events.rows.length) {
  console.error(
    `[replicate-prod-db] Row counts differ after import: match_state ${localMatchState}/${matchState.rows.length}, events ${localEvents}/${events.rows.length}`,
  );
  exit(1);
}
console.info(
  `[replicate-prod-db] Done — local D1 now matches production (${localMatchState} matches, ${localEvents} events).`,
);
