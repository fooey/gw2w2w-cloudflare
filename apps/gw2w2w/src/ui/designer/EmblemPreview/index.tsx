import { clsx } from 'clsx';
import { useEffect, useRef } from 'react';

import type { ColorRGB } from '@repo/emblem-renderer/pixels';
import type { Color, Emblem } from '@repo/service-api/types';
import { DEFAULT_COLOR_RGB, IMAGE_DIMENSION, renderEmblemPixels } from '@repo/emblem-renderer/pixels';
import { isPresent } from '@repo/utils';

import type { EmblemState } from '#ui/designer/types';
import { fetchDecodedLayer } from '#ui/designer/TextureCacheManager/textureCache';

const colorMapCache = new WeakMap<readonly Color[], ReadonlyMap<number, ColorRGB>>();
const emblemMapCache = new WeakMap<readonly Emblem[], ReadonlyMap<number, Emblem>>();

function getColorMap(colors: readonly Color[]): ReadonlyMap<number, ColorRGB> {
  let map = colorMapCache.get(colors);
  if (!map) {
    map = new Map<number, ColorRGB>(colors.map((c) => [c.id, c.cloth.rgb]));
    colorMapCache.set(colors, map);
  }
  return map;
}

function getEmblemMap(emblems: readonly Emblem[]): ReadonlyMap<number, Emblem> {
  let map = emblemMapCache.get(emblems);
  if (!map) {
    map = new Map<number, Emblem>(emblems.map((e) => [e.id, e]));
    emblemMapCache.set(emblems, map);
  }
  return map;
}

interface EmblemPreviewProps {
  emblem: EmblemState;
  colors: Color[];
  backgrounds: Emblem[];
  foregrounds: Emblem[];
  size?: number;
  tileClassName?: string;
}

export function EmblemPreview({
  emblem,
  colors,
  backgrounds,
  foregrounds,
  size = 128,
  tileClassName,
}: EmblemPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderIdRef = useRef(0);

  const bgDef = isPresent(emblem.background.id) ? getEmblemMap(backgrounds).get(emblem.background.id) : undefined;
  const fgDef = isPresent(emblem.foreground.id) ? getEmblemMap(foregrounds).get(emblem.foreground.id) : undefined;

  const bgColorId = emblem.background.colors[0] ?? null;
  const fg1ColorId = emblem.foreground.colors[0] ?? null;
  const fg2ColorId = emblem.foreground.colors[1] ?? null;
  const { flags } = emblem;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // Capture in a const so the async closure has a stable non-null reference
    const canvasEl = canvas;

    const myId = ++renderIdRef.current;

    const colorMap = getColorMap(colors);
    const bgRGB = colorMap.get(bgColorId ?? -1) ?? DEFAULT_COLOR_RGB;
    const fg1RGB = colorMap.get(fg1ColorId ?? -1) ?? DEFAULT_COLOR_RGB;
    const fg2RGB = colorMap.get(fg2ColorId ?? -1) ?? DEFAULT_COLOR_RGB;

    async function render() {
      try {
        if (!bgDef && !fgDef) {
          const ctx = canvasEl.getContext('2d');
          ctx?.clearRect(0, 0, canvasEl.width, canvasEl.height);
          return;
        }

        const bgUrl = bgDef?.layers[0] ?? null;
        const fg1Url = fgDef?.layers[1] ?? null;
        const fg2Url = fgDef?.layers[2] ?? null;

        const [bgLayer, fg1Layer, fg2Layer] = await Promise.all([
          fetchDecodedLayer(bgUrl),
          fetchDecodedLayer(fg1Url),
          fetchDecodedLayer(fg2Url),
        ]);

        if (renderIdRef.current !== myId) return;

        const result = renderEmblemPixels(bgLayer, fg1Layer, fg2Layer, { bgRGB, fg1RGB, fg2RGB, flags });

        const ctx = canvasEl.getContext('2d');
        if (!ctx) return;
        // result.data is always a plain `new Uint8Array(...)` from the renderer, never a view
        // over a SharedArrayBuffer, but TypedArray.buffer is typed as ArrayBufferLike.
        // eslint-disable-next-line typescript/no-unsafe-type-assertion
        const buffer = result.data.buffer as ArrayBuffer;
        const imageData = new ImageData(new Uint8ClampedArray(buffer), result.width, result.height);
        ctx.putImageData(imageData, 0, 0);
      } catch (error) {
        console.error(error);
      }
    }

    void render();

    const idRef = renderIdRef;
    // React's useEffect callback intentionally allows either no cleanup (void, as in the
    // early `if (!canvas) return;` above) or a cleanup function — not a bug.
    // eslint-disable-next-line typescript/consistent-return
    return () => {
      idRef.current++;
    };
  }, [bgDef, fgDef, bgColorId, fg1ColorId, fg2ColorId, flags, colors]);

  const hasSelection = bgDef ?? fgDef;

  const bgClass = tileClassName ?? 'bg-gray-100';
  return (
    <div className={clsx('flex flex-col items-center gap-1', isPresent(tileClassName) && 'rounded-xl')}>
      <div
        className={clsx('relative rounded-xl', bgClass, isPresent(tileClassName) && 'p-2')}
        style={{
          width: isPresent(tileClassName) ? undefined : size,
          height: isPresent(tileClassName) ? undefined : size,
        }}
      >
        <canvas
          ref={canvasRef}
          width={IMAGE_DIMENSION}
          height={IMAGE_DIMENSION}
          className={hasSelection ? 'rounded-xl' : 'hidden'}
          style={{ width: size, height: size }}
        />
      </div>
    </div>
  );
}
