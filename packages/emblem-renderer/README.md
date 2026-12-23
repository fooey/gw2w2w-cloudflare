# emblem-renderer

Platform-independent Guild Wars 2 emblem compositing engine. Takes raw layer textures and color specs, produces a composited emblem image.

Used by both `service-emblem` (server-side WASM) and `gw2w2w` (browser pure-JS PNG decode + `<canvas>`).

## Exports

| Export      | Description                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| `./server`  | `renderEmblem`, `renderEmblemLayers`, `encodeEmblemWebp`, `resizeEmblemWebp`, `RenderableEmblem` (WASM) |
| `./browser` | `decodeLayer` — pure-JS `fast-png` 8-bit RGBA PNG decoder (zero WASM)                                   |
| `./pixels`  | `renderEmblemPixels`, `getFlipsFromFlags`, `DEFAULT_COLOR_RGB` — pure pixel math, zero platform deps    |
| `./sizes`   | `EMBLEM_SIZES`, `DEFAULT_EMBLEM_SIZE` (128), `EmblemSize` type                                          |

`./pixels` also exports `premultiplyAlpha` / `unpremultiplyAlpha`, which `encodeEmblemWebp` wraps around Photon's resize.

## How It Works

1. **Decode** background and foreground layer textures into RGBA pixel arrays
2. **Colorize & composite** — background uses red channel as a color mask, foreground uses alpha channel, and flip flags (`FlipBackgroundHorizontal`, etc.) are applied via coordinate indexing during the single-pass premultiplied-float Porter-Duff "over" blend in `renderEmblemPixels`
3. **Resize** (server-side) to the requested output size (16–1024px) on premultiplied alpha

The `pixels.ts` module is intentionally dependency-free — it operates on raw `Uint8Array` / `Uint32Array` buffers so it works identically in Workers, browsers, and tests.

## Testing

```sh
pnpm test
```

Tests cover flag parsing, transparency handling, and red-channel mask application.
