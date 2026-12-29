import type { ServerBuild } from 'react-router';
import { createRequestHandler, RouterContextProvider } from 'react-router';

import { cloudflareContext } from '#lib/cloudflare-context';

const requestHandler = createRequestHandler(
  // eslint-disable-next-line typescript/no-unsafe-type-assertion -- the virtual module types `basename` as `string | undefined`, which trips exactOptionalPropertyTypes against ServerBuild's `string`.
  async () => (await import('virtual:react-router/server-build')) as unknown as ServerBuild,
  import.meta.env.MODE,
);

// Common automated vulnerability/CMS probes and dotfiles that never exist in this app.
// Checked only outside `/guilds/` and `/guild/` so an unusual GW2 guild name can't be caught.
const KNOWN_API_PATHS = new Set(['/api/texture', '/api/version']);
const PROBE_PATH_RE =
  /(?:^|\/)\.|^\/(?:wp-(?:admin|content|includes|login|json)\b|xmlrpc\.php$|phpmyadmin\b|cgi-bin\/)/iu;
const PROBE_EXT_RE = /\.(?:php\d?|phtml|asp|aspx|jsp|cgi|env|ini|sql|bak|old|orig|swp|log|xml|js|json)$/iu;

function decodePathname(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

function shouldFastReject404(pathname: string): boolean {
  if (pathname.startsWith('/assets/')) return true;
  const normalized = decodePathname(pathname);
  const lower = normalized.toLowerCase();
  if (lower.startsWith('/guilds/') || lower.startsWith('/guild/')) return false;
  if (lower.startsWith('/api/') && !KNOWN_API_PATHS.has(lower.replace(/\/+$/u, ''))) return true;
  return PROBE_PATH_RE.test(normalized) || PROBE_EXT_RE.test(normalized);
}

export default {
  async fetch(request, env, ctx) {
    // Static assets are served before the Worker runs, so an /assets/ request only gets here when
    // the file doesn't exist (e.g. a tab open from a previous deploy). Similarly, automated probes
    // like /wp-login.php or /.env never match any route. Answer 404 directly before invoking React
    // Router to avoid burning SSR CPU on requests that can never succeed.
    if (shouldFastReject404(new URL(request.url).pathname)) {
      return new Response('Not found', { status: 404 });
    }

    const context = new RouterContextProvider();
    context.set(cloudflareContext, { env, ctx });

    const response = await requestHandler(request, context);
    return response;
  },
} satisfies ExportedHandler<CloudflareEnv>;
