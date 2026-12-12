/// <reference types="vite/client" />

/** The Worker's bindings, as generated into .cloudflare/types from cloudflare.config.ts. */
type CloudflareEnv = Cloudflare.Env;

/** Build stamps injected at build time by `define` in vite.config.ts. */
interface ImportMetaEnv {
  readonly VITE_BUILD_HASH: string;
  readonly VITE_BUILD_TIMESTAMP: string;
}
