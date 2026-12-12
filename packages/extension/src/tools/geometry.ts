// Screenshots are sized so an agent sees the whole page without the image being shrunk again on its
// way in, and the agent's clicks, in that image's pixels, are mapped back to the page's CSS pixels.

/** The longest edge, and the most pixels, an image may have. */
export const MAX_EDGE = 1568;
export const MAX_PIXELS = 1_150_000;

export interface Size {
  width: number;
  height: number;
}

/** How a screenshot's pixels relate to the page's: the image's size, and the CSS size it shows. */
export interface Geometry {
  imageWidth: number;
  imageHeight: number;
  cssWidth: number;
  cssHeight: number;
}

export function fitSize({ width, height }: Size): Size {
  if (width <= 0 || height <= 0) return { width: 1, height: 1 };
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export class GeometryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeometryError';
  }
}

/** A point in screenshot pixels, as a point in CSS pixels. */
export function toCss(point: unknown, geometry: Geometry, name = 'coordinate'): { x: number; y: number } {
  if (!Array.isArray(point) || point.length !== 2 || !point.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    throw new GeometryError(`${name} must be [x, y].`);
  }
  const [x, y] = point as [number, number];
  if (x < 0 || y < 0 || x > geometry.imageWidth || y > geometry.imageHeight) {
    throw new GeometryError(`${name} [${x}, ${y}] is outside the screenshot, which is ${geometry.imageWidth}×${geometry.imageHeight}.`);
  }
  return { x: (x * geometry.cssWidth) / geometry.imageWidth, y: (y * geometry.cssHeight) / geometry.imageHeight };
}

/** A point in CSS pixels, as a point in screenshot pixels. */
export function toImage(x: number, y: number, geometry: Geometry): [number, number] {
  return [Math.round((x * geometry.imageWidth) / geometry.cssWidth), Math.round((y * geometry.imageHeight) / geometry.cssHeight)];
}

/** A region [x0, y0, x1, y1] in screenshot pixels, as a share of the image: left, top, width, height from 0 to 1. */
export function regionShare(region: unknown, geometry: Geometry): { left: number; top: number; width: number; height: number } {
  if (!Array.isArray(region) || region.length !== 4 || !region.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    throw new GeometryError('region must be [x0, y0, x1, y1].');
  }
  const [a, b, c, d] = region as [number, number, number, number];
  const x0 = Math.max(0, Math.min(a, c));
  const y0 = Math.max(0, Math.min(b, d));
  const x1 = Math.min(geometry.imageWidth, Math.max(a, c));
  const y1 = Math.min(geometry.imageHeight, Math.max(b, d));
  if (x1 - x0 < 4 || y1 - y0 < 4) throw new GeometryError('region is empty, or outside the screenshot.');
  return {
    left: x0 / geometry.imageWidth,
    top: y0 / geometry.imageHeight,
    width: (x1 - x0) / geometry.imageWidth,
    height: (y1 - y0) / geometry.imageHeight
  };
}
