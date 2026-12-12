import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    // gw2w2w's dev API client and the dev:seed script call port 8788. Bound to IPv4 explicitly
    // because Vite's default 'localhost' can resolve to ::1 only on Windows, and strictPort makes a
    // busy port fail loudly instead of sliding onto another service's port.
    host: '127.0.0.1',
    port: 8788,
    strictPort: true,
  },
  // Pinned like the other dev servers (9229 app, 9230 here, 9231 service-emblem): left on auto, the
  // servers `pnpm dev` starts together race to claim 9229.
  plugins: [cloudflare({ inspectorPort: 9230 })],
});
