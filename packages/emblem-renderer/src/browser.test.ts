import { describe, expect, it } from 'vitest';

import type { DecodedLayer } from './pixels';
import { decodeLayer } from './browser';

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function expectLayer(layer: DecodedLayer | null): DecodedLayer {
  expect(layer).not.toBeNull();

  if (layer === null) throw new Error('Expected decoded layer');
  return layer;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.codePointAt(i) ?? 0;
  chunk.set(data, 8);
  // CRC bytes remain 0 (not checked by decodeLayer)
  return chunk;
}

async function deflateZlib(raw: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function paeth(left: number, up: number, upLeft: number): number {
  const p = left + up - upLeft;
  const pa = Math.abs(p - left);
  const pb = Math.abs(p - up);
  const pc = Math.abs(p - upLeft);
  if (pa <= pb && pa <= pc) return left;
  return pb <= pc ? up : upLeft;
}

function predictFilterByte(filterType: number, left: number, up: number, upLeft: number): number {
  if (filterType === 1) return left;
  if (filterType === 2) return up;
  if (filterType === 3) return Math.floor((left + up) / 2);
  if (filterType === 4) return paeth(left, up, upLeft);
  return 0;
}

function encodeFilteredScanlines(rows: readonly (readonly number[])[], stride: number): Uint8Array<ArrayBuffer> {
  const scanlines = new Uint8Array(rows.length * (stride + 1));
  for (let y = 0; y < rows.length; y++) {
    const filterType = y;
    const row = rows[y] ?? [];
    const prev = rows[y - 1] ?? [];
    const outOff = y * (stride + 1);
    scanlines[outOff] = filterType;
    for (let x = 0; x < stride; x++) {
      const val = row[x] ?? 0;
      const left = x >= 4 ? (row[x - 4] ?? 0) : 0;
      const up = y > 0 ? (prev[x] ?? 0) : 0;
      const upLeft = y > 0 && x >= 4 ? (prev[x - 4] ?? 0) : 0;
      const pred = predictFilterByte(filterType, left, up, upLeft);
      scanlines[outOff + 1 + x] = (val - pred + 256) % 256;
    }
  }
  return scanlines;
}

/** Builds a minimal valid 8-bit RGBA PNG from pre-filtered scanlines (split across `idatSplits` IDAT chunks). */
async function buildPng(
  width: number,
  height: number,
  scanlines: Uint8Array<ArrayBuffer>,
  options: { readonly colorType?: number; readonly idatSplits?: number } = {},
): Promise<ArrayBuffer> {
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = options.colorType ?? 6; // RGBA
  const compressed = await deflateZlib(scanlines);

  const splits = options.idatSplits ?? 1;
  const partSize = Math.ceil(compressed.length / splits);
  const idatChunks: Uint8Array[] = [];
  for (let i = 0; i < compressed.length; i += partSize) {
    idatChunks.push(makeChunk('IDAT', compressed.subarray(i, i + partSize)));
  }

  const parts = [PNG_SIG, makeChunk('IHDR', ihdr), ...idatChunks, makeChunk('IEND', new Uint8Array(0))];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out.buffer;
}

describe('decodeLayer', () => {
  it('returns null when buffer is null', async () => {
    await expect(decodeLayer(null)).resolves.toBeNull();
  });

  it('decodes raw RGBA bytes without premultiplying red channels on zero or partial alpha', async () => {
    // 2x1 image: pixel 0 has R=200 with A=0 (Canvas 2D would wipe R to 0); pixel 1 has R=180 with A=110.
    const scanlines = new Uint8Array([0, 200, 10, 20, 0, 180, 30, 40, 110]);
    const png = await buildPng(2, 1, scanlines);
    const decoded = expectLayer(await decodeLayer(png));

    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(1);
    expect([...decoded.data]).toStrictEqual([200, 10, 20, 0, 180, 30, 40, 110]);
  });

  it('unfilters all five PNG scanline filter types across multiple IDAT chunks', async () => {
    // 2x5 image exercising filter types 0 (None), 1 (Sub), 2 (Up), 3 (Average), 4 (Paeth).
    const rows = [
      [10, 20, 30, 40, 50, 60, 70, 80],
      [15, 25, 35, 45, 70, 80, 90, 100],
      [20, 40, 60, 80, 90, 110, 130, 150],
      [100, 120, 140, 160, 200, 210, 220, 230],
      [250, 5, 10, 15, 12, 34, 56, 78],
    ];
    const width = 2;
    const scanlines = encodeFilteredScanlines(rows, width * 4);
    const png = await buildPng(width, rows.length, scanlines, { idatSplits: 3 });
    const decoded = expectLayer(await decodeLayer(png));

    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(5);
    expect([...decoded.data]).toStrictEqual(rows.flat());
  });

  it('rejects invalid signatures and unsupported color types', async () => {
    await expect(decodeLayer(new Uint8Array([1, 2, 3, 4]).buffer)).rejects.toThrow('Invalid PNG signature');

    const rgbPng = await buildPng(1, 1, new Uint8Array([0, 255, 0, 0]), { colorType: 2 });

    await expect(decodeLayer(rgbPng)).rejects.toThrow('Unsupported PNG format');
  });

  it('rejects zero-dimension PNGs, duplicate IHDR chunks, and truncated trailing bytes without IEND', async () => {
    const zeroPng = await buildPng(0, 1, new Uint8Array([0]));

    await expect(decodeLayer(zeroPng)).rejects.toThrow('Invalid PNG dimensions: 0x1');

    const validPng = new Uint8Array(await buildPng(1, 1, new Uint8Array([0, 1, 2, 3, 255])));
    // Strip the 12-byte IEND chunk and append 5 truncated header bytes.
    const truncated = new Uint8Array(validPng.length - 12 + 5);
    truncated.set(validPng.subarray(0, -12), 0);

    await expect(decodeLayer(truncated.buffer)).rejects.toThrow('Truncated PNG chunk');

    // Duplicate the 25-byte IHDR chunk right after the first IHDR chunk (bytes 8..33).
    const dupIhdr = new Uint8Array(validPng.length + 25);
    dupIhdr.set(validPng.subarray(0, 33), 0);
    dupIhdr.set(validPng.subarray(8, 33), 33);
    dupIhdr.set(validPng.subarray(33), 58);

    await expect(decodeLayer(dupIhdr.buffer)).rejects.toThrow('Duplicate PNG IHDR chunk');
  });
});
