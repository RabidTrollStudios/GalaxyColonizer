// Textures painted from the seed: the planet's surface and clouds, and the city
// seen from above (by day, and its lights by night). Drawing only: nothing here
// feeds back into the simulation.

import { CITY_SIZE, DEPOSIT_CODE, Ground, type City, type BuildingKind } from '../sim/city';
import { MAP_H, MAP_W, type Planet } from '../sim/planet';
import { hash } from '../sim/rng';

function h3(seed: number, x: number, y: number): number {
  let h = Math.imul(seed ^ Math.imul(x, 0x27d4eb2d), 0x165667b1) ^ Math.imul(y, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) & 0xffff) / 65536;
}

/** Smooth value noise in [0, 1) for drawing, wrapping every `wrap` cells. */
export function softNoise(seed: number, x: number, y: number, wrap = 0): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  let xa = x0;
  let xb = x0 + 1;
  if (wrap) {
    xa = ((xa % wrap) + wrap) % wrap;
    xb = (xa + 1) % wrap;
  }
  const a = h3(seed, xa, y0);
  const b = h3(seed, xb, y0);
  const c = h3(seed, xa, y0 + 1);
  const d = h3(seed, xb, y0 + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

export function softFractal(seed: number, x: number, y: number, octaves: number, wrap = 0): number {
  let total = 0;
  let amp = 1;
  let norm = 0;
  let f = 1;
  for (let o = 0; o < octaves; o++) {
    total += softNoise(seed + o * 1013, x * f, y * f, wrap ? wrap * f : 0) * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2;
  }
  return total / norm;
}

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

type RGB = [number, number, number];

function mix(a: RGB, b: RGB, t: number): RGB {
  const k = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

const DEEP: RGB = [12, 34, 78];
const SEA: RGB = [24, 74, 132];
const SHALLOW: RGB = [52, 138, 168];
const SAND: RGB = [214, 198, 148];
const GRASS: RGB = [86, 142, 64];
const FOREST: RGB = [38, 94, 48];
const DESERT: RGB = [205, 170, 110];
const TUNDRA: RGB = [132, 138, 112];
const ROCK: RGB = [122, 108, 94];
const SNOW: RGB = [236, 242, 248];

/** Samples a planet grid with bilinear filtering (x wraps, y clamps). */
function sample(grid: Uint16Array, u: number, v: number): number {
  const x = u * MAP_W - 0.5;
  const y = Math.max(0, Math.min(MAP_H - 1.001, v * MAP_H - 0.5));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const xa = ((x0 % MAP_W) + MAP_W) % MAP_W;
  const xb = (xa + 1) % MAP_W;
  const ya = Math.max(0, y0);
  const yb = Math.min(MAP_H - 1, y0 + 1);
  const a = grid[ya * MAP_W + xa];
  const b = grid[ya * MAP_W + xb];
  const c = grid[yb * MAP_W + xa];
  const d = grid[yb * MAP_W + xb];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

export interface Area {
  /** Longitude range in degrees (may run past +-180; it wraps). */
  lon0: number;
  lon1: number;
  /** Latitude range in degrees, north first. */
  lat0: number;
  lat1: number;
}

export const WHOLE_PLANET: Area = { lon0: -180, lon1: 180, lat0: 90, lat1: -90 };

/**
 * Paints the planet's surface by day over an area, equirectangular. The whole
 * planet and the close-up region round the city use this same function, so
 * they agree where they overlap. `feather` fades the edges to transparent.
 */
export function paintSurface(planet: Planet, area: Area, width: number, height: number, octaves: number, feather = 0): HTMLCanvasElement {
  const [c, g] = canvas(width, height);
  const img = g.createImageData(width, height);
  const sea = planet.seaLevel;
  const wrap = 64;
  const elev = new Float32Array(width * height);
  const us = new Float32Array(width);
  const vs = new Float32Array(height);
  for (let px = 0; px < width; px++) {
    const lon = area.lon0 + ((px + 0.5) / width) * (area.lon1 - area.lon0);
    us[px] = ((((lon + 180) / 360) % 1) + 1) % 1;
  }
  for (let py = 0; py < height; py++) {
    const lat = area.lat0 + ((py + 0.5) / height) * (area.lat1 - area.lat0);
    vs[py] = (90 - lat) / 180;
  }
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const u = us[px];
      const v = vs[py];
      elev[py * width + px] = sample(planet.elevation, u, v) + (softFractal(planet.seed + 17, u * wrap, v * wrap * 0.5, octaves, wrap) - 0.5) * 5200;
    }
  }
  const degX = Math.abs(area.lon1 - area.lon0) / width;
  const degY = Math.abs(area.lat1 - area.lat0) / height;
  for (let py = 0; py < height; py++) {
    const v = vs[py];
    const absLat = Math.abs(90 - v * 180);
    for (let px = 0; px < width; px++) {
      const u = us[px];
      const e = elev[py * width + px];
      const iceJitter = (softNoise(planet.seed + 5, u * 40, v * 20, 40) - 0.5) * 8;
      let col: RGB;
      if (e < sea) {
        const depth = (sea - e) / 12000;
        col = depth > 1 ? DEEP : depth > 0.25 ? mix(SEA, DEEP, (depth - 0.25) / 0.75) : mix(SHALLOW, SEA, depth / 0.25);
        if (absLat + iceJitter > 77) col = mix(col, SNOW, 0.85);
      } else {
        const m = sample(planet.moisture, u, v);
        const above = e - sea;
        if (above < 500) col = SAND;
        else {
          const wet = (m - 22000) / 20000;
          col = mix(DESERT, GRASS, wet * 1.4);
          col = mix(col, FOREST, (wet - 0.55) * 1.6);
          if (absLat > 58) col = mix(col, TUNDRA, (absLat - 58) / 10);
          col = mix(col, ROCK, (above - 8000) / 6000);
          col = mix(col, SNOW, (above - 14500) / 3000);
        }
        if (absLat + iceJitter > 72) col = mix(col, SNOW, 0.9);
        // Light from the north-west, from the slope of the ground.
        const xa = elev[py * width + Math.min(width - 1, px + 1)] - elev[py * width + Math.max(0, px - 1)];
        const ya = elev[Math.min(height - 1, py + 1) * width + px] - elev[Math.max(0, py - 1) * width + px];
        const gx = xa / (2 * degX);
        const gy = ya / (2 * degY);
        const shade = Math.max(0.72, Math.min(1.25, 1 + (gx + gy) / 6000));
        col = [col[0] * shade, col[1] * shade, col[2] * shade];
      }
      const k = (py * width + px) * 4;
      img.data[k] = col[0];
      img.data[k + 1] = col[1];
      img.data[k + 2] = col[2];
      let a = 255;
      if (feather > 0) {
        const edge = Math.min(px, py, width - 1 - px, height - 1 - py) / (feather * Math.min(width, height));
        a = 255 * Math.max(0, Math.min(1, edge));
      }
      img.data[k + 3] = a;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

/** The planet's average land colour round a point, as [r, g, b] 0..255. */
export function landColourAt(planet: Planet, lat: number, lon: number): [number, number, number] {
  const span = 1.5;
  const c = paintSurface(planet, { lon0: lon - span, lon1: lon + span, lat0: lat + span, lat1: lat - span }, 16, 16, 5);
  const d = c.getContext('2d')!.getImageData(0, 0, 16, 16).data;
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 2] > d[i] + 20) continue; // skip water
    r += d[i];
    g += d[i + 1];
    b += d[i + 2];
    n++;
  }
  return n ? [r / n, g / n, b / n] : [95, 154, 69];
}

/** Cloud cover: white with alpha, equirectangular. */
export function paintClouds(seed: number, width = 1024): HTMLCanvasElement {
  const height = width / 2;
  const [c, g] = canvas(width, height);
  const img = g.createImageData(width, height);
  const wrap = 24;
  for (let py = 0; py < height; py++) {
    const v = (py + 0.5) / height;
    const band = 0.75 + 0.25 * Math.cos(v * Math.PI * 6);
    for (let px = 0; px < width; px++) {
      const u = (px + 0.5) / width;
      const n = softFractal(seed + 99, u * wrap, v * wrap * 0.5, 5, wrap);
      const a = Math.max(0, Math.min(1, (n * band - 0.42) * 3.2));
      const k = (py * width + px) * 4;
      img.data[k] = 255;
      img.data[k + 1] = 255;
      img.data[k + 2] = 255;
      img.data[k + 3] = a * 235;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

export const KIND_COLOUR: Record<BuildingKind, number> = {
  house: 0xd9b38c,
  apartments: 0xc9a88a,
  shop: 0xe0c060,
  office: 0x9fb4c8,
  factory: 0x9a8f86,
  power: 0x8d8a99,
  waterworks: 0x7fa6b5,
  hall: 0xe8e0d0,
  school: 0xd98c6c,
  clinic: 0xf0f0f0,
  garden: 0x4f9a3c,
  park: 0x4f9a3c,
  mine: 0x7b6a5c,
  raremine: 0x7a5f8f,
  farm: 0xb8a24a,
  pump: 0x5d8fb8,
  warehouse: 0xa58e6b,
  smelter: 0x8c7b70,
  biorefinery: 0x9a9060,
  foodplant: 0xd6c48f,
  electronics: 0x7fb7b0,
  moduleworks: 0xdfe4ea,
  lifeworks: 0x9fd8e8,
  atmoworks: 0xa8d8a0,
  ftlworks: 0xd9a6d0,
  telescope: 0xe9edf2,
  spaceport: 0xc9d1da,
  shipyard: 0x8f9aa8,
  dome: 0xe8f4ff,
  pad: 0x8e949c,
  processor: 0xb9c7a0,
};

const GROUND_COLOUR: Record<Ground, string> = {
  [Ground.Grass]: '#5f9a45',
  [Ground.Water]: '#2a6f9a',
  [Ground.Sand]: '#d8c690',
  [Ground.Road]: '#3a3d42',
  [Ground.Park]: '#4f9a3c',
  [Ground.Lot]: '#a9a59c',
  [Ground.Field]: '#a89a48',
};

/** City grass leaning toward the planet's own colour there, so the two views agree. */
function grassFrom(land: [number, number, number], shade = 1): string {
  const base: [number, number, number] = [95, 154, 69];
  const mixed = mix(base, land, 0.75);
  return `rgb(${mixed[0] * shade},${mixed[1] * shade},${mixed[2] * shade})`;
}

function isRoadAt(city: City, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < CITY_SIZE && y < CITY_SIZE && city.ground[y * CITY_SIZE + x] === Ground.Road;
}

/**
 * The city's ground from above: grass, water, roads with markings, lots.
 * 'overlay' (for the planet's close-up) leaves open land see-through so the
 * planet's own ground shows, and draws roofs on the buildings.
 */
export function paintCityGround(city: City, px = 16, mode: 'ground' | 'overlay' = 'ground', land?: [number, number, number]): HTMLCanvasElement {
  const size = CITY_SIZE * px;
  const [c, g] = canvas(size, size);
  const overlay = mode === 'overlay';
  const roofs = overlay;
  for (let y = 0; y < CITY_SIZE; y++) {
    for (let x = 0; x < CITY_SIZE; x++) {
      const gr = city.ground[y * CITY_SIZE + x] as Ground;
      if (overlay && (gr === Ground.Grass || gr === Ground.Sand || gr === Ground.Water)) continue;
      g.fillStyle = overlay && gr === Ground.Park ? 'rgba(60,120,50,0.8)' : land && gr === Ground.Grass ? grassFrom(land) : land && gr === Ground.Park ? grassFrom(land, 0.85) : GROUND_COLOUR[gr];
      g.fillRect(x * px, y * px, px, px);
      // The outermost ring stays plain: the city view stretches it to the horizon.
      const rim = x === 0 || y === 0 || x === CITY_SIZE - 1 || y === CITY_SIZE - 1;
      if (rim) continue;
      if (!overlay && (gr === Ground.Grass || gr === Ground.Park)) {
        // Speckle so the grass isn't flat.
        for (let k = 0; k < 4; k++) {
          const h = hash(city.seed, x, y, k);
          g.fillStyle = h & 1 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.07)';
          g.fillRect(x * px + ((h >>> 4) % px), y * px + ((h >>> 12) % px), px / 4, px / 4);
        }
      }
      if (gr === Ground.Water && !overlay) {
        const h = hash(city.seed, x, y, 9);
        g.fillStyle = 'rgba(255,255,255,0.07)';
        g.fillRect(x * px + ((h >>> 3) % px), y * px + ((h >>> 9) % px), px / 2, 1);
      }
    }
  }
  // Deposits show through the grass: rock for ore, glints for rare elements, dark soil for fertile land.
  for (let y = 0; y < CITY_SIZE; y++) {
    for (let x = 0; x < CITY_SIZE; x++) {
      const i = y * CITY_SIZE + x;
      const d = city.deposit[i];
      const gr = city.ground[i] as Ground;
      if (gr === Ground.Field) {
        // Crop rows.
        for (let r = 0; r < px; r += Math.max(2, px / 4)) {
          g.fillStyle = (r / Math.max(2, px / 4)) % 2 ? '#c9b85a' : '#7d8f34';
          g.fillRect(x * px, y * px + r, px, Math.max(1, px / 8));
        }
        continue;
      }
      if (!d || (gr !== Ground.Grass && gr !== Ground.Sand && gr !== Ground.Park)) continue;
      if (d === DEPOSIT_CODE.fertile) {
        g.fillStyle = 'rgba(70,52,30,0.45)';
        g.fillRect(x * px, y * px, px, px);
        g.fillStyle = 'rgba(40,28,14,0.35)';
        for (let r = 1; r < px; r += Math.max(2, px / 4)) g.fillRect(x * px, y * px + r, px, 1);
      } else {
        const ore = d === DEPOSIT_CODE.ore;
        g.fillStyle = ore ? 'rgba(110,98,90,0.55)' : 'rgba(80,60,100,0.45)';
        g.fillRect(x * px, y * px, px, px);
        for (let k = 0; k < 5; k++) {
          const h = hash(city.seed, x, y, 40 + k);
          g.fillStyle = ore ? (k % 2 ? '#5d524b' : '#8d8178') : k % 2 ? '#c58cff' : '#7d4fb0';
          const s = Math.max(2, px / (ore ? 4 : 6));
          g.fillRect(x * px + ((h >>> 3) % (px - s)), y * px + ((h >>> 9) % (px - s)), s, s);
        }
      }
    }
  }

  // Pavement edges and lane markings.
  for (let y = 0; y < CITY_SIZE; y++) {
    for (let x = 0; x < CITY_SIZE; x++) {
      if (!isRoadAt(city, x, y)) continue;
      const n = isRoadAt(city, x, y - 1);
      const s = isRoadAt(city, x, y + 1);
      const e = isRoadAt(city, x + 1, y);
      const w = isRoadAt(city, x - 1, y);
      const edge = Math.max(1, px / 8);
      g.fillStyle = '#9a9890';
      if (!n) g.fillRect(x * px, y * px, px, edge);
      if (!s) g.fillRect(x * px, (y + 1) * px - edge, px, edge);
      if (!w) g.fillRect(x * px, y * px, edge, px);
      if (!e) g.fillRect((x + 1) * px - edge, y * px, edge, px);
      g.fillStyle = '#e8d070';
      const lw = Math.max(1, px / 16);
      const crossing = (n || s) && (e || w);
      if (!crossing && (n || s)) g.fillRect(x * px + px / 2 - lw / 2, y * px + px / 4, lw, px / 2);
      if (!crossing && (e || w)) g.fillRect(x * px + px / 4, y * px + px / 2 - lw / 2, px / 2, lw);
    }
  }
  for (const b of city.buildings) {
    const inset = px * 0.08;
    g.fillStyle = '#8c8880';
    g.fillRect(b.x * px + inset, b.y * px + inset, b.w * px - 2 * inset, b.h * px - 2 * inset);
    if (roofs) {
      const col = KIND_COLOUR[b.kind];
      const r = (col >> 16) & 255;
      const gg = (col >> 8) & 255;
      const bl = col & 255;
      const dark = Math.max(0.55, 1 - b.floors * 0.025);
      g.fillStyle = `rgb(${r * dark},${gg * dark},${bl * dark})`;
      const m = px * 0.14;
      g.fillRect(b.x * px + m, b.y * px + m, b.w * px - 2 * m, b.h * px - 2 * m);
      // A shadow to the south-east, longer for taller buildings.
      g.fillStyle = 'rgba(0,0,0,0.25)';
      const sh = Math.min(px * 0.8, b.floors * px * 0.06);
      g.fillRect(b.x * px + b.w * px - m, b.y * px + m + sh, sh, b.h * px - 2 * m);
    }
  }
  return c;
}

/** The city's lights at night: streets and windows, on black. */
export function paintCityLights(city: City, px = 16): HTMLCanvasElement {
  const size = CITY_SIZE * px;
  const [c, g] = canvas(size, size);
  g.fillStyle = '#000';
  g.fillRect(0, 0, size, size);
  for (let y = 0; y < CITY_SIZE; y++) {
    for (let x = 0; x < CITY_SIZE; x++) {
      if (!isRoadAt(city, x, y)) continue;
      g.fillStyle = 'rgba(255,190,90,0.55)';
      g.fillRect(x * px + px * 0.3, y * px + px * 0.3, px * 0.4, px * 0.4);
    }
  }
  for (const b of city.buildings) {
    const glow = b.kind === 'factory' || b.kind === 'power' ? 'rgba(255,150,70,0.8)' : 'rgba(255,225,150,0.75)';
    g.fillStyle = glow;
    for (let k = 0; k < b.w * b.h * 3; k++) {
      const h = hash(city.seed, b.id, k);
      g.fillRect(b.x * px + ((h >>> 3) % (b.w * px)), b.y * px + ((h >>> 11) % (b.h * px)), px / 5, px / 5);
    }
  }
  return c;
}

type Body = import('../sim/system').Body;

/** A world's surface for the system view, equirectangular, from its kind and readings. */
/** `green` (0 to 1) blends toward seas and green land as a world is terraformed. */
export function paintBody(b: Body, seed: number, width = 256, green = 0): HTMLCanvasElement {
  const height = width / 2;
  const [c, g] = canvas(width, height);
  const img = g.createImageData(width, height);
  const s = seed * 7919 + b.id * 104729;
  const wrap = 8;
  for (let py = 0; py < height; py++) {
    const v = (py + 0.5) / height;
    const lat = Math.abs(v - 0.5) * 2;
    for (let px = 0; px < width; px++) {
      const u = (px + 0.5) / width;
      const n = softFractal(s, u * wrap, v * wrap * 0.5, 5, wrap);
      let col: RGB;
      switch (b.kind) {
        case 'gas':
        case 'icegiant': {
          const turb = softFractal(s + 3, u * 6, v * 24, 4, 6) - 0.5;
          const band = Math.sin((v + turb * 0.08) * Math.PI * (b.id % 3 === 0 ? 14 : 10) + (b.id % 5));
          col = b.kind === 'gas' ? mix([206, 164, 112], [242, 226, 196], band * 0.5 + 0.5) : mix([92, 162, 196], [168, 214, 232], band * 0.5 + 0.5);
          if (b.kind === 'gas') col = mix(col, [176, 98, 58], Math.max(0, turb * 2.5));
          break;
        }
        case 'ocean': {
          const land = n > 0.55 - (b.water - 50) / 200;
          col = land ? mix([92, 132, 70], [150, 126, 86], (n - 0.5) * 3) : mix([24, 70, 130], [44, 110, 160], n);
          break;
        }
        case 'ice':
          col = mix([196, 214, 228], [244, 248, 252], n);
          if (Math.abs(softNoise(s + 9, u * 30, v * 15, 30) - 0.5) < 0.02) col = mix(col, [120, 150, 180], 0.7);
          break;
        case 'lava':
          col = mix([46, 34, 30], [80, 60, 52], n);
          if (Math.abs(softNoise(s + 5, u * 20, v * 10, 20) - 0.5) < 0.03) col = [255, 120, 40];
          break;
        case 'desert':
          col = mix([170, 92, 52], [222, 160, 104], n);
          break;
        default:
          col = mix([110, 104, 98], [170, 160, 148], n);
      }
      if (green > 0) {
        const alive: RGB = n > 0.52 ? mix([74, 126, 60], [128, 140, 84], (n - 0.52) * 4) : mix([30, 86, 150], [52, 120, 170], n * 1.5);
        col = mix(col, alive, green);
      }
      // Ice caps where there is water to freeze.
      if (b.solid && b.kind !== 'lava' && b.water > 0 && lat > 0.85 - b.water / 500 - (b.temp < 0 ? 0.15 : 0)) col = mix(col, [240, 246, 252], 0.85);
      const k = (py * width + px) * 4;
      img.data[k] = col[0];
      img.data[k + 1] = col[1];
      img.data[k + 2] = col[2];
      img.data[k + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}
