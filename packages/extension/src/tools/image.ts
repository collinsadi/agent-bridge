// Image work in the service worker: decode a screenshot, crop and scale it, and encode it as JPEG.

import type { Size } from './geometry.ts';

export const JPEG_QUALITY = 0.85;

export async function decode(base64: string, mimeType: string): Promise<ImageBitmap> {
  const blob = await (await fetch(`data:${mimeType};base64,${base64}`)).blob();
  return createImageBitmap(blob);
}

/** Draws a part of the image (shares of its width and height) at the given size, as base64 JPEG. */
export async function render(
  bitmap: ImageBitmap,
  part: { left: number; top: number; width: number; height: number },
  size: Size
): Promise<string> {
  const canvas = new OffscreenCanvas(size.width, size.height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('The browser has no 2D canvas for the screenshot.');
  context.imageSmoothingQuality = 'high';
  context.drawImage(
    bitmap,
    part.left * bitmap.width,
    part.top * bitmap.height,
    part.width * bitmap.width,
    part.height * bitmap.height,
    0,
    0,
    size.width,
    size.height
  );
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
  return toBase64(new Uint8Array(await blob.arrayBuffer()));
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}
