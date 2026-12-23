import { decode } from 'fast-png';

import type { DecodedLayer } from './pixels';

/** Cap decoded texture dimensions (4 MiB RGBA max) to reject oversized-IHDR PNGs before inflating. */
const MAX_PNG_DIMENSION = 1024;
const CHUNK_IHDR = 0x49_48_44_52;
const MIN_IHDR_BYTES = 24;

function assertPngDimensions(buf: ArrayBuffer): void {
  if (buf.byteLength < MIN_IHDR_BYTES) return;
  const view = new DataView(buf);
  if (view.getUint32(12) !== CHUNK_IHDR) return;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width === 0 || height === 0 || width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
}

/**
 * Decodes an 8-bit RGBA PNG ArrayBuffer into a DecodedLayer via `fast-png` without
 * going through a premultiplied 2D canvas (GW2 background PNGs carry red-channel masks
 * on pixels with partial or zero alpha, which Canvas 2D would premultiply away).
 *
 * Returns null if buf is null (missing optional layer).
 */
export function decodeLayer(buf: ArrayBuffer | null): DecodedLayer | null {
  if (!buf) return null;

  assertPngDimensions(buf);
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
