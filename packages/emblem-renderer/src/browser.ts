import { decode } from 'fast-png';

import type { DecodedLayer } from './pixels';

/**
 * Decodes an 8-bit RGBA PNG ArrayBuffer into a DecodedLayer via `fast-png` without
 * going through a premultiplied 2D canvas (GW2 background PNGs carry red-channel masks
 * on pixels with partial or zero alpha, which Canvas 2D would premultiply away).
 *
 * Returns null if buf is null (missing optional layer).
 */
export function decodeLayer(buf: ArrayBuffer | null): DecodedLayer | null {
  if (!buf) return null;

  const { width, height, data, depth, channels } = decode(buf);
  if (depth !== 8 || channels !== 4 || !(data instanceof Uint8Array)) {
    throw new Error(`Unsupported PNG format (depth=${depth}, channels=${channels})`);
  }

  const aligned = data.byteOffset % 4 === 0 ? data : new Uint8Array(data);
  return {
    data: aligned,
    u32: new Uint32Array(aligned.buffer, aligned.byteOffset, aligned.byteLength / 4),
    width,
    height,
  };
}
