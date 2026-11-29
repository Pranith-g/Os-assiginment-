// 3D view of the junction (Three.js). Same interface as the 2D Renderer (update / animate /
// resize / draw / highlight / onCollision), so main.js drives it the same way.
// Car motion is not re-implemented: an off-screen 2D Renderer computes the kinematics and
// this class only places meshes where that renderer says the cars are.
//
// World mapping: geometry.js uses screen coordinates (x east, y south) in units of H.
// In Three.js x = east, z = south, y = up.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Renderer, DIR_COLORS } from './renderer.js';
import { H, CAR_L, CAR_W, QUADS, quadCenter, lightPose, rotate, sClear } from './geometry.js';
import { DIRS } from '../engine/constants.js';

const C = { cyan: 0x38e1ff, amber: 0xffb547, red: 0xff4d6d, green: 0x3cf2a0, hl: 0xf2f5ff, dim: 0x8b97b3 };
const K = { N: 0, E: 1, S: 2, W: 3 };
const WALL_H = 0.42;
const LONG_WAIT = 20;
const FAR = 13;
const SKY_TOP = 0x03050b, HORIZON = 0x111a3a;
const easeInOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const inCycleOf = (sim, vid) => !!(sim.deadlockChain && sim.deadlockChain.includes(vid));

const CAMS = {
  intro: { pos: [7.5, 8.5, -7.5], target: [0, 0, 0] },
  iso: { pos: [3.0, 3.7, 3.9], target: [0, 0, 0] },
  top: { pos: [0, 7.2, 0.01], target: [0, 0, 0] },
  street: { pos: [-0.75, 0.42, -3.4], target: [-0.3, 0.12, 0.2] },
};

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.25, 'rgba(255,255,255,0.55)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function beamTexture() {
  // soft cone that fades with distance, for headlight beams on the road
  const c = document.createElement('canvas');
  c.width = 128; c.height = 64;
  const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 128, 0);
  grd.addColorStop(0, 'rgba(255,255,255,0.9)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.beginPath(); g.moveTo(0, 26); g.lineTo(128, 0); g.lineTo(128, 64); g.lineTo(0, 38); g.closePath(); g.fill();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function skyTexture() {
  const c = document.createElement('canvas');
  c.width = 4; c.height = 256;
  const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 0, 256);
  grd.addColorStop(0, '#02030a'); grd.addColorStop(0.42, '#070c1e'); grd.addColorStop(0.5, '#131d42'); grd.addColorStop(0.56, '#0b1124'); grd.addColorStop(1, '#05070d');
  g.fillStyle = grd; g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function windowTexture() {
  // building facade at night: a grid of windows, some lit warm, some cool, most dark
  const c = document.createElement('canvas');
  c.width = 64; c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, 64, 128);
  const r = rng(99);
  for (let y = 6; y < 124; y += 9) for (let x = 5; x < 60; x += 9) {
    const v = r();
    if (v > 0.7) { g.fillStyle = v > 0.93 ? '#9fd8ff' : v > 0.82 ? '#ffd28a' : '#c98a3c'; g.globalAlpha = 0.55 + r() * 0.45; g.fillRect(x, y, 5, 5); }
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Renderer3D {
  constructor(canvas, labelsEl, { reducedMotion = false } = {}) {
    this.canvas = canvas; this.labelsEl = labelsEl;
    this.reducedMotion = reducedMotion;
    this.highlight = null; this.onCollision = null;
    this.time = 0;
    this.gl = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.gl.shadowMap.enabled = true;
    this.gl.shadowMap.type = THREE.PCFShadowMap;
    this.gl.toneMapping = THREE.ACESFilmicToneMapping;
    this.gl.toneMappingExposure = 1.05;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(SKY_TOP);
    this.scene.fog = new THREE.Fog(HORIZON, 9, 22);
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.05, 60);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 1.2; this.controls.maxDistance = 12;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.04;
    this.controls.autoRotateSpeed = 0.8;
    this.glowTex = glowTexture();
    this.beamTex = beamTexture();
    this.wheelGeo = new THREE.CylinderGeometry(0.036, 0.036, 0.03, 14); this.wheelGeo.rotateX(Math.PI / 2);
    this.hubGeo = new THREE.CylinderGeometry(0.016, 0.016, 0.006, 8); this.hubGeo.rotateX(Math.PI / 2);
    this.wheelMat = this._mat(0x0a0c12, { roughness: 0.9 });
    this.hubMat = this._mat(0x9aa6c2, { metalness: 0.8, roughness: 0.3 });
    this.beamGeo = new THREE.PlaneGeometry(0.62, 0.34);
    this.follow = null;   // vid the Follow camera is riding behind
    this.quality = 1; this._ftSum = 0; this._ftN = 0; this._lastFrame = null;
    this.hovered = null;  // vid under the pointer
    this.shake = 0;
    this._buildStatic();
    // post-processing: bloom makes lamps, signals, brake lights and lock walls glow
    this.composer = new EffectComposer(this.gl);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.5, 0.45, 0.8);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.setCamera('intro', { instant: true });
    this.reset();
  }

  /** Sweep in from high above the city to the default view (first open of the 3D view). */
  intro() { this.setCamera('intro', { instant: true }); this.setCamera('iso', { duration: this.reducedMotion ? 0 : 2.8 }); }

  // ------------------------------------------------------------------ lifecycle
  reset() {
    this.kin = new Renderer(document.createElement('canvas'), { reducedMotion: this.reducedMotion });
    this.kin.onCollision = (ev) => this.onCollision?.(ev);
    if (this.carMeshes) for (const m of this.carMeshes.values()) this._disposeCar(m);
    this.carMeshes = new Map();
    this.labels = new Map();
    this.labelsEl.replaceChildren();
    for (let q = 0; q < 4; q++) this._label(`q${q}`, 'q');
    this._clearArrows();
    if (this.flashes) for (const f of this.flashes.values()) this.scene.remove(f);
    this.flashes = new Map();
    if (this.waves) for (const w of this.waves) this.scene.remove(w.ring);
    this.waves = [];
    this.hovered = null;
    this.shake = 0;
  }

  setCamera(name, { instant = false, duration = 1.4, vid = null } = {}) {
    if (name === 'spin') { this.controls.autoRotate = !this.controls.autoRotate; return this.controls.autoRotate; }
    if (name === 'follow') { this.followOn = true; this.follow = vid; this.followLocked = !!vid; this.controls.enabled = false; this.tween = null; return true; }
    this.followOn = false; this.follow = null; this.followLocked = false; this.controls.enabled = true;
    const c = CAMS[name];
    const toPos = new THREE.Vector3(...c.pos), toT = new THREE.Vector3(...c.target);
    if (instant || this.reducedMotion || duration <= 0) {
      this.tween = null;
      this.camera.position.copy(toPos); this.controls.target.copy(toT); this.controls.update();
      return true;
    }
    // interpolate in spherical coordinates around the target, so the camera swings in an arc
    const sphere = (pos, t) => new THREE.Spherical().setFromVector3(pos.clone().sub(t));
    this.tween = { t: 0, dur: duration, fromT: this.controls.target.clone(), toT,
      from: sphere(this.camera.position, this.controls.target), to: sphere(toPos, toT) };
    // take the short way round
    const dth = this.tween.to.theta - this.tween.from.theta;
    if (dth > Math.PI) this.tween.from.theta += 2 * Math.PI; else if (dth < -Math.PI) this.tween.from.theta -= 2 * Math.PI;
    this.controls.enabled = false;
    return true;
  }

  _stepTween(dt) {
    const tw = this.tween;
    tw.t = Math.min(1, tw.t + dt / tw.dur);
    const k = easeInOut(tw.t);
    const sp = new THREE.Spherical(
      THREE.MathUtils.lerp(tw.from.radius, tw.to.radius, k),
      THREE.MathUtils.lerp(tw.from.phi, tw.to.phi, k),
      THREE.MathUtils.lerp(tw.from.theta, tw.to.theta, k));
    const target = tw.fromT.clone().lerp(tw.toT, k);
    this.controls.target.copy(target);
    this.camera.position.setFromSpherical(sp).add(target);
    this.camera.lookAt(target);
    if (tw.t >= 1) { this.tween = null; this.controls.enabled = true; this.controls.update(); }
  }

  /** Vehicle id under a screen point (client coordinates), or null. */
  pick(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.ray = this.ray || new THREE.Raycaster();
    this.ray.setFromCamera(ndc, this.camera);
    const targets = [...this.carMeshes.values()].map((m) => m.hit);
    const hit = this.ray.intersectObjects(targets, false)[0];
    return hit ? hit.object.userData.vid : null;
  }

  resize() {
    // layout size (clientWidth), not getBoundingClientRect: the full-screen animation scales
    // the canvas with a CSS transform, and that must not reallocate the GPU buffers each frame
    const w = Math.max(50, this.canvas.clientWidth), h = Math.max(50, this.canvas.clientHeight);
    // pixel ratio: at most 1.5 (bloom + shadows at 2x cost too much on laptops), lowered further
    // by the adaptive quality step in draw() when frames get slow
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5) * this.quality;
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    this.w = w; this.h = h; this.dpr = dpr;
    this.gl.setPixelRatio(dpr);
    this.gl.setSize(w, h, false);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    // keep the whole junction in frame on narrow (portrait) canvases
    this.camera.fov = w < h ? 58 : 42;
    this.camera.updateProjectionMatrix();
  }

  animate(realDt) { this.time += realDt; this.realDt = realDt; this.kin.animate(realDt); }

  /** Adaptive resolution: watch real frame times and trade pixels for smoothness. */
  _adaptQuality() {
    const now = performance.now();
    if (this._lastFrame != null) {
      const ft = now - this._lastFrame;
      if (ft < 250) { this._ftSum += ft; this._ftN++; }   // ignore tab switches
    }
    this._lastFrame = now;
    if (this._ftN < 45) return;
    const avg = this._ftSum / this._ftN;
    this._ftSum = 0; this._ftN = 0;
    let q = this.quality;
    if (avg > 26) q = Math.max(0.55, q - 0.15);           // under ~38 fps: drop resolution
    else if (avg < 17 && q < 1) q = Math.min(1, q + 0.1); // comfortably 60 fps: raise it back
    if (q !== this.quality) { this.quality = q; this.resize(); }
  }
  update(sim, t, dt) { this.kin.update(sim, t, dt); }

  // ------------------------------------------------------------------ static scene
  _mat(color, opts = {}) { return new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.05, ...opts }); }

  /** A flat rectangle given in canonical-N screen coords, rotated to arm k. */
  _canonRect(k, x, y, w, h, mat, lift = 0.003, height = 0) {
    const [cx, cz] = rotate(x + w / 2, y + h / 2, k);
    const odd = k % 2 === 1;
    const geo = height > 0 ? new THREE.BoxGeometry(odd ? h : w, height, odd ? w : h) : new THREE.PlaneGeometry(odd ? h : w, odd ? w : h);
    const m = new THREE.Mesh(geo, mat);
    if (height > 0) { m.position.set(cx, lift + height / 2, cz); m.castShadow = true; m.receiveShadow = true; }
    else { m.rotation.x = -Math.PI / 2; m.position.set(cx, lift, cz); m.receiveShadow = true; }
    this.scene.add(m);
    return m;
  }

  _buildStatic() {
    const S = this.scene;
    S.add(new THREE.HemisphereLight(0x9db8ff, 0x0a0f1c, 0.55));
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.9);
    sun.position.set(-4, 9, -3);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -4.5, right: 4.5, top: 4.5, bottom: -4.5, near: 1, far: 25 });
    sun.shadow.bias = -0.0008;
    S.add(sun);

    // sky dome with a faint horizon glow, and stars
    const sky = new THREE.Mesh(new THREE.SphereGeometry(40, 32, 16), new THREE.MeshBasicMaterial({ map: skyTexture(), side: THREE.BackSide, fog: false, depthWrite: false }));
    S.add(sky);
    const starPos = [];
    const sr = rng(4242);
    for (let i = 0; i < 900; i++) {
      const th = sr() * Math.PI * 2, ph = Math.acos(0.08 + sr() * 0.92);
      starPos.push(36 * Math.sin(ph) * Math.cos(th), 36 * Math.cos(ph), 36 * Math.sin(ph) * Math.sin(th));
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
    this.stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xcfe0ff, size: 0.09, sizeAttenuation: true, fog: false, transparent: true, opacity: 0.85, depthWrite: false }));
    S.add(this.stars);

    // asphalt everywhere, blocks raised on top
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), this._mat(0x0b1222));
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; S.add(ground);

    // city blocks (sidewalk slabs) + instanced buildings
    const slab = this._mat(0x18213a);
    const rand = rng(12345);
    const bGeo = new THREE.BoxGeometry(1, 1, 1);
    bGeo.translate(0, 0.5, 0);
    const facade = this._mat(0xffffff, { roughness: 0.75, emissive: 0xffffff, emissiveMap: windowTexture(), emissiveIntensity: 0.9 });
    const roof = this._mat(0xffffff, { roughness: 0.9 });
    const bMat = [facade, facade, roof, roof, facade, facade];   // box faces: +x -x +y -y +z -z
    const cells = [];
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const x0 = H + 0.3, w = FAR - x0;
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.05, w), slab);
      m.position.set(sx * (x0 + w / 2), 0.025, sz * (x0 + w / 2));
      m.receiveShadow = true; S.add(m);
      for (let i = 0; i < 9; i++) for (let j = 0; j < 9; j++) {
        const cx = x0 + 0.2 + i * 0.95 + 0.36, cz = x0 + 0.2 + j * 0.95 + 0.36;
        if (Math.hypot(cx, cz) > 9.5) continue;
        const near = Math.min(cx, cz) < 2.2;
        const h = near ? 0.15 + rand() * 0.35 : 0.3 + rand() * 1.4;
        cells.push({ x: sx * cx, z: sz * cz, h, s: 0.6 + rand() * 0.1, tint: rand() });
      }
    }
    const inst = new THREE.InstancedMesh(bGeo, bMat, cells.length);
    const mtx = new THREE.Matrix4(), col = new THREE.Color();
    cells.forEach((c, i) => {
      mtx.compose(new THREE.Vector3(c.x, 0.05, c.z), new THREE.Quaternion(), new THREE.Vector3(c.s, c.h, c.s));
      inst.setMatrixAt(i, mtx);
      inst.setColorAt(i, col.setHSL(0.63, 0.3, 0.045 + c.tint * 0.035));
    });
    inst.castShadow = true; inst.receiveShadow = true;
    S.add(inst);

    // per-arm markings: median, lane divider, edge line, crosswalk, stop line, arrow
    const median = this._mat(0x111a2e);
    const yellow = new THREE.MeshBasicMaterial({ color: 0xc9a14a });
    const white = new THREE.MeshBasicMaterial({ color: 0xdfe6f5 });
    const faint = new THREE.MeshBasicMaterial({ color: 0x3a4766 });
    for (const d of DIRS) {
      const k = K[d];
      this._canonRect(k, 0.1, -FAR, H - 0.2, FAR - H - 0.12, median, 0, 0.04);
      for (const off of [-0.53, -0.49]) this._canonRect(k, off, -FAR, 0.02, FAR - H - 0.3, yellow, 0.004);
      for (let y = -FAR; y < -H - 0.1; y += 0.26) this._canonRect(k, -H + 0.02, y, 0.02, 0.13, faint, 0.004);
      for (let x = -H + 0.06; x < -0.02; x += 0.13) this._canonRect(k, x, -H - 0.29, 0.07, 0.18, faint, 0.004);
      this._canonRect(k, -H + 0.02, -H - 0.085, 0.46, 0.03, white, 0.005);
    }
    // junction box and the dividing cross
    const box = new THREE.Mesh(new THREE.PlaneGeometry(2 * H, 2 * H), this._mat(0x0d1428));
    box.rotation.x = -Math.PI / 2; box.position.y = 0.002; box.receiveShadow = true; S.add(box);

    // quadrant semaphores: floor tile + translucent "lock wall" that rises while held
    this.quads = QUADS.map(([x, y, w, h], q) => {
      const cx = x + w / 2, cz = y + h / 2, s = w - 0.08;
      const tileMat = new THREE.MeshStandardMaterial({ color: C.green, emissive: C.green, emissiveIntensity: 0.25, transparent: true, opacity: 0.35, roughness: 0.6 });
      const tile = new THREE.Mesh(new THREE.PlaneGeometry(s, s), tileMat);
      tile.rotation.x = -Math.PI / 2; tile.position.set(cx, 0.006, cz); S.add(tile);
      const wallMat = new THREE.MeshStandardMaterial({ color: C.amber, emissive: C.amber, emissiveIntensity: 0.4, transparent: true, opacity: 0.14, depthWrite: false, side: THREE.DoubleSide });
      const wallGeo = new THREE.BoxGeometry(s, 1, s); wallGeo.translate(0, 0.5, 0);
      const wall = new THREE.Mesh(wallGeo, wallMat);
      wall.position.set(cx, 0.006, cz); wall.scale.y = 0.001; wall.renderOrder = 2;
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(wallGeo), new THREE.LineBasicMaterial({ color: C.amber, transparent: true, opacity: 0.8 }));
      wall.add(edges);
      S.add(wall);
      const border = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(s, s)), new THREE.LineDashedMaterial({ color: C.green, dashSize: 0.06, gapSize: 0.05, transparent: true, opacity: 0.6 }));
      border.rotation.x = -Math.PI / 2; border.position.set(cx, 0.008, cz); border.computeLineDistances(); S.add(border);
      return { q, tile, tileMat, wall, wallMat, edges, border, h: 0.001 };
    });
    const crit = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(2 * H + 0.04, 0.6, 2 * H + 0.04)), new THREE.LineBasicMaterial({ color: C.hl, transparent: true, opacity: 0 }));
    crit.position.y = 0.3; S.add(crit); this.critical = crit;

    // street lamps along the sidewalks, with a warm pool of light on the road
    const lampPole = this._mat(0x1b2438, { metalness: 0.5, roughness: 0.5 });
    const poolMat = new THREE.MeshBasicMaterial({ color: 0xffd28a, map: this.glowTex, transparent: true, opacity: 0.16, depthWrite: false, blending: THREE.AdditiveBlending });
    this.lampGlows = [];
    for (const d of DIRS) {
      for (const dist of [2.2, 3.9, 5.6]) {
        for (const side of [-1, 1]) {
          const [x, z] = rotate(side * (H + 0.16), -dist, K[d]);
          const [ax, az] = rotate(-side * 0.22, 0, K[d]);
          const post = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.016, 0.7, 8), lampPole);
          post.position.set(x, 0.35, z); post.castShadow = true; S.add(post);
          const arm = new THREE.Mesh(new THREE.BoxGeometry(Math.abs(ax) + 0.01, 0.012, Math.abs(az) + 0.01), lampPole);
          arm.position.set(x + ax / 2, 0.7, z + az / 2); S.add(arm);
          const bulb = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: 0xffd28a, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending }));
          bulb.position.set(x + ax, 0.68, z + az); bulb.scale.set(0.22, 0.22, 1); S.add(bulb);
          this.lampGlows.push(bulb);
          const pool = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.0), poolMat);
          pool.rotation.x = -Math.PI / 2; pool.position.set(x + ax * 1.6, 0.007, z + az * 1.6); S.add(pool);
        }
      }
    }

    // traffic lights
    this.lights = {};
    const pole = this._mat(0x202a42, { metalness: 0.6, roughness: 0.4 });
    const housing = this._mat(0x05080f, { roughness: 0.5 });
    for (const d of DIRS) {
      const p = lightPose(d);
      const g = new THREE.Group();
      g.position.set(p.x, 0, p.y);
      g.rotation.y = -K[d] * Math.PI / 2;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.62, 10), pole);
      post.position.y = 0.31; post.castShadow = true; g.add(post);
      const hs = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.3, 0.08), housing);
      hs.position.y = 0.72; hs.castShadow = true; g.add(hs);
      const lamps = {};
      [['RED', C.red, 0.82], ['YELLOW', C.amber, 0.72], ['GREEN', C.green, 0.62]].forEach(([name, color, y]) => {
        const mat = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: color, emissiveIntensity: 0.05 });
        const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.032, 16, 12), mat);
        lamp.position.set(0, y, -0.042); g.add(lamp);
        const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
        glow.scale.set(0.34, 0.34, 1); glow.position.set(0, y, -0.06); g.add(glow);
        lamps[name] = { mat, glow };
      });
      g.visible = false;
      S.add(g);
      this.lights[d] = { g, lamps };
    }
    this.dlRing = new THREE.Mesh(new THREE.TorusGeometry(1.55, 0.025, 8, 96), new THREE.MeshBasicMaterial({ color: C.red, transparent: true, opacity: 0 }));
    this.dlRing.rotation.x = Math.PI / 2; this.dlRing.position.y = 0.9; S.add(this.dlRing);
    this.waves = [];
    this.arrowMat = { amber: new THREE.MeshBasicMaterial({ color: C.amber, transparent: true, opacity: 0.9 }), red: new THREE.MeshBasicMaterial({ color: C.red }) };
  }

  // ------------------------------------------------------------------ cars
  _makeCar(vid) {
    const color = new THREE.Color(DIR_COLORS[vid[0]]);
    const g = new THREE.Group();
    const shell = new THREE.Group();     // pitches forward when braking, back when accelerating
    g.add(shell);
    const body = new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.25, transparent: true });
    const glass = new THREE.MeshStandardMaterial({ color: 0x0b1020, roughness: 0.2, metalness: 0.6, transparent: true });
    const lower = new THREE.Mesh(new THREE.BoxGeometry(CAR_L, 0.085, CAR_W), body);
    lower.position.y = 0.072; lower.castShadow = true; shell.add(lower);
    lower.userData.vid = vid;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(CAR_L * 0.55, 0.07, CAR_W * 0.86), glass);
    cabin.position.set(-0.02, 0.147, 0); cabin.castShadow = true; shell.add(cabin);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(CAR_L * 0.45, 0.012, CAR_W * 0.78), body);
    roof.position.set(-0.02, 0.187, 0); shell.add(roof);
    const brake = new THREE.MeshStandardMaterial({ color: 0x330000, emissive: C.red, emissiveIntensity: 0.2 });
    const head = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff3d6, emissiveIntensity: 0.6 });
    for (const z of [-CAR_W * 0.32, CAR_W * 0.32]) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.025, 0.05), brake); b.position.set(-CAR_L / 2 - 0.004, 0.087, z); shell.add(b);
      const h = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.022, 0.045), head); h.position.set(CAR_L / 2 + 0.004, 0.082, z); shell.add(h);
    }
    // wheels (spin with distance travelled)
    const wheels = [];
    for (const x of [-CAR_L * 0.3, CAR_L * 0.3]) for (const z of [-CAR_W / 2, CAR_W / 2]) {
      const w = new THREE.Mesh(this.wheelGeo, this.wheelMat);
      w.position.set(x, 0.036, z); g.add(w); wheels.push(w);
      const hub = new THREE.Mesh(this.hubGeo, this.hubMat); hub.position.z = z > 0 ? 0.012 : -0.012; w.add(hub);
    }
    // turn indicators, front and rear, on the side the car turns to (left = -z, right = +z)
    const blink = new THREE.MeshStandardMaterial({ color: 0x332200, emissive: C.amber, emissiveIntensity: 0 });
    const side = this.kin.turnOf(vid) === 'R' ? 1 : -1;
    for (const x of [CAR_L / 2 + 0.002, -CAR_L / 2 - 0.002]) {
      const ind = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.018, 0.022), blink);
      ind.position.set(x, 0.087, side * (CAR_W / 2 - 0.012)); shell.add(ind);
    }
    // headlight beam on the road
    const beamMat = new THREE.MeshBasicMaterial({ color: 0xfff1c9, map: this.beamTex, transparent: true, opacity: 0.32, depthWrite: false, blending: THREE.AdditiveBlending });
    const beam = new THREE.Mesh(this.beamGeo, beamMat);
    beam.rotation.x = -Math.PI / 2; beam.position.set(CAR_L / 2 + 0.33, 0.012, 0); g.add(beam);
    const haloMat = new THREE.MeshBasicMaterial({ color: C.amber, transparent: true, opacity: 0, depthWrite: false });
    const halo = new THREE.Mesh(new THREE.RingGeometry(0.25, 0.31, 32), haloMat);
    halo.rotation.x = -Math.PI / 2; halo.position.y = 0.01; g.add(halo);
    this.scene.add(g);
    return { g, shell, hit: lower, color, body, glass, brake, halo, haloMat, wheels, blink, beamMat, lastS: null, pitch: 0, phase: Math.random() * 6, lift: 0 };
  }

  _disposeCar(m) {
    this.scene.remove(m.g);
    m.g.traverse((o) => { o.geometry?.dispose(); });
    for (const k of ['body', 'glass', 'brake', 'haloMat', 'blink', 'beamMat']) m[k].dispose();
  }

  _carPos(vid, y = 0) {
    const c = this.kin.cars.get(vid);
    if (!c) return null;
    const p = this.kin.pt(vid, c.s);
    return new THREE.Vector3(p.x, y, p.y);
  }

  // ------------------------------------------------------------------ wait-for arrows
  _clearArrows() {
    if (this.arrows) for (const a of this.arrows) { this.scene.remove(a); a.geometry.dispose(); }
    this.arrows = [];
    this._arrowKey = null;
  }

  _drawArrows(sim, pulse) {
    let edges = [];
    const deadlock = !!sim.deadlockDetail;
    if (deadlock) {
      const det = sim.deadlockDetail;
      edges = det.map((d) => [d.vid, det.find((x) => x.holds === d.wants)?.vid]).filter((e) => e[1]);
    } else {
      const seen = new Set();
      for (const [vid, q] of sim.wanting) {
        const h = sim.holder.get(q);
        const key = `${vid[0]}>${q}`;
        if (h && h !== vid && !seen.has(key)) { seen.add(key); edges.push([vid, h]); }
      }
    }
    const emph = this.highlight === 'circular' || this.highlight === 'holdwait';
    const mat = deadlock ? this.arrowMat.red : this.arrowMat.amber;
    mat.opacity = deadlock ? 0.75 + 0.25 * pulse : 0.9;
    // same arrows as last frame (cars stood still)? keep the geometry instead of rebuilding it
    const key = edges.map(([a, b]) => `${a}>${b}@${(this.kin.cars.get(a)?.s ?? 0).toFixed(2)},${(this.kin.cars.get(b)?.s ?? 0).toFixed(2)}`).join('|') + (deadlock ? 'D' : '') + (emph ? 'E' : '');
    if (key === this._arrowKey) return;
    this._arrowKey = key;
    this._clearArrows();
    for (const [a, b] of edges) {
      const y = WALL_H * 1.25 + 0.14;
      const pa = this._carPos(a, y), pb = this._carPos(b, y);
      if (!pa || !pb) continue;
      const len = pa.distanceTo(pb);
      const mid = pa.clone().add(pb).multiplyScalar(0.5);
      const out = new THREE.Vector3(mid.x, 0, mid.z);
      if (out.lengthSq() > 1e-6) mid.addScaledVector(out.normalize(), 0.18 + len * 0.25);
      mid.y += 0.12 + len * 0.15;
      // a thin stem ties each arrow to its car below
      for (const [p0, vid] of [[pa, a]]) {
        const base = this._carPos(vid, 0.2);
        const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, p0.y - base.y, 6), mat);
        stem.position.set(base.x, (p0.y + base.y) / 2, base.z);
        this.scene.add(stem); this.arrows.push(stem);
      }
      const curve = new THREE.QuadraticBezierCurve3(pa, mid, pb);
      const end = curve.getPoint(Math.max(0.5, 1 - 0.2 / Math.max(len, 0.2)));
      const trimmed = new THREE.QuadraticBezierCurve3(pa, mid, end);
      const r = deadlock || emph ? 0.022 : 0.014;
      const tube = new THREE.Mesh(new THREE.TubeGeometry(trimmed, 28, r, 8), mat);
      const head = new THREE.Mesh(new THREE.ConeGeometry(r * 3, 0.1, 12), mat);
      const tan = trimmed.getTangent(1);
      head.position.copy(end).addScaledVector(tan, 0.04);
      head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tan);
      this.scene.add(tube, head);
      this.arrows.push(tube, head);
    }
  }

  // ------------------------------------------------------------------ follow camera
  _followCam(sim) {
    const kin = this.kin;
    const alive = (vid) => { const c = kin.cars.get(vid); const st = sim.vs.get(vid)?.state; return c && !c.gone && c.s < sClear(kin.turnOf(vid)) + 1.2 && !(st === 'aborted' && !inCycleOf(sim, vid)); };
    if (this.follow && !alive(this.follow) && this.followLocked) this.followLocked = false;
    if (!this.follow || !alive(this.follow)) {
      // next car to go: one already crossing, else the longest-waiting car at a stop line
      const cands = [...sim.vs.values()].filter((s) => alive(s.v.id) && s.state !== 'pending' && s.state !== 'done');
      const rank = (s) => (s.state === 'crossing' ? 0 : s.state === 'holding' ? 1 : 2) * 1000 + (s.arrivedAt ?? 999);
      cands.sort((a, b) => rank(a) - rank(b));
      this.follow = cands[0]?.v.id ?? null;
      if (!this.follow) { this.camera.lookAt(0, 0, 0); return; }
    }
    const c = kin.cars.get(this.follow);
    const p = kin.pt(this.follow, c.s), ahead = kin.pt(this.follow, c.s + 1.3);
    const fx = Math.cos(p.a), fz = Math.sin(p.a);
    // over the right shoulder (above the median), so the queued car behind never blocks the view
    const want = new THREE.Vector3(p.x - fx * 0.95 - fz * 0.42, 0.74, p.y - fz * 0.95 + fx * 0.42);
    const k = this.reducedMotion ? 1 : 0.08;
    this.camera.position.lerp(want, k);
    this._look = (this._look || new THREE.Vector3(ahead.x, 0.1, ahead.y)).lerp(new THREE.Vector3(ahead.x, 0.1, ahead.y), k * 1.5);
    this.camera.lookAt(this._look);
    const el = this.labels.get(this.follow);
    if (el) el.classList.add('followed');
    for (const [vid, e] of this.labels) if (vid !== this.follow) e.classList.remove('followed');
  }

  // ------------------------------------------------------------------ labels
  _label(key, cls) {
    let el = this.labels.get(key);
    if (!el) {
      el = document.createElement('span');
      el.className = `lbl3 ${cls || ''}`;
      this.labelsEl.appendChild(el);
      this.labels.set(key, el);
    }
    return el;
  }

  _place(el, v3, text, color) {
    const p = v3.clone().project(this.camera);
    if (p.z > 1 || Math.abs(p.x) > 1.1 || Math.abs(p.y) > 1.1) { el.style.display = 'none'; return; }
    el.style.display = '';
    if (el.textContent !== text) el.textContent = text;
    if (color && el.dataset.c !== color) { el.style.color = color; el.dataset.c = color; }
    const x = (p.x * 0.5 + 0.5) * this.w, y = (-p.y * 0.5 + 0.5) * this.h;
    el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
  }

  // ------------------------------------------------------------------ frame
  draw(sim, t) {
    if (!this.w) return;
    const pulse = this.reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(this.time * 5);
    const hl = this.highlight;
    const kin = this.kin;

    // quadrants
    const css = (n) => `#${n.toString(16).padStart(6, '0')}`;
    for (const Q of this.quads) {
      const st = kin._quadState(sim, Q.q);
      let col = C.green, wall = 0, tileOp = 0.1;
      if (st.kind === 'held' || st.kind === 'occupied') { col = C.amber; wall = WALL_H; tileOp = 0.4; }
      if (st.kind === 'contested') { col = C.amber; wall = WALL_H; tileOp = 0.3 + 0.25 * pulse; }
      if (st.kind === 'deadlock' || st.kind === 'conflict') { col = C.red; wall = WALL_H * 1.25; tileOp = 0.35 + 0.3 * pulse; }
      if (st.kind === 'open') { col = C.dim; tileOp = 0.08; wall = st.who ? 0.0 : 0; }
      if (sim.mode === 'unsafe') wall = st.kind === 'conflict' ? WALL_H * 1.25 : 0; // no locks to show
      const emph = hl === 'semaphore' || (hl === 'mutual' && st.who) || (hl === 'nopreempt' && st.who);
      Q.tileMat.color.setHex(col); Q.tileMat.emissive.setHex(col);
      Q.tileMat.opacity = tileOp + (emph ? 0.2 : 0);
      Q.tileMat.emissiveIntensity = emph ? 0.6 : st.kind === 'free' ? 0.08 : 0.22;
      Q.wallMat.color.setHex(col); Q.wallMat.emissive.setHex(col);
      Q.wallMat.opacity = st.kind === 'deadlock' || st.kind === 'conflict' ? 0.16 + 0.12 * pulse : 0.13;
      Q.edges.material.color.setHex(col);
      Q.border.material.color.setHex(col);
      Q.border.visible = !wall;
      Q.h += (Math.max(0.001, wall) - Q.h) * Math.min(1, this.reducedMotion ? 1 : 0.18);
      Q.wall.scale.y = Q.h;
      Q.wall.visible = Q.h > 0.01;
      const qc = quadCenter(Q.q);
      const c = { x: qc.x * 1.55, y: qc.y * 1.55 };
      const head = st.who ? `Q${Q.q} · ${st.who}` : `Q${Q.q}`;
      this._place(this._label(`q${Q.q}`, 'q'), new THREE.Vector3(c.x, Math.max(Q.h, 0.02) + 0.06, c.y), head, css(col));
    }
    this.critical.material.opacity = hl === 'critical' ? 0.5 + 0.5 * pulse : 0;

    // lights
    for (const d of DIRS) {
      const L = this.lights[d];
      L.g.visible = sim.mode === 'signal';
      if (!L.g.visible) continue;
      const ls = kin._lightState(sim, d, t);
      for (const [name, lp] of Object.entries(L.lamps)) {
        const on = ls.color === name;
        lp.mat.emissiveIntensity = on ? 2.4 : 0.05;
        lp.glow.material.opacity = on ? 0.9 : 0;
      }
    }

    // cars
    const seen = new Set();
    for (const [vid, car] of kin.cars) {
      if (car.gone) continue;
      seen.add(vid);
      let m = this.carMeshes.get(vid);
      if (!m) { m = this._makeCar(vid); this.carMeshes.set(vid, m); }
      const s = sim.vs.get(vid);
      const p = kin.pt(vid, car.s);
      const inCycle = inCycleOf(sim, vid);
      m.g.position.set(p.x, 0, p.y);
      m.g.rotation.y = -p.a;
      // wheels roll with the distance driven; body pitches with acceleration
      if (m.lastS != null) { const ds = car.s - m.lastS; for (const w of m.wheels) w.rotation.z -= ds / 0.036; }
      m.lastS = car.s;
      const targetPitch = this.reducedMotion ? 0 : Math.max(-0.07, Math.min(0.05, (car.acc || 0) * 0.025));
      m.pitch += (targetPitch - m.pitch) * 0.15;
      m.shell.rotation.z = m.pitch;
      m.shell.position.y = car.v > 0.05 && !this.reducedMotion ? Math.sin(this.time * 22 + m.phase) * 0.0025 : 0;
      // left indicator blinks (about 1.5 Hz) until the car is through its turn
      const turning = s.state !== 'pending' && s.state !== 'done' && car.s < sClear(s.v.turn) && !(s.state === 'aborted' && !inCycle);
      m.blink.emissiveIntensity = turning && Math.sin((this.time + m.phase) * 9.4) > 0 ? 2.6 : 0;
      m.beamMat.opacity = 0.3 * car.alpha;
      const aborted = s.state === 'aborted' && s.arrivedAt != null;
      const op = car.alpha * (aborted && !inCycle ? 0.4 : 1);
      m.body.opacity = op; m.glass.opacity = op;
      m.body.transparent = m.glass.transparent = op < 0.999;
      m.brake.emissiveIntensity = car.braking ? 2.6 : 0.2;
      // hover: the car rises slightly and lights up
      const hov = this.hovered === vid || (this.followOn && this.follow === vid);
      m.lift += ((hov ? 0.06 : 0) - m.lift) * 0.2;
      m.g.position.y = m.lift;
      m.body.emissive.copy(m.color).multiplyScalar(hov ? 0.45 : 0);
      const waiting = s.state === 'waiting' || s.state === 'holding';
      const waited = waiting && s.arrivedAt != null ? Math.max(0, t - s.arrivedAt) : 0;
      const halo = inCycle ? C.red : (hl === 'holdwait' && s.state === 'holding') ? C.hl
        : waited > LONG_WAIT ? (waited > LONG_WAIT * 1.75 ? C.red : C.amber) : null;
      m.haloMat.opacity = halo ? 0.55 + 0.35 * pulse : 0;
      if (halo) m.haloMat.color.setHex(halo);
      // labels only for cars that are still in play, to keep the scene readable
      const el = this._label(vid);
      if (s.state === 'done' || (aborted && !inCycle) || s.state === 'pending') el.style.display = 'none';
      else this._place(el, new THREE.Vector3(p.x, 0.32, p.y), waited > 4 ? `${vid} ${Math.floor(waited)}s` : vid, DIR_COLORS[vid[0]]);
    }
    for (const [vid, m] of this.carMeshes) {
      if (!seen.has(vid)) { this._disposeCar(m); this.carMeshes.delete(vid); const el = this.labels.get(vid); if (el) el.style.display = 'none'; }
    }

    // collision flashes + shockwave rings + a short camera shake
    const live = new Set(kin.bursts);
    for (const b of kin.bursts) {
      let f = this.flashes.get(b);
      if (!f) {
        if (!this.reducedMotion) {
          const ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 48), new THREE.MeshBasicMaterial({ color: C.red, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
          ring.rotation.x = -Math.PI / 2; ring.position.set(b.x, 0.03, b.y); ring.scale.setScalar(0.05);
          this.scene.add(ring); this.waves.push({ ring, age: 0 });
          this.shake = Math.min(1, this.shake + 0.5);
        }
        f = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: C.red, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
        f.position.set(b.x, 0.2, b.y);
        this.scene.add(f); this.flashes.set(b, f);
      }
      const k = b.age / b.life;
      f.scale.setScalar(0.3 + k * 1.4);
      f.material.opacity = 1 - k;
    }
    for (const [b, f] of this.flashes) if (!live.has(b)) { this.scene.remove(f); f.material.dispose(); this.flashes.delete(b); }

    const rdt = Math.min(0.05, this.realDt || 0.016);
    for (const w of this.waves) {
      w.age += rdt;
      w.ring.scale.setScalar(0.05 + w.age * 1.4);
      w.ring.material.opacity = Math.max(0, 0.9 - w.age * 1.3);
    }
    this.waves = this.waves.filter((w) => { if (w.age < 0.7) return true; this.scene.remove(w.ring); w.ring.geometry.dispose(); w.ring.material.dispose(); return false; });

    // deadlock: a red ring spins above the frozen junction
    const dl = !!sim.deadlockChain;
    this.dlRing.material.opacity += ((dl ? 0.55 + 0.35 * pulse : 0) - this.dlRing.material.opacity) * 0.1;
    this.dlRing.visible = this.dlRing.material.opacity > 0.01;
    if (!this.reducedMotion) { this.dlRing.rotation.z += rdt * 0.6; this.stars.rotation.y += rdt * 0.004; }

    this._drawArrows(sim, pulse);
    this._adaptQuality();
    if (this.followOn) this._followCam(sim);
    else if (this.tween) this._stepTween(rdt);
    else this.controls.update();

    // camera shake after a collision (applied only for this frame's render)
    let off = null;
    if (this.shake > 0.001 && !this.reducedMotion) {
      const a = this.shake * 0.035;
      off = new THREE.Vector3((Math.random() - 0.5) * a, (Math.random() - 0.5) * a, (Math.random() - 0.5) * a);
      this.camera.position.add(off);
      this.shake *= 0.86;
    }
    this.composer.render();
    if (off) this.camera.position.sub(off);
  }
}
