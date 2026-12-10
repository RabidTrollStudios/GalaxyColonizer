import { generateCity, type City } from './city';
import { chooseCitySite, generatePlanet, type CitySite, type Planet } from './planet';
import { hash } from './rng';
import { DAY_TICKS, Traffic } from './traffic';

/** The world opens at 6:30 on day 1, just before the morning rush. */
export const START_TICK = Math.floor((DAY_TICKS * 390) / 1440);

export interface World {
  seed: number;
  tick: number;
  planet: Planet;
  site: CitySite;
  city: City;
  traffic: Traffic;
}

export function createWorld(seed: number): World {
  const planet = generatePlanet(seed);
  const site = chooseCitySite(planet);
  const city = generateCity(seed, site);
  return { seed, tick: START_TICK, planet, site, city, traffic: new Traffic(city) };
}

export function stepWorld(world: World): void {
  world.traffic.step(world.tick);
  world.tick++;
}

/** Steps until `tick` is reached (no-op if already past it). */
export function advanceTo(world: World, tick: number): void {
  while (world.tick < tick) stepWorld(world);
}

/** A fingerprint of the whole simulation state, for determinism tests. */
export function worldHash(world: World): number {
  let h = hash(world.seed, world.tick);
  for (const v of world.traffic.travellers) h = hash(h, v.citizen, v.pos, v.path[0], v.path[v.path.length - 1]);
  for (let i = 0; i < world.traffic.where.length; i += 1) h = hash(h, world.traffic.where[i]);
  return h;
}
