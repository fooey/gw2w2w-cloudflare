# emblem-renderer — Agent Instructions

Rules specific to `packages/emblem-renderer`. The root [AGENTS.md](../../AGENTS.md) covers monorepo-wide conventions.

## Platform Independence

- `pixels.ts` must have **zero dependencies** — no Photon, no Cloudflare APIs, no DOM
- It operates on raw `Uint8Array` / `Uint32Array` pixel buffers so it runs identically in Workers, browsers, and Vitest
- Platform-specific code belongs in `server.ts` (Photon WASM decoding, resizing, WebP encoding) or `browser.ts` (`DecompressionStream` PNG decoding), not `pixels.ts`

## Compositing Rules

- **Background:** uses the **red channel** as a color mask — multiply the guild color by the red value
- **Foreground:** uses the **alpha channel** — apply guild color weighted by alpha
- **Flip during composite** — horizontal/vertical flip flags are applied via coordinate indexing inside `renderEmblemPixels`, keeping decoded layers flip-independent
- **Resize after composite** — never resize individual layers; resize the final composited image
- **Resize on premultiplied alpha** — Photon's `resize` weights colour without regard to alpha, so a straight-alpha resize blends the black of fully transparent pixels into the emblem's edges. `encodeEmblemWebp` premultiplies before resizing and unpremultiplies after; keep any new resize path doing the same
- Compositing uses a single-pass Porter-Duff "over" blend — do not split into multiple passes

## Image Dimensions

- Source textures are always 128×128 (`IMAGE_DIMENSION = 128`)
- Valid output sizes are defined in `EMBLEM_SIZES` (16 to 1024) — do not add arbitrary sizes
