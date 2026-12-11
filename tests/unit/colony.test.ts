import { describe, expect, it } from 'vitest';
import { CATALOG, PRICE, type Good } from '../../src/sim/catalog';
import { checkBuild } from '../../src/sim/build';
import { COLONISTS, checkLaunch, manifest, modesFor, terraformed, tripTicks, volunteers, type ColonyMode } from '../../src/sim/colony';
import { habitability } from '../../src/sim/race';
import { surveyCost } from '../../src/sim/survey';
import { DAY_TICKS, Where } from '../../src/sim/traffic';
import { advanceTo, createWorld, issue, worldHash, type World } from '../../src/sim/world';
import { build } from './helpers';

/** A home city with a spaceport and shipyard, every world surveyed, and money to spare. */
function ready(seed = 1): World {
  const w = createWorld(seed);
  w.credits = 500_000;
  build(w, 'spaceport');
  advanceTo(w, w.tick + CATALOG.spaceport.buildTicks + 1);
  build(w, 'shipyard');
  advanceTo(w, w.tick + CATALOG.shipyard.buildTicks + 1);
  for (const b of w.system.bodies) w.survey[b.id] = surveyCost(w.system, b);
  return w;
}

function stockFor(w: World, cargo: Partial<Record<Good, number>>): void {
  for (const [g, n] of Object.entries(cargo)) w.stock[g as Good] += n ?? 0;
}

/** Waits for night, when nearly everyone is home and can volunteer. */
function night(w: World): void {
  advanceTo(w, Math.ceil(w.tick / DAY_TICKS) * DAY_TICKS + 200);
}

const terraformable = (w: World) => w.system.bodies.find((b) => habitability(b).verdict === 'terraform')!;
const habitatOnly = (w: World) => w.system.bodies.find((b) => !b.home && b.solid && habitability(b).verdict === 'habitat')!;

function launch(w: World, mode: ColonyMode, body = mode === 'habitat' ? habitatOnly(w) : terraformable(w)): number {
  stockFor(w, manifest(w, body, mode));
  night(w);
  expect(issue(w, { op: 'launch', body: body.id, mode })).toBe(true);
  return body.id;
}

describe('the spaceport', () => {
  it('sells goods for credits, only once it stands', () => {
    const w = createWorld(1);
    w.stock.alloys = 50;
    expect(issue(w, { op: 'sell', good: 'alloys', amount: 10 })).toBe(false);
    w.credits = 100_000;
    build(w, 'spaceport');
    advanceTo(w, w.tick + CATALOG.spaceport.buildTicks + 1);
    const before = w.credits;
    expect(issue(w, { op: 'sell', good: 'alloys', amount: 10 })).toBe(true);
    expect(w.credits).toBe(before + 10 * PRICE.alloys);
    expect(w.stock.alloys).toBe(40);
    expect(issue(w, { op: 'sell', good: 'alloys', amount: 41 })).toBe(false);
  });

  it('a shipyard needs a spaceport first', () => {
    const w = createWorld(1);
    w.credits = 100_000;
    let reason = '';
    for (let y = 0; y < 64 && !reason; y++) {
      for (let x = 0; x < 64 && !reason; x++) {
        const c = checkBuild(w.city, w.credits, 'shipyard', x, y);
        if (c.reason.startsWith('Needs a Spaceport')) reason = c.reason;
      }
    }
    expect(reason).toBe('Needs a Spaceport first');
  });
});

describe('launching a colony', () => {
  it('says what is missing, in order', () => {
    const w = createWorld(1);
    const t = terraformable(w);
    expect(checkLaunch(w, t.id, 'terraform').reason).toBe('Survey it first');
    for (const b of w.system.bodies) w.survey[b.id] = surveyCost(w.system, b);
    expect(checkLaunch(w, t.id, 'terraform').reason).toBe('Build a Shipyard first');
    const r = ready();
    const c = checkLaunch(r, terraformable(r).id, 'terraform');
    expect(c.reason).toBe('Not enough on hand yet');
    expect(c.short.ftlcore).toBe(1);
    expect(checkLaunch(r, r.system.home, 'open').reason).toBe('That is home');
  });

  it('offers the right kinds of colony for each world', () => {
    const w = createWorld(1);
    expect(modesFor(terraformable(w))).toEqual(['terraform', 'habitat']);
    expect(modesFor(habitatOnly(w))).toEqual(['habitat']);
    expect(modesFor(w.system.bodies.find((b) => !b.solid)!)).toEqual([]);
  });

  it('loads the ship, takes the volunteers, and flies', () => {
    const w = ready();
    const people = w.city.citizens.filter((c) => !c.gone).length;
    const body = terraformable(w);
    const need = manifest(w, body, 'terraform');
    stockFor(w, need);
    night(w);
    expect(volunteers(w).length).toBeGreaterThanOrEqual(COLONISTS);
    expect(issue(w, { op: 'launch', body: body.id, mode: 'terraform' })).toBe(true);
    for (const g of Object.keys(need) as Good[]) expect(w.stock[g]).toBe(0);
    expect(w.city.citizens.filter((c) => !c.gone).length).toBe(people - COLONISTS);
    expect(w.ships).toHaveLength(1);
    expect(w.ships[0].arrive - w.tick).toBe(tripTicks(w, body));
    // Only one colony per world.
    stockFor(w, need);
    expect(checkLaunch(w, body.id, 'terraform').reason).toBe('A colony is already there or on its way');
  });
});

describe('a colony', () => {
  it('lands and founds a city with the same structure as home', () => {
    const w = ready();
    const body = launch(w, 'terraform');
    advanceTo(w, w.ships[0].arrive + 1);
    expect(w.settlements).toHaveLength(2);
    const s = w.settlements[1];
    expect(s.body).toBe(body);
    expect(s.city.citizens.filter((c) => !c.gone)).toHaveLength(COLONISTS);
    expect(s.city.sealed).toBe(true);
    const kinds = s.city.buildings.map((b) => b.kind);
    expect(kinds).toContain('pad');
    expect(kinds.filter((k) => k === 'dome').length).toBeGreaterThanOrEqual(4);
    expect(kinds.filter((k) => k === 'processor').length).toBe(manifest(w, w.system.bodies[body], 'terraform').atmoproc);
    expect(s.stock.rations).toBe(60);
    // Its people live their own lives on their own streets.
    advanceTo(w, w.tick + DAY_TICKS);
    expect(s.traffic.travellers.length + s.traffic.census().work + s.traffic.census().home).toBeGreaterThan(0);
    expect(w.founded).toEqual([{ settlement: 1, tick: expect.any(Number) }]);
  });

  it('can only house people in domes while the air is unbreathable', () => {
    const w = ready();
    launch(w, 'habitat');
    advanceTo(w, w.ships[0].arrive + 1);
    const city = w.settlements[1].city;
    let houseReason = '';
    let domeOk = false;
    for (let y = 20; y < 44; y++) {
      for (let x = 20; x < 44; x++) {
        const h = checkBuild(city, w.credits, 'house', x, y);
        if (h.reason.startsWith("The air isn't breathable")) houseReason = h.reason;
        if (checkBuild(city, w.credits, 'dome', x, y).ok) domeOk = true;
      }
    }
    expect(houseReason).toBe("The air isn't breathable: build habitat domes");
    expect(domeOk).toBe(true);
    // And the player can build there, through the same commands.
    expect(issue(w, { op: 'road', x0: 32, y0: 40, x1: 32, y1: 42, at: 1 })).toBe(true);
  });

  it('runs on its stores of air and rations, and people leave when the air runs out', () => {
    const w = ready();
    launch(w, 'habitat');
    advanceTo(w, w.ships[0].arrive + 1);
    const s = w.settlements[1];
    const air = s.stock.lifesupport;
    advanceTo(w, w.tick + DAY_TICKS);
    expect(s.stock.lifesupport).toBe(air - 1);
    s.stock.lifesupport = 0;
    advanceTo(w, w.tick + DAY_TICKS * 4);
    expect(s.city.citizens.filter((c) => !c.gone).length).toBeLessThan(COLONISTS);
  });

  it('supply ships bring goods from home', () => {
    const w = ready();
    launch(w, 'habitat');
    advanceTo(w, w.ships[0].arrive + 1);
    const s = w.settlements[1];
    stockFor(w, { lifesupport: 5, rations: 40, fuel: 20 });
    expect(issue(w, { op: 'supply', to: 1, cargo: { lifesupport: 5, rations: 40 } })).toBe(true);
    expect(w.stock.lifesupport).toBe(0);
    // Hold off the colony's daily draw so only the delivery changes its stores.
    s.colony!.lastDraw = 1e9;
    const before = s.stock.lifesupport;
    advanceTo(w, w.ships[0].arrive + 1);
    expect(s.stock.lifesupport).toBe(before + 5);
    // Nothing to send, or no fuel: no ship.
    expect(issue(w, { op: 'supply', to: 1, cargo: {} })).toBe(false);
    w.stock.fuel = 0;
    w.stock.rations = 10;
    expect(issue(w, { op: 'supply', to: 1, cargo: { rations: 10 } })).toBe(false);
  });

  it('terraforming with enough processors makes the world habitable, and the domes open', () => {
    const w = ready();
    const id = launch(w, 'terraform');
    advanceTo(w, w.ships[0].arrive + 1);
    const s = w.settlements[1];
    const body = w.system.bodies[id];
    const tempBefore = body.temp;
    // Send the rest of the processors it needs.
    s.stock.atmoproc = habitability({ ...body, ...s.colony!.before }).processors;
    s.stock.lifesupport = 40;
    s.stock.rations = 400;
    advanceTo(w, w.tick + DAY_TICKS * 3);
    expect(terraformed(s)).toBeGreaterThan(0);
    expect(Math.abs(body.temp - 18)).toBeLessThan(Math.abs(tempBefore - 18));
    advanceTo(w, w.tick + DAY_TICKS * 9);
    expect(terraformed(s)).toBe(100);
    expect(habitability(body).verdict).toBe('habitable');
    expect(s.colony!.mode).toBe('open');
    expect(s.city.sealed).toBe(false);
  });

  it('grows by births while happy, never by migrants', () => {
    const w = ready();
    launch(w, 'habitat');
    advanceTo(w, w.ships[0].arrive + 1);
    const s = w.settlements[1];
    s.stock.lifesupport = 40;
    s.stock.rations = 400;
    advanceTo(w, w.tick + DAY_TICKS * 2);
    const people = s.city.citizens.filter((c) => !c.gone).length;
    // At most one birth every 200 ticks.
    expect(people).toBeLessThanOrEqual(COLONISTS + (DAY_TICKS * 2) / 200);
    const room = s.city.buildings.reduce((n, b) => n + b.residents, 0);
    expect(people).toBeLessThanOrEqual(room);
  });

  it('the whole thing is deterministic', () => {
    const run = () => {
      const w = ready(2);
      launch(w, 'terraform');
      advanceTo(w, w.ships[0].arrive + DAY_TICKS);
      return worldHash(w);
    };
    expect(run()).toBe(run());
  });

  it('home volunteers are gone for good from home', () => {
    const w = ready();
    launch(w, 'habitat');
    const gone = w.city.citizens.filter((c) => c.gone);
    expect(gone.length).toBeGreaterThanOrEqual(COLONISTS);
    for (const c of gone.slice(-COLONISTS)) expect(w.traffic.where[c.id]).toBe(Where.Gone);
  });
});
