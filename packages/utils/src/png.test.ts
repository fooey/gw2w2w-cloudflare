import { describe, expect, it } from 'vitest';

import { isPngBuffer } from './png';

// Valid minimal 1x1 transparent PNG (67 bytes).
const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49,
  0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00,
  0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

describe('isPngBuffer', () => {
  it('accepts a valid PNG as Uint8Array or ArrayBuffer', () => {
    expect(isPngBuffer(VALID_PNG)).toBe(true);
    expect(isPngBuffer(new Uint8Array(VALID_PNG).buffer)).toBe(true);
  });

  it('rejects an empty buffer', () => {
    expect(isPngBuffer(new ArrayBuffer(0))).toBe(false);
  });

  it('rejects an HTML error page', () => {
    const html = new TextEncoder().encode('<html><body><h1>503 Service Unavailable</h1></body></html>');

    expect(isPngBuffer(html)).toBe(false);
  });

  it('rejects a truncated PNG missing its IEND trailer', () => {
    expect(isPngBuffer(VALID_PNG.subarray(0, -4))).toBe(false);
  });

  it('rejects a buffer shorter than the minimum PNG length', () => {
    expect(isPngBuffer(VALID_PNG.subarray(0, 20))).toBe(false);
  });

  it('rejects a PNG exceeding the max byte length', () => {
    const oversized = new Uint8Array(1024 * 1024 + 1);
    oversized.set(VALID_PNG.subarray(0, 16), 0);
    oversized.set(VALID_PNG.subarray(-12), oversized.byteLength - 12);

    expect(isPngBuffer(oversized)).toBe(false);
    expect(isPngBuffer(VALID_PNG, VALID_PNG.byteLength - 1)).toBe(false);
    expect(isPngBuffer(VALID_PNG, VALID_PNG.byteLength)).toBe(true);
    expect(isPngBuffer(VALID_PNG, Number.NaN)).toBe(false);
    expect(isPngBuffer(VALID_PNG, Number.POSITIVE_INFINITY)).toBe(false);
  });
});
