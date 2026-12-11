import { isFinished, NEED_MAX, type Building, type BuildingKind, type Citizen, type City, type Need } from './city';
import { DAY_TICKS, Where, minuteOfDay } from './traffic';
import { CATALOG } from './catalog';
import type { Settlement, World } from './world';

// Every citizen looks after themselves. Their needs run down through the day;
// when they are free they weigh each place within reach against how badly they
// need what it offers (a utility score) and go to the best one. How well their
// needs are met, the services at home and having work make up their mood.
// Miserable for a whole day, they leave the city.

/** Each citizen is looked at once every PASS ticks (a slice of the city per tick). */
export const PASS = 20;

/** Change per pass. */
const DECAY: Record<Need, number> = { food: 9, fun: 6, health: 1, rest: 6 };
const REST_NIGHT = 36;
const REST_HOME = 6;

/** How far away a place may be before it isn't worth the trip, in points per tile. */
const DIST_COST = 10;
/** The least a trip has to be worth. */
const WORTH_IT = 420;
/** Below this mood a citizen is miserable; a day of it and they move away. */
export const MISERABLE = 30;

/** Services a home is in reach of, in tiles (Manhattan, centre to centre). */
export const REACH = { power: 22, waterworks: 22, school: 14 } as const;
type Service = keyof typeof REACH;
const SERVICES = Object.keys(REACH) as Service[];

/** Places that meet each need. */
const DESTINATIONS: Record<Exclude<Need, 'rest'>, BuildingKind[]> = {
  food: ['shop'],
  fun: ['park', 'garden', 'shop'],
  health: ['clinic'],
};

/** How long a visit lasts, in ticks. */
const STAY: Record<Exclude<Need, 'rest'>, number> = { food: 50, fun: 90, health: 80 };

export interface HomeInfo {
  /** Nearest finished place for each need, and its distance. */
  near: Record<Exclude<Need, 'rest'>, { id: number; dist: number } | null>;
  /** Services within reach. */
  services: Record<Service, boolean>;
}

const cache = new WeakMap<City, { version: number; homes: Map<number, HomeInfo> }>();

function centre(b: Building): [number, number] {
  return [b.x * 2 + b.w, b.y * 2 + b.h];
}

function distance(a: Building, b: Building): number {
  const [ax, ay] = centre(a);
  const [bx, by] = centre(b);
  return (Math.abs(ax - bx) + Math.abs(ay - by)) >> 1;
}

/** What a home has within reach, cached until the city changes. */
export function homeInfo(city: City, home: Building): HomeInfo {
  let entry = cache.get(city);
  if (!entry || entry.version !== city.version) {
    entry = { version: city.version, homes: new Map() };
    cache.set(city, entry);
  }
  const hit = entry.homes.get(home.id);
  if (hit) return hit;
  const near: HomeInfo['near'] = { food: null, fun: null, health: null };
  const services: HomeInfo['services'] = { power: false, waterworks: false, school: false };
  for (const b of city.buildings) {
    if (!isFinished(b)) continue;
    const d = distance(home, b);
    for (const need of Object.keys(DESTINATIONS) as (keyof typeof DESTINATIONS)[]) {
      if (!DESTINATIONS[need].includes(b.kind)) continue;
      const cur = near[need];
      if (!cur || d < cur.dist) near[need] = { id: b.id, dist: d };
    }
    if (b.kind in REACH && d <= REACH[b.kind as Service]) services[b.kind as Service] = true;
  }
  // Sealed habitats bring their own power and water.
  if (CATALOG[home.kind].selfSufficient) services.power = services.waterworks = true;
  const info = { near, services };
  entry.homes.set(home.id, info);
  return info;
}

/** A citizen's mood from their needs, their home's services, and work. */
export function moodOf(city: City, c: Citizen): number {
  const needs = (c.food + c.rest + c.fun + c.health) / 4;
  const info = homeInfo(city, city.buildings[c.home]);
  const served = SERVICES.filter((s) => info.services[s]).length;
  const work = c.job >= 0 ? 1 : 0;
  return Math.floor((needs * 55) / NEED_MAX + (served * 25) / SERVICES.length + work * 20);
}

/** When a citizen is free to go out: daytime, and for workers only once the working day is over. */
function free(c: Citizen, minute: number): boolean {
  if (minute < 360 || minute >= 1320) return false;
  return c.job < 0 || minute >= c.back;
}

/** The best trip for a citizen right now, or null to stay put. */
export function choose(city: City, c: Citizen): { need: Exclude<Need, 'rest'>; to: number; score: number } | null {
  const info = homeInfo(city, city.buildings[c.home]);
  let best: { need: Exclude<Need, 'rest'>; to: number; score: number } | null = null;
  for (const need of Object.keys(DESTINATIONS) as (keyof typeof DESTINATIONS)[]) {
    const place = info.near[need];
    if (!place) continue;
    const score = NEED_MAX - c[need] - place.dist * DIST_COST;
    if (score >= WORTH_IT && (!best || score > best.score)) best = { need, to: place.id, score };
  }
  return best;
}

export function stepNeeds(world: World, s: Settlement = world.settlements[0]): void {
  const city = s.city;
  const traffic = s.traffic;
  const minute = minuteOfDay(world.tick);
  const night = minute >= 1320 || minute < 360;
  const slice = world.tick % PASS;
  for (let id = slice; id < city.citizens.length; id += PASS) {
    const c = city.citizens[id];
    if (c.gone) continue;
    const where = traffic.where[id];

    c.food = Math.max(0, c.food - DECAY.food);
    c.fun = Math.max(0, c.fun - DECAY.fun);
    c.health = Math.max(0, c.health - DECAY.health);
    if (where === Where.Home) c.rest = Math.min(NEED_MAX, c.rest + (night ? REST_NIGHT : REST_HOME));
    else c.rest = Math.max(0, c.rest - DECAY.rest);

    c.mood = moodOf(city, c);
    c.sad = c.mood < MISERABLE ? c.sad + PASS : Math.max(0, c.sad - PASS * 2);
    if (c.sad >= DAY_TICKS && where === Where.Home) {
      leave(world, c, s);
      continue;
    }

    if (where === Where.Home && free(c, minute)) {
      const trip = choose(city, c);
      if (trip) traffic.visit(id, c.home, trip.to, STAY[trip.need] + (id % 20), world.tick);
    }
  }
  if (slice === 0) s.mood = cityMood(city);
}

/** Moves a citizen out of the city for good. */
export function leave(world: World, c: Citizen, s: Settlement = world.settlements[0]): void {
  const city = s.city;
  c.gone = true;
  city.occupants[c.home]--;
  if (c.job >= 0) city.staff[c.job]--;
  s.traffic.where[c.id] = Where.Gone;
}

/** Average mood of everyone living in the city, 0 to 100. */
export function cityMood(city: City): number {
  let sum = 0;
  let n = 0;
  for (const c of city.citizens) {
    if (c.gone) continue;
    sum += c.mood;
    n++;
  }
  return n ? Math.floor(sum / n) : 0;
}

/** Average mood of a home's residents, or null if nobody lives there. */
export function homeMood(city: City, b: Building): number | null {
  let sum = 0;
  let n = 0;
  for (const c of city.citizens) {
    if (c.gone || c.home !== b.id) continue;
    sum += c.mood;
    n++;
  }
  return n ? Math.floor(sum / n) : null;
}

/** What a home's residents are short of: needs averaging under half, and services out of reach. */
export function homeShortfalls(city: City, b: Building): string[] {
  const out: string[] = [];
  const people = city.citizens.filter((c) => !c.gone && c.home === b.id);
  if (people.length) {
    for (const n of ['food', 'rest', 'fun', 'health'] as Need[]) {
      const avg = people.reduce((s, c) => s + c[n], 0) / people.length;
      if (avg < NEED_MAX / 2) out.push(n);
    }
    if (people.every((c) => c.job < 0)) out.push('jobs');
  }
  const info = homeInfo(city, b);
  if (!info.services.power) out.push('power');
  if (!info.services.waterworks) out.push('water');
  if (!info.services.school) out.push('a school');
  return out;
}
