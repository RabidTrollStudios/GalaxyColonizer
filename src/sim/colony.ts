import { CATALOG, GOODS, PRICE, type Good } from './catalog';
import { connected, easyPlace } from './build';
import {
  CITY_SIZE,
  Ground,
  addBuilding,
  doorFor,
  isFinished,
  newCitizen,
  placeDeposits,
  tileIndex,
  type City,
} from './city';
import { habitability, KESTARI } from './race';
import { hash, Rng } from './rng';
import { isKnown } from './survey';
import { hops, type Body } from './system';
import { DAY_TICKS, Traffic, Where } from './traffic';
import { emptyStock } from './production';
import { leave } from './needs';
import type { Settlement, World } from './world';

// Reaching another world. The home city builds a spaceport (where surplus
// goods can be sold, and ships load) and a shipyard (which assembles colony
// ships). A colony ship carries its hull and drive, cargo for the kind of
// colony, and volunteers from the home city, across the system faster than
// light. It lands and founds a new city with the same structure as home: a
// sealed habitat, a terraforming project, or an open settlement on a world
// that is already habitable. Colonies live on what they are sent until they
// can make their own, so supply ships keep them going.

export type ColonyMode = 'habitat' | 'terraform' | 'open';

export interface Colony {
  mode: ColonyMode;
  founded: number;
  /** Terraforming progress (processor-ticks) and what it takes. */
  terraform: number;
  needed: number;
  /** The world's readings before terraforming began. */
  before: { temp: number; pressure: number; o2: number; n2: number; co2: number };
  /** Day of the last life-support and rations draw. */
  lastDraw: number;
  /** Days in a row the domes have been without life support. */
  airless: number;
}

export interface Ship {
  kind: 'colony' | 'supply';
  /** Destination world, and the settlement there (-1 for a new colony). */
  to: number;
  settlement: number;
  depart: number;
  arrive: number;
  cargo: Partial<Record<Good, number>>;
  colonists: number;
  mode: ColonyMode;
}

export const COLONISTS = 40;
/** Volunteers come from citizens at least this happy. */
export const VOLUNTEER_MOOD = 55;
/** Terraforming takes this many days with every processor it needs running. */
export const TERRAFORM_DAYS = 10;
/** Each colonist needs this share of a unit of life support a day (sealed), and of rations. */
const LIFE_PER = 40;
const RATIONS_PER = 4;
/** Days without life support before colonists start to leave, and how many go each day after. */
const AIRLESS_DAYS = 2;
const EVACUATE_PER_DAY = 10;
/** Where a terraformed world ends up. */
const TERRAFORMED = { temp: 18, pressure: 1000, o2: 21, n2: 78, co2: 1 };

function hasFinished(city: City, kind: string): boolean {
  return city.buildings.some((b) => b.kind === kind && isFinished(b));
}

/** How long a trip takes from home, in ticks. */
export function tripTicks(world: World, body: Body): number {
  return 600 + 600 * hops(world.system, body);
}

/** Which kind of colony suits a world, given its verdict for the Kestari. */
export function modesFor(body: Body): ColonyMode[] {
  const v = habitability(body, KESTARI).verdict;
  if (v === 'habitable') return ['open'];
  if (v === 'terraform') return ['terraform', 'habitat'];
  if (v === 'habitat') return ['habitat'];
  return [];
}

/** Everything a colony ship needs on board. */
export function manifest(world: World, body: Body, mode: ColonyMode): Partial<Record<Good, number>> {
  // Hull and drive, plus about six days of rations and air for forty people.
  const m: Partial<Record<Good, number>> = { alloys: 40, electronics: 12, ftlcore: 1, fuel: 20 + 10 * hops(world.system, body), rations: 60 };
  if (mode === 'habitat') Object.assign(m, { modules: 6, lifesupport: 6 });
  if (mode === 'terraform') Object.assign(m, { modules: 4, lifesupport: 6, atmoproc: Math.min(4, Math.max(1, habitability(body, KESTARI).processors)) });
  if (mode === 'open') Object.assign(m, { modules: 2 });
  return m;
}

/** Home citizens willing to go: happy enough, and at home right now. */
export function volunteers(world: World): number[] {
  const home = world.settlements[0];
  const out: number[] = [];
  for (const c of home.city.citizens) {
    if (c.gone || c.mood < VOLUNTEER_MOOD || home.traffic.where[c.id] !== Where.Home) continue;
    out.push(c.id);
  }
  return out;
}

export interface LaunchCheck {
  ok: boolean;
  reason: string;
  /** Goods still missing from home's stores. */
  short: Partial<Record<Good, number>>;
}

export function checkLaunch(world: World, bodyId: number, mode: ColonyMode): LaunchCheck {
  const short: Partial<Record<Good, number>> = {};
  const body = world.system.bodies[bodyId];
  const no = (reason: string): LaunchCheck => ({ ok: false, reason, short });
  if (!body) return no('No such world');
  if (body.home) return no('That is home');
  if (!isKnown(world, bodyId)) return no('Survey it first');
  if (!modesFor(body).includes(mode)) return no(mode === 'open' ? 'The Kestari can’t live in the open there' : `No ${mode} colony is possible there`);
  if (world.settlements.some((s) => s.body === bodyId) || world.ships.some((s) => s.kind === 'colony' && s.to === bodyId)) return no('A colony is already there or on its way');
  const home = world.settlements[0];
  if (!hasFinished(home.city, 'shipyard')) return no('Build a Shipyard first');
  const need = manifest(world, body, mode);
  for (const g of GOODS) {
    const n = need[g] ?? 0;
    if (home.stock[g] < n) short[g] = n - home.stock[g];
  }
  if (Object.keys(short).length) return no('Not enough on hand yet');
  if (volunteers(world).length < COLONISTS) return no(`Needs ${COLONISTS} happy volunteers at home`);
  return { ok: true, reason: '', short };
}

/** Loads and launches a colony ship. False if it can't go. */
export function launchColony(world: World, bodyId: number, mode: ColonyMode): boolean {
  if (!checkLaunch(world, bodyId, mode).ok) return false;
  const home = world.settlements[0];
  const body = world.system.bodies[bodyId];
  const cargo = manifest(world, body, mode);
  for (const g of GOODS) home.stock[g] -= cargo[g] ?? 0;
  // The volunteers leave home.
  const going = volunteers(world).slice(0, COLONISTS);
  for (const id of going) {
    const c = home.city.citizens[id];
    c.gone = true;
    home.city.occupants[c.home]--;
    if (c.job >= 0) home.city.staff[c.job]--;
    home.traffic.where[id] = Where.Gone;
  }
  // The drive and hull are spent getting there; the rest is unloaded.
  const unload: Partial<Record<Good, number>> = { ...cargo, alloys: 0, electronics: 0, ftlcore: 0, fuel: 0 };
  world.ships.push({ kind: 'colony', to: bodyId, settlement: -1, depart: world.tick, arrive: world.tick + tripTicks(world, body), cargo: unload, colonists: COLONISTS, mode });
  return true;
}

/** Fuel a supply ship burns to reach a world. */
export function supplyFuel(world: World, body: Body): number {
  return 5 + 5 * hops(world.system, body);
}

export function checkSupply(world: World, to: number, cargo: Partial<Record<Good, number>>): { ok: boolean; reason: string } {
  const home = world.settlements[0];
  const s = world.settlements[to];
  if (!s || to === 0) return { ok: false, reason: 'No such colony' };
  if (!hasFinished(home.city, 'spaceport')) return { ok: false, reason: 'Build a Spaceport first' };
  const fuel = supplyFuel(world, world.system.bodies[s.body]);
  let total = 0;
  for (const g of GOODS) {
    const n = cargo[g] ?? 0;
    if (n < 0 || !Number.isInteger(n)) return { ok: false, reason: 'Bad cargo' };
    total += n;
    if (home.stock[g] < n + (g === 'fuel' ? fuel : 0)) return { ok: false, reason: `Not enough ${g} at home` };
  }
  if (total === 0) return { ok: false, reason: 'Nothing to send' };
  if (home.stock.fuel < fuel + (cargo.fuel ?? 0)) return { ok: false, reason: `Needs ${fuel} fuel for the trip` };
  return { ok: true, reason: '' };
}

/** Sends goods from home to a colony. */
export function sendSupply(world: World, to: number, cargo: Partial<Record<Good, number>>): boolean {
  if (!checkSupply(world, to, cargo).ok) return false;
  const home = world.settlements[0];
  const s = world.settlements[to];
  const body = world.system.bodies[s.body];
  home.stock.fuel -= supplyFuel(world, body);
  const load: Partial<Record<Good, number>> = {};
  for (const g of GOODS) {
    const n = cargo[g] ?? 0;
    if (!n) continue;
    home.stock[g] -= n;
    load[g] = n;
  }
  world.ships.push({ kind: 'supply', to: s.body, settlement: to, depart: world.tick, arrive: world.tick + tripTicks(world, body), cargo: load, colonists: 0, mode: s.colony!.mode });
  return true;
}

/** Sells goods from home's stores at the spaceport. */
export function sell(world: World, good: Good, amount: number): boolean {
  const home = world.settlements[0];
  if (!GOODS.includes(good) || !Number.isInteger(amount) || amount <= 0 || home.stock[good] < amount) return false;
  if (!hasFinished(home.city, 'spaceport')) return false;
  home.stock[good] -= amount;
  world.credits += PRICE[good] * amount;
  return true;
}

export function stepShips(world: World): void {
  const landed = world.ships.filter((s) => s.arrive <= world.tick);
  if (!landed.length) return;
  world.ships = world.ships.filter((s) => s.arrive > world.tick);
  for (const ship of landed) {
    if (ship.kind === 'colony') found(world, ship);
    else {
      const s = world.settlements[ship.settlement];
      for (const g of GOODS) s.stock[g] += ship.cargo[g] ?? 0;
    }
  }
}

/** The colony city as it lands: a pad, roads, homes for everyone, a shop, a clinic, a garden. */
export function colonyCity(world: World, body: Body, mode: ColonyMode): City {
  const seed = hash(world.seed, 60, body.id);
  const rng = new Rng(seed);
  const n = CITY_SIZE * CITY_SIZE;
  const c = 32;
  const city: City = {
    name: body.name + (mode === 'habitat' ? ' Habitat' : ' Colony'),
    seed,
    size: CITY_SIZE,
    ground: new Uint8Array(n),
    owner: new Int16Array(n).fill(-1),
    buildings: [],
    citizens: [],
    occupants: [],
    staff: [],
    centre: tileIndex(c, c),
    radius: 8,
    version: 0,
    deposit: new Uint8Array(n),
    sealed: mode !== 'open',
  };
  // A short cross of streets, and a ring road a block out.
  for (let d = -8; d <= 8; d++) {
    city.ground[tileIndex(c + d, c)] = Ground.Road;
    city.ground[tileIndex(c, c + d)] = Ground.Road;
  }
  for (let d = -5; d <= 5; d++) {
    for (const [x, y] of [
      [c + d, c - 5],
      [c + d, c + 5],
      [c - 5, c + d],
      [c + 5, c + d],
    ]) {
      city.ground[tileIndex(x, y)] = Ground.Road;
    }
  }
  // Ore and rare ground as rich as the world's survey says.
  placeDeposits(city, rng, c, c, [
    ['ore', 1 + body.ore, 2, 2],
    ['rare', body.rare, 1, 1],
  ]);
  const reach = () => connected(city);
  const put = (kind: Parameters<typeof addBuilding>[1], near: [number, number]): boolean => {
    const spot = easyPlace(city, kind, near[0], near[1], true);
    if (!spot) return false;
    const r = reach();
    const door = doorFor(city, spot.x, spot.y, CATALOG[kind].size, (t) => r[t] === 1);
    addBuilding(city, kind, spot.x, spot.y, CATALOG[kind].floors, door, 0);
    return true;
  };
  put('pad', [c + 2, c + 2]);
  const homeKind = mode === 'open' ? 'apartments' : 'dome';
  const perHome = CATALOG[homeKind].residents * CATALOG[homeKind].floors * CATALOG[homeKind].size ** 2;
  const spots: [number, number][] = [
    [c - 2, c - 2],
    [c + 2, c - 2],
    [c - 2, c + 2],
    [c - 7, c - 2],
    [c + 7, c - 2],
    [c - 7, c + 2],
    [c + 7, c + 2],
    [c - 2, c - 7],
  ];
  for (let made = 0, i = 0; made < COLONISTS && i < spots.length; i++) if (put(homeKind, spots[i])) made += perHome;
  put('shop', [c + 6, c + 6]);
  put('clinic', [c - 6, c - 6]);
  put('garden', [c - 6, c + 6]);
  city.version = 1;
  return city;
}

function found(world: World, ship: Ship): void {
  const body = world.system.bodies[ship.to];
  const city = colonyCity(world, body, ship.mode);
  // The colonists move in.
  const homes = city.buildings.filter((b) => b.residents > 0);
  const work = city.buildings.filter((b) => b.jobs > 0);
  for (let i = 0; i < ship.colonists; i++) {
    const home = homes.find((h) => city.occupants[h.id] < h.residents);
    if (!home) break;
    const job = work.find((w) => city.staff[w.id] < w.jobs);
    const c = newCitizen(world.rng, city.citizens.length, home.id, job ? job.id : -1);
    c.mood = 70;
    city.citizens.push(c);
    city.occupants[home.id]++;
    if (job) city.staff[job.id]++;
  }
  const h = habitability(body, KESTARI);
  const colony: Colony = {
    mode: ship.mode,
    founded: world.tick,
    terraform: 0,
    needed: ship.mode === 'terraform' ? h.processors * TERRAFORM_DAYS * DAY_TICKS : 0,
    before: { temp: body.temp, pressure: body.pressure, o2: body.o2, n2: body.n2, co2: body.co2 },
    lastDraw: Math.floor(world.tick / DAY_TICKS),
    airless: 0,
  };
  const s: Settlement = { name: city.name, body: body.id, city, traffic: new Traffic(city), stock: emptyStock(), mood: 70, carry: 0, colony };
  for (const g of GOODS) s.stock[g] += ship.cargo[g] ?? 0;
  world.settlements.push(s);
  world.founded.push({ settlement: world.settlements.length - 1, tick: world.tick });
  placeProcessors(s);
}

/** Every atmosphere processor in a terraforming colony's stores stands as a tower and runs. */
function placeProcessors(s: Settlement): void {
  if (s.colony?.mode !== 'terraform') return;
  const city = s.city;
  const standing = city.buildings.filter((b) => b.kind === 'processor' && !b.gone).length;
  for (let k = standing; k < s.stock.atmoproc; k++) {
    // Along the outer roads, spread round the ring.
    let placed = false;
    for (let r = 6; r < 20 && !placed; r++) {
      for (let a = 0; a < 16 && !placed; a++) {
        const x = 32 + Math.round(Math.cos(((a + k * 5) / 16) * Math.PI * 2) * r);
        const y = 32 + Math.round(Math.sin(((a + k * 5) / 16) * Math.PI * 2) * r);
        if (!canStand(city, x, y)) continue;
        const reach = connected(city);
        const door = doorFor(city, x, y, 1, (t) => reach[t] === 1);
        addBuilding(city, 'processor', x, y, CATALOG.processor.floors, door, 0);
        placed = true;
      }
    }
  }
}

function canStand(city: City, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= CITY_SIZE || y >= CITY_SIZE) return false;
  const i = tileIndex(x, y);
  if (city.owner[i] >= 0 || city.ground[i] !== Ground.Grass) return false;
  const reach = connected(city);
  return doorFor(city, x, y, 1, (t) => reach[t] === 1) >= 0;
}

/** Share of terraforming done, 0 to 100. */
export function terraformed(s: Settlement): number {
  const c = s.colony;
  if (!c || c.mode === 'habitat') return 0;
  if (c.mode === 'open') return 100;
  return Math.min(100, Math.floor((c.terraform * 100) / Math.max(1, c.needed)));
}

export function stepColony(world: World, s: Settlement): void {
  const colony = s.colony!;
  const city = s.city;
  const people = city.citizens.filter((c) => !c.gone);

  // Once a day the colony draws rations, and life support while it is sealed.
  const day = Math.floor(world.tick / DAY_TICKS);
  if (day > colony.lastDraw) {
    colony.lastDraw = day;
    const rations = Math.ceil(people.length / RATIONS_PER);
    const short = s.stock.rations < rations;
    s.stock.rations = Math.max(0, s.stock.rations - rations);
    if (short) for (const c of people) c.food = Math.min(c.food, 200);
    if (city.sealed) {
      const air = Math.ceil(people.length / LIFE_PER);
      const gasping = s.stock.lifesupport < air;
      s.stock.lifesupport = Math.max(0, s.stock.lifesupport - air);
      // Without life support the domes go stale: everyone's health suffers, and after a couple of
      // days people give up and leave on the next ship out.
      colony.airless = gasping ? colony.airless + 1 : 0;
      if (gasping) for (const c of people) c.health = Math.min(c.health, 100);
      if (colony.airless >= AIRLESS_DAYS) {
        const leaving = people.slice().sort((a, b) => a.mood - b.mood || a.id - b.id).slice(0, EVACUATE_PER_DAY);
        for (const c of leaving) leave(world, c, s);
      }
    }
  }

  if (colony.mode !== 'terraform') return;
  placeProcessors(s);
  const running = city.buildings.filter((b) => b.kind === 'processor' && isFinished(b)).length;
  colony.terraform = Math.min(colony.needed, colony.terraform + running);
  if (world.tick % 100 === 0 || colony.terraform >= colony.needed) {
    // The world's readings move toward what the Kestari need.
    const body = world.system.bodies[s.body];
    const f = colony.terraform / Math.max(1, colony.needed);
    const toward = (a: number, b: number) => Math.round(a + (b - a) * f);
    body.temp = toward(colony.before.temp, TERRAFORMED.temp);
    body.pressure = toward(colony.before.pressure, TERRAFORMED.pressure);
    body.o2 = toward(colony.before.o2, TERRAFORMED.o2);
    body.co2 = toward(colony.before.co2, TERRAFORMED.co2);
    body.n2 = 100 - body.o2 - body.co2;
    if (colony.terraform >= colony.needed) {
      // Breathable: the domes can open, and ordinary homes are allowed.
      colony.mode = 'open';
      city.sealed = false;
      city.version++;
    }
  }
}
