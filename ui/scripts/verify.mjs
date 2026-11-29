// Headless verification of the JS engine against the Python reference behaviour.
// Usage: npm run verify [-- seed]
import { makeVehicles } from '../src/engine/vehicles.js';
import { runHeadless } from '../src/engine/sim.js';
import { MODES, DIRS } from '../src/engine/constants.js';

const seed = Number(process.argv[2] ?? 7);
const vehicles = makeVehicles(seed);
console.log(`seed ${seed}: ${vehicles.length} vehicles`);
const rows = {};
const traces = {};
const noOverlap = (trace, kind) => [0, 1, 2, 3].every((q) => {
  const iv = trace.filter((x) => x.kind === kind && x.q === q).sort((a, b) => a.from - b.from);
  return iv.every((x, i) => i === 0 || iv[i - 1].to <= x.from + 1e-9);
});
for (const m of MODES) {
  const { sim, summary: r } = runHeadless(m, vehicles);
  rows[m] = r;
  traces[m] = sim.trace;
  if (process.argv.includes('--log')) for (const l of sim.log) console.log('  ' + l.text);
}
console.log(`${'Mode'.padEnd(10)}${'Crossed'.padStart(9)}${'Collisions'.padStart(12)}${'Deadlock'.padStart(10)}${'AvgWait'.padStart(9)}${'MaxWait'.padStart(9)}${'Veh/min'.padStart(9)}${'Fairness'.padStart(10)}`);
for (const m of MODES) {
  const r = rows[m];
  console.log(`${m.padEnd(10)}${(r.crossed + '/' + r.total).padStart(9)}${String(r.collisions).padStart(12)}${(r.deadlock ? 'YES' : 'no').padStart(10)}${r.avg_wait.toFixed(1).padStart(8)}s${r.max_wait.toFixed(1).padStart(8)}s${r.throughput.toFixed(1).padStart(9)}${r.fairness.toFixed(2).padStart(10)}`);
}
console.log('Average wait per direction (s):');
for (const m of MODES) console.log('  ' + m.padEnd(10) + DIRS.map((d) => `${d}:${rows[m].per_dir[d].toFixed(1).padStart(5)}`).join('  '));

const checks = [
  ['unsafe has collisions', rows.unsafe.collisions > 0],
  ['deadlock mode deadlocks', rows.deadlock.deadlock && rows.deadlock.crossed === 0],
  ['ordered completes all vehicles safely', rows.ordered.crossed === vehicles.length && rows.ordered.collisions === 0 && !rows.ordered.deadlock],
  ['signal completes all vehicles safely', rows.signal.crossed === vehicles.length && rows.signal.collisions === 0 && !rows.signal.deadlock],
  ['signal has lower average wait than ordered', rows.signal.avg_wait < rows.ordered.avg_wait],
  ['signal shares waiting more fairly than ordered (Jain index)', rows.signal.fairness > rows.ordered.fairness],
  ['timeline trace: no two holds of one quadrant overlap in safe modes', ['ordered', 'signal'].every((m) => noOverlap(traces[m], 'hold'))],
];
// mixed left and right turns (the UI's "Mixed" switch): still safe in ordered and signal
const mixed = makeVehicles(seed, 0.25);
const mx = Object.fromEntries(['ordered', 'signal'].map((m) => [m, runHeadless(m, mixed)]));
checks.push(['mixed turns: ordered and signal finish safely, no shared quadrant',
  ['ordered', 'signal'].every((m) => mx[m].summary.crossed === mixed.length && mx[m].summary.collisions === 0
    && !mx[m].summary.deadlock && noOverlap(mx[m].sim.trace, 'hold'))]);
let ok = true;
for (const [name, pass] of checks) { console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}`); ok &&= pass; }
process.exit(ok ? 0 : 1);
