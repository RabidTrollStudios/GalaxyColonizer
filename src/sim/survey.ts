import { CATALOG } from './catalog';
import { isFinished } from './city';
import { hops, type Body, type StarSystem } from './system';
import type { World } from './world';

// Survey telescopes study the home system one world at a time, nearest first
// (or whichever the player picks). Until a world is surveyed, all anyone knows
// is where it is and roughly what it looks like.

/** Work to survey a world next door (home's moons); each orbit further out or in adds as much again. */
export const SURVEY_BASE = 16 * 100 * 600;

export function surveyCost(sys: StarSystem, b: Body): number {
  return SURVEY_BASE * (1 + hops(sys, b));
}

export function isKnown(world: World, id: number): boolean {
  const b = world.system.bodies[id];
  return b.home || world.survey[id] >= surveyCost(world.system, b);
}

/** Share surveyed, 0 to 100. */
export function surveyed(world: World, id: number): number {
  const b = world.system.bodies[id];
  if (b.home) return 100;
  return Math.min(100, Math.floor((world.survey[id] * 100) / surveyCost(world.system, b)));
}

/** What the telescopes are looking at: the player's pick, else the nearest unknown world. */
export function surveyTarget(world: World): Body | null {
  const sys = world.system;
  if (world.surveyTarget >= 0 && !isKnown(world, world.surveyTarget)) return sys.bodies[world.surveyTarget];
  let best: Body | null = null;
  for (const b of sys.bodies) {
    if (isKnown(world, b.id)) continue;
    if (!best || hops(sys, b) < hops(sys, best) || (hops(sys, b) === hops(sys, best) && b.id < best.id)) best = b;
  }
  return best;
}

/** Survey work done per tick by all the city's telescopes. */
export function surveyPace(world: World): number {
  let pace = 0;
  for (const b of world.city.buildings) {
    if (b.kind !== 'telescope' || !isFinished(b)) continue;
    pace += world.city.staff[b.id] * (50 + Math.floor(world.mood / 2));
  }
  return CATALOG.telescope ? pace : 0;
}

export function stepSurvey(world: World): void {
  const pace = surveyPace(world);
  if (!pace) return;
  const target = surveyTarget(world);
  if (!target) return;
  world.survey[target.id] += pace;
  if (isKnown(world, target.id)) {
    world.discoveries.push({ body: target.id, tick: world.tick });
    if (world.surveyTarget === target.id) world.surveyTarget = -1;
  }
}
