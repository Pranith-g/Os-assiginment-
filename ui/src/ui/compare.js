// Comparison of all four modes (same seed, same vehicles), animated bar charts.
import { MODES, DIRS } from '../engine/constants.js';

export const MODE_COLORS = { unsafe: '#ff5c7a', deadlock: '#c4862a', ordered: '#9d86ff', signal: '#1aa9c9' };
export const MODE_NAMES = { unsafe: 'Unsafe', deadlock: 'Deadlock', ordered: 'Ordered', signal: 'Signal' };

const METRICS = [
  { key: 'crossed', title: 'Vehicles crossed', unit: 'out of 22 · higher is better', fmt: (r) => `${r.crossed}/${r.total}`, val: (r) => r.crossed, max: (rs) => rs[0].total },
  { key: 'collisions', title: 'Collisions', unit: 'count · lower is better', fmt: (r) => String(r.collisions), val: (r) => r.collisions },
  { key: 'avg', title: 'Average wait', unit: 'seconds · lower is better', fmt: (r) => `${r.avg_wait.toFixed(1)}s`, val: (r) => r.avg_wait },
  { key: 'max', title: 'Maximum wait', unit: 'seconds · lower is better', fmt: (r) => `${r.max_wait.toFixed(1)}s`, val: (r) => r.max_wait },
  { key: 'fair', title: 'Fairness', unit: "Jain's index of per-direction waits · 1.00 = even", fmt: (r) => r.fairness.toFixed(2), val: (r) => r.fairness, max: () => 1, na: (r) => r.crossed > 0 && r.avg_wait === 0 },
  { key: 'vpm', title: 'Throughput', unit: 'vehicles per minute', fmt: (r) => r.throughput.toFixed(1), val: (r) => r.throughput },
];

export class Compare {
  constructor(gridEl, perdirEl, tableEl, subEl) {
    this.gridEl = gridEl; this.perdirEl = perdirEl; this.tableEl = tableEl; this.subEl = subEl;
  }
  setResults(results, seed, mixed = false) {
    this.results = results;
    const rs = MODES.map((m) => results[m]);
    this.subEl.textContent = `Seed ${seed}, ${rs[0].total} vehicles${mixed ? ', mixed left and right turns' : ''}. Each mode is run to completion by the same engine that drives the animation.`;
    this.gridEl.innerHTML = '';
    for (const M of METRICS) {
      const card = document.createElement('div');
      card.className = 'card cmp';
      const max = M.max ? M.max(rs) : Math.max(1e-9, ...rs.map(M.val));
      card.innerHTML = `<h3>${M.title}</h3><p class="unit">${M.unit}</p><div class="bars"></div>`;
      const bars = card.querySelector('.bars');
      for (const m of MODES) {
        const r = results[m];
        const row = document.createElement('div');
        row.className = 'brow'; row.tabIndex = 0;
        row.style.setProperty('--c', MODE_COLORS[m]);
        const dead = m === 'deadlock' && r.deadlock && ['avg', 'max', 'vpm', 'fair'].includes(M.key);
        const na = !dead && M.na && M.na(r);
        const note = dead ? '<span class="badge">DEADLOCK</span>' : na ? '<span class="badge na">NO WAITS</span>' : M.fmt(r);
        const v = dead || na ? 0 : M.val(r);
        row.innerHTML = `<span class="nm">${MODE_NAMES[m]}</span><span class="tr"><span class="fl" data-w="${(v / max) * 100}"></span></span><span class="vl">${note}</span>
          <span class="tip">${MODE_NAMES[m]}: ${M.fmt(r)}${r.deadlock ? ' (run aborted by deadlock)' : ''}</span>`;
        bars.appendChild(row);
      }
      this.gridEl.appendChild(card);
    }
    // per-direction small multiples, one shared scale
    const pmax = Math.max(1, ...rs.flatMap((r) => DIRS.map((d) => r.per_dir[d])));
    this.perdirEl.innerHTML = `<div class="perdir-head"><h3>Average wait per direction</h3>
      <div class="perdir-legend">${MODES.map((m) => `<span style="--c:${MODE_COLORS[m]}"><i></i>${MODE_NAMES[m]}</span>`).join('')}</div></div>
      <div class="pd-grid">${DIRS.map((d) => `<div class="pd"><span class="pd-title">From ${d}</span><div class="pd-plot">
        ${MODES.map((m) => { const v = results[m].per_dir[d]; return `<div class="pd-bar${v === 0 ? ' zero' : ''}" style="--c:${MODE_COLORS[m]}" data-h="${(v / pmax) * 100}" title="${MODE_NAMES[m]}, from ${d}: ${v.toFixed(1)} s"><span>${v.toFixed(1)}</span></div>`; }).join('')}
      </div></div>`).join('')}</div>`;
    // table
    this.tableEl.innerHTML = `<thead><tr><th>Mode</th><th>Crossed</th><th>Collisions</th><th>Deadlock</th><th>Avg wait</th><th>Max wait</th><th>Veh/min</th><th>Fairness</th>${DIRS.map((d) => `<th>${d} wait</th>`).join('')}</tr></thead>
      <tbody>${MODES.map((m) => { const r = results[m]; return `<tr><td>${m}</td><td>${r.crossed}/${r.total}</td><td>${r.collisions}</td><td>${r.deadlock ? 'YES' : 'no'}</td><td>${r.avg_wait.toFixed(1)}s</td><td>${r.max_wait.toFixed(1)}s</td><td>${r.throughput.toFixed(1)}</td><td>${r.fairness.toFixed(2)}</td>${DIRS.map((d) => `<td>${r.per_dir[d].toFixed(1)}</td>`).join('')}</tr>`; }).join('')}</tbody>`;
    this.showStatic();
  }
  /** Bars at their final size with no animation (the resting state). */
  showStatic() {
    this.gridEl.querySelectorAll('.fl').forEach((e) => { e.style.transition = 'none'; e.style.width = `${Math.max(0, +e.dataset.w)}%`; });
    this.perdirEl.querySelectorAll('.pd-bar').forEach((e) => { e.style.transition = 'none'; e.style.height = `${+e.dataset.h}%`; });
    requestAnimationFrame(() => this.gridEl.querySelectorAll('.fl, .pd-bar').forEach((e) => { e.style.transition = ''; }));
    this.perdirEl.querySelectorAll('.pd-bar').forEach((e) => requestAnimationFrame(() => { e.style.transition = ''; }));
  }
  reset() {
    this.gridEl.querySelectorAll('.fl').forEach((e) => { e.style.width = '0'; });
    this.perdirEl.querySelectorAll('.pd-bar').forEach((e) => { e.style.height = '0'; });
  }
  play() {
    this.reset();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      this.gridEl.querySelectorAll('.fl').forEach((e, i) => { e.style.transitionDelay = `${(i % 4) * 90}ms`; e.style.width = `${Math.max(0, +e.dataset.w)}%`; });
      this.perdirEl.querySelectorAll('.pd-bar').forEach((e, i) => { e.style.transitionDelay = `${(i % 4) * 70}ms`; e.style.height = `${+e.dataset.h}%`; });
    }));
  }
}
