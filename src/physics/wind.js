// Wind: power-law shear from the 10 m speed, plus OpenRocket-style pink-noise turbulence driven by gustiness.
// OpenRocket technical documentation section 4.1.2 (pink noise, 1/f^(5/3) spectrum, Kasdin 1995 filter).

import { Rng } from './rng.js';

const ALPHA = 1 / 7; // open terrain shear exponent
const TAPS = 96;
const RATE = 20; // Hz noise grid

function kasdinCoeffs(alpha, n) {
  const h = new Float64Array(n);
  h[0] = 1;
  for (let k = 1; k < n; k++) h[k] = ((k - 1 + alpha / 2) * h[k - 1]) / k;
  return h;
}

class Pink {
  constructor(rng, alpha = 5 / 3) {
    this.rng = rng;
    this.h = kasdinCoeffs(alpha, TAPS);
    let v = 0;
    for (const c of this.h) v += c * c;
    this.norm = 1 / Math.sqrt(v);
    this.buf = new Float64Array(TAPS);
    for (let i = 0; i < TAPS * 3; i++) this.step();
    this.prev = this.step();
    this.next = this.step();
    this.k = 0;
  }
  step() {
    const b = this.buf;
    b.copyWithin(1, 0, TAPS - 1);
    b[0] = this.rng.normal();
    let s = 0;
    for (let i = 0; i < TAPS; i++) s += this.h[i] * b[i];
    return s * this.norm;
  }
  /** unit-variance sample at time t (s), linear between grid points; t must not go backwards by more than a cell */
  at(t) {
    const idx = Math.max(0, Math.floor(t * RATE));
    while (this.k < idx) { this.prev = this.next; this.next = this.step(); this.k++; }
    const f = t * RATE - this.k;
    return this.prev + (this.next - this.prev) * Math.min(Math.max(f, 0), 1);
  }
}

/**
 * @param {{windSpeed:number,windFrom:number,gustiness:number}} env
 * @param {number} seed
 * @returns {(y:number,t:number)=>number[]} wind velocity in world frame [x,y,z], m/s
 */
export function makeWind(env, seed) {
  const rng = new Rng((seed ^ 0x5bd1e995) >>> 0);
  const nE = new Pink(rng.fork(1)), nN = new Pink(rng.fork(2)), nU = new Pink(rng.fork(3));
  const to = (env.windFrom || 0) + Math.PI; // wind blows toward
  const dirE = Math.sin(to), dirN = Math.cos(to);
  const u10 = env.windSpeed || 0;
  const g = Math.max(0, env.gustiness || 0);
  return function wind(y, t) {
    const z = Math.max(y, 0.5);
    const mean = u10 * Math.pow(z / 10, ALPHA);
    const sd = g * 0.3 * (mean + 0.3);
    const e = mean * dirE + sd * nE.at(t);
    const n = mean * dirN + sd * nN.at(t);
    return [e, 0.5 * sd * nU.at(t), -n]; // z axis points south
  };
}

export const meanWind = (env, y) => (env.windSpeed || 0) * Math.pow(Math.max(y, 0.5) / 10, ALPHA);
