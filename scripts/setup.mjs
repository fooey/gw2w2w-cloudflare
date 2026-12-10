#!/usr/bin/env node
/**
 * One-time local development setup script.
 *
 * Run after cloning and installing dependencies:
 *   pnpm setup:dev
 *
 * What it does:
 *   1. Scaffolds apps/service-api/.dev.vars if it doesn't exist, so `cf dev`
 *      can pick up GW2_API_KEY for local development.
 *   2. Applies D1 migrations to the local D1 database (`.cloudflare/state`, the
 *      same store `cf dev` uses) so the WvW schema exists before `pnpm dev` starts.
 *
 * It is safe to re-run — existing files are not overwritten and migrations
 * that have already been applied are skipped automatically.
 */

import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { WVW_EVENTS_DB_ID } from '@repo/cloudflare-resources';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// ── 1. Scaffold .dev.vars ─────────────────────────────────────────────────────

const devVarsPath = path.resolve(ROOT, 'apps/service-api/.dev.vars');

try {
  writeFileSync(
    devVarsPath,
    [
      '# Local development secrets for service-api.',
      '# Get a GW2 API key at https://account.arena.net/applications',
      'GW2_API_KEY=<your-api-key-here>',
      '',
    ].join('\n'),
    { flag: 'wx', mode: 0o600 },
  );
  console.info('✓  Created apps/service-api/.dev.vars — add your GW2_API_KEY before running pnpm dev');
} catch (error) {
  if (error.code === 'EEXIST') {
    console.info('✓  apps/service-api/.dev.vars already exists — skipping');
  } else {
    throw error;
  }
}

// ── 2. Apply D1 migrations (local) ───────────────────────────────────────────

console.info('\nApplying D1 migrations (local)…');

try {
  execSync(`pnpm exec cf d1 migrations apply ${WVW_EVENTS_DB_ID} --local`, {
    cwd: path.resolve(ROOT, 'apps/service-api'),
    stdio: 'inherit',
  });
  console.info('✓  D1 migrations applied');
} catch {
  console.error('✗  D1 migration failed — is the cf CLI installed? Try running pnpm install first.');
  process.exit(1);
}

console.info('\nSetup complete. Run pnpm dev to start all services.');
