import { CATALOG, ROAD_COST, type BuildingKind, type Good } from './catalog';
import type { ColonyMode } from './colony';
import {
  CITY_SIZE,
  DIRS,
  Ground,
  addBuilding,
  buildableTile,
  depositTiles,
  doorFor,
  inside,
  reachableRoads,
  tileIndex,
  type Building,
  type City,
} from './city';

// What the player can do to a city, and the rules for it. Every change is a
// command; the same command on the same world always has the same result, so
// a log of commands replays a game exactly.

/** City commands act on settlement `at` (0, home, when left out). */
export type Command =
  | { op: 'build'; kind: BuildingKind; x: number; y: number; at?: number }
  | { op: 'road'; x0: number; y0: number; x1: number; y1: number; at?: number }
  | { op: 'clear'; x: number; y: number; at?: number }
  | { op: 'survey'; body: number }
  | { op: 'sell'; good: Good; amount: number }
  | { op: 'launch'; body: number; mode: ColonyMode }
  | { op: 'supply'; to: number; cargo: Partial<Record<Good, number>> };

export type Logged = Command & { t: number };

export interface Check {
  ok: boolean;
  /** Why not, in words for the player. */
  reason: string;
  cost: number;
}

const DEPOSIT_WORDS = { ore: 'ore', rare: 'rare elements', fertile: 'fertile land' } as const;

const NO: (reason: string) => Check = (reason) => ({ ok: false, reason, cost: 0 });

/** Road tiles connected to the city centre, cached per city version. */
const reachCache = new WeakMap<City, { version: number; seen: Uint8Array }>();
export function connected(city: City): Uint8Array {
  const hit = reachCache.get(city);
  if (hit && hit.version === city.version) return hit.seen;
  const seen = reachableRoads(city.ground, city.centre);
  reachCache.set(city, { version: city.version, seen });
  return seen;
}

/** Can a building of `kind` go with its top-left corner at (x, y)? */
export function checkBuild(city: City, credits: number, kind: BuildingKind, x: number, y: number, founding = false): Check {
  const t = CATALOG[kind];
  // When a colony is founded, its landing pad goes down like any building, though players can't place one.
  if (!t.buildable && !founding) return NO(`${t.label} can't be built`);
  for (let dy = 0; dy < t.size; dy++) {
    for (let dx = 0; dx < t.size; dx++) {
      const tx = x + dx;
      const ty = y + dy;
      if (!inside(tx, ty)) return NO('Off the edge of the city');
      const g = city.ground[tileIndex(tx, ty)];
      if (g === Ground.Water) return NO('Not on water');
      if (g === Ground.Road) return NO('Not on a road');
      if (!buildableTile(city, tx, ty)) return NO('Something is already here');
    }
  }
  if (t.deposit && depositTiles(city, x, y, t.size, t.deposit) === 0) return NO(`Must stand on ${DEPOSIT_WORDS[t.deposit]}`);
  if (t.requires && !city.buildings.some((b) => b.kind === t.requires && !b.gone && b.progress === 0)) {
    return NO(`Needs a ${CATALOG[t.requires].label} first`);
  }
  if (city.sealed && t.residents > 0 && !t.sealed) return NO("The air isn't breathable: build habitat domes");
  const reach = connected(city);
  if (doorFor(city, x, y, t.size, (r) => reach[r] === 1) < 0) return NO('Needs a road beside it');
  if (credits < t.cost) return NO(`Needs ${t.cost.toLocaleString('en-US')} credits`);
  return { ok: true, reason: '', cost: t.cost };
}

/**
 * Easy placement: the spot nearest the cursor where `kind` fits, trying the
 * cursor's own spot first, then everything within one tile of it.
 * Returns the top-left corner, or null when nothing nearby fits. Money is
 * not considered: the check on placing says if it can't be afforded.
 */
export function easyPlace(city: City, kind: BuildingKind, cx: number, cy: number, founding = false): { x: number; y: number } | null {
  const size = CATALOG[kind].size;
  const bx = cx - Math.floor((size - 1) / 2);
  const by = cy - Math.floor((size - 1) / 2);
  const offsets: [number, number][] = [[0, 0]];
  for (let r = 1; r <= 1 + Math.floor(size / 2); r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) if (Math.max(Math.abs(dx), Math.abs(dy)) === r) offsets.push([dx, dy]);
    }
  }
  for (const [dx, dy] of offsets) {
    if (checkBuild(city, Number.MAX_SAFE_INTEGER, kind, bx + dx, by + dy, founding).ok) return { x: bx + dx, y: by + dy };
  }
  return null;
}

/** Tiles of an L-shaped road: along x first, then along y. */
export function roadTiles(x0: number, y0: number, x1: number, y1: number): number[] {
  const out: number[] = [];
  const sx = Math.sign(x1 - x0);
  const sy = Math.sign(y1 - y0);
  for (let x = x0; ; x += sx) {
    out.push(tileIndex(x, y0));
    if (x === x1 || sx === 0) break;
  }
  for (let y = y0 + sy; sy !== 0; y += sy) {
    out.push(tileIndex(x1, y));
    if (y === y1) break;
  }
  return out;
}

export function checkRoad(city: City, credits: number, x0: number, y0: number, x1: number, y1: number): Check & { tiles: number[] } {
  if (!inside(x0, y0) || !inside(x1, y1)) return { ...NO('Off the edge of the city'), tiles: [] };
  const tiles = roadTiles(x0, y0, x1, y1);
  const reach = connected(city);
  let fresh = 0;
  let joins = false;
  for (const t of tiles) {
    const g = city.ground[t];
    if (g === Ground.Road) {
      if (reach[t]) joins = true;
      continue;
    }
    if (g === Ground.Water) return { ...NO("Roads can't cross water yet"), tiles };
    if (city.owner[t] >= 0) return { ...NO('A building is in the way'), tiles };
    fresh++;
    const x = t % CITY_SIZE;
    const y = Math.floor(t / CITY_SIZE);
    for (const [dx, dy] of DIRS) {
      const nx = x + dx;
      const ny = y + dy;
      if (inside(nx, ny) && reach[tileIndex(nx, ny)]) joins = true;
    }
  }
  if (fresh === 0) return { ...NO('Already a road'), tiles };
  if (!joins) return { ...NO('Must join the road network'), tiles };
  const cost = fresh * ROAD_COST;
  if (credits < cost) return { ...NO(`Needs ${cost.toLocaleString('en-US')} credits`), tiles };
  return { ok: true, reason: '', cost, tiles };
}

/** What clearing (x, y) would do: demolish a building, or lift a road tile. */
export function checkClear(city: City, x: number, y: number): Check & { building: Building | null } {
  if (!inside(x, y)) return { ...NO('Off the edge of the city'), building: null };
  const i = tileIndex(x, y);
  const id = city.owner[i];
  if (id >= 0) {
    const b = city.buildings[id];
    if (b.kind === 'hall') return { ...NO("City Hall can't be demolished"), building: b };
    return { ok: true, reason: '', cost: 0, building: b };
  }
  if (city.ground[i] !== Ground.Road) return { ...NO('Nothing to clear'), building: null };
  if (i === city.centre) return { ...NO('The city centre stays'), building: null };
  // Lifting this tile must not cut any building off from the centre.
  city.ground[i] = Ground.Grass;
  const reach = reachableRoads(city.ground, city.centre);
  city.ground[i] = Ground.Road;
  let cut = 0;
  for (const b of city.buildings) {
    if (b.gone) continue;
    if (doorFor(city, b.x, b.y, b.w, (r) => r !== i && reach[r] === 1) < 0) cut++;
  }
  if (cut) return { ...NO(`Would cut off ${cut} building${cut > 1 ? 's' : ''}`), building: null };
  return { ok: true, reason: '', cost: 0, building: null };
}

/** Floors for a newly placed building: the catalog's, nudged by position so streets vary. */
function plannedFloors(kind: BuildingKind, x: number, y: number): number {
  const base = CATALOG[kind].floors;
  if (base <= 2) return base;
  return base - 1 + (((x * 7 + y * 13) % 3 + 3) % 3);
}

export interface Effects {
  /** Credits spent. */
  spent: number;
  /** Building demolished, if any (the world moves its people out). */
  demolished: Building | null;
}

/**
 * Applies a command if it passes its check. Returns null when it doesn't
 * (nothing changes), else what it did.
 */
export function apply(city: City, credits: number, cmd: Command): Effects | null {
  switch (cmd.op) {
    case 'build': {
      const c = checkBuild(city, credits, cmd.kind, cmd.x, cmd.y);
      if (!c.ok) return null;
      const t = CATALOG[cmd.kind];
      const reach = connected(city);
      const door = doorFor(city, cmd.x, cmd.y, t.size, (r) => reach[r] === 1);
      addBuilding(city, cmd.kind, cmd.x, cmd.y, plannedFloors(cmd.kind, cmd.x, cmd.y), door, t.buildTicks);
      return { spent: c.cost, demolished: null };
    }
    case 'road': {
      const c = checkRoad(city, credits, cmd.x0, cmd.y0, cmd.x1, cmd.y1);
      if (!c.ok) return null;
      for (const t of c.tiles) city.ground[t] = Ground.Road;
      city.version++;
      return { spent: c.cost, demolished: null };
    }
    case 'survey':
    case 'sell':
    case 'launch':
    case 'supply':
      // Handled by the world: they are not about one city's streets.
      return null;
    case 'clear': {
      const c = checkClear(city, cmd.x, cmd.y);
      if (!c.ok) return null;
      const i = tileIndex(cmd.x, cmd.y);
      if (c.building) {
        const b = c.building;
        b.gone = true;
        for (let dy = 0; dy < b.h; dy++) {
          for (let dx = 0; dx < b.w; dx++) {
            const t = tileIndex(b.x + dx, b.y + dy);
            city.ground[t] = Ground.Grass;
            city.owner[t] = -1;
          }
        }
      } else {
        city.ground[i] = Ground.Grass;
        // Anyone who came in by this tile uses another road beside them.
        const reach = reachableRoads(city.ground, city.centre);
        for (const b of city.buildings) {
          if (!b.gone && b.door === i) b.door = doorFor(city, b.x, b.y, b.w, (r) => reach[r] === 1);
        }
      }
      city.version++;
      return { spent: 0, demolished: c.building };
    }
  }
}
