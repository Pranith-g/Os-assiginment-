// Python-compatible random.Random(seed) for non-negative integer seeds.
// Implements MT19937 with init_by_array exactly like CPython's _randommodule.c,
// and random() as (a*67108864+b)/9007199254740992 with a=genrand>>>5, b=genrand>>>6.
export class PyRandom {
  constructor(seed = 0) {
    this.mt = new Uint32Array(624);
    this.mti = 625;
    this.seed(seed);
  }
  initGenrand(s) {
    const mt = this.mt;
    mt[0] = s >>> 0;
    for (let i = 1; i < 624; i++) {
      const prev = mt[i - 1] ^ (mt[i - 1] >>> 30);
      // 1812433253 * prev + i  (mod 2^32), done in 16-bit halves to stay exact
      mt[i] = ((((prev & 0xffff0000) >>> 16) * 1812433253) << 16) + (prev & 0x0000ffff) * 1812433253 + i;
    }
    this.mti = 624;
  }
  seed(n) {
    n = Math.abs(Math.trunc(Number(n) || 0));
    // split into 32-bit words, least significant first (CPython: init_by_array)
    const key = [];
    if (n === 0) key.push(0);
    while (n > 0) { key.push(n % 4294967296 >>> 0); n = Math.floor(n / 4294967296); }
    this.initGenrand(19650218);
    const mt = this.mt;
    let i = 1, j = 0;
    let k = Math.max(624, key.length);
    for (; k; k--) {
      const prev = mt[i - 1] ^ (mt[i - 1] >>> 30);
      const mul = ((((prev & 0xffff0000) >>> 16) * 1664525) << 16) + (prev & 0x0000ffff) * 1664525;
      mt[i] = ((mt[i] ^ mul) + key[j] + j) >>> 0;
      i++; j++;
      if (i >= 624) { mt[0] = mt[623]; i = 1; }
      if (j >= key.length) j = 0;
    }
    for (k = 623; k; k--) {
      const prev = mt[i - 1] ^ (mt[i - 1] >>> 30);
      const mul = ((((prev & 0xffff0000) >>> 16) * 1566083941) << 16) + (prev & 0x0000ffff) * 1566083941;
      mt[i] = ((mt[i] ^ mul) - i) >>> 0;
      i++;
      if (i >= 624) { mt[0] = mt[623]; i = 1; }
    }
    mt[0] = 0x80000000;
  }
  genrand() {
    const mt = this.mt;
    let y;
    if (this.mti >= 624) {
      let kk;
      for (kk = 0; kk < 624 - 397; kk++) {
        y = (mt[kk] & 0x80000000) | (mt[kk + 1] & 0x7fffffff);
        mt[kk] = mt[kk + 397] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      }
      for (; kk < 623; kk++) {
        y = (mt[kk] & 0x80000000) | (mt[kk + 1] & 0x7fffffff);
        mt[kk] = mt[kk + (397 - 624)] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      }
      y = (mt[623] & 0x80000000) | (mt[0] & 0x7fffffff);
      mt[623] = mt[396] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      this.mti = 0;
    }
    y = mt[this.mti++];
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }
  random() {
    const a = this.genrand() >>> 5, b = this.genrand() >>> 6;
    return (a * 67108864 + b) / 9007199254740992;
  }
  uniform(a, b) { return a + (b - a) * this.random(); }
}
