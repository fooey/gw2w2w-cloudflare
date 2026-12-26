import path from 'node:path';

import { defineConfig, mergeConfig } from 'vitest/config';

import baseConfig from '@repo/vitest-config/base';

export default mergeConfig(
  baseConfig,
  defineConfig({
    resolve: {
      alias: [
        // Stub out @cf-wasm/photon (used by emblem-renderer/server.ts) — no actual rendering in tests
        {
          find: '@cf-wasm/photon',
          replacement: path.resolve(import.meta.dirname, './src/__mocks__/cf-wasm-photon.ts'),
        },
        // Stub out the Workers runtime module (service-api's inflight.ts imports waitUntil)
        {
          find: 'cloudflare:workers',
          replacement: path.resolve(import.meta.dirname, './src/__mocks__/cloudflare-workers.ts'),
        },
      ],
    },
  }),
);
