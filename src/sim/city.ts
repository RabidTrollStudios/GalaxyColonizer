import { valueNoise } from './noise';
import { hash, Rng } from './rng';
import { makeCityName } from './names';
import type { CitySite } from './planet';
import { CATALOG, SHORE_PUMP, homesIn, jobsIn, type BuildingKind, type Deposit, type Good } from './catalog';

export type { BuildingKind } from './catalog';

// A city on a square grid of tiles: x runs east, y runs south. The starting
// city is grown from the seed; from then on the player builds.

export const CITY_SIZE = 64;

export enum Ground {
  Grass,
  Water,
  Sand,
  Road,
  Park,
  Lot,
  /** A farm's crops. */
  Field,
}

/** Deposit codes in `City.deposit`. */
export const DEPOSIT_CODE: Record<Deposit, number> = { ore: 1, rare: 2, fertile: 3 };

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
  /** Homes and jobs once finished. */
  residents: number;
  jobs: number;
  /** Ticks of construction left; 0 once finished. */
  progress: number;
  /** Demolished buildings keep their id (ids index other tables) but are gone. */
  gone: boolean;
  /** Production: progress through the current cycle (0 = not started). */
  work: number;
  /** What it is waiting for, if it can't work. */
  waiting: Good | 'workers' | null;
  /** Output multiplier: deposit tiles under an extractor, or a pump's shore bonus. */
  yield: number;
}

export interface Citizen {
  id: number;
  home: number;
  /** Workplace building id, or -1 for no job. */
  job: number;
  /** Minute of the day they set off to work, and back home. */
  leave: number;
  back: number;
  /** Moved away (their home was demolished, or they were unhappy too long). */
  gone: boolean;
  /** Needs, 0 (desperate) to 1000 (fully met). */
  food: number;
  rest: number;
  fun: number;
  health: number;
  /** How happy they are, 0 to 100, and how long they have been miserable (ticks). */
  mood: number;
  sad: number;
}

export type Need = 'food' | 'rest' | 'fun' | 'health';
export const NEEDS: readonly Need[] = ['food', 'rest', 'fun', 'health'];
export const NEED_MAX = 1000;

/** What a visit to a place does for someone's needs. */
export const VISIT: Partial<Record<BuildingKind, Partial<Record<Need, number>>>> = {
  shop: { food: 650, fun: 150 },
  park: { fun: 600, rest: 100 },
  garden: { fun: 450, rest: 100 },
  clinic: { health: 700 },
};

/** Applies a visit to `kind` to a citizen's needs. */
export function satisfy(c: Citizen, kind: BuildingKind): void {
  const gains = VISIT[kind];
  if (!gains) return;
  for (const n of NEEDS) {
    const g = gains[n];
    if (g) c[n] = Math.min(NEED_MAX, c[n] + g);
  }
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
  /** People living in, and working at, each building (by id). */
  occupants: number[];
  staff: number[];
  centre: number;
  radius: number;
  /** Goes up on every change to roads or buildings, so views know to redraw. */
  version: number;
  /** Deposits under each tile (see DEPOSIT_CODE), 0 for none. */
  deposit: Uint8Array;
  /** The air outside isn't breathable: homes must be sealed domes. */
  sealed: boolean;
}

export const DIRS: ReadonlyArray<readonly [number, number]> = [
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

export function isFinished(b: Building): boolean {
  return !b.gone && b.progress === 0;
}

/** Adds a building to the city's tables and marks its tiles. */
export function addBuilding(city: City, kind: BuildingKind, x: number, y: number, floors: number, door: number, progress: number): Building {
  const t = CATALOG[kind];
  const id = city.buildings.length;
  const b: Building = {
    id,
    kind,
    x,
    y,
    w: t.size,
    h: t.size,
    floors,
    door,
    residents: homesIn(kind, floors),
    jobs: jobsIn(kind, floors),
    progress,
    gone: false,
    work: 0,
    waiting: null,
    yield: yieldFor(city, kind, x, y),
  };
  city.buildings.push(b);
  city.occupants.push(0);
  city.staff.push(0);
  for (let dy = 0; dy < t.size; dy++) {
    for (let dx = 0; dx < t.size; dx++) {
      const i = tileIndex(x + dx, y + dy);
      city.ground[i] = t.field ? Ground.Field : t.open ? Ground.Park : Ground.Lot;
      city.owner[i] = id;
    }
  }
  city.version++;
  return b;
}

/** Tiles of `deposit` under a lot. */
export function depositTiles(city: City, x: number, y: number, size: number, deposit: Deposit): number {
  let n = 0;
  for (let dy = 0; dy < size; dy++) {
    for (let dx = 0; dx < size; dx++) {
      if (inside(x + dx, y + dy) && city.deposit[tileIndex(x + dx, y + dy)] === DEPOSIT_CODE[deposit]) n++;
    }
  }
  return n;
}

/** True if any tile beside a lot is open water. */
export function besideWater(city: City, x: number, y: number, size: number): boolean {
  for (let dy = -1; dy <= size; dy++) {
    for (let dx = -1; dx <= size; dx++) {
      if (inside(x + dx, y + dy) && city.ground[tileIndex(x + dx, y + dy)] === Ground.Water) return true;
    }
  }
  return false;
}

function yieldFor(city: City, kind: BuildingKind, x: number, y: number): number {
  const t = CATALOG[kind];
  if (t.deposit) return depositTiles(city, x, y, t.size, t.deposit);
  if (kind === 'pump') return besideWater(city, x, y, t.size) ? SHORE_PUMP : 1;
  return 1;
}

/**
 * Deposits, seeded in patches outside the built-up area, so the player has to
 * reach out to them: ore, a little rare ground, and broad fertile land.
 */
export function placeDeposits(city: City, rng: Rng, cx: number, cy: number, plan?: [Deposit, number, number, number][]): void {
  plan ??= [
    // kind, patches, min radius, max radius
    ['ore', 3, 2, 3],
    ['rare', 2, 1, 1],
    ['fertile', 3, 3, 4],
  ];
  const near = (city.radius + 4) ** 2;
  const far = (city.radius + 16) ** 2;
  for (const [kind, patches, r0, r1] of plan) {
    for (let p = 0; p < patches; p++) {
      for (let attempt = 0; attempt < 200; attempt++) {
        const px = 3 + rng.int(CITY_SIZE - 6);
        const py = 3 + rng.int(CITY_SIZE - 6);
        const d2 = (px - cx) ** 2 + (py - cy) ** 2;
        if (d2 < near || d2 > far) continue;
        const i = tileIndex(px, py);
        if (city.ground[i] !== Ground.Grass || city.deposit[i]) continue;
        const r = rng.range(r0, r1);
        for (let dy = -r - 1; dy <= r + 1; dy++) {
          for (let dx = -r - 1; dx <= r + 1; dx++) {
            const x = px + dx;
            const y = py + dy;
            // Keep off the outermost tiles: the city view stretches those to the horizon.
            if (x < 1 || y < 1 || x > CITY_SIZE - 2 || y > CITY_SIZE - 2) continue;
            const t = tileIndex(x, y);
            const wobble = (hash(city.seed, x, y, 31) % 3) - 1;
            if (dx * dx + dy * dy > r * r + wobble * r) continue;
            if (city.ground[t] !== Ground.Grass && city.ground[t] !== Ground.Sand) continue;
            if (city.owner[t] >= 0 || city.deposit[t]) continue;
            city.deposit[t] = DEPOSIT_CODE[kind];
          }
        }
        break;
      }
    }
  }
}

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

  const city: City = {
    name,
    seed,
    size: CITY_SIZE,
    ground,
    owner,
    buildings: [],
    citizens: [],
    occupants: [],
    staff: [],
    centre: tileIndex(cx, cy),
    radius,
    version: 0,
    deposit: new Uint8Array(n),
    sealed: false,
  };

  // Buildings, from the centre outward.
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
  const [fx, fy] = DIRS[industry];
  const isIndustrial = (x: number, y: number) => (x - cx) * fx + (y - cy) * fy > radius / 2;

  const specials: BuildingKind[] = ['hall', 'clinic', 'school', 'power', 'waterworks', 'school', 'clinic'];
  const zoneR2 = (f: number) => Math.floor(radius * radius * f * f);

  for (const i of order) {
    const x = i % CITY_SIZE;
    const y = Math.floor(i / CITY_SIZE);
    if (ground[i] !== Ground.Grass && ground[i] !== Ground.Sand) continue;
    if (!within(x, y, 1)) continue;
    if (roadBeside(city, x, y, 1) < 0) continue;
    const d2 = dist2(i);
    const industrial = isIndustrial(x, y);

    let kind: BuildingKind;
    const special = specials.findIndex((k) => {
      if (k === 'hall') return d2 <= zoneR2(0.25);
      if (k === 'power' || k === 'waterworks') return industrial;
      return d2 > zoneR2(0.35) && !industrial;
    });
    if (special >= 0) kind = specials[special];
    else if (!industrial && d2 > zoneR2(0.3) && rng.chance(1, 9)) kind = 'park';
    else if (industrial) kind = rng.chance(1, 5) ? 'shop' : 'factory';
    else if (d2 <= zoneR2(0.3)) kind = rng.chance(3, 4) ? 'office' : 'shop';
    else if (d2 <= zoneR2(0.65)) kind = rng.chance(2, 3) ? 'apartments' : rng.chance(1, 2) ? 'shop' : 'office';
    else kind = rng.chance(4, 5) ? 'house' : 'shop';

    let lot = fitLot(city, x, y, CATALOG[kind].size);
    if (!lot) {
      // A big building that doesn't fit becomes a small one of the same zone.
      kind = kind === 'park' ? 'garden' : d2 > zoneR2(0.65) && !industrial ? 'house' : 'shop';
      lot = fitLot(city, x, y, 1);
      if (!lot) continue;
    } else if (special >= 0) {
      specials.splice(special, 1);
    }
    const [lx, ly] = lot;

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
    const door = doorFor(city, lx, ly, CATALOG[kind].size);
    addBuilding(city, kind, lx, ly, floors, door, 0);
  }

  // Land inside the city that no building reached becomes park.
  for (let i = 0; i < n; i++) {
    if (ground[i] === Ground.Grass && within(i % CITY_SIZE, Math.floor(i / CITY_SIZE), -1)) ground[i] = Ground.Park;
  }

  placeDeposits(city, rng, cx, cy);

  // Residents and their jobs.
  const slots: number[] = [];
  for (const b of city.buildings) for (let j = 0; j < b.jobs; j++) slots.push(b.id);
  rng.shuffle(slots);
  for (const b of city.buildings) {
    for (let r = 0; r < b.residents; r++) {
      const id = city.citizens.length;
      const job = id < slots.length ? slots[id] : -1;
      const c = newCitizen(rng, id, b.id, job);
      city.citizens.push(c);
      city.occupants[b.id]++;
      if (job >= 0) city.staff[job]++;
    }
  }
  city.version = 1;
  return city;
}

/** A citizen with their own daily rhythm: out between 6:00 and 9:30, back between 15:30 and 19:00. */
export function newCitizen(rng: Rng, id: number, home: number, job: number): Citizen {
  const leave = 360 + rng.int(210);
  const back = 930 + rng.int(210);
  const need = () => 550 + rng.int(400);
  return { id, home, job, leave, back, gone: false, food: need(), rest: need(), fun: need(), health: need(), mood: 60, sad: 0 };
}

/** First road tile next to (x, y) whose distance from the tile set is within `size`. */
function roadBeside(city: City, x: number, y: number, size: number): number {
  for (let dy = 0; dy < size; dy++) {
    for (let dx = 0; dx < size; dx++) {
      for (const [ox, oy] of DIRS) {
        const nx = x + dx + ox;
        const ny = y + dy + oy;
        if (nx >= x && nx < x + size && ny >= y && ny < y + size) continue;
        if (inside(nx, ny) && city.ground[tileIndex(nx, ny)] === Ground.Road) return tileIndex(nx, ny);
      }
    }
  }
  return -1;
}

/** The road tile a lot at (x, y) of `size` is entered from, or -1. */
export function doorFor(city: City, x: number, y: number, size: number, ok?: (tile: number) => boolean): number {
  for (let dy = 0; dy < size; dy++) {
    for (let dx = 0; dx < size; dx++) {
      for (const [ox, oy] of DIRS) {
        const nx = x + dx + ox;
        const ny = y + dy + oy;
        if (nx >= x && nx < x + size && ny >= y && ny < y + size) continue;
        if (!inside(nx, ny)) continue;
        const t = tileIndex(nx, ny);
        if (city.ground[t] === Ground.Road && (!ok || ok(t))) return t;
      }
    }
  }
  return -1;
}

/** Open land a building can stand on. */
export function buildableTile(city: City, x: number, y: number): boolean {
  if (!inside(x, y)) return false;
  const i = tileIndex(x, y);
  if (city.owner[i] >= 0) return false;
  const g = city.ground[i];
  return g === Ground.Grass || g === Ground.Sand || g === Ground.Park;
}

/** A free lot of `size` containing (x, y), touching a road, or null. */
function fitLot(city: City, x: number, y: number, size: number): [number, number] | null {
  for (let oy = 0; oy > -size; oy--) {
    for (let ox = 0; ox > -size; ox--) {
      const lx = x + ox;
      const ly = y + oy;
      let free = true;
      for (let dy = 0; dy < size && free; dy++) for (let dx = 0; dx < size && free; dx++) free = buildableTile(city, lx + dx, ly + dy) && city.ground[tileIndex(lx + dx, ly + dy)] !== Ground.Park;
      if (free && doorFor(city, lx, ly, size) >= 0) return [lx, ly];
    }
  }
  return null;
}

/** Removes road tiles that cannot be reached from the centre. */
export function pruneDisconnected(ground: Uint8Array, start: number): void {
  const seen = reachableRoads(ground, start);
  for (let i = 0; i < ground.length; i++) if (ground[i] === Ground.Road && !seen[i]) ground[i] = Ground.Grass;
}

/** Road tiles reachable from `start` (1 = reachable). */
export function reachableRoads(ground: Uint8Array, start: number): Uint8Array {
  const seen = new Uint8Array(ground.length);
  if (ground[start] !== Ground.Road) return seen;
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
  return seen;
}

/** Shortest road path between two road tiles (inclusive), or null. */
export function roadPath(city: City, from: number, to: number): number[] | null {
  if (city.ground[from] !== Ground.Road || city.ground[to] !== Ground.Road) return null;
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
