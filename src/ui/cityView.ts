import * as THREE from 'three';
import { CITY_SIZE, Ground, type Building, type BuildingKind, type City } from '../sim/city';
import { CATALOG, GOOD_INFO, type Good } from '../sim/catalog';
import { hash } from '../sim/rng';
import { STEP, type Traffic } from '../sim/traffic';
import { KIND_COLOUR, paintCityGround } from './art';
import { CITY_FILL, frame } from './framing';

const DEG = Math.PI / 180;
const FOV = 40;
const HALF = CITY_SIZE / 2;
export const FLOOR_H = 0.34;
const MAX_MOVERS = 3000;
const MAX_BUILDINGS = 4000;
const MAX_SITES = 256;
const MAX_GHOST_TILES = 256;
const SITE_COLOUR = 0xb3ada4;

export type GhostState = 'ok' | 'money' | 'bad';
const GHOST_COLOUR: Record<GhostState, number> = { ok: 0x58d36b, money: 0xffb300, bad: 0xe5484d };
const MIN_DIST = 3;
const MIN_PITCH = 22;
const MAX_PITCH = 89;
const VIEW_PITCH = 52;

/** Window style per kind: 0 homes, 1 offices, 2 shops and services, 3 industry, 4 none. */
function windowStyle(kind: BuildingKind): number {
  const t = CATALOG[kind];
  if (t.open || t.field) return 4;
  if (t.residents) return 0;
  if (kind === 'office' || kind === 'hall' || t.category === 'advanced') return 1;
  if (t.category === 'industry' || t.category === 'extraction' || t.category === 'utilities' || kind === 'factory') return 3;
  return 2;
}

const CAR_COLOURS = [0xc0392b, 0x2e86c1, 0xf4d03f, 0xecf0f1, 0x2c3e50, 0x7f8c8d, 0x27ae60, 0xe67e22, 0x8e44ad, 0xbdc3c7];
const WALKER_COLOURS = [0xe74c3c, 0x3498db, 0xf1c40f, 0x9b59b6, 0x1abc9c, 0xecf0f1, 0x34495e, 0xe67e22];

/** A soft round dot, so point sprites read as glows and puffs, not squares. */
let dotTexture: THREE.Texture | null = null;
function softDot(): THREE.Texture {
  if (dotTexture) return dotTexture;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.7)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  dotTexture = new THREE.CanvasTexture(c);
  return dotTexture;
}

function tileCentre(i: number): [number, number] {
  return [(i % CITY_SIZE) - HALF + 0.5, Math.floor(i / CITY_SIZE) - HALF + 0.5];
}

export interface Hovered {
  building: Building;
  x: number;
  y: number;
}

export class CityView {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 600);
  readonly city: City;
  target = new THREE.Vector3();
  dist = 80;
  pitch = VIEW_PITCH;
  yaw = 0;
  private width = 1;
  private height = 1;
  private sun = new THREE.DirectionalLight(0xfff2dd, 2.4);
  private hemi = new THREE.HemisphereLight(0xbcd8ff, 0x4a5a3a, 0.8);
  private uniforms = { uNight: { value: 0 }, uLit: { value: new THREE.Vector4() } };
  private buildings: THREE.InstancedMesh;
  private cars: THREE.InstancedMesh;
  private walkers: THREE.InstancedMesh;
  private headlights: THREE.Points;
  private taillights: THREE.Points;
  private lamps!: THREE.Points;
  private smoke!: THREE.InstancedMesh;
  private chimneys: [number, number, number][] = [];
  /** Things redrawn whenever the city changes: roofs, trees, lamps, chimneys. */
  private dynamic = new THREE.Group();
  private groundTex: THREE.CanvasTexture;
  private land?: [number, number, number];
  private drawnVersion = -1;
  private sites: number[] = [];
  private masts: THREE.InstancedMesh;
  private jibs: THREE.InstancedMesh;
  private ghostBox: THREE.Mesh;
  private ghostTiles: THREE.InstancedMesh;
  /** Colour homes by how happy their residents are (the rest greyed out). */
  overlay = false;
  /** Mood of a building's residents (null for none), supplied by the game. */
  moodOf: (b: Building) => number | null = () => null;
  private overlayStamp = -1;
  private roofs: THREE.InstancedMesh | null = null;
  private tilt: { start: number; ms: number } | null = null;
  private fitCache = new Map<string, number>();

  /** Day-sky colour on another world (null for home's blue). */
  private alienSky: number | null;

  constructor(city: City, renderer: THREE.WebGLRenderer, land?: [number, number, number], alienSky: number | null = null) {
    this.city = city;
    this.alienSky = alienSky;
    this.scene.fog = new THREE.Fog(0x8ec5ff, 120, 400);

    // Ground: the city's tiles, with the edge rows stretched out to the horizon.
    this.land = land;
    const tex = new THREE.CanvasTexture(paintCityGround(city, 16, 'ground', land));
    this.groundTex = tex;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    const groundGeo = new THREE.PlaneGeometry(CITY_SIZE * 5, CITY_SIZE * 5);
    const uv = groundGeo.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 5 - 2, uv.getY(i) * 5 - 2);
    const ground = new THREE.Mesh(groundGeo, new THREE.MeshLambertMaterial({ map: tex }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);

    this.buildings = this.makeBuildings();
    this.scene.add(this.buildings, this.dynamic);

    // Cranes over construction sites: a mast, and a jib that swings.
    const mastGeo = new THREE.BoxGeometry(0.08, 1, 0.08);
    mastGeo.translate(0, 0.5, 0);
    const jibGeo = new THREE.BoxGeometry(1.6, 0.06, 0.06);
    jibGeo.translate(0.45, 0, 0);
    const craneMat = new THREE.MeshLambertMaterial({ color: 0xf2b705 });
    this.masts = new THREE.InstancedMesh(mastGeo, craneMat, MAX_SITES);
    this.jibs = new THREE.InstancedMesh(jibGeo, craneMat, MAX_SITES);
    for (const c of [this.masts, this.jibs]) {
      c.count = 0;
      c.frustumCulled = false;
      c.castShadow = true;
      c.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    }
    this.scene.add(this.masts, this.jibs);

    // Placement ghosts.
    const ghostGeo = new THREE.BoxGeometry(1, 1, 1);
    ghostGeo.translate(0, 0.5, 0);
    this.ghostBox = new THREE.Mesh(ghostGeo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.45, depthWrite: false }));
    this.ghostBox.visible = false;
    const tileGeo = new THREE.PlaneGeometry(0.94, 0.94);
    tileGeo.rotateX(-Math.PI / 2);
    tileGeo.translate(0, 0.03, 0);
    this.ghostTiles = new THREE.InstancedMesh(tileGeo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.55, depthWrite: false }), MAX_GHOST_TILES);
    this.ghostTiles.count = 0;
    this.ghostTiles.frustumCulled = false;
    this.scene.add(this.ghostBox, this.ghostTiles);

    const carGeo = new THREE.BoxGeometry(1, 1, 1);
    carGeo.translate(0, 0.5, 0);
    this.cars = new THREE.InstancedMesh(carGeo, new THREE.MeshLambertMaterial(), MAX_MOVERS);
    this.cars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.cars.count = 0;
    this.cars.frustumCulled = false;
    this.scene.add(this.cars);

    const walkGeo = new THREE.CylinderGeometry(0.045, 0.05, 0.17, 6);
    walkGeo.translate(0, 0.085, 0);
    this.walkers = new THREE.InstancedMesh(walkGeo, new THREE.MeshLambertMaterial(), MAX_MOVERS);
    this.walkers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.walkers.count = 0;
    this.walkers.frustumCulled = false;
    this.scene.add(this.walkers);

    this.headlights = this.pointCloud(MAX_MOVERS, 0xfff0c0, 0.22);
    this.taillights = this.pointCloud(MAX_MOVERS, 0xff3020, 0.16);
    this.scene.add(this.headlights, this.taillights);

    this.sync(0);

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const s = this.sun.shadow.camera;
    s.left = -HALF - 6;
    s.right = HALF + 6;
    s.top = HALF + 6;
    s.bottom = -HALF - 6;
    s.near = 1;
    s.far = 200;
    this.sun.shadow.bias = -0.0005;
    this.scene.add(this.sun, this.sun.target, this.hemi);
  }

  /**
   * Brings the drawing up to date with the city: everything after a change,
   * and the rising construction sites every frame.
   */
  sync(tickFloat: number): void {
    if (this.drawnVersion !== this.city.version) {
      this.drawnVersion = this.city.version;
      this.groundTex.image = paintCityGround(this.city, 16, 'ground', this.land);
      this.groundTex.needsUpdate = true;
      this.drawBuildings();
      this.rebuild();
    } else if (this.sites.length) {
      this.drawBuildings();
    } else if (this.overlay && Math.floor(tickFloat / 20) !== this.overlayStamp) {
      this.drawBuildings();
    }
    this.overlayStamp = this.overlay ? Math.floor(tickFloat / 20) : -1;
    this.drawCranes(tickFloat);
  }

  /** Roofs, trees, lamps and chimneys, made again from the city as it is now. */
  private rebuild(): void {
    for (const child of [...this.dynamic.children]) {
      this.dynamic.remove(child);
      child.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
      });
    }
    this.roofs = this.makeRoofs();
    this.roofs.visible = !this.overlay;
    this.dynamic.add(this.roofs, this.makeTrees());

    // Glass habitat domes.
    const habitats = this.city.buildings.filter((b) => b.kind === 'dome' && !b.gone && b.progress === 0);
    if (habitats.length) {
      const glass = new THREE.SphereGeometry(0.95, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2);
      const domes = new THREE.InstancedMesh(
        glass,
        new THREE.MeshPhongMaterial({ color: 0xd8ecff, emissive: 0x334455, transparent: true, opacity: 0.8, shininess: 90 }),
        habitats.length,
      );
      const dm = new THREE.Matrix4();
      habitats.forEach((b, i) => {
        dm.makeTranslation(b.x + b.w / 2 - HALF, 0, b.y + b.h / 2 - HALF);
        domes.setMatrixAt(i, dm);
      });
      domes.castShadow = true;
      this.dynamic.add(domes);
    }

    // Observatory domes on survey telescopes.
    const scopes = this.city.buildings.filter((b) => b.kind === 'telescope' && !b.gone && b.progress === 0);
    if (scopes.length) {
      const dome = new THREE.SphereGeometry(0.62, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);
      const domes = new THREE.InstancedMesh(dome, new THREE.MeshLambertMaterial({ color: 0xf4f6f8 }), scopes.length);
      const dm = new THREE.Matrix4();
      scopes.forEach((b, i) => {
        dm.makeTranslation(b.x + b.w / 2 - HALF, b.floors * FLOOR_H + 0.08, b.y + b.h / 2 - HALF);
        domes.setMatrixAt(i, dm);
      });
      domes.castShadow = true;
      this.dynamic.add(domes);
    }
    this.lamps = this.makeLamps();
    this.dynamic.add(this.lamps);

    this.chimneys = [];
    for (const b of this.city.buildings) {
      if ((b.kind === 'factory' || b.kind === 'power' || CATALOG[b.kind].smoky) && !b.gone && b.progress === 0) {
        this.chimneys.push([b.x + b.w * 0.75 - HALF, b.floors * FLOOR_H + 0.9, b.y + b.h * 0.3 - HALF]);
      }
    }
    // Chimneys, and smoke puffs that rise, grow and drift (drawing only).
    const stackGeo = new THREE.CylinderGeometry(0.09, 0.12, 1, 8);
    stackGeo.translate(0, 0.5, 0);
    const stacks = new THREE.InstancedMesh(stackGeo, new THREE.MeshLambertMaterial({ color: 0x7a6e66 }), Math.max(1, this.chimneys.length));
    const sm = new THREE.Matrix4();
    this.chimneys.forEach(([x, top, z], i) => {
      sm.compose(new THREE.Vector3(x, top - 0.9, z), new THREE.Quaternion(), new THREE.Vector3(1, 0.9, 1));
      stacks.setMatrixAt(i, sm);
    });
    stacks.count = this.chimneys.length;
    stacks.castShadow = true;
    this.smoke = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1, 1),
      new THREE.MeshLambertMaterial({ color: 0xd6d6d6, transparent: true, opacity: 0.32, depthWrite: false, flatShading: true }),
      Math.max(1, this.chimneys.length * 5),
    );
    this.smoke.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.smoke.frustumCulled = false;
    this.smoke.count = 0;
    this.dynamic.add(stacks, this.smoke);
  }

  /** Every building's box: finished ones full height, sites rising, the demolished and parks flat. */
  private drawBuildings(): void {
    const mesh = this.buildings;
    const meta = (mesh.geometry.getAttribute('aMeta') as THREE.InstancedBufferAttribute).array as Float32Array;
    const m = new THREE.Matrix4();
    const col = new THREE.Color();
    const none = new THREE.Quaternion();
    this.sites = [];
    const list = this.city.buildings;
    const n = Math.min(list.length, MAX_BUILDINGS);
    for (let i = 0; i < n; i++) {
      const b = list[i];
      const t = CATALOG[b.kind];
      const full = b.floors * FLOOR_H + 0.08;
      const inset = b.w > 1 ? 0.28 : 0.22;
      let height = full;
      if (b.gone || t.open || t.field || (b.kind === 'dome' && b.progress === 0)) height = 0;
      else if (b.progress > 0) {
        this.sites.push(i);
        height = Math.max(0.06, full * (1 - b.progress / t.buildTicks));
      }
      m.compose(
        new THREE.Vector3(b.x + b.w / 2 - HALF, 0, b.y + b.h / 2 - HALF),
        none,
        new THREE.Vector3(height ? b.w - inset : 0, height, height ? b.h - inset : 0),
      );
      mesh.setMatrixAt(i, m);
      if (b.progress > 0) col.setHex(SITE_COLOUR);
      else if (this.overlay && b.residents > 0) {
        const mood = this.moodOf(b);
        if (mood === null) col.setHex(0x8a8f99);
        // Red below 30 (miserable) through yellow to green at 85 and up.
        else col.setHSL(Math.max(0, Math.min(1, (mood - 30) / 55)) * 0.34, 0.78, 0.5);
      } else if (this.overlay && t.category !== 'services' && t.category !== 'utilities' && !t.open) col.setHex(0x5f646d);
      else col.setHex(KIND_COLOUR[b.kind]).multiplyScalar(0.88 + ((hash(this.city.seed, b.id, 1) % 100) / 100) * 0.24);
      mesh.setColorAt(i, col);
      meta[i * 4] = height;
      meta[i * 4 + 1] = b.progress > 0 ? 5 : windowStyle(b.kind);
      meta[i * 4 + 2] = (hash(this.city.seed, b.id) % 1000) / 7;
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    (mesh.geometry.getAttribute('aMeta') as THREE.InstancedBufferAttribute).needsUpdate = true;
  }

  private drawCranes(tickFloat: number): void {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    let k = 0;
    for (const id of this.sites) {
      if (k >= MAX_SITES) break;
      const b = this.city.buildings[id];
      const top = b.floors * FLOOR_H + 0.9;
      const x = b.x + 0.25 - HALF;
      const z = b.y + 0.25 - HALF;
      m.compose(new THREE.Vector3(x, 0, z), q.identity(), new THREE.Vector3(1, top, 1));
      this.masts.setMatrixAt(k, m);
      q.setFromAxisAngle(up, tickFloat * 0.02 + id);
      m.compose(new THREE.Vector3(x, top, z), q, new THREE.Vector3(Math.max(0.6, b.w * 0.7), 1, 1));
      this.jibs.setMatrixAt(k, m);
      k++;
    }
    this.masts.count = this.jibs.count = k;
    this.masts.instanceMatrix.needsUpdate = true;
    this.jibs.instanceMatrix.needsUpdate = true;
  }

  setOverlay(on: boolean): void {
    this.overlay = on;
    // Roofs would hide each house's colour.
    if (this.roofs) this.roofs.visible = !on;
    this.drawBuildings();
  }

  /** A see-through box where a building would go. */
  showGhostBuilding(x: number, y: number, kind: BuildingKind, state: GhostState): void {
    const t = CATALOG[kind];
    const height = t.open ? 0.12 : t.floors * FLOOR_H + 0.08;
    this.ghostBox.position.set(x + t.size / 2 - HALF, 0, y + t.size / 2 - HALF);
    this.ghostBox.scale.set(t.size - 0.1, height, t.size - 0.1);
    (this.ghostBox.material as THREE.MeshBasicMaterial).color.setHex(GHOST_COLOUR[state]);
    this.ghostBox.visible = true;
    this.ghostTiles.count = 0;
  }

  /** Highlighted tiles: a road being drawn, or what the bulldozer would clear. */
  showGhostTiles(tiles: readonly number[], state: GhostState): void {
    const m = new THREE.Matrix4();
    const n = Math.min(tiles.length, MAX_GHOST_TILES);
    for (let i = 0; i < n; i++) {
      const [x, z] = tileCentre(tiles[i]);
      m.makeTranslation(x, 0, z);
      this.ghostTiles.setMatrixAt(i, m);
    }
    this.ghostTiles.count = n;
    this.ghostTiles.instanceMatrix.needsUpdate = true;
    (this.ghostTiles.material as THREE.MeshBasicMaterial).color.setHex(GHOST_COLOUR[state]);
    this.ghostBox.visible = false;
  }

  hideGhost(): void {
    this.ghostBox.visible = false;
    this.ghostTiles.count = 0;
  }

  /** Where a tile's centre is on screen, in CSS pixels. */
  tileOnScreen(x: number, y: number): { x: number; y: number } {
    const p = new THREE.Vector3(x - HALF + 0.5, 0, y - HALF + 0.5).project(this.camera);
    return { x: ((p.x + 1) / 2) * this.width, y: ((1 - p.y) / 2) * this.height };
  }

  /** The tile under a screen point, or null off the city. */
  tileAt(ndcX: number, ndcY: number): { x: number; y: number } | null {
    const p = this.groundAt(ndcX, ndcY);
    if (!p) return null;
    const x = Math.floor(p.x + HALF);
    const y = Math.floor(p.z + HALF);
    return x >= 0 && y >= 0 && x < CITY_SIZE && y < CITY_SIZE ? { x, y } : null;
  }

  private pointCloud(n: number, colour: number, size: number, additive = true): THREE.Points {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, 0);
    const p = new THREE.Points(
      g,
      new THREE.PointsMaterial({
        color: colour,
        map: softDot(),
        size,
        sizeAttenuation: true,
        transparent: true,
        depthWrite: false,
        blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
        opacity: additive ? 1 : 0.35,
      }),
    );
    p.frustumCulled = false;
    return p;
  }

  private makeBuildings(): THREE.InstancedMesh {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    geo.translate(0, 0.5, 0);
    const meta = new Float32Array(MAX_BUILDINGS * 4);
    const mat = new THREE.MeshLambertMaterial();
    const u = this.uniforms;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uNight = u.uNight;
      shader.uniforms.uLit = u.uLit;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 aMeta;\nvarying vec4 vGcMeta;\nvarying vec3 vGcWorld;\nvarying vec3 vGcNormal;')
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
          vGcWorld = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
          vGcNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
          vGcMeta = aMeta;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uNight;
          uniform vec4 uLit;
          varying vec4 vGcMeta;
          varying vec3 vGcWorld;
          varying vec3 vGcNormal;
          float gcHash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float gcSide = 1.0 - step(0.5, abs(vGcNormal.y));
          vec2 gcT = vec2(-vGcNormal.z, vGcNormal.x);
          float gcAlong = dot(vGcWorld.xz, gcT);
          float gcStyle = vGcMeta.y;
          float gcColW = gcStyle == 1.0 ? 0.16 : 0.24;
          float gcFy = vGcWorld.y / ${FLOOR_H.toFixed(3)};
          float gcWy = fract(gcFy);
          float gcWx = fract(gcAlong / gcColW);
          float gcWin = gcSide * step(0.28, gcWy) * step(gcWy, 0.8);
          gcWin *= gcStyle == 1.0 ? step(0.08, gcWx) * step(gcWx, 0.92) : step(0.25, gcWx) * step(gcWx, 0.75);
          gcWin *= step(vGcWorld.y, vGcMeta.x - 0.06);
          if (gcStyle == 3.0) gcWin *= step(0.7, gcHash(vec3(floor(gcAlong / gcColW), 3.0, vGcMeta.z)));
          if (gcStyle >= 4.0) gcWin = 0.0;
          float gcRoof = step(0.5, vGcNormal.y);
          diffuseColor.rgb *= 1.0 - gcRoof * 0.25;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.22, 0.3), gcWin * 0.8);
          float gcLitChance = gcStyle == 0.0 ? uLit.x : gcStyle == 1.0 ? uLit.y : gcStyle == 2.0 ? uLit.z : uLit.w;
          float gcLit = step(gcHash(vec3(floor(gcFy), floor(gcAlong / gcColW), vGcMeta.z)), gcLitChance);`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          totalEmissiveRadiance += vec3(1.0, 0.8, 0.48) * gcWin * gcLit * (0.08 + uNight * 0.95);`,
        );
    };
    const mesh = new THREE.InstancedMesh(geo, mat, MAX_BUILDINGS);
    mesh.count = 0;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0, new THREE.Color());
    geo.setAttribute('aMeta', new THREE.InstancedBufferAttribute(meta, 4));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  /** Pitched roofs on houses. */
  private makeRoofs(): THREE.InstancedMesh {
    const houses = this.city.buildings.filter((b) => b.kind === 'house' && !b.gone && b.progress === 0);
    const geo = new THREE.ConeGeometry(0.62, 0.34, 4);
    geo.rotateY(Math.PI / 4);
    geo.translate(0, 0.17, 0);
    const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial(), Math.max(1, houses.length));
    const m = new THREE.Matrix4();
    const col = new THREE.Color();
    const roofs = [0x8e3b2f, 0x5d4037, 0x6d4c41, 0x455a64, 0x9c5b3c];
    houses.forEach((b, i) => {
      m.compose(
        new THREE.Vector3(b.x + b.w / 2 - HALF, b.floors * FLOOR_H + 0.08, b.y + b.h / 2 - HALF),
        new THREE.Quaternion(),
        new THREE.Vector3(b.w, 1, b.h),
      );
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, col.setHex(roofs[hash(this.city.seed, b.id, 2) % roofs.length]));
    });
    mesh.count = houses.length;
    mesh.castShadow = true;
    return mesh;
  }

  private makeTrees(): THREE.Group {
    const spots: [number, number, number][] = [];
    for (let i = 0; i < this.city.ground.length; i++) {
      const g = this.city.ground[i];
      const [x, z] = tileCentre(i);
      const r = hash(this.city.seed, i, 3);
      // Wild trees only where the air is breathable; parks have trees anywhere (inside domes, if need be).
      const wild = !this.city.sealed && !this.alienSky;
      const count = g === Ground.Park ? 1 + (r % 3) : wild && g === Ground.Grass && !this.city.deposit[i] ? (r % 9 === 0 ? 1 : 0) : 0;
      for (let k = 0; k < count; k++) {
        const h = hash(this.city.seed, i, 4, k);
        spots.push([x + ((h & 255) / 255 - 0.5) * 0.7, z + (((h >>> 8) & 255) / 255 - 0.5) * 0.7, (h >>> 16) & 255]);
      }
    }
    const group = new THREE.Group();
    const crown = new THREE.IcosahedronGeometry(0.26, 0);
    crown.translate(0, 0.42, 0);
    const trunk = new THREE.CylinderGeometry(0.035, 0.05, 0.22, 5);
    trunk.translate(0, 0.11, 0);
    const crowns = new THREE.InstancedMesh(crown, new THREE.MeshLambertMaterial({ flatShading: true }), Math.max(1, spots.length));
    const trunks = new THREE.InstancedMesh(trunk, new THREE.MeshLambertMaterial({ color: 0x5b3a24 }), Math.max(1, spots.length));
    const m = new THREE.Matrix4();
    const col = new THREE.Color();
    spots.forEach(([x, z, r], i) => {
      const s = 0.8 + (r % 50) / 100;
      m.compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), r), new THREE.Vector3(s, s, s));
      crowns.setMatrixAt(i, m);
      trunks.setMatrixAt(i, m);
      crowns.setColorAt(i, col.setRGB(0.18 + (r % 7) * 0.02, 0.42 + (r % 11) * 0.015, 0.16));
    });
    crowns.count = trunks.count = spots.length;
    crowns.castShadow = true;
    group.add(crowns, trunks);
    return group;
  }

  private makeLamps(): THREE.Points {
    const pos: number[] = [];
    for (let i = 0; i < this.city.ground.length; i++) {
      if (this.city.ground[i] !== Ground.Road) continue;
      if (hash(this.city.seed, i, 5) % 2) continue;
      const [x, z] = tileCentre(i);
      const side = hash(this.city.seed, i, 6) % 2 ? 0.46 : -0.46;
      pos.push(x + side, 0.55, z + side);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    return new THREE.Points(
      g,
      new THREE.PointsMaterial({ color: 0xffc070, map: softDot(), size: 0.9, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }),
    );
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.fitCache.clear();
  }

  /** Lighting from the hour of the day (0..24, fractional). */
  setTime(hour: number): void {
    const a = ((hour - 6) / 12) * Math.PI;
    const dir = new THREE.Vector3(Math.cos(a), Math.sin(a), 0.45).normalize();
    const day = THREE.MathUtils.smoothstep(dir.y, -0.08, 0.25);
    const dusk = Math.max(0, 1 - Math.abs(dir.y) / 0.3);
    const night = 1 - day;
    if (dir.y > -0.05) {
      // Shadows come from a sun kept at least ~25 degrees up, so dawn and dusk
      // shadows don't stretch across the whole city.
      const shadowDir = dir.clone();
      shadowDir.y = Math.max(shadowDir.y, 0.45);
      this.sun.position.copy(shadowDir.normalize()).multiplyScalar(80);
      this.sun.intensity = 2.6 * day;
      this.sun.color.setRGB(1, 0.86 + 0.14 * (1 - dusk), 0.7 + 0.3 * (1 - dusk));
    } else {
      // Moonlight.
      this.sun.position.set(-30, 70, -20);
      this.sun.intensity = 0.18;
      this.sun.color.setRGB(0.6, 0.7, 1);
    }
    this.hemi.intensity = 0.07 + 0.93 * day;
    const sky = new THREE.Color(0x0a1022).lerp(new THREE.Color(this.alienSky ?? 0x8ec5ff), day);
    sky.lerp(new THREE.Color(0xf09060), dusk * 0.45);
    this.scene.background = sky;
    (this.scene.fog as THREE.Fog).color.copy(sky);
    this.uniforms.uNight.value = night;
    // Share of lit windows: homes in the evening, offices in the day and early evening.
    const evening = hour >= 17 && hour < 23.5 ? 0.6 : hour >= 23.5 || hour < 5.5 ? 0.12 : hour < 8 ? 0.35 : 0.08;
    const office = hour >= 7.5 && hour < 18.5 ? 0.7 : hour >= 18.5 && hour < 21 ? 0.3 : 0.05;
    const shop = hour >= 8 && hour < 21 ? 0.9 : 0.12;
    this.uniforms.uLit.value.set(evening, office, shop, hour >= 6 && hour < 22 ? 0.9 : 0.4);
    (this.lamps.material as THREE.PointsMaterial).opacity = night;
    (this.headlights.material as THREE.PointsMaterial).opacity = night;
    (this.taillights.material as THREE.PointsMaterial).opacity = night * 0.9;
  }

  /** Puts every traveller on screen; `alpha` is the share of a tick since the last step. */
  updateMovers(traffic: Traffic, alpha: number, tickFloat: number): void {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const col = new THREE.Color();
    const head = this.headlights.geometry.getAttribute('position') as THREE.BufferAttribute;
    const tail = this.taillights.geometry.getAttribute('position') as THREE.BufferAttribute;
    let nc = 0;
    let nw = 0;
    for (const v of traffic.travellers) {
      const end = (v.path.length - 1) * STEP;
      const p = Math.min(end - 1, v.pos + v.speed * alpha);
      const seg = Math.floor(p / STEP);
      const f = (p - seg * STEP) / STEP;
      const [ax, az] = tileCentre(v.path[seg]);
      const [bx, bz] = tileCentre(v.path[seg + 1]);
      const dx = bx - ax;
      const dz = bz - az;
      const lane = v.car ? 0.2 : 0.43;
      const x = ax + dx * f - dz * lane;
      const z = az + dz * f + dx * lane;
      q.setFromAxisAngle(up, Math.atan2(-dz, dx));
      if (v.car) {
        if (nc >= MAX_MOVERS) continue;
        const truck = v.kind === 'truck' || v.kind === 'cargo';
        m.compose(new THREE.Vector3(x, 0.02, z), q, new THREE.Vector3(truck ? 0.5 : 0.32, truck ? 0.2 : 0.13, 0.17));
        this.cars.setMatrixAt(nc, m);
        // Cargo trucks wear the colour of what they carry.
        const paint = v.cargo ? GOOD_INFO[v.cargo].colour : truck ? (v.look % 2 ? 0xf5f5f5 : 0xe08a2a) : CAR_COLOURS[v.look % CAR_COLOURS.length];
        this.cars.setColorAt(nc, col.setHex(paint));
        const hl = truck ? 0.26 : 0.17;
        head.setXYZ(nc, x + dx * hl, 0.1, z + dz * hl);
        tail.setXYZ(nc, x - dx * hl, 0.1, z - dz * hl);
        nc++;
      } else {
        if (nw >= MAX_MOVERS) continue;
        // A little bob as they walk.
        const bob = Math.abs(Math.sin((p / STEP) * Math.PI * 6)) * 0.02;
        m.compose(new THREE.Vector3(x, bob, z), q, new THREE.Vector3(1, 1, 1));
        this.walkers.setMatrixAt(nw, m);
        this.walkers.setColorAt(nw, col.setHex(WALKER_COLOURS[v.look % WALKER_COLOURS.length]));
        nw++;
      }
    }
    this.cars.count = nc;
    this.walkers.count = nw;
    this.cars.instanceMatrix.needsUpdate = true;
    this.walkers.instanceMatrix.needsUpdate = true;
    if (this.cars.instanceColor) this.cars.instanceColor.needsUpdate = true;
    if (this.walkers.instanceColor) this.walkers.instanceColor.needsUpdate = true;
    head.needsUpdate = tail.needsUpdate = true;
    this.headlights.geometry.setDrawRange(0, nc);
    this.taillights.geometry.setDrawRange(0, nc);

    // Smoke puffs rise, swell and drift from every chimney.
    let k = 0;
    const none = new THREE.Quaternion();
    this.chimneys.forEach(([cx, cy, cz], i) => {
      for (let j = 0; j < 5; j++) {
        const t = (tickFloat / 80 + j / 5 + (i % 7) / 7) % 1;
        const r = 0.1 + t * 0.38;
        m.compose(new THREE.Vector3(cx + t * 1.4, cy + t * 2.4, cz - t * 0.6), none, new THREE.Vector3(r, r * 0.8, r));
        this.smoke.setMatrixAt(k++, m);
      }
    });
    this.smoke.count = k;
    this.smoke.instanceMatrix.needsUpdate = true;
  }

  /**
   * The city from straight above at midday, as an image for the planet view,
   * so the city seen from orbit is the same city you land in. Open land fades
   * out beyond the built-up area so the planet's own ground shows round it.
   */
  snapshot(renderer: THREE.WebGLRenderer, size = 2048): HTMLCanvasElement {
    const cam = new THREE.OrthographicCamera(-HALF, HALF, HALF, -HALF, 1, 300);
    cam.position.set(0, 150, 0);
    cam.up.set(0, 0, -1);
    cam.lookAt(0, 0, 0);
    const rt = new THREE.WebGLRenderTarget(size, size, { samples: 4 });
    rt.texture.colorSpace = THREE.SRGBColorSpace;
    this.setTime(12.5);
    const fog = this.scene.fog;
    this.scene.fog = null;
    this.smoke.visible = false;
    renderer.setRenderTarget(rt);
    renderer.render(this.scene, cam);
    const pixels = new Uint8Array(size * size * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, size, size, pixels);
    renderer.setRenderTarget(null);
    rt.dispose();
    this.scene.fog = fog;
    this.smoke.visible = true;

    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d')!;
    const img = g.createImageData(size, size);
    const [cx, cy] = tileCentre(this.city.centre);
    const inner = this.city.radius + 2;
    const outer = this.city.radius + 7;
    for (let y = 0; y < size; y++) {
      // GL rows run bottom-up.
      const src = (size - 1 - y) * size * 4;
      const wz = (y / size) * CITY_SIZE - HALF;
      for (let x = 0; x < size; x++) {
        const wx = (x / size) * CITY_SIZE - HALF;
        const d = Math.hypot(wx - cx, wz - cy);
        const a = Math.max(0, Math.min(1, (outer - d) / (outer - inner)));
        const k = y * size * 4 + x * 4;
        img.data[k] = pixels[src + x * 4];
        img.data[k + 1] = pixels[src + x * 4 + 1];
        img.data[k + 2] = pixels[src + x * 4 + 2];
        img.data[k + 3] = a * 255;
      }
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  // --- Camera ------------------------------------------------------------

  private place(): void {
    const p = this.pitch * DEG;
    const y = this.yaw * DEG;
    this.camera.position.set(
      this.target.x + Math.sin(y) * Math.cos(p) * this.dist,
      this.target.y + Math.sin(p) * this.dist,
      this.target.z + Math.cos(y) * Math.cos(p) * this.dist,
    );
    this.camera.up.set(0, 1, 0);
    if (this.pitch > 88.5) this.camera.up.set(-Math.sin(y), 0, -Math.cos(y));
    this.camera.lookAt(this.target);
    this.camera.near = Math.max(0.1, this.dist * 0.02);
    this.camera.far = this.dist * 6 + 200;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    (this.scene.fog as THREE.Fog).near = this.dist * 1.2;
    (this.scene.fog as THREE.Fog).far = this.dist * 4 + 80;
  }

  /** How the whole city sits on screen (ground corners). */
  framing(): ReturnType<typeof frame> {
    this.place();
    const pts = [
      [-HALF, -HALF],
      [HALF, -HALF],
      [-HALF, HALF],
      [HALF, HALF],
    ].map(([x, z]) => {
      const p = new THREE.Vector3(x, 0, z).project(this.camera);
      return { x: ((p.x + 1) / 2) * this.width, y: ((1 - p.y) / 2) * this.height };
    });
    return frame(pts, this.width, this.height);
  }

  /** The distance at which the centred city fills CITY_FILL at the current angle. */
  fitDistance(): number {
    const key = `${this.pitch.toFixed(2)}:${this.yaw.toFixed(2)}`;
    const hit = this.fitCache.get(key);
    if (hit !== undefined) return hit;
    const saved = [this.target.clone(), this.dist] as const;
    this.target.set(0, 0, 0);
    let lo = 5;
    let hi = 800;
    for (let i = 0; i < 40; i++) {
      this.dist = (lo + hi) / 2;
      if (this.framing().fill > CITY_FILL) lo = this.dist;
      else hi = this.dist;
    }
    const d = (lo + hi) / 2;
    this.target.copy(saved[0]);
    this.dist = saved[1];
    this.fitCache.set(key, d);
    return d;
  }

  /** How close arrival brings the camera, as a share of the whole-map view (small colonies sit closer). */
  arrival = 1;

  /** Arrive from above: straight down, then tilt to a city view. */
  enter(now: number, animate: boolean): void {
    this.target.set(0, 0, 0);
    this.yaw = 0;
    this.pitch = animate ? MAX_PITCH : VIEW_PITCH;
    this.dist = this.fitDistance() * this.arrival;
    this.tilt = animate ? { start: now, ms: 1300 } : null;
    this.place();
  }

  update(now: number): void {
    if (this.tilt) {
      const t = Math.min(1, (now - this.tilt.start) / this.tilt.ms);
      const e = 1 - Math.pow(1 - t, 3);
      this.pitch = MAX_PITCH + (VIEW_PITCH - MAX_PITCH) * e;
      this.dist = this.fitDistance() * this.arrival;
      if (t >= 1) this.tilt = null;
    }
    this.place();
  }

  /** Wheel zoom. Returns true when the player zooms out past the whole city. */
  zoom(steps: number, ndcX: number, ndcY: number): boolean {
    this.tilt = null;
    const max = this.fitDistance();
    if (steps > 0 && this.dist >= max * 0.999) return true;
    const old = this.dist;
    const next = Math.max(MIN_DIST, Math.min(max, old * Math.pow(1.12, steps)));
    if (next < old) {
      const hit = this.groundAt(ndcX, ndcY);
      if (hit) this.target.lerp(hit, 1 - next / old);
    } else if (next > old && max > old) {
      // Ease back to the centre so the widest view frames the whole city.
      this.target.multiplyScalar(1 - (next - old) / (max - old));
    }
    this.dist = next;
    this.clampTarget();
    this.place();
    return false;
  }

  pan(dx: number, dy: number): void {
    this.tilt = null;
    const wpp = (2 * this.dist * Math.tan((FOV * DEG) / 2)) / this.height;
    const y = this.yaw * DEG;
    const right = new THREE.Vector3(Math.cos(y), 0, -Math.sin(y));
    const forward = new THREE.Vector3(-Math.sin(y), 0, -Math.cos(y));
    this.target.addScaledVector(right, -dx * wpp);
    this.target.addScaledVector(forward, (dy * wpp) / Math.max(0.3, Math.sin(this.pitch * DEG)));
    this.clampTarget();
    this.place();
  }

  rotate(dx: number, dy: number): void {
    this.tilt = null;
    this.yaw -= dx * 0.3;
    this.pitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, this.pitch + dy * 0.25));
    this.dist = Math.min(this.dist, this.fitDistance());
    this.place();
  }

  private clampTarget(): void {
    this.target.x = Math.max(-HALF, Math.min(HALF, this.target.x));
    this.target.z = Math.max(-HALF, Math.min(HALF, this.target.z));
    this.target.y = 0;
  }

  private groundAt(ndcX: number, ndcY: number): THREE.Vector3 | null {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
  }

  /** The building under a screen point, if any. */
  buildingAt(ndcX: number, ndcY: number): Building | null {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const hits = ray.intersectObject(this.buildings, false);
    const id = hits[0]?.instanceId;
    return id === undefined ? null : this.city.buildings[id];
  }
}

export interface BuildingReport {
  occupants: number;
  staff: number;
  mood: number | null;
  shortOf: string[];
  /** Industry: what one cycle makes, and how far along it is. */
  makes?: Partial<Record<Good, number>>;
  progress?: number;
}

export function describeBuilding(b: Building, r?: BuildingReport): string {
  const t = CATALOG[b.kind];
  const parts = [t.label];
  if (!t.open) parts.push(`${b.floors} floor${b.floors > 1 ? 's' : ''}`);
  if (b.progress > 0) {
    parts.push(`under construction, ${Math.round(100 - (b.progress * 100) / t.buildTicks)}%`);
    return parts.join(' · ');
  }
  if (b.residents) parts.push(r ? `${r.occupants}/${b.residents} residents` : `${b.residents} residents`);
  if (b.jobs) parts.push(r ? `${r.staff}/${b.jobs} staff` : `${b.jobs} jobs`);
  let text = parts.join(' · ');
  if (r && r.mood !== null) text += `\n${r.mood}% happy${r.shortOf.length ? ` · short of ${r.shortOf.join(', ')}` : ''}`;
  if (t.deposit) text += `\n${b.yield} ${t.deposit === 'fertile' ? 'fertile' : t.deposit === 'rare' ? 'rare' : 'ore'} tile${b.yield === 1 ? '' : 's'}`;
  if (b.kind === 'pump') text += b.yield > 1 ? '\nBeside water: pumps three times as much' : '\nWell: away from water';
  if (r?.makes) {
    const made = Object.entries(r.makes)
      .map(([g, n]) => `${n} ${GOOD_INFO[g as Good].label.toLowerCase()}`)
      .join(', ');
    const recipe = t.recipe!;
    const needs = Object.entries(recipe.input)
      .map(([g, n]) => `${n} ${GOOD_INFO[g as Good].label.toLowerCase()}`)
      .join(', ');
    text += `\nMakes ${made}${needs ? ` from ${needs}` : ''}`;
    if (b.waiting === 'workers') text += ' · no workers';
    else if (b.waiting) text += ` · waiting for ${GOOD_INFO[b.waiting].label.toLowerCase()}`;
    else text += ` · ${r.progress ?? 0}% through`;
  }
  if (t.depot) text += '\nDepot: goods delivered here go into store';
  return text;
}
