// Deterministic discrete-event port of `Intersection` from traffic_semaphore.py.
//
// Each Python thread (vehicle, controller, watchdog) becomes a generator "process".
// A process yields one of these commands and the scheduler resumes it when the
// command completes:
//   { sleep: dt }            -> self.sleep(dt)           (sim seconds)
//   { acquire: sem, vid }    -> Semaphore.acquire()      (P / wait)
//   { until: pred }          -> Condition.wait_for(pred)
// Semaphore.release() (V / signal) hands the unit straight to a waiter.
// Simulated time replaces wall-clock time, so a run is exactly reproducible.
import { DIRS, needsOf, PHASE, GREEN, YELLOW, ALL_RED, HOLD_MOVE, WATCHDOG_PERIOD, POLL_PERIOD } from './constants.js';

const fmtT = (t) => t.toFixed(1).padStart(6, ' ');

class Semaphore {
  constructor(name, value = 1) { this.name = name; this.value = value; this.waiters = []; }
}

export class Simulation {
  constructor(mode, vehicles) {
    this.mode = mode;
    this.vehicles = vehicles.map((v) => ({ ...v }));
    // --- semaphores (Solution step 1)
    this.quadSem = [0, 1, 2, 3].map((q) => new Semaphore(`Q${q}`));
    this.laneSem = Object.fromEntries(DIRS.map((d) => [d, new Semaphore(`lane-${d}`)]));
    // --- shared data (protected by the mutex in Python; the scheduler is single-threaded here)
    this.light = { NS: 'RED', EW: 'RED' };
    this.greenEnd = 0;
    this.phaseInfo = { phase: null, state: 'OFF', start: 0, end: 0 };
    this.nextTicket = Object.fromEntries(DIRS.map((d) => [d, 0]));
    this.serving = Object.fromEntries(DIRS.map((d) => [d, 0]));
    this.occupancy = [0, 0, 0, 0];
    this.occupants = [[], [], [], []];
    this.holder = new Map();   // quadrant -> vehicle id
    this.wanting = new Map();  // vehicle id -> quadrant
    this.collisions = 0;
    this.collisionEvents = [];
    // --- interval trace for the semaphore timeline (renderer-only, not in the Python output)
    //     hold:   quadrant semaphore held by vid   (lock modes)
    //     occupy: vid physically inside a quadrant (every mode)
    this.trace = [];
    this._open = new Map();
    this.deadlockChain = null;
    this.deadlockDetail = null;
    this.results = [];
    this.log = [];
    this.done = false;
    this.abort = false;
    this.t = 0;
    this.endTime = null;
    // --- per-vehicle state for the renderer (not part of the Python program's output)
    this.vs = new Map(this.vehicles.map((v) => [v.id, {
      v, state: 'pending', arrivedAt: null, enteredAt: null, finishedAt: null,
      holds: [], wants: null, wait: null,
    }]));
    // --- scheduler
    this._seq = 0;
    this._timers = [];   // {time, seq, proc, value}
    this._cond = [];     // {proc, pred}
    this._procs = [];
    this._vehicleProcs = 0;
    this._start();
  }

  // ------------------------------------------------------------ helpers
  now() { return this.t; }
  say(type, msg, extra = {}) {
    const entry = { t: this.t, type, msg, text: `[t=${fmtT(this.t)}s] ${msg}`, ...extra };
    this.log.push(entry);
    return entry;
  }

  _schedule(proc, time, value) {
    const item = { time, seq: this._seq++, proc, value };
    const a = this._timers;
    let lo = 0, hi = a.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const m = a[mid];
      if (m.time < time || (m.time === time && m.seq < item.seq)) lo = mid + 1; else hi = mid;
    }
    a.splice(lo, 0, item);
  }

  _spawn(name, gen, isVehicle = false) {
    const proc = { name, gen, done: false, isVehicle };
    this._procs.push(proc);
    if (isVehicle) this._vehicleProcs++;
    this._schedule(proc, this.t, undefined);
  }

  // Run a process until it blocks or finishes.
  _drive(proc, value) {
    if (proc.done || this.done) return;
    let val = value;
    for (;;) {
      const r = proc.gen.next(val);
      if (r.done) {
        proc.done = true;
        if (proc.isVehicle && --this._vehicleProcs === 0) this._finish();
        return;
      }
      const cmd = r.value;
      if ('sleep' in cmd) { this._schedule(proc, this.t + cmd.sleep, undefined); return; }
      if ('acquire' in cmd) {
        const sem = cmd.acquire;
        if (this.abort && cmd.abortable) { val = false; continue; }
        if (sem.value > 0) { sem.value--; val = true; continue; }
        sem.waiters.push({ proc, vid: cmd.vid, req: this.t, dir: cmd.dir, abortable: cmd.abortable });
        return;
      }
      if ('until' in cmd) {
        if (cmd.until()) { val = undefined; continue; }
        this._cond.push({ proc, pred: cmd.until });
        return;
      }
      throw new Error('unknown command');
    }
  }

  // V(): give the unit to the waiter that would win in CPython. Waiters poll with
  // acquire(timeout=0.05 s real = 2 sim s); each timeout re-queues the thread at the
  // back of the condition's waiter list, so the winner is the waiter whose latest
  // (re)queue time is earliest. Cars in the same lane are physically queued, so only
  // the front car of each lane can win.
  _release(sem) {
    sem.value++;
    if (!sem.waiters.length) return;
    const frontByDir = new Map();
    for (const w of sem.waiters) if (!frontByDir.has(w.dir)) frontByDir.set(w.dir, w);
    let best = null, bestKey = Infinity;
    for (const w of frontByDir.values()) {
      const key = w.req + POLL_PERIOD * Math.floor((this.t - w.req) / POLL_PERIOD + 1e-9);
      if (key < bestKey - 1e-9 || (Math.abs(key - bestKey) < 1e-9 && w.req < best.req)) { best = w; bestKey = key; }
    }
    sem.waiters.splice(sem.waiters.indexOf(best), 1);
    sem.value--;
    this._schedule(best.proc, this.t, true);
  }

  _checkConds() {
    // Condition.notify_all(): every waiter re-checks its predicate, one at a time.
    let progressed = true;
    while (progressed && !this.done) {
      progressed = false;
      for (let i = 0; i < this._cond.length; i++) {
        const c = this._cond[i];
        if (c.pred()) {
          this._cond.splice(i, 1);
          this._drive(c.proc, undefined);
          progressed = true;
          break;
        }
      }
    }
  }

  _finish() {
    this.done = true;
    this.endTime = this.t;
    this._timers.length = 0;
  }

  /** Advance simulated time to T, executing every event due on the way. */
  advanceTo(T) {
    while (!this.done && this._timers.length && this._timers[0].time <= T + 1e-9) {
      const item = this._timers.shift();
      this.t = Math.max(this.t, item.time);
      this._drive(item.proc, item.value);
      this._checkConds();
    }
    if (!this.done) this.t = Math.max(this.t, T);
  }

  /** Time of the next scheduled event (for single-stepping). */
  nextEventTime() { return this._timers.length ? this._timers[0].time : null; }

  runToEnd(limit = 10000) {
    while (!this.done && this._timers.length && this.t < limit) this.advanceTo(this._timers[0].time);
    return this.summary();
  }

  // ------------------------------------------------------------ semaphore ops
  *take(q, vid, dir) {
    // P(wait) on a quadrant semaphore, recording state for deadlock detection.
    const s = this.vs.get(vid);
    this.wanting.set(vid, q);
    s.wants = q;
    const ok = yield { acquire: this.quadSem[q], vid, dir, abortable: true };
    this.wanting.delete(vid);
    s.wants = null;
    if (!ok) return false;
    if (this.abort) { this._release(this.quadSem[q]); return false; }
    this.holder.set(q, vid);
    s.holds.push(q);
    this._traceOpen(`h${q}`, { kind: 'hold', q, vid, from: this.t, to: null });
    return true;
  }

  give(q) {
    // V(signal) on a quadrant semaphore.
    const vid = this.holder.get(q);
    this.holder.delete(q);
    if (vid) { const s = this.vs.get(vid); s.holds = s.holds.filter((x) => x !== q); }
    this._traceClose(`h${q}`);
    this._release(this.quadSem[q]);
  }

  enter(q, vid) {
    // critical section entry: collision check
    this.occupancy[q] += 1;
    this.occupants[q].push(vid);
    this._traceOpen(`o${q}${vid}`, { kind: 'occupy', q, vid, from: this.t, to: null });
    if (this.occupancy[q] > 1) {
      this.collisions += 1;
      const others = this.occupants[q].filter((x) => x !== vid);
      this.collisionEvents.push({ t: this.t, q, vid, others });
      this.say('COLLISION', `!! COLLISION in Q${q} (${vid} entered while occupied)`, { vid, q, others });
    }
  }

  leave(q, vid) {
    this.occupancy[q] -= 1;
    this._traceClose(`o${q}${vid}`);
    const i = this.occupants[q].indexOf(vid);
    if (i >= 0) this.occupants[q].splice(i, 1);
  }

  _traceOpen(key, item) { this.trace.push(item); this._open.set(key, item); }
  _traceClose(key) { const it = this._open.get(key); if (it) { it.to = this.t; this._open.delete(key); } }

  // ------------------------------------------------------------ traffic light thread
  *controller() {
    while (!this.done) {
      for (const [phase, other] of [['NS', 'EW'], ['EW', 'NS']]) {
        this.light[phase] = 'GREEN'; this.light[other] = 'RED';
        this.greenEnd = this.now() + GREEN;
        this.phaseInfo = { phase, state: 'GREEN', start: this.t, end: this.t + GREEN };
        this.say('SIGNAL', `SIGNAL  ${phase} = GREEN, ${other} = RED`, { phase, state: 'GREEN' });
        yield { sleep: GREEN };
        if (this.done) return;
        this.light[phase] = 'YELLOW';
        this.phaseInfo = { phase, state: 'YELLOW', start: this.t, end: this.t + YELLOW };
        this.say('SIGNAL', `SIGNAL  ${phase} = YELLOW`, { phase, state: 'YELLOW' });
        yield { sleep: YELLOW };
        if (this.done) return;
        this.light[phase] = 'RED';
        this.phaseInfo = { phase, state: 'ALLRED', start: this.t, end: this.t + ALL_RED };
        this.say('SIGNAL', 'SIGNAL  ALL RED (clearance)', { phase, state: 'ALLRED' });
        yield { sleep: ALL_RED };
        if (this.done) return;
      }
    }
  }

  // ------------------------------------------------------------ deadlock detector thread
  *watchdog() {
    // Builds a wait-for graph (vehicle -> vehicle holding the quadrant it wants)
    // and looks for a cycle = deadlock.
    while (!this.done) {
      yield { sleep: WATCHDOG_PERIOD };
      const graph = new Map([...this.wanting].map(([v, q]) => [v, this.holder.get(q)]));
      for (const start of graph.keys()) {
        const chain = [start];
        let cur = graph.get(start);
        while (cur != null && !chain.includes(cur)) { chain.push(cur); cur = graph.get(cur); }
        if (cur === start && chain.length > 1) {
          this.deadlockChain = [...chain, start];
          const heldBy = (v) => [...this.holder].find(([, h]) => h === v)[0];
          this.deadlockDetail = chain.map((v) => ({ vid: v, holds: heldBy(v), wants: this.wanting.get(v) }));
          const detail = this.deadlockDetail.map((d) => `${d.vid} holds Q${d.holds} waits Q${d.wants}`).join(', ');
          this.say('DEADLOCK', `XX DEADLOCK DETECTED (circular wait): ${detail}`, { chain: this.deadlockChain });
          this._setAbort();
          return;
        }
      }
    }
  }

  _setAbort() {
    this.abort = true;
    // blocked acquire() calls notice the abort flag and return False
    for (const sem of this.quadSem) {
      const ws = sem.waiters.splice(0);
      for (const w of ws) this._schedule(w.proc, this.t, false);
    }
  }

  // ------------------------------------------------------------ vehicle thread
  *vehicle(v) {
    const vid = v.id, d = v.dir, need = needsOf(v);
    const s = this.vs.get(vid);
    yield { sleep: v.arrival };
    if (this.abort) { s.state = 'aborted'; s.finishedAt = this.t; return; }
    const arrival = this.now();
    const rec = { ...v, wait: null, status: 'aborted' };
    s.state = 'waiting'; s.arrivedAt = arrival;
    this.say('ARRIVE', `ARRIVE  ${vid} from ${d} at ${v.speed.toFixed(1)} km/h${v.turn === 'R' ? ' turning right' : ''}`, { vid });
    let entered;

    if (this.mode === 'unsafe') {                         // no synchronisation
      entered = this.now();
      s.state = 'crossing'; s.enteredAt = entered;
      for (const q of need) this.enter(q, vid);
      yield { sleep: v.cross };
      for (const q of need) this.leave(q, vid);
    } else if (this.mode === 'deadlock' || this.mode === 'ordered') {
      const order = this.mode === 'deadlock' ? need : [...need].sort((a, b) => a - b); // <- the only difference
      const got = [];
      for (let i = 0; i < order.length; i++) {
        const q = order[i];
        const ok = yield* this.take(q, vid, d);
        if (!ok) {
          for (const g of got) this.give(g);
          s.state = 'aborted'; s.finishedAt = this.t;
          this.results.push(rec);
          return;
        }
        got.push(q);
        if (i === 0) {
          s.state = 'holding'; s.holdAt = this.t;
          this.say('HOLD', `HOLD    ${vid} acquired Q${q}, needs Q${order[1]}`, { vid, q });
          yield { sleep: HOLD_MOVE };                    // time to move into first quadrant
        }
      }
      entered = this.now();
      s.state = 'crossing'; s.enteredAt = entered;
      for (const q of need) this.enter(q, vid);
      yield { sleep: v.cross };
      for (const q of need) this.leave(q, vid);
      for (const q of got) this.give(q);
    } else {                                              // "signal" - main solution
      const ticket = this.nextTicket[d]++;
      yield { until: () => this.serving[d] === ticket };  // FIFO in lane
      yield { acquire: this.laneSem[d], vid, dir: d };    // previous car from my lane has left
      yield { until: () => this.light[PHASE[d]] === 'GREEN' && this.greenEnd - this.now() >= v.cross - 1e-9 };
      for (const q of [...need].sort((a, b) => a - b)) yield* this.take(q, vid, d); // ordered acquisition
      entered = this.now();
      s.state = 'crossing'; s.enteredAt = entered;
      this.serving[d] += 1;                               // next car in my lane may queue up
      for (const q of need) this.enter(q, vid);
      yield { sleep: v.cross };
      for (const q of need) this.leave(q, vid);
      for (const q of [...need].sort((a, b) => a - b)) this.give(q);
      this._release(this.laneSem[d]);
    }

    rec.wait = Math.round((entered - arrival) * 10) / 10;
    rec.status = 'crossed';
    s.state = 'done'; s.finishedAt = this.t; s.wait = rec.wait;
    this.say('CROSSED', `CROSSED ${vid} waited ${rec.wait.toFixed(1)}s, crossing took ${v.cross}s`, { vid, wait: rec.wait });
    this.results.push(rec);
  }

  _start() {
    this._spawn('watchdog', this.watchdog());
    if (this.mode === 'signal') this._spawn('controller', this.controller());
    for (const v of this.vehicles) this._spawn(v.id, this.vehicle(v), true);
  }

  // ------------------------------------------------------------ summary (same fields as Python)
  summary(total = this.endTime ?? this.t) {
    const crossed = this.results.filter((r) => r.status === 'crossed');
    const waits = crossed.length ? crossed.map((r) => r.wait) : [0];
    const perDir = Object.fromEntries(DIRS.map((d) => {
      const w = crossed.filter((r) => r.dir === d).map((r) => r.wait);
      return [d, w.length ? w.reduce((a, b) => a + b, 0) / w.length : 0];
    }));
    return {
      mode: this.mode, crossed: crossed.length, total: this.vehicles.length,
      collisions: this.collisions, deadlock: this.deadlockChain !== null,
      avg_wait: waits.reduce((a, b) => a + b, 0) / waits.length, max_wait: Math.max(...waits),
      per_dir: perDir, fairness: jain(DIRS.map((d) => perDir[d])), time: total, throughput: total ? (60 * crossed.length) / total : 0,
      finished: this.done,
    };
  }
}

/** Jain's fairness index of the per-direction average waits: 1 = every direction waits the
 *  same, 1/n = one direction takes all the waiting. All-zero waits count as perfectly fair. */
export function jain(xs) {
  const sum = xs.reduce((a, b) => a + b, 0), sq = xs.reduce((a, b) => a + b * b, 0);
  return sq === 0 ? 1 : (sum * sum) / (xs.length * sq);
}

export function runHeadless(mode, vehicles) {
  const sim = new Simulation(mode, vehicles);
  return { sim, summary: sim.runToEnd() };
}
