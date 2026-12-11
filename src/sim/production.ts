import { CATALOG, GOODS, type Good, type Recipe } from './catalog';
import { isFinished, type Building, type City } from './city';
import { DAY_TICKS } from './traffic';
import type { Settlement, World } from './world';

// Industry. A building with a recipe takes its inputs from the city's stores
// when it starts a cycle, works through it at a pace set by how many of its
// jobs are filled and how happy the city is, then loads the output onto a
// truck for the nearest depot (City Hall or a warehouse). Goods count as in
// store only once the truck arrives.

export type Stock = Record<Good, number>;

export function emptyStock(): Stock {
  const s = {} as Stock;
  for (const g of GOODS) s[g] = 0;
  return s;
}

/** Work done per tick by a building: staff times a mood factor (50 at mood 0, 100 at mood 100). */
function pace(city: City, b: Building, mood: number): number {
  return city.staff[b.id] * (50 + Math.floor(mood / 2));
}

/** Work a cycle takes: what a fully staffed building in a perfectly happy city does in `ticks`. */
function cycleWork(b: Building, recipe: Recipe): number {
  return b.jobs * 100 * recipe.ticks;
}

/** What one cycle of a building makes. */
export function outputOf(b: Building): Partial<Record<Good, number>> {
  const recipe = CATALOG[b.kind].recipe;
  if (!recipe) return {};
  const out: Partial<Record<Good, number>> = {};
  for (const g of GOODS) {
    const n = recipe.output[g];
    if (n) out[g] = n * (recipe.perDeposit || b.kind === 'pump' ? b.yield : 1);
  }
  return out;
}

/** The nearest finished depot to a building (by road distance it's a fair guess to go by tiles). */
export function nearestDepot(city: City, b: Building): Building | null {
  let best: Building | null = null;
  let bestD = Infinity;
  for (const d of city.buildings) {
    if (!isFinished(d) || !CATALOG[d.kind].depot) continue;
    const dist = Math.abs(d.x - b.x) + Math.abs(d.y - b.y);
    if (dist < bestD) {
      bestD = dist;
      best = d;
    }
  }
  return best;
}

export function stepProduction(world: World, s: Settlement = world.settlements[0]): void {
  const city = s.city;
  // Trucks that arrived since last tick.
  for (const d of s.traffic.deliveries) s.stock[d.good] += d.amount;
  s.traffic.deliveries.length = 0;

  for (const b of city.buildings) {
    const recipe = CATALOG[b.kind].recipe;
    if (!recipe || !isFinished(b)) continue;
    if (b.work === 0) {
      // Start a cycle if there are hands and inputs.
      if (city.staff[b.id] === 0) {
        b.waiting = 'workers';
        continue;
      }
      const missing = GOODS.find((g) => (recipe.input[g] ?? 0) > s.stock[g]);
      if (missing) {
        b.waiting = missing;
        continue;
      }
      for (const g of GOODS) s.stock[g] -= recipe.input[g] ?? 0;
      b.waiting = null;
      b.work = 1;
    }
    const p = pace(city, b, s.mood);
    b.waiting = p === 0 ? 'workers' : null;
    b.work += p;
    if (b.work <= cycleWork(b, recipe)) continue;
    b.work = 0;
    ship(world, b, s);
  }
}

/** Sends a finished cycle's output to the nearest depot, or straight into store if there is no way there. */
function ship(world: World, b: Building, s: Settlement): void {
  const depot = nearestDepot(s.city, b);
  const out = outputOf(b);
  for (const g of GOODS) {
    const n = out[g];
    if (!n) continue;
    if (!depot || !s.traffic.haul(b.id, depot.id, g, n, world.tick)) s.stock[g] += n;
  }
}

/** How far through its cycle a building is, 0 to 100. */
export function progressOf(b: Building): number {
  const recipe = CATALOG[b.kind].recipe;
  if (!recipe || b.work === 0) return 0;
  return Math.min(100, Math.floor((b.work * 100) / cycleWork(b, recipe)));
}

export interface Flow {
  /** Per game day, at the current staffing and mood, if inputs keep up. */
  made: number;
  used: number;
}

/** What the city's industry makes and uses of each good per day, as things stand. */
export function flows(world: World, s: Settlement = world.settlements[0]): Record<Good, Flow> {
  const out = {} as Record<Good, Flow>;
  for (const g of GOODS) out[g] = { made: 0, used: 0 };
  const city = s.city;
  for (const b of city.buildings) {
    const recipe = CATALOG[b.kind].recipe;
    if (!recipe || !isFinished(b) || b.jobs === 0) continue;
    const p = pace(city, b, s.mood);
    if (p === 0) continue;
    // Cycles per day = DAY_TICKS * pace / work per cycle.
    const perDay = (n: number) => Math.floor((n * DAY_TICKS * p) / cycleWork(b, recipe));
    const made = outputOf(b);
    for (const g of GOODS) {
      out[g].made += perDay(made[g] ?? 0);
      out[g].used += perDay(recipe.input[g] ?? 0);
    }
  }
  return out;
}
