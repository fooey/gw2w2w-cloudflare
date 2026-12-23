import { encode } from 'fast-png';
import { describe, expect, it } from 'vitest';

import type { DecodedLayer } from './pixels';
import { decodeLayer } from './browser';

function expectLayer(layer: DecodedLayer | null): DecodedLayer {
  expect(layer).not.toBeNull();

  if (layer === null) throw new Error('Expected decoded layer');
  return layer;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

describe('decodeLayer', () => {
  it('returns null when buffer is null', () => {
    expect(decodeLayer(null)).toBeNull();
  });

  it('decodes raw RGBA bytes without premultiplying red channels on zero or partial alpha', () => {
    // 2x1 image: pixel 0 has R=200 with A=0 (Canvas 2D would wipe R to 0); pixel 1 has R=180 with A=110.
    const rawPixels = new Uint8Array([200, 10, 20, 0, 180, 30, 40, 110]);
    const png = toArrayBuffer(encode({ width: 2, height: 1, data: rawPixels, depth: 8, channels: 4 }));
    const decoded = expectLayer(decodeLayer(png));

    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(1);
    expect([...decoded.data]).toStrictEqual([...rawPixels]);
    expect(decoded.u32).toHaveLength(2);
  });

  it('rejects invalid PNG buffers and unsupported non-RGBA formats', () => {
    expect(() => decodeLayer(new Uint8Array([1, 2, 3, 4]).buffer)).toThrow(/signature/iu);

    const rgbPng = toArrayBuffer(
      encode({ width: 1, height: 1, data: new Uint8Array([255, 0, 0]), depth: 8, channels: 3 }),
    );

    expect(() => decodeLayer(rgbPng)).toThrow('Unsupported PNG format (depth=8, channels=3)');
  });
});
