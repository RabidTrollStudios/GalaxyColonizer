import * as THREE from 'three';
import { advanceTo, createWorld, issue, stepWorld, worldHash, type World } from '../sim/world';
import { checkBuild, type Command } from '../sim/build';
import type { BuildingKind } from '../sim/catalog';
import type { Good } from '../sim/catalog';
import { budget } from '../sim/growth';
import { homeMood, homeShortfalls } from '../sim/needs';
import { flows, outputOf, progressOf } from '../sim/production';
import { CATALOG, GOODS, GOOD_INFO } from '../sim/catalog';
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
import './style.css';

type View = 'system' | 'planet' | 'city';
const SPEEDS = [0, 1, 2, 4] as const;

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
  const city = new CityView(world.city, renderer, land);
  const planet = new PlanetView(world, renderer, city.snapshot(renderer));
  const system = new SystemView(world.system, seed, planet.surface, el('body-labels'));
  system.setKnown((id) => isKnown(world, id));
  let selected: number | null = null;
  function select(id: number | null): void {
    selected = id;
    system.focusOn(id ?? -1);
    panelStamp = -1;
  }
  system.onPick((id) => select(id));
  let panelStamp = -1;
  el('body-panel').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-survey]');
    if (b && issue(world, { op: 'survey', body: Number(b.dataset.survey) })) panelStamp = -1;
  });
  let pictured = world.city.version;

  /** Orbit shows the city as it was last seen; repaint it if anything was built since. */
  function refreshOrbitPicture(): void {
    if (pictured === world.city.version) return;
    pictured = world.city.version;
    city.sync(world.tick);
    planet.setCityPictures(city.snapshot(renderer), paintCityLights(world.city, 16));
  }

  const tools = new BuildTools(world, city, () => {
    const id = toolTestId(tools.tool);
    for (const b of document.querySelectorAll<HTMLButtonElement>('#build-bar button')) b.classList.toggle('on', b.dataset.testid === id);
    document.body.dataset.tool = tools.tool ? (tools.tool.kind === 'build' ? tools.tool.building : tools.tool.kind) : '';
    if (!tools.tool) el('tooltip').hidden = true;
  });
  city.moodOf = (b) => homeMood(world.city, b);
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
  el('planet-name').textContent = world.planet.name;
  el('city-name').textContent = world.city.name;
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

  function enterCity(animate = true): void {
    city.enter(performance.now(), animate);
    setView('city', animate);
  }

  function enterPlanet(animate = true): void {
    planet.arriveFromSystem(view === 'system' ? Math.max(0.6, system.fill()) : 0.6);
    setView('planet', animate);
  }

  function enterSystem(animate = true): void {
    if (view === 'city') {
      tools.setTool(null);
      refreshOrbitPicture();
    }
    system.arriveFromPlanet();
    selected = world.system.home;
    setView('system', animate);
  }

  function leaveCity(animate = true): void {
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
  const stockRows = new Map<Good, { amount: HTMLElement; rate: HTMLElement; row: HTMLElement }>();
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
      row.innerHTML = `<i style="background:#${info.colour.toString(16).padStart(6, '0')}"></i><span>${info.label}</span><b></b><em></em>`;
      host.appendChild(row);
      stockRows.set(g, { amount: row.querySelector('b')!, rate: row.querySelector('em')!, row });
    }
  }
  let stockFrame = 0;
  function drawStores(): void {
    if (stockFrame++ % 15) return;
    const f = flows(world);
    for (const g of GOODS) {
      const r = stockRows.get(g)!;
      r.amount.textContent = world.stock[g].toLocaleString('en-US');
      const net = f[g].made - f[g].used;
      r.rate.textContent = f[g].made || f[g].used ? `${net >= 0 ? '+' : '−'}${Math.abs(net)}/day` : '';
      r.rate.dataset.sign = net >= 0 ? 'up' : 'down';
      r.row.classList.toggle('none', world.stock[g] === 0 && !f[g].made && !f[g].used);
    }
  }

  // --- System panel and discoveries ---------------------------------------------
  let seenDiscoveries = 0;
  let toastUntil = 0;
  function drawSystemPanel(): void {
    // A finished survey is news, whatever view you are in.
    if (world.discoveries.length > seenDiscoveries) {
      const d = world.discoveries[world.discoveries.length - 1];
      seenDiscoveries = world.discoveries.length;
      const b = world.system.bodies[d.body];
      el('toast').textContent = `Survey complete: ${b.name} · ${VERDICT_LABEL[habitability(b).verdict]}`;
      el('toast').hidden = false;
      toastUntil = performance.now() + 6000;
      panelStamp = -1;
    }
    if (toastUntil && performance.now() > toastUntil) {
      el('toast').hidden = true;
      toastUntil = 0;
    }
    if (view !== 'system') return;
    // Redraw a few times a second (survey progress), or at once on a change.
    const stamp = Math.floor(world.tick / 10);
    if (stamp === panelStamp) return;
    panelStamp = stamp;
    el('body-panel').innerHTML = bodyPanelHtml(world, selected);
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
        if (steps < 0 && system.wantsJump()) enterPlanet();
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
            occupants: world.city.occupants[b.id],
            staff: world.city.staff[b.id],
            mood: b.residents ? homeMood(world.city, b) : null,
            shortOf: b.residents && b.progress === 0 ? homeShortfalls(world.city, b) : [],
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
    else if (e.key === 'Enter' && view === 'system') enterPlanet();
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
      if (system.wantsJump()) enterPlanet();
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
      city.updateMovers(world.traffic, acc, tickFloat);
      renderer.render(city.scene, city.camera);
    }

    const minute = Math.floor(((tickFloat % DAY_TICKS) * 1440) / DAY_TICKS);
    el('clock').textContent = `Day ${dayOf(world.tick)} · ${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    drawStores();
    drawSystemPanel();
    const c = world.traffic.census();
    const money = budget(world);
    el('stat-population').textContent = money.population.toLocaleString('en-US');
    el('stat-working').textContent = c.work.toLocaleString('en-US');
    el('stat-moving').textContent = c.travel.toLocaleString('en-US');
    el('stat-buildings').textContent = world.city.buildings.filter((b) => !b.gone && b.progress === 0).length.toLocaleString('en-US');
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
    canBuild: (kind: BuildingKind, x: number, y: number) => checkBuild(world.city, world.credits, kind, x, y).ok,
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
