import './styles.css';
import { makeVehicles } from './engine/vehicles.js';
import { Simulation, runHeadless } from './engine/sim.js';
import { MODES, DIRS, PHASE, MIXED_RIGHT_SHARE, needsOf } from './engine/constants.js';
import { Renderer, DIR_COLORS } from './render/renderer.js';
import { EventLog } from './ui/log.js';
import { CountUp } from './ui/countup.js';
import { Compare, MODE_NAMES } from './ui/compare.js';
import { TERMS, TEACHER } from './ui/content.js';
import { Timeline } from './ui/timeline.js';

const $ = (id) => document.getElementById(id);
const SPEEDS = [0.5, 1, 2, 3, 4];
const BASE_RATE = 2;      // simulated seconds per real second at 1x
const PRE_ROLL = 4.0;     // cars drive in before t = 0 (must exceed SPAWN_LEAD so the first cars reach the stop line on time)
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

const state = {
  mode: 'signal', view: 'single', seed: 7, speedIdx: 1, playing: true, teacher: false,
  t: -PRE_ROLL, stepping: null, highlight: null, ended: false,
};
state.turns = 'left';   // 'left' | 'mixed'
const newVehicles = () => makeVehicles(state.seed, state.turns === 'mixed' ? MIXED_RIGHT_SHARE : 0);
let vehicles = newVehicles();
let results = {};
let headless = {};   // full runs per mode, for the timeline
let r3d = null;      // shared 3D renderer (one WebGL context for the page)
let runs = [];

// ------------------------------------------------------------------ setup helpers
function computeResults() {
  headless = Object.fromEntries(MODES.map((m) => [m, runHeadless(m, vehicles)]));
  results = Object.fromEntries(MODES.map((m) => [m, headless[m].summary]));
  compare.setResults(results, state.seed, state.turns === 'mixed');
}

function makeRun(mode, canvas, compact) {
  const renderer = new Renderer(canvas, { compact, reducedMotion: reducedMotion.matches });
  const run = { mode, canvas, renderer, sim: new Simulation(mode, vehicles), flags: {}, el: canvas.closest('.mini') };
  renderer.highlight = state.highlight;
  renderer.onCollision = (ev) => onCollision(run, ev);
  return run;
}

function makeRun3d(mode) {
  r3d.reset();
  r3d.reducedMotion = reducedMotion.matches;
  const run = { mode, canvas: $('canvas-3d'), renderer: r3d, sim: new Simulation(mode, vehicles), flags: {}, el: null };
  r3d.highlight = state.highlight;
  r3d.onCollision = (ev) => onCollision(run, ev);
  return run;
}

function buildRuns() {
  if (state.view === '3d') {
    runs = [makeRun3d(state.mode)];
  } else if (state.view === 'single') {
    runs = [makeRun(state.mode, $('main-canvas'), false)];
  } else {
    const wrap = $('grid-wrap');
    wrap.innerHTML = '';
    runs = MODES.map((m) => {
      const el = document.createElement('div');
      el.className = 'mini'; el.tabIndex = 0; el.dataset.mode = m;
      el.setAttribute('role', 'button');
      el.setAttribute('aria-label', `${MODE_NAMES[m]} mode, click to focus`);
      el.innerHTML = `<div class="mini-canvas"><canvas></canvas></div>
        <div class="mini-head"><span class="chip mode-chip" data-mode="${m}">${MODE_NAMES[m]}</span><span class="mini-status">running</span></div>
        <div class="mini-stats"><span>crossed <b data-s="crossed">0</b></span><span class="${m === 'unsafe' ? 'bad' : ''}">collisions <b data-s="coll">0</b></span><span>avg <b data-s="avg">0.0</b>s</span></div>`;
      el.addEventListener('click', () => setMode(m, { restart: false }));
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setMode(m, { restart: false }); } });
      wrap.appendChild(el);
      return makeRun(m, el.querySelector('canvas'), true);
    });
  }
}

function focused() { return runs.find((r) => r.mode === state.mode) || runs[0]; }

function restart() {
  state.t = -PRE_ROLL; state.stepping = null; state.ended = false;
  hideTeacher();
  buildRuns();
  log.reset();
  buildRoster();
  lastCollisionShown = 0;
  $('banner').classList.remove('show'); $('banner').hidden = true;
  $('done-toast').hidden = true;
  $('coll-num').textContent = '0';
  for (const c of Object.values(counters)) c.set(0, true);
  setPlaying(true);
  updateChrome();
  updatePanels(true);
  updateTimeline();
}

// ------------------------------------------------------------------ timeline
const TL_SUB = {
  unsafe: 'Who was inside each quadrant. Red = two cars in the same quadrant at once (a collision). Click or drag to jump.',
  deadlock: 'Each car takes its first quadrant at t = 0 and never gets its second. Click or drag to jump.',
  ordered: 'Who held each quadrant semaphore. Outlined = held while waiting for the second quadrant. Click or drag to jump.',
  signal: 'Who held each quadrant semaphore, under the light phases. No two cars ever share a row. Click or drag to jump.',
};
function updateTimeline() {
  if (!headless[state.mode]) return;
  timeline.setRun(headless[state.mode].sim);
  $('tl-sub').textContent = TL_SUB[state.mode];
  $('tl-legend').dataset.mode = state.mode;
}

/** Jump to simulated time `target`: restart and fast-forward (the engine is deterministic). */
function seek(target) {
  const wasPlaying = state.playing && !state.ended;
  restart();
  while (state.t < target) {
    state.t = Math.min(target, state.t + 0.05);
    for (const r of runs) { if (state.t >= 0) r.sim.advanceTo(state.t); r.renderer.update(r.sim, state.t, 0.05); }
  }
  // do not replay teacher pauses for moments that are already behind us
  for (const r of runs) {
    const sim = r.sim;
    r.flags.collision = sim.collisionEvents.length > 0;
    r.flags.deadlock = !!sim.deadlockChain;
    r.flags.ew = sim.log.some((l) => l.type === 'SIGNAL' && l.phase === 'EW' && l.state === 'GREEN');
  }
  setPlaying(wasPlaying);
  updatePanels(true);
}

// ------------------------------------------------------------------ chrome
function updateChrome() {
  document.querySelectorAll('.mode').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === state.mode)));
  positionGlider();
  $('hud-mode').textContent = MODE_NAMES[state.mode]; $('hud-mode').dataset.mode = state.mode;
  $('metrics-mode').textContent = MODE_NAMES[state.mode];
  document.querySelectorAll('.vt').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === state.view)));
  const solo = state.view !== 'grid';
  $('single-wrap').hidden = !solo;
  $('grid-wrap').hidden = solo;
  const is3d = state.view === '3d';
  $('single-wrap').classList.toggle('single-3d', is3d);
  for (const id of ['canvas-3d', 'labels-3d', 'cam-presets']) $(id).hidden = !is3d;
  $('main-canvas').setAttribute('aria-hidden', String(is3d));
  $('coll-counter').hidden = !(solo && state.mode === 'unsafe');
  for (const r of runs) if (r.el) r.el.classList.toggle('focused', r.mode === state.mode);
}

function positionGlider() {
  const sel = document.querySelector('.mode[aria-selected="true"]');
  const g = document.querySelector('.mode-glider');
  if (!sel || !g) return;
  g.style.width = `${sel.offsetWidth}px`;
  g.style.transform = `translateX(${sel.offsetLeft - 5}px)`;
}

function setMode(m, { restart: doRestart = true } = {}) {
  const changed = m !== state.mode;
  state.mode = m;
  if (state.view !== 'grid' && (changed || doRestart)) { restart(); return; }
  log.reset();
  updateChrome();
  updatePanels(true);
  updateTimeline();
}

async function setView(v) {
  if (v === state.view) return;
  if (v !== '3d') setExpanded(false);
  if (v === '3d' && !(await ensure3D())) return;
  state.view = v;
  restart();
}

// Three.js is loaded only when the 3D view is first opened, so the 2D page stays light.
async function ensure3D() {
  if (r3d) return true;
  const loading = $('loading-3d');
  loading.hidden = false; loading.textContent = 'Loading 3D…';
  $('single-wrap').hidden = false;
  try {
    const { Renderer3D } = await import('./render/renderer3d.js');
    r3d = new Renderer3D($('canvas-3d'), $('labels-3d'), { reducedMotion: reducedMotion.matches });
    r3d.intro();
    loading.hidden = true;
    return true;
  } catch (err) {
    console.error(err);
    loading.textContent = '3D needs WebGL, which this browser has turned off. Showing the 2D view.';
    setTimeout(() => { loading.hidden = true; }, 3500);
    document.querySelector('.vt[data-view="3d"]').disabled = true;
    return false;
  }
}

function setPlaying(p) {
  state.playing = p;
  for (const b of [$('btn-play'), $('xhud-play')]) {
    b.classList.toggle('paused', !p);
    b.setAttribute('aria-label', p ? 'Pause' : 'Play');
  }
}

// ------------------------------------------------------------------ turns (left only / mixed)
function setTurnsUI(t) {
  state.turns = t;
  document.querySelectorAll('[data-turns]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.turns === t)));
}
function setTurns(t) {
  if (t === state.turns) return;
  setTurnsUI(t);
  vehicles = newVehicles();
  computeResults();
  restart();
}

// ------------------------------------------------------------------ 3D full-screen view
// Clicking or dragging the 3D scene grows it to fill the window. Clicking empty space,
// Esc, the close button or 10 s without any input shrinks it back into the page.
let expanded = false, lastActivity = 0, placeholder = null;
const IDLE_MS = 10000;
function setExpanded(on) {
  if (on === expanded || (on && state.view !== '3d')) return;
  const wrap = $('single-wrap');
  const animate = !reducedMotion.matches;
  expanded = on;
  document.body.classList.toggle('x3d', on);
  // FLIP: the box jumps to its final size at once (so the 3D renderer resizes once, not on
  // every animation frame), then a GPU-only transform animates it from where it was.
  const flipFrom = (r) => `translate(${r.left}px, ${r.top}px) scale(${r.width / innerWidth}, ${r.height / innerHeight})`;
  if (on) {
    lastActivity = performance.now();
    const r = wrap.getBoundingClientRect();
    placeholder = document.createElement('div');
    placeholder.className = 'canvas-wrap x-placeholder';
    placeholder.style.height = `${r.height}px`;
    wrap.before(placeholder);
    wrap.classList.add('expanded');
    if (animate) {
      wrap.style.transform = flipFrom(r);
      void wrap.offsetWidth;
      wrap.classList.add('x-anim');
      wrap.style.transform = '';
    }
    $('xhud').setAttribute('aria-hidden', 'false');
    updateHud(focused().sim);
  } else {
    const r = placeholder.getBoundingClientRect();
    $('xhud').setAttribute('aria-hidden', 'true');
    $('car-tip').hidden = true;
    const done = () => {
      wrap.classList.remove('expanded', 'x-anim', 'x-out');
      wrap.removeAttribute('style');
      placeholder?.remove(); placeholder = null;
    };
    if (animate) {
      wrap.classList.add('x-anim', 'x-out');
      wrap.style.transform = flipFrom(r);
      setTimeout(done, 460);
    } else done();
  }
}
setInterval(() => { if (expanded && performance.now() - lastActivity > IDLE_MS) setExpanded(false); }, 500);

const DIR_NAMES = { N: 'north', E: 'east', S: 'south', W: 'west' };
const STATE_TEXT = { pending: 'on its way', waiting: 'waiting at the stop line', holding: 'holding its first quadrant', crossing: 'crossing', done: 'crossed', aborted: 'stuck' };
function carTip(vid, x, y) {
  const tip = $('car-tip');
  const sim = focused().sim;
  const s = sim.vs.get(vid);
  if (!vid || !s) { tip.hidden = true; return; }
  const [q1, q2] = needsOf(s.v);
  const waited = s.wait != null ? `waited ${s.wait.toFixed(1)} s`
    : s.arrivedAt != null && (s.state === 'waiting' || s.state === 'holding') ? `waiting ${Math.max(0, state.t - s.arrivedAt).toFixed(0)} s` : '';
  const stuck = sim.deadlockChain?.includes(vid) ? 'stuck in the deadlock' : STATE_TEXT[s.state];
  tip.innerHTML = `<b style="color:${DIR_COLORS[s.v.dir]}">${vid}</b> from the ${DIR_NAMES[s.v.dir]}, turning ${s.v.turn === 'R' ? 'right' : 'left'}<br>
    <span>${stuck}${waited ? ' · ' + waited : ''}</span><br><span class="dim">needs Q${q1} → Q${q2} · ${s.v.speed.toFixed(1)} km/h</span>${s.holds.length ? `<br><span class="amber">holds ${s.holds.map((q) => 'Q' + q).join(', ')}</span>` : ''}
    <span class="tip-hint">Click to ride along</span>`;
  tip.hidden = false;
  const wr = $('single-wrap').getBoundingClientRect();
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  tip.style.transform = `translate(${Math.min(wr.width - tw - 8, Math.max(8, x - wr.left + 14))}px, ${Math.min(wr.height - th - 8, Math.max(8, y - wr.top + 14))}px)`;
}


function setSpeed(i) {
  state.speedIdx = i;
  const el = $('speed');
  el.value = String(i);
  const label = `${SPEEDS[i]}x`;
  $('speed-out').textContent = label;
  el.setAttribute('aria-valuetext', label);
  el.style.setProperty('--fill', `${(i / (SPEEDS.length - 1)) * 100}%`);
}

// ------------------------------------------------------------------ panels
const counters = {};
document.querySelectorAll('[data-metric]').forEach((el) => {
  const k = el.dataset.metric;
  counters[k] = new CountUp(el, k === 'avg' || k === 'max' || k === 'vpm' ? 1 : 0);
});
const dirRows = $('dir-rows');
const dirEls = {};
for (const d of DIRS) {
  const row = document.createElement('div');
  row.className = 'dw-row';
  row.innerHTML = `<span class="d" style="color:${DIR_COLORS[d]}">${d}</span><span class="dw-track"><span class="dw-fill" style="background:${DIR_COLORS[d]}"></span></span><span class="v">0.0s</span>`;
  dirRows.appendChild(row);
  dirEls[d] = { fill: row.querySelector('.dw-fill'), v: row.querySelector('.v') };
}

function liveStats(sim, t) {
  const crossed = sim.results.filter((r) => r.status === 'crossed');
  const waits = crossed.map((r) => r.wait);
  const per = Object.fromEntries(DIRS.map((d) => {
    const w = crossed.filter((r) => r.dir === d).map((r) => r.wait);
    return [d, w.length ? w.reduce((a, b) => a + b, 0) / w.length : 0];
  }));
  const span = sim.endTime ?? Math.max(0, t);
  return {
    crossed: crossed.length, collisions: sim.collisions,
    avg: waits.length ? waits.reduce((a, b) => a + b, 0) / waits.length : 0,
    max: waits.length ? Math.max(...waits) : 0,
    vpm: span > 0.5 ? (60 * crossed.length) / span : 0, per,
  };
}

let lastPanel = 0;
function updatePanels(force = false) {
  const now = performance.now();
  if (!force && now - lastPanel < 90) return;
  lastPanel = now;
  const run = focused();
  const sim = run.sim;
  const st = liveStats(sim, state.t);
  counters.crossed.set(st.crossed); counters.collisions.set(st.collisions);
  counters.avg.set(st.avg); counters.max.set(st.max); counters.vpm.set(st.vpm);
  document.querySelector('.danger-kpi').classList.toggle('hot', st.collisions > 0);
  const maxDir = Math.max(30, ...Object.values(st.per));
  for (const d of DIRS) {
    dirEls[d].fill.style.width = `${(st.per[d] / maxDir) * 100}%`;
    dirEls[d].v.textContent = `${st.per[d].toFixed(1)}s`;
  }
  log.sync(sim.log);
  updateSemTable(sim);
  updateRoster(sim);
  updateHud(sim);
  // progress
  const end = results[state.mode]?.time || 60;
  $('progress-bar').style.width = `${Math.max(0, Math.min(100, (state.t / end) * 100))}%`;
  // minis
  for (const r of runs) {
    if (!r.el) continue;
    const s = liveStats(r.sim, state.t);
    r.el.querySelector('[data-s="crossed"]').textContent = `${s.crossed}/${r.sim.vehicles.length}`;
    r.el.querySelector('[data-s="coll"]').textContent = String(s.collisions);
    r.el.querySelector('[data-s="avg"]').textContent = s.avg.toFixed(1);
    const status = r.el.querySelector('.mini-status');
    let txt = 'running', cls = '';
    if (r.sim.deadlockChain) { txt = 'deadlock'; cls = 'bad'; }
    else if (r.sim.collisions > 0) { txt = `${r.sim.collisions} collisions`; cls = 'bad'; }
    if (r.sim.done && !r.sim.deadlockChain) { txt = r.sim.collisions ? `done · ${r.sim.collisions} hits` : 'all crossed'; cls = r.sim.collisions ? 'bad' : 'ok'; }
    status.textContent = txt; status.className = `mini-status ${cls}`;
    r.el.classList.toggle('alarm', !!r.sim.deadlockChain);
  }
}

// ------------------------------------------------------------------ vehicle roster
const ARROW = { L: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M9 11V6.5a2 2 0 0 0-2-2H3m0 0 2.2-2.2M3 4.5l2.2 2.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  R: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 11V6.5a2 2 0 0 1 2-2h4m0 0L6.8 2.3M9 4.5 6.8 6.7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' };
let rosterEls = new Map();
function buildRoster() {
  const box = $('roster');
  box.innerHTML = '';
  rosterEls = new Map();
  for (const d of DIRS) {
    const row = document.createElement('div');
    row.className = 'ro-row'; row.setAttribute('role', 'listitem');
    row.innerHTML = `<span class="ro-dir" style="color:${DIR_COLORS[d]}">${d}</span><div class="ro-cars"></div>`;
    const cars = row.querySelector('.ro-cars');
    for (const v of vehicles.filter((x) => x.dir === d)) {
      const el = document.createElement('button');
      el.type = 'button'; el.className = 'ro-car pending';
      el.style.setProperty('--dc', DIR_COLORS[d]);
      el.innerHTML = `<span class="ro-id">${v.id}</span><span class="ro-turn" title="turns ${v.turn === 'R' ? 'right' : 'left'}">${ARROW[v.turn || 'L']}</span><span class="ro-v"></span>`;
      el.addEventListener('click', () => { if (state.view === '3d' && r3d) { r3d.setCamera('follow', { vid: v.id }); setExpanded(true); } });
      el.addEventListener('mouseenter', () => { if (r3d && state.view === '3d') r3d.hovered = v.id; });
      el.addEventListener('mouseleave', () => { if (r3d) r3d.hovered = null; });
      cars.appendChild(el);
      rosterEls.set(v.id, { el, val: el.querySelector('.ro-v'), cls: '', txt: '' });
    }
    box.appendChild(row);
  }
  $('roster-sub').textContent = state.turns === 'mixed'
    ? 'Every car, by approach, with its turn (mixed left and right) and what it is doing now.'
    : 'Every car, by approach, with its turn and what it is doing now. Switch Turns to Mixed for right turns.';
}
function updateRoster(sim) {
  for (const s of sim.vs.values()) {
    const r = rosterEls.get(s.v.id);
    if (!r) continue;
    let cls = s.state, txt = '';
    const stuck = sim.deadlockChain?.includes(s.v.id);
    if (stuck) { cls = 'stuck'; txt = 'stuck'; }
    else if (s.state === 'aborted') { cls = 'pending'; txt = '–'; }
    else if (s.state === 'waiting' || s.state === 'holding') txt = `${Math.max(0, state.t - s.arrivedAt).toFixed(0)}s`;
    else if (s.state === 'crossing') txt = 'go';
    else if (s.state === 'done') txt = `${s.wait.toFixed(1)}s`;
    else txt = `${s.v.arrival.toFixed(0)}s`;
    if (cls !== r.cls) { r.el.className = `ro-car ${cls}`; r.cls = cls; r.el.title = `${s.v.id}: ${STATE_TEXT[s.state] || cls}`; }
    if (txt !== r.txt) { r.val.textContent = txt; r.txt = txt; }
  }
}

function updateSemTable(sim) {
  const rows = [];
  for (let q = 0; q < 4; q++) {
    let val, cls, holder, waiting;
    if (sim.mode === 'unsafe') {
      val = '–'; cls = sim.occupancy[q] > 1 ? 'vx' : 'vn';
      holder = sim.occupants[q].join(', ') || '–'; waiting = sim.occupancy[q] > 1 ? 'overlap!' : 'no semaphore';
    } else {
      const dl = sim.deadlockDetail?.find((d) => d.holds === q);
      const sem = sim.quadSem[q];
      val = dl ? '0' : String(sem.value);
      cls = dl ? 'vx' : sem.value ? 'v1' : 'v0';
      holder = dl ? dl.vid : sim.holder.get(q) || '–';
      waiting = dl ? `${sim.deadlockDetail.find((d) => d.wants === q)?.vid ?? ''} (stuck)` : sem.waiters.map((w) => w.vid).join(' ') || '–';
    }
    rows.push(`<tr><td>Q${q}</td><td><span class="semval ${cls}">${val}</span></td><td>${holder}</td><td>${waiting}</td></tr>`);
  }
  if (sim.mode === 'signal') {
    DIRS.forEach((d, i) => {
      const sem = sim.laneSem[d];
      const crossing = [...sim.vs.values()].find((s) => s.v.dir === d && s.state === 'crossing');
      const queue = [...sim.vs.values()].filter((s) => s.v.dir === d && s.state === 'waiting').map((s) => s.v.id);
      rows.push(`<tr class="${i === 0 ? 'sep' : ''}"><td>lane ${d}</td><td><span class="semval ${sem.value ? 'v1' : 'v0'}">${sem.value}</span></td><td>${crossing ? crossing.v.id : '–'}</td><td>${queue.slice(0, 4).join(' ') || '–'}${queue.length > 4 ? ' …' : ''}</td></tr>`);
    });
  }
  $('sem-body').innerHTML = rows.join('');
}

function updateHud(sim) {
  $('hud-clock').textContent = `t = ${Math.max(0, state.t).toFixed(1)} s`;
  if (expanded) {
    $('xhud-mode').textContent = MODE_NAMES[state.mode]; $('xhud-mode').dataset.mode = state.mode;
    $('xhud-clock').textContent = $('hud-clock').textContent;
    requestAnimationFrame(() => { const h = $('hud-phase').innerHTML; if ($('xhud-phase').innerHTML !== h) $('xhud-phase').innerHTML = h; });
  }
  const el = $('hud-phase');
  let html;
  if (sim.mode === 'signal' && sim.done) {
    html = '<span class="phase-pill off"><i></i>Controller stopped · all vehicles done</span>';
  } else if (sim.mode === 'signal' && sim.phaseInfo.phase) {
    const pi = sim.phaseInfo;
    const rem = Math.max(0, pi.end - Math.max(0, state.t));
    const cls = pi.state === 'GREEN' ? 'green' : pi.state === 'YELLOW' ? 'yellow' : 'red';
    const label = pi.state === 'ALLRED' ? 'ALL RED clearance' : `${pi.phase} ${pi.state}`;
    html = `<span class="phase-pill ${cls}"><i></i>${label} · ${Math.ceil(rem)}s</span>`;
  } else if (sim.mode === 'signal') {
    html = '<span class="phase-pill off"><i></i>Controller starting</span>';
  } else if (sim.deadlockChain) {
    html = '<span class="phase-pill red"><i></i>Watchdog: cycle found</span>';
  } else {
    html = `<span class="phase-pill off"><i></i>${sim.mode === 'unsafe' ? 'No semaphores, no lights' : 'No traffic lights'}</span>`;
  }
  if (el.innerHTML !== html) el.innerHTML = html;
}

// ------------------------------------------------------------------ drama
let lastFlash = 0, lastCollisionShown = 0;
function onCollision(run, ev) {
  if (run.mode !== state.mode && state.view !== 'grid') return;
  const now = performance.now();
  if (run.mode === state.mode && now - lastFlash > 220 && !reducedMotion.matches) {
    lastFlash = now;
    const f = $('flash');
    f.classList.remove('on'); void f.offsetWidth; f.classList.add('on');
  }
  if (run.mode === state.mode && state.view !== 'grid') {
    const cc = $('coll-counter');
    $('coll-num').textContent = String(run.sim.collisions);
    cc.classList.remove('bump'); void cc.offsetWidth; cc.classList.add('bump');
  }
  void ev; void lastCollisionShown;
}

function checkBanner() {
  const sim = focused().sim;
  const b = $('banner');
  if (sim.deadlockChain && state.view !== 'grid') {
    if (b.hidden) {
      $('banner-cycle').textContent = sim.deadlockChain.join('  →  ');
      $('banner-detail').textContent = sim.deadlockDetail.map((d) => `${d.vid} holds Q${d.holds}, waits Q${d.wants}`).join(' · ');
      b.hidden = false;
      requestAnimationFrame(() => requestAnimationFrame(() => b.classList.add('show')));
    }
  }
}

function checkEnd() {
  if (state.ended) return;
  const allDone = runs.every((r) => r.sim.done);
  if (!allDone) return;
  const endT = Math.max(...runs.map((r) => r.sim.endTime));
  if (state.t < endT + 2.5) return;
  state.ended = true;
  const sim = focused().sim;
  const s = sim.summary();
  if (state.view !== 'grid') {
    $('done-title').textContent = sim.deadlockChain ? 'Run aborted by the watchdog' : 'Run complete';
    $('done-text').textContent = sim.deadlockChain
      ? `0 of ${s.total} vehicles crossed. Circular wait froze the junction.`
      : `${s.crossed}/${s.total} crossed · ${s.collisions} collisions · avg wait ${s.avg_wait.toFixed(1)} s · ${s.throughput.toFixed(1)} veh/min`;
    $('done-toast').hidden = false;
  }
  compare.play();
}

// ------------------------------------------------------------------ teacher mode
let teacherOpen = false;
function checkTeacher() {
  if (!state.teacher || teacherOpen) return;
  for (const r of runs) {
    const sim = r.sim;
    if (sim.mode === 'unsafe' && !r.flags.collision && sim.collisionEvents.length) {
      r.flags.collision = true; return showTeacher(TEACHER.collision(sim.collisionEvents[0]), sim.collisionEvents[0].t);
    }
    if (sim.mode === 'deadlock' && !r.flags.deadlock && sim.deadlockChain) {
      r.flags.deadlock = true; const dt0 = sim.log.find((l) => l.type === 'DEADLOCK').t; return showTeacher(TEACHER.deadlock(sim.deadlockChain, dt0), dt0);
    }
    if (sim.mode === 'signal' && !r.flags.ew) {
      const e = sim.log.find((l) => l.type === 'SIGNAL' && l.phase === 'EW' && l.state === 'GREEN');
      if (e) { r.flags.ew = true; return showTeacher(TEACHER.ewgreen(), e.t); }
    }
    if (sim.mode === 'ordered' && !r.flags.starve) {
      for (const s of sim.vs.values()) {
        if ((s.state === 'waiting' || s.state === 'holding') && s.arrivedAt != null && state.t - s.arrivedAt > 30) {
          r.flags.starve = true; return showTeacher(TEACHER.starve(s.v.id, state.t - s.arrivedAt), state.t);
        }
      }
    }
  }
}
function showTeacher(c, t) {
  teacherOpen = true;
  setPlaying(false);
  $('teacher-title').textContent = c.title;
  $('teacher-text').textContent = c.text;
  $('teacher-say').innerHTML = '<b>What to say</b>';
  $('teacher-say').append(c.say);
  $('teacher-time').textContent = `t = ${t.toFixed(1)} s`;
  $('teacher-card').hidden = false;
  $('teacher-next').focus({ preventScroll: true });
}
function hideTeacher() { teacherOpen = false; $('teacher-card').hidden = true; }
function setTeacher(on) {
  state.teacher = on;
  $('btn-teacher').setAttribute('aria-pressed', String(on));
  if (!on) hideTeacher();
}

// ------------------------------------------------------------------ drawer
function buildDrawer() {
  const box = $('terms');
  for (const t of TERMS) {
    if (t.group) { const h = document.createElement('p'); h.className = 'term-group'; h.textContent = t.group; box.appendChild(h); continue; }
    const el = document.createElement('div');
    el.className = 'term'; el.tabIndex = 0; el.dataset.key = t.key;
    el.innerHTML = `<h3>${t.title}<span class="tag">${t.tag}</span></h3><p>${t.text}</p>
      <div class="where"><span>${t.where}</span>${t.show ? `<button class="btn tiny" data-show="${t.show}">Show in ${MODE_NAMES[t.show]}</button>` : ''}</div>`;
    const on = () => setHighlight(t);
    const off = () => setHighlight(null);
    el.addEventListener('mouseenter', on); el.addEventListener('focusin', on);
    el.addEventListener('mouseleave', off); el.addEventListener('focusout', off);
    const btn = el.querySelector('[data-show]');
    if (btn) btn.addEventListener('click', () => { if (state.view === 'grid') state.view = 'single'; setMode(t.show); });
    box.appendChild(el);
  }
}
function setHighlight(t) {
  state.highlight = t ? t.key : null;
  for (const r of runs) r.renderer.highlight = state.highlight;
  for (const id of ['kernel-card', 'metrics-card']) $(id).classList.toggle('hl', !!t && t.dom.includes(id));
  $('stage').classList.toggle('glow-critical', !!t && t.key === 'critical');
}
function openDrawer(open) {
  const d = $('drawer');
  d.classList.toggle('open', open);
  d.setAttribute('aria-hidden', String(!open));
  d.inert = !open;
  $('btn-how').setAttribute('aria-expanded', String(open));
  $('scrim').hidden = !open || window.innerWidth > 1020;
  if (open) setTimeout(() => $('btn-drawer-close').focus({ preventScroll: true }), 50);
  else { setHighlight(null); $('btn-how').focus({ preventScroll: true }); }
}

// ------------------------------------------------------------------ loop
let last = performance.now();
function frame(now) {
  const realDt = Math.min(0.05, Math.max(0, (now - last) / 1000));
  last = now;
  let dt = 0;
  if (state.playing) {
    dt = realDt * BASE_RATE * SPEEDS[state.speedIdx];
    state.t += dt;
  }
  for (const r of runs) {
    if (state.t >= 0) r.sim.advanceTo(state.t);
    r.renderer.update(r.sim, state.t, dt);
  }
  if (state.stepping) {
    const st = state.stepping;
    if (focused().sim.log.length > st.len || state.t >= st.limit || focused().sim.done) { state.stepping = null; setPlaying(false); }
  }
  for (const r of runs) {
    r.renderer.animate(realDt);
    r.renderer.resize();
    r.renderer.draw(r.sim, state.t);
  }
  timeline.draw(state.t);
  checkBanner();
  checkTeacher();
  checkEnd();
  updatePanels();
  for (const c of Object.values(counters)) c.tick();
  if (state.ended && state.playing && state.t > Math.max(...runs.map((r) => r.sim.endTime ?? 0)) + 8) setPlaying(false);
  requestAnimationFrame(frame);
}

function step() {
  if (state.playing && !state.stepping) { setPlaying(false); return; }
  hideTeacher();
  const sim = focused().sim;
  state.stepping = { len: state.t < 0 ? 0 : sim.log.length, limit: Math.max(0, state.t) + 15 };
  if (state.t < 0) state.stepping.len = sim.log.length;
  setPlaying(true);
}

// ------------------------------------------------------------------ wiring
const log = new EventLog($('log'), $('filters'), $('btn-follow'));
const timeline = new Timeline($('timeline'), $('tl-tip'), { onSeek: seek });
const compare = new Compare($('compare-grid'), $('perdir'), $('compare-table'), $('compare-sub'));

document.querySelectorAll('.mode').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode, { restart: true })));
$('modes').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  e.preventDefault(); e.stopPropagation();
  const i = MODES.indexOf(state.mode);
  const n = MODES[(i + (e.key === 'ArrowRight' ? 1 : 3)) % 4];
  setMode(n);
  document.querySelector(`.mode[data-mode="${n}"]`).focus();
});
document.querySelectorAll('.vt').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
$('btn-play').addEventListener('click', () => { state.stepping = null; hideTeacher(); setPlaying(!state.playing); });
$('btn-step').addEventListener('click', step);
$('btn-restart').addEventListener('click', restart);
$('speed').addEventListener('input', (e) => setSpeed(Number(e.target.value)));
$('seed').addEventListener('change', (e) => {
  let v = Math.trunc(Number(e.target.value));
  if (!Number.isFinite(v) || v < 0) v = 7;
  v = Math.min(999999, v);
  e.target.value = String(v);
  state.seed = v;
  vehicles = newVehicles();
  computeResults();
  restart();
});
$('btn-teacher').addEventListener('click', () => setTeacher(!state.teacher));
$('teacher-next').addEventListener('click', () => { hideTeacher(); setPlaying(true); });
$('teacher-off').addEventListener('click', () => { setTeacher(false); setPlaying(true); });
$('btn-how').addEventListener('click', () => openDrawer(!$('drawer').classList.contains('open')));
$('btn-drawer-close').addEventListener('click', () => openDrawer(false));
$('scrim').addEventListener('click', () => openDrawer(false));
$('btn-compare').addEventListener('click', () => { $('compare').scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth' }); compare.play(); });
$('btn-replay-compare').addEventListener('click', () => compare.play());
document.querySelectorAll('[data-turns]').forEach((b) => b.addEventListener('click', () => setTurns(b.dataset.turns)));

// 3D canvas: hover a car for its card, click a car to ride along, click empty space to
// toggle full screen, drag to orbit (and grow to full screen when the drag ends).
{
  const cv = $('canvas-3d');
  let down = null;
  const syncCamButtons = (cam) => $('cam-presets').querySelectorAll('[data-cam]:not([data-cam="spin"])').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.cam === cam)));
  cv.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; lastActivity = performance.now(); $('car-tip').hidden = true; });
  cv.addEventListener('pointermove', (e) => {
    lastActivity = performance.now();
    if (!r3d || down) return;
    const vid = r3d.pick(e.clientX, e.clientY);
    r3d.hovered = vid;
    cv.style.cursor = vid ? 'pointer' : '';
    carTip(vid, e.clientX, e.clientY);
  });
  cv.addEventListener('pointerleave', () => { if (r3d) r3d.hovered = null; $('car-tip').hidden = true; });
  cv.addEventListener('wheel', () => { lastActivity = performance.now(); }, { passive: true });
  window.addEventListener('pointerup', (e) => {
    if (!down || !r3d) { down = null; return; }
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (e.target !== cv && moved < 6) return;
    if (moved >= 6) { setExpanded(true); return; }          // finished an orbit drag
    const vid = r3d.pick(e.clientX, e.clientY);
    if (vid) { r3d.setCamera('follow', { vid }); syncCamButtons('follow'); setExpanded(true); return; }
    setExpanded(!expanded);
  });
  $('xhud-close').addEventListener('click', () => setExpanded(false));
  $('xhud-play').addEventListener('click', () => { lastActivity = performance.now(); $('btn-play').click(); });
  for (const ev of ['pointermove', 'keydown']) document.addEventListener(ev, () => { if (expanded) lastActivity = performance.now(); });
}

$('cam-presets').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cam]');
  if (!b || !r3d) return;
  const cam = b.dataset.cam;
  const on = r3d.setCamera(cam);
  if (cam === 'spin') b.setAttribute('aria-pressed', String(on));
  else $('cam-presets').querySelectorAll('[data-cam]:not([data-cam="spin"])').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
});
window.addEventListener('resize', positionGlider);

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (e.key === 'Escape' && expanded) { setExpanded(false); return; }
  if (e.key === 'Escape') { if ($('drawer').classList.contains('open')) openDrawer(false); else if (teacherOpen) { hideTeacher(); setPlaying(true); } return; }
  if (e.target.closest('button, [role=button], .term') && (e.key === ' ' || e.key === 'Enter')) return;
  if (e.key === ' ') { e.preventDefault(); $('btn-play').click(); }
  else if (e.key === 'ArrowRight' && !e.target.closest('[role=tablist]')) { e.preventDefault(); step(); }
  else if (k === 'r') restart();
  else if (['1', '2', '3', '4'].includes(k)) setMode(MODES[Number(k) - 1]);
  else if (k === 'g') setView(state.view === 'grid' ? 'single' : 'grid');
  else if (k === 'd') setView(state.view === '3d' ? 'single' : '3d');
  else if (k === 'h') openDrawer(!$('drawer').classList.contains('open'));
  else if (k === 't') setTeacher(!state.teacher);
});

reducedMotion.addEventListener?.('change', () => { for (const r of runs) r.renderer.reducedMotion = reducedMotion.matches; });
window.addEventListener('resize', () => { timeline.dirty = true; });

// URL params (?mode=deadlock&view=grid&seed=7&speed=2&teacher=1) for demos and screenshots
const params = new URLSearchParams(location.search);
if (MODES.includes(params.get('mode'))) state.mode = params.get('mode');
if (params.get('view') === 'grid') state.view = 'grid';
if (params.has('seed')) { state.seed = Math.max(0, Math.trunc(Number(params.get('seed')) || 7)); $('seed').value = String(state.seed); }
if (params.get('turns') === 'mixed') setTurnsUI('mixed');
vehicles = newVehicles();
if (params.has('speed')) { const i = SPEEDS.indexOf(Number(params.get('speed'))); if (i >= 0) state.speedIdx = i; }
if (params.get('teacher') === '1') setTeacher(true);

buildDrawer();
setSpeed(state.speedIdx);
computeResults();
if (params.get('view') === '3d' && (await ensure3D())) state.view = '3d';
restart();
if (params.has('t')) { const target = Number(params.get('t')); while (state.t < target) { state.t = Math.min(target, state.t + 0.05); for (const r of runs) { if (state.t >= 0) r.sim.advanceTo(state.t); r.renderer.update(r.sim, state.t, 0.05); } } }
if (params.get('paused') === '1') setPlaying(false);
document.fonts?.ready.then(positionGlider);
window.__junction = { state, get runs() { return runs; }, get expanded() { return expanded; } }; // debugging / automated checks
requestAnimationFrame(frame);

export { PHASE };
