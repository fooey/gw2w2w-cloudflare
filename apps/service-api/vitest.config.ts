import path from 'node:path';

import { defineConfig, mergeConfig } from 'vitest/config';

import baseConfig from '@repo/vitest-config/base';

export default mergeConfig(
  baseConfig,
  defineConfig({
    resolve: {
      alias: [
        // Stub out the Cloudflare Workers runtime module (used by MatchupPoller)
        {
          find: 'cloudflare:workers',
          replacement: path.resolve(import.meta.dirname, './src/__mocks__/cloudflare-workers.ts'),
        },
      ],
    },
  }),
);
