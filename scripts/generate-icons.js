#!/usr/bin/env node
"use strict";
/*
 * generate-icons.js — regenerates all app icons without any image dependency.
 *
 * Draws a ">_" terminal-prompt glyph on a dark rounded square and writes:
 *   build/icon.png        512x512  (electron-builder source icon; .ico for
 *                                   Windows is derived from it automatically)
 *   assets/icon.png       256x256  (BrowserWindow icon on Linux)
 *   assets/tray.png        32x32   (tray icon)
 *   assets/tray@2x.png     64x64   (tray icon, HiDPI)
 *
 * Run with: npm run icons
 */

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

// ---------------------------------------------------------------------------
// Minimal PNG encoder (RGBA, 8-bit, no interlace)
// ---------------------------------------------------------------------------

function crc32(buf) {
  if (!crc32.table) {
    crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crc32.table[n] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = crc32.table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  // Raw scanlines, each prefixed with filter byte 0 (None).
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0;
    rgba.copy(raw, y * (1 + width * 4) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// Painter: signed-distance shapes with 1px anti-aliasing
// ---------------------------------------------------------------------------

const clamp01 = (v) => Math.max(0, Math.min(1, v));

// Distance from point (px,py) to segment (ax,ay)-(bx,by).
function distSegment(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const t = clamp01(((px - ax) * abx + (py - ay) * aby) / (abx * abx + aby * aby || 1));
  return Math.hypot(px - (ax + t * abx), py - (ay + t * aby));
}

// Signed distance to a rounded rectangle centered at (cx,cy).
function distRoundRect(px, py, cx, cy, halfW, halfH, radius) {
  const qx = Math.abs(px - cx) - (halfW - radius);
  const qy = Math.abs(py - cy) - (halfH - radius);
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - radius;
}

function drawIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const S = size;
  const aa = 1.0; // anti-alias width in pixels

  // Background colors (vertical gradient) and glyph colors.
  const bgTop = [38, 50, 74];
  const bgBottom = [15, 20, 31];
  const chevron = [86, 182, 255]; // accent blue ">"
  const bar = [232, 238, 246]; // near-white "_"

  // Glyph geometry in normalized [0..1] coordinates.
  const stroke = 0.085 * S;
  const chevA = [0.28 * S, 0.335 * S];
  const chevM = [0.5 * S, 0.5 * S];
  const chevB = [0.28 * S, 0.665 * S];
  const barA = [0.575 * S, 0.655 * S];
  const barB = [0.745 * S, 0.655 * S];

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const X = x + 0.5;
      const Y = y + 0.5;

      // Rounded-square background coverage.
      const dBg = distRoundRect(X, Y, S / 2, S / 2, 0.47 * S, 0.47 * S, 0.16 * S);
      const bgCov = clamp01(0.5 - dBg / aa);

      const t = y / S;
      let r = bgTop[0] + (bgBottom[0] - bgTop[0]) * t;
      let g = bgTop[1] + (bgBottom[1] - bgTop[1]) * t;
      let b = bgTop[2] + (bgBottom[2] - bgTop[2]) * t;

      // ">" chevron (two strokes with round caps).
      const dChev = Math.min(
        distSegment(X, Y, chevA[0], chevA[1], chevM[0], chevM[1]),
        distSegment(X, Y, chevM[0], chevM[1], chevB[0], chevB[1])
      );
      const chevCov = clamp01(0.5 + (stroke / 2 - dChev) / aa);

      // "_" bar.
      const dBar = distSegment(X, Y, barA[0], barA[1], barB[0], barB[1]);
      const barCov = clamp01(0.5 + (stroke / 2 - dBar) / aa);

      // Composite glyphs over the background (clipped to it).
      if (chevCov > 0) {
        r = r + (chevron[0] - r) * chevCov;
        g = g + (chevron[1] - g) * chevCov;
        b = b + (chevron[2] - b) * chevCov;
      }
      if (barCov > 0) {
        r = r + (bar[0] - r) * barCov;
        g = g + (bar[1] - g) * barCov;
        b = b + (bar[2] - b) * barCov;
      }

      const i = (y * S + x) * 4;
      buf[i] = Math.round(r);
      buf[i + 1] = Math.round(g);
      buf[i + 2] = Math.round(b);
      buf[i + 3] = Math.round(255 * bgCov);
    }
  }
  return buf;
}

function writeIcon(file, size) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, encodePng(size, size, drawIcon(size)));
  console.log(`wrote ${file} (${size}x${size})`);
}

const root = path.join(__dirname, "..");
writeIcon(path.join(root, "build", "icon.png"), 512);
writeIcon(path.join(root, "assets", "icon.png"), 256);
writeIcon(path.join(root, "assets", "tray.png"), 32);
writeIcon(path.join(root, "assets", "tray@2x.png"), 64);
