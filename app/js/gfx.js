// Same drawing code as firmware/main/gfx.c, line for line, so the preview is exact.
// Check they still match: node tools/parity.mjs
import { FONT, BIG_DIGITS, SINE, ATAN } from './assets.js';

export const W = 128;
export const H = 64;
export const BLACK = 0;
export const WHITE = 1;
export const INVERT = 2;

export const fb = new Uint8Array((W * H) / 8);
let cx0 = 0;
let cy0 = 0;
let cx1 = W;
let cy1 = H;

// C's integer division.
export const div = (a, b) => Math.trunc(a / b) + 0;

export function unclip() { cx0 = 0; cy0 = 0; cx1 = W; cy1 = H; }

export function clip(x, y, w, h) {
  cx0 = x < 0 ? 0 : x;
  cy0 = y < 0 ? 0 : y;
  cx1 = x + w > W ? W : x + w;
  cy1 = y + h > H ? H : y + h;
}

export function clear() {
  fb.fill(0);
  unclip();
}

export function px(x, y, color) {
  if (x < cx0 || y < cy0 || x >= cx1 || y >= cy1) return;
  const i = x + (y >> 3) * W;
  const m = 1 << (y & 7);
  if (color === WHITE) fb[i] |= m;
  else if (color === BLACK) fb[i] &= ~m;
  else fb[i] ^= m;
}

export function rect(x, y, w, h, color) {
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) px(x + i, y + j, color);
}

const LO_X = -8;
const LO_Y = -8;
const HI_X = 135;
const HI_Y = 71;

const outcode = (x, y) => (x < LO_X) | ((x > HI_X) << 1) | ((y < LO_Y) << 2) | ((y > HI_Y) << 3);

function clipLine(x0, y0, x1, y1) {
  let a = outcode(x0, y0);
  let b = outcode(x1, y1);
  for (let guard = 0; guard < 8; guard++) {
    if (!(a | b)) return [x0, y0, x1, y1];
    if (a & b) return null;
    const code = a || b;
    let x;
    let y;
    const dx = x1 - x0;
    const dy = y1 - y0;
    if (code & 3) {
      x = code & 1 ? LO_X : HI_X;
      y = y0 + div(dy * (x - x0), dx);
    } else {
      y = code & 4 ? LO_Y : HI_Y;
      x = x0 + div(dx * (y - y0), dy);
    }
    if (code === a) { x0 = x; y0 = y; a = outcode(x, y); } else { x1 = x; y1 = y; b = outcode(x, y); }
  }
  return null;
}

function brush(x, y, width, color) {
  if (width <= 1) { px(x, y, color); return; }
  const o = div(width - 1, 2);
  for (let j = 0; j < width; j++) {
    for (let i = 0; i < width; i++) {
      if (width >= 3 && (i === 0 || i === width - 1) && (j === 0 || j === width - 1)) continue;
      px(x - o + i, y - o + j, color);
    }
  }
}

function walk(ax, ay, bx, by, width, color, gap, size, run) {
  const clipped = clipLine(ax, ay, bx, by);
  if (!clipped) return;
  let [x0, y0] = clipped;
  const [, , x1, y1] = clipped;
  const dx = Math.abs(x1 - x0);
  const sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0);
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    if (!run) {
      brush(x0, y0, width, color);
    } else {
      if (run.n % gap === 0) rect(x0, y0, size, size, color);
      run.n++;
    }
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}

export const line = (x0, y0, x1, y1, width, color) => walk(x0, y0, x1, y1, width, color, 1, 1, null);
export const dots = (x0, y0, x1, y1, gap, size, color, run) => walk(x0, y0, x1, y1, 1, color, gap, size, run);

export function tri(x0, y0, x1, y1, x2, y2, color) {
  if (y1 < y0) { [x0, x1] = [x1, x0]; [y0, y1] = [y1, y0]; }
  if (y2 < y0) { [x0, x2] = [x2, x0]; [y0, y2] = [y2, y0]; }
  if (y2 < y1) { [x1, x2] = [x2, x1]; [y1, y2] = [y2, y1]; }
  for (let y = y0; y <= y2; y++) {
    const a = y2 === y0 ? x0 : x0 + div((x2 - x0) * (y - y0), y2 - y0);
    let b;
    if (y < y1) b = x0 + div((x1 - x0) * (y - y0), y1 - y0);
    else b = y2 === y1 ? x1 : x1 + div((x2 - x1) * (y - y1), y2 - y1);
    const hi = a < b ? b : a;
    for (let x = a < b ? a : b; x <= hi; x++) px(x, y, color);
  }
}

export function disc(cx, cy, r, color) {
  for (let y = -r; y <= r; y++) {
    for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r + r) px(cx + x, cy + y, color);
  }
}

export function ring(cx, cy, r, color) {
  const inner = (r - 1) * (r - 1) + (r - 1);
  for (let y = -r; y <= r; y++) {
    for (let x = -r; x <= r; x++) {
      const d = x * x + y * y;
      if (d <= r * r + r && d > inner) px(cx + x, cy + y, color);
    }
  }
}

export const textW = (s, scale) => (s.length ? (s.length * 6 - 1) * scale : 0);

export function text(x, y, s, scale, color) {
  for (let k = 0; k < s.length; k++, x += 6 * scale) {
    const ch = s.charCodeAt(k);
    if (ch < 32 || ch > 122) continue;
    for (let col = 0; col < 5; col++) {
      const bits = FONT[ch - 32][col];
      for (let row = 0; row < 7; row++) {
        if (bits & (1 << row)) rect(x + col * scale, y + row * scale, scale, scale, color);
      }
    }
  }
}

export const center = (cx, y, s, scale, color) => text(cx - div(textW(s, scale), 2), y, s, scale, color);

export function bigW(s, scale) {
  let w = 0;
  for (const c of s) w += (c === '.' ? 3 : 10) + 2;
  return w ? (w - 2) * scale : 0;
}

export function big(x, y, s, scale, color) {
  for (const c of s) {
    if (c === '.') {
      rect(x, y + 13 * scale, 3 * scale, 3 * scale, color);
      x += 5 * scale;
      continue;
    }
    if (c >= '0' && c <= '9') {
      for (let row = 0; row < 16; row++) {
        for (let col = 0; col < 10; col++) {
          if (BIG_DIGITS[Number(c)][row] & (1 << (9 - col))) {
            rect(x + col * scale, y + row * scale, scale, scale, color);
          }
        }
      }
    }
    x += 12 * scale;
  }
}

export function sin(angle) {
  const a = angle & 1023;
  if (a <= 256) return SINE[a];
  if (a <= 512) return SINE[512 - a];
  if (a <= 768) return -SINE[a - 512] + 0;
  return -SINE[1024 - a] + 0;
}

export const cos = (angle) => sin(angle + 256);

export function heading(east, north) {
  if (!east && !north) return 0;
  const ax = Math.abs(east);
  const ay = Math.abs(north);
  const t = ax <= ay ? ATAN[div(ax * 256, ay)] : 256 - ATAN[div(ay * 256, ax)];
  if (north >= 0) return east >= 0 ? t : (1024 - t) & 1023;
  return east >= 0 ? 512 - t : 512 + t;
}

export const isqrt = (v) => Math.floor(Math.sqrt(v));
