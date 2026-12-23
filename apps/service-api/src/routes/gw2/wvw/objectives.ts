import { Hono } from 'hono';
import { describeRoute, validator, resolver } from 'hono-openapi';
import { z } from 'zod';

import type { CloudflareEnv, ErrorPayload } from '#index';
import { cachedJson, STATIC_CACHE_TAG } from '#lib/http-cache';
import { CACHE_TTL } from '#lib/resources/constants';
import { WvWObjectiveSchema, getWvWObjective } from '#lib/resources/wvw/objectives';

export const apiWvwObjectivesRoute = new Hono<{ Bindings: CloudflareEnv }>()
  .get(
    '/',
    describeRoute({
      summary: 'List all WvW objectives',
      description:
        'Returns all WvW objective definitions (camps, towers, keeps, castles). Proxied from [GW2 API v2/wvw/objectives](https://wiki.guildwars2.com/wiki/API:2/wvw/objectives).',
      tags: ['GW2 WvW Reference'],
      responses: {
        200: {
          content: { 'application/json': { schema: resolver(z.array(WvWObjectiveSchema)) } },
          description: 'Array of WvW objective objects',
        },
      },
    }),
    async (c) => {
      const objectives = await getWvWObjective('all', c.env);

      return cachedJson(c, CACHE_TTL.patch.http, objectives, { tags: [STATIC_CACHE_TAG] });
    },
  )
  .get(
    '/:id',
    describeRoute({
      summary: 'Get WvW objective by ID',
      description:
        'Returns a single WvW objective by ID. Proxied from [GW2 API v2/wvw/objectives](https://wiki.guildwars2.com/wiki/API:2/wvw/objectives).',
      tags: ['GW2 WvW Reference'],
      responses: {
        200: {
          content: { 'application/json': { schema: resolver(WvWObjectiveSchema) } },
          description: 'WvW objective object',
        },
        404: { description: 'Not found' },
      },
    }),
    validator('param', z.object({ id: z.string() })),
    async (c) => {
      const id = c.req.param('id');
      const objectives = await getWvWObjective(id, c.env);
      const [objective] = objectives;
      if (!objective) {
        const payload: ErrorPayload = {
          message: 'WvW Objective Not Found',
          statusCode: 404,
          url: new URL(c.req.url).pathname,
          service: 'service-api/wvw/objectives',
        };
        return c.json(payload, 404);
      }
      return cachedJson(c, CACHE_TTL.patch.http, objective, { tags: [STATIC_CACHE_TAG] });
    },
  );
