import { fractalNoise } from './noise';
import { hash, Rng } from './rng';
import { makeName } from './names';

// A home planet: an equirectangular grid of cells (longitude across, latitude
// down). Everything is integers so the same seed gives the same world anywhere.

export const MAP_W = 256;
export const MAP_H = 128;

export enum Biome {
  DeepOcean,
  Ocean,
  Shallows,
  Beach,
  Grassland,
  Forest,
  Desert,
  Tundra,
  Hills,
  Mountain,
  Ice,
}

export interface Planet {
  name: string;
  seed: number;
  /** Elevation per cell, 0..65535. */
  elevation: Uint16Array;
  /** Moisture per cell, 0..65535. */
  moisture: Uint16Array;
  biome: Uint8Array;
  seaLevel: number;
  /** Percent of cells under water. */
  oceanPercent: number;
}

export function cellIndex(x: number, y: number): number {
  const wx = ((x % MAP_W) + MAP_W) % MAP_W;
  const wy = Math.max(0, Math.min(MAP_H - 1, y));
  return wy * MAP_W + wx;
}

/** Latitude of a row in hundredths of a degree (+9000 north pole, -9000 south). */
export function rowLatitude(y: number): number {
  return 9000 - Math.floor(((2 * y + 1) * 18000) / (2 * MAP_H));
}

/** Longitude of a column in hundredths of a degree (-18000..18000). */
export function colLongitude(x: number): number {
  return Math.floor(((2 * x + 1) * 36000) / (2 * MAP_W)) - 18000;
}

export function generatePlanet(seed: number): Planet {
  const rng = new Rng(hash(seed, 1));
  const name = makeName(rng, 2);
  const n = MAP_W * MAP_H;
  const elevation = new Uint16Array(n);
  const moisture = new Uint16Array(n);
  const elevSeed = hash(seed, 2);
  const moistSeed = hash(seed, 3);

  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      let e = fractalNoise(elevSeed, x, y, 64, 5, MAP_W);
      // Stretch contrast around the middle so continents and deep oceans form.
      e = Math.max(0, Math.min(65535, 32768 + (e - 32768) * 2));
      elevation[y * MAP_W + x] = e;
      moisture[y * MAP_W + x] = fractalNoise(moistSeed, x, y, 32, 4, MAP_W);
    }
  }

  // Sea level by percentile: between 55% and 70% of the world is ocean.
  const oceanPercent = rng.range(55, 70);
  const sorted = Array.from(elevation).sort((a, b) => a - b);
  const seaLevel = sorted[Math.floor((n * oceanPercent) / 100)];

  const biome = new Uint8Array(n);
  for (let y = 0; y < MAP_H; y++) {
    const absLat = Math.abs(rowLatitude(y)); // 0..9000
    for (let x = 0; x < MAP_W; x++) {
      const i = y * MAP_W + x;
      biome[i] = classify(elevation[i], moisture[i], seaLevel, absLat, hash(seed, 4, x, y) % 400);
    }
  }

  return { name, seed, elevation, moisture, biome, seaLevel, oceanPercent };
}

function classify(e: number, m: number, sea: number, absLat: number, jitter: number): Biome {
  const iceLine = 7400 + jitter; // ice caps above roughly 74-78 degrees
  if (e < sea) {
    if (absLat > iceLine + 300) return Biome.Ice;
    if (e < sea - 9000) return Biome.DeepOcean;
    if (e < sea - 2500) return Biome.Ocean;
    return Biome.Shallows;
  }
  if (absLat > iceLine) return Biome.Ice;
  const above = e - sea;
  if (above > 15000) return Biome.Mountain;
  if (above > 9500) return Biome.Hills;
  if (above < 700) return Biome.Beach;
  if (absLat > 6000) return Biome.Tundra;
  if (m < 26000 && absLat < 4000) return Biome.Desert;
  if (m > 36000) return Biome.Forest;
  return Biome.Grassland;
}

export function isWater(b: Biome): boolean {
  return b === Biome.DeepOcean || b === Biome.Ocean || b === Biome.Shallows;
}

export interface CitySite {
  x: number;
  y: number;
  /** Which sides (N, E, S, W) have ocean within 3 cells. */
  coast: [boolean, boolean, boolean, boolean];
}

/**
 * Picks the home city's cell: lowland, not too far from the equator, mostly
 * land around it, and by the sea when possible (every great city has a port).
 */
export function chooseCitySite(planet: Planet): CitySite {
  const rng = new Rng(hash(planet.seed, 5));
  let best = -1;
  let bestScore = -1;
  const order: number[] = [];
  for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) order.push(y * MAP_W + x);
  rng.shuffle(order);

  for (const i of order) {
    const x = i % MAP_W;
    const y = Math.floor(i / MAP_W);
    const absLat = Math.abs(rowLatitude(y));
    if (absLat > 4500) continue;
    const b = planet.biome[i] as Biome;
    if (b !== Biome.Grassland && b !== Biome.Forest && b !== Biome.Beach) continue;
    let land = 0;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) if (!isWater(planet.biome[cellIndex(x + dx, y + dy)] as Biome)) land++;
    }
    if (land < 17) continue;
    const coast = coastSides(planet, x, y);
    const coastal = coast.some(Boolean) ? 1 : 0;
    const grass = b === Biome.Grassland ? 1 : 0;
    const score = land * 4 + coastal * 60 + grass * 10 + Math.floor((4500 - absLat) / 300);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  if (best < 0) {
    // A world with no good land: settle the highest point.
    let hi = 0;
    for (let i = 1; i < planet.elevation.length; i++) if (planet.elevation[i] > planet.elevation[hi]) hi = i;
    best = hi;
  }
  const x = best % MAP_W;
  const y = Math.floor(best / MAP_W);
  return { x, y, coast: coastSides(planet, x, y) };
}

function coastSides(planet: Planet, x: number, y: number): [boolean, boolean, boolean, boolean] {
  const water = (dx: number, dy: number) => {
    for (let s = 1; s <= 3; s++) if (isWater(planet.biome[cellIndex(x + dx * s, y + dy * s)] as Biome)) return true;
    return false;
  };
  return [water(0, -1), water(1, 0), water(0, 1), water(-1, 0)];
}
