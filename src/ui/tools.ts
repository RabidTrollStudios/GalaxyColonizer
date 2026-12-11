import { CATALOG, CATEGORY_LABEL, ROAD_COST, type BuildingKind, type Category } from '../sim/catalog';
import { checkBuild, checkClear, checkRoad, easyPlace } from '../sim/build';
import { besideWater, depositTiles, tileIndex } from '../sim/city';
import { issue, type World } from '../sim/world';
import type { CityView, GhostState } from './cityView';

// The player's build tools: pick a building and click near where it should go
// (it snaps to the nearest spot that fits beside a road), drag out roads, or
// bulldoze. Every action goes through the same commands any planner would use.

export type Tool = { kind: 'road' } | { kind: 'clear' } | { kind: 'build'; building: BuildingKind } | null;

export interface Hint {
  text: string;
  state: GhostState;
}

const credits = (n: number) => `${n.toLocaleString('en-US')} cr`;

export class BuildTools {
  tool: Tool = null;
  private roadStart: { x: number; y: number } | null = null;
  private spot: { x: number; y: number } | null = null;
  private onChange: () => void;

  /** The settlement the tools act on (0 is home). */
  private at = 0;

  constructor(
    private world: World,
    private view: CityView,
    onChange: () => void,
  ) {
    this.onChange = onChange;
  }

  /** Points the tools at another settlement's city. */
  attach(at: number, view: CityView): void {
    this.view.hideGhost();
    this.at = at;
    this.view = view;
    this.setTool(null);
  }

  setTool(tool: Tool): void {
    this.tool = tool;
    this.roadStart = null;
    this.spot = null;
    this.view.hideGhost();
    this.onChange();
  }

  cancel(): boolean {
    if (!this.tool) return false;
    this.setTool(null);
    return true;
  }

  /** Moves the ghost to follow the cursor; returns what to say about it. */
  hover(ndcX: number, ndcY: number): Hint | null {
    const tool = this.tool;
    const tile = this.view.tileAt(ndcX, ndcY);
    if (!tool || !tile) {
      this.view.hideGhost();
      this.spot = null;
      return null;
    }
    const city = this.world.settlements[this.at].city;
    const money = this.world.credits;
    switch (tool.kind) {
      case 'build': {
        const t = CATALOG[tool.building];
        const spot = easyPlace(city, tool.building, tile.x, tile.y);
        this.spot = spot;
        if (!spot) {
          const half = Math.floor((t.size - 1) / 2);
          const raw = checkBuild(city, money, tool.building, tile.x - half, tile.y - half);
          this.view.showGhostBuilding(tile.x - half, tile.y - half, tool.building, 'bad');
          return { text: raw.reason || 'Nothing fits here', state: 'bad' };
        }
        const c = checkBuild(city, money, tool.building, spot.x, spot.y);
        const state: GhostState = c.ok ? 'ok' : 'money';
        this.view.showGhostBuilding(spot.x, spot.y, tool.building, state);
        let extra = '';
        if (t.deposit) {
          const n = depositTiles(city, spot.x, spot.y, t.size, t.deposit);
          extra = ` · ${n} ${t.deposit === 'fertile' ? 'fertile' : t.deposit === 'rare' ? 'rare' : 'ore'} tile${n === 1 ? '' : 's'}`;
        } else if (tool.building === 'pump') extra = besideWater(city, spot.x, spot.y, 1) ? ' · beside water ×3' : ' · well';
        return { text: c.ok ? `${t.label} · ${credits(t.cost)}${extra}` : c.reason, state };
      }
      case 'road': {
        const from = this.roadStart ?? tile;
        const c = checkRoad(city, money, from.x, from.y, tile.x, tile.y);
        const state: GhostState = c.ok ? 'ok' : c.reason.startsWith('Needs') ? 'money' : 'bad';
        this.view.showGhostTiles(c.tiles, state);
        if (c.ok) return { text: `Road · ${c.cost / ROAD_COST} tile${c.cost === ROAD_COST ? '' : 's'} · ${credits(c.cost)}`, state };
        return { text: this.roadStart ? c.reason : 'Drag from a road to draw a new one', state };
      }
      case 'clear': {
        const c = checkClear(city, tile.x, tile.y);
        const tiles: number[] = [];
        if (c.building) {
          const b = c.building;
          for (let dy = 0; dy < b.h; dy++) for (let dx = 0; dx < b.w; dx++) tiles.push(tileIndex(b.x + dx, b.y + dy));
        } else tiles.push(tileIndex(tile.x, tile.y));
        this.view.showGhostTiles(tiles, c.ok ? 'bad' : 'money');
        if (!c.ok) return { text: c.reason, state: 'money' };
        return { text: c.building ? `Demolish ${CATALOG[c.building.kind].label}` : 'Remove road', state: 'bad' };
      }
    }
  }

  /** Mouse button down: starts a road. */
  press(ndcX: number, ndcY: number): void {
    if (this.tool?.kind === 'road') this.roadStart = this.view.tileAt(ndcX, ndcY);
  }

  /** Mouse button up: places what the ghost shows. Returns true if something was built or cleared. */
  release(ndcX: number, ndcY: number): boolean {
    const tool = this.tool;
    const tile = this.view.tileAt(ndcX, ndcY);
    if (!tool) return false;
    let done = false;
    if (tool.kind === 'build' && this.spot) {
      done = issue(this.world, { op: 'build', kind: tool.building, x: this.spot.x, y: this.spot.y, at: this.at });
    } else if (tool.kind === 'road' && this.roadStart && tile) {
      done = issue(this.world, { op: 'road', x0: this.roadStart.x, y0: this.roadStart.y, x1: tile.x, y1: tile.y, at: this.at });
      this.roadStart = null;
    } else if (tool.kind === 'clear' && tile) {
      done = issue(this.world, { op: 'clear', x: tile.x, y: tile.y, at: this.at });
    }
    if (done) this.onChange();
    return done;
  }

  get drawingRoad(): boolean {
    return this.roadStart !== null;
  }
}

/**
 * The build bar: Road and Bulldoze, a tab for each category, and the open
 * category's buildings beneath. One compact bar however many buildings there are.
 */
export function renderBuildBar(host: HTMLElement, pick: (tool: Tool) => void): void {
  host.innerHTML = '';
  const button = (label: string, testid: string, sub: string, tool: Tool, title: string) => {
    const b = document.createElement('button');
    b.dataset.testid = testid;
    b.title = title;
    b.innerHTML = `<span>${label}</span><small>${sub}</small>`;
    b.addEventListener('click', () => pick(tool));
    return b;
  };
  const top = document.createElement('div');
  top.className = 'row tabs';
  host.appendChild(top);
  top.appendChild(button('Road', 'tool-road', `${ROAD_COST} cr/tile`, { kind: 'road' }, 'Drag from a road to draw a new one (R)'));
  top.appendChild(button('Bulldoze', 'tool-clear', 'free', { kind: 'clear' }, 'Demolish a building or remove a road (B)'));
  const gap = document.createElement('span');
  gap.className = 'gap';
  top.appendChild(gap);

  const byCategory = new Map<Category, BuildingKind[]>();
  for (const t of Object.values(CATALOG)) {
    if (!t.buildable) continue;
    const list = byCategory.get(t.category) ?? [];
    list.push(t.kind);
    byCategory.set(t.category, list);
  }
  const shelves = new Map<Category, HTMLElement>();
  const tabs = new Map<Category, HTMLButtonElement>();
  const open = (cat: Category) => {
    for (const [c, shelf] of shelves) shelf.hidden = c !== cat;
    for (const [c, tab] of tabs) tab.classList.toggle('open', c === cat);
  };
  for (const [cat, kinds] of byCategory) {
    const tab = document.createElement('button');
    tab.className = 'tab';
    tab.dataset.testid = `cat-${cat}`;
    tab.textContent = CATEGORY_LABEL[cat];
    tab.addEventListener('click', () => open(cat));
    top.appendChild(tab);
    tabs.set(cat, tab);
    const shelf = document.createElement('div');
    shelf.className = 'row shelf';
    for (const k of kinds) {
      const t = CATALOG[k];
      const size = `${t.size}×${t.size}`;
      shelf.appendChild(button(t.label, `tool-${k}`, `${t.cost.toLocaleString('en-US')} cr`, { kind: 'build', building: k }, `${t.label}, ${size}. Click near a road to place it.`));
    }
    host.appendChild(shelf);
    shelves.set(cat, shelf);
  }
  open('housing');
}

export function toolTestId(tool: Tool): string | null {
  if (!tool) return null;
  return tool.kind === 'build' ? `tool-${tool.building}` : `tool-${tool.kind}`;
}
