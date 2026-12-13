// The monkey: a 3 kg capuchin who NEVER adds force or mass to the rocket. This module only reads the finished rocket
// track. While riding he holds on at an attachment point on the side of the body and follows it. He has his own
// canopy and lets go whenever he likes: a seeded random moment (the flight seed, so replays match) anywhere after
// motor burnout, but never later than the last moment that leaves a safe opening height. Safe means the height above
// ground at release is at least what he falls during the 1.5 s canopy delay (from his real velocity there, with
// tumbling drag), plus the canopy fill distance, plus a 30 m margin. Falling oxygen (partial pressure under half of
// sea level, about 5,500 m) and an unstable rocket force the release at once. If the rocket never gets high enough
// for a safe release, he holds on and rides it down under the rocket's chute (reason 'ground'). After release he
// falls as a point mass with a tumbling drag area, opens the chosen canopy 1.5 s later (umbrella: hemispherical cup
// Cd about 1.33 on a 1.2 m diameter; parachute: 2.4 m steerable that turns toward the pad against the wind at a
// glide ratio of about 2), and lands. A player can also let go at any moment (forceRelease, seconds): the same fall
// and canopy are flown from that state, and a jump too low for the canopy to open ends in a hard landing.

import { SAMPLE_STRIDE, SAMPLE_DT, S } from './sample.js';
import { O2_SEA_LEVEL } from './atmosphere.js';
import { rotate } from './sixdof.js';
import { Rng } from './rng.js';

export const MONKEY = {
  mass: 3.0,
  tumbleCdA: 0.08, // m2, Cd about 1.0 on a tumbling 0.4 m long primate body
  canopyDelay: 1.5, // s after release
  umbrella: { diameter: 1.2, cd: 1.33, fill: 0.4 },
  parachute: { diameter: 2.4, cd: 0.9, fill: 1.0, glide: 2.0, turnRate: 0.6 },
  hypoxiaFraction: 0.5,
  safeMargin: 30, // m above the canopy delay drop and fill distance
};

const STRIDE_M = 7;

/**
 * Height above ground the monkey needs at release: the drop during the canopy delay from his real state (tumbling
 * drag, wind), plus the fill distance at the speed reached, plus the margin.
 * @param {number[]} st [x, y, z, vx, vy, vz] at release
 */
export function safeHeight(st, t0, wind, atm) {
  let [x, y, z, vx, vy, vz] = st;
  const y0 = y, h = 0.05;
  for (let t = 0; t < MONKEY.canopyDelay - 1e-9; t += h) {
    const a = atm.at(Math.max(y, 0)), w = wind(Math.max(y, 0), t0 + t);
    const rx = vx - w[0], ry = vy - w[1], rz = vz - w[2];
    const k = (-0.5 * a.rho * Math.hypot(rx, ry, rz) * MONKEY.tumbleCdA) / MONKEY.mass;
    vx += k * rx * h; vy += (k * ry - a.g) * h; vz += k * rz * h;
    x += vx * h; y += vy * h; z += vz * h;
  }
  const fall = Math.max(0, y0 - y);
  const fill = Math.max(MONKEY.umbrella.fill, MONKEY.parachute.fill);
  return fall + Math.abs(Math.min(vy, 0)) * fill + MONKEY.safeMargin;
}
const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

/**
 * @param {object} p
 * @param {Float32Array} p.samples rocket samples
 * @param {object[]} p.events rocket events
 * @param {object[]} p.failures
 * @param {object} p.spec @param {object} p.env
 * @param {(y:number,t:number)=>number[]} p.wind @param {object} p.atm
 * @param {import('../contracts.js').MonkeyPlan} p.plan
 * @returns {import('../contracts.js').MonkeyFlight|null}
 */
export function flyMonkey({ samples, events, failures, spec, plan, wind, atm, seed = 1, forceRelease = null }) {
  if (!plan || !plan.ride) return null;
  const dt = SAMPLE_DT;
  const n = Math.floor(samples.length / SAMPLE_STRIDE);
  const L = spec.length;
  const att = [spec.refRadius + 0.02, 0.5 * L, 0]; // attachment point in the model frame, on the side
  const q = [0, 0, 0, 1], r = [0, 0, 0], wv = [0, 0, 0];

  // release time: seeded random between burnout and the last safe moment; hypoxia and instability force it
  const tUnstable = (failures.find((f) => f.type === 'unstable') || {}).t ?? Infinity;
  const tLand = (events.find((e) => e.type === 'landing') || {}).t ?? (n - 1) * dt;
  const tBurn = (events.find((e) => e.type === 'burnout') || {}).t ?? 0;
  let tHyp = Infinity;
  for (let i = 0; i < n; i++) {
    const b = i * SAMPLE_STRIDE;
    if (atm.at(samples[b + S.y]).pO2 < MONKEY.hypoxiaFraction * O2_SEA_LEVEL) { tHyp = samples[b + S.t]; break; }
  }
  const iLand = Math.min(n - 1, Math.round(tLand / dt));
  const stateAt = (i) => {
    const b = i * SAMPLE_STRIDE;
    q[0] = samples[b + 4]; q[1] = samples[b + 5]; q[2] = samples[b + 6]; q[3] = samples[b + 7];
    rotate(q, att[0], att[1], att[2], r);
    rotate(q, samples[b + 11], samples[b + 12], samples[b + 13], wv);
    return [samples[b + 1] + r[0], Math.max(0, samples[b + 2] + r[1]), samples[b + 3] + r[2],
      samples[b + 8] + wv[1] * r[2] - wv[2] * r[1], samples[b + 9] + wv[2] * r[0] - wv[0] * r[2], samples[b + 10] + wv[0] * r[1] - wv[1] * r[0]];
  };
  const iLo = Math.min(iLand, Math.max(0, Math.ceil(tBurn / dt)));
  const safe = [];
  const isSafe = (i) => { const st = stateAt(i); return st[1] >= safeHeight(st, i * dt, wind, atm); };
  for (let i = iLo; i < iLand; i += 6) if (isSafe(i)) safe.push(i); // 20 Hz scan is plenty for a 1.5 s drop
  const tForce = Math.min(tHyp, tUnstable);
  let iRel, reason;
  if (safe.length) {
    iRel = safe[Math.floor(new Rng((seed ^ 0x6d6f6e6b) >>> 0).uniform() * safe.length)];
    reason = 'chosen';
  } else { iRel = iLand; reason = 'ground'; }
  if (Number.isFinite(tForce) && Math.round(tForce / dt) < iRel) {
    iRel = Math.max(0, Math.round(tForce / dt));
    reason = tHyp <= tUnstable ? 'hypoxia' : 'unstable';
  }
  if (Number.isFinite(forceRelease) && forceRelease >= 0 && forceRelease < tLand) {
    // the player let go: his own moment, then the same honest fall and canopy as any release
    const iF = Math.min(iLand, Math.round(forceRelease / dt));
    if (iF < iRel || reason === 'ground') { iRel = iF; reason = 'player'; }
  }
  iRel = Math.min(n - 1, iRel);
  const tRel = iRel * dt;
  const relState = stateAt(iRel);
  const safeMin = safeHeight(relState, tRel, wind, atm);

  const out = [];
  const pushM = (x, y, z, vx, vy, vz, c) => out.push(x, y, z, vx, vy, vz, c);
  // riding: follow the attachment point
  let last = null;
  for (let i = 0; i <= iRel; i++) {
    const [px, py, pz, vx, vy, vz] = stateAt(i);
    pushM(px, py, pz, vx, vy, vz, 0);
    last = [px, py, pz, vx, vy, vz];
  }
  if (reason === 'ground') {
    for (let i = iRel + 1; i < n; i++) pushM(last[0], 0, last[2], 0, 0, 0, 0);
    return { dt, samples: Float32Array.from(out), tRelease: tRel, reason, releaseHeight: relState[1], safeMin, tCanopy: tRel, tLanding: tLand, landing: [last[0], 0, last[2]] };
  }

  // fall and canopy
  const canopy = plan.canopy === 'parachute' ? MONKEY.parachute : MONKEY.umbrella;
  const CdSfull = canopy.cd * Math.PI * canopy.diameter * canopy.diameter / 4;
  const steer = plan.canopy === 'parachute';
  const tCanopy = tRel + MONKEY.canopyDelay;
  let [x, y, z, vx, vy, vz] = last;
  y = Math.max(y, 0.5);
  let heading = Math.atan2(vx, -vz);
  let t = tRel;
  const m = MONKEY.mass;
  let landT = null;
  const sub = 2, h = dt / sub;
  const acc = (tt, X, Y, Z, VX, VY, VZ, hd) => {
    const a = atm.at(Math.max(Y, 0));
    const w = wind(Math.max(Y, 0), tt);
    const open = tt < tCanopy ? 0 : smooth((tt - tCanopy) / canopy.fill);
    const cds = MONKEY.tumbleCdA * (1 - open) + CdSfull * open + MONKEY.tumbleCdA * 0.15 * open;
    const rx = VX - w[0], ry = VY - w[1], rz = VZ - w[2];
    const rv = Math.hypot(rx, ry, rz);
    const k = (-0.5 * a.rho * rv * cds) / m;
    let ax = k * rx, ay = k * ry - a.g, az = k * rz;
    if (steer && open > 0) {
      // glide: the horizontal air velocity relaxes toward the steered value
      const sink = Math.max(0.5, -ry);
      const Vh = canopy.glide * sink;
      const tx = Math.sin(hd), tz = -Math.cos(hd);
      const goalX = w[0] + Vh * tx, goalZ = w[2] + Vh * tz;
      const tau = 0.9;
      ax = k * rx * 0.0 + (goalX - VX) / tau * open + ax * (1 - open);
      az = (goalZ - VZ) / tau * open + az * (1 - open);
    }
    return [ax, ay, az, open];
  };
  while (out.length / STRIDE_M < 3600 / dt) {
    for (let s2 = 0; s2 < sub; s2++) {
      // steering heading toward the pad
      if (steer && t >= tCanopy + 0.5) {
        const dx = -x, dz = -z;
        const dist = Math.hypot(dx, dz);
        if (dist > 3) {
          const a0 = atm.at(Math.max(y, 0));
          const w = wind(Math.max(y, 0), t);
          const sink = Math.max(0.5, -vy);
          const Vh = canopy.glide * sink;
          const dxn = dx / dist, dzn = dz / dist;
          const wPar = w[0] * dxn + w[2] * dzn;
          const wPerpX = w[0] - wPar * dxn, wPerpZ = w[2] - wPar * dzn;
          const wp = Math.hypot(wPerpX, wPerpZ);
          let hx, hz;
          if (wp < Vh) {
            const par = Math.sqrt(Vh * Vh - wp * wp);
            hx = par * dxn - wPerpX; hz = par * dzn - wPerpZ;
          } else { hx = -wPerpX; hz = -wPerpZ; }
          const target = Math.atan2(hx, -hz);
          let dh = target - heading;
          dh = Math.atan2(Math.sin(dh), Math.cos(dh));
          const maxd = canopy.turnRate * h;
          heading += Math.max(-maxd, Math.min(maxd, dh));
        } else heading += 0; // close to the pad: hold
      }
      const a1 = acc(t, x, y, z, vx, vy, vz, heading);
      const xm = x + vx * h / 2, ym = y + vy * h / 2, zm = z + vz * h / 2;
      const a2 = acc(t + h / 2, xm, ym, zm, vx + a1[0] * h / 2, vy + a1[1] * h / 2, vz + a1[2] * h / 2, heading);
      x += (vx + a2[0] * h / 2) * h; y += (vy + a2[1] * h / 2) * h; z += (vz + a2[2] * h / 2) * h;
      vx += a2[0] * h; vy += a2[1] * h; vz += a2[2] * h;
      t += h;
      if (y <= 0) { landT = t; y = 0; vx = vy = vz = 0; break; }
    }
    const open = t < tCanopy ? 0 : smooth((t - tCanopy) / canopy.fill);
    pushM(x, y, z, vx, vy, vz, open);
    if (landT !== null) break;
  }
  return { dt, samples: Float32Array.from(out), tRelease: tRel, reason, releaseHeight: relState[1], safeMin, tCanopy, tLanding: landT ?? t, landing: [x, 0, z] };
}
