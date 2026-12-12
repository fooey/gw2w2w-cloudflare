import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    // gw2w2w's dev emblem host is http://127.0.0.1:8787 (src/lib/emblems.ts). Bound to IPv4
    // explicitly because Vite's default 'localhost' can resolve to ::1 only on Windows, and
    // strictPort makes a busy port fail loudly instead of sliding to 8788 — service-api's port.
    host: '127.0.0.1',
    port: 8787,
    strictPort: true,
  },
  // Pinned like the other dev servers (9229 app, 9230 service-api, 9231 here): left on auto, the
  // servers `pnpm dev` starts together race to claim 9229.
  plugins: [cloudflare({ inspectorPort: 9231 })],
});
