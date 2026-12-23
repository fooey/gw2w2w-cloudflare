import { describe, expect, it } from 'vitest';

import type { Color } from '@repo/service-api/types';

import { rgbToOklab, sortColors } from './sorting';

function makeColor(id: number, name: string, rgb: [number, number, number]): Color {
  const material: Color['cloth'] = { brightness: 0, contrast: 0, hue: 0, saturation: 0, lightness: 0, rgb };
  return { id, name, base_rgb: rgb, cloth: material, leather: material, metal: material, categories: [] };
}

describe('rgbToOklab', () => {
  it('ranks bright yellow perceptually lighter than pure blue', () => {
    const blue = rgbToOklab([0, 0, 255]);
    const yellow = rgbToOklab([255, 255, 0]);

    expect(yellow.lightness).toBeGreaterThan(blue.lightness + 0.4);
  });

  it('gives near-black and near-white low chroma compared to vivid colors', () => {
    const nearBlack = rgbToOklab([18, 0, 42]);
    const nearWhite = rgbToOklab([240, 245, 255]);
    const vividRed = rgbToOklab([238, 37, 0]);

    expect(nearBlack.chroma).toBeLessThan(vividRed.chroma / 2);
    expect(nearWhite.chroma).toBeLessThan(vividRed.chroma / 5);
  });
});

describe('sortColors', () => {
  it('sorts by id and name directly in ascending and descending order', () => {
    const colors = [
      makeColor(10, 'Crimson', [200, 10, 10]),
      makeColor(2, 'Abyss', [0, 0, 0]),
      makeColor(5, 'Cobalt', [10, 40, 200]),
    ];

    expect(sortColors(colors, { key: 'id', dir: 'asc' }).map((c) => c.id)).toStrictEqual([2, 5, 10]);
    expect(sortColors(colors, { key: 'id', dir: 'desc' }).map((c) => c.id)).toStrictEqual([10, 5, 2]);
    expect(sortColors(colors, { key: 'name', dir: 'asc' }).map((c) => c.name)).toStrictEqual([
      'Abyss',
      'Cobalt',
      'Crimson',
    ]);
    expect(sortColors(colors, { key: 'name', dir: 'desc' }).map((c) => c.name)).toStrictEqual([
      'Crimson',
      'Cobalt',
      'Abyss',
    ]);
  });

  it('places neutrals lowest (black to white) before chromatic hue bands in ascending Hue sort', () => {
    const colors = [
      makeColor(1, 'Bright Red', [230, 30, 30]),
      makeColor(2, 'White', [255, 255, 255]),
      makeColor(3, 'Dark Red', [90, 10, 10]),
      makeColor(4, 'Black', [0, 0, 0]),
      makeColor(5, 'Mid Gray', [128, 128, 128]),
      makeColor(6, 'Blue', [20, 80, 220]),
    ];

    const asc = sortColors(colors, { key: 'hue', dir: 'asc' }).map((c) => c.name);
    const desc = sortColors(colors, { key: 'hue', dir: 'desc' }).map((c) => c.name);

    expect(asc).toStrictEqual(['Black', 'Mid Gray', 'White', 'Dark Red', 'Bright Red', 'Blue']);
    expect(desc).toStrictEqual(['Blue', 'Bright Red', 'Dark Red', 'White', 'Mid Gray', 'Black']);
  });

  it('orders neutrals by lightness and ranks vivid dyes above near-blacks and pastels in Chroma sort', () => {
    const colors = [
      makeColor(1, 'Near Black Navy', [0, 0, 45]),
      makeColor(2, 'White', [255, 255, 255]),
      makeColor(3, 'Vivid Red', [240, 20, 10]),
      makeColor(4, 'Black', [0, 0, 0]),
      makeColor(5, 'Ice Tint', [240, 246, 255]),
    ];

    const sorted = sortColors(colors, { key: 'chroma', dir: 'asc' }).map((c) => c.name);

    expect(sorted).toStrictEqual(['Black', 'White', 'Ice Tint', 'Near Black Navy', 'Vivid Red']);
  });

  it('sorts Light perceptually so dark royal blue comes before bright yellow', () => {
    const colors = [
      makeColor(1, 'Yellow', [255, 255, 0]),
      makeColor(2, 'Black', [0, 0, 0]),
      makeColor(3, 'Blue', [0, 0, 255]),
      makeColor(4, 'White', [255, 255, 255]),
    ];

    const sorted = sortColors(colors, { key: 'lightness', dir: 'asc' }).map((c) => c.name);

    expect(sorted).toStrictEqual(['Black', 'Blue', 'Yellow', 'White']);
  });

  it('sorts R, G, B by OKLab perceptual distance from pure primary (closest first ascending)', () => {
    const colors = [
      makeColor(1, 'Pure Red', [255, 0, 0]),
      makeColor(2, 'White', [255, 255, 255]),
      makeColor(3, 'Cyan', [0, 255, 255]),
      makeColor(4, 'Black', [0, 0, 0]),
      makeColor(5, 'Orange', [255, 128, 0]),
      makeColor(6, 'Pure Green', [0, 255, 0]),
      makeColor(7, 'Pure Blue', [0, 0, 255]),
    ];

    const redAsc = sortColors(colors, { key: 'red', dir: 'asc' }).map((c) => c.name);

    expect(redAsc[0]).toBe('Pure Red');
    expect(redAsc[1]).toBe('Orange');
    expect(redAsc.indexOf('Orange')).toBeLessThan(redAsc.indexOf('White'));
    expect(redAsc.indexOf('Orange')).toBeLessThan(redAsc.indexOf('Cyan'));
    expect(redAsc.at(-1)).toBe('Black');

    expect(sortColors(colors, { key: 'green', dir: 'asc' }).map((c) => c.name)[0]).toBe('Pure Green');
    expect(sortColors(colors, { key: 'blue', dir: 'asc' }).map((c) => c.name)[0]).toBe('Pure Blue');
  });
});
