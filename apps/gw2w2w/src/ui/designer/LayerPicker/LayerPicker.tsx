import {
  ArrowsRightLeftIcon,
  ArrowsUpDownIcon,
  ArrowUturnLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  SparklesIcon,
  XMarkIcon,
} from '@heroicons/react/20/solid';
import { useEffect, useRef, useState } from 'react';

import type { Color, Emblem } from '@repo/service-api/types';
import { isPresent } from '@repo/utils';

import type { EmblemFlag, EmblemState } from '#ui/designer/types';
import { EmblemPreview } from '#ui/designer/EmblemPreview';
import { getCryptoRandomUint32, getRandomIndex } from '#ui/designer/random';

interface LayerPickerProps {
  layers: Emblem[];
  layerType: 'background' | 'foreground';
  value: number | null;
  onChange: (id: number | null) => void;
  colors: Color[];
  colorIds: readonly (number | null)[];
  flags: EmblemFlag[];
  onToggleFlag: (flag: EmblemFlag) => void;
  label?: string;
}

const MAX_VISIBLE = 512;

interface LayerThumbProps {
  thumbEmblem: EmblemState;
  layer: Emblem;
  isSelected: boolean;
  colors: Color[];
  backgrounds: Emblem[];
  foregrounds: Emblem[];
  onMouseEnter: () => void;
  onClick: () => void;
}

function LayerThumb({
  thumbEmblem,
  layer,
  isSelected,
  colors,
  backgrounds,
  foregrounds,
  onMouseEnter,
  onClick,
}: LayerThumbProps) {
  return (
    <button
      type="button"
      title={`#${layer.id}`}
      onMouseEnter={onMouseEnter}
      onClick={onClick}
      className={`flex flex-col items-center gap-0.5 rounded-lg border-2 px-0.5 pt-0.5 transition-transform hover:scale-105 focus:outline-none ${
        isSelected
          ? 'border-indigo-500 ring-1 ring-indigo-400 ring-offset-1'
          : 'border-transparent hover:border-gray-300'
      }`}
    >
      <EmblemPreview
        emblem={thumbEmblem}
        colors={colors}
        backgrounds={backgrounds}
        foregrounds={foregrounds}
        size={48}
      />
      <span className="pb-0.5 text-[10px] text-gray-400">#{layer.id}</span>
    </button>
  );
}

function makeEmblemState(
  layerType: 'background' | 'foreground',
  layerId: number | null,
  colorIds: readonly (number | null)[],
  flags: EmblemFlag[],
): EmblemState {
  if (layerType === 'background') {
    return {
      background: { id: layerId, colors: [colorIds[0] ?? null] as [number | null] },
      foreground: { id: null, colors: [null, null] },
      flags,
    };
  }
  return {
    background: { id: null, colors: [null] },
    foreground: {
      id: layerId,
      colors: [colorIds[0] ?? null, colorIds[1] ?? null] as [number | null, number | null],
    },
    flags,
  };
}

export function LayerPicker({
  layers,
  layerType,
  value,
  onChange,
  colors,
  colorIds,
  flags,
  onToggleFlag,
  label = 'Layer',
}: LayerPickerProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const flipHFlag: EmblemFlag = layerType === 'background' ? 'FlipBackgroundHorizontal' : 'FlipForegroundHorizontal';
  const flipVFlag: EmblemFlag = layerType === 'background' ? 'FlipBackgroundVertical' : 'FlipForegroundVertical';
  const isFlipH = flags.includes(flipHFlag);
  const isFlipV = flags.includes(flipVFlag);
  const committedRef = useRef<number | null | undefined>(value);
  const selectedRef = useRef<number | null | undefined>(value);
  const committedFlipsRef = useRef({ h: isFlipH, v: isFlipV });
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open]);

  useEffect(() => {
    document.body.classList.toggle('overflow-hidden', open);
    return () => {
      document.body.classList.remove('overflow-hidden');
    };
  }, [open]);

  const filtered = (() => {
    const s = search.trim();
    const result = s ? layers.filter((l) => String(l.id).includes(s)) : layers;
    return result.slice(0, MAX_VISIBLE);
  })();

  const triggerEmblem = makeEmblemState(layerType, value, colorIds, flags);

  const backgrounds = layerType === 'background' ? layers : ([] as Emblem[]);
  const foregrounds = layerType === 'foreground' ? layers : ([] as Emblem[]);

  function revertFlips() {
    if (isFlipH !== committedFlipsRef.current.h) onToggleFlag(flipHFlag);
    if (isFlipV !== committedFlipsRef.current.v) onToggleFlag(flipVFlag);
  }

  function handleSelect(id: number) {
    committedRef.current = id;
    selectedRef.current = id;
    committedFlipsRef.current = { h: isFlipH, v: isFlipV };
    onChange(id);
    setOpen(false);
    setSearch('');
  }

  function revertAndClose() {
    revertFlips();
    selectedRef.current = committedRef.current;
    onChange(committedRef.current ?? null);
    setOpen(false);
    setSearch('');
  }

  function applyAndClose() {
    committedRef.current = value;
    selectedRef.current = value;
    committedFlipsRef.current = { h: isFlipH, v: isFlipV };
    setOpen(false);
    setSearch('');
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (!open) return;
    if (e.key === 'Escape') revertAndClose();
    if (e.key === 'Enter' && e.target === searchRef.current) applyAndClose();
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === 'ArrowLeft') handlePrev();
    if (e.key === 'ArrowRight') handleNext();
  }

  function handlePrev() {
    const idx = layers.findIndex((l) => l.id === value);
    const newIdx = idx <= 0 ? layers.length - 1 : idx - 1;
    const layer = layers[newIdx];
    if (layer) {
      selectedRef.current = layer.id;
      onChange(layer.id);
    }
  }

  function handleNext() {
    const idx = layers.findIndex((l) => l.id === value);
    const newIdx = idx === -1 || idx >= layers.length - 1 ? 0 : idx + 1;
    const layer = layers[newIdx];
    if (layer) {
      selectedRef.current = layer.id;
      onChange(layer.id);
    }
  }

  function handleUndo() {
    revertFlips();
    selectedRef.current = committedRef.current;
    onChange(committedRef.current ?? null);
  }

  function handleRandom() {
    const index = getRandomIndex(layers.length, getCryptoRandomUint32());
    if (index === null) return;
    const layer = layers[index];
    if (layer) {
      selectedRef.current = layer.id;
      onChange(layer.id);
    }
  }

  return (
    <div className="relative" onKeyDown={handleKeyDown}>
      <div className="mb-1 text-sm font-medium text-gray-700">{label}</div>

      {/* Trigger */}
      <button
        type="button"
        onClick={() => {
          if (!open) {
            committedRef.current = value;
            selectedRef.current = value;
            committedFlipsRef.current = { h: isFlipH, v: isFlipV };
          }
          setOpen((v) => !v);
        }}
        className="flex w-full items-center gap-2 rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm shadow-sm hover:bg-gray-50 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
      >
        {isPresent(value) ? (
          <>
            <EmblemPreview
              emblem={triggerEmblem}
              colors={colors}
              backgrounds={backgrounds}
              foregrounds={foregrounds}
              size={64}
            />
            <span className="text-gray-700">#{value}</span>
          </>
        ) : (
          <span className="px-1 py-0.5 text-gray-400">Pick a layer…</span>
        )}
        <ChevronDownIcon className="ml-auto size-4 shrink-0 text-gray-400" />
      </button>

      {/* Backdrop */}
      {open && <div className="fixed inset-0 z-20" aria-hidden="true" onClick={revertAndClose} />}

      {/* Drawer */}
      <div
        className={`fixed inset-y-0 right-0 z-30 flex w-full flex-col bg-white shadow-xl transition-transform duration-200 ease-out sm:w-1/2 ${
          open ? 'translate-x-0' : 'pointer-events-none translate-x-full'
        }`}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-gray-200 px-4 py-3">
          <h2 className="text-sm font-semibold text-gray-700">{label}</h2>
          <button
            type="button"
            onClick={revertAndClose}
            className="rounded-md p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600 focus:outline-none"
          >
            <XMarkIcon className="size-5" />
          </button>
        </div>

        {/* Search + nav controls */}
        <div className="shrink-0 space-y-2 border-b border-gray-100 px-4 py-3">
          <input
            ref={searchRef}
            type="search"
            placeholder="Search by ID…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
            }}
            className="w-full rounded-md border border-gray-300 px-3 py-1.5 text-sm shadow-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none"
          />
          <div className="flex flex-wrap items-center gap-2">
            <span className="isolate inline-flex rounded-md">
              <button
                type="button"
                title="Previous layer"
                onClick={handlePrev}
                className="relative flex items-center gap-1 rounded-l-md border border-gray-300 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50 focus:z-10 focus:outline-none"
              >
                <ChevronLeftIcon className="size-4" />
                Prev
              </button>
              <button
                type="button"
                title="Next layer"
                onClick={handleNext}
                className="relative -ml-px flex items-center gap-1 rounded-r-md border border-gray-300 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50 focus:z-10 focus:outline-none"
              >
                Next
                <ChevronRightIcon className="size-4" />
              </button>
            </span>
            <span className="isolate inline-flex rounded-md">
              <button
                type="button"
                title="Flip horizontal"
                aria-pressed={isFlipH}
                onClick={() => {
                  onToggleFlag(flipHFlag);
                }}
                className={`relative flex items-center gap-1 rounded-l-md border px-2 py-1 text-xs focus:z-10 focus:outline-none ${
                  isFlipH
                    ? 'z-10 border-indigo-500 bg-indigo-50 text-indigo-700'
                    : 'border-gray-300 text-gray-600 hover:bg-gray-50'
                }`}
              >
                <ArrowsRightLeftIcon className="size-4" />
                Flip H
              </button>
              <button
                type="button"
                title="Flip vertical"
                aria-pressed={isFlipV}
                onClick={() => {
                  onToggleFlag(flipVFlag);
                }}
                className={`relative -ml-px flex items-center gap-1 rounded-r-md border px-2 py-1 text-xs focus:z-10 focus:outline-none ${
                  isFlipV
                    ? 'z-10 border-indigo-500 bg-indigo-50 text-indigo-700'
                    : 'border-gray-300 text-gray-600 hover:bg-gray-50'
                }`}
              >
                <ArrowsUpDownIcon className="size-4" />
                Flip V
              </button>
            </span>
            <div className="ml-auto flex items-center gap-1">
              <button
                type="button"
                title="Undo — revert to opened value"
                onClick={handleUndo}
                className="flex items-center gap-1 rounded-md border border-gray-300 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50 focus:outline-none"
              >
                <ArrowUturnLeftIcon className="size-4" />
                Undo
              </button>
              <button
                type="button"
                title="Random layer"
                onClick={handleRandom}
                className="flex items-center gap-1 rounded-md border border-gray-300 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50 focus:outline-none"
              >
                <SparklesIcon className="size-4" />
                Random
              </button>
              <button
                type="button"
                onClick={applyAndClose}
                className="flex items-center gap-1 rounded-md border border-transparent bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700 focus:outline-none"
              >
                <CheckIcon className="size-4" />
                Apply
              </button>
            </div>
          </div>
        </div>

        {/* Layer grid */}
        <div
          className="flex-1 overflow-y-auto p-3"
          onMouseLeave={() => {
            onChange(selectedRef.current ?? null);
          }}
        >
          <div className="grid grid-cols-[repeat(auto-fill,minmax(48px,1fr))] gap-2">
            {open &&
              filtered.map((layer) => {
                const isSelected = layer.id === value;
                const thumbEmblem = makeEmblemState(layerType, layer.id, colorIds, flags);
                return (
                  <LayerThumb
                    key={layer.id}
                    layer={layer}
                    thumbEmblem={thumbEmblem}
                    isSelected={isSelected}
                    colors={colors}
                    backgrounds={backgrounds}
                    foregrounds={foregrounds}
                    onMouseEnter={() => {
                      onChange(layer.id);
                    }}
                    onClick={() => {
                      handleSelect(layer.id);
                    }}
                  />
                );
              })}
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-gray-100 px-4 py-2">
          <p className="text-xs text-gray-400">
            {filtered.length < layers.length ? `${filtered.length} of ${layers.length}` : `${layers.length} layers`}
          </p>
          <button
            type="button"
            onClick={applyAndClose}
            className="flex items-center gap-1 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 focus:outline-none"
          >
            <CheckIcon className="size-4" />
            Apply
          </button>
        </div>
      </div>
    </div>
  );
}
