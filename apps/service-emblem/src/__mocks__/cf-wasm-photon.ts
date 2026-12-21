// Minimal stub so `@cf-wasm/photon` resolves in plain Node/Vitest.
// Only emblem-renderer/index.ts imports this at module-evaluation time;
// none of the smoke-tested routes call into it at runtime.
export const SamplingFilter = { CatmullRom: 0 } as const;
export class PhotonImage {
  // eslint-disable-next-line class-methods-use-this -- No-op Disposable stub required for `using`.
  public [Symbol.dispose](): void {}
}
export function fliph(_img: unknown): void {}
export function flipv(_img: unknown): void {}
export function resize(_img: unknown, _width: number, _height: number, _filter: number): PhotonImage {
  return new PhotonImage();
}
