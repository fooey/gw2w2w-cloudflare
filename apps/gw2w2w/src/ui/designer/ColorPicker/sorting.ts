import type { Color } from '@repo/service-api/types';

export const SORT_OPTIONS = [
  { key: 'id', label: 'ID' },
  { key: 'name', label: 'Name' },
  { key: 'hue', label: 'Hue' },
  { key: 'chroma', label: 'Chroma' },
  { key: 'lightness', label: 'Light' },
  { key: 'red', label: 'R' },
  { key: 'green', label: 'G' },
  { key: 'blue', label: 'B' },
] as const;

export type SortKey = (typeof SORT_OPTIONS)[number]['key'];
export type SortDir = 'asc' | 'desc';

export interface SortEntry {
  key: SortKey;
  dir: SortDir;
}

interface Oklch {
  /** Perceptual lightness in [0, 1] */
  readonly l: number;
  /** Perceptual chroma (colorfulness), ~0 for neutrals up to ~0.33 for sRGB primaries */
  readonly c: number;
  /** Perceptual hue in [0, 360), rotated so sRGB reds start near 0° instead of wrapping across 0°/360° */
  readonly h: number;
  /** OKLab green–red opponent axis */
  readonly a: number;
  /** OKLab blue–yellow opponent axis */
  readonly b: number;
}

/** Colors below this OKLCH chroma read as achromatic (black/gray/white) and are grouped separately in Hue sort. */
const NEUTRAL_CHROMA_THRESHOLD = 0.025;
/** Floating-point epsilon below which OKLCH chroma is treated as exact zero (pure grays/black/white). */
const ZERO_CHROMA_EPSILON = 1e-4;
/** Rotate OKLCH hue so pure sRGB red (~29°) sits cleanly in band 0 without splitting crimson/red across top & bottom. */
const HUE_ROTATION_DEG = 15;
const HUE_BAND_COUNT = 16;
const HUE_BAND_WIDTH = 360 / HUE_BAND_COUNT;

function srgbToLinear(channel: number): number {
  const v = channel / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/**
 * Converts an sRGB triple (0–255) to perceptual OKLCH (CSS Color 4 / Björn Ottosson).
 *
 * The GW2 Color API's own hue/saturation/lightness fields are shader modifiers applied to base_rgb,
 * not the perceptual values of the rendered dye, so we derive OKLCH directly from `cloth.rgb`.
 */
export function rgbToOklch(rgb: readonly [number, number, number]): Oklch {
  const r = srgbToLinear(rgb[0]);
  const g = srgbToLinear(rgb[1]);
  const b = srgbToLinear(rgb[2]);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const okL = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const okA = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const okB = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;

  const c = Math.hypot(okA, okB);
  const rawHue = (Math.atan2(okB, okA) * 180) / Math.PI;
  const h = (((rawHue - HUE_ROTATION_DEG) % 360) + 360) % 360;

  return { l: okL, c, h, a: okA, b: okB };
}

const PRIMARY_TARGETS = {
  red: rgbToOklch([255, 0, 0]),
  green: rgbToOklch([0, 255, 0]),
  blue: rgbToOklch([0, 0, 255]),
} as const;

/** Perceptual Euclidean distance (ΔE) in 3D OKLab from a pure sRGB primary. */
function oklabDistance(oklch: Oklch, target: Oklch): number {
  return Math.hypot(oklch.l - target.l, oklch.a - target.a, oklch.b - target.b);
}

interface SortableColor {
  readonly color: Color;
  readonly oklch: Oklch;
}

function hueBand(oklch: Oklch): number {
  if (oklch.c < NEUTRAL_CHROMA_THRESHOLD) return -1;
  return Math.floor(oklch.h / HUE_BAND_WIDTH);
}

function compareByKey(a: SortableColor, b: SortableColor, key: SortKey): number {
  switch (key) {
    case 'id': {
      return a.color.id - b.color.id;
    }
    case 'name': {
      return a.color.name.localeCompare(b.color.name);
    }
    case 'hue': {
      // Neutrals (band -1) sort lowest (black -> white), followed by 16 perceptual hue bands
      // each ordered dark -> light so swatches form smooth bands instead of brightness confetti.
      const bandDiff = hueBand(a.oklch) - hueBand(b.oklch);
      if (bandDiff !== 0) return bandDiff;
      return a.oklch.l - b.oklch.l || a.oklch.c - b.oklch.c;
    }
    case 'chroma': {
      const aChroma = a.oklch.c < ZERO_CHROMA_EPSILON ? 0 : a.oklch.c;
      const bChroma = b.oklch.c < ZERO_CHROMA_EPSILON ? 0 : b.oklch.c;
      return aChroma - bChroma || a.oklch.l - b.oklch.l;
    }
    case 'lightness': {
      return a.oklch.l - b.oklch.l || a.oklch.h - b.oklch.h;
    }
    case 'red':
    case 'green':
    case 'blue': {
      const target = PRIMARY_TARGETS[key];
      const diff = oklabDistance(a.oklch, target) - oklabDistance(b.oklch, target);
      return diff || a.oklch.l - b.oklch.l;
    }
    default: {
      const exhaustive: never = key;
      throw new Error(`Unhandled sort key: ${String(exhaustive)}`);
    }
  }
}

export function sortColors(colors: Color[], sort: SortEntry | null): Color[] {
  if (!sort) return colors;
  const decorated: SortableColor[] = colors.map((color) => ({
    color,
    oklch: rgbToOklch(color.cloth.rgb),
  }));
  decorated.sort((a, b) => {
    const cmp = compareByKey(a, b, sort.key);
    return sort.dir === 'asc' ? cmp : -cmp;
  });
  return decorated.map((entry) => entry.color);
}
