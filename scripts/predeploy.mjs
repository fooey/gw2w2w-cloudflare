#!/usr/bin/env node
/**
 * Each app's `predeploy` script. pnpm runs it automatically before that app's `deploy` script, and
 * `deploy` only runs if it succeeds.
 *
 * The `deploy` scripts exist only for Cloudflare Workers Builds: its deploy command for each Worker
 * is `pnpm run deploy` (gw2w2w) or `pnpm --filter <name> run deploy` (the services), so the real
 * `cf deploy` command and its flags live in package.json, versioned with the code, instead of in
 * the dashboard.
 *
 * Workers Builds sets WORKERS_CI=1. Anywhere else this exits non-zero, so `deploy` never runs.
 * Limits: it relies on pnpm's pre/post scripts (`enablePrePostScripts: true` is pinned in
 * pnpm-workspace.yaml, but `--config.enable-pre-post-scripts=false` or the
 * `pnpm_config_enable_pre_post_scripts` environment variable still turn them off), and running
 * `cf deploy` directly bypasses it entirely.
 *
 * Usage (in an app's package.json): "predeploy": "node ../../scripts/predeploy.mjs"
 */

import { env, exit } from 'node:process';

if (env.WORKERS_CI !== '1') {
  console.error(
    'Refusing to deploy: deploys run only in Cloudflare Workers Builds, on pushes to main (WORKERS_CI=1 is not set).',
  );
  exit(1);
}
