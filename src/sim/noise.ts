import { hash } from './rng';

// Integer value noise. Lattice values and the result are in [0, 65535].
// Positions are in pixels; `cell` is the lattice spacing in pixels.

const ONE = 65536;

/** Smooth fade of t in [0, ONE): 3t^2 - 2t^3, in fixed point. */
function fade(t: number): number {
  const t2 = Math.floor((t * t) / ONE);
  return Math.floor((t2 * (3 * ONE - 2 * t)) / ONE);
}

function lerp(a: number, b: number, t: number): number {
  return a + Math.floor(((b - a) * t) / ONE);
}

function lattice(seed: number, x: number, y: number): number {
  return hash(seed, x, y) & 0xffff;
}

/**
 * Value noise at pixel (px, py). With `wrapX` (a lattice count), the noise
 * repeats horizontally every `wrapX` cells, so a planet's map has no seam.
 */
export function valueNoise(seed: number, px: number, py: number, cell: number, wrapX = 0): number {
  const cx = Math.floor(px / cell);
  const cy = Math.floor(py / cell);
  const tx = fade(Math.floor(((px - cx * cell) * ONE) / cell));
  const ty = fade(Math.floor(((py - cy * cell) * ONE) / cell));
  const x0 = wrapX ? ((cx % wrapX) + wrapX) % wrapX : cx;
  const x1 = wrapX ? (x0 + 1) % wrapX : cx + 1;
  const a = lattice(seed, x0, cy);
  const b = lattice(seed, x1, cy);
  const c = lattice(seed, x0, cy + 1);
  const d = lattice(seed, x1, cy + 1);
  return lerp(lerp(a, b, tx), lerp(c, d, tx), ty);
}

/**
 * Fractal noise: octaves from `cell` down, each half the size and half the
 * weight. `width` (pixels) makes it wrap horizontally; it must be a multiple
 * of every octave's cell size.
 */
export function fractalNoise(seed: number, px: number, py: number, cell: number, octaves: number, width = 0): number {
  let total = 0;
  let weights = 0;
  let weight = 1 << octaves;
  for (let o = 0; o < octaves; o++) {
    const size = cell >> o;
    if (size < 1) break;
    const wrap = width ? width / size : 0;
    total += valueNoise(hash(seed, o), px, py, size, wrap) * weight;
    weights += weight;
    weight >>= 1;
  }
  return Math.floor(total / weights);
}
