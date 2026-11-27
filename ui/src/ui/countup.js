// Animated number that eases toward its target value.
const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export class CountUp {
  constructor(el, decimals = 0, duration = 450) {
    this.el = el; this.decimals = decimals; this.duration = duration;
    this.value = 0; this.from = 0; this.to = 0; this.start = 0;
    this.el.textContent = (0).toFixed(decimals);
  }
  set(v, instant = false) {
    if (v === this.to && !instant) return;
    if (instant || reduced()) { this.value = this.from = this.to = v; this.render(); return; }
    this.from = this.value; this.to = v; this.start = performance.now();
  }
  tick() {
    if (this.value === this.to) return;
    const now = performance.now();
    const k = Math.max(0, Math.min(1, (now - this.start) / this.duration));
    const e = 1 - Math.pow(1 - k, 3);
    this.value = k >= 1 ? this.to : this.from + (this.to - this.from) * e;
    this.render();
  }
  render() { this.el.textContent = this.value.toFixed(this.decimals); }
}
