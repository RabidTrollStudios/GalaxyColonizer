import { describe, expect, it } from 'vitest';
import { generatePlanet } from '../../src/sim/planet';
import { equilibriumK, generateSystem, hops, isqrt } from '../../src/sim/system';
import { habitability, KESTARI } from '../../src/sim/race';
import { isKnown, surveyCost, surveyTarget } from '../../src/sim/survey';
import { CATALOG } from '../../src/sim/catalog';
import { advanceTo, createWorld, issue, replay, worldHash } from '../../src/sim/world';
import { build } from './helpers';

const sys = (seed: number) => generateSystem(seed, generatePlanet(seed));

describe('the star system', () => {
  it('is the same for the same seed and differs for another', () => {
    expect(sys(1)).toEqual(sys(1));
    expect(sys(2).bodies.map((b) => b.name)).not.toEqual(sys(1).bodies.map((b) => b.name));
  });

  it('integer square roots are exact', () => {
    for (const n of [0, 1, 2, 3, 4, 15, 16, 17, 99, 100, 101, 123456789, 2 ** 40 + 7]) {
      const r = isqrt(n);
      expect(r * r).toBeLessThanOrEqual(n);
      expect((r + 1) * (r + 1)).toBeGreaterThan(n);
    }
  });

  it('a sun-like star warms an Earth-distance world to about 278 K', () => {
    expect(equilibriumK(1000, 1000)).toBe(278);
    // Four times as far: half as warm (integer rounding may lose a kelvin).
    expect(Math.abs(equilibriumK(1000, 4000) - 139)).toBeLessThanOrEqual(1);
  });

  it('every seed: home is temperate and habitable, orbits widen outward, names are unique', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const s = sys(seed);
      const home = s.bodies.find((b) => b.home)!;
      expect(home.slot).toBe(s.home);
      expect(habitability(home, KESTARI).verdict).toBe('habitable');
      const planets = s.bodies.filter((b) => b.parent < 0);
      for (let i = 1; i < planets.length; i++) {
        expect(planets[i].orbit).toBeGreaterThan(planets[i - 1].orbit);
        expect(planets[i].period).toBeGreaterThan(planets[i - 1].period);
      }
      const names = s.bodies.map((b) => b.name);
      expect(new Set(names).size).toBe(names.length);
      expect(names).not.toContain(s.star.name);
    }
  });

  it('every seed has a gas giant with moons, and a world worth terraforming', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const s = sys(seed);
      const giants = s.bodies.filter((b) => !b.solid);
      expect(giants.length).toBeGreaterThan(0);
      expect(giants.some((g) => s.bodies.filter((m) => m.parent === g.id).length >= 2)).toBe(true);
      expect(s.bodies.some((b) => habitability(b).verdict === 'terraform')).toBe(true);
    }
  });

  it('moons of giants are solid: you can land on them', () => {
    const s = sys(3);
    for (const b of s.bodies) if (b.parent >= 0) expect(b.solid).toBe(true);
  });
});

describe('habitability for the Kestari', () => {
  const base = sys(1).bodies.find((b) => b.home)!;

  it('gas giants have no surface', () => {
    expect(habitability({ ...base, solid: false, home: false }).verdict).toBe('none');
  });

  it('gravity out of range means habitats only, whatever the air', () => {
    expect(habitability({ ...base, gravity: 300, home: false }).verdict).toBe('habitat');
    expect(habitability({ ...base, gravity: 1800, home: false }).verdict).toBe('habitat');
  });

  it('a cold, thin, airless-ish world of the right size can be terraformed, at a cost', () => {
    const h = habitability({ ...base, temp: -60, pressure: 200, o2: 0, co2: 95, n2: 5, home: false });
    expect(h.verdict).toBe('terraform');
    // 60 degrees, 500 mbar of air, 160 mbar of oxygen to make.
    expect(h.processors).toBe(6 + 3 + 4);
    expect(h.checks.filter((c) => !c.ok).map((c) => c.label)).toEqual(['Temperature', 'Air pressure', 'Oxygen']);
  });

  it('a furnace is too far gone to terraform', () => {
    expect(habitability({ ...base, temp: 460, home: false }).verdict).toBe('habitat');
  });
});

describe('surveying', () => {
  it('nothing is surveyed without a telescope, and home is known from the start', () => {
    const w = createWorld(1);
    advanceTo(w, w.tick + 3000);
    expect(w.discoveries).toEqual([]);
    expect(isKnown(w, w.system.home)).toBe(true);
    expect(w.system.bodies.filter((b) => isKnown(w, b.id)).length).toBe(1);
  });

  it('a staffed telescope surveys the nearest worlds first, and reports each', () => {
    const w = createWorld(1);
    w.credits = 100000;
    const scope = build(w, 'telescope')!;
    expect(scope).not.toBeNull();
    advanceTo(w, w.tick + CATALOG.telescope.buildTicks + 2400 * 2);
    expect(w.city.staff[scope.id]).toBeGreaterThan(0);
    expect(w.discoveries.length).toBeGreaterThan(1);
    const order = w.discoveries.map((d) => hops(w.system, w.system.bodies[d.body]));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    for (const d of w.discoveries) expect(isKnown(w, d.body)).toBe(true);
  });

  it('the player can choose what to survey next', () => {
    const w = createWorld(2);
    const far = w.system.bodies.filter((b) => !b.home).sort((a, b) => hops(w.system, b) - hops(w.system, a))[0];
    expect(surveyTarget(w)!.id).not.toBe(far.id);
    expect(issue(w, { op: 'survey', body: far.id })).toBe(true);
    expect(surveyTarget(w)!.id).toBe(far.id);
    // Asking for a world already known does nothing.
    expect(issue(w, { op: 'survey', body: w.system.home })).toBe(false);
  });

  it('further worlds take longer to survey', () => {
    const w = createWorld(2);
    const s = w.system;
    const near = s.bodies.find((b) => !b.home && hops(s, b) === 1)!;
    const far = s.bodies.find((b) => hops(s, b) === 3)!;
    expect(surveyCost(s, far)).toBeGreaterThan(surveyCost(s, near));
  });

  it('replays the same, survey picks included', () => {
    const w = createWorld(3);
    w.credits = 100000;
    build(w, 'telescope');
    const giant = w.system.bodies.find((b) => !b.solid)!;
    issue(w, { op: 'survey', body: giant.id });
    advanceTo(w, w.tick + 2400);
    const again = replay(3, w.log, w.tick);
    expect(worldHash({ ...again, credits: w.credits, carry: w.carry })).toBe(worldHash(w));
  });
});
