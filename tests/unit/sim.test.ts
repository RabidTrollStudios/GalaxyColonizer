import { describe, expect, it } from 'vitest';
import { Rng, hash } from '../../src/sim/rng';
import { valueNoise } from '../../src/sim/noise';
import { MAP_H, MAP_W, generatePlanet, chooseCitySite, isWater, cellIndex, type Biome } from '../../src/sim/planet';
import { CITY_SIZE, Ground, generateCity, roadPath, tileIndex } from '../../src/sim/city';
import { DAY_TICKS, Where } from '../../src/sim/traffic';
import { advanceTo, createWorld, worldHash, START_TICK } from '../../src/sim/world';

describe('rng', () => {
  it('repeats for the same seed and stays in range', () => {
    const a = new Rng(7);
    const b = new Rng(7);
    for (let i = 0; i < 1000; i++) {
      const v = a.range(3, 9);
      expect(v).toBe(b.range(3, 9));
      expect(v).toBeGreaterThanOrEqual(3);
      expect(v).toBeLessThanOrEqual(9);
    }
  });

  it('hash is an unsigned 32-bit integer', () => {
    const h = hash(1, 2, 3);
    expect(Number.isInteger(h)).toBe(true);
    expect(h).toBeGreaterThanOrEqual(0);
    expect(h).toBeLessThan(2 ** 32);
  });
});

describe('noise', () => {
  it('wraps horizontally with no seam', () => {
    for (let y = 0; y < 40; y += 7) {
      expect(valueNoise(5, 0, y, 16, 4)).toBe(valueNoise(5, 64, y, 16, 4));
    }
  });
});

describe('planet', () => {
  const planet = generatePlanet(1);

  it('is the same for the same seed and differs for another', () => {
    expect(generatePlanet(1).elevation).toEqual(planet.elevation);
    expect(generatePlanet(2).elevation).not.toEqual(planet.elevation);
  });

  it('has the ocean share it picked', () => {
    let water = 0;
    for (let i = 0; i < MAP_W * MAP_H; i++) if (planet.elevation[i] < planet.seaLevel) water++;
    const percent = (water * 100) / (MAP_W * MAP_H);
    expect(Math.abs(percent - planet.oceanPercent)).toBeLessThan(1);
  });

  it('puts the home city on land, for many seeds', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const p = generatePlanet(seed);
      const site = chooseCitySite(p);
      expect(isWater(p.biome[cellIndex(site.x, site.y)] as Biome)).toBe(false);
    }
  });
});

describe('city', () => {
  const world = createWorld(3);
  const city = world.city;

  it('is the same for the same seed', () => {
    const again = generateCity(3, world.site);
    expect(again.ground).toEqual(city.ground);
    expect(again.buildings).toEqual(city.buildings);
  });

  it('has hundreds of buildings and a working population', () => {
    expect(city.buildings.length).toBeGreaterThan(300);
    expect(city.citizens.length).toBeGreaterThan(1000);
    expect(city.citizens.filter((c) => c.job >= 0).length).toBeGreaterThan(city.citizens.length / 2);
  });

  it('has exactly one city hall', () => {
    expect(city.buildings.filter((b) => b.kind === 'hall').length).toBe(1);
  });

  it('never overlaps buildings, and every one has a road at its door', () => {
    const seen = new Int16Array(CITY_SIZE * CITY_SIZE).fill(-1);
    for (const b of city.buildings) {
      for (let y = b.y; y < b.y + b.h; y++) {
        for (let x = b.x; x < b.x + b.w; x++) {
          const t = tileIndex(x, y);
          expect(seen[t]).toBe(-1);
          seen[t] = b.id;
          expect(city.owner[t]).toBe(b.id);
        }
      }
      expect(city.ground[b.door]).toBe(Ground.Road);
    }
  });

  it('connects every road to the centre', () => {
    for (let i = 0; i < city.ground.length; i++) {
      if (city.ground[i] === Ground.Road) expect(roadPath(city, city.centre, i)).not.toBeNull();
    }
  });

  it('gives every worker a workplace', () => {
    for (const c of city.citizens) {
      if (c.job >= 0) expect(city.buildings[c.job].jobs).toBeGreaterThan(0);
      expect(city.buildings[c.home].residents).toBeGreaterThan(0);
    }
  });
});

describe('traffic', () => {
  it('replays to the same state', () => {
    const a = createWorld(4);
    const b = createWorld(4);
    advanceTo(a, START_TICK + DAY_TICKS);
    advanceTo(b, START_TICK + DAY_TICKS);
    expect(worldHash(a)).toBe(worldHash(b));
  });

  it('differs between seeds', () => {
    const a = createWorld(4);
    const b = createWorld(5);
    advanceTo(a, START_TICK + 400);
    advanceTo(b, START_TICK + 400);
    expect(worldHash(a)).not.toBe(worldHash(b));
  });

  it('runs a commuting day: rush hour, everyone at work at noon, home at night', () => {
    const w = createWorld(2);
    const at = (minute: number) => Math.floor((minute * DAY_TICKS) / 1440);
    advanceTo(w, at(8 * 60 + 15));
    const rush = w.traffic.travellers.length;
    advanceTo(w, at(12 * 60));
    const noon = w.traffic.census();
    advanceTo(w, DAY_TICKS + at(3 * 60));
    const night = w.traffic.census();
    const workers = w.city.citizens.filter((c) => c.job >= 0).length;
    expect(rush).toBeGreaterThan(200);
    expect(noon.work).toBeGreaterThan(workers * 0.8);
    expect(night.home).toBeGreaterThan(w.city.citizens.length * 0.95);
  });

  it('brings everyone home from errands and lunch: nobody stays out overnight', () => {
    for (const seed of [1, 2, 3]) {
      const w = createWorld(seed);
      advanceTo(w, DAY_TICKS + Math.floor((4 * 60 * DAY_TICKS) / 1440));
      expect(w.traffic.census().out).toBe(0);
      expect(w.traffic.census().work).toBe(0);
    }
  });

  it('only moves travellers along roads', () => {
    const w = createWorld(6);
    advanceTo(w, Math.floor((8 * 60 * DAY_TICKS) / 1440));
    for (const v of w.traffic.travellers) for (const t of v.path) expect(w.city.ground[t]).toBe(Ground.Road);
    expect(w.traffic.where.some((x) => x === Where.Travel)).toBe(true);
  });
});
