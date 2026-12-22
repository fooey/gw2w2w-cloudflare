// Minimal stub so `@cf-wasm/photon` resolves in plain Node/Vitest without loading WASM.
export const SamplingFilter = { CatmullRom: 0 } as const;
export class PhotonImage {
  // eslint-disable-next-line class-methods-use-this -- No-op stub for encodeEmblemWebp in unit tests.
  public get_bytes_webp(): Uint8Array {
    return new Uint8Array();
  }

  // eslint-disable-next-line class-methods-use-this -- No-op Disposable stub required for `using`.
  public [Symbol.dispose](): void {}
}
export function fliph(_img: unknown): void {}
export function flipv(_img: unknown): void {}
export function resize(_img: unknown, _width: number, _height: number, _filter: number): PhotonImage {
  return new PhotonImage();
}
