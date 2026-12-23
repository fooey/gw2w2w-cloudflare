import { PhotonImage } from '@cf-wasm/photon';
import { describe, expect, it, vi } from 'vitest';

import type { Color, Guild } from '@repo/service-api/types';

import type { ColorRGB, DecodedLayer } from './pixels';
import { IMAGE_DIMENSION } from './pixels';
import { encodeEmblemWebp, renderEmblem, renderEmblemLayers, resizeEmblemWebp } from './server';

function expectDefined<T>(value: T | undefined): T {
  expect(value).toBeDefined();

  if (value === undefined) throw new Error('Expected value to be defined');
  return value;
}

/** Encodes raw RGBA pixels as a real in-memory PNG, the same byte format decodeAndOrientLayer receives from R2. */
function pngBufferFromPixels(data: Uint8Array, width: number, height: number): ArrayBuffer {
  const encoded = new PhotonImage(data, width, height).get_bytes();
  return new Uint8Array(encoded).buffer;
}

function readPixel(raw: Uint8Array, width: number, x: number, y: number): ColorRGB {
  const i = (y * width + x) * 4;
  return [expectDefined(raw[i]), expectDefined(raw[i + 1]), expectDefined(raw[i + 2])];
}

function readAlpha(raw: Uint8Array, width: number, x: number, y: number): number {
  return expectDefined(raw[(y * width + x) * 4 + 3]);
}

function isPartlyTransparent(alpha: number): boolean {
  return alpha > 0 && alpha < 255;
}

function makeColor(id: number, rgb: ColorRGB): Color {
  const [r, g, b] = rgb;
  const material: Color['cloth'] = { brightness: 0, contrast: 0, hue: 0, saturation: 0, lightness: 0, rgb: [r, g, b] };
  return {
    id,
    name: `color-${id}`,
    base_rgb: [r, g, b],
    cloth: material,
    leather: material,
    metal: material,
    categories: [],
  };
}

/** 2x2 background layer; only the red channel (mask) matters, set here to distinct nonzero marker values per corner. */
function makeBgMaskBuffer(topLeft: number, topRight: number, bottomLeft: number, bottomRight: number): ArrayBuffer {
  const data = new Uint8Array([topLeft, 0, 0, 255, topRight, 0, 0, 255, bottomLeft, 0, 0, 255, bottomRight, 0, 0, 255]);
  return pngBufferFromPixels(data, 2, 2);
}

function makeLayer(data: Uint8Array, width: number, height: number): DecodedLayer {
  return { data, u32: new Uint32Array(data.buffer, data.byteOffset, data.length / 4), width, height };
}

function makeBlankLayer(): DecodedLayer {
  return makeLayer(new Uint8Array(IMAGE_DIMENSION * IMAGE_DIMENSION * 4), IMAGE_DIMENSION, IMAGE_DIMENSION);
}

function decodedSize(webp: Uint8Array): [number, number] {
  using image = PhotonImage.new_from_byteslice(webp);
  return [image.get_width(), image.get_height()];
}

describe('encodeEmblemWebp', () => {
  it('encodes at IMAGE_DIMENSION without resizing', () => {
    const webp = encodeEmblemWebp(makeBlankLayer(), IMAGE_DIMENSION);

    expect(decodedSize(webp)).toStrictEqual([IMAGE_DIMENSION, IMAGE_DIMENSION]);
  });

  it('resizes to the requested EmblemSize before encoding', () => {
    const webp = encodeEmblemWebp(makeBlankLayer(), 16);

    expect(decodedSize(webp)).toStrictEqual([16, 16]);
  });

  it('skips resizing when the layer already matches a non-128 target size, and resizes non-128 layers to 128', () => {
    const layer16 = makeLayer(new Uint8Array(16 * 16 * 4), 16, 16);
    const dispose = vi.spyOn(PhotonImage.prototype, Symbol.dispose);

    const encoded16 = encodeEmblemWebp(layer16, 16);

    expect(decodedSize(encoded16)).toStrictEqual([16, 16]);
    // 1 PhotonImage for direct encode (no resize) + 1 in decodedSize
    expect(dispose).toHaveBeenCalledTimes(2);

    const encoded128 = encodeEmblemWebp(layer16, 128);

    expect(decodedSize(encoded128)).toStrictEqual([128, 128]);
  });

  it('rejects invalid layer dimensions and mismatched RGBA buffer lengths', () => {
    const empty = new Uint8Array(0);
    const zeroLayer: DecodedLayer = { data: empty, u32: new Uint32Array(0), width: 0, height: 0 };
    const fractionalLayer: DecodedLayer = { data: empty, u32: new Uint32Array(0), width: 1.5, height: 16 };
    const shortDirect: DecodedLayer = { data: new Uint8Array(4), u32: new Uint32Array(1), width: 16, height: 16 };
    const shortResize: DecodedLayer = { data: new Uint8Array(4), u32: new Uint32Array(1), width: 128, height: 128 };

    expect(() => encodeEmblemWebp(zeroLayer, 16)).toThrow('Invalid layer dimensions: 0x0');
    expect(() => encodeEmblemWebp(fractionalLayer, 16)).toThrow('Invalid layer dimensions: 1.5x16');
    expect(() => encodeEmblemWebp(shortDirect, 16)).toThrow('Invalid layer buffer length: expected 1024, got 4');
    expect(() => encodeEmblemWebp(shortResize, 16)).toThrow('Invalid layer buffer length: expected 65536, got 4');
  });

  it("frees every WASM image it creates and does not mutate the caller's layer", () => {
    const data = new Uint8Array(IMAGE_DIMENSION * IMAGE_DIMENSION * 4);
    data.set([200, 100, 50, 128], 0);
    const layer = makeLayer(data, IMAGE_DIMENSION, IMAGE_DIMENSION);
    const dispose = vi.spyOn(PhotonImage.prototype, Symbol.dispose);
    encodeEmblemWebp(layer, 16);

    // premultiplied copy, resized image, unpremultiplied output
    expect(dispose).toHaveBeenCalledTimes(3);
    expect([...layer.data.subarray(0, 4)]).toStrictEqual([200, 100, 50, 128]);
  });

  it.each([48, 512] as const)('keeps full colour on partially transparent edge pixels at %ipx', (size) => {
    // Left half opaque red, right half transparent black (the compositor's empty pixel).
    const data = new Uint8Array(IMAGE_DIMENSION * IMAGE_DIMENSION * 4);
    for (let y = 0; y < IMAGE_DIMENSION; y++) {
      for (let x = 0; x < IMAGE_DIMENSION / 2; x++) data.set([255, 0, 0, 255], (y * IMAGE_DIMENSION + x) * 4);
    }
    const webp = encodeEmblemWebp(makeLayer(data, IMAGE_DIMENSION, IMAGE_DIMENSION), size);
    const raw = PhotonImage.new_from_byteslice(webp).get_raw_pixels();
    const edge = Array.from({ length: size }, (_, x) => x).filter((x) =>
      isPartlyTransparent(readAlpha(raw, size, x, size / 2)),
    );
    const edgeColours = edge.map((x) => readPixel(raw, size, x, size / 2));

    expect(edge).not.toHaveLength(0);
    expect(edgeColours).toStrictEqual(edge.map(() => [255, 0, 0]));
  });
});

describe('resizeEmblemWebp', () => {
  it('returns the input bytes unchanged at IMAGE_DIMENSION without decoding', () => {
    const base = new Uint8Array([1, 2, 3]);
    const decode = vi.spyOn(PhotonImage, 'new_from_byteslice');

    expect(resizeEmblemWebp(base, IMAGE_DIMENSION)).toBe(base);
    expect(decode).not.toHaveBeenCalled();
  });

  it('gives the same bytes as resizing the original render', () => {
    // Varied colour and partial alpha everywhere, so any loss in the WebP round trip would show.
    const data = new Uint8Array(IMAGE_DIMENSION * IMAGE_DIMENSION * 4).map((_, i) => (i * 7) % 256);
    const layer = makeLayer(data, IMAGE_DIMENSION, IMAGE_DIMENSION);
    const base = encodeEmblemWebp(layer, IMAGE_DIMENSION);

    expect(resizeEmblemWebp(base, 48)).toStrictEqual(encodeEmblemWebp(layer, 48));
    expect(resizeEmblemWebp(base, 512)).toStrictEqual(encodeEmblemWebp(layer, 512));
  });
});

describe('renderEmblemLayers', () => {
  it('falls back to a transparent IMAGE_DIMENSION canvas when all layer buffers are null', () => {
    const result = renderEmblemLayers(null, null, null, {
      bgRGB: [1, 2, 3],
      fg1RGB: [0, 0, 0],
      fg2RGB: [0, 0, 0],
    });

    expect(result.width).toBe(IMAGE_DIMENSION);
    expect(result.height).toBe(IMAGE_DIMENSION);
    expect(result.data.every((byte) => byte === 0)).toBe(true);
  });

  it('uses foreground dimensions when background buffer is null', () => {
    const fg1Data = new Uint8Array([0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const fg1Buf = pngBufferFromPixels(fg1Data, 2, 2);

    const result = renderEmblemLayers(null, fg1Buf, null, {
      bgRGB: [0, 0, 0],
      fg1RGB: [10, 20, 30],
      fg2RGB: [0, 0, 0],
    });

    expect(result.width).toBe(2);
    expect(result.height).toBe(2);
    expect(readPixel(result.data, 2, 0, 0)).toStrictEqual([10, 20, 30]);
  });

  it('decodes and composites the background layer with no flip flags', () => {
    const bgBuf = makeBgMaskBuffer(10, 20, 30, 40);
    const result = renderEmblemLayers(bgBuf, null, null, {
      flags: [],
      bgRGB: [0, 128, 255],
      fg1RGB: [0, 0, 0],
      fg2RGB: [0, 0, 0],
    });

    expect(readAlpha(result.data, 2, 0, 0)).toBe(10);
    expect(readAlpha(result.data, 2, 1, 0)).toBe(20);
    expect(readAlpha(result.data, 2, 0, 1)).toBe(30);
    expect(readAlpha(result.data, 2, 1, 1)).toBe(40);
    expect(readPixel(result.data, 2, 0, 0)).toStrictEqual([0, 128, 255]);
  });

  it('applies FlipBackgroundHorizontal before compositing', () => {
    const bgBuf = makeBgMaskBuffer(10, 20, 30, 40);
    const result = renderEmblemLayers(bgBuf, null, null, {
      flags: ['FlipBackgroundHorizontal'],
      bgRGB: [0, 0, 0],
      fg1RGB: [0, 0, 0],
      fg2RGB: [0, 0, 0],
    });

    expect(readAlpha(result.data, 2, 0, 0)).toBe(20);
    expect(readAlpha(result.data, 2, 1, 0)).toBe(10);
    expect(readAlpha(result.data, 2, 0, 1)).toBe(40);
    expect(readAlpha(result.data, 2, 1, 1)).toBe(30);
  });

  it('applies FlipBackgroundVertical before compositing', () => {
    const bgBuf = makeBgMaskBuffer(10, 20, 30, 40);
    const result = renderEmblemLayers(bgBuf, null, null, {
      flags: ['FlipBackgroundVertical'],
      bgRGB: [0, 0, 0],
      fg1RGB: [0, 0, 0],
      fg2RGB: [0, 0, 0],
    });

    expect(readAlpha(result.data, 2, 0, 0)).toBe(30);
    expect(readAlpha(result.data, 2, 1, 0)).toBe(40);
    expect(readAlpha(result.data, 2, 0, 1)).toBe(10);
    expect(readAlpha(result.data, 2, 1, 1)).toBe(20);
  });

  it('applies both background flip flags as a 180-degree rotation', () => {
    const bgBuf = makeBgMaskBuffer(10, 20, 30, 40);
    const result = renderEmblemLayers(bgBuf, null, null, {
      flags: ['FlipBackgroundHorizontal', 'FlipBackgroundVertical'],
      bgRGB: [0, 0, 0],
      fg1RGB: [0, 0, 0],
      fg2RGB: [0, 0, 0],
    });

    expect(readAlpha(result.data, 2, 0, 0)).toBe(40);
    expect(readAlpha(result.data, 2, 1, 0)).toBe(30);
    expect(readAlpha(result.data, 2, 0, 1)).toBe(20);
    expect(readAlpha(result.data, 2, 1, 1)).toBe(10);
  });

  it('applies foreground flips before compositing over the background', () => {
    // Opaque bg everywhere so the composited color/alpha are fully determined by fg1's coverage.
    const bgBuf = makeBgMaskBuffer(255, 255, 255, 255);
    // fg1's alpha channel (not its own RGB) marks coverage; only its top-left corner is opaque
    // before the flip is applied. The composited color always comes from options.fg1RGB.
    const fg1Data = new Uint8Array([0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const fg1Buf = pngBufferFromPixels(fg1Data, 2, 2);

    const result = renderEmblemLayers(bgBuf, fg1Buf, null, {
      flags: ['FlipForegroundHorizontal'],
      bgRGB: [10, 20, 30],
      fg1RGB: [200, 150, 100],
      fg2RGB: [0, 0, 0],
    });

    // The opaque marker should have moved from top-left to top-right.
    expect(readPixel(result.data, 2, 1, 0)).toStrictEqual([200, 150, 100]);
    expect(readPixel(result.data, 2, 0, 0)).toStrictEqual([10, 20, 30]);
    expect(readPixel(result.data, 2, 0, 1)).toStrictEqual([10, 20, 30]);
    expect(readPixel(result.data, 2, 1, 1)).toStrictEqual([10, 20, 30]);
  });

  it('frees every decoded layer image and returns a live DecodedLayer', () => {
    const layerBuf = makeBgMaskBuffer(255, 255, 255, 255);
    const dispose = vi.spyOn(PhotonImage.prototype, Symbol.dispose);
    const result = renderEmblemLayers(layerBuf, layerBuf, layerBuf, {
      bgRGB: [0, 0, 0],
      fg1RGB: [0, 0, 0],
      fg2RGB: [0, 0, 0],
    });

    expect(dispose).toHaveBeenCalledTimes(3);
    expect(result.width).toBe(2);
  });
});

describe('renderEmblem', () => {
  it('throws NoEmblemData when the guild has no emblem configured', () => {
    const noEmblem: Guild['emblem'] = undefined;

    expect(() => renderEmblem(noEmblem, [], null, null, null)).toThrow('NoEmblemData');
  });

  it('maps the background color from the guild colors palette', () => {
    const emblem: Guild['emblem'] = {
      background: { id: 1, colors: [5] },
      foreground: { id: 1, colors: [] },
      flags: [],
    };
    const colors: Color[] = [makeColor(5, [9, 8, 7])];
    const bgBuf = makeBgMaskBuffer(255, 255, 255, 255);

    const result = renderEmblem(emblem, colors, bgBuf, null, null);

    expect(readPixel(result.data, 2, 0, 0)).toStrictEqual([9, 8, 7]);
  });

  it('maps foreground colors from the guild colors palette', () => {
    const emblem: Guild['emblem'] = {
      background: { id: 1, colors: [5] },
      foreground: { id: 1, colors: [6] },
      flags: [],
    };
    const colors: Color[] = [makeColor(5, [10, 20, 30]), makeColor(6, [200, 150, 100])];
    const bgBuf = makeBgMaskBuffer(255, 255, 255, 255);
    const fg1Data = new Uint8Array(2 * 2 * 4).fill(255);
    const fg1Buf = pngBufferFromPixels(fg1Data, 2, 2);

    const result = renderEmblem(emblem, colors, bgBuf, fg1Buf, null);

    // fg1 is fully opaque everywhere, so it fully covers the mapped background color.
    expect(readPixel(result.data, 2, 0, 0)).toStrictEqual([200, 150, 100]);
  });

  it('falls back to red when a referenced color id is missing from the palette', () => {
    const emblem: Guild['emblem'] = {
      background: { id: 1, colors: [999] },
      foreground: { id: 1, colors: [] },
      flags: [],
    };
    const bgBuf = makeBgMaskBuffer(255, 255, 255, 255);

    const result = renderEmblem(emblem, [], bgBuf, null, null);

    expect(readPixel(result.data, 2, 0, 0)).toStrictEqual([255, 0, 0]);
  });

  it('uses the red fallback for an omitted primary foreground color while still mapping secondary', () => {
    const emblem = {
      background: { id: 1, colors: [undefined] },
      foreground: { id: 1, colors: [undefined, 6] },
      flags: [],
    };
    const colors: Color[] = [makeColor(6, [10, 200, 30])];
    // fg1 covers top-left only; fg2 covers bottom-right only.
    const fg1Buf = pngBufferFromPixels(new Uint8Array([0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 2, 2);
    const fg2Buf = pngBufferFromPixels(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255]), 2, 2);

    const result = renderEmblem(emblem, colors, makeBgMaskBuffer(0, 0, 0, 0), fg1Buf, fg2Buf);

    expect(readPixel(result.data, 2, 0, 0)).toStrictEqual([255, 0, 0]);
    expect(readPixel(result.data, 2, 1, 1)).toStrictEqual([10, 200, 30]);
  });
});
