import { valueNoise } from './noise';
import { hash, Rng } from './rng';
import { makeCityName } from './names';
import type { CitySite } from './planet';

// A city on a square grid of tiles: x runs east, y runs south. The starting
// city is grown from the seed; later the player places every new building.

export const CITY_SIZE = 64;

export enum Ground {
  Grass,
  Water,
  Sand,
  Road,
  Park,
  Lot,
}

export type BuildingKind =
  | 'house'
  | 'apartments'
  | 'shop'
  | 'office'
  | 'factory'
  | 'power'
  | 'waterworks'
  | 'hall'
  | 'school'
  | 'clinic';

export interface Building {
  id: number;
  kind: BuildingKind;
  x: number;
  y: number;
  w: number;
  h: number;
  floors: number;
  /** Road tile index the building is entered from. */
  door: number;
  residents: number;
  jobs: number;
}

export interface Citizen {
  id: number;
  home: number;
  /** Workplace building id, or -1 for no job. */
  job: number;
  /** Minute of the day they set off to work, and back home. */
  leave: number;
  back: number;
}

export interface City {
  name: string;
  seed: number;
  size: number;
  ground: Uint8Array;
  /** Building id per tile, or -1. */
  owner: Int16Array;
  buildings: Building[];
  citizens: Citizen[];
  centre: number;
  radius: number;
}

const DIRS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

export function tileIndex(x: number, y: number): number {
  return y * CITY_SIZE + x;
}

export function inside(x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < CITY_SIZE && y < CITY_SIZE;
}

/** Jobs and residents per floor-tile, by kind. */
const KIND: Record<BuildingKind, { residents: number; jobs: number }> = {
  house: { residents: 2, jobs: 0 },
  apartments: { residents: 1, jobs: 0 },
  shop: { residents: 0, jobs: 2 },
  office: { residents: 0, jobs: 1 },
  factory: { residents: 0, jobs: 3 },
  power: { residents: 0, jobs: 2 },
  waterworks: { residents: 0, jobs: 2 },
  hall: { residents: 0, jobs: 2 },
  school: { residents: 0, jobs: 2 },
  clinic: { residents: 0, jobs: 2 },
};

export function generateCity(seed: number, site: CitySite): City {
  const rng = new Rng(hash(seed, 10));
  const name = makeCityName(rng);
  const n = CITY_SIZE * CITY_SIZE;
  const ground = new Uint8Array(n);
  const owner = new Int16Array(n).fill(-1);

  // Coastline: water along each side that faces the sea on the planet.
  const shoreSeed = hash(seed, 11);
  for (let y = 0; y < CITY_SIZE; y++) {
    for (let x = 0; x < CITY_SIZE; x++) {
      let shore = 99;
      site.coast.forEach((wet, side) => {
        if (!wet) return;
        const along = side % 2 === 0 ? x : y;
        const depth = side === 0 ? y : side === 1 ? CITY_SIZE - 1 - x : side === 2 ? CITY_SIZE - 1 - y : x;
        const band = 6 + Math.floor((valueNoise(hash(shoreSeed, side), along, 0, 12) * 7) / 65536);
        shore = Math.min(shore, depth - band);
      });
      ground[tileIndex(x, y)] = shore < 0 ? Ground.Water : shore < 2 ? Ground.Sand : Ground.Grass;
    }
  }

  // Centre, nudged away from the water.
  let cx = 32;
  let cy = 32;
  if (site.coast[0]) cy += 5;
  if (site.coast[2]) cy -= 5;
  if (site.coast[1]) cx -= 5;
  if (site.coast[3]) cx += 5;
  const radius = rng.range(20, 24);

  // Street grid: lines spaced 5-7 tiles apart, outward from the centre.
  const lines = (c: number) => {
    const set = new Set<number>([c]);
    for (let p = c; p < CITY_SIZE; p += rng.range(5, 7)) set.add(p);
    for (let p = c; p >= 0; p -= rng.range(5, 7)) set.add(p);
    return set;
  };
  const xLines = lines(cx);
  const yLines = lines(cy);
  const edgeSeed = hash(seed, 12);
  const within = (x: number, y: number, extra: number) => {
    const wobble = Math.floor((valueNoise(edgeSeed, x, y, 10) * 8) / 65536) - 4;
    const r = radius + wobble + extra;
    return (x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r;
  };
  for (let y = 0; y < CITY_SIZE; y++) {
    for (let x = 0; x < CITY_SIZE; x++) {
      const i = tileIndex(x, y);
      if (ground[i] === Ground.Water) continue;
      const arterial = x === cx || y === cy;
      const street = (xLines.has(x) || yLines.has(y)) && within(x, y, 0);
      if (arterial || street) ground[i] = Ground.Road;
    }
  }
  pruneDisconnected(ground, tileIndex(cx, cy));

  // Buildings, from the centre outward.
  const buildings: Building[] = [];
  const order: number[] = [];
  for (let i = 0; i < n; i++) order.push(i);
  const dist2 = (i: number) => {
    const dx = (i % CITY_SIZE) - cx;
    const dy = Math.floor(i / CITY_SIZE) - cy;
    return dx * dx + dy * dy;
  };
  order.sort((a, b) => dist2(a) - dist2(b) || a - b);

  // The industrial quarter faces away from the sea (or a seeded direction).
  const dryDirs = [0, 1, 2, 3].filter((d) => !site.coast[d]);
  const industry = dryDirs.length ? dryDirs[rng.int(dryDirs.length)] : rng.int(4);
  const [ix, iy] = DIRS[(industry + 2) % 4];
  const [fx, fy] = [-ix, -iy]; // direction of industry from the centre
  const isIndustrial = (x: number, y: number) => {
    const along = (x - cx) * fx + (y - cy) * fy;
    return along > radius / 2;
  };

  const specials: BuildingKind[] = ['hall', 'clinic', 'school', 'power', 'waterworks', 'school', 'clinic'];
  const zoneR2 = (f: number) => Math.floor(radius * radius * f * f);

  for (const i of order) {
    const x = i % CITY_SIZE;
    const y = Math.floor(i / CITY_SIZE);
    if (ground[i] !== Ground.Grass && ground[i] !== Ground.Sand) continue;
    if (!within(x, y, 1)) continue;
    const door = roadBeside(ground, x, y);
    if (door < 0) continue;
    const d2 = dist2(i);
    const industrial = isIndustrial(x, y);

    let kind: BuildingKind;
    const special = specials.findIndex((k) => {
      if (k === 'hall') return d2 <= zoneR2(0.25);
      if (k === 'power' || k === 'waterworks') return industrial;
      return d2 > zoneR2(0.35) && !industrial;
    });
    if (special >= 0) {
      kind = specials[special];
      specials.splice(special, 1);
    } else if (industrial) {
      kind = rng.chance(1, 5) ? 'shop' : 'factory';
    } else if (d2 <= zoneR2(0.3)) {
      kind = rng.chance(3, 4) ? 'office' : 'shop';
    } else if (d2 <= zoneR2(0.65)) {
      kind = rng.chance(2, 3) ? 'apartments' : rng.chance(1, 2) ? 'shop' : 'office';
    } else {
      kind = rng.chance(4, 5) ? 'house' : 'shop';
    }

    const big = kind === 'factory' || kind === 'power' || kind === 'waterworks' || kind === 'hall' || kind === 'school';
    const wide = big || ((kind === 'office' || kind === 'apartments') && rng.chance(1, 3));
    const fit = fitLot(ground, x, y, wide ? 2 : 1);
    if (!fit) continue;
    const [lx, ly, size] = fit;
    if (big && size < 2) {
      // A big building that only fits small becomes a shop; its special waits.
      if (specials.length < 7 && (kind !== 'factory')) specials.push(kind);
      kind = 'shop';
    }

    const centrality = Math.max(0, radius * radius - d2);
    let floors: number;
    switch (kind) {
      case 'office':
        floors = 4 + Math.floor((centrality * 14) / (radius * radius)) + rng.int(4);
        break;
      case 'apartments':
        floors = 3 + rng.int(4) + Math.floor((centrality * 3) / (radius * radius));
        break;
      case 'hall':
        floors = 5;
        break;
      case 'house':
      case 'shop':
        floors = rng.range(1, 2);
        break;
      default:
        floors = rng.range(1, 3);
    }

    const id = buildings.length;
    const area = size * size;
    const stats = KIND[kind];
    buildings.push({
      id,
      kind,
      x: lx,
      y: ly,
      w: size,
      h: size,
      floors,
      door,
      residents: stats.residents * floors * area,
      jobs: stats.jobs * floors * area,
    });
    for (let dy = 0; dy < size; dy++) {
      for (let dx = 0; dx < size; dx++) {
        const t = tileIndex(lx + dx, ly + dy);
        ground[t] = Ground.Lot;
        owner[t] = id;
      }
    }
  }

  // Land inside the city that no building reached becomes park.
  for (let i = 0; i < n; i++) {
    if (ground[i] === Ground.Grass && within(i % CITY_SIZE, Math.floor(i / CITY_SIZE), -1)) ground[i] = Ground.Park;
  }

  const citizens = assignCitizens(rng, buildings);
  return { name, seed, size: CITY_SIZE, ground, owner, buildings, citizens, centre: tileIndex(cx, cy), radius };
}

function roadBeside(ground: Uint8Array, x: number, y: number): number {
  for (const [dx, dy] of DIRS) {
    const nx = x + dx;
    const ny = y + dy;
    if (inside(nx, ny) && ground[tileIndex(nx, ny)] === Ground.Road) return tileIndex(nx, ny);
  }
  return -1;
}

function buildable(ground: Uint8Array, x: number, y: number): boolean {
  if (!inside(x, y)) return false;
  const g = ground[tileIndex(x, y)];
  return g === Ground.Grass || g === Ground.Sand;
}

/** The largest square lot (up to `want`) containing (x, y) that is free. */
function fitLot(ground: Uint8Array, x: number, y: number, want: number): [number, number, number] | null {
  if (want >= 2) {
    for (const [ox, oy] of [
      [0, 0],
      [-1, 0],
      [0, -1],
      [-1, -1],
    ]) {
      const lx = x + ox;
      const ly = y + oy;
      if (buildable(ground, lx, ly) && buildable(ground, lx + 1, ly) && buildable(ground, lx, ly + 1) && buildable(ground, lx + 1, ly + 1)) {
        return [lx, ly, 2];
      }
    }
  }
  return buildable(ground, x, y) ? [x, y, 1] : null;
}

/** Removes road tiles that cannot be reached from the centre. */
function pruneDisconnected(ground: Uint8Array, start: number): void {
  const seen = new Uint8Array(ground.length);
  const queue = [start];
  seen[start] = 1;
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q];
    const x = i % CITY_SIZE;
    const y = Math.floor(i / CITY_SIZE);
    for (const [dx, dy] of DIRS) {
      const nx = x + dx;
      const ny = y + dy;
      if (!inside(nx, ny)) continue;
      const j = tileIndex(nx, ny);
      if (!seen[j] && ground[j] === Ground.Road) {
        seen[j] = 1;
        queue.push(j);
      }
    }
  }
  for (let i = 0; i < ground.length; i++) if (ground[i] === Ground.Road && !seen[i]) ground[i] = Ground.Grass;
}

function assignCitizens(rng: Rng, buildings: Building[]): Citizen[] {
  const slots: number[] = [];
  for (const b of buildings) for (let j = 0; j < b.jobs; j++) slots.push(b.id);
  rng.shuffle(slots);
  const citizens: Citizen[] = [];
  for (const b of buildings) {
    for (let r = 0; r < b.residents; r++) {
      const id = citizens.length;
      const job = id < slots.length ? slots[id] : -1;
      // Most set off between 6:00 and 9:30 and head back between 15:30 and 19:00.
      citizens.push({ id, home: b.id, job, leave: 360 + rng.int(210), back: 930 + rng.int(210) });
    }
  }
  return citizens;
}

/** Shortest road path between two road tiles (inclusive), or null. */
export function roadPath(city: City, from: number, to: number): number[] | null {
  if (from === to) return [from];
  const prev = new Int32Array(city.ground.length).fill(-1);
  prev[from] = from;
  const queue = [from];
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q];
    if (i === to) break;
    const x = i % CITY_SIZE;
    const y = Math.floor(i / CITY_SIZE);
    for (const [dx, dy] of DIRS) {
      const nx = x + dx;
      const ny = y + dy;
      if (!inside(nx, ny)) continue;
      const j = tileIndex(nx, ny);
      if (prev[j] < 0 && city.ground[j] === Ground.Road) {
        prev[j] = i;
        queue.push(j);
      }
    }
  }
  if (prev[to] < 0) return null;
  const path = [to];
  for (let i = to; i !== from; i = prev[i]) path.push(prev[i]);
  return path.reverse();
}
