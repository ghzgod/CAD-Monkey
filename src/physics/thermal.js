// Thermal: transient 1D radial finite difference through motor case, air gap, mount wall, air gap and body wall, at
// stations along the motor and angular bins around it. Heat input is tied to the thrust curve and burn time, with a
// seeded hot-spot (angle, intensity, width) so the melt is asymmetric and differs every flight. Planar slab walls
// (wall thickness is 5 to 20 percent of the radius), backward Euler, tridiagonal solve per column.
//
// CALIBRATION AND SOURCES. No published measurement of a hobby motor case outer temperature history was found in the
// open literature (searched: NAR S&T motor testing manual, Nakka Rocketry, forum threads, Aerotech and Cesaroni
// documents). What exists and is used as anchors:
//   - NFPA 1125 7.4.1 / NAR certification: external case temperature must not exceed 200 C (473 K) at any time.
//   - Cesaroni Technology estimate of an average case temperature near 100 C for its reloads (quoted on the
//     Rocketry Forum thread "Casing Temperature During and After Firing").
//   - Nakka, "Thermal Protection for Rocket Motor Casings": a bare 6061 aluminium tube (63.5 mm OD, 1.65 mm wall)
//     with a thermocouple on the outside; derived convective coefficient h = 55 W/m2K for the flame side of the torch
//     test (not a motor burn, used only as an order of magnitude for the wall-side film).
// ASSUMPTION: the gas-side heat transfer coefficient scale H0 below is tuned so that an aluminium reload case peaks
// near 100 to 130 C on its outer surface a few tens of seconds after a 2 to 3 s burn (within the 200 C limit and
// around the manufacturer estimate), and a paper-cased black powder motor stays under 60 C. These are assumptions,
// not measurements; the physics (wall conduction, gap, filament Tg and HDT) is real, the heat input scale is not.

import { overhangOf } from './motor.js';

const SIGMA = 5.670374e-8;
const K = 3; // stations along the motor
const B = 12; // angular bins
const OUT_DT = 0.5;

const CASES = {
  paper: { t: 0.0008, k: 0.25, rho: 700, c: 1400, eps: 0.9, Tg: 1900, H0: 12 },
  composite: { t: 0.002, k: 0.6, rho: 1800, c: 1100, eps: 0.9, Tg: 2800, H0: 150 },
  aluminum: { t: 0.0025, k: 167, rho: 2700, c: 900, eps: 0.3, Tg: 2800, H0: 190 },
};

const smooth = (x, a, b) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * @param {object} p
 * @param {import('../contracts.js').RocketSpec} p.spec
 * @param {object} p.motor      motor instance from motor.js
 * @param {object} p.material   filaments.json entry
 * @param {number} p.tEnd       simulate until this time, s
 * @param {import('./rng.js').Rng} p.rng
 * @param {number} p.Tamb       ambient K
 */
export function runThermal({ spec, motor, material, tEnd, rng, Tamb }) {
  const meta = motor.meta;
  const cs = CASES[meta.caseType] || CASES.composite;
  const mount = spec.mount || { sAft: spec.length, innerDiameter: meta.diameter + 0.0005, length: meta.length, wall: 0.002 };
  const gap1 = Math.max(0.0002, (mount.innerDiameter - meta.diameter) / 2);
  const wallM = Math.max(0.0004, mount.wall || 0.002);
  const mountOutR = mount.innerDiameter / 2 + wallM;
  const gap2 = Math.max(0.0005, spec.refRadius - mountOutR - Math.max(0.0008, (spec.print.walls || 2) * (spec.print.lineWidth || 0.0004)));
  const wallB = Math.max(0.0008, (spec.print.walls || 2) * (spec.print.lineWidth || 0.0004));

  // hot spot
  const phi0 = rng.range(0, 2 * Math.PI);
  const inten = rng.range(0.15, 0.9);
  const width = rng.range(0.45, 1.0);
  const mult = new Float64Array(B);
  let ms = 0;
  for (let j = 0; j < B; j++) {
    let d = Math.abs(((j + 0.5) * 2 * Math.PI) / B - phi0);
    d = Math.min(d, 2 * Math.PI - d);
    mult[j] = Math.exp((-d * d) / (2 * width * width));
    ms += mult[j];
  }
  for (let j = 0; j < B; j++) mult[j] = 1 + inten * (mult[j] / (ms / B) - 1);

  // layers: case, mount, body, node counts and positions
  const nc = 3, nm = 6, nb = 3, N = nc + nm + nb;
  const dx = new Float64Array(N), kk = new Float64Array(N), cv = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    if (i < nc) { dx[i] = cs.t / nc; kk[i] = cs.k; cv[i] = cs.rho * cs.c; }
    else if (i < nc + nm) { dx[i] = wallM / nm; kk[i] = material.conductivity; cv[i] = material.density * material.specificHeat; }
    else { dx[i] = wallB / nb; kk[i] = material.conductivity; cv[i] = material.density * material.specificHeat; }
  }
  const iMountIn = nc;
  // conductance between neighbouring nodes (W/m2K); the two gaps replace the half-cells they sit between
  const Gc = new Float64Array(N - 1);
  for (let i = 0; i < N - 1; i++) Gc[i] = 1 / (dx[i] / (2 * kk[i]) + dx[i + 1] / (2 * kk[i + 1]));
  const epsMount = 0.9;
  const T = new Float64Array(K * B * N).fill(Tamb);
  const tb = motor.burnTime;
  const Fav = motor.totalImpulse / tb;
  const dtOut = OUT_DT;
  const nOut = Math.max(2, Math.ceil(tEnd / dtOut) + 1);
  const out = new Float32Array(nOut * K * B);
  const peak = new Float64Array(K * B).fill(Tamb);
  let caseOuterPeak = Tamb;
  const stations = [];
  const sEnd = mount.sAft + overhangOf(meta, mount); // aft end of the case: past the mount when the motor sticks out
  for (let k = 0; k < K; k++) stations.push(sEnd - (meta.length * (k + 0.5)) / K);
  const lower = new Float64Array(N), diag = new Float64Array(N), upper = new Float64Array(N), rhs = new Float64Array(N), cp = new Float64Array(N);
  const tMeanMount = new Float64Array(nOut * K); // mean over bins of the mount inner node, per output time and station
  let tNow = 0, iOut = 0;
  const Tsoft = material.hdt;
  let firstSoft = null;

  function snapshot() {
    for (let k = 0; k < K; k++) {
      let m = 0;
      for (let j = 0; j < B; j++) {
        const v = T[(k * B + j) * N + iMountIn];
        out[iOut * K * B + k * B + j] = v;
        m += v;
      }
      tMeanMount[iOut * K + k] = m / B;
    }
    iOut++;
  }
  snapshot();

  while (iOut < nOut) {
    const dt = tNow < tb + 1 ? 0.05 : tNow < tb + 12 ? 0.2 : 0.5;
    const tm = tNow + dt;
    const tau = tm / tb;
    const Fn = motor.thrust(tm - 1e-9) / Fav;
    const hg = cs.H0 * (0.04 + 0.96 * Math.pow(Math.max(Fn, 0), 0.8)) * (tm < tb ? 1 : Math.exp(-(tm - tb) / 0.5));
    for (let k = 0; k < K; k++) {
      const zeta = (k + 0.5) / K; // 0 aft, 1 fore
      let expo;
      if (meta.caseType === 'paper') expo = smooth(tau, zeta * 0.8 - 0.1, zeta * 0.8 + 0.2) * (tau > 1 ? 1 : 1);
      else expo = Math.max(0.25 * (1 - zeta), smooth(tau, 0.55 + 0.25 * zeta, 1.0));
      for (let j = 0; j < B; j++) {
        const col = (k * B + j) * N;
        // linearised radiation in gaps and to the room
        const Tc = T[col + nc - 1], Tm = T[col + nc];
        const Tma = 0.5 * (Tc + Tm);
        const eEff1 = 1 / (1 / cs.eps + 1 / epsMount - 1);
        const hr1 = 4 * SIGMA * eEff1 * Tma * Tma * Tma;
        const Gg1 = 1 / (1 / (0.026 / gap1 + hr1 + 1e-9));
        const Tm2 = T[col + nc + nm - 1], Tb = T[col + nc + nm];
        const Tma2 = 0.5 * (Tm2 + Tb);
        const hr2 = 4 * SIGMA * (epsMount / (2 - epsMount)) * Tma2 * Tma2 * Tma2;
        const Gg2 = 0.026 / gap2 + hr2;
        const To = T[col + N - 1];
        const hOut = 10 + 4 * SIGMA * 0.9 * To * To * To;
        // assemble
        for (let i = 0; i < N; i++) {
          const C = (cv[i] * dx[i]) / dt;
          let dg = C, rh = C * T[col + i];
          let lo = 0, up = 0;
          if (i > 0) { const g = i === nc ? 1 / (1 / Gc[i - 1] + 1 / Gg1) : i === nc + nm ? 1 / (1 / Gc[i - 1] + 1 / Gg2) : Gc[i - 1]; dg += g; lo = -g; }
          if (i < N - 1) { const g = i === nc - 1 ? 1 / (1 / Gc[i] + 1 / Gg1) : i === nc + nm - 1 ? 1 / (1 / Gc[i] + 1 / Gg2) : Gc[i]; dg += g; up = -g; }
          if (i === 0) { const q = hg * expo * mult[j]; dg += q; rh += q * cs.Tg; }
          if (i === N - 1) { dg += hOut; rh += hOut * Tamb; }
          lower[i] = lo; diag[i] = dg; upper[i] = up; rhs[i] = rh;
        }
        // Thomas
        cp[0] = upper[0] / diag[0]; rhs[0] /= diag[0];
        for (let i = 1; i < N; i++) {
          const m = diag[i] - lower[i] * cp[i - 1];
          cp[i] = upper[i] / m;
          rhs[i] = (rhs[i] - lower[i] * rhs[i - 1]) / m;
        }
        T[col + N - 1] = rhs[N - 1];
        for (let i = N - 2; i >= 0; i--) T[col + i] = rhs[i] - cp[i] * T[col + i + 1];
        const v = T[col + iMountIn];
        if (T[col + nc - 1] > caseOuterPeak) caseOuterPeak = T[col + nc - 1];
        if (v > peak[k * B + j]) peak[k * B + j] = v;
        if (v > Tsoft && firstSoft === null) firstSoft = { t: tm, k, j, T: v };
      }
    }
    tNow = tm;
    while (iOut < nOut && iOut * dtOut <= tNow + 1e-9) snapshot();
  }

  // softened regions: runs of bins over Tsoft per station
  const softened = [];
  for (let k = 0; k < K; k++) {
    const s0 = sEnd - (meta.length * (k + 1)) / K, s1 = sEnd - (meta.length * k) / K;
    let j = 0;
    const hot = Array.from({ length: B }, (_, q) => peak[k * B + q] > Tsoft);
    if (hot.every((x) => x)) { softened.push({ s0, s1, a0: 0, a1: 2 * Math.PI, peak: Math.max(...Array.from({ length: B }, (_, q) => peak[k * B + q])) }); continue; }
    let start = hot.findIndex((x, q) => x && !hot[(q + B - 1) % B]);
    if (start < 0) continue;
    const seen = new Array(B).fill(false);
    for (let c = 0; c < B; c++) {
      const q0 = (start + c) % B;
      if (!hot[q0] || seen[q0] || hot[(q0 + B - 1) % B]) continue;
      let n = 0, pk = 0;
      while (hot[(q0 + n) % B] && n < B) { seen[(q0 + n) % B] = true; pk = Math.max(pk, peak[k * B + ((q0 + n) % B)]); n++; }
      softened.push({ s0, s1, a0: (q0 * 2 * Math.PI) / B, a1: ((q0 + n) * 2 * Math.PI) / B, peak: pk });
    }
  }
  let hotCol = null;
  for (let k = 0; k < K; k++) for (let j = 0; j < B; j++) if (!hotCol || peak[k * B + j] > hotCol.T) hotCol = { k, j, T: peak[k * B + j] };

  /** mean mount inner temperature around the ring at time t for the hottest-on-average station */
  function maxRingMeanAt(t) {
    const i = Math.min(nOut - 1, Math.max(0, Math.round(t / dtOut)));
    let m = 0;
    for (let k = 0; k < K; k++) m = Math.max(m, tMeanMount[i * K + k]);
    return m;
  }

  return {
    thermal: { stations, bins: B, dt: dtOut, T: out, softened, nStations: K },
    hotSpot: { angle: phi0, intensity: inten },
    peakMount: hotCol.T, caseOuterPeak, hotAngle: ((hotCol.j + 0.5) * 2 * Math.PI) / B, hotStation: stations[hotCol.k],
    firstSoft: firstSoft && { t: firstSoft.t, T: firstSoft.T, s: stations[firstSoft.k], angle: ((firstSoft.j + 0.5) * 2 * Math.PI) / B },
    maxRingMeanAt, Tsoft, tgMount: material.tg,
  };
}
