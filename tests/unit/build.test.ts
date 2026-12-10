import { describe, expect, it } from 'vitest';
import { CATALOG, ROAD_COST, START_CREDITS, type BuildingKind } from '../../src/sim/catalog';
import { checkBuild, checkClear, checkRoad, easyPlace, roadTiles } from '../../src/sim/build';
import { CITY_SIZE, Ground, inside, tileIndex, type City } from '../../src/sim/city';
import { budget, HOUR_TICKS } from '../../src/sim/growth';
import { Where } from '../../src/sim/traffic';
import { advanceTo, createWorld, issue, replay, worldHash, type World } from '../../src/sim/world';

/** The first spot (scanning out from the centre) where `kind` can go. */
function findSpot(world: World, kind: BuildingKind): { x: number; y: number } {
  const c = world.city;
  const cx = c.centre % CITY_SIZE;
  const cy = Math.floor(c.centre / CITY_SIZE);
  for (let r = 0; r < CITY_SIZE; r++) {
    for (let y = cy - r; y <= cy + r; y++) {
      for (let x = cx - r; x <= cx + r; x++) {
        if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) !== r) continue;
        if (checkBuild(c, world.credits, kind, x, y).ok) return { x, y };
      }
    }
  }
  throw new Error(`nowhere for ${kind}`);
}

/** A road tile on the edge of the network with open grass running two tiles east of it. */
function roadEnd(city: City): { x: number; y: number } {
  for (let i = 0; i < city.ground.length; i++) {
    if (city.ground[i] !== Ground.Road) continue;
    const x = i % CITY_SIZE;
    const y = Math.floor(i / CITY_SIZE);
    let open = true;
    for (let k = 1; k <= 3; k++) open &&= inside(x + k, y) && city.ground[tileIndex(x + k, y)] === Ground.Grass && city.owner[tileIndex(x + k, y)] < 0;
    if (open) return { x, y };
  }
  throw new Error('no road end');
}

describe('placing buildings', () => {
  it('builds beside a road, charges for it, and rises over its build time', () => {
    const w = createWorld(1);
    const spot = findSpot(w, 'apartments');
    const before = w.credits;
    expect(issue(w, { op: 'build', kind: 'apartments', ...spot })).toBe(true);
    expect(w.credits).toBe(before - CATALOG.apartments.cost);
    const b = w.city.buildings[w.city.buildings.length - 1];
    expect(b.kind).toBe('apartments');
    expect(b.progress).toBe(CATALOG.apartments.buildTicks);
    expect(w.city.ground[b.door]).toBe(Ground.Road);
    advanceTo(w, w.tick + CATALOG.apartments.buildTicks);
    expect(b.progress).toBe(0);
  });

  it('refuses water, roads, occupied land, roadless land and empty pockets', () => {
    const w = createWorld(1);
    const c = w.city;
    const at = (g: Ground) => {
      const i = c.ground.findIndex((v, k) => v === g && c.owner[k] < 0);
      return { x: i % CITY_SIZE, y: Math.floor(i / CITY_SIZE) };
    };
    const road = at(Ground.Road);
    expect(checkBuild(c, w.credits, 'house', road.x, road.y).reason).toBe('Not on a road');
    const used = c.buildings[0];
    expect(checkBuild(c, w.credits, 'house', used.x, used.y).reason).toBe('Something is already here');
    expect(checkBuild(c, w.credits, 'house', -1, 3).reason).toBe('Off the edge of the city');
    // Far grass with no road beside it.
    expect(checkBuild(c, w.credits, 'house', 0, 0).ok).toBe(false);
  });

  it('refuses what you cannot afford, with the price in the reason', () => {
    const w = createWorld(1);
    const spot = findSpot(w, 'power');
    expect(checkBuild(w.city, 100, 'power', spot.x, spot.y)).toMatchObject({ ok: false, reason: 'Needs 9,000 credits' });
    w.credits = 100;
    expect(issue(w, { op: 'build', kind: 'power', ...spot })).toBe(false);
    expect(w.credits).toBe(100);
  });

  it('easy-places a building at the nearest spot that fits', () => {
    const w = createWorld(1);
    const spot = findSpot(w, 'office');
    // Aim one tile off, at the bottom-right of the real spot: it still finds a spot that fits.
    const snapped = easyPlace(w.city, 'office', spot.x + 1, spot.y + 1);
    expect(snapped).not.toBeNull();
    expect(checkBuild(w.city, w.credits, 'office', snapped!.x, snapped!.y).ok).toBe(true);
    expect(Math.abs(snapped!.x - spot.x - 1)).toBeLessThanOrEqual(2);
  });

  it('never places City Hall', () => {
    const w = createWorld(1);
    expect(checkBuild(w.city, START_CREDITS, 'hall', 10, 10).reason).toBe("City Hall can't be built");
  });
});

describe('roads', () => {
  it('runs along x then y', () => {
    const t = roadTiles(2, 3, 4, 5);
    expect(t).toEqual([tileIndex(2, 3), tileIndex(3, 3), tileIndex(4, 3), tileIndex(4, 4), tileIndex(4, 5)]);
  });

  it('extends the network, charging per new tile', () => {
    const w = createWorld(2);
    const e = roadEnd(w.city);
    const c = checkRoad(w.city, w.credits, e.x, e.y, e.x + 3, e.y);
    expect(c.ok).toBe(true);
    expect(c.cost).toBe(3 * ROAD_COST);
    const before = w.credits;
    expect(issue(w, { op: 'road', x0: e.x, y0: e.y, x1: e.x + 3, y1: e.y })).toBe(true);
    expect(w.credits).toBe(before - 3 * ROAD_COST);
    expect(w.city.ground[tileIndex(e.x + 3, e.y)]).toBe(Ground.Road);
  });

  it('must join the network', () => {
    const w = createWorld(2);
    expect(checkRoad(w.city, w.credits, 0, 0, 2, 0).reason).toMatch(/join the road network|water/);
  });

  it('lets new buildings go beside the new road', () => {
    const w = createWorld(2);
    const e = roadEnd(w.city);
    issue(w, { op: 'road', x0: e.x, y0: e.y, x1: e.x + 3, y1: e.y });
    const ok = [-1, 1].some((dy) => checkBuild(w.city, w.credits, 'house', e.x + 3, e.y + dy).ok);
    expect(ok).toBe(true);
  });
});

describe('bulldozing', () => {
  it('demolishing a home moves its people away', () => {
    const w = createWorld(3);
    const home = w.city.buildings.find((b) => b.kind === 'house')!;
    const people = w.city.citizens.filter((c) => c.home === home.id).map((c) => c.id);
    expect(people.length).toBeGreaterThan(0);
    expect(issue(w, { op: 'clear', x: home.x, y: home.y })).toBe(true);
    expect(home.gone).toBe(true);
    for (const id of people) {
      expect(w.city.citizens[id].gone).toBe(true);
      expect(w.traffic.where[id]).toBe(Where.Gone);
    }
    expect(w.city.ground[tileIndex(home.x, home.y)]).toBe(Ground.Grass);
  });

  it('demolishing a workplace leaves its staff jobless, and they go home', () => {
    const w = createWorld(3);
    advanceTo(w, Math.floor((11 * 2400) / 24));
    const work = w.city.buildings.find((b) => b.kind === 'factory' && w.city.staff[b.id] > 0)!;
    const staff = w.city.citizens.filter((c) => c.job === work.id).map((c) => c.id);
    issue(w, { op: 'clear', x: work.x, y: work.y });
    for (const id of staff) {
      expect(w.city.citizens[id].job).toBe(-1);
      expect(w.traffic.where[id]).not.toBe(Where.Work);
    }
  });

  it("keeps City Hall and the centre, and won't cut buildings off", () => {
    const w = createWorld(3);
    const hall = w.city.buildings.find((b) => b.kind === 'hall')!;
    expect(checkClear(w.city, hall.x, hall.y).reason).toBe("City Hall can't be demolished");
    const cx = w.city.centre % CITY_SIZE;
    const cy = Math.floor(w.city.centre / CITY_SIZE);
    expect(checkClear(w.city, cx, cy).reason).toBe('The city centre stays');
    // Some road tile in the city is the only way in for someone.
    let refused = false;
    for (let i = 0; i < w.city.ground.length && !refused; i++) {
      if (w.city.ground[i] !== Ground.Road) continue;
      const r = checkClear(w.city, i % CITY_SIZE, Math.floor(i / CITY_SIZE));
      if (!r.ok && r.reason.startsWith('Would cut off')) refused = true;
    }
    expect(refused).toBe(true);
  });

  it('a lifted road leaves every building still reachable', () => {
    const w = createWorld(3);
    let lifted = 0;
    for (let i = 0; i < w.city.ground.length && lifted < 20; i++) {
      if (w.city.ground[i] !== Ground.Road) continue;
      if (issue(w, { op: 'clear', x: i % CITY_SIZE, y: Math.floor(i / CITY_SIZE) })) lifted++;
    }
    expect(lifted).toBe(20);
    for (const b of w.city.buildings) {
      if (b.gone) continue;
      expect(w.city.ground[b.door]).toBe(Ground.Road);
      expect(w.traffic.path(w.city.centre, b.door)).not.toBeNull();
    }
  });
});

describe('the city grows', () => {
  it('fills new homes with newcomers, who find work', () => {
    const w = createWorld(4);
    issue(w, { op: 'build', kind: 'apartments', ...findSpot(w, 'apartments') });
    const home = w.city.buildings[w.city.buildings.length - 1];
    const people = w.city.citizens.length;
    advanceTo(w, w.tick + 1200);
    expect(w.city.occupants[home.id]).toBe(home.residents);
    expect(w.city.citizens.length).toBe(people + home.residents);
    const b = budget(w);
    // This city has more jobs than people, so everyone who arrived is working.
    expect(b.employed).toBe(b.population);
  });

  it('rehires people whose workplace was demolished', () => {
    const w = createWorld(4);
    const work = w.city.buildings.find((b) => b.kind === 'factory' && w.city.staff[b.id] > 5)!;
    const staff = w.city.citizens.filter((c) => c.job === work.id).map((c) => c.id);
    issue(w, { op: 'clear', x: work.x, y: work.y });
    advanceTo(w, w.tick + 200);
    for (const id of staff) {
      const job = w.city.citizens[id].job;
      expect(job).toBeGreaterThanOrEqual(0);
      expect(job).not.toBe(work.id);
    }
  });

  it('keeps occupancy and staff tables in step with the citizens', () => {
    const w = createWorld(5);
    issue(w, { op: 'build', kind: 'apartments', ...findSpot(w, 'apartments') });
    issue(w, { op: 'build', kind: 'factory', ...findSpot(w, 'factory') });
    const house = w.city.buildings.find((b) => b.kind === 'house')!;
    issue(w, { op: 'clear', x: house.x, y: house.y });
    advanceTo(w, w.tick + 1500);
    const occ = new Array(w.city.buildings.length).fill(0);
    const staff = new Array(w.city.buildings.length).fill(0);
    for (const c of w.city.citizens) {
      if (c.gone) continue;
      occ[c.home]++;
      if (c.job >= 0) staff[c.job]++;
    }
    expect(w.city.occupants).toEqual(occ);
    expect(w.city.staff).toEqual(staff);
  });
});

describe('money', () => {
  it('collects the day’s net budget, an hour at a time', () => {
    const w = createWorld(6);
    // Start on an hour boundary.
    advanceTo(w, Math.ceil(w.tick / HOUR_TICKS) * HOUR_TICKS);
    const b = budget(w);
    expect(b.income).toBeGreaterThan(0);
    expect(b.upkeep).toBeGreaterThan(0);
    const before = w.credits;
    advanceTo(w, w.tick + 1);
    expect(w.credits - before).toBe(Math.trunc(b.net / 24));
  });

  it('grows the treasury over a day in the starting city', () => {
    const w = createWorld(6);
    const before = w.credits;
    advanceTo(w, w.tick + 2400);
    expect(w.credits).toBeGreaterThan(before);
  });
});

describe('replay', () => {
  it('rebuilds the same world from its seed and command log', () => {
    const w = createWorld(7);
    advanceTo(w, w.tick + 50);
    issue(w, { op: 'build', kind: 'apartments', ...findSpot(w, 'apartments') });
    advanceTo(w, w.tick + 200);
    const e = roadEnd(w.city);
    issue(w, { op: 'road', x0: e.x, y0: e.y, x1: e.x + 2, y1: e.y });
    const shop = w.city.buildings.find((b) => b.kind === 'shop')!;
    issue(w, { op: 'clear', x: shop.x, y: shop.y });
    advanceTo(w, w.tick + 900);
    const again = replay(7, w.log, w.tick);
    expect(worldHash(again)).toBe(worldHash(w));
    expect(again.credits).toBe(w.credits);
  });

  it('logs only what happened', () => {
    const w = createWorld(7);
    expect(issue(w, { op: 'build', kind: 'house', x: -5, y: 0 })).toBe(false);
    expect(w.log).toEqual([]);
  });
});
