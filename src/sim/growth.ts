import { CATALOG, ROAD_UPKEEP, TAX_RESIDENT, TAX_WORKER } from './catalog';
import { Ground, isFinished, newCitizen, type Building } from './city';
import { Where, DAY_TICKS } from './traffic';
import type { Settlement, World } from './world';

// The city living on its own: sites rise, people move into empty homes when
// there is work for them, the jobless find jobs, and the treasury collects
// taxes and pays upkeep by the hour.

/** People who might move in or be hired, checked every this many ticks. */
const GROWTH_EVERY = 10;
const MIGRANTS_PER_CHECK = 2;
const HIRES_PER_CHECK = 4;
export const HOUR_TICKS = DAY_TICKS / 24;
/** Nobody moves to a city whose average mood is below this. */
export const MOVE_IN_MOOD = 50;
/** A colony grows by one every this many ticks while its people are happy and there is room. */
const BIRTH_EVERY = 200;

export interface Budget {
  /** Per game day. */
  income: number;
  upkeep: number;
  net: number;
  population: number;
  employed: number;
  jobs: number;
  /** Average mood, 0 to 100. */
  mood: number;
}

export function budget(world: World, s: Settlement = world.settlements[0]): Budget {
  const city = s.city;
  let population = 0;
  let employed = 0;
  for (const c of city.citizens) {
    if (c.gone) continue;
    population++;
    if (c.job >= 0) employed++;
  }
  let upkeep = 0;
  let jobs = 0;
  for (const b of city.buildings) {
    if (b.gone) continue;
    upkeep += CATALOG[b.kind].upkeep;
    if (b.progress === 0) jobs += b.jobs;
  }
  for (let i = 0; i < city.ground.length; i++) if (city.ground[i] === Ground.Road) upkeep += ROAD_UPKEEP;
  // A happy city pays more: taxes run from half (mood 0) to full (mood 100).
  const gross = population * TAX_RESIDENT + employed * TAX_WORKER;
  const income = Math.floor((gross * (50 + Math.floor(s.mood / 2))) / 100);
  return { income, upkeep, net: income - upkeep, population, employed, jobs, mood: s.mood };
}

export function stepGrowth(world: World, s: Settlement = world.settlements[0]): void {
  const city = s.city;

  // Construction.
  for (const b of city.buildings) {
    if (b.gone || b.progress === 0) continue;
    b.progress--;
    if (b.progress === 0) city.version++;
  }

  // The treasury, settled every hour (whole credits, with the remainder carried).
  if (world.tick % HOUR_TICKS === 0) {
    s.carry += budget(world, s).net;
    const whole = Math.trunc(s.carry / 24);
    world.credits += whole;
    s.carry -= whole * 24;
  }

  if (world.tick % GROWTH_EVERY !== 0) return;
  let unemployed = 0;
  let population = 0;
  for (const c of city.citizens) {
    if (c.gone) continue;
    population++;
    if (c.job < 0) unemployed++;
  }
  let openJobs = 0;
  for (const b of city.buildings) if (isFinished(b)) openJobs += b.jobs - city.staff[b.id];

  // Newcomers come to a city people are happy in, while there is work (or nearly everyone has a job).
  for (let k = 0; k < MIGRANTS_PER_CHECK; k++) {
    if (s.mood < MOVE_IN_MOOD) break;
    // Nobody migrates to a colony: it grows by births, slowly, while people are happy.
    if (s.colony && (world.tick % BIRTH_EVERY !== 0 || s.mood < 60)) break;
    if (!(openJobs > unemployed || unemployed * 10 < population)) break;
    const home = roomiestHome(s, city.buildings);
    if (!home) break;
    const c = newCitizen(world.rng, city.citizens.length, home.id, -1);
    city.citizens.push(c);
    city.occupants[home.id]++;
    s.traffic.addCitizen(c);
    unemployed++;
    population++;
  }

  // The jobless take the workplace with the most openings.
  let hires = 0;
  for (const c of city.citizens) {
    if (hires >= HIRES_PER_CHECK || openJobs <= 0) break;
    if (c.gone || c.job >= 0) continue;
    // Industry hires first (it is what the colony needs); then whoever has most openings.
    let best: Building | null = null;
    const ranks = (b: Building) => (CATALOG[b.kind].recipe || CATALOG[b.kind].depot || CATALOG[b.kind].priority ? 1 : 0);
    for (const b of city.buildings) {
      if (!isFinished(b) || b.jobs <= city.staff[b.id]) continue;
      if (!best || ranks(b) > ranks(best) || (ranks(b) === ranks(best) && b.jobs - city.staff[b.id] > best.jobs - city.staff[best.id])) best = b;
    }
    if (!best) break;
    c.job = best.id;
    city.staff[best.id]++;
    openJobs--;
    hires++;
  }
  if (unemployed - hires <= 0) poach(world, s);
}

/** Ordinary workplaces industry may hire away from. */
const ORDINARY = new Set(['shop', 'office', 'factory']);
const POACH_PER_CHECK = 2;

/**
 * With nobody out of work, industry hires people away from ordinary jobs
 * (shops, offices, factories): only people at home, so nobody leaves mid-shift.
 */
function poach(_world: World, s: Settlement): void {
  const city = s.city;
  for (let k = 0; k < POACH_PER_CHECK; k++) {
    let target: Building | null = null;
    for (const b of city.buildings) {
      if (!isFinished(b) || !(CATALOG[b.kind].recipe || CATALOG[b.kind].priority) || b.jobs <= city.staff[b.id]) continue;
      if (!target || b.jobs - city.staff[b.id] > target.jobs - city.staff[target.id]) target = b;
    }
    if (!target) return;
    const c = city.citizens.find((x) => !x.gone && x.job >= 0 && ORDINARY.has(city.buildings[x.job].kind) && s.traffic.where[x.id] === Where.Home);
    if (!c) return;
    city.staff[c.job]--;
    c.job = target.id;
    city.staff[target.id]++;
  }
}

function roomiestHome(s: Settlement, buildings: Building[]): Building | null {
  let best: Building | null = null;
  let room = 0;
  for (const b of buildings) {
    if (!isFinished(b) || b.residents === 0) continue;
    const r = b.residents - s.city.occupants[b.id];
    if (r > room) {
      room = r;
      best = b;
    }
  }
  return best;
}

/** Moves people out of, or off the payroll of, a demolished building. */
export function vacate(world: World, b: Building, s: Settlement = world.settlements[0]): void {
  const city = s.city;
  for (const c of city.citizens) {
    if (c.gone) continue;
    if (c.home === b.id) {
      c.gone = true;
      if (c.job >= 0) city.staff[c.job]--;
      s.traffic.where[c.id] = Where.Gone;
    } else if (c.job === b.id) {
      c.job = -1;
      if (s.traffic.where[c.id] === Where.Work) s.traffic.where[c.id] = Where.Home;
    }
  }
  city.occupants[b.id] = 0;
  city.staff[b.id] = 0;
}
