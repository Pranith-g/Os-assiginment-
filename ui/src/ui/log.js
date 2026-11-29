// Terminal-style event log with type filters.
export const LOG_TYPES = {
  ARRIVE: '#8fb3ff', HOLD: '#ffb547', CROSSED: '#3cf2a0', SIGNAL: '#38e1ff', COLLISION: '#ff4d6d', DEADLOCK: '#ff4d6d',
};

export class EventLog {
  constructor(el, filtersEl, followBtn) {
    this.el = el; this.filtersEl = filtersEl; this.followBtn = followBtn;
    this.enabled = new Set(Object.keys(LOG_TYPES));
    this.follow = true;
    this.counts = {};
    this.chips = {};
    for (const [type, c] of Object.entries(LOG_TYPES)) {
      const b = document.createElement('button');
      b.className = 'fchip'; b.style.setProperty('--c', c);
      b.setAttribute('aria-pressed', 'true');
      b.innerHTML = `<i></i>${type}<span class="n">0</span>`;
      b.addEventListener('click', () => this.toggle(type));
      filtersEl.appendChild(b);
      this.chips[type] = b;
    }
    followBtn.addEventListener('click', () => this.setFollow(!this.follow));
    el.addEventListener('scroll', () => {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      if (!atBottom && this.follow && !this._programmatic) this.setFollow(false);
      if (atBottom && !this.follow) this.setFollow(true);
      this._programmatic = false;
    });
    this.reset();
  }
  setFollow(f) {
    this.follow = f; this.followBtn.setAttribute('aria-pressed', String(f));
    if (f) this.scroll();
  }
  toggle(type) {
    if (this.enabled.has(type)) this.enabled.delete(type); else this.enabled.add(type);
    this.chips[type].setAttribute('aria-pressed', String(this.enabled.has(type)));
    for (const ln of this.el.querySelectorAll('.ln')) ln.hidden = !this.enabled.has(ln.dataset.type);
    this.scroll();
  }
  reset() {
    this.el.innerHTML = '<span class="cursor"></span>';
    this.cursor = this.el.firstChild;
    this.idx = 0;
    for (const t of Object.keys(LOG_TYPES)) { this.counts[t] = 0; this.chips[t].querySelector('.n').textContent = '0'; }
  }
  sync(entries) {
    if (this.idx >= entries.length) return;
    const frag = document.createDocumentFragment();
    const fresh = entries.length - this.idx > 60;
    for (; this.idx < entries.length; this.idx++) {
      const e = entries[this.idx];
      const ln = document.createElement('div');
      ln.className = `ln ${e.type}`; ln.dataset.type = e.type;
      ln.style.setProperty('--c', LOG_TYPES[e.type]);
      if (fresh) ln.style.animation = 'none';
      const msg = e.msg.replace(/^(ARRIVE|HOLD|CROSSED|SIGNAL)\s+/, '').replace(/^!! |^XX /, '');
      ln.innerHTML = `<span class="t">${e.t.toFixed(1)}s</span><span class="ty">${e.type}</span><span class="m"></span>`;
      ln.querySelector('.m').textContent = msg;
      ln.title = e.text;
      ln.hidden = !this.enabled.has(e.type);
      frag.appendChild(ln);
      this.counts[e.type]++;
    }
    this.el.insertBefore(frag, this.cursor);
    for (const t of Object.keys(LOG_TYPES)) this.chips[t].querySelector('.n').textContent = String(this.counts[t]);
    this.scroll();
  }
  scroll() { if (this.follow) { this._programmatic = true; this.el.scrollTop = this.el.scrollHeight; } }
}
