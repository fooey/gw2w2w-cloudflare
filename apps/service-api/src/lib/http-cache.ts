import type { Context, TypedResponse } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

/**
 * Cache-Tag attached to GW2 patch-cycle endpoints (colors, emblem layers, guild upgrades,
 * WvW abilities/objectives/ranks/upgrades). Purged via `ctx.cache.purge({ tags })` when
 * `buildWatcher` detects a new GW2 build ID.
 */
export const STATIC_CACHE_TAG = 'gw2-static';

export interface CacheHeaderOptions<S extends ContentfulStatusCode = 200> {
  readonly status?: S;
  readonly tags?: readonly string[];
  readonly staleWhileRevalidate?: number;
  readonly staleIfError?: number;
}

export function buildCacheControl(
  ttl: number,
  options: Pick<CacheHeaderOptions, 'staleWhileRevalidate' | 'staleIfError'> = {},
): string {
  const directives = ['public', `max-age=${ttl}`];
  if (options.staleWhileRevalidate !== undefined) {
    directives.push(`stale-while-revalidate=${options.staleWhileRevalidate}`);
  }
  if (options.staleIfError !== undefined) {
    directives.push(`stale-if-error=${options.staleIfError}`);
  }
  return directives.join(', ');
}

export function setCacheHeaders(
  c: Context,
  ttl: number,
  options: Pick<CacheHeaderOptions, 'tags' | 'staleWhileRevalidate' | 'staleIfError'> = {},
): void {
  c.header('Cache-Control', buildCacheControl(ttl, options));
  if (options.tags && options.tags.length > 0) {
    c.header('Cache-Tag', options.tags.join(','));
  }
}

/**
 * Returns a JSON response with explicit HTTP caching headers for Cloudflare's native
 * Workers Cache. Optional `tags` emit a `Cache-Tag` header (consumed and stripped by
 * Cloudflare) for targeted `ctx.cache.purge({ tags })`.
 */
export function cachedJson<T, S extends ContentfulStatusCode = 200>(
  c: Context,
  ttl: number,
  data: T,
  options: CacheHeaderOptions<S> = {},
): TypedResponse<T, S, 'json'> {
  setCacheHeaders(c, ttl, options);
  // 200 is always a valid ContentfulStatusCode; the assertion is only needed to satisfy the generic S.
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  const status = (options.status ?? 200) as S;
  // c.json()'s return type (JSONRespondReturn) isn't structurally assignable to TypedResponse due
  // to a Hono generic-variance quirk (JSONParsed<T> vs T) — c.json(data, status) genuinely
  // produces this shape at runtime.
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  return c.json(data, status) as TypedResponse<T, S, 'json'>;
}
