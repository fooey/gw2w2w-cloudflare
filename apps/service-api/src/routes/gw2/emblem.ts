import { Hono } from 'hono';
import { describeRoute, validator, resolver } from 'hono-openapi';
import { z } from 'zod';

import type { CloudflareEnv, ErrorPayload } from '#index';
import { cachedJson, STATIC_CACHE_TAG } from '#lib/http-cache';
import { CACHE_TTL } from '#lib/resources/constants';
import { getEmblemBackground, getEmblemForeground } from '#lib/resources/emblem';
import { EmblemSchema } from '#lib/types/Emblem';

const layerSlugs = ['background', 'foreground'] as const;
const layerSlugSchema = z.enum(layerSlugs);

export const apiEmblemRoute = new Hono<{ Bindings: CloudflareEnv }>()
  .get(
    '/background',
    describeRoute({
      summary: 'List all backgrounds',
      description:
        'Returns all emblem background layer definitions. Proxied from [GW2 API v2/emblem/backgrounds](https://wiki.guildwars2.com/wiki/API:2/emblem/backgrounds).',
      tags: ['GW2 Emblems'],
      responses: {
        200: {
          content: { 'application/json': { schema: resolver(z.array(EmblemSchema)) } },
          description: 'Array of background layers',
        },
        404: { description: 'Not found' },
      },
    }),
    async (c) => {
      const result = await getEmblemBackground('all', c.env);
      if (!result) {
        const payload: ErrorPayload = {
          message: 'Emblem Not Found',
          statusCode: 404,
          url: new URL(c.req.url).pathname,
          service: 'service-api/emblem',
        };
        return c.json(payload, 404);
      }
      return cachedJson(c, CACHE_TTL.patch.http, result, { tags: [STATIC_CACHE_TAG] });
    },
  )
  .get(
    '/foreground',
    describeRoute({
      summary: 'List all foregrounds',
      description:
        'Returns all emblem foreground layer definitions. Proxied from [GW2 API v2/emblem/foregrounds](https://wiki.guildwars2.com/wiki/API:2/emblem/foregrounds).',
      tags: ['GW2 Emblems'],
      responses: {
        200: {
          content: { 'application/json': { schema: resolver(z.array(EmblemSchema)) } },
          description: 'Array of foreground layers',
        },
        404: { description: 'Not found' },
      },
    }),
    async (c) => {
      const result = await getEmblemForeground('all', c.env);
      if (!result) {
        const payload: ErrorPayload = {
          message: 'Emblem Not Found',
          statusCode: 404,
          url: new URL(c.req.url).pathname,
          service: 'service-api/emblem',
        };
        return c.json(payload, 404);
      }
      return cachedJson(c, CACHE_TTL.patch.http, result, { tags: [STATIC_CACHE_TAG] });
    },
  )
  .get(
    '/:layer/:emblemId',
    describeRoute({
      summary: 'Get emblem layer by ID',
      description:
        'Returns a specific background or foreground emblem layer. Proxied from [GW2 API v2/emblem](https://wiki.guildwars2.com/wiki/API:2/emblem).',
      tags: ['GW2 Emblems'],
      responses: {
        200: {
          content: { 'application/json': { schema: resolver(EmblemSchema) } },
          description: 'Emblem layer object',
        },
        404: { description: 'Not found' },
      },
    }),
    validator(
      'param',
      z.object({
        layer: layerSlugSchema,
        emblemId: z.coerce.number().nonnegative().nonoptional(),
      }),
    ),
    async (c) => {
      const { layer, emblemId } = c.req.param();

      const getEmblemLayer = layer === 'background' ? getEmblemBackground : getEmblemForeground;

      const results = await getEmblemLayer(Number(emblemId), c.env);
      const emblem = results?.[0];
      if (!emblem) {
        const payload: ErrorPayload = {
          message: 'Emblem Not Found',
          statusCode: 404,
          url: new URL(c.req.url).pathname,
          service: 'service-api/emblem',
        };
        return c.json(payload, 404);
      }

      return cachedJson(c, CACHE_TTL.patch.http, emblem, { tags: [STATIC_CACHE_TAG] });
    },
  );
