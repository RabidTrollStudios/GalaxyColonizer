import * as THREE from 'three';
import { advanceTo, createWorld, issue, stepWorld, worldHash, type World } from '../sim/world';
import { checkBuild, type Command } from '../sim/build';
import type { BuildingKind } from '../sim/catalog';
import type { Good } from '../sim/catalog';
import { budget } from '../sim/growth';
import { homeMood, homeShortfalls } from '../sim/needs';
import { flows, outputOf, progressOf } from '../sim/production';
import { CATALOG, GOODS, GOOD_INFO, PRICE } from '../sim/catalog';
import { BuildTools, renderBuildBar, toolTestId, type Tool } from './tools';
import { paintCityLights } from './art';
import { DAY_TICKS, TICKS_PER_SECOND, dayOf } from '../sim/traffic';
import { CityView, describeBuilding } from './cityView';
import { landColourAt } from './art';
import { colLongitude, rowLatitude } from '../sim/planet';
import { PlanetView, latLonToVec } from './planetView';
import { SystemView } from './systemView';
import { bodyPanelHtml } from './bodyPanel';
import { isKnown } from '../sim/survey';
import { habitability, VERDICT_LABEL } from '../sim/race';
import { terraformed, type ColonyMode } from '../sim/colony';
import type { BodyKind } from '../sim/system';
import './style.css';

type View = 'system' | 'planet' | 'city';
const SPEEDS = [0, 1, 2, 4] as const;

/** Ground colour of a colony's city, by the kind of world it stands on. */
const GROUND_OF: Record<BodyKind, [number, number, number]> = {
  rocky: [146, 138, 128],
  desert: [196, 128, 84],
  ocean: [95, 154, 69],
  ice: [214, 226, 236],
  lava: [74, 60, 54],
  gas: [180, 160, 120],
  icegiant: [160, 200, 220],
};

/** Day sky over a colony, by the kind of world (thin or strange air tints it). */
const SKY_OF: Record<BodyKind, number> = {
  rocky: 0x9aa4b4,
  desert: 0xe0b48c,
  ocean: 0x8ec5ff,
  ice: 0xb8cce0,
  lava: 0x8a5a48,
  gas: 0xd8c098,
  icegiant: 0xa8d4e8,
};

/** Keys that slide the city camera (screen pixels per press). */
const PAN_KEYS: Record<string, [number, number]> = {
  ArrowLeft: [1, 0],
  ArrowRight: [-1, 0],
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
  a: [1, 0],
  d: [-1, 0],
  w: [0, 1],
  s: [0, -1],
};

function param(name: string): string | null {
  return new URLSearchParams(location.search).get(name);
}

function el<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

export function start(): void {
  const seed = Number(param('seed') ?? 1) | 0;
  const world: World = createWorld(seed);
  const startTick = Number(param('tick') ?? 0);
  if (startTick > world.tick) advanceTo(world, startTick);

  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  el('stage').appendChild(renderer.domElement);
  renderer.domElement.dataset.testid = 'canvas';

  const land = landColourAt(world.planet, rowLatitude(world.site.y) / 100, colLongitude(world.site.x) / 100);
  // One city view per settlement, made when first visited. `active` is the settlement on show.
  const homeView = new CityView(world.city, renderer, land);
  homeView.moodOf = (b) => homeMood(world.city, b);
  const cityViews: CityView[] = [homeView];
  let city = homeView;
  let active = 0;
  const cur = () => world.settlements[active];
  function viewFor(i: number): CityView {
    if (!cityViews[i]) {
      const s = world.settlements[i];
      const kind = world.system.bodies[s.body].kind;
      const v = new CityView(s.city, renderer, GROUND_OF[kind], SKY_OF[kind]);
      v.moodOf = (b) => homeMood(s.city, b);
      v.arrival = 0.42;
      v.resize(window.innerWidth, window.innerHeight);
      cityViews[i] = v;
    }
    return cityViews[i];
  }
  const planet = new PlanetView(world, renderer, homeView.snapshot(renderer));
  const system = new SystemView(world.system, seed, planet.surface, el('body-labels'));
  system.setKnown((id) => isKnown(world, id));
  let selected: number | null = null;
  function select(id: number | null): void {
    selected = id;
    system.focusOn(id ?? -1);
    panelStamp = -1;
  }
  system.onPick((id) => select(id));
  system.landable = (id) => world.system.bodies[id].home || world.settlements.some((x) => x.body === id);
  let panelStamp = -1;
  let planMode: ColonyMode | null = null;
  el('body-panel').addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const survey = t.closest<HTMLButtonElement>('[data-survey]');
    if (survey && issue(world, { op: 'survey', body: Number(survey.dataset.survey) })) panelStamp = -1;
    const mode = t.closest<HTMLButtonElement>('[data-mode]');
    if (mode) {
      planMode = mode.dataset.mode as ColonyMode;
      panelStamp = -1;
    }
    const launch = t.closest<HTMLButtonElement>('[data-launch]');
    if (launch) {
      const body = Number(launch.dataset.launch);
      if (issue(world, { op: 'launch', body, mode: launch.dataset.launchMode as ColonyMode })) {
        toast(`Colony ship launched for ${world.system.bodies[body].name}`);
      }
      panelStamp = -1;
    }
    const visit = t.closest<HTMLButtonElement>('[data-visit]');
    if (visit) enterCity(true, Number(visit.dataset.visit));
    const supply = t.closest<HTMLButtonElement>('[data-supply]');
    if (supply) {
      const cargo: Partial<Record<Good, number>> = {};
      for (const input of el('body-panel').querySelectorAll<HTMLInputElement>('[data-cargo]')) {
        const n = Math.max(0, Math.floor(Number(input.value) || 0));
        if (n) cargo[input.dataset.cargo as Good] = n;
      }
      const to = Number(supply.dataset.supply);
      if (issue(world, { op: 'supply', to, cargo })) toast(`Supply ship on its way to ${world.settlements[to].name}`);
      else toast('The supply ship can’t go: check the cargo and the fuel at home');
      panelStamp = -1;
    }
  });
  let pictured = world.city.version;

  /** Orbit shows the city as it was last seen; repaint it if anything was built since. */
  function refreshOrbitPicture(): void {
    if (pictured === world.city.version) return;
    pictured = world.city.version;
    homeView.sync(world.tick);
    planet.setCityPictures(homeView.snapshot(renderer), paintCityLights(world.city, 16));
  }

  const tools = new BuildTools(world, homeView, () => {
    const id = toolTestId(tools.tool);
    for (const b of document.querySelectorAll<HTMLButtonElement>('#build-bar button')) b.classList.toggle('on', b.dataset.testid === id);
    document.body.dataset.tool = tools.tool ? (tools.tool.kind === 'build' ? tools.tool.building : tools.tool.kind) : '';
    if (!tools.tool) el('tooltip').hidden = true;
  });
  function setOverlay(on: boolean): void {
    city.setOverlay(on);
    el('overlay-happiness').classList.toggle('on', on);
    el('overlay-happiness').textContent = on ? 'Hide' : 'Show';
    document.body.dataset.overlay = on ? 'happiness' : '';
  }
  el('overlay-happiness').addEventListener('click', () => setOverlay(!city.overlay));

  renderBuildBar(el('build-bar'), (t: Tool) => {
    const same = toolTestId(t) === toolTestId(tools.tool);
    tools.setTool(same ? null : t);
  });

  let view: View = 'planet';
  let speed: number = SPEEDS.includes(Number(param('speed') ?? 1) as 0) ? Number(param('speed') ?? 1) : 1;
  let acc = 0;
  let last = performance.now();
  let hovered: string | null = null;

  // --- HUD -----------------------------------------------------------------
  function updateCrumbs(): void {
    el('planet-name').textContent = active ? world.system.bodies[cur().body].name : world.planet.name;
    el('city-name').textContent = cur().name;
  }
  updateCrumbs();
  el('marker-name').textContent = world.city.name;

  const fade = el('fade');
  function flash(): void {
    fade.style.transition = 'none';
    fade.style.opacity = '1';
    void fade.offsetWidth;
    fade.style.transition = 'opacity 380ms ease-out';
    fade.style.opacity = '0';
  }

  function setView(next: View, animate: boolean): void {
    view = next;
    document.body.dataset.view = next;
    el('view-name').textContent = next === 'system' ? 'System' : next === 'planet' ? 'Orbit' : 'City';
    if (next !== 'planet') el('city-marker').hidden = true;
    panelStamp = -1;
    el('tooltip').hidden = true;
    if (animate) flash();
  }

  /** Shows a settlement's city (0, home, unless a colony is asked for). */
  function enterCity(animate = true, at = 0): void {
    if (at !== active) {
      active = at;
      city = viewFor(at);
      tools.attach(at, city);
      city.setOverlay(document.body.dataset.overlay === 'happiness');
    }
    updateCrumbs();
    city.enter(performance.now(), animate);
    setView('city', animate);
  }

  /** From the system view, down to whatever is framed: home's planet, or a colony's city. */
  function goDown(): void {
    const id = system.focus;
    if (world.system.bodies[id].home) enterPlanet();
    else enterCity(true, world.settlements.findIndex((x) => x.body === id));
  }

  function enterPlanet(animate = true): void {
    planet.arriveFromSystem(view === 'system' ? Math.max(0.6, system.fill()) : 0.6);
    setView('planet', animate);
  }

  function enterSystem(animate = true): void {
    const body = cur().body;
    if (view === 'city') {
      tools.setTool(null);
      refreshOrbitPicture();
    }
    system.arriveFromPlanet(body);
    selected = body;
    // Back up top, the home city is the one the breadcrumbs lead down to.
    if (active) {
      active = 0;
      city = homeView;
      tools.attach(0, homeView);
      updateCrumbs();
    }
    setView('system', animate);
  }

  function leaveCity(animate = true): void {
    if (active) {
      enterSystem(animate);
      return;
    }
    tools.setTool(null);
    refreshOrbitPicture();
    planet.arriveFromCity();
    setView('planet', animate);
  }

  function setSpeed(s: number): void {
    speed = s;
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-speed]')) {
      b.classList.toggle('on', Number(b.dataset.speed) === s);
    }
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-speed]')) {
    b.addEventListener('click', () => setSpeed(Number(b.dataset.speed)));
  }
  setSpeed(speed);

  el('city-marker').addEventListener('click', () => planet.flyToCity(performance.now()));
  el('crumb-system').addEventListener('click', () => {
    if (view !== 'system') enterSystem();
  });
  el('crumb-planet').addEventListener('click', () => {
    if (view === 'city') leaveCity();
    else if (view === 'system') enterPlanet();
  });
  el('crumb-city').addEventListener('click', () => {
    if (view === 'system') enterPlanet(false);
    if (view === 'planet') planet.flyToCity(performance.now());
  });

  // --- Stores ----------------------------------------------------------------
  const stockRows = new Map<Good, { amount: HTMLElement; rate: HTMLElement; row: HTMLElement; sell: HTMLButtonElement }>();
  /** The settlement whose numbers the HUD shows: the colony you are in, else home. */
  const shown = () => (view === 'city' ? cur() : world.settlements[0]);
  {
    const host = el('stock-list');
    let tier = '';
    for (const g of GOODS) {
      const info = GOOD_INFO[g];
      if (info.tier !== tier) {
        tier = info.tier;
        const h = document.createElement('h4');
        h.textContent = tier === 'raw' ? 'Raw' : tier === 'refined' ? 'Refined' : 'Advanced';
        host.appendChild(h);
      }
      const row = document.createElement('div');
      row.className = 'good';
      row.dataset.testid = `stock-${g}`;
      row.innerHTML = `<i style="background:#${info.colour.toString(16).padStart(6, '0')}"></i><span>${info.label}</span><b></b><em></em><button data-testid="sell-${g}" hidden>Sell</button>`;
      host.appendChild(row);
      const sellButton = row.querySelector('button')!;
      sellButton.addEventListener('click', (e) => {
        const amount = e.shiftKey ? world.stock[g] : Math.min(10, world.stock[g]);
        if (amount > 0) issue(world, { op: 'sell', good: g, amount });
        stockFrame = 0;
      });
      stockRows.set(g, { amount: row.querySelector('b')!, rate: row.querySelector('em')!, row, sell: sellButton });
    }
  }
  let stockFrame = 0;
  function drawStores(): void {
    if (stockFrame++ % 15) return;
    const s = shown();
    const f = flows(world, s);
    const port = s === world.settlements[0] && world.city.buildings.some((b) => b.kind === 'spaceport' && !b.gone && b.progress === 0);
    el('stock-where').textContent = world.settlements.length > 1 ? ` · ${s.name}` : '';
    for (const g of GOODS) {
      const r = stockRows.get(g)!;
      r.amount.textContent = s.stock[g].toLocaleString('en-US');
      const net = f[g].made - f[g].used;
      r.rate.textContent = f[g].made || f[g].used ? `${net >= 0 ? '+' : '−'}${Math.abs(net)}/day` : '';
      r.rate.dataset.sign = net >= 0 ? 'up' : 'down';
      r.row.classList.toggle('none', s.stock[g] === 0 && !f[g].made && !f[g].used);
      r.sell.hidden = !port || s.stock[g] === 0;
      r.sell.title = `Sell ${Math.min(10, s.stock[g])} at the spaceport for ${(PRICE[g] * Math.min(10, s.stock[g])).toLocaleString('en-US')} credits (shift: sell all)`;
    }
  }

  // --- System panel and discoveries ---------------------------------------------
  let seenDiscoveries = 0;
  let seenFounded = 0;
  let warnedDay = -1;
  let toastUntil = 0;
  function toast(text: string): void {
    el('toast').textContent = text;
    el('toast').hidden = false;
    toastUntil = performance.now() + 6000;
  }
  function drawSystemPanel(): void {
    // A finished survey is news, whatever view you are in.
    if (world.discoveries.length > seenDiscoveries) {
      const d = world.discoveries[world.discoveries.length - 1];
      seenDiscoveries = world.discoveries.length;
      const b = world.system.bodies[d.body];
      toast(`Survey complete: ${b.name} · ${VERDICT_LABEL[habitability(b).verdict]}`);
      panelStamp = -1;
    }
    if (toastUntil && performance.now() > toastUntil) {
      el('toast').hidden = true;
      toastUntil = 0;
    }
    if (world.founded.length > seenFounded) {
      const f = world.founded[world.founded.length - 1];
      seenFounded = world.founded.length;
      toast(`Colony founded: ${world.settlements[f.settlement].name}`);
      system.markColonies(new Set(world.settlements.slice(1).map((x) => x.body)));
      panelStamp = -1;
    }
    // Warn once a day when a sealed colony is about to run out of air.
    const day = Math.floor(world.tick / DAY_TICKS);
    if (day !== warnedDay) {
      warnedDay = day;
      for (const s of world.settlements.slice(1)) {
        const people = s.city.citizens.filter((x) => !x.gone).length;
        if (s.city.sealed && s.stock.lifesupport < Math.ceil(people / 40) * 2) toast(`${s.name}: life support is running low. Send a supply ship.`);
      }
    }
    if (view !== 'system') return;
    // Redraw a few times a second (survey progress), or at once on a change; not while typing in it.
    const stamp = Math.floor(world.tick / 10);
    if (stamp === panelStamp) return;
    const typing = document.activeElement instanceof HTMLInputElement && el('body-panel').contains(document.activeElement);
    if (typing && panelStamp !== -1) return;
    panelStamp = stamp;
    el('body-panel').innerHTML = bodyPanelHtml(world, selected, planMode);
  }

  // --- Input ---------------------------------------------------------------
  const canvas = renderer.domElement;
  const ndc = (e: MouseEvent): [number, number] => {
    const r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1];
  };
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const steps = Math.sign(e.deltaY) * Math.min(3, Math.max(1, Math.abs(e.deltaY) / 100));
      const [x, y] = ndc(e);
      if (view === 'system') {
        system.zoom(steps);
        if (steps < 0 && system.wantsJump()) goDown();
      } else if (view === 'planet') {
        if (planet.zoom(steps, x, y)) enterSystem();
        else if (steps < 0 && planet.wantsJump()) enterCity();
      } else if (city.zoom(steps, x, y)) {
        leaveCity();
      }
    },
    { passive: false },
  );
  let drag: { x: number; y: number; button: number; moved: boolean } | null = null;
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  const usingTool = (button: number) => view === 'city' && tools.tool !== null && button === 0;
  const showHint = (e: MouseEvent) => {
    const [x, y] = ndc(e);
    const hint = tools.hover(x, y);
    const tip = el('tooltip');
    tip.hidden = !hint;
    if (hint) {
      tip.textContent = hint.text;
      tip.dataset.state = hint.state;
      tip.style.left = `${e.clientX + 14}px`;
      tip.style.top = `${e.clientY + 14}px`;
    }
  };
  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, button: e.shiftKey ? 2 : e.button, moved: false };
    canvas.setPointerCapture(e.pointerId);
    if (usingTool(drag.button)) {
      const [x, y] = ndc(e);
      tools.press(x, y);
      showHint(e);
    }
  });
  canvas.addEventListener('pointerup', (e) => {
    if (drag && usingTool(drag.button)) {
      const [x, y] = ndc(e);
      // A road is drawn by dragging; buildings and the bulldozer act on a click.
      if (tools.tool?.kind === 'road' || !drag.moved) tools.release(x, y);
      showHint(e);
      drag = null;
      return;
    }
    if (drag && !drag.moved && view === 'system') {
      const [x, y] = ndc(e);
      const id = system.pick(x, y);
      if (id !== null) select(id);
    }
    if (drag && !drag.moved && view === 'planet') {
      // A click on the city itself flies down to it.
      const [x, y] = ndc(e);
      const hit = planet.pick(x, y);
      if (hit && Math.abs(hit[0] - planet.cityLat) < 2 && Math.abs(hit[1] - planet.cityLon) < 2.5) planet.flyToCity(performance.now());
    }
    drag = null;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (drag) {
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
      drag.x = e.clientX;
      drag.y = e.clientY;
      if (view === 'system') system.rotate(dx, dy);
      else if (view === 'planet') {
        planet.drag(dx, dy);
        if (planet.wantsJump()) enterCity();
      } else if (usingTool(drag.button)) {
        if (tools.tool?.kind === 'road') showHint(e);
      } else if (drag.button === 2) city.rotate(dx, dy);
      else city.pan(dx, dy);
      return;
    }
    if (view === 'city' && tools.tool) {
      showHint(e);
      return;
    }
    if (view === 'city') {
      const [x, y] = ndc(e);
      const b = city.buildingAt(x, y);
      const tip = el('tooltip');
      hovered = b
        ? describeBuilding(b, {
            occupants: cur().city.occupants[b.id],
            staff: cur().city.staff[b.id],
            mood: b.residents ? homeMood(cur().city, b) : null,
            shortOf: b.residents && b.progress === 0 ? homeShortfalls(cur().city, b) : [],
            makes: CATALOG[b.kind].recipe ? outputOf(b) : undefined,
            progress: progressOf(b),
          })
        : null;
      tip.dataset.state = '';
      tip.hidden = !b;
      if (b) {
        tip.textContent = hovered;
        tip.style.left = `${e.clientX + 14}px`;
        tip.style.top = `${e.clientY + 14}px`;
      }
    }
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === ' ') setSpeed(speed === 0 ? 1 : 0);
    else if (e.key === '1') setSpeed(1);
    else if (e.key === '2') setSpeed(2);
    else if (e.key === '3') setSpeed(4);
    else if (e.key === 'Escape' && view === 'city') {
      if (!tools.cancel()) leaveCity();
    } else if ((e.key === 'r' || e.key === 'R') && view === 'city') tools.setTool(tools.tool?.kind === 'road' ? null : { kind: 'road' });
    else if ((e.key === 'b' || e.key === 'B') && view === 'city') tools.setTool(tools.tool?.kind === 'clear' ? null : { kind: 'clear' });
    else if ((e.key === 'h' || e.key === 'H') && view === 'city') setOverlay(!city.overlay);
    else if (view === 'city' && PAN_KEYS[e.key]) {
      const [px, py] = PAN_KEYS[e.key];
      city.pan(px * 60, py * 60);
    }
    else if (e.key === 'Enter' && view === 'planet') planet.flyToCity(performance.now());
    else if (e.key === 'Enter' && view === 'system') {
      if (system.focus >= 0 && system.landable(system.focus)) goDown();
      else enterPlanet();
    }
    else if (e.key === 'Escape' && view === 'planet') enterSystem();
    else if (e.key === 'Escape' && view === 'system' && selected !== null) select(null);
  });

  function resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setSize(w, h);
    planet.resize(w, h);
    system.resize(w, h);
    city.resize(w, h);
  }
  window.addEventListener('resize', resize);
  resize();

  // --- Loop ----------------------------------------------------------------
  function hourAt(tickFloat: number): number {
    return ((tickFloat % DAY_TICKS) / DAY_TICKS) * 24;
  }

  function frame(now: number): void {
    const dt = Math.min(0.25, Math.max(0, (now - last) / 1000));
    last = now;
    acc += dt * speed * TICKS_PER_SECOND;
    let steps = 0;
    while (acc >= 1 && steps < 60) {
      stepWorld(world);
      acc -= 1;
      steps++;
    }
    if (steps >= 60) acc = 0;
    const tickFloat = world.tick + acc;
    const hour = hourAt(tickFloat);

    if (view === 'system') {
      system.update(tickFloat);
      system.drawShips(world.ships, tickFloat);
      for (const s of world.settlements) if (s.colony && s.colony.terraform > 0) system.paintTerraform(s.body, terraformed(s));
      if (system.wantsJump()) goDown();
      renderer.render(system.scene, system.camera);
    } else if (view === 'planet') {
      const sunLon = planet.cityLon - (hour - 12) * 15;
      planet.update(latLonToVec(12, sunLon), tickFloat, now);
      // The jump rule holds however the camera got there: wheel, drag or flight.
      if (planet.wantsJump()) enterCity();
      const m = el('city-marker');
      const at = planet.alt > 0.45 ? planet.cityOnScreen() : null;
      m.hidden = !at;
      if (at) {
        m.style.left = `${at.x}px`;
        m.style.top = `${at.y}px`;
      }
      renderer.render(planet.scene, planet.camera);
    } else {
      city.update(now);
      city.sync(tickFloat);
      city.setTime(hour);
      city.updateMovers(cur().traffic, acc, tickFloat);
      renderer.render(city.scene, city.camera);
    }

    const minute = Math.floor(((tickFloat % DAY_TICKS) * 1440) / DAY_TICKS);
    el('clock').textContent = `Day ${dayOf(world.tick)} · ${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    drawStores();
    drawSystemPanel();
    const here = shown();
    const c = here.traffic.census();
    const money = budget(world, here);
    // The treasury is shared, so the daily net is everyone's.
    money.net = world.settlements.reduce((sum, x) => sum + budget(world, x).net, 0);
    el('stat-population').textContent = money.population.toLocaleString('en-US');
    el('stat-working').textContent = c.work.toLocaleString('en-US');
    el('stat-moving').textContent = c.travel.toLocaleString('en-US');
    el('stat-buildings').textContent = here.city.buildings.filter((b) => !b.gone && b.progress === 0).length.toLocaleString('en-US');
    el('stat-credits').textContent = world.credits.toLocaleString('en-US');
    const net = el('stat-net');
    net.textContent = `${money.net >= 0 ? '+' : '−'}${Math.abs(money.net).toLocaleString('en-US')}/day`;
    net.dataset.sign = money.net >= 0 ? 'up' : 'down';
    el('stat-credits').dataset.sign = world.credits >= 0 ? 'up' : 'down';
    const mood = el('stat-mood');
    mood.textContent = `${money.mood}%`;
    mood.dataset.sign = money.mood >= 50 ? 'up' : 'down';
    requestAnimationFrame(frame);
  }

  el('star-name').textContent = world.system.star.name;

  // URL moments.
  if (param('view') === 'city') enterCity(false);
  else if (param('view') === 'system') enterSystem(false);
  else setView('planet', false);

  (window as unknown as { galaxyColonizer: unknown }).galaxyColonizer = {
    seed,
    world,
    view: () => view,
    tick: () => world.tick,
    hash: () => worldHash(world),
    census: () => world.traffic.census(),
    framing: () => (view === 'planet' ? planet.framing() : city.framing()),
    planetCamera: () => ({ lat: planet.lat, lon: planet.lon, alt: planet.alt }),
    cityCamera: () => ({ dist: city.dist, fit: city.fitDistance(), pitch: city.pitch }),
    flyToCity: () => planet.flyToCity(performance.now()),
    snapToCity: () => {
      planet.snapToCity();
      if (planet.wantsJump()) enterCity(false);
    },
    leaveCity: () => leaveCity(false),
    hoverCity: (fill: number) => planet.hoverCity(fill),
    enterSystem: () => enterSystem(false),
    select: (id: number | null) => select(id),
    systemFill: () => system.fill(),
    bodyOnScreen: (id: number) => system.bodyOnScreen(id),
    known: (id: number) => isKnown(world, id),
    setSpeed,
    credits: () => world.credits,
    budget: () => budget(world),
    issue: (cmd: Command) => issue(world, cmd),
    canBuild: (kind: BuildingKind, x: number, y: number) => checkBuild(cur().city, world.credits, kind, x, y).ok,
    enterColony: (i: number) => enterCity(false, i),
    active: () => active,
    setTool: (t: Tool) => tools.setTool(t),
    setOverlay,
    mood: () => world.mood,
    stock: () => ({ ...world.stock }),
    /** Screen position (CSS pixels) of a tile's centre in the city view. */
    tileOnScreen: (x: number, y: number) => city.tileOnScreen(x, y),
  };
  document.body.dataset.ready = '1';
  requestAnimationFrame(frame);
}
