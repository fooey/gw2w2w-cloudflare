import { Hono } from 'hono';
import { describeRoute, validator, resolver } from 'hono-openapi';
import { z } from 'zod';

import type { CloudflareEnv, ErrorPayload } from '#index';
import { cachedJson, STATIC_CACHE_TAG } from '#lib/http-cache';
import { CACHE_TTL } from '#lib/resources/constants';
import { WvWRankSchema, getWvWRank } from '#lib/resources/wvw/ranks';

export const apiWvwRanksRoute = new Hono<{ Bindings: CloudflareEnv }>()
  .get(
    '/',
    describeRoute({
      summary: 'List all WvW ranks',
      description:
        'Returns all WvW rank definitions. Proxied from [GW2 API v2/wvw/ranks](https://wiki.guildwars2.com/wiki/API:2/wvw/ranks).',
      tags: ['GW2 WvW Reference'],
      responses: {
        200: {
          content: { 'application/json': { schema: resolver(z.array(WvWRankSchema)) } },
          description: 'Array of WvW rank objects',
        },
      },
    }),
    async (c) => {
      const ranks = await getWvWRank('all', c.env);
      return cachedJson(c, CACHE_TTL.patch.http, ranks, { tags: [STATIC_CACHE_TAG] });
    },
  )
  .get(
    '/:id',
    describeRoute({
      summary: 'Get WvW rank by ID',
      description:
        'Returns a single WvW rank by ID. Proxied from [GW2 API v2/wvw/ranks](https://wiki.guildwars2.com/wiki/API:2/wvw/ranks).',
      tags: ['GW2 WvW Reference'],
      responses: {
        200: {
          content: { 'application/json': { schema: resolver(WvWRankSchema) } },
          description: 'WvW rank object',
        },
        404: { description: 'Not found' },
      },
    }),
    validator('param', z.object({ id: z.coerce.number().int().positive() })),
    async (c) => {
      const id = c.req.param('id');
      const ranks = await getWvWRank(Number(id), c.env);
      const [rank] = ranks;
      if (!rank) {
        const payload: ErrorPayload = {
          message: 'WvW Rank Not Found',
          statusCode: 404,
          url: new URL(c.req.url).pathname,
          service: 'service-api/wvw/ranks',
        };
        return c.json(payload, 404);
      }
      return cachedJson(c, CACHE_TTL.patch.http, rank, { tags: [STATIC_CACHE_TAG] });
    },
  );
