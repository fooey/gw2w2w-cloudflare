import type { CloudflareEnv } from '#index';
import type { Emblem } from '#lib/types/index';
import { createCacheProviders } from '#lib/cache-providers/index';
import { apiFetch } from '#lib/resources/api';

import { withFilteredObjectCache } from './cache-wrapper';

async function getEmblemBackgroundFromApi(env: CloudflareEnv): Promise<Emblem[] | null> {
  return apiFetch(env, '/emblem/backgrounds?ids=all').then(async (response) => {
    if (!response.ok) {
      if (response.status === 404) {
        return null; // Guild not found
      }
      throw new Error(`API error: ${response.status.toString()} ${response.statusText}`);
    }
    return response.json();
  });
}

async function getEmblemForegroundFromApi(env: CloudflareEnv): Promise<Emblem[] | null> {
  return apiFetch(env, '/emblem/foregrounds?ids=all').then(async (response) => {
    if (!response.ok) {
      if (response.status === 404) {
        return null; // Guild not found
      }
      throw new Error(`API error: ${response.status.toString()} ${response.statusText}`);
    }
    return response.json();
  });
}

export async function getEmblemBackground(
  emblemId: number | number[] | 'all',
  env: CloudflareEnv,
): Promise<Emblem[] | null> {
  const cacheProviders = createCacheProviders(env);
  return withFilteredObjectCache(
    'backgrounds.json',
    emblemId,
    async () => getEmblemBackgroundFromApi(env),
    cacheProviders,
  );
}

export async function getEmblemForeground(
  emblemId: number | number[] | 'all',
  env: CloudflareEnv,
): Promise<Emblem[] | null> {
  const cacheProviders = createCacheProviders(env);
  return withFilteredObjectCache(
    'foregrounds.json',
    emblemId,
    async () => getEmblemForegroundFromApi(env),
    cacheProviders,
  );
}
