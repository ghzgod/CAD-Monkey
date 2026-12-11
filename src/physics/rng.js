// Seeded PRNG: splitmix32 seeding into xoshiro128**. Deterministic across Node and browsers.

function splitmix32(a) {
  return function () {
    a = (a + 0x9e3779b9) | 0;
    let t = a ^ (a >>> 16);
    t = Math.imul(t, 0x21f0aaad);
    t ^= t >>> 15;
    t = Math.imul(t, 0x735a2d97);
    t ^= t >>> 15;
    return t >>> 0;
  };
}

const rotl = (x, k) => (x << k) | (x >>> (32 - k));

export class Rng {
  /** @param {number} seed uint32 */
  constructor(seed = 1) {
    const sm = splitmix32(seed >>> 0);
    this.s = new Uint32Array([sm(), sm(), sm(), sm()]);
    this._spare = null;
  }

  /** @returns {number} uint32 */
  nextU32() {
    const s = this.s;
    const r = Math.imul(rotl(Math.imul(s[1], 5), 7), 9) >>> 0;
    const t = s[1] << 9;
    s[2] ^= s[0];
    s[3] ^= s[1];
    s[1] ^= s[2];
    s[0] ^= s[3];
    s[2] ^= t;
    s[3] = rotl(s[3], 11);
    return r;
  }

  /** @returns {number} uniform in [0,1) */
  uniform() {
    return this.nextU32() / 4294967296;
  }

  range(a, b) {
    return a + (b - a) * this.uniform();
  }

  /** Standard normal by Box-Muller (pairs cached). */
  normal(mean = 0, sd = 1) {
    if (this._spare !== null) {
      const v = this._spare;
      this._spare = null;
      return mean + sd * v;
    }
    let u = 0;
    while (u < 1e-12) u = this.uniform();
    const v = this.uniform();
    const r = Math.sqrt(-2 * Math.log(u));
    this._spare = r * Math.sin(2 * Math.PI * v);
    return mean + sd * r * Math.cos(2 * Math.PI * v);
  }

  /** Weibull with shape m and scale lambda (inverse CDF). */
  weibull(m, lambda = 1) {
    let u = 0;
    while (u < 1e-12) u = this.uniform();
    return lambda * Math.pow(-Math.log(u), 1 / m);
  }

  /** Weibull draw with median 1 (strength scatter multiplier). */
  weibullMedian1(m) {
    return this.weibull(m, 1 / Math.pow(Math.LN2, 1 / m));
  }

  /** Independent child stream so modules do not disturb each other's draws. */
  fork(tag) {
    return new Rng((this.nextU32() ^ Math.imul(tag >>> 0, 0x9e3779b1)) >>> 0);
  }
}

export function makeRng(seed) {
  return new Rng(seed);
}
