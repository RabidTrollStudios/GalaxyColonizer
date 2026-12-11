import { describe, expect, it } from 'vitest';
import { checkBuild } from '../../src/sim/build';
import { CITY_SIZE, NEED_MAX } from '../../src/sim/city';
import { budget, MOVE_IN_MOOD, stepGrowth } from '../../src/sim/growth';
import { choose, homeInfo, MISERABLE, moodOf, PASS } from '../../src/sim/needs';
import { DAY_TICKS, Where } from '../../src/sim/traffic';
import { advanceTo, createWorld, issue, type World } from '../../src/sim/world';

const at = (hour: number, day = 1) => Math.floor(((day - 1) * 24 + hour) * (DAY_TICKS / 24));

/** A citizen who lives in a home that lacks `service`, if any. */
function homeWithout(world: World, service: 'power' | 'waterworks' | 'school') {
  return world.city.buildings.find((b) => !b.gone && b.residents > 0 && b.progress === 0 && !homeInfo(world.city, b).services[service]);
}

describe('needs', () => {
  it('run down through the day, and rest comes back overnight at home', () => {
    const w = createWorld(1);
    advanceTo(w, at(9));
    const morning = w.city.citizens.map((c) => c.food);
    advanceTo(w, at(14));
    const afternoon = w.city.citizens.map((c) => c.food);
    // Most people at work all day: their food only falls.
    const fell = morning.filter((f, i) => afternoon[i] < f).length;
    expect(fell).toBeGreaterThan(w.city.citizens.length * 0.6);
    advanceTo(w, at(23));
    const late = w.city.citizens.map((c) => c.rest);
    advanceTo(w, at(5, 2));
    const rested = w.city.citizens.filter((c, i) => c.rest > late[i] || c.rest === NEED_MAX).length;
    expect(rested).toBeGreaterThan(w.city.citizens.length * 0.9);
  });

  it('a citizen goes to the place that meets their worst need, and it helps', () => {
    const w = createWorld(2);
    advanceTo(w, at(19));
    const c = w.city.citizens.find((x) => w.traffic.where[x.id] === Where.Home && x.job >= 0)!;
    c.food = 50;
    c.fun = 900;
    c.health = 900;
    const trip = choose(w.city, c);
    expect(trip?.need).toBe('food');
    expect(w.city.buildings[trip!.to].kind).toBe('shop');
    expect(w.traffic.visit(c.id, c.home, trip!.to, 40, w.tick)).toBe(true);
    for (let i = 0; i < 600 && w.traffic.where[c.id] === Where.Travel; i++) advanceTo(w, w.tick + 1);
    expect(w.traffic.where[c.id]).toBe(Where.Out);
    expect(c.food).toBeGreaterThan(500);
  });

  it('stays home when nothing is worth the trip', () => {
    const w = createWorld(2);
    const c = w.city.citizens[0];
    c.food = c.fun = c.health = c.rest = NEED_MAX;
    expect(choose(w.city, c)).toBeNull();
  });

  it('puts people on the streets in the evening to meet their needs', () => {
    const w = createWorld(3);
    advanceTo(w, at(19, 2));
    const errands = w.traffic.travellers.filter((v) => v.kind === 'errand').length;
    expect(errands).toBeGreaterThan(100);
  });
});

describe('mood', () => {
  it('rises when a missing service is built within reach', () => {
    const w = createWorld(1);
    const home = homeWithout(w, 'power')!;
    expect(home).toBeTruthy();
    // Find the spot for a power plant nearest that home.
    let spot: { x: number; y: number } | null = null;
    let best = 1e9;
    for (let y = 0; y < CITY_SIZE; y++) {
      for (let x = 0; x < CITY_SIZE; x++) {
        if (!checkBuild(w.city, w.credits, 'power', x, y).ok) continue;
        const d = Math.abs(x - home.x) + Math.abs(y - home.y);
        if (d < best) {
          best = d;
          spot = { x, y };
        }
      }
    }
    const person = w.city.citizens.find((c) => c.home === home.id && !c.gone)!;
    const snapshot = { ...person };
    const before = moodOf(w.city, snapshot);
    expect(issue(w, { op: 'build', kind: 'power', ...spot! })).toBe(true);
    advanceTo(w, w.tick + 700);
    expect(homeInfo(w.city, home).services.power).toBe(true);
    // The same person with the same needs, now with power: 8 points happier.
    const after = moodOf(w.city, { ...snapshot });
    expect(after - before).toBeGreaterThanOrEqual(8);
  });

  it('a citizen miserable for a whole day moves away', () => {
    const w = createWorld(4);
    advanceTo(w, at(23));
    const home = homeWithout(w, 'power') ?? w.city.buildings.find((b) => b.residents > 0)!;
    const c = w.city.citizens.find((x) => x.home === home.id && !x.gone && w.traffic.where[x.id] === Where.Home)!;
    const occupants = w.city.occupants[home.id];
    if (c.job >= 0) {
      w.city.staff[c.job]--;
      c.job = -1;
    }
    c.food = c.fun = c.health = c.rest = 0;
    c.sad = DAY_TICKS - PASS;
    expect(moodOf(w.city, c)).toBeLessThan(MISERABLE);
    advanceTo(w, w.tick + PASS);
    expect(c.gone).toBe(true);
    expect(w.traffic.where[c.id]).toBe(Where.Gone);
    // The home's count follows its living residents (a newcomer may already have taken the room).
    const living = w.city.citizens.filter((x) => !x.gone && x.home === home.id).length;
    expect(w.city.occupants[home.id]).toBe(living);
    expect(living).toBeLessThanOrEqual(occupants);
  });

  it('a happy city pays more tax', () => {
    const w = createWorld(5);
    w.mood = 100;
    const rich = budget(w).income;
    w.mood = 0;
    const poor = budget(w).income;
    expect(rich).toBeGreaterThan(poor * 1.9);
  });

  it('nobody moves to an unhappy city', () => {
    const w = createWorld(5);
    const home = w.city.buildings.find((b) => b.kind === 'house' && !b.gone)!;
    issue(w, { op: 'clear', x: home.x, y: home.y });
    issue(w, { op: 'build', kind: 'house', x: home.x, y: home.y });
    const built = w.city.buildings[w.city.buildings.length - 1];
    // Finish the house without letting anyone in yet.
    built.progress = 1;
    w.mood = MOVE_IN_MOOD - 1;
    const people = w.city.citizens.length;
    // The growth rule alone, with the mood held low: the empty house stays empty.
    for (let i = 0; i < 50; i++) {
      w.tick += 10;
      w.mood = MOVE_IN_MOOD - 1;
      stepGrowth(w);
    }
    expect(built.progress).toBe(0);
    expect(w.city.citizens.length).toBe(people);
    // Cheer the city up and they come.
    for (let i = 0; i < 5; i++) {
      w.tick += 10;
      w.mood = MOVE_IN_MOOD + 10;
      stepGrowth(w);
    }
    expect(w.city.citizens.length).toBeGreaterThan(people);
  });

  it('the starting cities stay steady for three days: no exodus, moods in the middle', () => {
    for (const seed of [1, 2, 3]) {
      const w = createWorld(seed);
      const people = w.city.citizens.length;
      advanceTo(w, at(12, 4));
      const left = w.city.citizens.filter((c) => c.gone).length;
      expect(left).toBeLessThan(people * 0.02);
      expect(w.mood).toBeGreaterThanOrEqual(45);
      expect(w.mood).toBeLessThanOrEqual(80);
    }
  });
});
