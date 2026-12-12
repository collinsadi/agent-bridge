// Draws the extension's icons: an arch, the way through from an agent to the browser, in paper on an
// ink square, with the agent as a small square in the accent colour. No dependencies: each shape is a
// signed distance function, sampled 8×8 times in every pixel, and the result is written as PNG with
// node:zlib. Run with `npm run icons`; the PNGs are committed apart from this script.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

const INK = [0x1a, 0x1a, 0x17];
const PAPER = [0xf7, 0xf6, 0xf3];
const ACCENT = [0xc2, 0x3a, 0x08];
const OUT = path.join(import.meta.dirname, '..', 'packages', 'extension', 'icons');
const SAMPLES = 8;

// Shapes, in a 128-unit square with y pointing down. Negative distance is inside.

function roundedSquare(x, y, inset, radius) {
  const half = 64 - inset - radius;
  const qx = Math.abs(x - 64) - half;
  const qy = Math.abs(y - 64) - half;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

function box(x, y, left, top, right, bottom) {
  const qx = Math.abs(x - (left + right) / 2) - (right - left) / 2;
  const qy = Math.abs(y - (top + bottom) / 2) - (bottom - top) / 2;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0);
}

const ARCH = { x: 64, y: 66, outer: 38, inner: 19, foot: 98 };

function arch(x, y) {
  const { x: cx, y: cy, outer, inner, foot } = ARCH;
  const r = Math.hypot(x - cx, y - cy);
  const ring = Math.max(r - outer, inner - r, y - cy);
  const left = box(x, y, cx - outer, cy, cx - inner, foot);
  const right = box(x, y, cx + inner, cy, cx + outer, foot);
  return Math.min(ring, left, right);
}

const agent = (x, y) => box(x, y, 57, 84, 71, ARCH.foot);

/** The colour at a point of the design, or null where it is transparent. */
function colourAt(x, y, inset) {
  // Scaled in from the edge by the inset: the large icon keeps a margin, as stores ask.
  const scale = 128 / (128 - 2 * inset);
  const u = 64 + (x - 64) * scale;
  const v = 64 + (y - 64) * scale;
  if (roundedSquare(u, v, 0, 28) > 0) return null;
  if (agent(u, v) <= 0) return ACCENT;
  if (arch(u, v) <= 0) return PAPER;
  return INK;
}

function draw(size, inset) {
  const pixels = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const sum = [0, 0, 0];
      let covered = 0;
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const x = ((px + (sx + 0.5) / SAMPLES) / size) * 128;
          const y = ((py + (sy + 0.5) / SAMPLES) / size) * 128;
          const colour = colourAt(x, y, inset);
          if (!colour) continue;
          covered += 1;
          for (let channel = 0; channel < 3; channel += 1) sum[channel] += colour[channel];
        }
      }
      const offset = (py * size + px) * 4;
      if (covered) for (let channel = 0; channel < 3; channel += 1) pixels[offset + channel] = Math.round(sum[channel] / covered);
      pixels[offset + 3] = Math.round((covered / (SAMPLES * SAMPLES)) * 255);
    }
  }
  return png(size, pixels);
}

// PNG: an 8-bit RGBA image, each row unfiltered.

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(size, pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) pixels.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

mkdirSync(OUT, { recursive: true });
// The 128 pixel icon is drawn 96 pixels across with a clear margin, as the Chrome Web Store asks;
// the small ones fill their square, for the toolbar.
for (const [size, inset] of [
  [16, 0],
  [32, 0],
  [48, 0],
  [128, 16]
]) {
  const file = path.join(OUT, `icon-${size}.png`);
  writeFileSync(file, draw(size, inset));
  console.log(`Drew ${path.relative(process.cwd(), file)}.`);
}
