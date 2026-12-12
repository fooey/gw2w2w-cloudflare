import type { ServiceApiClient } from '#lib/api/api.client';

export async function fetchAllColors(api: ServiceApiClient) {
  const res = await api.gw2.color.$get();
  return res.json();
}
