import { generateCity, type City } from './city';
import { chooseCitySite, generatePlanet, type CitySite, type Planet } from './planet';
import { hash, Rng } from './rng';
import { DAY_TICKS, Traffic } from './traffic';
import { START_CREDITS } from './catalog';
import { apply, type Command, type Logged } from './build';
import { stepGrowth, vacate } from './growth';
import { stepNeeds } from './needs';
import { emptyStock, stepProduction, type Stock } from './production';
import { GOODS } from './catalog';
import { generateSystem, type StarSystem } from './system';
import { isKnown, stepSurvey } from './survey';

/** The world opens at 6:30 on day 1, just before the morning rush. */
export const START_TICK = Math.floor((DAY_TICKS * 390) / 1440);

export interface World {
  seed: number;
  tick: number;
  planet: Planet;
  site: CitySite;
  city: City;
  traffic: Traffic;
  /** The world's own random stream (newcomers' habits and so on). */
  rng: Rng;
  credits: number;
  /** Budget remainder in 1/24 credits, carried between hours. */
  carry: number;
  /** Every command that changed the world, with the tick it happened on. */
  log: Logged[];
  /** The city's average mood, 0 to 100 (updated every needs pass). */
  mood: number;
  /** Goods in the city's stores. */
  stock: Stock;
  /** The home star system, and survey work done on each of its worlds. */
  system: StarSystem;
  survey: number[];
  /** The world the player asked the telescopes to look at, or -1 for nearest first. */
  surveyTarget: number;
  /** Surveys finished, in order. */
  discoveries: { body: number; tick: number }[];
}

export function createWorld(seed: number): World {
  const planet = generatePlanet(seed);
  const site = chooseCitySite(planet);
  const city = generateCity(seed, site);
  const system = generateSystem(seed, planet);
  return {
    seed,
    tick: START_TICK,
    planet,
    site,
    city,
    traffic: new Traffic(city),
    rng: new Rng(hash(seed, 20)),
    credits: START_CREDITS,
    carry: 0,
    log: [],
    mood: 60,
    stock: emptyStock(),
    system,
    survey: system.bodies.map(() => 0),
    surveyTarget: -1,
    discoveries: [],
  };
}

export function stepWorld(world: World): void {
  world.traffic.step(world.tick);
  stepNeeds(world);
  stepGrowth(world);
  stepProduction(world);
  stepSurvey(world);
  world.tick++;
}

/** Steps until `tick` is reached (no-op if already past it). */
export function advanceTo(world: World, tick: number): void {
  while (world.tick < tick) stepWorld(world);
}

/** Carries out a player command now. Returns false (and changes nothing) if it isn't allowed. */
export function issue(world: World, cmd: Command): boolean {
  if (cmd.op === 'survey') {
    const b = world.system.bodies[cmd.body];
    if (!b || isKnown(world, b.id)) return false;
    world.surveyTarget = b.id;
    world.log.push({ ...cmd, t: world.tick });
    return true;
  }
  const done = apply(world.city, world.credits, cmd);
  if (!done) return false;
  world.credits -= done.spent;
  if (done.demolished) vacate(world, done.demolished);
  world.log.push({ ...cmd, t: world.tick });
  return true;
}

/** Rebuilds a world from its seed and command log, up to `tick`. */
export function replay(seed: number, log: readonly Logged[], tick: number): World {
  const world = createWorld(seed);
  for (const entry of log) {
    advanceTo(world, entry.t);
    const { t: _t, ...cmd } = entry;
    issue(world, cmd as Command);
  }
  advanceTo(world, tick);
  return world;
}

/** A fingerprint of the whole simulation state, for determinism tests. */
export function worldHash(world: World): number {
  let h = hash(world.seed, world.tick, world.credits, world.carry, world.city.version, world.city.citizens.length);
  for (const v of world.traffic.travellers) h = hash(h, v.citizen, v.pos, v.path[0], v.path[v.path.length - 1]);
  for (let i = 0; i < world.traffic.where.length; i += 1) h = hash(h, world.traffic.where[i]);
  for (const b of world.city.buildings) h = hash(h, b.progress, b.gone ? 1 : 0, b.door);
  for (const c of world.city.citizens) h = hash(h, c.job, c.food, c.rest, c.fun, c.health, c.mood, c.sad);
  h = hash(h, world.mood);
  for (const g of GOODS) h = hash(h, world.stock[g]);
  for (const b of world.city.buildings) h = hash(h, b.work);
  for (const v of world.traffic.travellers) h = hash(h, v.amount);
  for (const s of world.survey) h = hash(h, s);
  h = hash(h, world.surveyTarget);
  return h;
}
