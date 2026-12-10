import type { Rng } from './rng';

const STARTS = ['Ka', 'Ve', 'Tor', 'Lu', 'Sa', 'Or', 'Mi', 'Dra', 'El', 'Ny', 'Quo', 'Ari', 'Zen', 'Ha', 'Bel', 'Cy'];
const MIDDLES = ['ra', 'lo', 'mi', 'th', 'ne', 'va', 'ri', 'do', 'sha', 'qu', 'ten', 'lio'];
const ENDS = ['n', 'ra', 'is', 'on', 'ia', 'ar', 'eth', 'os', 'um', 'ix', 'ea', 'or'];

/** A pronounceable made-up name. */
export function makeName(rng: Rng, syllables = 2): string {
  let name = rng.pick(STARTS);
  for (let i = 1; i < syllables; i++) name += rng.pick(MIDDLES);
  return name + rng.pick(ENDS);
}

const CITY_SUFFIXES = ['', '', ' Prime', ' Landing', ' Haven', ' Reach', ' Port', ' City'];

export function makeCityName(rng: Rng): string {
  return makeName(rng, rng.range(1, 2)) + rng.pick(CITY_SUFFIXES);
}
