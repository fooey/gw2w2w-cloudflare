import type { Context } from 'hono';
import { Hono } from 'hono';
import { describeRoute, validator, resolver } from 'hono-openapi';
import { z } from 'zod';

import { guildCacheTag, isEmpty, validateArenaNetUuid } from '@repo/utils';

import type { CloudflareEnv, ErrorPayload } from '#index';
import type { ObjectCacheResult } from '#lib/resources/cache-wrapper';
import type { Guild } from '#lib/types/Guild';
import { cachedJson, STATIC_CACHE_TAG } from '#lib/http-cache';
import { CACHE_TTL } from '#lib/resources/constants';
import { getGuildWithMeta, searchGuild } from '#lib/resources/guild';
import { getGuildUpgrades, GuildUpgradeSchema } from '#lib/resources/guild/upgrades';
import { GuildSchema } from '#lib/types/Guild';

function computeGuildHttpTtl(expiresAt: string | null): number {
  if (expiresAt === null) return CACHE_TTL.user.http;
  try {
    const remainingSeconds = Math.floor(
      Temporal.Now.instant().until(Temporal.Instant.from(expiresAt)).total('seconds'),
    );
    return Math.min(CACHE_TTL.user.http, Math.max(1, remainingSeconds));
  } catch {
    return CACHE_TTL.user.http;
  }
}

function respondWithGuild(c: Context, guildResult: ObjectCacheResult<Guild>) {
  const { data: guild, meta } = guildResult;
  if (meta.cachedAt !== null) c.header('X-Cache-Updated', meta.cachedAt);
  if (meta.expiresAt !== null) c.header('X-Cache-Expires', meta.expiresAt);

  // Never pin a stale 429 fallback in Workers Cache — omit Cache-Control so the fail-safe
  // middleware marks it `no-store` and subsequent requests recover immediately.
  if (meta.stale) {
    return c.json(guild, 200);
  }

  return cachedJson(c, computeGuildHttpTtl(meta.expiresAt), guild, { tags: [guildCacheTag(guild.id)] });
}

export const apiGuildRoute = new Hono<{ Bindings: CloudflareEnv }>()
  .get(
    '/upgrades',
    describeRoute({
      summary: 'Batch get guild upgrades',
      description:
        'Returns guild upgrade definitions for the given IDs. Proxied from [GW2 API v2/guild/upgrades](https://wiki.guildwars2.com/wiki/API:2/guild/upgrades).',
      tags: ['GW2 Guilds'],
      responses: {
        200: {
          content: { 'application/json': { schema: resolver(z.array(GuildUpgradeSchema)) } },
          description: 'Array of guild upgrade objects',
        },
        404: { description: 'Not found' },
      },
    }),
    validator(
      'query',
      z.object({
        ids: z.string().transform((value, ctx) => {
          const segments = value.split(',');
          if (segments.some((id) => !/^[1-9]\d*$/u.test(id))) {
            ctx.addIssue({
              code: 'custom',
              message: 'ids must be a comma-separated list of positive integers',
            });
            return z.NEVER;
          }
          return segments.map(Number);
        }),
      }),
    ),
    async (c) => {
      const { ids } = c.req.valid('query');
      const upgrades = await getGuildUpgrades(ids, c.env);
      if (!upgrades) {
        const payload: ErrorPayload = {
          message: 'Guild Upgrades Not Found',
          statusCode: 404,
          url: new URL(c.req.url).pathname,
          service: 'service-api/guild/upgrades',
        };
        return c.json(payload, 404);
      }
      return cachedJson(c, CACHE_TTL.patch.http, upgrades, { tags: [STATIC_CACHE_TAG] });
    },
  )
  .get(
    '/search',
    describeRoute({
      summary: 'Search guild by name',
      description:
        'Searches for a guild by name and returns guild details. Sets Content-Location header to the canonical guild endpoint. Proxied from [GW2 API v2/guild/search](https://wiki.guildwars2.com/wiki/API:2/guild/search).',
      tags: ['GW2 Guilds'],
      responses: {
        200: {
          content: { 'application/json': { schema: resolver(GuildSchema) } },
          description: 'Guild object',
        },
        404: { description: 'Guild not found' },
      },
    }),
    validator('query', z.object({ name: z.string() })),
    async (c) => {
      const name = c.req.query('name')?.replaceAll('-', ' ');

      if (isEmpty(name)) {
        const payload: ErrorPayload = {
          message: 'Guild Not Found',
          statusCode: 404,
          url: new URL(c.req.url).pathname,
          service: 'service-api/guild',
        };
        return c.json(payload, 404);
      }

      const guildId = await searchGuild(name, c.env);
      if (isEmpty(guildId)) {
        const payload: ErrorPayload = {
          message: 'Guild Not Found',
          statusCode: 404,
          url: new URL(c.req.url).pathname,
          service: 'service-api/guild',
        };
        return c.json(payload, 404);
      }

      const guildResult = await getGuildWithMeta(guildId, c.env);
      if (!guildResult) {
        const payload: ErrorPayload = {
          message: 'Guild Not Found',
          statusCode: 404,
          url: new URL(c.req.url).pathname,
          service: 'service-api/guild',
        };
        return c.json(payload, 404);
      }

      // Set canonical location header to the direct guild endpoint
      c.header('Content-Location', `/guilds/${guildId}`);
      return respondWithGuild(c, guildResult);
    },
  )
  .get(
    '/:guildId',
    describeRoute({
      summary: 'Get guild by ID',
      description:
        'Returns guild details including emblem specification. Proxied from [GW2 API v2/guild/:id](https://wiki.guildwars2.com/wiki/API:2/guild/:id).',
      tags: ['GW2 Guilds'],
      responses: {
        200: {
          content: { 'application/json': { schema: resolver(GuildSchema) } },
          description: 'Guild object',
        },
        400: { description: 'Invalid guild ID' },
        404: { description: 'Guild not found' },
      },
    }),
    validator(
      'param',
      z.object({
        guildId: z.string().refine(validateArenaNetUuid, 'Invalid guild ID'),
      }),
    ),
    async (c) => {
      const { guildId } = c.req.valid('param');

      const guildResult = await getGuildWithMeta(guildId, c.env);
      if (!guildResult) {
        const payload: ErrorPayload = {
          message: 'Guild Not Found',
          statusCode: 404,
          url: new URL(c.req.url).pathname,
          service: 'service-api/guild',
        };
        return c.json(payload, 404);
      }

      return respondWithGuild(c, guildResult);
    },
  );
