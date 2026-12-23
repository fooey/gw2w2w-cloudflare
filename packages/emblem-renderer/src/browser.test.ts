import { describe, expect, it } from 'vitest';

import type { DecodedLayer } from './pixels';
import { decodeLayer } from './browser';

// Independently encoded (Rust `image`/`png` via Photon) 2x1 8-bit RGBA PNG:
// pixel 0 = [200, 10, 20, 0] (Canvas 2D would premultiply R=200 to 0); pixel 1 = [180, 30, 40, 110].
const RGBA_2X1_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAFElEQVR4AQEJAPb/AMgKFAC0HihuCu8CT9Y7C28AAAAASUVORK5CYII=';

// 1x1 8-bit RGB (3-channel, non-RGBA) PNG: [255, 0, 0].
const RGB_1X1_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4XmP4z8AAAAMBAQAwOwdeAAAAAElFTkSuQmCC';

function expectLayer(layer: DecodedLayer | null): DecodedLayer {
  expect(layer).not.toBeNull();

  if (layer === null) throw new Error('Expected decoded layer');
  return layer;
}

function fromBase64(b64: string): ArrayBuffer {
  const bytes = Uint8Array.fromBase64(b64);
  return new Uint8Array(bytes).buffer;
}

function withIhdrDimensions(png: ArrayBuffer, width: number, height: number): ArrayBuffer {
  const copy = new Uint8Array(new Uint8Array(png));
  const view = new DataView(copy.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return copy.buffer;
}

describe('decodeLayer', () => {
  it('returns null when buffer is null', () => {
    expect(decodeLayer(null)).toBeNull();
  });

  it('decodes raw RGBA bytes without premultiplying red channels on zero or partial alpha', () => {
    const decoded = expectLayer(decodeLayer(fromBase64(RGBA_2X1_PNG_BASE64)));

    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(1);
    expect([...decoded.data]).toStrictEqual([200, 10, 20, 0, 180, 30, 40, 110]);
    expect(decoded.u32).toHaveLength(2);
  });

  it('rejects invalid PNG buffers, oversized dimensions, and unsupported non-RGBA formats', () => {
    const validPng = fromBase64(RGBA_2X1_PNG_BASE64);

    expect(() => decodeLayer(new Uint8Array([1, 2, 3, 4]).buffer)).toThrow(/signature/iu);
    expect(() => decodeLayer(withIhdrDimensions(validPng, 0, 1))).toThrow('Invalid PNG dimensions: 0x1');
    expect(() => decodeLayer(withIhdrDimensions(validPng, 1025, 1))).toThrow('Invalid PNG dimensions: 1025x1');
    expect(() => decodeLayer(fromBase64(RGB_1X1_PNG_BASE64))).toThrow('Unsupported PNG format (depth=8, channels=3)');
  });
});
