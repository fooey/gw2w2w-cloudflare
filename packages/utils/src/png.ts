// 8-byte PNG signature + 4-byte IHDR length (13) + 4-byte 'IHDR' chunk type.
const PNG_HEADER = [
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
] as const;

// Fixed 12-byte PNG IEND chunk: length 0, type 'IEND', CRC 0xAE426082.
const PNG_IEND = [0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82] as const;

// Minimum valid PNG size: 8-byte signature + 25-byte IHDR chunk + 12-byte IEND chunk = 45 bytes.
const MIN_PNG_BYTES = 45;

// 1 MiB upper bound sanity check (GW2 emblem PNG textures average ~5 KB).
const DEFAULT_MAX_PNG_BYTES = 1024 * 1024;

/**
 * Lightweight structural check for a complete PNG datastream (signature + IHDR header + IEND trailer).
 * Rejects empty bodies, HTML/JSON error pages, mid-stream truncated downloads, and oversized payloads
 * without full decode.
 */
// eslint-disable-next-line typescript/prefer-readonly-parameter-types -- ArrayBuffer and Uint8Array have no readonly variant in TypeScript; input is only read.
export function isPngBuffer(input: ArrayBuffer | Uint8Array, maxBytes = DEFAULT_MAX_PNG_BYTES): boolean {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!Number.isFinite(maxBytes) || bytes.byteLength < MIN_PNG_BYTES || bytes.byteLength > maxBytes) return false;

  for (let i = 0; i < PNG_HEADER.length; i++) {
    if (bytes[i] !== PNG_HEADER[i]) return false;
  }

  const tailStart = bytes.byteLength - PNG_IEND.length;
  for (let i = 0; i < PNG_IEND.length; i++) {
    if (bytes[tailStart + i] !== PNG_IEND[i]) return false;
  }

  return true;
}
