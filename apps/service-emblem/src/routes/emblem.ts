import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';

import type { RenderableEmblem } from '@repo/emblem-renderer/server';
import type { EmblemSize } from '@repo/emblem-renderer/sizes';
import { resizeEmblemWebp } from '@repo/emblem-renderer/server';
import { DEFAULT_EMBLEM_SIZE, EMBLEM_SIZES, isEmblemSize } from '@repo/emblem-renderer/sizes';
import { createCacheProviders } from '@repo/service-api/lib/cache-providers';
import { CACHE_TTL, days } from '@repo/service-api/lib/resources/constants';
import { guildCacheTag, validateArenaNetUuid } from '@repo/utils';

import type { CloudflareEnv } from '#index';
import type { RenderedEmblem } from '#lib/api';
import type { CachedEmblem } from '#lib/emblem-cache';
import { getApiClient, getEmblemBytes, getEmblemBytesByGuildId, HttpError, searchGuild } from '#lib/api';
import {
  emblemCacheKey,
  getEmblemPurgeGeneration,
  newEmblemExpiry,
  readCachedEmblem,
  writeCachedEmblem,
} from '#lib/emblem-cache';

const getEnableCacheLogging = () => true;

const redirectFileExtensions = ['.png', '.jpg', '.jpeg', '.webp', '.svg'];

function stripRedirectExtension(guildId: string): string {
  const ext = redirectFileExtensions.find((suffix) => guildId.endsWith(suffix));
  return ext === undefined ? guildId : guildId.slice(0, -ext.length);
}

function isFlagEnabled(value: string | undefined): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== 'false' && normalized !== '0';
}

const sizeQuery = z.coerce
  .number()
  .int()
  .refine(isEmblemSize, {
    message: `Size must be one of: ${EMBLEM_SIZES.join(', ')}`,
  })
  .default(DEFAULT_EMBLEM_SIZE);

export const serviceEmblemRoute = new Hono<{ Bindings: CloudflareEnv }>()
  .get(
    '/custom',
    zValidator(
      'query',
      z.object({
        background_id: z.coerce.number().int().positive().optional(),
        background_color_id: z.coerce.number().int().positive().optional(),
        foreground_id: z.coerce.number().int().positive().optional(),
        foreground_primary_color_id: z.coerce.number().int().positive().optional(),
        foreground_secondary_color_id: z.coerce.number().int().positive().optional(),
        flags_flip_bg_horizontal: z.string().optional(),
        flags_flip_bg_vertical: z.string().optional(),
        flags_flip_fg_horizontal: z.string().optional(),
        flags_flip_fg_vertical: z.string().optional(),
        size: sizeQuery,
      }),
    ),
    async (c) => {
      const query = c.req.valid('query');
      const { size } = query;
      const cacheProviders = createCacheProviders(c.env);
      const apiClient = getApiClient(c);

      const flags: (
        | 'FlipBackgroundHorizontal'
        | 'FlipBackgroundVertical'
        | 'FlipForegroundHorizontal'
        | 'FlipForegroundVertical'
      )[] = [];
      if (isFlagEnabled(query.flags_flip_bg_horizontal)) flags.push('FlipBackgroundHorizontal');
      if (isFlagEnabled(query.flags_flip_bg_vertical)) flags.push('FlipBackgroundVertical');
      if (isFlagEnabled(query.flags_flip_fg_horizontal)) flags.push('FlipForegroundHorizontal');
      if (isFlagEnabled(query.flags_flip_fg_vertical)) flags.push('FlipForegroundVertical');

      const emblem: RenderableEmblem = {
        background: {
          id: query.background_id ?? 1,
          colors: [query.background_color_id],
        },
        foreground: {
          id: query.foreground_id ?? 1,
          colors: [query.foreground_primary_color_id, query.foreground_secondary_color_id],
        },
        flags,
      };

      try {
        const bytes = await getEmblemBytes(apiClient, emblem, cacheProviders, size);
        return new Response(bytes, {
          headers: {
            'Content-Type': 'image/webp',
            'Cache-Control': `public, max-age=${CACHE_TTL.immutable.http}, immutable`,
          },
        });
      } catch (error: unknown) {
        if (error instanceof HttpError) {
          return Response.json({ error: { message: error.message, status: error.status } }, { status: error.status });
        }
        throw error;
      }
    },
  )
  .get('/:guildId/:sizeExt', (c) => {
    const guildId = c.req.param('guildId');
    const sizeExt = c.req.param('sizeExt');
    const sizeStr = sizeExt.replace(/\.\w+$/u, '');
    const sizeNum = Number(sizeStr);

    if (!Number.isInteger(sizeNum) || !isEmblemSize(sizeNum)) {
      return c.json({ error: { message: `Size must be one of: ${EMBLEM_SIZES.join(', ')}`, status: 400 } }, 400);
    }

    const size = sizeNum;
    const encodedGuildId = encodeURIComponent(guildId);
    const url = size === DEFAULT_EMBLEM_SIZE ? `/${encodedGuildId}` : `/${encodedGuildId}?size=${size}`;
    c.header('Cache-Control', `public, max-age=${days(1)}`);
    return c.redirect(url, 301);
  })
  .get(
    '/:guildId',
    zValidator('param', z.object({ guildId: z.string() })),
    zValidator('query', z.object({ size: sizeQuery })),
    async (c) => {
      const cacheProviders = createCacheProviders(c.env);
      let guildId = stripRedirectExtension(c.req.param('guildId'));
      const { size } = c.req.valid('query');

      const { objectStore } = cacheProviders;
      const apiClient = getApiClient(c);

      if (validateArenaNetUuid(guildId)) {
        guildId = guildId.toUpperCase();
      } else {
        try {
          const guild = await searchGuild(apiClient, guildId);

          guildId = guild.id.toUpperCase();
        } catch {
          return c.json({ error: { message: 'Guild not found', status: 404 } }, 404);
        }
      }

      const purgeGuard = { guildId, generation: getEmblemPurgeGeneration(guildId) };
      const cacheKey = emblemCacheKey(guildId, size);
      const cached = await readCachedEmblem(objectStore, cacheKey);

      if (cached) {
        if (getEnableCacheLogging()) console.info(`r2 HIT for ${cacheKey}`);
        return webpResponse(cached.bytes, guildId);
      }
      if (getEnableCacheLogging()) console.info(`r2 MISS for ${cacheKey}`);

      // Every size is resized from the 128px render, so a cached 128px emblem skips the guild,
      // layer, colour and texture lookups. A derived size expires with the render it came from,
      // so a guild's new emblem is never served stale for longer than one TTL.
      const baseKey = emblemCacheKey(guildId, DEFAULT_EMBLEM_SIZE);
      const cachedBase = size === DEFAULT_EMBLEM_SIZE ? null : await readCachedEmblem(objectStore, baseKey);
      const resizedFromCache = cachedBase ? resizeCachedBase(cachedBase, size) : null;

      if (resizedFromCache) {
        if (getEnableCacheLogging()) console.info(`r2 HIT for ${baseKey}, resizing to ${size}`);
        c.executionCtx.waitUntil(writeCachedEmblem(objectStore, cacheKey, resizedFromCache, purgeGuard));
        return webpResponse(resizedFromCache.bytes, guildId);
      }

      let rendered: RenderedEmblem;
      try {
        rendered = await getEmblemBytesByGuildId(apiClient, guildId, cacheProviders, size);
      } catch (error: unknown) {
        if (error instanceof HttpError) {
          return Response.json({ error: { message: error.message, status: error.status } }, { status: error.status });
        }

        throw error;
      }

      const expiresAt = newEmblemExpiry();
      // Also replaces a cached 128px entry that couldn't be decoded.
      c.executionCtx.waitUntil(
        writeCachedEmblem(objectStore, baseKey, { bytes: rendered.base, expiresAt }, purgeGuard),
      );

      if (size !== DEFAULT_EMBLEM_SIZE) {
        c.executionCtx.waitUntil(
          writeCachedEmblem(objectStore, cacheKey, { bytes: rendered.bytes, expiresAt }, purgeGuard),
        );
      }
      return webpResponse(rendered.bytes, guildId);
    },
  );

function webpResponse(bytes: Uint8Array, guildId: string): Response {
  return new Response(bytes, {
    headers: {
      'Content-Type': 'image/webp',
      'Cache-Control': `public, max-age=${days(1)}`,
      'Cache-Tag': guildCacheTag(guildId),
    },
  });
}

/**
 * Resizes a cached 128px emblem, keeping its expiry. Returns null if its bytes can't be decoded,
 * so the route renders afresh instead of failing until the bad entry expires.
 */
function resizeCachedBase(base: CachedEmblem, size: EmblemSize): CachedEmblem | null {
  try {
    return { bytes: resizeEmblemWebp(base.bytes, size), expiresAt: base.expiresAt };
  } catch (error: unknown) {
    console.warn(`cached 128px emblem could not be resized to ${size}; rendering afresh:`, error);
    return null;
  }
}
