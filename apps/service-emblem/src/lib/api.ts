import type { Context } from 'hono';
import { DetailedError, hc, parseResponse } from 'hono/client';

import type { RenderableEmblem } from '@repo/emblem-renderer/server';
import type { EmblemSize } from '@repo/emblem-renderer/sizes';
import type { ServiceApiAppType } from '@repo/service-api';
import type { createCacheProviders } from '@repo/service-api/lib/cache-providers';
import type { Color, Emblem, Guild } from '@repo/service-api/types';
import { encodeEmblemWebp, renderEmblem } from '@repo/emblem-renderer/server';
import { DEFAULT_EMBLEM_SIZE } from '@repo/emblem-renderer/sizes';
import { getTextureArrayBuffer } from '@repo/service-api/lib/resources';
import { minutes } from '@repo/service-api/lib/resources/constants';
import { isEmpty } from '@repo/utils';

import type { CloudflareEnv } from '#index';

const METADATA_CACHE_TTL_MS = minutes(30) * 1000;
const TEXTURE_CACHE_MAX_BYTES = 8 * 1024 * 1024;

interface TtlEntry<V> {
  readonly value: V;
  readonly expiresAt: number;
}

// Immutable content-addressed GW2 PNG textures (~650 total across the game, ~4.7 KB avg ≈ 3.1 MB).
// Plain Map with a hard 8 MiB ceiling — the full catalog fits in warm isolate RAM without LRU churn.
const textureCache = new Map<string, ArrayBuffer>();
let textureCacheBytes = 0;

// Static patch-cycle metadata (~630 colors + ~330 emblem defs ≈ 220 KB total).
// 30-minute TTL keeps long-lived isolates fresh after game patches without repeated SERVICE_API hops.
const emblemLayerCache = new Map<string, TtlEntry<Emblem>>();
const colorCache = new Map<number, TtlEntry<Color>>();

function getTtlCached<K, V>(cache: Map<K, TtlEntry<V>>, key: K): V | undefined {
  const entry = cache.get(key);
  if (entry === undefined) return undefined;
  if (Date.now() >= entry.expiresAt) {
    cache.delete(key);
    return undefined;
  }
  return entry.value;
}

function setTtlCached<K, V>(cache: Map<K, TtlEntry<V>>, key: K, value: V): void {
  cache.set(key, { value, expiresAt: Date.now() + METADATA_CACHE_TTL_MS });
}

/** Clears all in-isolate caches (used by tests for isolation between cases). */
export function clearIsolateCaches(): void {
  textureCache.clear();
  textureCacheBytes = 0;
  emblemLayerCache.clear();
  colorCache.clear();
}

export type ApiClient = ReturnType<typeof hc<ServiceApiAppType>>;

export class HttpError extends Error {
  public constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function getApiClient(
  context: Context<{
    Bindings: CloudflareEnv;
  }>,
): ApiClient {
  return hc<ServiceApiAppType>('http://127.0.0.1:8788', {
    fetch: context.env.SERVICE_API.fetch.bind(context.env.SERVICE_API),
  });
}

export async function getGuild(apiClient: ApiClient, guildId: string): Promise<Guild> {
  const guildApi = apiClient.gw2.guild[':guildId'];
  return parseResponse(guildApi.$get({ param: { guildId } }));
}

export async function searchGuild(apiClient: ApiClient, name: string): Promise<Guild> {
  const guildApi = apiClient.gw2.guild.search;
  return parseResponse(guildApi.$get({ query: { name } }));
}

export async function getColor(apiClient: ApiClient, colorId: number): Promise<Color> {
  const cached = getTtlCached(colorCache, colorId);
  if (cached !== undefined) return cached;

  const colorApi = apiClient.gw2.color[':colorId'];
  const color = await parseResponse(colorApi.$get({ param: { colorId: colorId.toString() } }));
  setTtlCached(colorCache, colorId, color);
  return color;
}

export async function getColors(apiClient: ApiClient, colorIds: number[]): Promise<Color[]> {
  try {
    return await Promise.all(colorIds.map(async (id) => getColor(apiClient, id)));
  } catch (error) {
    if (error instanceof DetailedError && error.statusCode === 404) {
      throw new HttpError(404, 'Color not found');
    }
    throw error;
  }
}

export async function getEmblemLayer(
  apiClient: ApiClient,
  layer: 'background' | 'foreground',
  emblemId: number,
): Promise<Emblem> {
  const cacheKey = `${layer}:${emblemId.toString()}`;
  const cached = getTtlCached(emblemLayerCache, cacheKey);
  if (cached !== undefined) return cached;

  const emblemLayerApi = apiClient.gw2.emblem[':layer'][':emblemId'];
  const emblem = await parseResponse(emblemLayerApi.$get({ param: { layer, emblemId: emblemId.toString() } }));
  setTtlCached(emblemLayerCache, cacheKey, emblem);
  return emblem;
}

export interface RenderedEmblem {
  /** Rendered 128px WebP, always produced so the route can cache it as the resize base. */
  readonly base: Uint8Array;
  /** WebP at the requested size (the same buffer as `base` when size is 128). */
  readonly bytes: Uint8Array;
}

export async function getEmblemBytesByGuildId(
  apiClient: ApiClient,
  guildId: string,
  cacheProviders: ReturnType<typeof createCacheProviders>,
  size: EmblemSize = DEFAULT_EMBLEM_SIZE,
): Promise<RenderedEmblem> {
  let guild: Guild;

  try {
    guild = await getGuild(apiClient, guildId);
  } catch (error) {
    if (error instanceof DetailedError && error.statusCode === 404) {
      throw new HttpError(404, 'Guild not found');
    }
    throw error;
  }

  if (!guild.emblem) {
    throw new HttpError(404, 'Guild emblem not found');
  }

  const emblem = await renderEmblemImage(apiClient, guild.emblem, cacheProviders);
  const base = encodeEmblemWebp(emblem, DEFAULT_EMBLEM_SIZE);
  const bytes = size === DEFAULT_EMBLEM_SIZE ? base : encodeEmblemWebp(emblem, size);
  return { base, bytes };
}

async function getCachedTextureArrayBuffer(
  url: string | null,
  objectStore: ReturnType<typeof createCacheProviders>['objectStore'],
): Promise<ArrayBuffer | null> {
  if (isEmpty(url)) return null;
  const cached = textureCache.get(url);
  if (cached !== undefined) return cached;

  const buffer = await getTextureArrayBuffer(url, objectStore);
  if (buffer !== null && !textureCache.has(url) && textureCacheBytes + buffer.byteLength <= TEXTURE_CACHE_MAX_BYTES) {
    textureCache.set(url, buffer);
    textureCacheBytes += buffer.byteLength;
  }
  return buffer;
}

async function fetchLayerTextures(
  apiClient: ApiClient,
  layer: 'background' | 'foreground',
  emblemId: number,
  indices: number[],
  objectStore: ReturnType<typeof createCacheProviders>['objectStore'],
): Promise<(ArrayBuffer | null)[]> {
  let def: Emblem;
  try {
    def = await getEmblemLayer(apiClient, layer, emblemId);
  } catch (error) {
    if (error instanceof DetailedError && error.statusCode === 404) {
      const label = layer === 'background' ? 'Background' : 'Foreground';
      throw new HttpError(404, `${label} emblem not found`);
    }
    throw error;
  }

  try {
    return await Promise.all(indices.map(async (i) => getCachedTextureArrayBuffer(def.layers[i] ?? null, objectStore)));
  } catch (error) {
    console.error(`Failed to load ${layer} emblem ${emblemId.toString()} textures:`, error);
    throw new HttpError(502, 'Failed to load emblem texture');
  }
}

async function renderEmblemImage(
  apiClient: ApiClient,
  guildEmblem: RenderableEmblem,
  cacheProviders: ReturnType<typeof createCacheProviders>,
): Promise<ReturnType<typeof renderEmblem>> {
  const { objectStore } = cacheProviders;
  const backgroundId = guildEmblem.background.id;
  const foregroundId = guildEmblem.foreground.id;
  const uniqueColorIds = [
    ...new Set(
      [...guildEmblem.background.colors, ...guildEmblem.foreground.colors].filter(
        (id): id is number => id !== undefined,
      ),
    ),
  ];

  const [bgBufs, fgBufs, colors] = await Promise.all([
    backgroundId ? fetchLayerTextures(apiClient, 'background', backgroundId, [0], objectStore) : null,
    foregroundId ? fetchLayerTextures(apiClient, 'foreground', foregroundId, [1, 2], objectStore) : null,
    uniqueColorIds.length > 0 ? getColors(apiClient, uniqueColorIds) : [],
  ]);

  const bgBuf = bgBufs?.[0] ?? null;
  const fgBuf1 = fgBufs?.[0] ?? null;
  const fgBuf2 = fgBufs?.[1] ?? null;

  return renderEmblem(guildEmblem, colors, bgBuf, fgBuf1, fgBuf2);
}

export async function getEmblemBytes(
  apiClient: ApiClient,
  guildEmblem: RenderableEmblem,
  cacheProviders: ReturnType<typeof createCacheProviders>,
  size: EmblemSize = DEFAULT_EMBLEM_SIZE,
): Promise<Uint8Array> {
  const emblem = await renderEmblemImage(apiClient, guildEmblem, cacheProviders);
  return encodeEmblemWebp(emblem, size);
}
