// Canvas renderer. Reads Simulation state; never modifies it.
import {
  H, R, CAR_L, CAR_W, PATH_LEN, S_STOP, S_HOLD, S_CLEAR, QUEUE_STEP, QUADS,
  pointAt, quadCenter, lightPose, pathPolyline, rotate, sHold, sClear, pathLen,
} from './geometry.js';
import { DIRS, GREEN, YELLOW, ALL_RED, PHASE } from '../engine/constants.js';

export const DIR_COLORS = { N: '#6ea8ff', E: '#b18cff', S: '#ff8fc8', W: '#5fe3c8' };
const C = {
  cyan: '#38e1ff', amber: '#ffb547', red: '#ff4d6d', green: '#3cf2a0', hl: '#f2f5ff', // hl = drawer highlight
  text: '#e7ecf7', dim: '#8b97b3',
};
const VMAX = 1.55, ACC = 1.6, BRAKE = 3.2;
const LONG_WAIT = 20;
export const SPAWN_LEAD = 3.6; // non-unsafe cars appear this long before arrival

const hexA = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const easeOut = (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);

export class Renderer {
  constructor(canvas, { compact = false, reducedMotion = false } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.compact = compact;
    this.reducedMotion = reducedMotion;
    this.highlight = null;
    this.onCollision = null;
    this.bg = document.createElement('canvas');
    this.size = 0;
    this.reset();
  }

  reset() {
    this.cars = new Map();
    this.bursts = [];
    this.collisionIdx = 0;
    this.time = 0;
    this.deadlockAt = null;
    this.turns = new Map();   // vid -> 'L' | 'R'
  }

  /** Point on vehicle vid's own path (its direction and turn) at arc length s. */
  pt(vid, s) { return pointAt(vid[0], s, this.turns.get(vid)); }
  turnOf(vid) { return this.turns.get(vid) || 'L'; }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(120, Math.floor(rect.width)), h = Math.max(120, Math.floor(rect.height || rect.width));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    this.w = w; this.h = h; this.dpr = dpr;
    this.size = Math.min(w, h);            // drives all size-relative styling
    this.canvas.width = this.bg.width = Math.round(w * dpr);
    this.canvas.height = this.bg.height = Math.round(h * dpr);
    // zoom in on small canvases (phones, side-by-side minis) so the junction stays readable
    const viewR = this.size < 380 ? 2.05 : this.size < 560 ? 2.3 : R;
    this.scale = this.size / (2 * viewR);
    this.ext = Math.max(w, h) / (2 * this.scale) + 0.5;  // visible world half-extent (longer side)
    this._drawBackground();
  }

  // world -> css px
  sx(x) { return this.w / 2 + x * this.scale; }
  sy(y) { return this.h / 2 + y * this.scale; }
  world(ctx) { const k = this.dpr * this.scale; ctx.setTransform(k, 0, 0, k, (this.dpr * this.w) / 2, (this.dpr * this.h) / 2); }
  screen(ctx) { ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); }

  // ------------------------------------------------------------------ static scene
  _drawBackground() {
    const ctx = this.bg.getContext('2d');
    const S = this.size, W = this.w, Hh = this.h, E = this.ext;
    this.screen(ctx);
    ctx.clearRect(0, 0, W, Hh);
    // ground
    const g = ctx.createRadialGradient(W / 2, Hh / 2, S * 0.05, W / 2, Hh / 2, Math.max(W, Hh) * 0.75);
    g.addColorStop(0, '#0d1528'); g.addColorStop(1, '#060a14');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, Hh);

    this.world(ctx);
    // city blocks in the four corners
    for (const [sxn, syn] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const x0 = sxn < 0 ? -E : H + 0.32, y0 = syn < 0 ? -E : H + 0.32;
      const w = E - H - 0.32;
      roundRect(ctx, x0, y0, w, w, 0.22);
      const bg = ctx.createLinearGradient(x0, y0, x0 + w, y0 + w);
      bg.addColorStop(0, 'rgba(30,42,72,0.55)'); bg.addColorStop(1, 'rgba(16,24,44,0.55)');
      ctx.fillStyle = bg; ctx.fill();
      ctx.strokeStyle = 'rgba(148,180,255,0.10)'; ctx.lineWidth = 0.012; ctx.stroke();
      // building footprints
      ctx.save(); ctx.clip();
      const cell = 0.95;
      for (let bx = (sxn < 0 ? -H - 0.32 - cell : H + 0.32 + 0.15); sxn < 0 ? bx > -E - cell : bx < E; bx += sxn * cell) {
        for (let by = (syn < 0 ? -H - 0.32 - cell : H + 0.32 + 0.15); syn < 0 ? by > -E - cell : by < E; by += syn * cell) {
          roundRect(ctx, bx + 0.08, by + 0.08, cell - 0.25, cell - 0.25, 0.06);
          ctx.fillStyle = 'rgba(120,150,220,0.045)'; ctx.fill();
          ctx.strokeStyle = 'rgba(148,180,255,0.06)'; ctx.stroke();
        }
      }
      ctx.restore();
    }
    // sidewalks (slightly lighter band around roads)
    ctx.fillStyle = '#121a2c';
    ctx.fillRect(-E - 1, -H - 0.3, 2 * E + 2, 2 * H + 0.6);
    ctx.fillRect(-H - 0.3, -E - 1, 2 * H + 0.6, 2 * E + 2);
    // asphalt (plus shape)
    ctx.fillStyle = '#0a1020';
    ctx.fillRect(-E - 1, -H, 2 * E + 2, 2 * H);
    ctx.fillRect(-H, -E - 1, 2 * H, 2 * E + 2);
    // medians on the unused half of each arm (channelised junction)
    for (const d of DIRS) {
      const k = { N: 0, E: 1, S: 2, W: 3 }[d];
      ctx.save();
      ctx.rotate((k * Math.PI) / 2);
      // canonical N arm: used half x in [-H,0]; median on x in [0,H]
      const mx = 0.1, my = -E - 1, mw = H - 0.2, mh = E + 1 - H - 0.12;
      roundRect(ctx, mx, my, mw, mh, 0.12);
      ctx.fillStyle = '#0f1729'; ctx.fill();
      ctx.save(); ctx.clip();
      ctx.strokeStyle = 'rgba(255,181,71,0.07)'; ctx.lineWidth = 0.045;
      for (let y = my; y < my + mh + 1; y += 0.22) { ctx.beginPath(); ctx.moveTo(mx - 0.1, y + 0.4); ctx.lineTo(mx + mw + 0.1, y); ctx.stroke(); }
      ctx.restore();
      roundRect(ctx, mx, my, mw, mh, 0.12);
      ctx.strokeStyle = 'rgba(148,180,255,0.14)'; ctx.lineWidth = 0.014; ctx.stroke();
      // lane divider between inbound and outbound lane (double line)
      ctx.strokeStyle = 'rgba(255,200,90,0.55)'; ctx.lineWidth = 0.014;
      for (const off of [-0.52, -0.48]) { ctx.beginPath(); ctx.moveTo(off, -E - 1); ctx.lineTo(off, -H - 0.3); ctx.stroke(); }
      // dashed lane edge
      ctx.setLineDash([0.12, 0.12]); ctx.strokeStyle = 'rgba(220,230,255,0.18)';
      ctx.beginPath(); ctx.moveTo(-H + 0.03, -E - 1); ctx.lineTo(-H + 0.03, -H - 0.02); ctx.stroke();
      ctx.setLineDash([]);
      // crosswalk
      ctx.fillStyle = 'rgba(220,230,255,0.10)';
      for (let x = -H + 0.06; x < -0.02; x += 0.13) ctx.fillRect(x, -H - 0.29, 0.07, 0.18);
      // stop line on inbound lane
      ctx.fillStyle = 'rgba(240,244,255,0.75)';
      ctx.fillRect(-H + 0.02, -H - 0.085, 0.46, 0.03);
      // inbound arrow
      ctx.fillStyle = 'rgba(220,230,255,0.13)';
      ctx.beginPath(); ctx.moveTo(-0.75, -1.55); ctx.lineTo(-0.69, -1.68); ctx.lineTo(-0.81, -1.68); ctx.closePath(); ctx.fill();
      ctx.fillRect(-0.765, -1.95, 0.03, 0.28);
      ctx.restore();
    }
    // junction box
    roundRect(ctx, -H, -H, 2 * H, 2 * H, 0.04);
    ctx.fillStyle = '#0b1224'; ctx.fill();
    // faint paths
    for (const d of DIRS) {
      for (const turn of this.mixed ? ['L', 'R'] : ['L']) {
        const pts = pathPolyline(d, 0.04, turn);
        ctx.beginPath();
        pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.strokeStyle = hexA(DIR_COLORS[d], turn === 'R' ? 0.06 : 0.08); ctx.lineWidth = 0.05; ctx.stroke();
      }
    }
  }

  // ------------------------------------------------------------------ car kinematics
  _queueTargets(sim, t) {
    const targets = new Map();
    for (const d of DIRS) {
      let slot = 0;
      for (const s of sim.vs.values()) {
        if (s.v.dir !== d) continue;
        const st = s.state;
        const inLane = st === 'waiting' || (st === 'pending' && this.cars.has(s.v.id)) ||
          (st === 'aborted' && s.holds.length === 0 && !this._wasHolding(s));
        if (inLane) targets.set(s.v.id, S_STOP - slot++ * QUEUE_STEP);
      }
    }
    return targets;
  }
  _wasHolding(s) { return s.holdAt != null; }

  /** Advance purely decorative animation time (pulses, dashes) by real seconds. */
  animate(realDt) { this.time += realDt; }

  update(sim, t, dt) {
    if (this.turns.size !== sim.vehicles.length) {
      for (const v of sim.vehicles) this.turns.set(v.id, v.turn || 'L');
      const mixed = sim.vehicles.some((v) => v.turn === 'R');
      if (mixed !== !!this.mixed) { this.mixed = mixed; if (this.size) this._drawBackground(); }
    }
    const unsafe = sim.mode === 'unsafe';
    const targets = unsafe ? null : this._queueTargets(sim, t);
    for (const s of sim.vs.values()) {
      const v = s.v;
      let car = this.cars.get(v.id);
      const S_CLR = sClear(v.turn), S_HLD = sHold(v.turn);
      const spawnLead = unsafe ? (S_STOP / ((S_CLR - S_STOP) / v.cross)) + 0.2 : SPAWN_LEAD;
      if (!car) {
        if (t < v.arrival - spawnLead) continue;
        if (s.state === 'aborted' && s.arrivedAt == null && sim.abort && t >= v.arrival) continue;
        if (sim.abort && sim.log.find((l) => l.type === 'DEADLOCK' && l.t <= v.arrival - spawnLead)) continue;
        car = { s: 0, v: unsafe ? 0 : VMAX * 0.9, acc: 0, alpha: 0, phase: 'approach', cross: null, gone: false };
        this.cars.set(v.id, car);
      }
      if (car.gone) continue;
      car.alpha = Math.min(1, car.alpha + dt * 3);
      const prevV = car.v;

      if (unsafe) {
        const vc = (S_CLR - S_STOP) / v.cross;
        if (t <= v.arrival + v.cross) { car.s = S_STOP + vc * (t - v.arrival); car.v = vc; }
        else this._cruise(car, dt);
      } else if (s.state === 'crossing' || (s.state === 'done' && car.phase !== 'exit')) {
        if (!car.cross) {
          const T = v.cross, D = Math.max(0.05, S_CLR - car.s);
          const v0 = Math.min(car.v, (2 * D) / T);
          car.cross = { s0: car.s, v0, t0: s.enteredAt, T, a: (2 * (D - v0 * T)) / (T * T) };
        }
        const c = car.cross;
        const tau = clamp(t - c.t0, 0, c.T);
        car.s = c.s0 + c.v0 * tau + 0.5 * c.a * tau * tau;
        car.v = c.v0 + c.a * tau;
        if (s.state === 'done' && t - c.t0 >= c.T) car.phase = 'exit';
      } else if (s.state === 'done') {
        this._cruise(car, dt);
      } else if (s.state === 'holding') {
        this._follow(car, S_HLD, dt, 1.0);
      } else if (s.state === 'aborted' && (s.holds.length || this._wasHolding(s))) {
        // stuck inside its first quadrant by the deadlock
        this._follow(car, S_HLD, dt, 1.0);
      } else {
        const target = targets.get(v.id) ?? S_STOP;
        this._follow(car, target, dt, VMAX);
      }
      car.acc = dt > 0 ? (car.v - prevV) / dt : car.acc;
      car.braking = car.acc < -0.15 || (car.v < 0.03 && s.state !== 'done');
      if (car.s > pathLen(v.turn) + 0.3) car.gone = true;
    }

    // collisions -> bursts
    while (this.collisionIdx < sim.collisionEvents.length) {
      const ev = sim.collisionEvents[this.collisionIdx++];
      const a = this.cars.get(ev.vid), b = this.cars.get(ev.others[0]);
      let p = quadCenter(ev.q);
      if (a && b) {
        const pa = this.pt(ev.vid, a.s), pb = this.pt(ev.others[0], b.s);
        p = { x: (pa.x + pb.x) / 2 * 0.5 + p.x * 0.5, y: (pa.y + pb.y) / 2 * 0.5 + p.y * 0.5 };
      }
      this._burst(p.x, p.y);
      if (this.onCollision) this.onCollision(ev);
    }
    for (const b of this.bursts) b.age += dt;
    this.bursts = this.bursts.filter((b) => b.age < b.life);
    if (sim.deadlockChain && this.deadlockAt == null) this.deadlockAt = this.time;
  }

  _follow(car, target, dt, vmax) {
    const dist = target - car.s;
    if (dist <= 0.002) { car.v = Math.max(0, car.v - BRAKE * dt); if (dist < 0) car.s = Math.max(car.s - 0, target); car.s = Math.min(car.s + car.v * dt, Math.max(car.s, target)); return; }
    const vStop = Math.sqrt(2 * BRAKE * 0.8 * dist);
    const desired = Math.min(vmax, vStop);
    if (car.v < desired) car.v = Math.min(desired, car.v + ACC * dt);
    else car.v = Math.max(desired, car.v - BRAKE * dt);
    car.s = Math.min(target, car.s + car.v * dt);
  }

  _cruise(car, dt) {
    car.v = Math.min(VMAX * 1.25, car.v + ACC * dt);
    car.s += car.v * dt;
  }

  _burst(x, y) {
    const parts = [];
    const n = this.reducedMotion ? 0 : 22;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, sp = 0.4 + Math.random() * 1.4;
      parts.push({ vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, r: 0.012 + Math.random() * 0.02 });
    }
    this.bursts.push({ x, y, age: 0, life: 1.1, parts });
  }

  // ------------------------------------------------------------------ frame
  draw(sim, t) {
    const ctx = this.ctx;
    if (!this.size) return;
    this.screen(ctx);
    ctx.clearRect(0, 0, this.w, this.h);
    ctx.drawImage(this.bg, 0, 0, this.w, this.h);
    this.world(ctx);
    const pulse = this.reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(this.time * 5);
    const hl = this.highlight;

    this._drawQuadrants(ctx, sim, pulse, hl);
    if (hl === 'critical') this._drawCriticalOutline(ctx, pulse);
    this._drawLights(ctx, sim, t);
    this._drawCars(ctx, sim, t, pulse, hl);
    this._drawWaitFor(ctx, sim, hl);
    this._drawBursts(ctx);
    this._drawQuadLabels(sim, hl);
    if (!this.compact) this._drawCarLabels(sim, t);
  }

  _quadState(sim, q) {
    if (sim.mode === 'unsafe') {
      const occ = sim.occupancy[q];
      return { kind: occ > 1 ? 'conflict' : occ === 1 ? 'occupied' : 'open', who: sim.occupants[q].join(' + ') };
    }
    if (sim.deadlockDetail) {
      const d = sim.deadlockDetail.find((x) => x.holds === q);
      if (d) return { kind: 'deadlock', who: d.vid };
    }
    const holder = sim.holder.get(q);
    const wanted = [...sim.wanting.values()].includes(q);
    if (holder) return { kind: wanted ? 'contested' : 'held', who: holder };
    return { kind: 'free', who: '' };
  }

  _drawQuadrants(ctx, sim, pulse, hl) {
    for (let q = 0; q < 4; q++) {
      const [x, y, w, h] = QUADS[q];
      const st = this._quadState(sim, q);
      const pad = 0.05;
      let col = C.green, fillA = 0.07, strokeA = 0.35, glow = 0.18;
      if (st.kind === 'held' || st.kind === 'occupied') { col = C.amber; fillA = 0.12; strokeA = 0.7; glow = 0.35; }
      if (st.kind === 'contested') { col = C.amber; fillA = 0.1 + 0.12 * pulse; strokeA = 0.6 + 0.4 * pulse; glow = 0.3 + 0.4 * pulse; }
      if (st.kind === 'deadlock' || st.kind === 'conflict') { col = C.red; fillA = 0.12 + 0.14 * pulse; strokeA = 0.9; glow = 0.5 + 0.4 * pulse; }
      if (st.kind === 'open') { col = C.dim; fillA = 0.03; strokeA = 0.18; glow = 0; }
      const emph = hl === 'semaphore' || (hl === 'mutual' && st.kind !== 'free' && st.kind !== 'open') || (hl === 'nopreempt' && st.who);
      if (emph) { strokeA = 1; glow += 0.4 * pulse; fillA += 0.06; }
      ctx.save();
      roundRect(ctx, x + pad, y + pad, w - 2 * pad, h - 2 * pad, 0.09);
      const g = ctx.createRadialGradient(x + w / 2, y + h / 2, 0.05, x + w / 2, y + h / 2, w * 0.75);
      g.addColorStop(0, hexA(col, fillA * 1.6)); g.addColorStop(1, hexA(col, fillA * 0.4));
      ctx.fillStyle = g; ctx.fill();
      if (glow > 0) { ctx.shadowColor = hexA(col, Math.min(1, glow)); ctx.shadowBlur = 18 * this.dpr * (this.size / 700); }
      ctx.strokeStyle = hexA(col, strokeA); ctx.lineWidth = emph ? 0.03 : 0.018;
      if (st.kind === 'free' && !emph) ctx.setLineDash([0.06, 0.05]);
      ctx.stroke();
      ctx.restore();
      if (hl === 'nopreempt' && st.who) this._drawLock(ctx, x + w - 0.2, y + 0.2, col);
    }
    // centre cross
    ctx.strokeStyle = 'rgba(148,180,255,0.10)'; ctx.lineWidth = 0.01;
    ctx.beginPath(); ctx.moveTo(-H, 0); ctx.lineTo(H, 0); ctx.moveTo(0, -H); ctx.lineTo(0, H); ctx.stroke();
  }

  _drawLock(ctx, x, y, col) {
    ctx.save();
    ctx.strokeStyle = col; ctx.fillStyle = hexA(col, 0.25); ctx.lineWidth = 0.02;
    ctx.beginPath(); ctx.arc(x, y - 0.03, 0.045, Math.PI, 0); ctx.stroke();
    roundRect(ctx, x - 0.065, y - 0.03, 0.13, 0.1, 0.02); ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  _drawCriticalOutline(ctx, pulse) {
    ctx.save();
    ctx.strokeStyle = hexA(C.hl, 0.6 + 0.4 * pulse);
    ctx.lineWidth = 0.035; ctx.setLineDash([0.1, 0.07]);
    ctx.lineDashOffset = -this.time * 0.3;
    ctx.shadowColor = C.hl; ctx.shadowBlur = 20 * this.dpr * (this.size / 700);
    roundRect(ctx, -H - 0.02, -H - 0.02, 2 * H + 0.04, 2 * H + 0.04, 0.06); ctx.stroke();
    ctx.restore();
  }

  _quadLabelText(st) {
    switch (st.kind) {
      case 'free': return ['', 's=1 free'];
      case 'held': return [st.who, 's=0 held'];
      case 'contested': return [st.who, 's=0 contested'];
      case 'deadlock': return [st.who, 'DEADLOCK'];
      case 'conflict': return [`${st.who.split(' + ').length} cars`, 'COLLISION'];
      case 'occupied': return [st.who, 'no lock'];
      default: return ['', 'no lock'];
    }
  }

  _drawQuadLabels(sim, hl) {
    const ctx = this.ctx;
    this.screen(ctx);
    const fs = clamp(this.size / 52, 9, 13);
    for (let q = 0; q < 4; q++) {
      const [x, y, w, h] = QUADS[q];
      const st = this._quadState(sim, q);
      // label in the outer corner of each quadrant
      const cx = q === 0 || q === 3 ? x + 0.1 : x + w - 0.1;
      const cy = q === 0 || q === 1 ? y + 0.12 : y + h - 0.12;
      const align = q === 0 || q === 3 ? 'left' : 'right';
      const col = st.kind === 'free' ? C.green : st.kind === 'open' ? C.dim
        : st.kind === 'deadlock' || st.kind === 'conflict' ? C.red : C.amber;
      ctx.textAlign = align; ctx.textBaseline = 'middle';
      ctx.font = `700 ${fs * 1.05}px Overpass, "Segoe UI", sans-serif`;
      ctx.fillStyle = hexA(col, 0.95);
      const top = q < 2;
      const [l1, l2] = this._quadLabelText(st);
      const yy = this.sy(cy) + (top ? 0 : -fs * 1.1);
      const head = l1 && !this.compact ? `Q${q} · ${l1}` : `Q${q}`;
      ctx.fillText(head, this.sx(cx), yy);
      if (!this.compact || this.size > 300) {
        ctx.font = `600 ${fs * 0.8}px "JetBrains Mono", monospace`;
        ctx.fillStyle = hexA(col, 0.75);
        ctx.fillText(l2, this.sx(cx), yy + fs * 1.1);
      }
    }
  }

  // ------------------------------------------------------------------ traffic lights
  _lightState(sim, d, t) {
    if (sim.mode !== 'signal') return { color: 'OFF', remain: 0, total: 1 };
    const my = PHASE[d];
    const pi = sim.phaseInfo;
    if (!pi.phase) return { color: 'RED', remain: 0, total: 1 };
    const rem = Math.max(0, pi.end - Math.max(0, t));
    const c = sim.light[my];
    if (pi.phase === my) {
      if (pi.state === 'GREEN') return { color: 'GREEN', remain: rem, total: GREEN };
      if (pi.state === 'YELLOW') return { color: 'YELLOW', remain: rem, total: YELLOW };
      return { color: 'RED', remain: rem + GREEN + YELLOW + ALL_RED, total: ALL_RED + GREEN + YELLOW + ALL_RED };
    }
    const total = GREEN + YELLOW + ALL_RED;
    if (pi.state === 'GREEN') return { color: c, remain: rem + YELLOW + ALL_RED, total };
    if (pi.state === 'YELLOW') return { color: c, remain: rem + ALL_RED, total };
    return { color: c, remain: rem, total };
  }

  _drawLights(ctx, sim, t) {
    for (const d of DIRS) {
      const pose = lightPose(d);
      const ls = this._lightState(sim, d, t);
      ctx.save();
      ctx.translate(pose.x, pose.y);
      ctx.rotate(pose.a);
      // housing (vertical along the arm)
      roundRect(ctx, -0.075, -0.2, 0.15, 0.4, 0.05);
      ctx.fillStyle = '#05080f'; ctx.fill();
      ctx.strokeStyle = 'rgba(148,180,255,0.25)'; ctx.lineWidth = 0.012; ctx.stroke();
      const lamps = [['RED', C.red, -0.12], ['YELLOW', C.amber, 0], ['GREEN', C.green, 0.12]];
      for (const [name, col, ly] of lamps) {
        const on = ls.color === name;
        ctx.beginPath(); ctx.arc(0, ly, 0.045, 0, Math.PI * 2);
        if (on) {
          ctx.save();
          ctx.shadowColor = col; ctx.shadowBlur = 22 * this.dpr * (this.size / 700);
          ctx.fillStyle = col; ctx.fill();
          ctx.restore();
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          const gg = ctx.createRadialGradient(0, ly, 0, 0, ly, 0.22);
          gg.addColorStop(0, hexA(col, 0.35)); gg.addColorStop(1, hexA(col, 0));
          ctx.fillStyle = gg; ctx.beginPath(); ctx.arc(0, ly, 0.22, 0, Math.PI * 2); ctx.fill();
          ctx.restore();
        } else {
          ctx.fillStyle = hexA(col, ls.color === 'OFF' ? 0.06 : 0.1); ctx.fill();
        }
      }
      ctx.restore();
      // countdown ring (the controller thread stops once every vehicle is done)
      if (ls.color !== 'OFF' && !sim.done) {
        const [ox, oy] = rotate(0.24, 0, { N: 0, E: 1, S: 2, W: 3 }[d]);
        const rx = pose.x + ox * 0 - (d === 'N' ? 0 : 0), ry = pose.y;
        const off = { N: [0, 0.32], E: [-0.32, 0], S: [0, -0.32], W: [0.32, 0] }[d];
        const cx = rx + off[0], cy = ry + off[1];
        const col = ls.color === 'GREEN' ? C.green : ls.color === 'YELLOW' ? C.amber : C.red;
        ctx.beginPath(); ctx.arc(cx, cy, 0.1, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(5,8,15,0.85)'; ctx.fill();
        ctx.strokeStyle = 'rgba(148,180,255,0.15)'; ctx.lineWidth = 0.018; ctx.stroke();
        const frac = clamp(ls.remain / ls.total, 0, 1);
        ctx.beginPath(); ctx.arc(cx, cy, 0.1, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2);
        ctx.strokeStyle = col; ctx.lineWidth = 0.022; ctx.lineCap = 'round'; ctx.stroke(); ctx.lineCap = 'butt';
        this.screen(ctx);
        ctx.font = `600 ${clamp(this.size / 70, 7, 11)}px "JetBrains Mono", monospace`;
        ctx.fillStyle = col; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(Math.ceil(ls.remain)), this.sx(cx), this.sy(cy) + 0.5);
        this.world(ctx);
        void ox; void oy;
      }
    }
  }

  // ------------------------------------------------------------------ cars
  _drawCars(ctx, sim, t, pulse, hl) {
    const order = [...this.cars.entries()].filter(([, c]) => !c.gone);
    for (const [vid, car] of order) {
      const s = sim.vs.get(vid);
      const d = s.v.dir;
      const p = this.pt(vid, car.s);
      const col = DIR_COLORS[d];
      const waiting = s.state === 'waiting' || s.state === 'holding';
      const waited = waiting && s.arrivedAt != null ? Math.max(0, t - s.arrivedAt) : 0;
      const aborted = s.state === 'aborted' && s.arrivedAt != null;
      const inCycle = sim.deadlockChain && sim.deadlockChain.includes(vid);
      ctx.save();
      ctx.globalAlpha = car.alpha * (aborted && !inCycle ? 0.45 : 1);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.a);
      // halo for long waits / hold-and-wait / deadlock
      const halo = inCycle ? C.red : (hl === 'holdwait' && s.state === 'holding') ? C.hl
        : waited > LONG_WAIT ? (waited > LONG_WAIT * 1.75 ? C.red : C.amber) : null;
      if (halo) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const rr = 0.38 + 0.05 * pulse;
        const g = ctx.createRadialGradient(0, 0, 0.05, 0, 0, rr);
        g.addColorStop(0, hexA(halo, 0.45)); g.addColorStop(1, hexA(halo, 0));
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, rr, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        ctx.strokeStyle = hexA(halo, 0.6 + 0.4 * pulse); ctx.lineWidth = 0.018;
        roundRect(ctx, -CAR_L / 2 - 0.04, -CAR_W / 2 - 0.04, CAR_L + 0.08, CAR_W + 0.08, 0.09); ctx.stroke();
      }
      // headlight beams
      if (car.v > 0.05) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const g = ctx.createLinearGradient(CAR_L / 2, 0, CAR_L / 2 + 0.45, 0);
        g.addColorStop(0, 'rgba(255,244,214,0.16)'); g.addColorStop(1, 'rgba(255,244,214,0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.moveTo(CAR_L / 2, -CAR_W * 0.38); ctx.lineTo(CAR_L / 2 + 0.45, -CAR_W * 0.75);
        ctx.lineTo(CAR_L / 2 + 0.45, CAR_W * 0.75); ctx.lineTo(CAR_L / 2, CAR_W * 0.38); ctx.closePath(); ctx.fill();
        ctx.restore();
      }
      // shadow
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      roundRect(ctx, -CAR_L / 2 + 0.02, -CAR_W / 2 + 0.03, CAR_L, CAR_W, 0.07); ctx.fill();
      // body
      const bg = ctx.createLinearGradient(0, -CAR_W / 2, 0, CAR_W / 2);
      bg.addColorStop(0, shade(col, 0.25)); bg.addColorStop(0.5, col); bg.addColorStop(1, shade(col, -0.35));
      ctx.fillStyle = bg;
      roundRect(ctx, -CAR_L / 2, -CAR_W / 2, CAR_L, CAR_W, 0.07); ctx.fill();
      // cabin glass
      ctx.fillStyle = 'rgba(8,12,24,0.82)';
      roundRect(ctx, -CAR_L * 0.2, -CAR_W * 0.36, CAR_L * 0.48, CAR_W * 0.72, 0.04); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      roundRect(ctx, CAR_L * 0.12, -CAR_W * 0.3, CAR_L * 0.1, CAR_W * 0.6, 0.02); ctx.fill();
      // headlights
      ctx.fillStyle = '#fff6dc';
      ctx.fillRect(CAR_L / 2 - 0.025, -CAR_W * 0.42, 0.02, 0.05);
      ctx.fillRect(CAR_L / 2 - 0.025, CAR_W * 0.42 - 0.05, 0.02, 0.05);
      // turn indicator: blinks on the turning side until the car has left the box
      if (s.state !== 'pending' && s.state !== 'done' && !(aborted && !inCycle) && car.s < sClear(s.v.turn)
          && Math.sin((this.time + s.v.index * 0.37) * 9.4) > 0) {
        const side = s.v.turn === 'R' ? 1 : -1;   // local +y is the car's right
        ctx.save();
        ctx.shadowColor = C.amber; ctx.shadowBlur = 8 * this.dpr * (this.size / 700);
        ctx.fillStyle = '#ffc04d';
        ctx.fillRect(CAR_L / 2 - 0.04, side * CAR_W / 2 - 0.02, 0.04, 0.04);
        ctx.fillRect(-CAR_L / 2, side * CAR_W / 2 - 0.02, 0.04, 0.04);
        ctx.restore();
      }
      // tail / brake lights
      const brake = car.braking;
      ctx.save();
      if (brake) { ctx.shadowColor = C.red; ctx.shadowBlur = 10 * this.dpr * (this.size / 700); }
      ctx.fillStyle = brake ? '#ff3b5c' : 'rgba(255,70,100,0.45)';
      ctx.fillRect(-CAR_L / 2 + 0.005, -CAR_W * 0.42, 0.022, 0.06);
      ctx.fillRect(-CAR_L / 2 + 0.005, CAR_W * 0.42 - 0.06, 0.022, 0.06);
      ctx.restore();
      ctx.restore();
    }
  }

  _drawCarLabels(sim, t) {
    const ctx = this.ctx;
    this.screen(ctx);
    const fs = clamp(this.size / 64, 8, 11);
    ctx.font = `600 ${fs}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const [vid, car] of this.cars) {
      if (car.gone || car.alpha < 0.3) continue;
      const s = sim.vs.get(vid);
      const p = this.pt(vid, car.s);
      const x = this.sx(p.x), y = this.sy(p.y) - this.scale * 0.24;
      if (x < -20 || x > this.w + 20 || y < -20 || y > this.h + 20) continue;
      const waiting = (s.state === 'waiting' || s.state === 'holding') && s.arrivedAt != null;
      const waited = waiting ? Math.max(0, t - s.arrivedAt) : 0;
      let label = vid;
      let col = 'rgba(231,236,247,0.9)';
      let bgc = 'rgba(6,10,20,0.9)';
      if (waited >= 5) {
        label = `${vid} ${waited.toFixed(0)}s`;
        if (waited > LONG_WAIT) { col = waited > LONG_WAIT * 1.75 ? C.red : C.amber; bgc = 'rgba(30,16,8,0.85)'; }
      }
      const w = ctx.measureText(label).width + fs * 0.9;
      ctx.globalAlpha = car.alpha;
      roundRect(ctx, x - w / 2, y - fs * 0.75, w, fs * 1.5, fs * 0.75);
      ctx.fillStyle = bgc; ctx.fill();
      ctx.strokeStyle = 'rgba(148,180,255,0.18)'; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = col; ctx.fillText(label, x, y + 0.5);
      ctx.globalAlpha = 1;
    }
  }

  // ------------------------------------------------------------------ wait-for graph
  _drawWaitFor(ctx, sim, hl) {
    let edges = [];
    let deadlock = false;
    if (sim.deadlockDetail) {
      deadlock = true;
      const det = sim.deadlockDetail;
      edges = det.map((d) => [d.vid, det.find((x) => x.holds === d.wants)?.vid]).filter((e) => e[1]);
    } else {
      // one arrow per lane (the front waiter) keeps the graph readable
      const seen = new Set();
      for (const [vid, q] of sim.wanting) {
        const h = sim.holder.get(q);
        const key = `${vid[0]}>${q}`;
        if (h && h !== vid && !seen.has(key)) { seen.add(key); edges.push([vid, h]); }
      }
    }
    if (!edges.length) return;
    const emph = hl === 'circular' || hl === 'holdwait';
    for (const [a, b] of edges) {
      const ca = this.cars.get(a), cb = this.cars.get(b);
      if (!ca || !cb) continue;
      const pa = this.pt(a, ca.s), pb = this.pt(b, cb.s);
      const dx = pb.x - pa.x, dy = pb.y - pa.y;
      const len = Math.hypot(dx, dy) || 1;
      // curve outward from the centre so a cycle reads as a ring
      const mx = (pa.x + pb.x) / 2, my = (pa.y + pb.y) / 2;
      const nx = -dy / len, ny = dx / len;
      const outward = (mx * nx + my * ny) > 0 ? 1 : -1;
      const bend = Math.min(0.35, len * 0.3) * outward;
      const cx = mx + nx * bend, cy = my + ny * bend;
      const sh = 0.2 / len, eh = 1 - 0.24 / len;
      const P = (u) => ({ x: (1 - u) * (1 - u) * pa.x + 2 * (1 - u) * u * cx + u * u * pb.x, y: (1 - u) * (1 - u) * pa.y + 2 * (1 - u) * u * cy + u * u * pb.y });
      const col = deadlock ? C.red : C.amber;
      ctx.save();
      ctx.strokeStyle = col; ctx.lineWidth = deadlock || emph ? 0.03 : 0.02;
      ctx.shadowColor = col; ctx.shadowBlur = (deadlock ? 18 : 10) * this.dpr * (this.size / 700);
      ctx.setLineDash([0.07, 0.05]);
      ctx.lineDashOffset = this.reducedMotion ? 0 : -this.time * 0.5;
      ctx.beginPath();
      const s0 = P(sh); ctx.moveTo(s0.x, s0.y);
      for (let u = sh; u <= eh; u += 0.04) { const q = P(u); ctx.lineTo(q.x, q.y); }
      const e = P(eh); ctx.lineTo(e.x, e.y);
      ctx.stroke();
      ctx.setLineDash([]);
      // arrow head
      const e2 = P(eh - 0.05);
      const ang = Math.atan2(e.y - e2.y, e.x - e2.x);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(e.x + Math.cos(ang) * 0.07, e.y + Math.sin(ang) * 0.07);
      ctx.lineTo(e.x + Math.cos(ang + 2.5) * 0.07, e.y + Math.sin(ang + 2.5) * 0.07);
      ctx.lineTo(e.x + Math.cos(ang - 2.5) * 0.07, e.y + Math.sin(ang - 2.5) * 0.07);
      ctx.closePath(); ctx.fill();
      ctx.restore();
    }
    if (deadlock && this.deadlockAt != null) {
      // ring that pulses through the four stuck vehicles
      const k = clamp((this.time - this.deadlockAt) / 0.6, 0, 1);
      ctx.save();
      ctx.globalAlpha = 0.5 * easeOut(k);
      ctx.strokeStyle = C.red; ctx.lineWidth = 0.012;
      ctx.setLineDash([0.02, 0.05]);
      ctx.lineDashOffset = this.reducedMotion ? 0 : this.time * 0.2;
      ctx.beginPath(); ctx.arc(0, 0, 0.42 + 0.03 * Math.sin(this.time * 4), 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }
  }

  _drawBursts(ctx) {
    for (const b of this.bursts) {
      const k = b.age / b.life;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      // shock ring
      ctx.strokeStyle = hexA(C.red, 0.8 * (1 - k)); ctx.lineWidth = 0.03 * (1 - k) + 0.005;
      ctx.beginPath(); ctx.arc(b.x, b.y, 0.08 + easeOut(k) * 0.5, 0, Math.PI * 2); ctx.stroke();
      // flash core
      const g = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, 0.35);
      g.addColorStop(0, `rgba(255,220,200,${0.9 * Math.max(0, 1 - k * 2.2)})`);
      g.addColorStop(0.35, hexA(C.red, 0.5 * Math.max(0, 1 - k * 1.6)));
      g.addColorStop(1, hexA(C.red, 0));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(b.x, b.y, 0.35, 0, Math.PI * 2); ctx.fill();
      // sparks
      for (const p of b.parts) {
        const tt = b.age;
        const px = b.x + p.vx * tt * (1 - tt * 0.4), py = b.y + p.vy * tt * (1 - tt * 0.4);
        ctx.fillStyle = k < 0.4 ? `rgba(255,230,180,${1 - k})` : hexA(C.amber, 1 - k);
        ctx.beginPath(); ctx.arc(px, py, p.r * (1 - k), 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }
  }

  /** Screen-space position (css px) of a vehicle, for DOM overlays. */
  carScreenPos(sim, vid) {
    const c = this.cars.get(vid);
    if (!c) return null;
    const p = this.pt(vid, c.s);
    return { x: this.sx(p.x), y: this.sy(p.y) };
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const f = (c) => Math.round(amt >= 0 ? c + (255 - c) * amt : c * (1 + amt));
  r = f(r); g = f(g); b = f(b);
  return `rgb(${r},${g},${b})`;
}

export { S_STOP, S_HOLD, S_CLEAR };
