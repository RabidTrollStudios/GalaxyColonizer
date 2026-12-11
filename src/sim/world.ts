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
import { launchColony, sell, sendSupply, stepColony, stepShips, type Colony, type Ship } from './colony';

/** The world opens at 6:30 on day 1, just before the morning rush. */
export const START_TICK = Math.floor((DAY_TICKS * 390) / 1440);

/**
 * A city and everything local to it: its streets, its stores, its mood.
 * Home is the first; every colony is another, with the same structure.
 */
export interface Settlement {
  name: string;
  /** The world it stands on (index into the star system's bodies). */
  body: number;
  city: City;
  traffic: Traffic;
  stock: Stock;
  /** Average mood of its people, 0 to 100 (updated every needs pass). */
  mood: number;
  /** Budget remainder in 1/24 credits, carried between hours. */
  carry: number;
  /** Colony details; null for home. */
  colony: Colony | null;
}

export interface World {
  seed: number;
  tick: number;
  planet: Planet;
  site: CitySite;
  /** Home first, then colonies in the order they were founded. */
  settlements: Settlement[];
  /** The world's own random stream (newcomers' habits and so on). */
  rng: Rng;
  /** One treasury for the whole civilisation. */
  credits: number;
  /** Every command that changed the world, with the tick it happened on. */
  log: Logged[];
  /** The home star system, and survey work done on each of its worlds. */
  system: StarSystem;
  survey: number[];
  /** The world the player asked the telescopes to look at, or -1 for nearest first. */
  surveyTarget: number;
  /** Surveys finished, in order. */
  discoveries: { body: number; tick: number }[];
  /** Ships between worlds. */
  ships: Ship[];
  /** Colonies founded, in order (index into settlements). */
  founded: { settlement: number; tick: number }[];
  /** Home's city, streets, stores and mood (shorthand for settlements[0]). */
  readonly city: City;
  readonly traffic: Traffic;
  readonly stock: Stock;
  mood: number;
  carry: number;
}

export function createWorld(seed: number): World {
  const planet = generatePlanet(seed);
  const site = chooseCitySite(planet);
  const city = generateCity(seed, site);
  const system = generateSystem(seed, planet);
  const home: Settlement = { name: city.name, body: system.home, city, traffic: new Traffic(city), stock: emptyStock(), mood: 60, carry: 0, colony: null };
  return {
    seed,
    tick: START_TICK,
    planet,
    site,
    settlements: [home],
    rng: new Rng(hash(seed, 20)),
    credits: START_CREDITS,
    log: [],
    system,
    survey: system.bodies.map(() => 0),
    surveyTarget: -1,
    discoveries: [],
    ships: [],
    founded: [],
    get city() {
      return this.settlements[0].city;
    },
    get traffic() {
      return this.settlements[0].traffic;
    },
    get stock() {
      return this.settlements[0].stock;
    },
    get mood() {
      return this.settlements[0].mood;
    },
    set mood(v: number) {
      this.settlements[0].mood = v;
    },
    get carry() {
      return this.settlements[0].carry;
    },
    set carry(v: number) {
      this.settlements[0].carry = v;
    },
  };
}

export function stepWorld(world: World): void {
  for (const s of world.settlements) {
    s.traffic.step(world.tick);
    stepNeeds(world, s);
    stepGrowth(world, s);
    stepProduction(world, s);
    if (s.colony) stepColony(world, s);
  }
  stepSurvey(world);
  stepShips(world);
  world.tick++;
}

/** Steps until `tick` is reached (no-op if already past it). */
export function advanceTo(world: World, tick: number): void {
  while (world.tick < tick) stepWorld(world);
}

/** Carries out a player command now. Returns false (and changes nothing) if it isn't allowed. */
export function issue(world: World, cmd: Command): boolean {
  let ok: boolean;
  switch (cmd.op) {
    case 'survey': {
      const b = world.system.bodies[cmd.body];
      ok = !!b && !isKnown(world, b.id);
      if (ok) world.surveyTarget = b.id;
      break;
    }
    case 'sell':
      ok = sell(world, cmd.good, cmd.amount);
      break;
    case 'launch':
      ok = launchColony(world, cmd.body, cmd.mode);
      break;
    case 'supply':
      ok = sendSupply(world, cmd.to, cmd.cargo);
      break;
    default: {
      const s = world.settlements[cmd.at ?? 0];
      if (!s) return false;
      const done = apply(s.city, world.credits, cmd);
      ok = !!done;
      if (done) {
        world.credits -= done.spent;
        if (done.demolished) vacate(world, done.demolished, s);
      }
    }
  }
  if (ok) world.log.push({ ...cmd, t: world.tick } as Logged);
  return ok;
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
  let h = hash(world.seed, world.tick, world.credits, world.settlements.length, world.ships.length);
  for (const s of world.settlements) {
    const { city, traffic } = s;
    h = hash(h, s.carry, s.mood, city.version, city.citizens.length);
    for (const v of traffic.travellers) h = hash(h, v.citizen, v.pos, v.path[0], v.path[v.path.length - 1], v.amount);
    for (let i = 0; i < traffic.where.length; i += 1) h = hash(h, traffic.where[i]);
    for (const b of city.buildings) h = hash(h, b.progress, b.gone ? 1 : 0, b.door, b.work);
    for (const c of city.citizens) h = hash(h, c.job, c.food, c.rest, c.fun, c.health, c.mood, c.sad);
    for (const g of GOODS) h = hash(h, s.stock[g]);
    if (s.colony) h = hash(h, s.colony.terraform);
  }
  for (const v of world.survey) h = hash(h, v);
  h = hash(h, world.surveyTarget);
  for (const ship of world.ships) h = hash(h, ship.arrive, ship.to, ship.colonists);
  return h;
}
