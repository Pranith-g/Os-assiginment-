// Semaphore timeline: a Gantt chart of who held each quadrant over time.
// Built from the interval trace of a full headless run of the focused mode, so the whole
// run is visible at once; the part after the playhead is dimmed. Click or drag to seek.
import { DIRS } from '../engine/constants.js';
import { DIR_COLORS } from '../render/renderer.js';

const C = { red: '#ff4d6d', amber: '#ffb547', green: '#3cf2a0', dim: '#7f8aa8', grid: 'rgba(148,180,255,0.08)', text: '#9aa6c2', bg: '#0d1322' };
const ROW = 26, LIGHT_ROW = 16, AXIS = 20, LEFT = 46, RIGHT = 10, TOP = 6;

const hexA = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

export class Timeline {
  constructor(canvas, tip, { onSeek } = {}) {
    this.canvas = canvas; this.tip = tip; this.onSeek = onSeek;
    this.ctx = canvas.getContext('2d');
    this.t = 0; this.hover = null; this.dragging = false;
    canvas.addEventListener('pointerdown', (e) => { this.dragging = true; canvas.setPointerCapture(e.pointerId); this._seekAt(e); });
    canvas.addEventListener('pointermove', (e) => { if (this.dragging) this._seekAt(e); this._hoverAt(e); });
    canvas.addEventListener('pointerup', () => { this.dragging = false; });
    canvas.addEventListener('pointerleave', () => { this.hover = null; this.tip.hidden = true; this.dirty = true; });
    canvas.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault(); e.stopPropagation();
      this.onSeek?.(Math.max(0, Math.min(this.end, this.t + (e.key === 'ArrowRight' ? 2 : -2))));
    });
  }

  /** sim: a Simulation that has been run to completion. */
  setRun(sim) {
    this.mode = sim.mode;
    const dl = sim.log.find((l) => l.type === 'DEADLOCK');
    this.deadlockT = dl ? dl.t : null;
    this.chain = new Set(sim.deadlockChain || []);
    const lastTo = Math.max(0, ...sim.trace.map((x) => x.to ?? 0));
    this.end = this.deadlockT != null ? this.deadlockT + 8 : Math.max(10, Math.ceil(lastTo + 2));
    this.entered = new Map([...sim.vs.values()].map((s) => [s.v.id, s.enteredAt]));
    this.items = sim.trace.filter((x) => (this.mode === 'unsafe' ? x.kind === 'occupy' : x.kind === 'hold'));
    // overlaps (collisions) per quadrant, unsafe only
    this.overlaps = [];
    if (this.mode === 'unsafe') {
      for (let q = 0; q < 4; q++) {
        const iv = this.items.filter((x) => x.q === q);
        for (let i = 0; i < iv.length; i++) for (let j = i + 1; j < iv.length; j++) {
          const a = Math.max(iv[i].from, iv[j].from), b = Math.min(iv[i].to, iv[j].to);
          if (b > a) this.overlaps.push({ q, from: a, to: b, vids: [iv[i].vid, iv[j].vid] });
        }
      }
    }
    // light phases from the SIGNAL log lines
    this.phases = [];
    const sig = sim.log.filter((l) => l.type === 'SIGNAL');
    sig.forEach((l, i) => this.phases.push({ phase: l.phase, state: l.state, from: l.t, to: sig[i + 1]?.t ?? sim.endTime ?? l.t }));
    this.hasLight = this.phases.length > 0;
    const h = TOP + (this.hasLight ? LIGHT_ROW + 6 : 0) + 4 * ROW + AXIS;
    this.canvas.style.height = `${h}px`;
    this.cssH = h;
    this.canvas.setAttribute('aria-label', this._summary());
    this.w = 0; this.dirty = true;
  }

  _summary() {
    const n = new Set(this.items.map((x) => x.vid)).size;
    if (this.mode === 'unsafe') return `Timeline: ${this.overlaps.length} overlapping quadrant uses (collisions) over ${this.end.toFixed(0)} s.`;
    if (this.deadlockT != null) return `Timeline: four cars each hold one quadrant from the start and are stuck; deadlock detected at ${this.deadlockT.toFixed(1)} s.`;
    return `Timeline: ${n} cars held quadrant semaphores over ${this.end.toFixed(0)} s, never two at once in the same quadrant. Use left and right arrows to seek.`;
  }

  _x(t) { return LEFT + (t / this.end) * (this.w - LEFT - RIGHT); }
  _t(x) { return Math.max(0, Math.min(this.end, ((x - LEFT) / (this.w - LEFT - RIGHT)) * this.end)); }
  _rowY(q) { return TOP + (this.hasLight ? LIGHT_ROW + 6 : 0) + q * ROW; }

  _seekAt(e) {
    const r = this.canvas.getBoundingClientRect();
    if (e.clientX - r.left < LEFT - 6) return;
    this.onSeek?.(this._t(e.clientX - r.left));
  }

  _hoverAt(e) {
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const t = this._t(x);
    let hit = null;
    for (let q = 0; q < 4; q++) {
      const y0 = this._rowY(q);
      if (y < y0 || y > y0 + ROW) continue;
      const ov = this.overlaps.find((o) => o.q === q && t >= o.from && t <= o.to);
      if (ov) { hit = `Q${q} · COLLISION · ${ov.vids.join(' + ')} · ${ov.from.toFixed(1)}–${ov.to.toFixed(1)} s`; break; }
      const it = this.items.find((o) => o.q === q && t >= o.from && t <= this._to(o));
      if (it) {
        const stuck = this._stuck(it);
        hit = `Q${q} · ${it.vid} ${this.mode === 'unsafe' ? 'inside' : 'holds'} · ${it.from.toFixed(1)}–${stuck ? 'stuck' : `${it.to.toFixed(1)} s`}`;
      }
    }
    if (!hit && this.hasLight && y >= TOP && y <= TOP + LIGHT_ROW) {
      const p = this.phases.find((o) => t >= o.from && t < o.to);
      if (p) hit = p.state === 'ALLRED' ? `All red clearance · ${p.from.toFixed(0)}–${p.to.toFixed(0)} s` : `${p.phase} ${p.state} · ${p.from.toFixed(0)}–${p.to.toFixed(0)} s`;
    }
    this.hover = hit;
    if (hit) {
      this.tip.textContent = hit;
      this.tip.hidden = false;
      const tw = this.tip.offsetWidth;
      this.tip.style.left = `${Math.max(0, Math.min(r.width - tw, x - tw / 2))}px`;
      this.tip.style.top = `${Math.max(0, y - 34)}px`;
    } else this.tip.hidden = true;
  }

  _stuck(it) { return this.deadlockT != null && this.chain.has(it.vid) && (it.to == null || it.to >= this.deadlockT - 1e-9); }
  _to(it) { return this._stuck(it) ? this.end : it.to ?? this.end; }

  draw(t) {
    if (!this.items) return;
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.floor(rect.width), dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (!w) return;
    if (w !== this.w || dpr !== this.dpr) {
      this.w = w; this.dpr = dpr;
      this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(this.cssH * dpr);
      this.dirty = true;
    }
    const tt = Math.max(0, Math.min(this.end, t));
    if (!this.dirty && Math.abs(tt - this.t) < 0.02) return;
    this.t = tt; this.dirty = false;
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, this.cssH);
    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.textBaseline = 'middle';

    // grid + axis
    const step = this.end > 80 ? 20 : this.end > 40 ? 10 : 5;
    const axisY = this._rowY(4) + 4;
    ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
    ctx.fillStyle = C.text; ctx.textAlign = 'center';
    for (let s = 0; s <= this.end + 1e-9; s += step) {
      const x = Math.round(this._x(s)) + 0.5;
      ctx.beginPath(); ctx.moveTo(x, TOP); ctx.lineTo(x, axisY); ctx.stroke();
      ctx.fillText(`${s}s`, Math.min(w - 14, Math.max(LEFT + 8, x)), axisY + 9);
    }
    // row labels
    ctx.textAlign = 'left';
    if (this.hasLight) { ctx.fillStyle = C.text; ctx.fillText('Light', 4, TOP + LIGHT_ROW / 2); }
    for (let q = 0; q < 4; q++) {
      const y = this._rowY(q);
      ctx.fillStyle = '#e7ecf7'; ctx.fillText(`Q${q}`, 4, y + ROW / 2);
      ctx.fillStyle = 'rgba(148,180,255,0.04)'; ctx.fillRect(LEFT, y + 2, w - LEFT - RIGHT, ROW - 4);
    }

    // light phases
    for (const p of this.phases) {
      const x0 = this._x(p.from), x1 = this._x(p.to);
      const col = p.state === 'GREEN' ? C.green : p.state === 'YELLOW' ? C.amber : C.red;
      ctx.fillStyle = hexA(col, p.state === 'ALLRED' ? 0.35 : 0.7);
      ctx.fillRect(x0, TOP + 2, Math.max(1, x1 - x0 - 1), LIGHT_ROW - 4);
      if (p.state === 'GREEN' && x1 - x0 > 26) { ctx.fillStyle = '#05070d'; ctx.font = '700 10px "JetBrains Mono", monospace'; ctx.fillText(p.phase, x0 + 4, TOP + LIGHT_ROW / 2); ctx.font = '600 11px "JetBrains Mono", monospace'; }
    }

    // bars
    for (const it of this.items) {
      const y = this._rowY(it.q) + 4, h = ROW - 8;
      const x0 = this._x(it.from), x1 = this._x(this._to(it));
      const col = DIR_COLORS[it.vid[0]];
      const stuck = this._stuck(it);
      if (stuck) {
        ctx.fillStyle = hexA(C.red, 0.28); ctx.fillRect(x0, y, x1 - x0, h);
        ctx.save(); ctx.beginPath(); ctx.rect(x0, y, x1 - x0, h); ctx.clip();
        ctx.strokeStyle = hexA(C.red, 0.55); ctx.lineWidth = 2;
        for (let x = x0 - h; x < x1; x += 8) { ctx.beginPath(); ctx.moveTo(x, y + h); ctx.lineTo(x + h, y); ctx.stroke(); }
        ctx.restore();
        ctx.strokeStyle = C.red; ctx.lineWidth = 1.5; ctx.strokeRect(x0 + 0.75, y + 0.75, x1 - x0 - 1.5, h - 1.5);
      } else if (this.mode === 'unsafe') {
        ctx.fillStyle = hexA(col, 0.5); ctx.fillRect(x0, y, Math.max(2, x1 - x0 - 1), h);
      } else {
        // held while still waiting for the second quadrant (hold and wait) = outline only,
        // held while crossing = solid
        const ent = this.entered.get(it.vid);
        const xe = ent != null ? Math.max(x0, Math.min(x1, this._x(ent))) : x1;
        if (xe > x0) { ctx.fillStyle = hexA(col, 0.16); ctx.fillRect(x0, y, xe - x0, h); ctx.strokeStyle = hexA(col, 0.8); ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, y + 0.5, xe - x0 - 1, h - 1); }
        ctx.fillStyle = hexA(col, 0.85); ctx.fillRect(xe, y, Math.max(2, x1 - xe - 1), h);
      }
      if (x1 - x0 > 30 && this.mode !== 'unsafe') {
        ctx.fillStyle = stuck ? '#ffd0d8' : this.mode === 'unsafe' ? '#e7ecf7' : '#05070d';
        const ent = this.entered.get(it.vid);
        const solidStart = ent != null ? this._x(ent) : x0;
        if (!stuck && this.mode !== 'unsafe' && solidStart - x0 > 30) ctx.fillStyle = hexA(col, 1);
        ctx.fillText(stuck ? `${it.vid} stuck` : it.vid, x0 + 4, y + h / 2 + 1);
      }
    }
    // collisions
    for (const o of this.overlaps) {
      const y = this._rowY(o.q) + 2;
      const x0 = this._x(o.from), x1 = this._x(o.to);
      ctx.fillStyle = C.red; ctx.fillRect(x0, y, Math.max(2, x1 - x0), ROW - 4);
    }
    if (this.deadlockT != null) {
      const x = this._x(this.deadlockT);
      ctx.strokeStyle = C.red; ctx.setLineDash([4, 3]); ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x, TOP); ctx.lineTo(x, axisY); ctx.stroke(); ctx.setLineDash([]);
    }

    // future dimmed, playhead
    const px = this._x(this.t);
    ctx.fillStyle = hexA(C.bg, 0.62);
    ctx.fillRect(px, TOP, w - RIGHT - px, axisY - TOP);
    ctx.strokeStyle = '#38e1ff'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(px, TOP - 2); ctx.lineTo(px, axisY); ctx.stroke();
    ctx.fillStyle = '#38e1ff';
    ctx.beginPath(); ctx.moveTo(px - 5, TOP - 4); ctx.lineTo(px + 5, TOP - 4); ctx.lineTo(px, TOP + 3); ctx.closePath(); ctx.fill();
  }
}

export { DIRS };
