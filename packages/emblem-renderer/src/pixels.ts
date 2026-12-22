// This file does pixel/alpha-channel compositing math, so bitwise operators are intentional here.
/* eslint-disable no-bitwise */
export const IMAGE_DIMENSION = 128;
export type ColorRGB = readonly [number, number, number];
export const DEFAULT_COLOR_RGB: ColorRGB = [255, 0, 0];

export interface DecodedLayer {
  /** Raw RGBA pixels in row-major order, same layout as ImageData.data */
  readonly data: Uint8Array;
  /** Uint32 view over data for fast pixel access */
  readonly u32: Uint32Array;
  readonly width: number;
  readonly height: number;
}

export interface RenderOptions {
  readonly flags?: readonly string[];
  readonly bgRGB: ColorRGB;
  readonly fg1RGB: ColorRGB;
  readonly fg2RGB: ColorRGB;
}

export function getFlipsFromFlags(flags: readonly string[] | undefined): {
  flipBgH: boolean;
  flipBgV: boolean;
  flipFgH: boolean;
  flipFgV: boolean;
} {
  return {
    flipBgH: flags?.includes('FlipBackgroundHorizontal') ?? false,
    flipBgV: flags?.includes('FlipBackgroundVertical') ?? false,
    flipFgH: flags?.includes('FlipForegroundHorizontal') ?? false,
    flipFgV: flags?.includes('FlipForegroundVertical') ?? false,
  };
}

function resolveOutputDimensions(
  bg: DecodedLayer | null,
  fg1: DecodedLayer | null,
  fg2: DecodedLayer | null,
): { width: number; height: number } {
  const ref = bg ?? fg1 ?? fg2;
  const width = ref?.width ?? IMAGE_DIMENSION;
  const height = ref?.height ?? IMAGE_DIMENSION;
  const expectedLen = width * height;

  for (const layer of [bg, fg1, fg2]) {
    if (!layer) continue;
    if (layer.width !== width || layer.height !== height || layer.u32.length !== expectedLen) {
      throw new Error(
        `Layer dimension mismatch: expected ${width}x${height} (${expectedLen} px), got ${layer.width}x${layer.height} (${layer.u32.length} px)`,
      );
    }
  }

  return { width, height };
}

/**
 * Composites up to three decoded emblem layers into a new RGBA pixel buffer.
 *
 * Background layer uses its red channel as an opacity mask for bgRGB.
 * Foreground layers use their alpha channel and are Porter-Duff "over" blended.
 *
 * Passing null for any layer skips it, which allows rendering individual layers
 * as previews (e.g. bg-only, fg1-only, etc.).
 */
export function renderEmblemPixels(
  bg: DecodedLayer | null,
  fg1: DecodedLayer | null,
  fg2: DecodedLayer | null,
  options: RenderOptions,
): DecodedLayer {
  const { bgRGB, fg1RGB, fg2RGB } = options;
  const [bgR, bgG, bgB] = bgRGB;
  const [fg1R, fg1G, fg1B] = fg1RGB;
  const [fg2R, fg2G, fg2B] = fg2RGB;

  const { width, height } = resolveOutputDimensions(bg, fg1, fg2);
  const len = width * height;
  const outData = new Uint8Array(len * 4);
  const outU32 = new Uint32Array(outData.buffer);

  const bgU32 = bg?.u32;
  const fg1U32 = fg1?.u32;
  const fg2U32 = fg2?.u32;

  for (let i = 0; i < len; i++) {
    // Accumulate in premultiplied float space so fg1 → fg2 blends with no intermediate division
    // and dividing by the unrounded final alpha can never overflow 8-bit channels on bit-pack.
    // 1. Background (red channel as alpha mask)
    let a = ((bgU32?.[i] ?? 0) & 0xff) / 255;
    let rP = bgR * a;
    let gP = bgG * a;
    let bP = bgB * a;

    // 2. Foreground 1 (alpha channel, Porter-Duff over)
    const fg1A = ((fg1U32?.[i] ?? 0) >>> 24) / 255;
    if (fg1A > 0) {
      const invA = 1 - fg1A;
      rP = fg1R * fg1A + rP * invA;
      gP = fg1G * fg1A + gP * invA;
      bP = fg1B * fg1A + bP * invA;
      a = fg1A + a * invA;
    }

    // 3. Foreground 2 (alpha channel, Porter-Duff over)
    const fg2A = ((fg2U32?.[i] ?? 0) >>> 24) / 255;
    if (fg2A > 0) {
      const invA = 1 - fg2A;
      rP = fg2R * fg2A + rP * invA;
      gP = fg2G * fg2A + gP * invA;
      bP = fg2B * fg2A + bP * invA;
      a = fg2A + a * invA;
    }

    if (a > 0) {
      const outA = Math.min(255, Math.round(a * 255));
      const r = Math.min(255, Math.round(rP / a));
      const g = Math.min(255, Math.round(gP / a));
      const b = Math.min(255, Math.round(bP / a));
      outU32[i] = (outA << 24) | (b << 16) | (g << 8) | r;
    }
  }

  return { data: outData, u32: outU32, width, height };
}

/**
 * Converts straight-alpha RGBA pixels to premultiplied alpha, in place.
 *
 * Resizing must happen on premultiplied pixels: Photon's resize weights colour channels without
 * regard to alpha, so blending an edge pixel with a transparent (black) neighbour darkens it.
 */
export function premultiplyAlpha(data: Uint8Array): void {
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] ?? 0;
    if (a === 255) continue;
    for (let c = i; c < i + 3; c++) data[c] = Math.round(((data[c] ?? 0) * a) / 255);
  }
}

/** Converts premultiplied RGBA pixels back to straight alpha, in place. */
export function unpremultiplyAlpha(data: Uint8Array): void {
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] ?? 0;
    if (a === 255) continue;
    for (let c = i; c < i + 3; c++) {
      // Resampling filters with negative lobes (CatmullRom) can overshoot colour past alpha; clamp.
      data[c] = a === 0 ? 0 : Math.min(255, Math.round(((data[c] ?? 0) * 255) / a));
    }
  }
}
