import { describe, expect, it } from 'vitest';
import { CATALOG, GOODS, SHORE_PUMP, type Good } from '../../src/sim/catalog';
import { checkBuild } from '../../src/sim/build';
import { CITY_SIZE, DEPOSIT_CODE, Ground, besideWater, depositTiles, tileIndex } from '../../src/sim/city';
import { flows, outputOf } from '../../src/sim/production';
import { DAY_TICKS } from '../../src/sim/traffic';
import { advanceTo, createWorld, replay, worldHash, type World } from '../../src/sim/world';
import { build } from './helpers';

const rich = (w: World) => {
  w.credits = 1_000_000;
  return w;
};

/** Gives a building a full staff without going through hiring (for isolated recipe tests). */
function staff(w: World, id: number): void {
  w.city.staff[id] = w.city.buildings[id].jobs;
}

describe('deposits', () => {
  it('every seed has ore, rare and fertile ground, all of it open land', () => {
    for (let seed = 1; seed <= 8; seed++) {
      const w = createWorld(seed);
      for (const code of Object.values(DEPOSIT_CODE)) {
        expect(w.city.deposit.filter((d) => d === code).length).toBeGreaterThan(0);
      }
      for (let i = 0; i < w.city.deposit.length; i++) {
        if (!w.city.deposit[i]) continue;
        expect(w.city.owner[i]).toBe(-1);
        expect([Ground.Grass, Ground.Sand]).toContain(w.city.ground[i]);
      }
    }
  });

  it('extractors must stand on their deposit, and yield by how much is under them', () => {
    const w = rich(createWorld(1));
    // A 2x2 lot of plain grass, with no deposit anywhere under it.
    const plain = (i: number) => w.city.ground[i] === Ground.Grass && !w.city.deposit[i];
    const anyGrass = w.city.ground.findIndex((_, i) => i % CITY_SIZE < CITY_SIZE - 1 && plain(i) && plain(i + 1) && plain(i + CITY_SIZE) && plain(i + CITY_SIZE + 1));
    const gx = anyGrass % CITY_SIZE;
    const gy = Math.floor(anyGrass / CITY_SIZE);
    expect(checkBuild(w.city, w.credits, 'mine', gx, gy).reason).toBe('Must stand on ore');
    expect(checkBuild(w.city, w.credits, 'farm', gx, gy).reason).toBe('Must stand on fertile land');
    const mine = build(w, 'mine')!;
    expect(mine).not.toBeNull();
    expect(mine.yield).toBe(depositTiles(w.city, mine.x, mine.y, 2, 'ore'));
    expect(mine.yield).toBeGreaterThan(0);
    expect(outputOf(mine).ore).toBe(2 * mine.yield);
  });

  it('a pump beside water draws three times as much', () => {
    const w = rich(createWorld(1));
    let shore = null as null | { x: number; y: number };
    for (let i = 0; i < w.city.ground.length && !shore; i++) {
      const x = i % CITY_SIZE;
      const y = Math.floor(i / CITY_SIZE);
      if (besideWater(w.city, x, y, 1) && checkBuild(w.city, w.credits, 'pump', x, y).ok) shore = { x, y };
    }
    if (shore) {
      const pump = build(w, 'pump', shore)!;
      if (besideWater(w.city, pump.x, pump.y, 1)) expect(pump.yield).toBe(SHORE_PUMP);
    }
    const inland = build(w, 'pump')!;
    expect(inland.yield).toBe(besideWater(w.city, inland.x, inland.y, 1) ? SHORE_PUMP : 1);
  });
});

describe('production', () => {
  it('a mine with workers sends ore by truck, and it counts once it arrives', () => {
    const w = rich(createWorld(2));
    for (let i = 0; i < 3; i++) build(w, 'apartments');
    const mine = build(w, 'mine')!;
    // Wait for the first load to leave.
    let truck = null;
    for (let t = 0; t < DAY_TICKS * 2 && !truck; t += 5) {
      advanceTo(w, w.tick + 5);
      truck = w.traffic.travellers.find((v) => v.cargo === 'ore');
    }
    expect(truck).toBeTruthy();
    expect(w.city.staff[mine.id]).toBeGreaterThan(0);
    expect(truck!.amount).toBe(outputOf(mine).ore);
    const before = w.stock.ore;
    for (let t = 0; t < 400 && w.traffic.travellers.includes(truck!); t++) advanceTo(w, w.tick + 1);
    expect(w.stock.ore).toBe(before + truck!.amount);
  });

  it('with nobody out of work, industry hires people away from ordinary jobs', () => {
    const w = rich(createWorld(1));
    const mine = build(w, 'mine')!;
    advanceTo(w, w.tick + CATALOG.mine.buildTicks + DAY_TICKS / 2);
    expect(w.city.staff[mine.id]).toBe(mine.jobs);
    // Staff tables still match who works where.
    const staff = new Array(w.city.buildings.length).fill(0);
    for (const c of w.city.citizens) if (!c.gone && c.job >= 0) staff[c.job]++;
    expect(w.city.staff).toEqual(staff);
  });

  it('a works waits for its inputs, then takes them when a cycle starts', () => {
    const w = rich(createWorld(3));
    const smelter = build(w, 'smelter')!;
    advanceTo(w, w.tick + CATALOG.smelter.buildTicks + 1);
    staff(w, smelter.id);
    advanceTo(w, w.tick + 2);
    expect(smelter.waiting).toBe('ore');
    w.stock.ore = 10;
    advanceTo(w, w.tick + 2);
    expect(smelter.waiting).toBeNull();
    expect(w.stock.ore).toBe(7);
  });

  it('a works with no staff says so', () => {
    const w = rich(createWorld(3));
    const works = build(w, 'electronics')!;
    advanceTo(w, w.tick + CATALOG.electronics.buildTicks + 1);
    w.city.staff[works.id] = 0;
    advanceTo(w, w.tick + 1);
    expect(works.waiting).toBe('workers');
  });

  it('runs the whole chain from rock to an FTL core', () => {
    const w = rich(createWorld(4));
    const kinds = ['smelter', 'electronics', 'ftlworks'] as const;
    const works = kinds.map((k) => build(w, k)!);
    advanceTo(w, w.tick + 1000);
    for (const b of works) staff(w, b.id);
    w.stock.ore = 200;
    w.stock.rare = 40;
    let t = 0;
    while (w.stock.ftlcore === 0 && t < DAY_TICKS * 6) {
      advanceTo(w, w.tick + 20);
      for (const b of works) staff(w, b.id);
      t += 20;
    }
    expect(w.stock.ftlcore).toBeGreaterThan(0);
  });

  it('reports what the industry makes and uses per day', () => {
    const w = rich(createWorld(4));
    const smelter = build(w, 'smelter')!;
    advanceTo(w, w.tick + CATALOG.smelter.buildTicks + 1);
    staff(w, smelter.id);
    w.mood = 100;
    const f = flows(w);
    // Full staff at mood 100: a cycle every 200 ticks, 12 a day.
    expect(f.alloys.made).toBe(24);
    expect(f.ore.used).toBe(36);
  });

  it('replays the same with industry running', () => {
    const w = rich(createWorld(5));
    for (let i = 0; i < 2; i++) build(w, 'apartments');
    build(w, 'mine');
    build(w, 'smelter');
    advanceTo(w, w.tick + DAY_TICKS);
    const again = replay(5, w.log, w.tick);
    // replay starts from the default treasury; the log records only what happened.
    expect(GOODS.map((g: Good) => again.stock[g])).toEqual(GOODS.map((g: Good) => w.stock[g]));
    expect(worldHash({ ...again, credits: w.credits, carry: w.carry })).toBe(worldHash(w));
  });
});

describe('fields', () => {
  it('a farm turns its land into crop fields', () => {
    const w = rich(createWorld(1));
    const farm = build(w, 'farm')!;
    expect(w.city.ground[tileIndex(farm.x, farm.y)]).toBe(Ground.Field);
  });
});
