import * as THREE from 'three';
import { Rng, hash } from '../sim/rng';
import type { Body, StarSystem } from '../sim/system';
import type { Ship } from '../sim/colony';
import { paintBody } from './art';
import { EXIT_FILL, JUMP_FILL, MARGIN } from './framing';

// The home system from afar: the star, its planets and their moons on their
// orbits. Distances are squeezed so the whole system fits on screen, and worlds
// are drawn far larger than they are, as in any orrery.

const FOV = 40;
const DEG = Math.PI / 180;

/** Where a planet's orbit is drawn, from its real orbit in milli-AU. */
export function orbitRadius(orbitMilliAu: number): number {
  return 12 + 16 * Math.sqrt(orbitMilliAu / 1000);
}

/** How big a world is drawn. */
export function drawnRadius(b: Body): number {
  if (!b.solid) return 1.1 + (b.radius / 70000) * 1.5;
  return b.parent >= 0 ? Math.max(0.12, 0.1 + (b.radius / 6371) * 0.5) : 0.3 + (b.radius / 6371) * 0.55;
}

interface Drawn {
  body: Body;
  mesh: THREE.Mesh;
  group: THREE.Group;
  radius: number;
  label: HTMLElement;
}

export class SystemView {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.01, 2000);
  readonly sys: StarSystem;
  /** The world the camera circles, or -1 for the star. */
  focus: number;
  dist = 120;
  yaw = 20;
  pitch = 32;
  private width = 1;
  private height = 1;
  private drawn: Drawn[] = [];
  private star: THREE.Mesh;
  private target = new THREE.Vector3();
  private labels: HTMLElement;
  private known: (id: number) => boolean = () => true;
  /** Worlds you can zoom down into: home, and any colony. */
  landable: (id: number) => boolean = (id) => this.sys.bodies[id].home;
  private shipMeshes: THREE.Mesh[] = [];
  private seed: number;
  private painted = new Map<number, number>();

  constructor(sys: StarSystem, seed: number, homeSurface: THREE.Texture, labels: HTMLElement) {
    this.sys = sys;
    this.seed = seed;
    this.labels = labels;
    this.focus = -1;
    this.scene.background = new THREE.Color(0x02030a);

    // The star, a glow round it, and its light.
    const starR = sys.star.radius * 0.45;
    this.star = new THREE.Mesh(new THREE.SphereGeometry(starR, 48, 24), new THREE.MeshBasicMaterial({ color: sys.star.colour }));
    this.scene.add(this.star);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: sys.star.colour, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    glow.scale.setScalar(starR * 7);
    this.scene.add(glow);
    this.scene.add(new THREE.PointLight(sys.star.colour, 3.2, 0, 0));
    this.scene.add(new THREE.AmbientLight(0x334466, 0.35));
    this.scene.add(starfield(seed));

    for (const b of sys.bodies) {
      const radius = drawnRadius(b);
      const tex = b.home ? homeSurface : new THREE.CanvasTexture(paintBody(b, seed));
      tex.colorSpace = THREE.SRGBColorSpace;
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 48, 24), new THREE.MeshStandardMaterial({ map: tex, roughness: 1, metalness: 0 }));
      mesh.userData.body = b.id;
      const group = new THREE.Group();
      group.add(mesh);
      if (b.kind === 'gas' && hash(seed, b.id, 9) % 2 === 0) group.add(ring(radius, seed + b.id));
      this.scene.add(group);

      // Orbit line: planets round the star, moons round their planet (drawn on each frame).
      const r = b.parent < 0 ? orbitRadius(b.orbit) : this.moonDistance(b);
      const line = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints(Array.from({ length: 128 }, (_, i) => new THREE.Vector3(Math.cos((i / 128) * Math.PI * 2) * r, 0, Math.sin((i / 128) * Math.PI * 2) * r))),
        new THREE.LineBasicMaterial({ color: b.home ? 0x7fd1ff : 0x5a6a86, transparent: true, opacity: b.parent < 0 ? 0.5 : 0.3 }),
      );
      line.userData.parent = b.parent;
      if (b.parent < 0) this.scene.add(line);
      else group.userData.orbitLine = line;

      const label = document.createElement('button');
      label.className = 'body-label';
      label.dataset.testid = `body-${b.id}`;
      label.textContent = b.name;
      label.dataset.home = b.home ? '1' : '';
      labels.appendChild(label);
      this.drawn.push({ body: b, mesh, group, radius, label });
    }
    // Moon orbit lines ride with their planet.
    for (const d of this.drawn) {
      const line = d.group.userData.orbitLine as THREE.LineLoop | undefined;
      if (line) this.drawn[d.body.parent].group.parent!.add(line);
    }
  }

  /** Tells the view which worlds have been surveyed (labels of the rest are dim). */
  setKnown(known: (id: number) => boolean): void {
    this.known = known;
  }

  onPick(fn: (id: number) => void): void {
    for (const d of this.drawn) d.label.addEventListener('click', () => fn(d.body.id));
  }

  moonDistance(b: Body): number {
    const parent = this.sys.bodies[b.parent];
    const siblings = this.sys.bodies.filter((m) => m.parent === b.parent);
    const index = siblings.indexOf(b);
    return drawnRadius(parent) + 0.6 + index * 0.55;
  }

  /** Where a body is at a moment (fractional ticks). */
  positionOf(b: Body, tickFloat: number): THREE.Vector3 {
    const turn = b.phase / 65536 + tickFloat / b.period;
    const a = turn * Math.PI * 2;
    if (b.parent < 0) {
      const r = orbitRadius(b.orbit);
      return new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r);
    }
    const p = this.positionOf(this.sys.bodies[b.parent], tickFloat);
    const r = this.moonDistance(b);
    return p.add(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r));
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  update(tickFloat: number): void {
    for (const d of this.drawn) {
      const p = this.positionOf(d.body, tickFloat);
      d.group.position.copy(p);
      d.mesh.rotation.y = (tickFloat / 2400) * Math.PI * 2 * (d.body.home ? 1 : 0.3);
      const line = d.group.userData.orbitLine as THREE.LineLoop | undefined;
      if (line) line.position.copy(this.positionOf(this.sys.bodies[d.body.parent], tickFloat));
    }
    this.target.copy(this.focus < 0 ? new THREE.Vector3() : this.positionOf(this.sys.bodies[this.focus], tickFloat));
    this.place();
    this.placeLabels();
  }

  private place(): void {
    const p = this.pitch * DEG;
    const y = this.yaw * DEG;
    this.camera.position.set(
      this.target.x + Math.sin(y) * Math.cos(p) * this.dist,
      this.target.y + Math.sin(p) * this.dist,
      this.target.z + Math.cos(y) * Math.cos(p) * this.dist,
    );
    this.camera.lookAt(this.target);
    this.camera.near = Math.max(0.005, this.dist * 0.01);
    this.camera.far = 2000;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  private placeLabels(): void {
    const focusR = this.focus < 0 ? 0 : this.drawn[this.focus].radius;
    for (const d of this.drawn) {
      const p = d.group.position.clone();
      const toCam = this.camera.position.clone().sub(p);
      const s = p.clone().project(this.camera);
      // Moons only get labels when the camera is close to their planet.
      const near = d.body.parent < 0 || this.camera.position.distanceTo(this.drawn[d.body.parent].group.position) < 18;
      const visible = s.z < 1 && Math.abs(s.x) < 1.05 && Math.abs(s.y) < 1.05 && near && !(this.focus === d.body.id && this.dist < focusR * 5);
      d.label.hidden = !visible;
      if (!visible) continue;
      const px = ((s.x + 1) / 2) * this.width;
      const py = ((1 - s.y) / 2) * this.height;
      const offset = (d.radius / (toCam.length() * Math.tan((FOV * DEG) / 2))) * (this.height / 2);
      d.label.style.left = `${px}px`;
      d.label.style.top = `${py + offset + 4}px`;
      d.label.classList.toggle('unknown', !this.known(d.body.id));
      d.label.classList.toggle('focus', this.focus === d.body.id);
    }
  }

  /** Smallest and largest camera distances for the current focus. */
  private limits(): [number, number] {
    const r = this.focus < 0 ? this.sys.star.radius * 0.45 : this.drawn[this.focus].radius;
    return [r * 1.6, 420];
  }

  /** Circles a world (or the star, -1), at a distance that frames it. */
  focusOn(id: number): void {
    this.focus = id;
    const r = id < 0 ? 0 : this.drawn[id].radius;
    this.dist = id < 0 ? 120 : Math.max(r * 6, 6);
  }

  /** How much of the screen the focused world fills (vertically, as a share of the shorter side). */
  fill(): number {
    if (this.focus < 0) return 0;
    const r = this.drawn[this.focus].radius;
    const tan = Math.tan((FOV * DEG) / 2);
    const angular = Math.asin(Math.min(1, r / this.dist));
    const span = (Math.tan(angular) / tan) * this.height;
    return span / Math.min(this.width, this.height);
  }

  /** True when a world you can go down to (home or a colony) is framed for the jump. */
  wantsJump(): boolean {
    if (this.focus < 0 || !this.landable(this.focus)) return false;
    const f = this.fill();
    return f >= JUMP_FILL && f <= 1 - 2 * MARGIN;
  }

  /** Arriving from below: circle a world (home by default) at the exit framing. */
  arriveFromPlanet(id = this.sys.home): void {
    this.focus = id;
    const r = this.drawn[this.focus].radius;
    const tan = Math.tan((FOV * DEG) / 2);
    const shorter = Math.min(this.width, this.height);
    // Inverse of fill(): span/shorter = EXIT_FILL.
    const t = (EXIT_FILL * shorter * tan) / this.height;
    this.dist = r / Math.sin(Math.atan(t));
  }

  zoom(steps: number): void {
    const [lo, hi] = this.limits();
    this.dist = Math.max(lo, Math.min(hi, this.dist * Math.pow(1.15, steps)));
  }

  rotate(dx: number, dy: number): void {
    this.yaw -= dx * 0.3;
    this.pitch = Math.max(5, Math.min(85, this.pitch + dy * 0.25));
  }

  /** The world under a screen point, if any. */
  pick(ndcX: number, ndcY: number): number | null {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const hits = ray.intersectObjects(
      this.drawn.map((d) => d.mesh),
      false,
    );
    return hits.length ? (hits[0].object.userData.body as number) : null;
  }

  /** A world's centre on screen, in CSS pixels (for tests). */
  bodyOnScreen(id: number): { x: number; y: number } {
    const s = this.drawn[id].group.position.clone().project(this.camera);
    return { x: ((s.x + 1) / 2) * this.width, y: ((1 - s.y) / 2) * this.height };
  }

  /** Ships in flight: a colony ship (white) or supply ship (amber) on its way between worlds. */
  drawShips(ships: readonly Ship[], tickFloat: number): void {
    while (this.shipMeshes.length < ships.length) {
      const m = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.7, 10), new THREE.MeshBasicMaterial({ color: 0xffffff }));
      this.scene.add(m);
      this.shipMeshes.push(m);
    }
    this.shipMeshes.forEach((m, i) => {
      const ship = ships[i];
      m.visible = !!ship;
      if (!ship) return;
      const from = this.positionOf(this.sys.bodies[this.sys.home], tickFloat);
      const to = this.positionOf(this.sys.bodies[ship.to], tickFloat);
      const f = Math.max(0, Math.min(1, (tickFloat - ship.depart) / (ship.arrive - ship.depart)));
      const p = from.clone().lerp(to, f);
      // Arc up out of the orbital plane and back down.
      p.y += Math.sin(f * Math.PI) * Math.max(2, from.distanceTo(to) * 0.15);
      m.position.copy(p);
      // Drawn at a size you can see from wherever the camera is.
      m.scale.setScalar(Math.max(1, this.camera.position.distanceTo(p) / 25));
      m.lookAt(to);
      m.rotateX(Math.PI / 2);
      (m.material as THREE.MeshBasicMaterial).color.setHex(ship.kind === 'colony' ? 0xffffff : 0xffb34d);
    });
  }

  /** Repaints a world being terraformed, greener as it goes (in steps of 10%). */
  paintTerraform(id: number, percent: number): void {
    const step = Math.floor(percent / 10);
    if (this.painted.get(id) === step) return;
    this.painted.set(id, step);
    const d = this.drawn[id];
    const mat = d.mesh.material as THREE.MeshStandardMaterial;
    mat.map?.dispose();
    const tex = new THREE.CanvasTexture(paintBody(d.body, this.seed, 256, step / 10));
    tex.colorSpace = THREE.SRGBColorSpace;
    mat.map = tex;
    mat.needsUpdate = true;
  }

  /** Marks colonised worlds' labels. */
  markColonies(ids: ReadonlySet<number>): void {
    for (const d of this.drawn) d.label.classList.toggle('colony', ids.has(d.body.id));
  }

  setVisible(on: boolean): void {
    this.labels.hidden = !on;
  }
}

function glowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.2, 'rgba(255,255,255,0.55)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.12)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

function ring(radius: number, seed: number): THREE.Mesh {
  const geo = new THREE.RingGeometry(radius * 1.35, radius * 2.1, 96, 1);
  // Map u across the ring's width so bands run round it.
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const r = Math.hypot(pos.getX(i), pos.getY(i));
    uv.setXY(i, (r - radius * 1.35) / (radius * 0.75), 0.5);
  }
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 1;
  const g = c.getContext('2d')!;
  const rng = new Rng(seed);
  for (let x = 0; x < 256; x++) {
    const a = 0.15 + (rng.int(70) / 100) * Math.sin((x / 256) * Math.PI);
    g.fillStyle = `rgba(226,210,180,${a.toFixed(2)})`;
    g.fillRect(x, 0, 1, 1);
  }
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, side: THREE.DoubleSide, depthWrite: false }));
  mesh.rotation.x = -Math.PI / 2 + 0.35;
  return mesh;
}

function starfield(seed: number): THREE.Points {
  const rng = new Rng(hash(seed, 78));
  const pos: number[] = [];
  for (let i = 0; i < 3000; i++) {
    const u = rng.next() / 4294967296;
    const v = rng.next() / 4294967296;
    const th = u * Math.PI * 2;
    const ph = Math.acos(2 * v - 1);
    pos.push(900 * Math.sin(ph) * Math.cos(th), 900 * Math.cos(ph), 900 * Math.sin(ph) * Math.sin(th));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return new THREE.Points(g, new THREE.PointsMaterial({ color: 0xc8d4ff, size: 1.3, sizeAttenuation: false }));
}
