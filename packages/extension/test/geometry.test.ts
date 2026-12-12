import { describe, expect, it } from 'vitest';
import { fitSize, MAX_EDGE, MAX_PIXELS, regionShare, toCss, toImage, type Geometry } from '../src/tools/geometry.ts';

describe('sizing screenshots', () => {
  it('keeps a page that fits at its own size', () => {
    expect(fitSize({ width: 1280, height: 800 })).toEqual({ width: 1280, height: 800 });
  });

  it('shrinks a large page to fit both limits, keeping its shape', () => {
    for (const size of [
      { width: 1728, height: 1000 },
      { width: 2560, height: 1440 },
      { width: 800, height: 4000 }
    ]) {
      const fitted = fitSize(size);
      expect(Math.max(fitted.width, fitted.height)).toBeLessThanOrEqual(MAX_EDGE);
      expect(fitted.width * fitted.height).toBeLessThanOrEqual(MAX_PIXELS * 1.01);
      expect(fitted.width / fitted.height).toBeCloseTo(size.width / size.height, 1);
    }
  });
});

describe('mapping clicks', () => {
  const geometry: Geometry = { imageWidth: 1410, imageHeight: 816, cssWidth: 1728, cssHeight: 1000 };

  it('turns screenshot pixels into CSS pixels and back', () => {
    const css = toCss([705, 408], geometry);
    expect(css.x).toBeCloseTo(864);
    expect(css.y).toBeCloseTo(500);
    expect(toImage(css.x, css.y, geometry)).toEqual([705, 408]);
  });

  it('refuses a point off the screenshot, or one that is not a point', () => {
    expect(() => toCss([1500, 10], geometry)).toThrow(/outside the screenshot, which is 1410×816/);
    expect(() => toCss([1, 2, 3], geometry)).toThrow(/\[x, y\]/);
  });

  it('reads a zoom region in either corner order, clipped to the image', () => {
    expect(regionShare([705, 408, 0, 0], geometry)).toEqual({ left: 0, top: 0, width: 0.5, height: 0.5 });
    expect(regionShare([1000, 400, 2000, 900], geometry).width).toBeCloseTo(410 / 1410);
    expect(() => regionShare([10, 10, 11, 11], geometry)).toThrow(/empty/);
  });
});
