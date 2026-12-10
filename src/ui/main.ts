import * as THREE from 'three';
import { advanceTo, createWorld, stepWorld, worldHash, type World } from '../sim/world';
import { DAY_TICKS, TICKS_PER_SECOND, dayOf } from '../sim/traffic';
import { CityView, describeBuilding } from './cityView';
import { landColourAt } from './art';
import { colLongitude, rowLatitude } from '../sim/planet';
import { PlanetView, latLonToVec } from './planetView';
import './style.css';

type View = 'planet' | 'city';
const SPEEDS = [0, 1, 2, 4] as const;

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

  let view: View = 'planet';
  let speed: number = SPEEDS.includes(Number(param('speed') ?? 1) as 0) ? Number(param('speed') ?? 1) : 1;
  let acc = 0;
  let last = performance.now();
  let hovered: string | null = null;

  // --- HUD -----------------------------------------------------------------
  el('planet-name').textContent = world.planet.name;
  el('city-name').textContent = world.city.name;
  el('marker-name').textContent = world.city.name;
  el('stat-buildings').textContent = String(world.city.buildings.length);
  el('stat-population').textContent = world.city.citizens.length.toLocaleString('en-US');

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
    el('view-name').textContent = next === 'planet' ? 'Orbit' : 'City';
    el('tooltip').hidden = true;
    if (animate) flash();
  }

  function enterCity(animate = true): void {
    city.enter(performance.now(), animate);
    setView('city', animate);
  }

  function leaveCity(animate = true): void {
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
  el('crumb-planet').addEventListener('click', () => {
    if (view === 'city') leaveCity();
  });
  el('crumb-city').addEventListener('click', () => {
    if (view === 'planet') planet.flyToCity(performance.now());
  });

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
      if (view === 'planet') {
        planet.zoom(steps, x, y);
        if (steps < 0 && planet.wantsJump()) enterCity();
      } else if (city.zoom(steps, x, y)) {
        leaveCity();
      }
    },
    { passive: false },
  );
  let drag: { x: number; y: number; button: number; moved: boolean } | null = null;
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, button: e.shiftKey ? 2 : e.button, moved: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointerup', (e) => {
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
      if (view === 'planet') {
        planet.drag(dx, dy);
        if (planet.wantsJump()) enterCity();
      } else if (drag.button === 2 || drag.button === 1) city.rotate(dx, dy);
      else city.pan(dx, dy);
      return;
    }
    if (view === 'city') {
      const [x, y] = ndc(e);
      const b = city.buildingAt(x, y);
      const tip = el('tooltip');
      hovered = b ? describeBuilding(b) : null;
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
    else if (e.key === 'Escape' && view === 'city') leaveCity();
    else if (e.key === 'Enter' && view === 'planet') planet.flyToCity(performance.now());
  });

  function resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setSize(w, h);
    planet.resize(w, h);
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

    if (view === 'planet') {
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
      city.setTime(hour);
      city.updateMovers(world.traffic, acc, tickFloat);
      renderer.render(city.scene, city.camera);
    }

    const minute = Math.floor(((tickFloat % DAY_TICKS) * 1440) / DAY_TICKS);
    el('clock').textContent = `Day ${dayOf(world.tick)} · ${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    const c = world.traffic.census();
    el('stat-working').textContent = c.work.toLocaleString('en-US');
    el('stat-moving').textContent = c.travel.toLocaleString('en-US');
    requestAnimationFrame(frame);
  }

  // URL moments.
  if (param('view') === 'city') enterCity(false);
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
    setSpeed,
  };
  document.body.dataset.ready = '1';
  requestAnimationFrame(frame);
}
