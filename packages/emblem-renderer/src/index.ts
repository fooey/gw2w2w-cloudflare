// This file does pixel buffer/layer math, so bitwise operators are intentional here.
/* eslint-disable no-bitwise */
import { fliph, flipv, PhotonImage, resize, SamplingFilter } from '@cf-wasm/photon';

import type { Color, Guild } from '@repo/service-api/types';

import type { ColorRGB, DecodedLayer, RenderOptions } from './pixels';
import type { EmblemSize } from './sizes';
import { getFlipsFromFlags, IMAGE_DIMENSION, renderEmblemPixels } from './pixels';

export type { DecodedLayer, RenderOptions } from './pixels';
export { type ColorRGB, renderEmblemPixels } from './pixels';
export { DEFAULT_EMBLEM_SIZE, EMBLEM_SIZES, isEmblemSize, type EmblemSize } from './sizes';

// Tuples are matched by the branch immediately below (not the generic object branch),
// since homomorphic mapped types (`[K in keyof T]`) preserve tuple arity while the
// array-inference branch (`readonly (infer U)[]`) would collapse them into `T[]`.
type DeepReadonly<T> = T extends readonly [unknown, ...unknown[]]
  ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
  : T extends readonly (infer U)[]
    ? readonly DeepReadonly<U>[]
    : T extends object
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T;

/**
 * Encodes a composited emblem as WebP at `size`, resizing first if needed. Frees the resized
 * copy it makes; the caller still owns `image` and must free it.
 */
export function encodeEmblemWebp(image: Readonly<PhotonImage>, size: EmblemSize): Uint8Array {
  if (size === IMAGE_DIMENSION) return image.get_bytes_webp();
  using resized = resize(image, size, size, SamplingFilter.CatmullRom);
  return resized.get_bytes_webp();
}

/**
 * Renders a guild emblem at IMAGE_DIMENSION. The returned image lives in WASM memory, which
 * the JS garbage collector can't see: the caller owns it and must free it (e.g. with `using`).
 */
export function renderEmblem(
  emblem: DeepReadonly<Guild['emblem']>,
  colors: DeepReadonly<Color[]>,
  bgBuf: ArrayBuffer | null,
  fgBuf1: ArrayBuffer | null,
  fgBuf2: ArrayBuffer | null,
): PhotonImage {
  if (!emblem) {
    throw new Error('NoEmblemData');
  }

  const colorMap = new Map<number, ColorRGB>(colors.map((c) => [c.id, c.cloth.rgb] as [number, ColorRGB]));

  const bgRGB = colorMap.get(emblem.background.colors[0] ?? -1) ?? [255, 0, 0];
  const fg1RGB = colorMap.get(emblem.foreground.colors[0] ?? -1) ?? [255, 0, 0];
  const fg2RGB = colorMap.get(emblem.foreground.colors[1] ?? -1) ?? [255, 0, 0];

  return renderEmblemLayers(bgBuf, fgBuf1, fgBuf2, {
    flags: emblem.flags,
    bgRGB,
    fg1RGB,
    fg2RGB,
  });
}

function decodeAndOrientLayer(buf: ArrayBuffer | null, h: boolean, v: boolean): DecodedLayer | null {
  if (!buf) return null;
  using img = PhotonImage.new_from_byteslice(new Uint8Array(buf));
  const rotate180 = h && v;
  if (!rotate180) {
    if (h) fliph(img);
    if (v) flipv(img);
  }
  // get_raw_pixels returns a JS-owned copy, so `data` stays valid after img is freed on return.
  const data = img.get_raw_pixels();
  const u32 = new Uint32Array(data.buffer, data.byteOffset, data.length >> 2);
  if (rotate180) u32.reverse();
  return { data, u32, width: img.get_width(), height: img.get_height() };
}

/**
 * Server-side entry point: decodes PNG buffers via Photon WASM, composites layers,
 * and returns a PhotonImage ready for WebP encoding. The caller owns the returned
 * image and must free it; the decoded layer images are freed here.
 */
export function renderEmblemLayers(
  bgBuf: ArrayBuffer | null,
  fgBuf1: ArrayBuffer | null,
  fgBuf2: ArrayBuffer | null,
  options: RenderOptions,
): PhotonImage {
  const { flags } = options;
  const { flipBgH, flipBgV, flipFgH, flipFgV } = getFlipsFromFlags(flags);

  const bgLayer =
    decodeAndOrientLayer(bgBuf, flipBgH, flipBgV) ??
    ((): DecodedLayer => {
      const data = new Uint8Array(IMAGE_DIMENSION * IMAGE_DIMENSION * 4);
      const u32 = new Uint32Array(data.buffer);
      return { data, u32, width: IMAGE_DIMENSION, height: IMAGE_DIMENSION };
    })();

  const result = renderEmblemPixels(
    bgLayer,
    decodeAndOrientLayer(fgBuf1, flipFgH, flipFgV),
    decodeAndOrientLayer(fgBuf2, flipFgH, flipFgV),
    options,
  );

  return new PhotonImage(result.data, result.width, result.height);
}
