// Everything that can stand in a city, as plain data. The player's build menu
// and any future planner read the same table, so neither can do anything the
// other can't.

export type BuildingKind =
  | 'house'
  | 'apartments'
  | 'shop'
  | 'office'
  | 'factory'
  | 'power'
  | 'waterworks'
  | 'hall'
  | 'school'
  | 'clinic'
  | 'garden'
  | 'park';

export type Category = 'housing' | 'work' | 'services' | 'utilities' | 'parks';

export interface BuildingType {
  kind: BuildingKind;
  label: string;
  category: Category;
  /** Side of its square footprint, in tiles. Every kind has one fixed size. */
  size: number;
  /** Floors when built by the player; the starting city varies these. */
  floors: number;
  /** Homes per floor-tile. */
  residents: number;
  /** Jobs per floor-tile. */
  jobs: number;
  /** Credits to build. */
  cost: number;
  /** Credits per game day to keep running. */
  upkeep: number;
  /** Ticks under construction. */
  buildTicks: number;
  /** False for kinds the player can't place (there is one City Hall). */
  buildable: boolean;
  /** Open land with trees rather than a building. */
  open: boolean;
}

const T = (t: Omit<BuildingType, 'open' | 'buildable'> & Partial<Pick<BuildingType, 'open' | 'buildable'>>): BuildingType => ({
  open: false,
  buildable: true,
  ...t,
});

export const CATALOG: Record<BuildingKind, BuildingType> = {
  house: T({ kind: 'house', label: 'House', category: 'housing', size: 1, floors: 2, residents: 2, jobs: 0, cost: 500, upkeep: 0, buildTicks: 120 }),
  apartments: T({ kind: 'apartments', label: 'Apartments', category: 'housing', size: 2, floors: 5, residents: 1, jobs: 0, cost: 3000, upkeep: 20, buildTicks: 300 }),
  shop: T({ kind: 'shop', label: 'Shop', category: 'work', size: 1, floors: 1, residents: 0, jobs: 2, cost: 800, upkeep: 0, buildTicks: 120 }),
  office: T({ kind: 'office', label: 'Office tower', category: 'work', size: 2, floors: 10, residents: 0, jobs: 1, cost: 5000, upkeep: 30, buildTicks: 480 }),
  factory: T({ kind: 'factory', label: 'Factory', category: 'work', size: 2, floors: 2, residents: 0, jobs: 3, cost: 4000, upkeep: 40, buildTicks: 360 }),
  power: T({ kind: 'power', label: 'Power plant', category: 'utilities', size: 2, floors: 3, residents: 0, jobs: 2, cost: 9000, upkeep: 150, buildTicks: 600 }),
  waterworks: T({ kind: 'waterworks', label: 'Waterworks', category: 'utilities', size: 2, floors: 2, residents: 0, jobs: 2, cost: 7000, upkeep: 120, buildTicks: 480 }),
  hall: T({ kind: 'hall', label: 'City Hall', category: 'services', size: 2, floors: 5, residents: 0, jobs: 2, cost: 0, upkeep: 100, buildTicks: 1, buildable: false }),
  school: T({ kind: 'school', label: 'School', category: 'services', size: 2, floors: 2, residents: 0, jobs: 2, cost: 4000, upkeep: 80, buildTicks: 360 }),
  clinic: T({ kind: 'clinic', label: 'Clinic', category: 'services', size: 1, floors: 3, residents: 0, jobs: 2, cost: 2500, upkeep: 60, buildTicks: 240 }),
  garden: T({ kind: 'garden', label: 'Garden', category: 'parks', size: 1, floors: 0, residents: 0, jobs: 0, cost: 200, upkeep: 2, buildTicks: 40, open: true }),
  park: T({ kind: 'park', label: 'Park', category: 'parks', size: 2, floors: 0, residents: 0, jobs: 0, cost: 600, upkeep: 6, buildTicks: 80, open: true }),
};

export const ROAD_COST = 15;
export const ROAD_UPKEEP = 1;

/** Credits per day from each resident, and from each employed citizen. */
export const TAX_RESIDENT = 3;
export const TAX_WORKER = 2;
export const START_CREDITS = 25000;

export const CATEGORY_LABEL: Record<Category, string> = {
  housing: 'Housing',
  work: 'Work',
  services: 'Services',
  utilities: 'Utilities',
  parks: 'Parks',
};

export function homesIn(kind: BuildingKind, floors: number): number {
  const t = CATALOG[kind];
  return t.residents * floors * t.size * t.size;
}

export function jobsIn(kind: BuildingKind, floors: number): number {
  const t = CATALOG[kind];
  return t.jobs * floors * t.size * t.size;
}
