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

interface OklabColor {
  /** Perceptual lightness in [0, 1] */
  readonly lightness: number;
  /** Perceptual chroma (colorfulness), ~0 for neutrals up to ~0.33 for sRGB primaries */
  readonly chroma: number;
  /** Perceptual hue in [0, 360), rotated so sRGB reds start near 0° instead of wrapping across 0°/360° */
  readonly hue: number;
  /** OKLab green–red opponent axis */
  readonly labA: number;
  /** OKLab blue–yellow opponent axis */
  readonly labB: number;
}

/** Colors below this OKLCH chroma read as achromatic (black/gray/white) and are grouped separately in Hue sort. */
const NEUTRAL_CHROMA_THRESHOLD = 0.025;
/** Floating-point epsilon below which OKLCH chroma is treated as exact zero (pure grays/black/white). */
const ZERO_CHROMA_EPSILON = 1e-4;
/** Band index assigned to achromatic neutrals so they sort lowest (before band 0 reds) in Hue sort. */
const NEUTRAL_HUE_BAND = -1;
/** Rotate OKLCH hue so pure sRGB red (~29°) sits cleanly in band 0 without splitting crimson/red across top & bottom. */
const HUE_ROTATION_DEG = 15;
const DEGREES_PER_CIRCLE = 360;
const RAD_TO_DEG = 180 / Math.PI;
const HUE_BAND_COUNT = 16;
const HUE_BAND_WIDTH = DEGREES_PER_CIRCLE / HUE_BAND_COUNT;

function srgbToLinear(channel: number): number {
  const normalized = channel / 255;
  // IEC 61966-2-1 sRGB electro-optical transfer function (EOTF)
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

/**
 * Converts an sRGB triple (0–255) to perceptual OKLab / OKLCH (CSS Color 4 / Björn Ottosson).
 *
 * The GW2 Color API's own hue/saturation/lightness fields are shader modifiers applied to base_rgb,
 * not the perceptual values of the rendered dye, so we derive OKLab directly from `cloth.rgb`.
 */
export function rgbToOklab(rgb: readonly [number, number, number]): OklabColor {
  const linearR = srgbToLinear(rgb[0]);
  const linearG = srgbToLinear(rgb[1]);
  const linearB = srgbToLinear(rgb[2]);

  // Linear sRGB -> LMS cone responses (Ottosson M1)
  const lmsL = Math.cbrt(0.4122214708 * linearR + 0.5363325363 * linearG + 0.0514459929 * linearB);
  const lmsM = Math.cbrt(0.2119034982 * linearR + 0.6806995451 * linearG + 0.1073969566 * linearB);
  const lmsS = Math.cbrt(0.0883024619 * linearR + 0.2817188376 * linearG + 0.6299787005 * linearB);

  // Cube-root LMS -> OKLab (L, a, b) (Ottosson M2)
  const lightness = 0.2104542553 * lmsL + 0.793617785 * lmsM - 0.0040720468 * lmsS;
  const labA = 1.9779984951 * lmsL - 2.428592205 * lmsM + 0.4505937099 * lmsS;
  const labB = 0.0259040371 * lmsL + 0.7827717662 * lmsM - 0.808675766 * lmsS;

  const chroma = Math.hypot(labA, labB);
  const rawHue = Math.atan2(labB, labA) * RAD_TO_DEG;
  const hue = (((rawHue - HUE_ROTATION_DEG) % DEGREES_PER_CIRCLE) + DEGREES_PER_CIRCLE) % DEGREES_PER_CIRCLE;

  return { lightness, chroma, hue, labA, labB };
}

const PRIMARY_TARGETS = {
  red: rgbToOklab([255, 0, 0]),
  green: rgbToOklab([0, 255, 0]),
  blue: rgbToOklab([0, 0, 255]),
} as const;

/** Perceptual Euclidean distance (ΔE) in 3D OKLab from a pure sRGB primary. */
function oklabDistance(color: OklabColor, target: OklabColor): number {
  return Math.hypot(color.lightness - target.lightness, color.labA - target.labA, color.labB - target.labB);
}

interface SortableColor {
  readonly color: Color;
  readonly oklab: OklabColor;
}

function hueBand(color: OklabColor): number {
  if (color.chroma < NEUTRAL_CHROMA_THRESHOLD) return NEUTRAL_HUE_BAND;
  return Math.floor(color.hue / HUE_BAND_WIDTH);
}

type PerceptualSortKey = Exclude<SortKey, 'id' | 'name'>;

function comparePerceptual(a: SortableColor, b: SortableColor, key: PerceptualSortKey): number {
  switch (key) {
    case 'hue': {
      // Neutrals sort lowest (black -> white), followed by 16 perceptual hue bands
      // each ordered dark -> light so swatches form smooth bands instead of brightness confetti.
      const bandDiff = hueBand(a.oklab) - hueBand(b.oklab);
      if (bandDiff !== 0) return bandDiff;
      return a.oklab.lightness - b.oklab.lightness || a.oklab.chroma - b.oklab.chroma;
    }
    case 'chroma': {
      const aChroma = a.oklab.chroma < ZERO_CHROMA_EPSILON ? 0 : a.oklab.chroma;
      const bChroma = b.oklab.chroma < ZERO_CHROMA_EPSILON ? 0 : b.oklab.chroma;
      return aChroma - bChroma || a.oklab.lightness - b.oklab.lightness;
    }
    case 'lightness': {
      return a.oklab.lightness - b.oklab.lightness || a.oklab.hue - b.oklab.hue;
    }
    case 'red':
    case 'green':
    case 'blue': {
      const target = PRIMARY_TARGETS[key];
      const diff = oklabDistance(a.oklab, target) - oklabDistance(b.oklab, target);
      return diff || a.oklab.lightness - b.oklab.lightness;
    }
    default: {
      const exhaustive: never = key;
      throw new Error(`Unhandled sort key: ${String(exhaustive)}`);
    }
  }
}

export function sortColors(colors: Color[], sort: SortEntry | null): Color[] {
  if (!sort) return colors;
  const dir = sort.dir === 'asc' ? 1 : -1;

  if (sort.key === 'id') {
    return colors.toSorted((a, b) => (a.id - b.id) * dir);
  }
  if (sort.key === 'name') {
    return colors.toSorted((a, b) => a.name.localeCompare(b.name) * dir);
  }

  const { key } = sort;
  const decorated: SortableColor[] = colors.map((color) => ({
    color,
    oklab: rgbToOklab(color.cloth.rgb),
  }));
  decorated.sort((a, b) => comparePerceptual(a, b, key) * dir);
  return decorated.map((entry) => entry.color);
}
