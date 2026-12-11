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
  | 'park'
  | 'mine'
  | 'raremine'
  | 'farm'
  | 'pump'
  | 'warehouse'
  | 'smelter'
  | 'biorefinery'
  | 'foodplant'
  | 'electronics'
  | 'moduleworks'
  | 'lifeworks'
  | 'atmoworks'
  | 'ftlworks'
  | 'telescope'
  | 'spaceport'
  | 'shipyard'
  | 'dome'
  | 'pad'
  | 'processor';

export type Category = 'housing' | 'work' | 'services' | 'utilities' | 'parks' | 'extraction' | 'industry' | 'advanced' | 'space';

/** Everything a city can make, store and (later) ship. */
export type Good =
  | 'ore'
  | 'water'
  | 'crops'
  | 'rare'
  | 'alloys'
  | 'fuel'
  | 'rations'
  | 'electronics'
  | 'modules'
  | 'lifesupport'
  | 'atmoproc'
  | 'ftlcore';

export const GOODS: readonly Good[] = ['ore', 'water', 'crops', 'rare', 'alloys', 'fuel', 'rations', 'electronics', 'modules', 'lifesupport', 'atmoproc', 'ftlcore'];

export const GOOD_INFO: Record<Good, { label: string; tier: 'raw' | 'refined' | 'advanced'; colour: number }> = {
  ore: { label: 'Ore', tier: 'raw', colour: 0x8a6f5a },
  water: { label: 'Water', tier: 'raw', colour: 0x3e8fd6 },
  crops: { label: 'Crops', tier: 'raw', colour: 0x9bc43c },
  rare: { label: 'Rare elements', tier: 'raw', colour: 0xb066e0 },
  alloys: { label: 'Alloys', tier: 'refined', colour: 0xb8c2cc },
  fuel: { label: 'Fuel', tier: 'refined', colour: 0xe8a33a },
  rations: { label: 'Rations', tier: 'refined', colour: 0xd9c38c },
  electronics: { label: 'Electronics', tier: 'refined', colour: 0x3fd1b0 },
  modules: { label: 'Habitat modules', tier: 'advanced', colour: 0xf0f0f0 },
  lifesupport: { label: 'Life support', tier: 'advanced', colour: 0x6fe3ff },
  atmoproc: { label: 'Atmosphere processors', tier: 'advanced', colour: 0x8ee08e },
  ftlcore: { label: 'FTL cores', tier: 'advanced', colour: 0xff6fd8 },
};

/** Ground a building must stand on, at least partly. */
export type Deposit = 'ore' | 'rare' | 'fertile';

export interface Recipe {
  /** Taken from the city's stores when a cycle starts. */
  input: Partial<Record<Good, number>>;
  /** Delivered by truck to the nearest depot when a cycle ends. */
  output: Partial<Record<Good, number>>;
  /** Ticks per cycle at full staff and full mood. */
  ticks: number;
  /** Extractors: output is per deposit tile under the building. */
  perDeposit?: boolean;
}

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
  /** Fields: open land drawn as crops. */
  field?: boolean;
  /** Must stand at least partly on this deposit. */
  deposit?: Deposit;
  /** What it makes, if anything. */
  recipe?: Recipe;
  /** Goods delivered here go into the city's stores. */
  depot?: boolean;
  /** Chimneys on the roof. */
  smoky?: boolean;
  /** Hired before ordinary work, like industry (the colony needs it). */
  priority?: boolean;
  /** Can only be built once the city has one of these. */
  requires?: BuildingKind;
  /** Sealed housing: the only kind allowed where the air isn't breathable. */
  sealed?: boolean;
  /** Its homes bring their own power and water (sealed habitats do). */
  selfSufficient?: boolean;
}

const T = (t: Omit<BuildingType, 'open' | 'buildable'> & Partial<Pick<BuildingType, 'open' | 'buildable'>>): BuildingType => ({
  open: false,
  buildable: true,
  ...t,
});

const I = (
  kind: BuildingKind,
  label: string,
  category: Category,
  size: number,
  floors: number,
  jobs: number,
  cost: number,
  upkeep: number,
  buildTicks: number,
  recipe: Recipe,
  extra: Partial<BuildingType> = {},
): BuildingType => T({ kind, label, category, size, floors, residents: 0, jobs, cost, upkeep, buildTicks, recipe, ...extra });

export const CATALOG: Record<BuildingKind, BuildingType> = {
  house: T({ kind: 'house', label: 'House', category: 'housing', size: 1, floors: 2, residents: 2, jobs: 0, cost: 500, upkeep: 0, buildTicks: 120 }),
  apartments: T({ kind: 'apartments', label: 'Apartments', category: 'housing', size: 2, floors: 5, residents: 1, jobs: 0, cost: 3000, upkeep: 20, buildTicks: 300 }),
  shop: T({ kind: 'shop', label: 'Shop', category: 'work', size: 1, floors: 1, residents: 0, jobs: 2, cost: 800, upkeep: 0, buildTicks: 120 }),
  office: T({ kind: 'office', label: 'Office tower', category: 'work', size: 2, floors: 10, residents: 0, jobs: 1, cost: 5000, upkeep: 30, buildTicks: 480 }),
  factory: T({ kind: 'factory', label: 'Factory', category: 'work', size: 2, floors: 2, residents: 0, jobs: 3, cost: 4000, upkeep: 40, buildTicks: 360 }),
  power: T({ kind: 'power', label: 'Power plant', category: 'utilities', size: 2, floors: 3, residents: 0, jobs: 2, cost: 9000, upkeep: 150, buildTicks: 600 }),
  waterworks: T({ kind: 'waterworks', label: 'Waterworks', category: 'utilities', size: 2, floors: 2, residents: 0, jobs: 2, cost: 7000, upkeep: 120, buildTicks: 480 }),
  hall: T({ kind: 'hall', label: 'City Hall', category: 'services', size: 2, floors: 5, residents: 0, jobs: 2, cost: 0, upkeep: 100, buildTicks: 1, buildable: false, depot: true }),
  school: T({ kind: 'school', label: 'School', category: 'services', size: 2, floors: 2, residents: 0, jobs: 2, cost: 4000, upkeep: 80, buildTicks: 360 }),
  clinic: T({ kind: 'clinic', label: 'Clinic', category: 'services', size: 1, floors: 3, residents: 0, jobs: 2, cost: 2500, upkeep: 60, buildTicks: 240 }),
  garden: T({ kind: 'garden', label: 'Garden', category: 'parks', size: 1, floors: 0, residents: 0, jobs: 0, cost: 200, upkeep: 2, buildTicks: 40, open: true }),
  park: T({ kind: 'park', label: 'Park', category: 'parks', size: 2, floors: 0, residents: 0, jobs: 0, cost: 600, upkeep: 6, buildTicks: 80, open: true }),

  // Extraction: on the right ground, the more of it under the building the better.
  mine: I('mine', 'Ore mine', 'extraction', 2, 1, 2, 3000, 40, 300, { input: {}, output: { ore: 2 }, ticks: 240, perDeposit: true }, { deposit: 'ore', smoky: true }),
  raremine: I('raremine', 'Rare element mine', 'extraction', 2, 1, 3, 5000, 60, 400, { input: {}, output: { rare: 1 }, ticks: 300, perDeposit: true }, { deposit: 'rare' }),
  farm: I('farm', 'Farm', 'extraction', 2, 1, 1, 1500, 15, 200, { input: {}, output: { crops: 1 }, ticks: 240, perDeposit: true }, { deposit: 'fertile', field: true }),
  pump: I('pump', 'Water pump', 'extraction', 1, 1, 4, 1200, 15, 160, { input: {}, output: { water: 2 }, ticks: 200 }),
  warehouse: T({ kind: 'warehouse', label: 'Warehouse', category: 'extraction', size: 2, floors: 2, residents: 0, jobs: 1, cost: 2000, upkeep: 20, buildTicks: 240, depot: true }),

  // Industry: turns raw goods into refined ones.
  smelter: I('smelter', 'Smelter', 'industry', 2, 2, 2, 6000, 60, 400, { input: { ore: 3 }, output: { alloys: 2 }, ticks: 200 }, { smoky: true }),
  biorefinery: I('biorefinery', 'Biorefinery', 'industry', 2, 2, 2, 5000, 50, 400, { input: { crops: 3 }, output: { fuel: 2 }, ticks: 200 }, { smoky: true }),
  foodplant: I('foodplant', 'Ration plant', 'industry', 1, 2, 4, 3000, 30, 300, { input: { crops: 2, water: 1 }, output: { rations: 3 }, ticks: 200 }),
  electronics: I('electronics', 'Electronics plant', 'industry', 2, 3, 2, 9000, 80, 500, { input: { alloys: 2, rare: 1 }, output: { electronics: 1 }, ticks: 300 }),

  // Advanced: what a colony needs.
  moduleworks: I('moduleworks', 'Habitat module works', 'advanced', 2, 3, 2, 12000, 100, 600, { input: { alloys: 3, electronics: 1 }, output: { modules: 1 }, ticks: 600 }),
  lifeworks: I('lifeworks', 'Life support works', 'advanced', 2, 3, 2, 12000, 100, 600, { input: { electronics: 2, water: 3, rations: 2 }, output: { lifesupport: 1 }, ticks: 600 }),
  atmoworks: I('atmoworks', 'Atmosphere works', 'advanced', 2, 3, 3, 15000, 120, 700, { input: { alloys: 4, electronics: 2, fuel: 2 }, output: { atmoproc: 1 }, ticks: 900 }, { smoky: true }),
  spaceport: T({ kind: 'spaceport', label: 'Spaceport', category: 'space', size: 3, floors: 2, residents: 0, jobs: 1, cost: 15000, upkeep: 120, buildTicks: 700, priority: true, depot: true }),
  shipyard: T({ kind: 'shipyard', label: 'Shipyard', category: 'space', size: 3, floors: 3, residents: 0, jobs: 1, cost: 20000, upkeep: 150, buildTicks: 900, priority: true, requires: 'spaceport', smoky: true }),
  dome: T({ kind: 'dome', label: 'Habitat dome', category: 'housing', size: 2, floors: 1, residents: 3, jobs: 0, cost: 2500, upkeep: 25, buildTicks: 300, sealed: true, selfSufficient: true }),
  pad: T({ kind: 'pad', label: 'Landing pad', category: 'space', size: 2, floors: 1, residents: 0, jobs: 2, cost: 0, upkeep: 0, buildTicks: 1, buildable: false, depot: true }),
  processor: T({ kind: 'processor', label: 'Atmosphere processor', category: 'space', size: 1, floors: 5, residents: 0, jobs: 1, cost: 0, upkeep: 0, buildTicks: 1, buildable: false, smoky: true }),
  telescope: T({ kind: 'telescope', label: 'Survey telescope', category: 'space', size: 2, floors: 2, residents: 0, jobs: 2, cost: 6000, upkeep: 60, buildTicks: 400, priority: true }),
  ftlworks: I('ftlworks', 'FTL works', 'advanced', 2, 4, 3, 25000, 200, 900, { input: { alloys: 4, electronics: 4, rare: 3 }, output: { ftlcore: 1 }, ticks: 1200 }),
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
  extraction: 'Extraction',
  industry: 'Industry',
  advanced: 'Advanced',
  space: 'Space',
};

/** What the spaceport pays per unit of each good. */
export const PRICE: Record<Good, number> = {
  ore: 8,
  water: 5,
  crops: 8,
  rare: 40,
  alloys: 45,
  fuel: 35,
  rations: 20,
  electronics: 150,
  modules: 900,
  lifesupport: 900,
  atmoproc: 1800,
  ftlcore: 5000,
};

/** Water pumps beside open water draw this many times as much. */
export const SHORE_PUMP = 3;

export function homesIn(kind: BuildingKind, floors: number): number {
  const t = CATALOG[kind];
  return t.residents * floors * t.size * t.size;
}

export function jobsIn(kind: BuildingKind, floors: number): number {
  const t = CATALOG[kind];
  return t.jobs * floors * t.size * t.size;
}
