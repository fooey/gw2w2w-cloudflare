import {
  ArrowUturnLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  SparklesIcon,
  XMarkIcon,
} from '@heroicons/react/20/solid';
import { matchSorter } from 'match-sorter';
import { useEffect, useRef, useState } from 'react';

import type { Color } from '@repo/service-api/types';
import { isNil } from '@repo/utils';

import { getCryptoRandomUint32, getRandomIndex } from '#ui/designer/random';

import type { SortEntry } from './sorting';
import { HUE_CATEGORIES, RARITY_CATEGORIES } from './filtering';
import { SORT_OPTIONS, sortColors } from './sorting';

interface ColorPickerProps {
  colors: Color[];
  label?: string;
  value?: number | null;
  onChange?: (colorId: number | null) => void;
}

export function ColorPicker({ colors, label = 'Color', value, onChange }: ColorPickerProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [activeHue, setActiveHue] = useState<string | null>(null);
  const [activeRarity, setActiveRarity] = useState<string | null>(null);
  const [sort, setSort] = useState<SortEntry | null>({ key: 'hue', dir: 'asc' });
  const committedRef = useRef(value);
  const selectedRef = useRef(value);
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

  const selected = colors.find((c) => c.id === value);

  const filtered = (() => {
    const searched = search ? matchSorter(colors, search, { keys: ['name'] }) : colors;
    const result = searched.filter((c) => {
      const matchesHue = isNil(activeHue) || c.categories.includes(activeHue);
      const matchesRarity = isNil(activeRarity) || c.categories.includes(activeRarity);
      return matchesHue && matchesRarity;
    });
    return sortColors(result, sort);
  })();

  function handleSelect(colorId: number) {
    committedRef.current = colorId;
    selectedRef.current = colorId;
    onChange?.(colorId);
    setOpen(false);
    setSearch('');
  }

  function revertAndClose() {
    selectedRef.current = committedRef.current;
    onChange?.(committedRef.current ?? null);
    setOpen(false);
    setSearch('');
  }

  function applyAndClose() {
    committedRef.current = value;
    selectedRef.current = value;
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
    const idx = filtered.findIndex((c) => c.id === value);
    const newIdx = idx <= 0 ? filtered.length - 1 : idx - 1;
    const color = filtered[newIdx];
    if (color) {
      selectedRef.current = color.id;
      onChange?.(color.id);
    }
  }

  function handleNext() {
    const idx = filtered.findIndex((c) => c.id === value);
    const newIdx = idx === -1 || idx >= filtered.length - 1 ? 0 : idx + 1;
    const color = filtered[newIdx];
    if (color) {
      selectedRef.current = color.id;
      onChange?.(color.id);
    }
  }

  function handleUndo() {
    selectedRef.current = committedRef.current;
    onChange?.(committedRef.current ?? null);
  }

  function handleRandom() {
    const index = getRandomIndex(filtered.length, getCryptoRandomUint32());
    if (index === null) return;
    const color = filtered[index];
    if (color) {
      selectedRef.current = color.id;
      onChange?.(color.id);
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
          }
          setOpen((v) => !v);
        }}
        className="flex w-full items-center gap-2 rounded-md border border-gray-300 bg-white px-3 py-2 text-sm shadow-sm hover:bg-gray-50 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
      >
        {selected ? (
          <>
            <span
              className="inline-block size-16 rounded border border-gray-200 shadow-sm"
              style={{ backgroundColor: `rgb(${selected.cloth.rgb.join(',')})` }}
            />
            <span className="text-gray-800">{selected.name}</span>
          </>
        ) : (
          <span className="text-gray-400">Pick a color…</span>
        )}
        <ChevronDownIcon className="ml-auto size-4 text-gray-400" />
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

        {/* Filters */}
        <div className="shrink-0 space-y-2 border-b border-gray-100 px-4 py-3">
          {/* Search */}
          <div className="relative">
            <input
              ref={searchRef}
              type="search"
              placeholder="Search colors…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
              }}
              className="w-full rounded-md border border-gray-300 py-1.5 pr-7 pl-3 text-sm shadow-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                }}
                className="absolute inset-y-0 right-1 flex items-center px-1 text-gray-400 hover:text-gray-600"
                aria-label="Clear search"
              >
                <XMarkIcon className="size-3.5" />
              </button>
            )}
          </div>

          {/* Nav controls */}
          <div className="flex flex-wrap items-center gap-2 border-b border-gray-200 pt-1 pb-2">
            <span className="isolate inline-flex rounded-md">
              <button
                type="button"
                title="Previous color"
                onClick={handlePrev}
                className="relative flex items-center gap-1 rounded-l-md border border-gray-300 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50 focus:z-10 focus:outline-none"
              >
                <ChevronLeftIcon className="size-4" />
                Prev
              </button>
              <button
                type="button"
                title="Next color"
                onClick={handleNext}
                className="relative -ml-px flex items-center gap-1 rounded-r-md border border-gray-300 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50 focus:z-10 focus:outline-none"
              >
                Next
                <ChevronRightIcon className="size-4" />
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
                title="Random color"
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

          {/* Hue filter */}
          <div className="flex items-start gap-2">
            <span className="mt-0.5 w-10 shrink-0 text-xs text-gray-500">Hue:</span>
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                onClick={() => {
                  setActiveHue(null);
                }}
                className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${isNil(activeHue) ? 'bg-gray-800 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
              >
                All
              </button>
              {HUE_CATEGORIES.map((hue) => (
                <button
                  key={hue}
                  type="button"
                  onClick={() => {
                    setActiveHue(activeHue === hue ? null : hue);
                  }}
                  className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${activeHue === hue ? 'bg-gray-800 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                >
                  {hue}
                </button>
              ))}
            </div>
          </div>

          {/* Rarity filter */}
          <div className="flex items-start gap-2">
            <span className="mt-0.5 w-10 shrink-0 text-xs text-gray-500">Rarity:</span>
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                onClick={() => {
                  setActiveRarity(null);
                }}
                className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${isNil(activeRarity) ? 'bg-gray-800 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
              >
                Any
              </button>
              {RARITY_CATEGORIES.map((rarity) => (
                <button
                  key={rarity}
                  type="button"
                  onClick={() => {
                    setActiveRarity(activeRarity === rarity ? null : rarity);
                  }}
                  className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${activeRarity === rarity ? 'bg-gray-800 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                >
                  {rarity}
                </button>
              ))}
            </div>
          </div>

          {/* Sort */}
          <div className="flex items-start gap-2">
            <span className="mt-0.5 w-10 shrink-0 text-xs text-gray-500">Sort:</span>
            <div className="flex flex-wrap gap-1">
              {SORT_OPTIONS.map(({ key, label: optionLabel }) => {
                const active = sort?.key === key ? sort : null;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setSort((prev) => {
                        if (prev?.key !== key) return { key, dir: 'asc' };
                        if (prev.dir === 'asc') return { key, dir: 'desc' };
                        return null;
                      });
                    }}
                    className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${
                      active ? 'bg-gray-800 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                    }`}
                  >
                    {optionLabel}
                    {active ? (active.dir === 'asc' ? ' ↑' : ' ↓') : ''}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Swatch grid */}
        <div
          className="flex-1 overflow-y-auto p-4 pr-3"
          onMouseLeave={() => {
            onChange?.(selectedRef.current ?? null);
          }}
        >
          <div className="grid grid-cols-[repeat(auto-fill,minmax(1.5rem,1fr))] gap-1">
            {filtered.map((color) => {
              const isSelected = color.id === value;
              return (
                <button
                  key={color.id}
                  title={color.name}
                  type="button"
                  onMouseEnter={() => {
                    onChange?.(color.id);
                  }}
                  onClick={() => {
                    handleSelect(color.id);
                  }}
                  className={`size-6 rounded-sm border transition-transform hover:z-10 hover:scale-125 focus:outline-none ${
                    isSelected
                      ? 'border-indigo-500 ring-2 ring-indigo-500 ring-offset-1'
                      : 'border-gray-200 hover:border-gray-400'
                  }`}
                  style={{ backgroundColor: `rgb(${color.cloth.rgb.join(',')})` }}
                />
              );
            })}
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-gray-100 px-4 py-2">
          <p className="text-xs text-gray-400">{filtered.length} colors</p>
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
