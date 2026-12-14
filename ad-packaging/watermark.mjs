// watermark.mjs
//
// A watermark in the luma of every frame: a 24-bit ID plus an 8-bit
// checksum, as a low-frequency pattern that survives scaling and
// re-encoding. The ID is a key: the signed manifest says which ID is its own
// (the c2pa.soft-binding assertion), and the manifest repository is indexed
// by it (CONTRACTS.md contract 4).
//
// Pure functions on one frame's luma plane (8-bit, w x h, row by row), so
// the same code can run where there is no ffmpeg. wmtool.mjs reads and
// writes the video.
//
// How it works (the PoC of Nov 17, with two changes, below):
// - The frame is a grid of 64 x 64 cells, proportional to its size, so it
//   does not depend on the resolution. The cells are dealt into 64 slots of
//   64 cells, each of the 32 bits in two slots.
// - KEY decides a pattern of +1/-1 per cell, and which slot each cell is
//   in. A slot carries a 1 when its cells correlate with the pattern, a 0
//   when they anti-correlate.
// - Reading is blind (no original): each cell's mean luma minus the mean of
//   its neighbours, times the pattern, summed per slot and over frames.
// - Writing is informed: it measures what the frame already correlates and
//   adds what is missing (3 passes), up to MAX_AMP luma levels, more where
//   there is texture (it hides there) and less where it is flat. The texture
//   is measured on blocks 4 times finer than the cells, so the pattern of a
//   textured cell doesn't spill onto a flat area next to it.
//
// The changes from the PoC, both for pictures with black bars and dark
// scenes (the ad has both):
// - A slot's cells are scattered over the frame. In the PoC a slot was a
//   block, 1/64 of the frame: a block on a black bar carried nothing.
// - Pixels at black or white level, and blocks that are all one value, are
//   left alone: the PoC lifted letterbox black to a visible grey, and left
//   grey smudges on blown-out white.
//
// Not secure: KEY is public, so anyone can read the ID, and write another
// one. It is a lookup key, not a signature: it leads to a signed manifest
// that names it, which doesn't prove the video is the one that was signed.

export const ID_BITS = 24;
const BITS = 32;             // the ID and its checksum
export const SLOTS = 64;     // each bit twice
export const G = 64;         // 64 x 64 cells in the frame
const PER_SLOT = (G * G) / SLOTS;
export const KEY = "summer-ads-identity/luma-wm/1";
export const TARGET = 3.0;   // the correlation each slot is pushed to, in luma levels
export const MAX_AMP = 6;    // the most a slot's pattern adds to a pixel, before the mask
const PASSES = 3;
const GAIN = 0.6;            // about how much correlation one level of amplitude gives
const BLACK = 16;            // video-range black and white: pixels at or
const WHITE = 235;           // beyond them are not changed

// ---------- the ID ----------

// CRC-8 (polynomial 0x07) of the ID's 3 bytes. Any 1, 2 or 3 wrong bits
// make it fail (the PoC's XOR of the bytes let 2 through: one segment of the
// ad read as another ID).
export function checksum(id) {
  let c = 0;
  for (const byte of [(id >> 16) & 0xff, (id >> 8) & 0xff, id & 0xff]) {
    c ^= byte;
    for (let i = 0; i < 8; i++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
  }
  return c;
}

export function toBits(id) {
  if (!Number.isInteger(id) || id < 0 || id >= 2 ** ID_BITS) throw new RangeError(`not a ${ID_BITS}-bit ID: ${id}`);
  const v = ((id << 8) | checksum(id)) >>> 0;
  return Array.from({ length: BITS }, (_, i) => (v >>> (BITS - 1 - i)) & 1);
}

export function fromBits(bits) {
  const v = bits.reduce((a, b) => ((a << 1) | b) >>> 0, 0);
  const id = v >>> 8;
  return { id, ok: (v & 0xff) === checksum(id) };
}

// "3fa9c1" <-> 0x3fa9c1: how the ID is written everywhere (file names, logs)
export const toHex = (id) => id.toString(16).padStart(ID_BITS / 4, "0");
export function parseHex(hex) {
  if (!/^[0-9a-f]{6}$/.test(hex)) throw new RangeError(`not a 6-digit lowercase hex ID: ${hex}`);
  return parseInt(hex, 16);
}

// ---------- what the key decides ----------

// xorshift32 seeded from a string: the same key gives the same numbers
function prng(seed) {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return (h >>> 0) / 4294967296; };
}

// The +1/-1 pattern, and the slot of every cell: a shuffle of the cells,
// dealt into the slots in turn
export function keyed(key = KEY) {
  const rnd = prng(key);
  const pattern = Int8Array.from({ length: G * G }, () => (rnd() < 0.5 ? -1 : 1));
  const order = Array.from({ length: G * G }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const slot = new Uint8Array(G * G);
  order.forEach((cell, k) => (slot[cell] = k % SLOTS));
  return { pattern, slot };
}
const KEYED = keyed();

// ---------- one frame ----------

// The cell borders, proportional to the frame
export function cellEdges(w, h) {
  const edges = (len) => Array.from({ length: G + 1 }, (_, i) => Math.round((i * len) / G));
  return { xs: edges(w), ys: edges(h) };
}

// Mean luma of every cell, then each cell minus the mean of its neighbours
// (and itself): what is left is the cell-sized detail the pattern lives in
export function cellHighPass(Y, w, { xs, ys }) {
  const M = new Float64Array(G * G);
  for (let cy = 0; cy < G; cy++) {
    for (let cx = 0; cx < G; cx++) {
      let s = 0, n = 0;
      for (let y = ys[cy]; y < ys[cy + 1]; y++) {
        for (let x = xs[cx]; x < xs[cx + 1]; x++) { s += Y[y * w + x]; n++; }
      }
      M[cy * G + cx] = n ? s / n : 0;
    }
  }
  const HP = new Float64Array(G * G);
  for (let cy = 0; cy < G; cy++) {
    for (let cx = 0; cx < G; cx++) {
      let s = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const yy = cy + dy, xx = cx + dx;
          if (yy >= 0 && yy < G && xx >= 0 && xx < G) { s += M[yy * G + xx]; n++; }
        }
      }
      HP[cy * G + cx] = M[cy * G + cx] - s / n;
    }
  }
  return HP;
}

// The correlation of each slot with the pattern, per cell
export function slotCorr(HP, k = KEYED) {
  const corr = new Float64Array(SLOTS);
  for (let c = 0; c < G * G; c++) corr[k.slot[c]] += HP[c] * k.pattern[c];
  for (let s = 0; s < SLOTS; s++) corr[s] /= PER_SLOT;
  return corr;
}

// What reading one frame gives: its 64 slot correlations, to be summed
// over frames and handed to decide()
export const frameCorr = (Y, w, h, k = KEYED) => slotCorr(cellHighPass(Y, w, cellEdges(w, h)), k);

// The block grid the texture is measured on: 4 times finer than the cells
// where the frame is big enough, never coarser than them
export const maskGrid = (len) => Math.max(G, Math.min(4 * G, Math.floor(len / 8)));

// Per pixel: how much of the pattern it takes. The standard deviation of
// its block's luma, /10, between 0.35 and 1.6 (more where there is texture,
// less where it is flat), 0 for a block that is all one value; bilinear
// between blocks, so it has no edges.
export function pixelMask(Y, w, h) {
  const nx = maskGrid(w), ny = maskGrid(h);
  const xs = Array.from({ length: nx + 1 }, (_, i) => Math.round((i * w) / nx));
  const ys = Array.from({ length: ny + 1 }, (_, i) => Math.round((i * h) / ny));
  const B = new Float32Array(nx * ny);
  for (let by = 0; by < ny; by++) {
    for (let bx = 0; bx < nx; bx++) {
      let s = 0, s2 = 0, k = 0;
      for (let y = ys[by]; y < ys[by + 1]; y++) {
        for (let x = xs[bx]; x < xs[bx + 1]; x++) { const v = Y[y * w + x]; s += v; s2 += v * v; k++; }
      }
      const sd = k ? Math.sqrt(Math.max(0, s2 / k - (s / k) ** 2)) : 0;
      B[by * nx + bx] = sd < 0.5 ? 0 : Math.min(1.6, Math.max(0.35, sd / 10));
    }
  }
  const AX = axis(w, xs, nx), AY = axis(h, ys, ny);
  const M = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = AY.i0[y], wy = AY.wt[y];
    for (let x = 0; x < w; x++) {
      const x0 = AX.i0[x], wx = AX.wt[x];
      M[y * w + x] = (1 - wy) * ((1 - wx) * B[y0 * nx + x0] + wx * B[y0 * nx + x0 + 1])
        + wy * ((1 - wx) * B[(y0 + 1) * nx + x0] + wx * B[(y0 + 1) * nx + x0 + 1]);
    }
  }
  return M;
}

// For every pixel of one axis: the centre of the n cells (or blocks) before
// it and how far it is towards the next one (bilinear, so it is smooth,
// without blocks)
function axis(len, edges, n = G) {
  const c = Array.from({ length: n }, (_, i) => (edges[i] + edges[i + 1] - 1) / 2);
  const i0 = new Int32Array(len), wt = new Float32Array(len);
  for (let p = 0, k = 0; p < len; p++) {
    while (k < n - 2 && p > c[k + 1]) k++;
    i0[p] = k;
    wt[p] = Math.min(1, Math.max(0, (p - c[k]) / (c[k + 1] - c[k])));
  }
  return { i0, wt };
}

// Writes id into one frame's luma, in place. Returns the mean amplitude of
// its slots, in luma levels (before the mask).
export function embedFrame(Y, w, h, id, k = KEYED) {
  const bits = toBits(id);
  const edges = cellEdges(w, h);
  const AX = axis(w, edges.xs), AY = axis(h, edges.ys);
  const Y0 = Uint8Array.from(Y);
  const mask = pixelMask(Y0, w, h);
  const amp = new Float64Array(SLOTS);
  const D = new Float64Array(G * G);
  for (let pass = 0; pass < PASSES; pass++) {
    const corr = slotCorr(cellHighPass(Y, w, edges), k);
    for (let s = 0; s < SLOTS; s++) {
      const sign = bits[s % BITS] ? 1 : -1;
      const short = TARGET - sign * corr[s];
      if (pass === 0) amp[s] = sign * Math.min(MAX_AMP, Math.max(1, short / GAIN));
      else if (short > 0) amp[s] = sign * Math.min(MAX_AMP, Math.abs(amp[s]) + short / GAIN);
    }
    for (let c = 0; c < G * G; c++) D[c] = amp[k.slot[c]] * k.pattern[c];
    for (let y = 0; y < h; y++) {
      const y0 = AY.i0[y], wy = AY.wt[y];
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (Y0[i] <= BLACK || Y0[i] >= WHITE || !mask[i]) continue;
        const x0 = AX.i0[x], wx = AX.wt[x];
        const d = mask[i] * ((1 - wy) * ((1 - wx) * D[y0 * G + x0] + wx * D[y0 * G + x0 + 1])
          + wy * ((1 - wx) * D[(y0 + 1) * G + x0] + wx * D[(y0 + 1) * G + x0 + 1]));
        Y[i] = Math.max(0, Math.min(255, Math.round(Y0[i] + d)));
      }
    }
  }
  return amp.reduce((a, v) => a + Math.abs(v), 0) / SLOTS;
}

// ---------- the reading ----------

// sum: the slot correlations of `frames` frames, added up. The ID when its
// checksum holds, else null. strength is how far the bits are from 0 on
// average, in luma levels: without a watermark it is only what the picture
// correlates with the pattern on its own.
export function decide(sum, frames) {
  if (!frames) return { id: null, ok: false, strength: 0, frames: 0 };
  const soft = Array.from({ length: BITS }, (_, i) => (sum[i] + sum[i + BITS]) / (2 * frames));
  // A bit with no signal at all (a flat picture) is unknown, not 0: else a
  // black screen would read as 000000, whose CRC is 00
  if (soft.some((v) => v === 0)) return { id: null, ok: false, strength: 0, frames };
  const { id, ok } = fromBits(soft.map((v) => (v > 0 ? 1 : 0)));
  const strength = soft.reduce((a, v) => a + Math.abs(v), 0) / BITS;
  return { id: ok ? toHex(id) : null, ok, strength: +strength.toFixed(2), frames };
}
