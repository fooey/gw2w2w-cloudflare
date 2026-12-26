import { CACHE_TTL } from '@repo/service-api/lib/resources/constants';
import { isEmpty, isNonEmptyString, isPngBuffer } from '@repo/utils';

import { cloudflareContext } from '#lib/cloudflare-context';

import type { Route } from './+types/texture';

const ALLOWED_HOSTNAME = 'render.guildwars2.com';
const ALLOWED_PATH_PREFIX = '/file/';
const R2_KEY_PREFIX = 'textures:';
const UPSTREAM_BASE_URL = `https://${ALLOWED_HOSTNAME}`;

function parseAllowedTexturePath(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== ALLOWED_HOSTNAME) {
    return null;
  }
  const { pathname } = url;
  if (!pathname.startsWith(ALLOWED_PATH_PREFIX)) {
    return null;
  }
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname).toLowerCase();
  } catch {
    return null;
  }
  if (decodedPath.includes('/../') || decodedPath.endsWith('/..') || decodedPath.includes('/./')) {
    return null;
  }
  const canonicalPath = new URL(pathname, UPSTREAM_BASE_URL).pathname;
  if (canonicalPath !== pathname || !canonicalPath.startsWith(ALLOWED_PATH_PREFIX)) {
    return null;
  }
  return canonicalPath;
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const textureUrl = new URL(request.url).searchParams.get('url');
  const safePath = isNonEmptyString(textureUrl) ? parseAllowedTexturePath(textureUrl) : null;

  if (isEmpty(safePath)) {
    return Response.json({ error: 'Invalid url parameter' }, { status: 400 });
  }

  // Build upstream URL from server-controlled base + validated canonical path.
  const safeUrl = new URL(safePath, UPSTREAM_BASE_URL);

  const { env, ctx } = context.get(cloudflareContext);
  const r2Key = R2_KEY_PREFIX + encodeURIComponent(safeUrl.toString());

  // Check R2 cache first (shared with service-emblem); treat empty/corrupt entries as missing.
  const cached = await env.EMBLEM_ASSETS.get(r2Key);
  if (cached) {
    const buf = await cached.arrayBuffer();
    if (isPngBuffer(buf)) {
      return new Response(buf, {
        headers: {
          'Content-Type': 'image/png',
          'Cache-Control': `public, max-age=${CACHE_TTL.immutable.kv}, immutable`,
        },
      });
    }
  }

  // R2 miss — fetch from GW2 CDN and populate cache
  const upstream = await fetch(safeUrl.toString(), { headers: { 'User-Agent': 'gw2w2w.com' } });
  if (!upstream.ok) {
    return Response.json({ error: 'Texture not found' }, { status: 404 });
  }

  const buf = await upstream.arrayBuffer();
  if (!isPngBuffer(buf)) {
    return Response.json({ error: 'Upstream returned invalid PNG texture' }, { status: 502 });
  }

  // Write to R2 without blocking the response. Must go through ctx.waitUntil rather than a floating
  // promise — the runtime may cancel outstanding work once the response returns, so a bare `void`
  // call can lose the write.
  ctx.waitUntil(
    (async () => {
      try {
        // eslint-disable-next-line unicorn/prefer-spread -- buf is an ArrayBuffer, not an array; slice(0) makes a real defensive copy since buf is also used below.
        await env.EMBLEM_ASSETS.put(r2Key, buf.slice(0), {
          customMetadata: {
            expiresAt: Temporal.Now.instant().add({ seconds: CACHE_TTL.immutable.kv }).toString(),
          },
        });
      } catch (writeError) {
        console.warn(`texture proxy write [${r2Key}] failed:`, writeError);
      }
    })(),
  );

  return new Response(buf, {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': `public, max-age=${CACHE_TTL.immutable.kv}, immutable`,
    },
  });
}
