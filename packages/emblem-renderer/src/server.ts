// This file does pixel buffer/layer math, so bitwise operators are intentional here.
/* eslint-disable no-bitwise */
import { PhotonImage, resize, SamplingFilter } from '@cf-wasm/photon';

import type { Color } from '@repo/service-api/types';

import type { ColorRGB, DecodedLayer, RenderOptions } from './pixels';
import type { EmblemSize } from './sizes';
import { DEFAULT_COLOR_RGB, IMAGE_DIMENSION, premultiplyAlpha, renderEmblemPixels, unpremultiplyAlpha } from './pixels';

/** Guild emblem or partial custom emblem where individual color slots may be omitted. */
export interface RenderableEmblem {
  readonly background: {
    readonly id: number;
    readonly colors: readonly (number | undefined)[];
  };
  readonly foreground: {
    readonly id: number;
    readonly colors: readonly (number | undefined)[];
  };
  readonly flags: readonly string[];
}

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
 * Resizes `pixels` on premultiplied alpha (mutating `pixels` in place) and returns straight-alpha
 * RGBA bytes. Kept in its own function so the temporary WASM images (`premultiplied`, `resized`)
 * are freed before the caller allocates the output image and encodes WebP.
 */
function resizePremultipliedPixels(pixels: Uint8Array, width: number, height: number, size: EmblemSize): Uint8Array {
  premultiplyAlpha(pixels);
  using premultiplied = new PhotonImage(pixels, width, height);
  using resized = resize(premultiplied, size, size, SamplingFilter.CatmullRom);
  const resizedPixels = resized.get_raw_pixels();
  unpremultiplyAlpha(resizedPixels);
  return resizedPixels;
}

/**
 * Encodes a composited emblem layer as WebP at `size`, resizing first if needed. The resize runs
 * on premultiplied alpha so partly transparent edges keep their colour (see premultiplyAlpha).
 * All temporary WASM images are created and freed here; `layer.data` is not mutated.
 */
export function encodeEmblemWebp(layer: Readonly<DecodedLayer>, size: EmblemSize): Uint8Array {
  if (!Number.isInteger(layer.width) || !Number.isInteger(layer.height) || layer.width <= 0 || layer.height <= 0) {
    throw new Error(`Invalid layer dimensions: ${layer.width}x${layer.height}`);
  }
  const expectedBytes = layer.width * layer.height * 4;
  if (layer.data.length !== expectedBytes) {
    throw new Error(`Invalid layer buffer length: expected ${expectedBytes}, got ${layer.data.length}`);
  }

  if (layer.width === size && layer.height === size) {
    using image = new PhotonImage(layer.data, layer.width, layer.height);
    return image.get_bytes_webp();
  }

  const resizedPixels = resizePremultipliedPixels(new Uint8Array(layer.data), layer.width, layer.height, size);
  using output = new PhotonImage(resizedPixels, size, size);
  return output.get_bytes_webp();
}

/**
 * Resizes an emblem that encodeEmblemWebp already encoded at IMAGE_DIMENSION. Photon's WebP is
 * lossless, so this gives the same bytes as resizing the original render, without re-fetching
 * or re-compositing anything.
 */
export function resizeEmblemWebp(webp: Uint8Array, size: EmblemSize): Uint8Array {
  if (size === IMAGE_DIMENSION) return webp;
  using image = PhotonImage.new_from_byteslice(webp);
  const resizedPixels = resizePremultipliedPixels(image.get_raw_pixels(), image.get_width(), image.get_height(), size);
  using output = new PhotonImage(resizedPixels, size, size);
  return output.get_bytes_webp();
}

/**
 * Renders a guild emblem at IMAGE_DIMENSION into a plain JS DecodedLayer.
 * All intermediate WASM layer images are freed before returning.
 */
export function renderEmblem(
  emblem: RenderableEmblem | undefined,
  colors: DeepReadonly<Color[]>,
  bgBuf: ArrayBuffer | null,
  fgBuf1: ArrayBuffer | null,
  fgBuf2: ArrayBuffer | null,
): DecodedLayer {
  if (!emblem) {
    throw new Error('NoEmblemData');
  }

  const colorMap = new Map<number, ColorRGB>(colors.map((c) => [c.id, c.cloth.rgb] as [number, ColorRGB]));

  const bgRGB = colorMap.get(emblem.background.colors[0] ?? -1) ?? DEFAULT_COLOR_RGB;
  const fg1RGB = colorMap.get(emblem.foreground.colors[0] ?? -1) ?? DEFAULT_COLOR_RGB;
  const fg2RGB = colorMap.get(emblem.foreground.colors[1] ?? -1) ?? DEFAULT_COLOR_RGB;

  return renderEmblemLayers(bgBuf, fgBuf1, fgBuf2, {
    flags: emblem.flags,
    bgRGB,
    fg1RGB,
    fg2RGB,
  });
}

function decodeLayer(buf: ArrayBuffer | null): DecodedLayer | null {
  if (!buf) return null;
  using img = PhotonImage.new_from_byteslice(new Uint8Array(buf));
  // get_raw_pixels returns a JS-owned copy, so `data` stays valid after img is freed on return.
  const data = img.get_raw_pixels();
  const u32 = new Uint32Array(data.buffer, data.byteOffset, data.length >> 2);
  return { data, u32, width: img.get_width(), height: img.get_height() };
}

/**
 * Server-side entry point: decodes PNG buffers via Photon WASM, composites layers,
 * and returns a plain JS DecodedLayer ready for encodeEmblemWebp. All decoded WASM
 * layer images are freed here.
 */
export function renderEmblemLayers(
  bgBuf: ArrayBuffer | null,
  fgBuf1: ArrayBuffer | null,
  fgBuf2: ArrayBuffer | null,
  options: RenderOptions,
): DecodedLayer {
  return renderEmblemPixels(decodeLayer(bgBuf), decodeLayer(fgBuf1), decodeLayer(fgBuf2), options);
}
