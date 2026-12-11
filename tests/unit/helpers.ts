import { CATALOG, type BuildingKind } from '../../src/sim/catalog';
import { checkBuild, connected } from '../../src/sim/build';
import { CITY_SIZE, DIRS, Ground, buildableTile, depositTiles, inside, tileIndex, type Building } from '../../src/sim/city';
import { issue, type World } from '../../src/sim/world';

// A scripted player for tests: lays roads out to where a building should go,
// then builds it, using only the commands a player has.

/** Lays a road from the network to a tile beside (x, y)'s lot; true if done. */
export function connect(world: World, x: number, y: number, size: number): boolean {
  const city = world.city;
  const reach = connected(city);
  const inLot = (tx: number, ty: number) => tx >= x && ty >= y && tx < x + size && ty < y + size;
  // Breadth-first from every open tile around the lot, out to the nearest connected road.
  const prev = new Int32Array(city.ground.length).fill(-2);
  const queue: number[] = [];
  for (let dy = -1; dy <= size; dy++) {
    for (let dx = -1; dx <= size; dx++) {
      const tx = x + dx;
      const ty = y + dy;
      if (inLot(tx, ty) || !inside(tx, ty) || Math.abs(dx - (size - 1) / 2) + Math.abs(dy - (size - 1) / 2) > size) continue;
      if ((dx === -1 || dx === size) && (dy === -1 || dy === size)) continue; // corners don't touch
      const t = tileIndex(tx, ty);
      if (reach[t]) return true;
      if (city.ground[t] === Ground.Road || !buildableTile(city, tx, ty)) continue;
      prev[t] = -1;
      queue.push(t);
    }
  }
  let found = -1;
  for (let q = 0; q < queue.length && found < 0; q++) {
    const t = queue[q];
    const tx = t % CITY_SIZE;
    const ty = Math.floor(t / CITY_SIZE);
    for (const [ox, oy] of DIRS) {
      const nx = tx + ox;
      const ny = ty + oy;
      if (!inside(nx, ny) || inLot(nx, ny)) continue;
      const n = tileIndex(nx, ny);
      if (prev[n] !== -2) continue;
      if (reach[n]) {
        prev[n] = t;
        found = n;
        break;
      }
      if (!buildableTile(city, nx, ny) || city.deposit[n]) continue;
      prev[n] = t;
      queue.push(n);
    }
  }
  if (found < 0) return false;
  // Walk back from the network to the lot, a tile at a time.
  let from = found;
  for (let t = prev[found]; t >= 0; t = prev[t]) {
    const ok = issue(world, { op: 'road', x0: from % CITY_SIZE, y0: Math.floor(from / CITY_SIZE), x1: t % CITY_SIZE, y1: Math.floor(t / CITY_SIZE) });
    if (!ok) return false;
    from = t;
  }
  return true;
}

/** Whether a lot is free land (ignoring roads and money). */
function freeLot(world: World, x: number, y: number, size: number): boolean {
  for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) if (!buildableTile(world.city, x + dx, y + dy)) return false;
  return true;
}

/**
 * Builds `kind` at the best free spot: for extractors the richest deposit,
 * otherwise the free lot nearest the centre (or `near`). Lays a road if needed.
 */
export function build(world: World, kind: BuildingKind, near?: { x: number; y: number }): Building | null {
  const t = CATALOG[kind];
  const city = world.city;
  const cx = near?.x ?? city.centre % CITY_SIZE;
  const cy = near?.y ?? Math.floor(city.centre / CITY_SIZE);
  const spots: { x: number; y: number; score: number }[] = [];
  for (let y = 0; y <= CITY_SIZE - t.size; y++) {
    for (let x = 0; x <= CITY_SIZE - t.size; x++) {
      if (!freeLot(world, x, y, t.size)) continue;
      // Leave deposits for the buildings that need them.
      if (!t.deposit && depositTiles(city, x, y, t.size, 'ore') + depositTiles(city, x, y, t.size, 'rare') + depositTiles(city, x, y, t.size, 'fertile') > 0) continue;
      const rich = t.deposit ? depositTiles(city, x, y, t.size, t.deposit) : 0;
      if (t.deposit && rich === 0) continue;
      const dist = Math.abs(x - cx) + Math.abs(y - cy);
      spots.push({ x, y, score: rich * 1000 - dist });
    }
  }
  spots.sort((a, b) => b.score - a.score || a.y - b.y || a.x - b.x);
  // Spots already on a road first; then the best few, laying a road to them.
  const ready = spots.find((p) => checkBuild(city, world.credits, kind, p.x, p.y).ok && (!t.deposit || p.score >= spots[0].score - 1000));
  if (ready && issue(world, { op: 'build', kind, x: ready.x, y: ready.y })) return city.buildings[city.buildings.length - 1];
  for (const p of spots.slice(0, 60)) {
    if (!connect(world, p.x, p.y, t.size)) continue;
    if (issue(world, { op: 'build', kind, x: p.x, y: p.y })) return city.buildings[city.buildings.length - 1];
  }
  return null;
}
