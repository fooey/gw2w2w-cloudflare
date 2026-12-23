import type { DecodedLayer } from './pixels';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const CHUNK_IHDR = 0x49_48_44_52;
const CHUNK_IDAT = 0x49_44_41_54;
const CHUNK_IEND = 0x49_45_4e_44;
const RGBA_BYTES_PER_PIXEL = 4;

interface ParsedPng {
  readonly width: number;
  readonly height: number;
  readonly idatChunks: readonly Uint8Array<ArrayBuffer>[];
}

function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) return false;
  return PNG_SIGNATURE.every((expected, i) => bytes[i] === expected);
}

const MAX_PNG_DIMENSION = 0x7f_ff_ff_ff;

function parseIhdrChunk(
  bytes: Uint8Array,
  dataStart: number,
  length: number,
): {
  readonly width: number;
  readonly height: number;
} {
  if (length !== 13) throw new Error('Invalid PNG IHDR chunk');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(dataStart);
  const height = view.getUint32(dataStart + 4);
  if (width === 0 || height === 0 || width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
  const bitDepth = bytes[dataStart + 8];
  const colorType = bytes[dataStart + 9];
  const compression = bytes[dataStart + 10];
  const filterMethod = bytes[dataStart + 11];
  const interlace = bytes[dataStart + 12];
  if (bitDepth !== 8 || colorType !== 6 || compression !== 0 || filterMethod !== 0 || interlace !== 0) {
    throw new Error(
      `Unsupported PNG format (depth=${String(bitDepth)}, colorType=${String(colorType)}, compression=${String(compression)}, filter=${String(filterMethod)}, interlace=${String(interlace)})`,
    );
  }
  return { width, height };
}

function parsePngChunks(buf: ArrayBuffer): ParsedPng {
  const bytes = new Uint8Array(buf);
  if (!hasPngSignature(bytes)) {
    throw new Error('Invalid PNG signature');
  }

  const view = new DataView(buf);
  const idatChunks: Uint8Array<ArrayBuffer>[] = [];
  let width = 0;
  let height = 0;
  let seenIhdr = false;
  let seenIend = false;
  let offset = PNG_SIGNATURE.length;

  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = view.getUint32(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) {
      throw new Error('Truncated PNG chunk');
    }

    if (type === CHUNK_IHDR) {
      if (seenIhdr) throw new Error('Duplicate PNG IHDR chunk');
      ({ width, height } = parseIhdrChunk(bytes, dataStart, length));
      seenIhdr = true;
    } else if (type === CHUNK_IDAT) {
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === CHUNK_IEND) {
      seenIend = true;
      break;
    }

    offset = dataEnd + 4;
  }

  if (!seenIend && offset < bytes.length) {
    throw new Error('Truncated PNG chunk');
  }

  if (!seenIhdr || idatChunks.length === 0) {
    throw new Error('PNG missing IHDR or IDAT chunk');
  }

  return { width, height, idatChunks };
}

async function inflateZlib(chunks: readonly Uint8Array<ArrayBuffer>[]): Promise<Uint8Array> {
  const stream = new Blob([...chunks]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function unfilterRow(
  inflated: Uint8Array,
  inStart: number,
  out: Uint8Array,
  rowStart: number,
  stride: number,
  filterType: number,
): void {
  if (filterType === 0) {
    out.set(inflated.subarray(inStart, inStart + stride), rowStart);
    return;
  }

  const prevRowStart = rowStart - stride;
  for (let x = 0; x < stride; x++) {
    const raw = inflated[inStart + x] ?? 0;
    const left = x >= RGBA_BYTES_PER_PIXEL ? (out[rowStart + x - RGBA_BYTES_PER_PIXEL] ?? 0) : 0;
    const up = rowStart > 0 ? (out[prevRowStart + x] ?? 0) : 0;

    if (filterType === 1) {
      out[rowStart + x] = raw + left;
    } else if (filterType === 2) {
      out[rowStart + x] = raw + up;
    } else if (filterType === 3) {
      out[rowStart + x] = raw + Math.floor((left + up) / 2);
    } else if (filterType === 4) {
      const upLeft =
        rowStart > 0 && x >= RGBA_BYTES_PER_PIXEL ? (out[prevRowStart + x - RGBA_BYTES_PER_PIXEL] ?? 0) : 0;
      out[rowStart + x] = raw + paethPredictor(left, up, upLeft);
    } else {
      throw new Error(`Unsupported PNG filter type: ${filterType}`);
    }
  }
}

/**
 * Decodes an 8-bit non-interlaced RGBA PNG ArrayBuffer into a DecodedLayer without
 * going through a premultiplied 2D canvas (GW2 background PNGs carry red-channel masks
 * on pixels with partial or zero alpha, which Canvas 2D would premultiply away).
 *
 * Returns null if buf is null (missing optional layer).
 */
export async function decodeLayer(buf: ArrayBuffer | null): Promise<DecodedLayer | null> {
  if (!buf) return null;

  const { width, height, idatChunks } = parsePngChunks(buf);
  const stride = width * RGBA_BYTES_PER_PIXEL;
  const inflated = await inflateZlib(idatChunks);
  const expectedBytes = height * (stride + 1);
  if (inflated.length !== expectedBytes) {
    throw new Error(`Unexpected inflated PNG size: expected ${expectedBytes}, got ${inflated.length}`);
  }

  const data = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const inRowOffset = y * (stride + 1);
    const filterType = inflated[inRowOffset] ?? 0;
    unfilterRow(inflated, inRowOffset + 1, data, y * stride, stride, filterType);
  }

  return { data, u32: new Uint32Array(data.buffer), width, height };
}
