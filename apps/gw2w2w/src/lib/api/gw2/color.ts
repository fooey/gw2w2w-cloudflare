import type { Color } from '@repo/service-api/types';

import type { ServiceApiClient } from '#lib/api/api.client';

export async function fetchAllColors(api: ServiceApiClient) {
  const res = await api.gw2.color.$get();
  return res.json();
}

export async function fetchColor(api: ServiceApiClient, colorId: number): Promise<Color | null> {
  try {
    const res = await api.gw2.color[':colorId'].$get({ param: { colorId: colorId.toString() } });
    if (!res.ok) return null;
    return await res.json();
  } catch (error) {
    console.warn(`Failed to fetch color ${colorId.toString()}:`, error);
    return null;
  }
}
