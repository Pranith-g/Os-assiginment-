// 3D view of the junction (Three.js). Same interface as the 2D Renderer (update / animate /
// resize / draw / highlight / onCollision), so main.js drives it the same way.
// Car motion is not re-implemented: an off-screen 2D Renderer computes the kinematics and
// this class only places meshes where that renderer says the cars are.
//
// World mapping: geometry.js uses screen coordinates (x east, y south) in units of H.
// In Three.js x = east, z = south, y = up.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Renderer, DIR_COLORS } from './renderer.js';
import { H, CAR_L, CAR_W, QUADS, pointAt, quadCenter, lightPose, rotate } from './geometry.js';
import { DIRS } from '../engine/constants.js';

const C = { cyan: 0x38e1ff, amber: 0xffb547, red: 0xff4d6d, green: 0x3cf2a0, hl: 0xf2f5ff, dim: 0x8b97b3 };
const K = { N: 0, E: 1, S: 2, W: 3 };
const WALL_H = 0.42;
const LONG_WAIT = 20;
const FAR = 13;

const CAMS = {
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

export class Renderer3D {
  constructor(canvas, labelsEl, { reducedMotion = false } = {}) {
    this.canvas = canvas; this.labelsEl = labelsEl;
    this.reducedMotion = reducedMotion;
    this.highlight = null; this.onCollision = null;
    this.time = 0;
    this.gl = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.gl.shadowMap.enabled = true;
    this.gl.shadowMap.type = THREE.PCFSoftShadowMap;
    this.gl.toneMapping = THREE.ACESFilmicToneMapping;
    this.gl.toneMappingExposure = 1.05;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x060a14);
    this.scene.fog = new THREE.Fog(0x060a14, 9, 20);
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.05, 60);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 1.2; this.controls.maxDistance = 12;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.04;
    this.controls.autoRotateSpeed = 0.8;
    this.glowTex = glowTexture();
    this._buildStatic();
    this.setCamera('iso');
    this.reset();
  }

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
  }

  setCamera(name) {
    if (name === 'spin') { this.controls.autoRotate = !this.controls.autoRotate; return this.controls.autoRotate; }
    const c = CAMS[name];
    this.camera.position.set(...c.pos);
    this.controls.target.set(...c.target);
    this.controls.update();
    return true;
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const w = Math.max(50, Math.floor(r.width)), h = Math.max(50, Math.floor(r.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    this.w = w; this.h = h; this.dpr = dpr;
    this.gl.setPixelRatio(dpr);
    this.gl.setSize(w, h, false);
    this.camera.aspect = w / h;
    // keep the whole junction in frame on narrow (portrait) canvases
    this.camera.fov = w < h ? 58 : 42;
    this.camera.updateProjectionMatrix();
  }

  animate(realDt) { this.time += realDt; this.kin.animate(realDt); }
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
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -4.5, right: 4.5, top: 4.5, bottom: -4.5, near: 1, far: 25 });
    sun.shadow.bias = -0.0008;
    S.add(sun);

    // asphalt everywhere, blocks raised on top
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), this._mat(0x0b1222));
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; S.add(ground);

    // city blocks (sidewalk slabs) + instanced buildings
    const slab = this._mat(0x18213a);
    const rand = rng(12345);
    const bGeo = new THREE.BoxGeometry(1, 1, 1);
    bGeo.translate(0, 0.5, 0);
    const bMat = this._mat(0xffffff, { roughness: 0.75 });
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
    this.arrowMat = { amber: new THREE.MeshBasicMaterial({ color: C.amber, transparent: true, opacity: 0.9 }), red: new THREE.MeshBasicMaterial({ color: C.red }) };
  }

  // ------------------------------------------------------------------ cars
  _makeCar(vid) {
    const color = new THREE.Color(DIR_COLORS[vid[0]]);
    const g = new THREE.Group();
    const body = new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.25, transparent: true });
    const glass = new THREE.MeshStandardMaterial({ color: 0x0b1020, roughness: 0.2, metalness: 0.6, transparent: true });
    const lower = new THREE.Mesh(new THREE.BoxGeometry(CAR_L, 0.085, CAR_W), body);
    lower.position.y = 0.065; lower.castShadow = true; g.add(lower);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(CAR_L * 0.55, 0.07, CAR_W * 0.86), glass);
    cabin.position.set(-0.02, 0.14, 0); cabin.castShadow = true; g.add(cabin);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(CAR_L * 0.45, 0.012, CAR_W * 0.78), body);
    roof.position.set(-0.02, 0.18, 0); g.add(roof);
    const brake = new THREE.MeshStandardMaterial({ color: 0x330000, emissive: C.red, emissiveIntensity: 0.2 });
    const head = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff3d6, emissiveIntensity: 0.6 });
    for (const z of [-CAR_W * 0.32, CAR_W * 0.32]) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.025, 0.05), brake); b.position.set(-CAR_L / 2 - 0.004, 0.08, z); g.add(b);
      const h = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.022, 0.045), head); h.position.set(CAR_L / 2 + 0.004, 0.075, z); g.add(h);
    }
    const haloMat = new THREE.MeshBasicMaterial({ color: C.amber, transparent: true, opacity: 0, depthWrite: false });
    const halo = new THREE.Mesh(new THREE.RingGeometry(0.25, 0.31, 32), haloMat);
    halo.rotation.x = -Math.PI / 2; halo.position.y = 0.01; g.add(halo);
    this.scene.add(g);
    return { g, body, glass, brake, halo, haloMat };
  }

  _disposeCar(m) {
    this.scene.remove(m.g);
    m.g.traverse((o) => { o.geometry?.dispose(); });
    for (const k of ['body', 'glass', 'brake', 'haloMat']) m[k].dispose();
  }

  _carPos(vid, y = 0) {
    const c = this.kin.cars.get(vid);
    if (!c) return null;
    const p = pointAt(vid[0], c.s);
    return new THREE.Vector3(p.x, y, p.y);
  }

  // ------------------------------------------------------------------ wait-for arrows
  _clearArrows() {
    if (this.arrows) for (const a of this.arrows) { this.scene.remove(a); a.geometry.dispose(); }
    this.arrows = [];
  }

  _drawArrows(sim, pulse) {
    this._clearArrows();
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
      let col = C.green, wall = 0, tileOp = 0.22;
      if (st.kind === 'held' || st.kind === 'occupied') { col = C.amber; wall = WALL_H; tileOp = 0.4; }
      if (st.kind === 'contested') { col = C.amber; wall = WALL_H; tileOp = 0.3 + 0.25 * pulse; }
      if (st.kind === 'deadlock' || st.kind === 'conflict') { col = C.red; wall = WALL_H * 1.25; tileOp = 0.35 + 0.3 * pulse; }
      if (st.kind === 'open') { col = C.dim; tileOp = 0.08; wall = st.who ? 0.0 : 0; }
      if (sim.mode === 'unsafe') wall = st.kind === 'conflict' ? WALL_H * 1.25 : 0; // no locks to show
      const emph = hl === 'semaphore' || (hl === 'mutual' && st.who) || (hl === 'nopreempt' && st.who);
      Q.tileMat.color.setHex(col); Q.tileMat.emissive.setHex(col);
      Q.tileMat.opacity = tileOp + (emph ? 0.2 : 0);
      Q.tileMat.emissiveIntensity = emph ? 0.6 : 0.25;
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
      const p = pointAt(vid[0], car.s);
      m.g.position.set(p.x, 0, p.y);
      m.g.rotation.y = -p.a;
      const aborted = s.state === 'aborted' && s.arrivedAt != null;
      const inCycle = sim.deadlockChain && sim.deadlockChain.includes(vid);
      const op = car.alpha * (aborted && !inCycle ? 0.4 : 1);
      m.body.opacity = op; m.glass.opacity = op;
      m.body.transparent = m.glass.transparent = op < 0.999;
      m.brake.emissiveIntensity = car.braking ? 2.2 : 0.2;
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

    // collision flashes
    const live = new Set(kin.bursts);
    for (const b of kin.bursts) {
      let f = this.flashes.get(b);
      if (!f) {
        f = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: C.red, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
        f.position.set(b.x, 0.2, b.y);
        this.scene.add(f); this.flashes.set(b, f);
      }
      const k = b.age / b.life;
      f.scale.setScalar(0.3 + k * 1.4);
      f.material.opacity = 1 - k;
    }
    for (const [b, f] of this.flashes) if (!live.has(b)) { this.scene.remove(f); f.material.dispose(); this.flashes.delete(b); }

    this._drawArrows(sim, pulse);
    this.controls.update();
    this.gl.render(this.scene, this.camera);
  }
}
