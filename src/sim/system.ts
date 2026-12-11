import { makeName } from './names';
import { hash, Rng } from './rng';
import { DAY_TICKS } from './traffic';
import type { Planet } from './planet';

// The home star system: a star, its planets and their moons, all from the
// seed. Integers only: orbits in thousandths of an AU (planets) or thousands
// of km (moons), gravity in thousandths of a g, pressure in millibars.

export type BodyKind = 'rocky' | 'desert' | 'ocean' | 'ice' | 'lava' | 'gas' | 'icegiant';

export interface Body {
  id: number;
  name: string;
  kind: BodyKind;
  /** The planet a moon circles, or -1 for a planet. */
  parent: number;
  /** Planets: milli-AU from the star. Moons: thousands of km from their planet. */
  orbit: number;
  /** Ticks per orbit, and where along it the body starts (0..65535 of a turn). */
  period: number;
  phase: number;
  /** Radius in km. */
  radius: number;
  /** Surface gravity, thousandths of a g. */
  gravity: number;
  /** Surface temperature, degrees C. */
  temp: number;
  /** Atmosphere: total pressure in mbar, and its make-up in percent. */
  pressure: number;
  o2: number;
  n2: number;
  co2: number;
  /** Share of the surface under water (or ice), percent. */
  water: number;
  /** Ore and rare elements, 0 (none) to 3 (rich). */
  ore: number;
  rare: number;
  /** Has a surface to land on. */
  solid: boolean;
  home: boolean;
  /** Planets: position out from the star (0 = innermost). Moons: their planet's. */
  slot: number;
}

export interface StarSystem {
  star: { name: string; spectral: 'F' | 'G' | 'K' | 'M'; luminosity: number; colour: number; radius: number };
  bodies: Body[];
  home: number;
}

/** A year on the home planet. */
export const YEAR_TICKS = 40 * DAY_TICKS;

const STARS = {
  F: { lum: [2000, 3000], colour: 0xf8f4ff, radius: 9 },
  G: { lum: [800, 1300], colour: 0xfff1c8, radius: 8 },
  K: { lum: [300, 700], colour: 0xffcf8a, radius: 7 },
  M: { lum: [60, 150], colour: 0xff9a6a, radius: 5 },
} as const;

/** Integer square root (Math.sqrt is exact to the bit on every engine; the floor makes it an integer). */
export function isqrt(n: number): number {
  let r = Math.floor(Math.sqrt(n));
  while (r * r > n) r--;
  while ((r + 1) * (r + 1) <= n) r++;
  return r;
}

/** Equilibrium temperature in kelvin at `orbit` milli-AU from a star of `lum` thousandths of the Sun. */
export function equilibriumK(lum: number, orbit: number): number {
  // Flux in thousandths of Earth's; T = 278 K x flux^(1/4).
  const flux = Math.floor((lum * 1_000_000) / (orbit * orbit));
  return Math.floor((278 * isqrt(isqrt(flux * 1_000_000_000))) / 1000);
}

function gravityOf(radius: number): number {
  return Math.floor((radius * 1000) / 6371);
}

export function generateSystem(seed: number, planet: Planet): StarSystem {
  const rng = new Rng(hash(seed, 50));
  const roll = rng.int(100);
  const spectral = roll < 10 ? 'F' : roll < 60 ? 'G' : roll < 90 ? 'K' : 'M';
  const st = STARS[spectral];
  const luminosity = rng.range(st.lum[0], st.lum[1]);
  const starName = makeName(rng, 2);
  // Where a world gets Earth's sunlight.
  const temperate = isqrt(luminosity * 1000);

  const count = rng.range(6, 8);
  const homeSlot = rng.range(2, 3);
  const orbits: number[] = new Array(count);
  orbits[homeSlot] = Math.floor((temperate * rng.range(96, 104)) / 100);
  for (let i = homeSlot - 1; i >= 0; i--) orbits[i] = Math.floor((orbits[i + 1] * 100) / rng.range(150, 185));
  for (let i = homeSlot + 1; i < count; i++) orbits[i] = Math.floor((orbits[i - 1] * rng.range(150, 190)) / 100);

  const bodies: Body[] = [];
  const homeOrbit = orbits[homeSlot];
  const used = new Set<string>([starName, planet.name]);
  const fresh = () => {
    for (;;) {
      const n = makeName(rng, rng.range(1, 2));
      if (!used.has(n)) {
        used.add(n);
        return n;
      }
    }
  };
  const period = (orbit: number) => {
    // Kepler: period grows as orbit^1.5. Scaled to the home year.
    const r = Math.floor((orbit * 1000) / homeOrbit);
    return Math.max(DAY_TICKS, Math.floor((YEAR_TICKS * r * isqrt(r * 1000)) / 1_000_000));
  };
  let gasGiants = 0;
  for (let i = 0; i < count; i++) {
    const orbit = orbits[i];
    const eqK = equilibriumK(luminosity, orbit);
    const home = i === homeSlot;
    const cold = eqK < 170;
    const giant = !home && i > homeSlot && (cold ? rng.chance(7, 10) : rng.chance(1, 5));
    const b = blank(bodies.length, home ? planet.name : fresh(), -1, orbit, period(orbit), rng.int(65536), i);
    if (home) {
      Object.assign(b, {
        name: planet.name,
        kind: 'ocean',
        radius: 6371,
        gravity: 1000,
        temp: 15,
        pressure: 1013,
        o2: 21,
        n2: 78,
        co2: 1,
        water: planet.oceanPercent,
        ore: 2,
        rare: 1,
        home: true,
      } satisfies Partial<Body>);
    } else if (giant) {
      gasGiants++;
      const ice = eqK < 90 && rng.chance(1, 2);
      const radius = ice ? rng.range(18000, 28000) : rng.range(40000, 72000);
      Object.assign(b, {
        kind: ice ? 'icegiant' : 'gas',
        radius,
        gravity: ice ? rng.range(850, 1150) : rng.range(1100, 2500),
        temp: eqK - 273,
        pressure: 0,
        n2: 0,
        co2: 0,
        o2: 0,
        solid: false,
      } satisfies Partial<Body>);
    } else {
      rockyWorld(b, rng, eqK, rng.range(2400, 7600));
    }
    bodies.push(b);
  }

  // Every system has a giant with moons: if none came up, the outermost planet becomes one.
  if (gasGiants === 0) {
    const outer = bodies[bodies.length - 1];
    Object.assign(outer, { kind: 'gas', radius: rng.range(40000, 70000), gravity: rng.range(1100, 2300), pressure: 0, o2: 0, n2: 0, co2: 0, water: 0, solid: false });
  }

  // A world worth terraforming: the next planet out from home (or in, if that one is a giant),
  // Mars-like but big enough to stand on comfortably.
  const next = bodies[homeSlot + 1]?.solid ? bodies[homeSlot + 1] : bodies[homeSlot - 1];
  {
    const eqK = equilibriumK(luminosity, next.orbit);
    rockyWorld(next, rng, eqK, rng.range(4600, 7200));
    Object.assign(next, { kind: 'desert', pressure: rng.range(60, 300), co2: rng.range(85, 96), n2: 0, o2: 0 });
    next.n2 = 100 - next.co2;
    next.water = rng.range(4, 18); // polar ice
    next.temp = eqK - 273 + Math.floor(next.pressure / 60);
  }

  // Moons: giants have several, rocky planets maybe one; home usually has one.
  const planets = bodies.slice();
  for (const p of planets) {
    const n = p.solid ? (p.home ? (rng.chance(7, 10) ? 1 : 0) : rng.chance(1, 3) ? 1 : 0) : rng.range(2, 4);
    let dist = p.solid ? rng.range(250, 420) : Math.floor(p.radius / 1000) * 5;
    for (let m = 0; m < n; m++) {
      dist = Math.floor((dist * rng.range(140, 190)) / 100);
      const big = !p.solid && m === n - 1 && rng.chance(1, 2);
      const radius = big ? rng.range(2300, 3200) : p.home ? rng.range(1300, 1900) : rng.range(500, 1800);
      const moon = blank(bodies.length, fresh(), p.id, dist, rng.range(2, 9) * DAY_TICKS, rng.int(65536), p.slot);
      const eqK = equilibriumK(luminosity, p.orbit);
      rockyWorld(moon, rng, eqK, radius);
      if (eqK < 170) moon.kind = 'ice';
      bodies.push(moon);
    }
  }
  return { star: { name: starName, spectral, luminosity, colour: st.colour, radius: st.radius }, bodies, home: homeSlot };
}

function blank(id: number, name: string, parent: number, orbit: number, period: number, phase: number, slot: number): Body {
  return {
    id,
    name,
    kind: 'rocky',
    parent,
    orbit,
    period,
    phase,
    radius: 0,
    gravity: 0,
    temp: 0,
    pressure: 0,
    o2: 0,
    n2: 0,
    co2: 0,
    water: 0,
    ore: 0,
    rare: 0,
    solid: true,
    home: false,
    slot,
  };
}

/** Fills in a solid world from its sunlight and size. */
function rockyWorld(b: Body, rng: Rng, eqK: number, radius: number): void {
  b.radius = radius;
  b.gravity = gravityOf(radius);
  b.solid = true;
  // Small worlds can't hold air.
  b.pressure = b.gravity < 350 ? 0 : b.gravity < 600 ? rng.range(0, 150) : rng.range(50, 2500);
  b.co2 = b.pressure ? rng.range(30, 97) : 0;
  b.n2 = b.pressure ? 100 - b.co2 - rng.int(3) : 0;
  b.o2 = b.pressure ? 100 - b.co2 - b.n2 : 0;
  // Thick carbon dioxide traps heat.
  b.temp = eqK - 273 + Math.floor((b.pressure * b.co2) / 4000);
  const liquid = b.temp > -10 && b.temp < 90 && b.pressure > 300;
  b.water = liquid ? rng.range(10, 70) : b.temp <= -10 ? rng.range(0, 60) : 0;
  b.kind = b.temp > 300 ? 'lava' : b.temp <= -40 ? 'ice' : liquid && b.water > 40 ? 'ocean' : b.water < 10 ? 'desert' : 'rocky';
  b.ore = rng.range(0, 3);
  b.rare = rng.range(0, rng.chance(1, 3) ? 3 : 1);
}

/** Planet of a body (itself for a planet). */
export function planetOf(sys: StarSystem, b: Body): Body {
  return b.parent < 0 ? b : sys.bodies[b.parent];
}

/** Orbit hops from home: 0 for home and its moons, 1 for the next planet in or out, and so on. */
export function hops(sys: StarSystem, b: Body): number {
  return Math.abs(planetOf(sys, b).slot - sys.home);
}
