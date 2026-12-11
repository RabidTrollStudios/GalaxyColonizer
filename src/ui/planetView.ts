import * as THREE from 'three';
import type { World } from '../sim/world';
import { colLongitude, rowLatitude } from '../sim/planet';
import { Rng, hash } from '../sim/rng';
import { paintCityGround, paintCityLights, paintClouds, paintSurface, WHOLE_PLANET, type Area } from './art';
import { EXIT_FILL, JUMP_FILL, frame, shouldJumpIn, type Framing } from './framing';

const DEG = Math.PI / 180;
const FOV = 40;
/** The city's side on the planet, in degrees of latitude. */
export const CITY_DEG = 3;
/** The sharper close-up region painted round the city. */
const REGION_DEG = 24;
const MIN_ALT = 0.04;
/** Highest the camera goes before handing over to the system view (see maxAlt). */
const MAX_ALT = 6;

/** Unit vector for a latitude/longitude, matching Three's sphere UVs. */
export function latLonToVec(lat: number, lon: number, r = 1): THREE.Vector3 {
  const phi = (lon + 180) * DEG;
  const theta = (90 - lat) * DEG;
  return new THREE.Vector3(-Math.cos(phi) * Math.sin(theta) * r, Math.cos(theta) * r, Math.sin(phi) * Math.sin(theta) * r);
}

export function vecToLatLon(v: THREE.Vector3): [number, number] {
  const n = v.clone().normalize();
  const lat = 90 - Math.acos(Math.max(-1, Math.min(1, n.y))) / DEG;
  let lon = Math.atan2(n.z, -n.x) / DEG - 180;
  if (lon < -180) lon += 360;
  return [lat, lon];
}

function wrapDeg(d: number): number {
  return ((((d + 180) % 360) + 360) % 360) - 180;
}

const SURFACE_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vWorld;
void main() {
  vUv = uv;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  vNormal = normalize(w.xyz);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const SURFACE_FRAG = /* glsl */ `
uniform sampler2D dayMap;
uniform sampler2D nightMap;
uniform float hasNight;
uniform float opacity;
uniform vec3 sunDir;
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vWorld;
void main() {
  vec4 day = texture2D(dayMap, vUv);
  float l = dot(vNormal, sunDir);
  float lit = smoothstep(-0.08, 0.35, l);
  vec3 col = day.rgb * (0.035 + 0.965 * lit * (0.55 + 0.45 * max(l, 0.0)));
  // Warm the terminator a little.
  col += day.rgb * vec3(0.25, 0.08, 0.0) * smoothstep(0.2, 0.0, abs(l)) * 0.6;
  // Sun glint on water.
  float water = step(day.r + 0.08, day.b);
  vec3 viewDir = normalize(cameraPosition - vWorld);
  float spec = pow(max(dot(reflect(-sunDir, vNormal), viewDir), 0.0), 180.0);
  col += vec3(1.0, 0.92, 0.8) * spec * water * 0.3 * lit;
  // Atmosphere rim on the lit side.
  float rim = pow(1.0 - max(dot(vNormal, viewDir), 0.0), 3.0);
  col += vec3(0.25, 0.5, 1.0) * rim * 0.5 * smoothstep(-0.2, 0.4, l);
  if (hasNight > 0.5) {
    vec3 lights = texture2D(nightMap, vUv).rgb;
    col += lights * (1.0 - smoothstep(-0.12, 0.15, l)) * 1.4;
  }
  gl_FragColor = vec4(col, day.a * opacity);
}`;

function surfaceMaterial(day: THREE.Texture, night: THREE.Texture | null, transparent: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      dayMap: { value: day },
      nightMap: { value: night ?? day },
      hasNight: { value: night ? 1 : 0 },
      opacity: { value: 1 },
      sunDir: { value: new THREE.Vector3(1, 0, 0) },
    },
    vertexShader: SURFACE_VERT,
    fragmentShader: SURFACE_FRAG,
    transparent,
    depthWrite: !transparent,
  });
}

/** A curved square patch lying on the sphere, centred on a point. */
function patchGeometry(lat: number, lon: number, spanDeg: number, radius: number, segs = 24): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const lonSpan = spanDeg / Math.cos(lat * DEG);
  for (let j = 0; j <= segs; j++) {
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const v = j / segs;
      const p = latLonToVec(lat + (0.5 - v) * spanDeg, lon + (u - 0.5) * lonSpan, radius);
      pos.push(p.x, p.y, p.z);
      uv.push(u, 1 - v);
    }
  }
  for (let j = 0; j < segs; j++) {
    for (let i = 0; i < segs; i++) {
      const a = j * (segs + 1) + i;
      const b = a + 1;
      const c = a + segs + 1;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

function areaAround(lat: number, lon: number, spanDeg: number): Area {
  const lonSpan = spanDeg / Math.cos(lat * DEG);
  return { lon0: lon - lonSpan / 2, lon1: lon + lonSpan / 2, lat0: lat + spanDeg / 2, lat1: lat - spanDeg / 2 };
}

function texture(c: HTMLCanvasElement, renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}

export class PlanetView {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.01, 200);
  readonly cityLat: number;
  readonly cityLon: number;
  lat: number;
  lon: number;
  alt = 2.4;
  private materials: THREE.ShaderMaterial[] = [];
  private cityMat!: THREE.ShaderMaterial;
  private renderer!: THREE.WebGLRenderer;
  private clouds: THREE.Mesh;
  private cloudMat: THREE.MeshLambertMaterial;
  private sun = new THREE.DirectionalLight(0xffffff, 2.2);
  private cityCorners: THREE.Vector3[];
  private flight: { from: [number, number, number]; to: [number, number, number]; start: number; ms: number } | null = null;
  private width = 1;
  private height = 1;

  constructor(world: World, renderer: THREE.WebGLRenderer, cityFromAbove?: HTMLCanvasElement) {
    this.cityLat = rowLatitude(world.site.y) / 100;
    this.cityLon = colLongitude(world.site.x) / 100;
    // Open looking at the home city's side of the world, from the morning sun's side.
    this.lat = Math.max(-60, Math.min(60, this.cityLat - 8));
    this.lon = wrapDeg(this.cityLon + 40);

    const planet = world.planet;
    const globe = new THREE.Mesh(
      new THREE.SphereGeometry(1, 128, 64),
      surfaceMaterial(texture(paintSurface(planet, WHOLE_PLANET, 2048, 1024, 4), renderer), null, false),
    );
    this.scene.add(globe);
    this.materials.push(globe.material as THREE.ShaderMaterial);

    // Close-up region round the city, sharper, fading into the globe.
    const region = new THREE.Mesh(
      patchGeometry(this.cityLat, this.cityLon, REGION_DEG, 1.0002, 48),
      surfaceMaterial(texture(paintSurface(planet, areaAround(this.cityLat, this.cityLon, REGION_DEG), 1024, 1024, 7, 0.18), renderer), null, true),
    );
    region.renderOrder = 1;
    this.scene.add(region);
    this.materials.push(region.material as THREE.ShaderMaterial);

    // The city itself: its streets and roofs by day, its lights by night.
    const cityMesh = new THREE.Mesh(
      patchGeometry(this.cityLat, this.cityLon, CITY_DEG, 1.0004, 16),
      surfaceMaterial(texture(cityFromAbove ?? paintCityGround(world.city, 16, 'overlay'), renderer), texture(paintCityLights(world.city, 16), renderer), true),
    );
    cityMesh.renderOrder = 2;
    this.scene.add(cityMesh);
    this.materials.push(cityMesh.material as THREE.ShaderMaterial);
    this.cityMat = cityMesh.material as THREE.ShaderMaterial;
    this.renderer = renderer;

    const lonSpan = CITY_DEG / Math.cos(this.cityLat * DEG);
    this.cityCorners = [
      [0.5, -0.5],
      [0.5, 0.5],
      [-0.5, -0.5],
      [-0.5, 0.5],
    ].map(([dl, dn]) => latLonToVec(this.cityLat + dl * CITY_DEG, this.cityLon + dn * lonSpan, 1.0004));

    this.cloudMat = new THREE.MeshLambertMaterial({ map: texture(paintClouds(world.seed), renderer), transparent: true, depthWrite: false });
    this.clouds = new THREE.Mesh(new THREE.SphereGeometry(1.008, 96, 48), this.cloudMat);
    this.clouds.renderOrder = 3;
    this.scene.add(this.clouds);

    // Atmosphere glow: a back-facing shell, brightest at the edge.
    const atmo = new THREE.Mesh(
      new THREE.SphereGeometry(1.03, 96, 48),
      new THREE.ShaderMaterial({
        uniforms: { sunDir: { value: new THREE.Vector3(1, 0, 0) } },
        vertexShader: /* glsl */ `
          varying vec3 vNormal; varying vec3 vWorld;
          void main() { vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; vNormal = normalize(w.xyz);
            gl_Position = projectionMatrix * viewMatrix * w; }`,
        fragmentShader: /* glsl */ `
          uniform vec3 sunDir; varying vec3 vNormal; varying vec3 vWorld;
          void main() {
            vec3 viewDir = normalize(cameraPosition - vWorld);
            float edge = pow(clamp(1.0 + dot(vNormal, viewDir) * 1.15, 0.0, 1.0), 2.5);
            float lit = smoothstep(-0.35, 0.5, dot(vNormal, sunDir));
            gl_FragColor = vec4(vec3(0.35, 0.6, 1.0) * edge * lit, edge * lit);
          }`,
        side: THREE.BackSide,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.scene.add(atmo);
    this.materials.push(atmo.material as THREE.ShaderMaterial);

    // Stars.
    const rng = new Rng(hash(world.seed, 77));
    const starPos: number[] = [];
    const starCol: number[] = [];
    for (let i = 0; i < 4000; i++) {
      const u = rng.next() / 4294967296;
      const v = rng.next() / 4294967296;
      const th = u * Math.PI * 2;
      const ph = Math.acos(2 * v - 1);
      const r = 80;
      starPos.push(r * Math.sin(ph) * Math.cos(th), r * Math.cos(ph), r * Math.sin(ph) * Math.sin(th));
      const warm = rng.int(3);
      const b = 0.4 + (rng.int(600) / 1000);
      starCol.push(b * (warm === 0 ? 1 : 0.8), b * 0.85, b * (warm === 2 ? 1 : 0.75));
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
    sg.setAttribute('color', new THREE.Float32BufferAttribute(starCol, 3));
    this.scene.add(new THREE.Points(sg, new THREE.PointsMaterial({ size: 1.4, sizeAttenuation: false, vertexColors: true })));

    this.scene.add(this.sun);
    this.scene.add(new THREE.AmbientLight(0x223344, 0.15));
    this.scene.background = new THREE.Color(0x02030a);
  }

  /** New pictures of the city from above, by day and by night, after it has changed. */
  setCityPictures(day: HTMLCanvasElement, night: HTMLCanvasElement): void {
    for (const [name, img] of [['dayMap', day], ['nightMap', night]] as const) {
      const old = this.cityMat.uniforms[name].value as THREE.Texture;
      this.cityMat.uniforms[name].value = texture(img, this.renderer);
      old.dispose();
    }
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  /** Sun direction and cloud drift from the time of day. */
  update(sunDir: THREE.Vector3, tickFloat: number, now: number): void {
    for (const m of this.materials) if (m.uniforms.sunDir) m.uniforms.sunDir.value.copy(sunDir);
    this.sun.position.copy(sunDir).multiplyScalar(10);
    this.clouds.rotation.y = tickFloat * 0.00002;
    // Clouds clear as you come down to the city.
    this.cloudMat.opacity = Math.max(0, Math.min(1, (this.alt - 0.25) / 0.6));
    this.clouds.visible = this.cloudMat.opacity > 0.01;

    if (this.flight) {
      const t = Math.min(1, (now - this.flight.start) / this.flight.ms);
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const [la0, lo0, al0] = this.flight.from;
      const [la1, lo1, al1] = this.flight.to;
      this.lat = la0 + (la1 - la0) * e;
      this.lon = wrapDeg(lo0 + wrapDeg(lo1 - lo0) * e);
      // Altitude eases on a log scale so the descent feels even.
      this.alt = Math.exp(Math.log(al0) + (Math.log(al1) - Math.log(al0)) * e);
      if (t >= 1) this.flight = null;
    }
    this.place();
  }

  get flying(): boolean {
    return this.flight !== null;
  }

  private place(): void {
    this.lat = Math.max(-82, Math.min(82, this.lat));
    this.alt = Math.max(MIN_ALT, Math.min(this.maxAlt(), this.alt));
    this.camera.position.copy(latLonToVec(this.lat, this.lon, 1 + this.alt));
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(0, 0, 0);
    this.camera.near = Math.max(0.002, this.alt * 0.25);
    this.camera.far = 200;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  /** How the city sits on screen right now. */
  framing(): Framing {
    this.place();
    const toCam = this.camera.position.clone();
    let behind = false;
    const pts = this.cityCorners.map((c) => {
      if (c.clone().sub(toCam).dot(c) > -0.0) behind = true; // corner faces away from the camera
      const p = c.clone().project(this.camera);
      if (p.z > 1) behind = true;
      return { x: ((p.x + 1) / 2) * this.width, y: ((1 - p.y) / 2) * this.height };
    });
    return frame(pts, this.width, this.height, behind);
  }

  wantsJump(): boolean {
    return shouldJumpIn(this.framing());
  }

  /** Altitude at which the city, centred, fills `fill` of the screen. */
  altitudeForFill(fill: number): number {
    const size = CITY_DEG * DEG;
    const tan = Math.tan((FOV * DEG) / 2);
    // Vertical span on screen is size / (2 alt tan); compare to the shorter side.
    const shorter = Math.min(this.width, this.height);
    return (size * this.height) / (2 * tan * fill * shorter);
  }

  /** Puts the camera straight above the city at the exit framing. */
  arriveFromCity(): void {
    this.flight = null;
    this.lat = this.cityLat;
    this.lon = this.cityLon;
    this.alt = this.altitudeForFill(EXIT_FILL);
    this.place();
  }

  flyToCity(now: number, ms = 1600): void {
    const target: [number, number, number] = [this.cityLat, this.cityLon, this.altitudeForFill(JUMP_FILL * 1.04)];
    this.flight = { from: [this.lat, this.lon, this.alt], to: target, start: now, ms };
  }

  /** Hovers straight over the city at the height where it fills `fill` of the screen. */
  hoverCity(fill: number): void {
    this.flight = null;
    this.lat = this.cityLat;
    this.lon = this.cityLon;
    this.alt = this.altitudeForFill(fill);
    this.place();
  }

  /** Jump straight to the end of a flight (for tests and URL moments). */
  snapToCity(): void {
    this.flight = null;
    this.lat = this.cityLat;
    this.lon = this.cityLon;
    this.alt = this.altitudeForFill(JUMP_FILL * 1.04);
    this.place();
  }

  /** Wheel zoom, pulling toward the point under the cursor when zooming in. */
  /** Altitude at which the whole planet fills `fill` of the screen's shorter side. */
  altitudeForPlanetFill(fill: number): number {
    const tan = Math.tan((FOV * DEG) / 2);
    const shorter = Math.min(this.width, this.height);
    // Vertical span of a unit sphere seen from distance d: 1/sqrt(d^2 - 1) / tan of the half view.
    const t = (fill * shorter * tan) / this.height;
    return Math.sqrt(1 + 1 / (t * t)) - 1;
  }

  /** The planet's own widest view: the whole globe at the exit framing. */
  maxAlt(): number {
    return Math.min(MAX_ALT, this.altitudeForPlanetFill(EXIT_FILL));
  }

  /** Arriving from the system view, with the planet filling `fill` of the screen. */
  arriveFromSystem(fill: number): void {
    this.flight = null;
    this.alt = this.altitudeForPlanetFill(fill);
    this.place();
  }

  /** The globe's own surface texture (the system view draws home with it). */
  get surface(): THREE.Texture {
    return this.materials[0].uniforms.dayMap.value as THREE.Texture;
  }

  /** Wheel zoom. Returns true when the player zooms out past the whole planet. */
  zoom(steps: number, ndcX: number, ndcY: number): boolean {
    this.flight = null;
    const factor = Math.pow(1.15, steps);
    const old = this.alt;
    if (steps > 0 && old >= this.maxAlt() * 0.999) return true;
    const next = Math.max(MIN_ALT, Math.min(this.maxAlt(), old * factor));
    if (next < old) {
      const hit = this.pick(ndcX, ndcY);
      if (hit) {
        const t = 1 - next / old;
        this.lat += (hit[0] - this.lat) * t;
        this.lon = wrapDeg(this.lon + wrapDeg(hit[1] - this.lon) * t);
      }
    }
    this.alt = next;
    this.place();
    return false;
  }

  drag(dx: number, dy: number): void {
    this.flight = null;
    const degPerPx = ((2 * Math.tan((FOV * DEG) / 2) * this.alt) / this.height) / DEG;
    this.lon = wrapDeg(this.lon - (dx * degPerPx) / Math.max(0.2, Math.cos(this.lat * DEG)));
    this.lat += dy * degPerPx;
    this.place();
  }

  /** Latitude/longitude under a screen point, or null if it misses. */
  pick(ndcX: number, ndcY: number): [number, number] | null {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const hit = ray.ray.intersectSphere(new THREE.Sphere(new THREE.Vector3(), 1), new THREE.Vector3());
    return hit ? vecToLatLon(hit) : null;
  }

  /** Screen position of the city's centre, or null when it is round the back. */
  cityOnScreen(): { x: number; y: number } | null {
    const c = latLonToVec(this.cityLat, this.cityLon, 1);
    const toCam = this.camera.position.clone().sub(c);
    if (toCam.dot(c) <= 0.05 * toCam.length()) return null;
    const p = c.clone().project(this.camera);
    return { x: ((p.x + 1) / 2) * this.width, y: ((1 - p.y) / 2) * this.height };
  }
}
