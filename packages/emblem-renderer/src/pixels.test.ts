// This file tests pixel/alpha-channel compositing math, so bitwise operators are intentional here.
/* eslint-disable no-bitwise */
import { describe, expect, it } from 'vitest';

import type { DecodedLayer } from './pixels';
import { getFlipsFromFlags, IMAGE_DIMENSION, premultiplyAlpha, renderEmblemPixels, unpremultiplyAlpha } from './pixels';

function singlePixel(rgba: readonly [number, number, number, number]): DecodedLayer {
  const data = new Uint8Array(rgba);
  return { data, u32: new Uint32Array(data.buffer), width: 1, height: 1 };
}

function expectDefined<T>(value: T | undefined): T {
  expect(value).toBeDefined();

  if (value === undefined) throw new Error('Expected value to be defined');
  return value;
}

describe('IMAGE_DIMENSION', () => {
  it('is 128', () => {
    expect(IMAGE_DIMENSION).toBe(128);
  });
});

describe('getFlipsFromFlags', () => {
  it('returns all false with no flags', () => {
    // eslint-disable-next-line unicorn/no-useless-undefined -- getFlipsFromFlags's parameter is required, not optional.
    expect(getFlipsFromFlags(undefined)).toStrictEqual({
      flipBgH: false,
      flipBgV: false,
      flipFgH: false,
      flipFgV: false,
    });
  });

  it('returns all false with empty flags array', () => {
    expect(getFlipsFromFlags([])).toStrictEqual({
      flipBgH: false,
      flipBgV: false,
      flipFgH: false,
      flipFgV: false,
    });
  });

  it('sets the correct flip booleans', () => {
    expect(getFlipsFromFlags(['FlipBackgroundHorizontal', 'FlipForegroundVertical'])).toStrictEqual({
      flipBgH: true,
      flipBgV: false,
      flipFgH: false,
      flipFgV: true,
    });
  });

  it('handles all four flags', () => {
    expect(
      getFlipsFromFlags([
        'FlipBackgroundHorizontal',
        'FlipBackgroundVertical',
        'FlipForegroundHorizontal',
        'FlipForegroundVertical',
      ]),
    ).toStrictEqual({ flipBgH: true, flipBgV: true, flipFgH: true, flipFgV: true });
  });
});

describe('renderEmblemPixels', () => {
  it('returns an IMAGE_DIMENSION x IMAGE_DIMENSION transparent buffer when all layers are null', () => {
    const result = renderEmblemPixels(null, null, null, {
      bgRGB: [255, 0, 0],
      fg1RGB: [0, 255, 0],
      fg2RGB: [0, 0, 255],
    });

    expect(result.width).toBe(IMAGE_DIMENSION);
    expect(result.height).toBe(IMAGE_DIMENSION);
    expect(result.data).toHaveLength(IMAGE_DIMENSION * IMAGE_DIMENSION * 4);
    // All pixels should be transparent (no background layer)
    expect(result.u32.every((px) => px === 0)).toBe(true);
  });

  it('applies background color via red-channel mask', () => {
    const size = IMAGE_DIMENSION * IMAGE_DIMENSION;
    const data = new Uint8Array(size * 4);
    // Set every pixel's red channel (the mask) to 255 — fully opaque
    for (let i = 0; i < size; i++) data[i * 4] = 255;
    const u32 = new Uint32Array(data.buffer);
    const bg = { data, u32, width: IMAGE_DIMENSION, height: IMAGE_DIMENSION };

    const result = renderEmblemPixels(bg, null, null, {
      bgRGB: [0, 128, 255],
      fg1RGB: [0, 0, 0],
      fg2RGB: [0, 0, 0],
    });

    // With mask = 255, the output pixel should carry bgRGB values
    // RGBA layout in u32 (little-endian): a<<24 | b<<16 | g<<8 | r
    const pixel = expectDefined(result.u32[0]);
    const r = pixel & 0xff;
    const g = (pixel >> 8) & 0xff;
    const b = (pixel >> 16) & 0xff;

    expect(r).toBe(0);
    expect(g).toBe(128);
    expect(b).toBe(255);
  });

  it('composites semi-transparent overlapping layers without overflowing 8-bit channels', () => {
    const red128 = renderEmblemPixels(singlePixel([128, 0, 0, 255]), singlePixel([0, 0, 0, 128]), null, {
      bgRGB: [255, 0, 0],
      fg1RGB: [255, 0, 0],
      fg2RGB: [0, 0, 0],
    });

    expect([...red128.data]).toStrictEqual([255, 0, 0, 192]);

    const whiteLow = renderEmblemPixels(singlePixel([2, 0, 0, 255]), singlePixel([0, 0, 0, 1]), null, {
      bgRGB: [255, 255, 255],
      fg1RGB: [255, 255, 255],
      fg2RGB: [0, 0, 0],
    });

    expect([...whiteLow.data]).toStrictEqual([255, 255, 255, 3]);

    // Exhaustively verify all 254x254 semi-transparent (bgA, fg1A) combinations stay [255, 0, 0].
    const count = 254 * 254;
    const bgData = new Uint8Array(count * 4);
    const fg1Data = new Uint8Array(count * 4);
    let idx = 0;
    for (let bgA = 1; bgA < 255; bgA++) {
      for (let fgA = 1; fgA < 255; fgA++) {
        bgData[idx] = bgA;
        bgData[idx + 3] = 255;
        fg1Data[idx + 3] = fgA;
        idx += 4;
      }
    }
    const result = renderEmblemPixels(
      { data: bgData, u32: new Uint32Array(bgData.buffer), width: 254, height: 254 },
      { data: fg1Data, u32: new Uint32Array(fg1Data.buffer), width: 254, height: 254 },
      null,
      { bgRGB: [255, 0, 0], fg1RGB: [255, 0, 0], fg2RGB: [0, 0, 0] },
    );

    expect(result.u32.every((px) => (px & 0x00_ff_ff_ff) === 0xff)).toBe(true);
  });

  it('blends three semi-transparent layers cleanly in premultiplied space', () => {
    // Each layer has a = 128/255 (~0.502): outA = (1 - (127/255)^3) * 255 = 223.5 -> 223.
    // Normalized channel weights: R ~1/7 (36), G ~2/7 (73), B ~4/7 (146).
    const result = renderEmblemPixels(
      singlePixel([128, 0, 0, 255]),
      singlePixel([0, 0, 0, 128]),
      singlePixel([0, 0, 0, 128]),
      { bgRGB: [255, 0, 0], fg1RGB: [0, 255, 0], fg2RGB: [0, 0, 255] },
    );

    expect([...result.data]).toStrictEqual([36, 73, 146, 223]);
  });

  it('uses foreground dimensions when background is null', () => {
    // 2x2 foreground with only bottom-right pixel opaque
    const fgData = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255]);
    const fg1: DecodedLayer = { data: fgData, u32: new Uint32Array(fgData.buffer), width: 2, height: 2 };
    const result = renderEmblemPixels(null, fg1, null, {
      bgRGB: [0, 0, 0],
      fg1RGB: [10, 20, 30],
      fg2RGB: [0, 0, 0],
    });

    expect(result.width).toBe(2);
    expect(result.height).toBe(2);
    expect([...result.data]).toStrictEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 10, 20, 30, 255]);
  });

  it('throws when layer dimensions do not match', () => {
    const bgData = new Uint8Array(2 * 2 * 4);
    const bg: DecodedLayer = { data: bgData, u32: new Uint32Array(bgData.buffer), width: 2, height: 2 };
    const fg1 = singlePixel([0, 0, 0, 255]);

    expect(() =>
      renderEmblemPixels(bg, fg1, null, {
        bgRGB: [10, 20, 30],
        fg1RGB: [100, 110, 120],
        fg2RGB: [200, 210, 220],
      }),
    ).toThrow('Layer dimension mismatch: expected 2x2 (4 px), got 1x1 (1 px)');
  });

  it('throws when a layer pixel buffer length does not match its declared dimensions', () => {
    const truncatedData = new Uint8Array(4);
    const badLayer: DecodedLayer = {
      data: truncatedData,
      u32: new Uint32Array(truncatedData.buffer),
      width: 2,
      height: 2,
    };

    expect(() =>
      renderEmblemPixels(badLayer, null, null, {
        bgRGB: [10, 20, 30],
        fg1RGB: [0, 0, 0],
        fg2RGB: [0, 0, 0],
      }),
    ).toThrow('Layer dimension mismatch: expected 2x2 (4 px), got 2x2 (1 px)');
  });

  it('throws when a layer has zero or non-integer dimensions', () => {
    const emptyData = new Uint8Array(0);
    const zeroLayer: DecodedLayer = { data: emptyData, u32: new Uint32Array(0), width: 0, height: 0 };
    const fractionalLayer: DecodedLayer = { data: emptyData, u32: new Uint32Array(0), width: 1.5, height: 2 };

    expect(() =>
      renderEmblemPixels(zeroLayer, null, null, {
        bgRGB: [0, 0, 0],
        fg1RGB: [0, 0, 0],
        fg2RGB: [0, 0, 0],
      }),
    ).toThrow('Invalid layer dimensions: 0x0');
    expect(() =>
      renderEmblemPixels(fractionalLayer, null, null, {
        bgRGB: [0, 0, 0],
        fg1RGB: [0, 0, 0],
        fg2RGB: [0, 0, 0],
      }),
    ).toThrow('Invalid layer dimensions: 1.5x2');
  });

  it('applies background and foreground flip flags via coordinate indexing', () => {
    // 2x2 bg mask with distinct alpha markers per corner: TL=10, TR=20, BL=30, BR=40.
    const bgData = new Uint8Array([10, 0, 0, 255, 20, 0, 0, 255, 30, 0, 0, 255, 40, 0, 0, 255]);
    const bg: DecodedLayer = { data: bgData, u32: new Uint32Array(bgData.buffer), width: 2, height: 2 };
    // 2x2 fg1 opaque only at top-left (0,0).
    const fgData = new Uint8Array([0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const fg1: DecodedLayer = { data: fgData, u32: new Uint32Array(fgData.buffer), width: 2, height: 2 };

    const flipH = renderEmblemPixels(bg, null, null, {
      flags: ['FlipBackgroundHorizontal'],
      bgRGB: [1, 2, 3],
      fg1RGB: [0, 0, 0],
      fg2RGB: [0, 0, 0],
    });
    const flipV = renderEmblemPixels(bg, null, null, {
      flags: ['FlipBackgroundVertical'],
      bgRGB: [1, 2, 3],
      fg1RGB: [0, 0, 0],
      fg2RGB: [0, 0, 0],
    });
    const flipFgBoth = renderEmblemPixels(null, fg1, null, {
      flags: ['FlipForegroundHorizontal', 'FlipForegroundVertical'],
      bgRGB: [0, 0, 0],
      fg1RGB: [9, 8, 7],
      fg2RGB: [0, 0, 0],
    });

    expect([flipH.data[3], flipH.data[7], flipH.data[11], flipH.data[15]]).toStrictEqual([20, 10, 40, 30]);
    expect([flipV.data[3], flipV.data[7], flipV.data[11], flipV.data[15]]).toStrictEqual([30, 40, 10, 20]);
    // Top-left fg1 rotated 180 degrees lands at bottom-right (pixel index 3, byte offset 12).
    expect([...flipFgBoth.data]).toStrictEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 9, 8, 7, 255]);
  });
});

describe('premultiplyAlpha', () => {
  it('scales colour by alpha, leaving opaque pixels unchanged and zeroing transparent ones', () => {
    const data = new Uint8Array([200, 100, 50, 255, 200, 100, 50, 128, 200, 100, 50, 0]);
    premultiplyAlpha(data);

    expect([...data]).toStrictEqual([200, 100, 50, 255, 100, 50, 25, 128, 0, 0, 0, 0]);
  });
});

describe('unpremultiplyAlpha', () => {
  it('divides colour by alpha, leaving opaque pixels unchanged and zeroing transparent ones', () => {
    const data = new Uint8Array([200, 100, 50, 255, 100, 50, 25, 128, 9, 9, 9, 0]);
    unpremultiplyAlpha(data);

    expect([...data]).toStrictEqual([200, 100, 50, 255, 199, 100, 50, 128, 0, 0, 0, 0]);
  });

  it('clamps colour that a resampling overshoot pushed past alpha', () => {
    const data = new Uint8Array([200, 0, 0, 100]);
    unpremultiplyAlpha(data);

    expect([...data]).toStrictEqual([255, 0, 0, 100]);
  });
});
