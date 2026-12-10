import { type City, Ground, roadPath } from './city';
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
}

export type TripKind = 'commute' | 'home' | 'errand' | 'lunch' | 'truck';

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
  where: Uint8Array;
  private paths = new Map<number, number[] | null>();
  /** Citizens setting off at each tick of the day. */
  private goBucket: number[][] = [];
  private backBucket: number[][] = [];
  /** One-off trips by absolute tick (returns from errands and lunch). */
  private later = new Map<number, Pending[]>();
  private shops: number[];
  private factories: number[];
  private downtown: number[];

  constructor(city: City) {
    this.city = city;
    this.where = new Uint8Array(city.citizens.length).fill(Where.Home);
    for (let t = 0; t < DAY_TICKS; t++) {
      this.goBucket.push([]);
      this.backBucket.push([]);
    }
    for (const c of city.citizens) {
      if (c.job < 0) continue;
      this.goBucket[tickOfMinute(c.leave)].push(c.id);
      this.backBucket[tickOfMinute(c.back)].push(c.id);
    }
    this.shops = city.buildings.filter((b) => b.kind === 'shop').map((b) => b.id);
    this.factories = city.buildings.filter((b) => b.kind === 'factory').map((b) => b.id);
    this.downtown = city.buildings.filter((b) => b.kind === 'office').map((b) => b.id);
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
  ): boolean {
    const b = this.city.buildings;
    const path = this.path(b[fromBuilding].door, b[toBuilding].door);
    if (!path) return false;
    const car = kind === 'truck' || path.length > WALK_MAX_TILES;
    this.travellers.push({ citizen, kind, path, pos: 0, speed: car ? CAR_SPEED : WALK_SPEED, car, arrive, look, then, stay });
    if (citizen >= 0) this.where[citizen] = Where.Travel;
    return true;
  }

  step(tick: number): void {
    const day = dayOf(tick);
    const t = tick % DAY_TICKS;
    const minute = minuteOfDay(tick);
    const cits = this.city.citizens;

    for (const id of this.goBucket[t]) {
      if (this.where[id] === Where.Home) this.start(id, cits[id].home, cits[id].job, 'commute', Where.Work, hash(id, day));
    }
    for (const id of this.backBucket[t]) {
      if (this.where[id] === Where.Work) this.start(id, cits[id].job, cits[id].home, 'home', Where.Home, hash(id, day, 1));
    }

    // Errands: whoever is home may pop out to a shop, a few at a time in the
    // day and more in the evening (18:00 to 21:00).
    const tries = minute >= 1080 && minute < 1260 ? 3 : minute >= 570 && minute < 1080 ? 2 : 0;
    if (tries && this.shops.length) {
      for (let k = 0; k < tries; k++) {
        const id = hash(tick, k, 7) % cits.length;
        if (this.where[id] !== Where.Home) continue;
        const shop = this.shops[hash(id, day, 2) % this.shops.length];
        const back: Pending = { citizen: id, from: shop, to: cits[id].home, kind: 'home', arrive: Where.Home };
        this.start(id, cits[id].home, shop, 'errand', Where.Out, hash(id, day, 3), back, 60 + (hash(id, day, 4) % 120));
      }
    }

    // Lunch: office workers walk to a nearby shop and back.
    if (minute >= 720 && minute < 780 && this.downtown.length && this.shops.length) {
      const id = hash(tick, 9) % cits.length;
      const c = cits[id];
      if (this.where[id] === Where.Work && this.downtown.includes(c.job)) {
        const shop = this.nearestShop(c.job);
        if (shop >= 0) {
          const back: Pending = { citizen: id, from: shop, to: c.job, kind: 'lunch', arrive: Where.Work };
          this.start(id, c.job, shop, 'lunch', Where.Out, hash(id, day, 5), back, 40 + (hash(id, day, 6) % 40));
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
        if (this.where[p.citizen] === Where.Out) {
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
        if (v.citizen >= 0) this.where[v.citizen] = v.arrive;
        if (v.then) this.queue(tick + v.stay, v.then);
        // Back at work after their time to go home (a long lunch): straight home.
        if (v.citizen >= 0 && v.arrive === Where.Work && minute >= cits[v.citizen].back) late.push(v.citizen);
      } else {
        still.push(v);
      }
    }
    this.travellers = still;
    for (const id of late) {
      if (!this.start(id, cits[id].job, cits[id].home, 'home', Where.Home, hash(id, day, 9))) this.where[id] = Where.Home;
    }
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
    for (const w of this.where) {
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
