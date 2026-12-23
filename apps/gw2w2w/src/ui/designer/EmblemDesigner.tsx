import { ArrowsRightLeftIcon, ArrowsUpDownIcon } from '@heroicons/react/20/solid';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';

import type { Color, Emblem } from '@repo/service-api/types';
import { DEFAULT_EMBLEM_SIZE, EMBLEM_SIZES, isEmblemSize } from '@repo/emblem-renderer/sizes';
import { isEmpty, isNil, isNonEmptyString, isPresent } from '@repo/utils';

import { emblemBackgroundClasses } from '#lib/definitions/emblem-backgrounds';
import { getCustomEmblemSrc } from '#lib/emblems';
import { useUserPrefs } from '#lib/store/userPrefs';
import { CopyToClipboardInput } from '#ui/controls/CopyToClipboardInput';

import type { EmblemFlag, EmblemState } from './types';
import { ColorPicker } from './ColorPicker';
import { EmblemPreview } from './EmblemPreview';
import { LayerPicker } from './LayerPicker';
import { decodeShortlink, encodeShortlink } from './shortlink';
import { TextureCacheManager } from './TextureCacheManager';

interface EmblemDesignerProps {
  colors: Color[];
  backgrounds: Emblem[];
  foregrounds: Emblem[];
}

const P = {
  BG: 'background_id',
  BGC: 'background_color_id',
  FG: 'foreground_id',
  FGC1: 'foreground_primary_color_id',
  FGC2: 'foreground_secondary_color_id',
} as const;

const FLAG_PARAM: Record<EmblemFlag, string> = {
  FlipBackgroundHorizontal: 'flags_flip_bg_horizontal',
  FlipBackgroundVertical: 'flags_flip_bg_vertical',
  FlipForegroundHorizontal: 'flags_flip_fg_horizontal',
  FlipForegroundVertical: 'flags_flip_fg_vertical',
};

function parseNum(s: string | null): number | null {
  if (isEmpty(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const defaultState: EmblemState = {
  background: { id: 2, colors: [473] },
  foreground: { id: 40, colors: [673, 71] },
  flags: ['FlipBackgroundHorizontal', 'FlipBackgroundVertical'],
};

function isFlagParamEnabled(value: string | null): boolean {
  if (value === null) return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== 'false' && normalized !== '0';
}

function stateFromParams(params: URLSearchParams): EmblemState {
  const s = params.get('s');
  if (isNonEmptyString(s)) return decodeShortlink(s) ?? defaultState;

  if (params.size === 0) return defaultState;

  // Object.entries widens the key to string even though FLAG_PARAM's Record<EmblemFlag, string>
  // type guarantees its keys are exactly the EmblemFlag union.
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  const flags = (Object.entries(FLAG_PARAM) as [EmblemFlag, string][])
    .filter(([, param]) => isFlagParamEnabled(params.get(param)))
    .map(([flag]) => flag);
  return {
    background: { id: parseNum(params.get(P.BG)), colors: [parseNum(params.get(P.BGC))] },
    foreground: {
      id: parseNum(params.get(P.FG)),
      colors: [parseNum(params.get(P.FGC1)), parseNum(params.get(P.FGC2))],
    },
    flags,
  };
}

function toggleFlag(flags: EmblemFlag[], flag: EmblemFlag): EmblemFlag[] {
  return flags.includes(flag) ? flags.filter((f) => f !== flag) : [...flags, flag];
}

export function EmblemDesigner({ colors, backgrounds, foregrounds }: EmblemDesignerProps) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [searchParams] = useSearchParams();

  // Capture mount-time values in refs so the one-shot effect has no missing deps
  const mountPathnameRef = useRef(pathname);
  const mountSearchParamsSizeRef = useRef(searchParams.size);

  const [emblem, setEmblem] = useState<EmblemState>(() => stateFromParams(searchParams));
  const previewSize = useUserPrefs((s) => s.emblemSize);
  const setPreviewSize = useUserPrefs((s) => s.setEmblemSize);

  // Clear URL params after reading initial state once on mount
  useEffect(() => {
    if (mountSearchParamsSizeRef.current > 0) {
      void navigate(mountPathnameRef.current, { replace: true, preventScrollReset: true });
    }
  }, [navigate]);

  const shortUrl =
    typeof window === 'undefined' ? '' : `${window.location.origin}${pathname}?s=${encodeShortlink(emblem)}`;
  const fullUrl = (() => {
    if (typeof window === 'undefined') return '';
    const params = new URLSearchParams();
    if (isPresent(emblem.background.id)) params.set(P.BG, String(emblem.background.id));
    if (isPresent(emblem.background.colors[0])) params.set(P.BGC, String(emblem.background.colors[0]));
    if (isPresent(emblem.foreground.id)) params.set(P.FG, String(emblem.foreground.id));
    if (isPresent(emblem.foreground.colors[0])) params.set(P.FGC1, String(emblem.foreground.colors[0]));
    if (isPresent(emblem.foreground.colors[1])) params.set(P.FGC2, String(emblem.foreground.colors[1]));
    for (const flag of emblem.flags) params.set(FLAG_PARAM[flag], '');
    const qs = params.toString();
    return `${window.location.origin}${pathname}${qs ? `?${qs}` : ''}`;
  })();
  const emblemSrc = getCustomEmblemSrc(emblem, previewSize);

  const isEmblemEmpty = isNil(emblem.background.id) && isNil(emblem.foreground.id);
  const previewEmblem = isEmblemEmpty ? defaultState : emblem;

  return (
    <TextureCacheManager backgrounds={backgrounds} foregrounds={foregrounds}>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[2fr_1fr_1fr]">
        {/* Preview */}
        <section className="flex min-h-0 flex-col gap-3 overflow-hidden rounded-xl border border-gray-100 bg-gray-50 p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold tracking-wide text-gray-500 uppercase">Preview</h3>
            <select
              value={previewSize}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (isEmblemSize(n)) setPreviewSize(n);
              }}
              className="rounded border border-gray-300 bg-white px-2 py-1 text-xs text-gray-600"
            >
              {EMBLEM_SIZES.map((s) => (
                <option key={s} value={s}>
                  {s}px
                </option>
              ))}
            </select>
          </div>
          {previewSize !== DEFAULT_EMBLEM_SIZE && (
            <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-700">
              <strong>Note:</strong> 128px is the native resolution and will look the sharpest. If you just need a
              larger display size, request 128px and let the browser scale it with CSS — only choose a larger size if
              you specifically need more pixels (e.g. for a forum that ignores width/height attributes).
            </p>
          )}
          <div className="flex flex-wrap gap-3 overflow-auto" style={{ maxHeight: '60vh' }}>
            {emblemBackgroundClasses.map((bgClass) => (
              <EmblemPreview
                key={bgClass}
                emblem={previewEmblem}
                colors={colors}
                backgrounds={backgrounds}
                foregrounds={foregrounds}
                size={previewSize}
                tileClassName={bgClass}
              />
            ))}
          </div>
        </section>

        {/* Background */}
        <section className="flex flex-col gap-3">
          <h3 className="text-sm font-semibold tracking-wide text-gray-500 uppercase">Background</h3>

          <LayerPicker
            layers={backgrounds}
            layerType="background"
            value={emblem.background.id}
            onChange={(id) => {
              setEmblem((prev) => ({ ...prev, background: { ...prev.background, id } }));
            }}
            colors={colors}
            colorIds={emblem.background.colors}
            flags={emblem.flags}
            onToggleFlag={(flag) => {
              setEmblem((prev) => ({ ...prev, flags: toggleFlag(prev.flags, flag) }));
            }}
            label="Layer"
          />

          <ColorPicker
            colors={colors}
            label="Color"
            value={emblem.background.colors[0]}
            onChange={(colorId) => {
              setEmblem((prev) => ({
                ...prev,
                background: { ...prev.background, colors: [colorId] },
              }));
            }}
          />

          <div className="grid grid-cols-2 gap-2">
            {(['FlipBackgroundHorizontal', 'FlipBackgroundVertical'] as const).map((flag) => {
              const active = emblem.flags.includes(flag);
              const isH = flag === 'FlipBackgroundHorizontal';
              return (
                <button
                  key={flag}
                  type="button"
                  onClick={() => {
                    setEmblem((prev) => ({ ...prev, flags: toggleFlag(prev.flags, flag) }));
                  }}
                  className={`flex w-full items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-sm font-medium shadow-sm transition-colors focus:ring-2 focus:ring-indigo-500 focus:outline-none ${
                    active
                      ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                      : 'border-gray-300 bg-white text-gray-600 hover:bg-gray-50'
                  }`}
                >
                  {isH ? <ArrowsRightLeftIcon className="size-4" /> : <ArrowsUpDownIcon className="size-4" />}
                  {isH ? 'Flip H' : 'Flip V'}
                </button>
              );
            })}
          </div>
        </section>

        {/* Foreground */}
        <section className="flex flex-col gap-3">
          <h3 className="text-sm font-semibold tracking-wide text-gray-500 uppercase">Foreground</h3>

          <LayerPicker
            layers={foregrounds}
            layerType="foreground"
            value={emblem.foreground.id}
            onChange={(id) => {
              setEmblem((prev) => ({ ...prev, foreground: { ...prev.foreground, id } }));
            }}
            colors={colors}
            colorIds={emblem.foreground.colors}
            flags={emblem.flags}
            onToggleFlag={(flag) => {
              setEmblem((prev) => ({ ...prev, flags: toggleFlag(prev.flags, flag) }));
            }}
            label="Layer"
          />

          <ColorPicker
            colors={colors}
            label="Primary Color"
            value={emblem.foreground.colors[0]}
            onChange={(colorId) => {
              setEmblem((prev) => ({
                ...prev,
                foreground: { ...prev.foreground, colors: [colorId, prev.foreground.colors[1]] },
              }));
            }}
          />

          <ColorPicker
            colors={colors}
            label="Secondary Color"
            value={emblem.foreground.colors[1]}
            onChange={(colorId) => {
              setEmblem((prev) => ({
                ...prev,
                foreground: { ...prev.foreground, colors: [prev.foreground.colors[0], colorId] },
              }));
            }}
          />

          <div className="grid grid-cols-2 gap-2">
            {(['FlipForegroundHorizontal', 'FlipForegroundVertical'] as const).map((flag) => {
              const active = emblem.flags.includes(flag);
              const isH = flag === 'FlipForegroundHorizontal';
              return (
                <button
                  key={flag}
                  type="button"
                  onClick={() => {
                    setEmblem((prev) => ({ ...prev, flags: toggleFlag(prev.flags, flag) }));
                  }}
                  className={`flex w-full items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-sm font-medium shadow-sm transition-colors focus:ring-2 focus:ring-indigo-500 focus:outline-none ${
                    active
                      ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                      : 'border-gray-300 bg-white text-gray-600 hover:bg-gray-50'
                  }`}
                >
                  {isH ? <ArrowsRightLeftIcon className="size-4" /> : <ArrowsUpDownIcon className="size-4" />}
                  {isH ? 'Flip H' : 'Flip V'}
                </button>
              );
            })}
          </div>
        </section>
      </div>

      {/* Share Image */}
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold tracking-wide text-gray-500 uppercase">Share Image</h3>
        <CopyToClipboardInput label="Emblem image URL" value={emblemSrc} />
      </section>

      {/* Share Design */}
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold tracking-wide text-gray-500 uppercase">Share Design</h3>
        <CopyToClipboardInput label="Short link" value={shortUrl} />
        <CopyToClipboardInput label="Full URL" value={fullUrl} />
      </section>
    </TextureCacheManager>
  );
}
