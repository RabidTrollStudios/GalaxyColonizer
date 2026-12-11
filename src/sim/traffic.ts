import { type City, Ground, isFinished, roadPath, satisfy, type BuildingKind, type Citizen } from './city';
import type { Good } from './catalog';
import { hash } from './rng';

// Citizens travel the streets: to work in the morning, home in the evening,
// out to the shops some evenings, and lunch walks downtown. Trucks run between
// factories and shops all day. Nobody is steered by the player.

export const TICKS_PER_SECOND = 10;
/** One game day is four real minutes at 1x speed. */
export const DAY_TICKS = 2400;
/** Sub-steps per tile along a path. */
export const STEP = 256;
const CAR_SPEED = 40;
const WALK_SPEED = 14;
const WALK_MAX_TILES = 8;

export enum Where {
  Home,
  Work,
  Out,
  Travel,
  /** Moved away from the city. */
  Gone,
}

export type TripKind = 'commute' | 'home' | 'errand' | 'lunch' | 'truck' | 'cargo';

export interface Traveller {
  /** Citizen id, or -1 for a truck. */
  citizen: number;
  kind: TripKind;
  path: number[];
  /** Progress in sub-steps; arrives at (path.length - 1) * STEP. */
  pos: number;
  speed: number;
  car: boolean;
  /** Where the citizen will be once they arrive. */
  arrive: Where;
  /** Seed for looks (car colour and so on). */
  look: number;
  /** A trip back that starts `stay` ticks after this one arrives. */
  then: Pending | null;
  stay: number;
  /** The kind of place visited, whose effect on needs applies on arrival. */
  serves: BuildingKind | null;
  /** Goods on board a cargo truck, delivered into store on arrival. */
  cargo: Good | null;
  amount: number;
}

interface Pending {
  citizen: number;
  from: number;
  to: number;
  kind: TripKind;
  arrive: Where;
}

export function minuteOfDay(tick: number): number {
  return Math.floor(((tick % DAY_TICKS) * 1440) / DAY_TICKS);
}

export function dayOf(tick: number): number {
  return Math.floor(tick / DAY_TICKS) + 1;
}

function tickOfMinute(minute: number): number {
  return Math.floor((minute * DAY_TICKS) / 1440);
}

export class Traffic {
  readonly city: City;
  travellers: Traveller[] = [];
  /** Cargo that arrived at a depot since the world last collected it. */
  deliveries: { good: Good; amount: number }[] = [];
  where: Uint8Array;
  private paths = new Map<number, number[] | null>();
  /** Citizens setting off at each tick of the day. */
  private goBucket: number[][] = [];
  private backBucket: number[][] = [];
  /** One-off trips by absolute tick (returns from errands and lunch). */
  private later = new Map<number, Pending[]>();
  private shops: number[] = [];
  private factories: number[] = [];
  private downtown: number[] = [];
  /** The city version the lists and cached paths belong to. */
  private seen = -1;

  constructor(city: City) {
    this.city = city;
    this.where = new Uint8Array(Math.max(16, city.citizens.length * 2)).fill(Where.Home);
    for (let t = 0; t < DAY_TICKS; t++) {
      this.goBucket.push([]);
      this.backBucket.push([]);
    }
    for (const c of city.citizens) this.schedule(c);
    this.refresh();
  }

  /** Every citizen is in the day's timetable; whether they go depends on having a job that day. */
  private schedule(c: Citizen): void {
    this.goBucket[tickOfMinute(c.leave)].push(c.id);
    this.backBucket[tickOfMinute(c.back)].push(c.id);
  }

  /** A newcomer, who starts at home. */
  addCitizen(c: Citizen): void {
    if (c.id >= this.where.length) {
      const grown = new Uint8Array(this.where.length * 2).fill(Where.Home);
      grown.set(this.where);
      this.where = grown;
    }
    this.where[c.id] = Where.Home;
    this.schedule(c);
  }

  /** After roads or buildings change: new destinations, and old routes may be gone. */
  private refresh(): void {
    if (this.seen === this.city.version) return;
    this.seen = this.city.version;
    this.paths.clear();
    const of = (kind: string) => this.city.buildings.filter((b) => b.kind === kind && isFinished(b)).map((b) => b.id);
    this.shops = of('shop');
    this.factories = of('factory');
    this.downtown = of('office');
  }

  path(from: number, to: number): number[] | null {
    const key = from * 4096 + to;
    let p = this.paths.get(key);
    if (p === undefined) {
      p = roadPath(this.city, from, to);
      this.paths.set(key, p);
    }
    return p;
  }

  private start(
    citizen: number,
    fromBuilding: number,
    toBuilding: number,
    kind: TripKind,
    arrive: Where,
    look: number,
    then: Pending | null = null,
    stay = 0,
    serves: BuildingKind | null = null,
  ): boolean {
    const b = this.city.buildings;
    if (b[fromBuilding].gone || b[toBuilding].gone) return false;
    const path = this.path(b[fromBuilding].door, b[toBuilding].door);
    if (!path) return false;
    const car = kind === 'truck' || kind === 'cargo' || path.length > WALK_MAX_TILES;
    this.travellers.push({ citizen, kind, path, pos: 0, speed: car ? CAR_SPEED : WALK_SPEED, car, arrive, look, then, stay, serves, cargo: null, amount: 0 });
    if (citizen >= 0) this.where[citizen] = Where.Travel;
    return true;
  }

  step(tick: number): void {
    const day = dayOf(tick);
    const t = tick % DAY_TICKS;
    const minute = minuteOfDay(tick);
    const cits = this.city.citizens;
    this.refresh();

    for (const id of this.goBucket[t]) {
      const c = cits[id];
      if (c.job >= 0 && this.where[id] === Where.Home) this.start(id, c.home, c.job, 'commute', Where.Work, hash(id, day));
    }
    for (const id of this.backBucket[t]) {
      const c = cits[id];
      if (c.job >= 0 && this.where[id] === Where.Work) this.start(id, c.job, c.home, 'home', Where.Home, hash(id, day, 1));
    }

    // Lunch: office workers walk to a nearby shop and back.
    if (minute >= 720 && minute < 780 && this.downtown.length && this.shops.length) {
      const id = hash(tick, 9) % cits.length;
      const c = cits[id];
      if (this.where[id] === Where.Work && this.downtown.includes(c.job)) {
        const shop = this.nearestShop(c.job);
        if (shop >= 0) {
          const back: Pending = { citizen: id, from: shop, to: c.job, kind: 'lunch', arrive: Where.Work };
          this.start(id, c.job, shop, 'lunch', Where.Out, hash(id, day, 5), back, 40 + (hash(id, day, 6) % 40), 'shop');
        }
      }
    }

    // Trucks: deliveries between 6:00 and 20:00.
    if (minute >= 360 && minute < 1200 && this.factories.length && this.shops.length && tick % (minute >= 600 && minute < 960 ? 5 : 10) === 0) {
      const f = this.factories[hash(tick, 11) % this.factories.length];
      const s = this.shops[hash(tick, 12) % this.shops.length];
      this.start(-1, f, s, 'truck', Where.Out, hash(tick, 13));
    }

    const due = this.later.get(tick);
    if (due) {
      this.later.delete(tick);
      for (const p of due) {
        if (this.where[p.citizen] === Where.Out && !cits[p.citizen].gone) {
          if (!this.start(p.citizen, p.from, p.to, p.kind, p.arrive, hash(p.citizen, day, 8))) this.where[p.citizen] = p.arrive;
        }
      }
    }

    // Move everyone; arrivals leave the streets.
    const still: Traveller[] = [];
    const late: number[] = [];
    for (const v of this.travellers) {
      v.pos += v.speed;
      if (v.pos >= (v.path.length - 1) * STEP) {
        if (v.cargo) this.deliveries.push({ good: v.cargo, amount: v.amount });
        const c = v.citizen >= 0 ? cits[v.citizen] : null;
        if (c && !c.gone) {
          // Arriving at a workplace they no longer have (it was demolished): home instead.
          this.where[c.id] = v.arrive === Where.Work && c.job < 0 ? Where.Home : v.arrive;
          if (v.serves) satisfy(c, v.serves);
          if (v.then) this.queue(tick + v.stay, v.then);
          // Back at work after their time to go home (a long lunch): straight home.
          if (this.where[c.id] === Where.Work && minute >= c.back) late.push(c.id);
        }
      } else {
        still.push(v);
      }
    }
    this.travellers = still;
    for (const id of late) {
      if (!this.start(id, cits[id].job, cits[id].home, 'home', Where.Home, hash(id, day, 9))) this.where[id] = Where.Home;
    }
  }

  /**
   * A citizen goes from home to a place, stays a while, and comes home.
   * Returns false if there is no way there.
   */
  visit(citizen: number, home: number, place: number, stay: number, tick = 0): boolean {
    const day = dayOf(tick);
    const back: Pending = { citizen, from: place, to: home, kind: 'home', arrive: Where.Home };
    return this.start(citizen, home, place, 'errand', Where.Out, hash(citizen, place, day), back, stay, this.city.buildings[place].kind);
  }

  /** A truck carrying goods from one building to another. Returns false if there is no way there. */
  haul(from: number, to: number, good: Good, amount: number, tick: number): boolean {
    if (!this.start(-1, from, to, 'cargo', Where.Out, hash(from, to, tick))) return false;
    const v = this.travellers[this.travellers.length - 1];
    v.cargo = good;
    v.amount = amount;
    return true;
  }

  private queue(tick: number, p: Pending): void {
    const list = this.later.get(tick);
    if (list) list.push(p);
    else this.later.set(tick, [p]);
  }

  private nearestShop(building: number): number {
    const b = this.city.buildings[building];
    let best = -1;
    let bestD = 1 << 30;
    for (const s of this.shops) {
      const o = this.city.buildings[s];
      const d = Math.abs(o.x - b.x) + Math.abs(o.y - b.y);
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    return bestD <= 6 ? best : -1;
  }

  /** How many citizens are at each kind of place right now. */
  census(): Record<'home' | 'work' | 'out' | 'travel', number> {
    const out = { home: 0, work: 0, out: 0, travel: 0 };
    for (let i = 0; i < this.city.citizens.length; i++) {
      const w = this.where[i];
      if (w === Where.Gone) continue;
      if (w === Where.Home) out.home++;
      else if (w === Where.Work) out.work++;
      else if (w === Where.Out) out.out++;
      else out.travel++;
    }
    return out;
  }
}

export function isRoad(city: City, tile: number): boolean {
  return city.ground[tile] === Ground.Road;
}
