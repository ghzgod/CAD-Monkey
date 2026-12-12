// Six degree of freedom rigid body flight with a quaternion attitude, integrated by an adaptive Dormand-Prince
// RK45 (Dormand and Prince 1980, FSAL). State: cg position (3), cg velocity (3), quaternion xyzw model-to-world (4),
// angular velocity in the model frame (3). Model frame +Y runs along the axis toward the nose.
//
// Aerodynamic and atmospheric coefficients are frozen over each 1/120 s sample interval (changes inside 8 ms are
// below the integration tolerance), thrust and attitude evolve continuously inside it.
// Phases: launch rail (1-D, constrained, with tip-off at the exit), free flight (6-DOF), canopy descent (point mass
// with the attitude slaved to a hanging pose). Unstable rockets tumble through the crossflow terms of aero.js.

import { SAMPLE_STRIDE, SAMPLE_DT } from './sample.js';
import { inflation, chuteCdS, openChute, openingShock } from './recovery.js';
import { flutterVelocity, effectiveShear, tubeCapacity, couplerCapacity, landingCapacity } from './structure.js';
import { makeAero } from './aero.js';
import { overhangOf } from './motor.js';
import { simulateBreakup, describeBreakup } from './breakup.js';
import { buildRecovery, separate, normalizeQuats, recordRow, REC_STRIDE, N_STATE } from './multibody.js';

// ---------- Dormand-Prince 5(4) ----------

const C2 = 1 / 5, C3 = 3 / 10, C4 = 4 / 5, C5 = 8 / 9;
const A21 = 1 / 5;
const A31 = 3 / 40, A32 = 9 / 40;
const A41 = 44 / 45, A42 = -56 / 15, A43 = 32 / 9;
const A51 = 19372 / 6561, A52 = -25360 / 2187, A53 = 64448 / 6561, A54 = -212 / 729;
const A61 = 9017 / 3168, A62 = -355 / 33, A63 = 46732 / 5247, A64 = 49 / 176, A65 = -5103 / 18656;
const B1 = 35 / 384, B3 = 500 / 1113, B4 = 125 / 192, B5 = -2187 / 6784, B6 = 11 / 84;
const E1 = 71 / 57600, E3 = -71 / 16695, E4 = 71 / 1920, E5 = -17253 / 339200, E6 = 22 / 525, E7 = -1 / 40;

/**
 * Integrate y' = f(t, y) from t0 to t1 with adaptive step control.
 * @param {(t:number,y:Float64Array,dy:Float64Array)=>void} f
 * @param {number} t0
 * @param {Float64Array} y state, advanced in place
 * @param {number} t1
 * @param {{rtol?:number,atol?:number,h0?:number,hmax?:number,onStep?:Function}} [o]
 * @returns {{steps:number,evals:number,rejected:number}}
 */
export function dopri45(f, t0, y, t1, o = {}) {
  const n = y.length;
  const rtol = o.rtol ?? 1e-7, atol = o.atol ?? 1e-9;
  const hmax = o.hmax ?? (t1 - t0);
  let h = Math.min(o.carry && o.hFree ? o.hFree : o.h0 ?? (t1 - t0), hmax); // o.carry: start from the step the last call ended on
  const k1 = new Float64Array(n), k2 = new Float64Array(n), k3 = new Float64Array(n), k4 = new Float64Array(n);
  const k5 = new Float64Array(n), k6 = new Float64Array(n), k7 = new Float64Array(n);
  const yt = new Float64Array(n), yn = new Float64Array(n);
  let t = t0, steps = 0, evals = 1, rejected = 0;
  f(t, y, k1);
  while (t < t1 - 1e-14) {
    if (o.carry) o.hFree = h; // the controller's own step, before the clip to t1
    if (t + h > t1) h = t1 - t;
    for (let i = 0; i < n; i++) yt[i] = y[i] + h * A21 * k1[i];
    f(t + C2 * h, yt, k2);
    for (let i = 0; i < n; i++) yt[i] = y[i] + h * (A31 * k1[i] + A32 * k2[i]);
    f(t + C3 * h, yt, k3);
    for (let i = 0; i < n; i++) yt[i] = y[i] + h * (A41 * k1[i] + A42 * k2[i] + A43 * k3[i]);
    f(t + C4 * h, yt, k4);
    for (let i = 0; i < n; i++) yt[i] = y[i] + h * (A51 * k1[i] + A52 * k2[i] + A53 * k3[i] + A54 * k4[i]);
    f(t + C5 * h, yt, k5);
    for (let i = 0; i < n; i++) yt[i] = y[i] + h * (A61 * k1[i] + A62 * k2[i] + A63 * k3[i] + A64 * k4[i] + A65 * k5[i]);
    f(t + h, yt, k6);
    for (let i = 0; i < n; i++) yn[i] = y[i] + h * (B1 * k1[i] + B3 * k3[i] + B4 * k4[i] + B5 * k5[i] + B6 * k6[i]);
    f(t + h, yn, k7);
    evals += 6;
    let err = 0;
    const nErr = o.nErr ?? n, accHi = o.accHi ?? n; // entries nErr up to accHi are energy accumulators: absolute tolerance o.accTol (J)
    for (let i = 0; i < n; i++) {
      const e = h * (E1 * k1[i] + E3 * k3[i] + E4 * k4[i] + E5 * k5[i] + E6 * k6[i] + E7 * k7[i]);
      const sc = i < nErr || i >= accHi ? atol + rtol * Math.max(Math.abs(y[i]), Math.abs(yn[i])) : o.accTol;
      err = Math.max(err, Math.abs(e) / sc);
    }
    if (err <= 1 || h < 1e-9) {
      t += h;
      for (let i = 0; i < n; i++) { y[i] = yn[i]; k1[i] = k7[i]; }
      steps++;
      if (o.onStep) o.onStep(t, y);
    } else rejected++;
    const fac = err === 0 ? 5 : Math.min(5, Math.max(0.2, 0.9 * Math.pow(err, -0.2)));
    h = Math.min(h * fac, hmax);
  }
  return { steps, evals, rejected };
}

// ---------- quaternion helpers (x y z w) ----------

export function quatFromTo(ux, uy, uz) {
  // rotation taking +Y to the unit vector u
  const ax = uz, az = -ux, s = Math.hypot(ax, az);
  const ang = Math.acos(Math.max(-1, Math.min(1, uy)));
  if (s < 1e-9) return uy >= 0 ? [0, 0, 0, 1] : [1, 0, 0, 0];
  const sn = Math.sin(ang / 2) / s;
  return [ax * sn, 0, az * sn, Math.cos(ang / 2)];
}

/** rotate body vector by q into world, writes to out */
export function rotate(q, x, y, z, out) {
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  out[0] = x + qw * tx + (qy * tz - qz * ty);
  out[1] = y + qw * ty + (qz * tx - qx * tz);
  out[2] = z + qw * tz + (qx * ty - qy * tx);
}

/** rotate world vector into body (inverse rotation) */
export function unrotate(q, x, y, z, out) {
  rotate([-q[0], -q[1], -q[2], q[3]], x, y, z, out);
}

// ---------- mass properties ----------

export function makeMassModel(spec, motorMeta, chuteMass) {
  const L = spec.length;
  // aft-flush in the mount; a motor longer than the mount sits on the forward stop, so its centre moves aft by the overhang
  const sMotor = spec.mount ? spec.mount.sAft - motorMeta.length / 2 + overhangOf(motorMeta, spec.mount) : L - motorMeta.length / 2;
  const sChute = spec.recoveryBay ? spec.recoveryBay.sBay : 0.35 * L;
  const rm = motorMeta.diameter / 2, lm = motorMeta.length;
  const r2 = motorMeta.clusterR2 || 0; // mean squared port offset of a cluster, parallel-axis term
  const dry = spec.dry;
  const out = { m: 0, cg: 0, It: 0, Ia: 0 };
  return function props(mMotor, withChute = true) {
    const mc = withChute ? chuteMass : 0;
    const m = dry.mass + mMotor + mc;
    const cg = (dry.mass * dry.cg + mMotor * sMotor + mc * sChute) / m;
    out.m = m;
    out.cg = cg;
    out.It = dry.Iyy + dry.mass * Math.pow(dry.cg - cg, 2) + mMotor * (lm * lm / 12 + rm * rm / 4 + r2 / 2 + Math.pow(sMotor - cg, 2)) + mc * Math.pow(sChute - cg, 2);
    out.Ia = dry.Ixx + (mMotor * (rm * rm / 2 + r2));
    return out;
  };
}

// ---------- the flight ----------

/**
 * Run the flight. Everything the physics needs is in `s`; returns raw tracks and events.
 * @param {object} s  see simulate.js for the fields
 */
const BREAKUP_MIN_SPEED = 7; // m/s; below this a printed rocket on a canopy only tips over

export function flyRocket(s) {
  const { spec, launch, motor, chute, atm, wind, rng, thermal, mat, props } = s;
  let aero = s.aero;
  const L = spec.length;
  const Aref = aero.Aref;
  const dt = SAMPLE_DT;
  const events = [], failures = [];
  const ev = (type, t, detail) => events.push(detail ? { type, t, detail } : { type, t });
  const fail = (type, t, partIds, message, extra = {}) => failures.push({ type, t, partIds, message, ...extra });

  // growable sample buffer
  let cap = 4096, buf = new Float32Array(cap * SAMPLE_STRIDE), ns = 0;
  function put(t, o, q, v, w, m, cgS, thrust, drag, mach, alpha, infl, burning) {
    if (ns >= cap) { const nb = new Float32Array(cap * 2 * SAMPLE_STRIDE); nb.set(buf); buf = nb; cap *= 2; }
    const b = ns * SAMPLE_STRIDE;
    buf[b] = t; buf[b + 1] = o[0]; buf[b + 2] = o[1]; buf[b + 3] = o[2];
    buf[b + 4] = q[0]; buf[b + 5] = q[1]; buf[b + 6] = q[2]; buf[b + 7] = q[3];
    buf[b + 8] = v[0]; buf[b + 9] = v[1]; buf[b + 10] = v[2];
    buf[b + 11] = w[0]; buf[b + 12] = w[1]; buf[b + 13] = w[2];
    buf[b + 14] = m; buf[b + 15] = cgS; buf[b + 16] = thrust; buf[b + 17] = drag; buf[b + 18] = mach; buf[b + 19] = alpha;
    buf[b + 20] = infl; buf[b + 21] = burning;
    ns++;
  }

  // launch geometry
  const rail = launch.rail;
  const th = rail.angle, hd = rail.heading;
  const u = [Math.sin(th) * Math.sin(hd), Math.cos(th), -Math.sin(th) * Math.cos(hd)];
  const q0 = quatFromTo(u[0], u[1], u[2]);
  const tmp = [0, 0, 0], tmp2 = [0, 0, 0];
  const tbn = motor.burnTime;
  const motorTilt = s.nominal ? [0, 0] : [rng.normal(0, 0.0018), rng.normal(0, 0.0018)]; // thrust line misalignment, rad
  const draw = () => (s.nominal ? 1 : Math.min(1.3, Math.max(0.5, rng.weibullMedian1(mat.weibull))));
  const bucklingW = draw(), couplerW = draw(), landingW = draw();
  const orient = spec.print.finOrientation || 'flat';
  const Gfin = spec.finSets.map((f) => effectiveShear(mat, spec.print, f.thickness, orient));
  const tubeCap = tubeCapacity(spec, mat, bucklingW).capacity;
  const coupCap = couplerCapacity(spec, mat, couplerW);
  const landCap = landingCapacity(spec, mat, landingW);

  const motorMass = (t) => motor.mass(t);
  const hasEjectCharge = motor.meta.delays.length > 0 && !motor.meta.plugged;
  let tEject = launch.deploy === 'ejection' ? (hasEjectCharge ? motor.ejectionTime : Infinity) : Infinity;
  let kickoutChecked = false, kicked = false;
  let deployed = false, tDeployAt = Infinity, shearFail = false, noChute = false, apogeeT = null, apogeeY = 0;
  let chuteOn = false;
  // the recovery multibody (airframe, nose cone, canopy knot on the shock cord), alive from the ejection to the end
  let sys = null, Y = null, touchdown = false, landIdx = -1, tTouch = 0, restT = 0, speedBeforeContact = 0, tdLog = null;
  let rcap = 1024, rbuf = new Float32Array(rcap * REC_STRIDE), nrec = 0, recI0 = -1, peakTension = 0;
  const TOUCH_MAX = 30, REST_HOLD = 1.0, REST_KE = 1e-3;
  const chuteY = L * 0.9; // model-frame height of the cord attachment (0.1 L from the nose)
  let burnoutLogged = false, railExitT = null, railExitSpeed = 0, flutterT = 0, unstableT = 0, unstableLogged = false;
  let landKE = 0, landV = 0;
  let maxCompress = 0, bucklingLogged = false, finsLost = false, landed = false, landT = 0;
  let speedMax = 0, machMax = 0, accMax = 0, apogeeSampleY = -1;

  // ---------- state ----------
  const y = new Float64Array(13);
  const pr = props(motorMass(0));
  const ycg0 = L - pr.cg;
  // rail phase: origin travel s along u
  let sTravel = 0, sDot = 0;
  let t = 0, nextGrid = dt;

  // frozen coefficients
  const P = { rho: 1.2, V: 0, cd0: 0.5, co: null, wx: 0, wy: 0, wz: 0, m: 1, cg: 0.3, It: 1e-3, Ia: 1e-4, Dpitch: 0, ycg: 0, ycp: 0, burning: false, finLost: false };
  const dy13 = new Float64Array(13);
  const qn = [0, 0, 0, 1], R3 = [0, 0, 0], B3v = [0, 0, 0];
  let lastPose = null, breakup = null;
  let lastAlpha = 0, lastMach = 0, lastDrag = 0, lastThrust = 0;

  function rhs(tt, st, d) {
    const qx = st[6], qy = st[7], qz = st[8], qw = st[9];
    const inv = 1 / Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
    qn[0] = qx * inv; qn[1] = qy * inv; qn[2] = qz * inv; qn[3] = qw * inv;
    // air-relative velocity in the body frame
    unrotate(qn, st[3] - P.wx, st[4] - P.wy, st[5] - P.wz, R3);
    const wx = R3[0], wy = R3[1], wz = R3[2];
    const V = Math.sqrt(wx * wx + wy * wy + wz * wz);
    let Fx = 0, Fy = 0, Fz = 0, Tx = 0, Ty = 0, Tz = 0;
    const ox = st[10], oy = st[11], oz = st[12];
    const ycg = P.ycg;
    const thr = motor.thrust(tt);
    // thrust along +Y with a small tilt, applied at the aft end
    Fy += thr; Fx += thr * motorTilt[0]; Fz += thr * motorTilt[1];
    Tx += -ycg * (thr * motorTilt[1]); Tz += ycg * (thr * motorTilt[0]);
    if (motor.moment && thr > 0) { const mo = motor.moment(tt); Tx += mo[0]; Tz += mo[1]; } // clustered motors: each thrust acts at its port offset
    let drag = 0;
    if (V > 0.05) {
      const qd = 0.5 * P.rho * V * V;
      const lat = Math.hypot(wx, wz);
      const alpha = Math.atan2(lat, wy);
      const nf = aero.normalFast(P.co, alpha);
      const CN = Math.abs(nf.CN);
      const qA = qd * Aref;
      let fl = -CN * qA;
      let fxa = 0, fza = 0;
      if (lat > 1e-9) { fxa = (fl * wx) / lat; fza = (fl * wz) / lat; }
      const ca = Math.cos(alpha);
      const fya = -P.cd0 * ca * ca * qA * (wy >= 0 ? 1 : -1);
      // fin cant and misalignment (acts along the axis flow)
      const fin = wy > 0 && !P.finLost ? ca * ca : 0;
      const ffx = P.co.fx * qA * fin, ffz = P.co.fz * qA * fin;
      const ryc = L - nf.x - ycg;
      const ryf = (P.co.cnaF > 1e-9 ? L - P.co.xnF / P.co.cnaF : L - nf.x) - ycg;
      Fx += fxa + ffx; Fy += fya; Fz += fza + ffz;
      Tx += ryc * fza + ryf * ffz;
      Tz += -ryc * fxa - ryf * ffx;
      // roll forcing and damping, pitch and yaw damping
      const rollForce = P.co.fr * qA * fin;
      Ty += rollForce - 0.5 * P.rho * V * P.co.rd * oy;
      const cgS = P.cg;
      const Dd = P.co.S0 - 2 * cgS * P.co.S1 + cgS * cgS * P.co.S2 + 0.315 * (aero.planArea / Aref) * (Math.pow(aero.xPlan - cgS, 2) + (L * L) / 12);
      const cdamp = 0.5 * P.rho * V * Aref * Dd;
      Tx += -cdamp * ox; Tz += -cdamp * oz;
      drag = -(Fx * wx + Fy * wy + Fz * wz) / V; // rough, thrust excluded below
      drag = -((fxa + ffx) * wx + fya * wy + (fza + ffz) * wz) / V;
      lastAlpha = alpha; lastMach = V / P.a;
    }
    lastDrag = drag; lastThrust = thr;
    // dispersion runs (Monte Carlo, s.light) skip the recovery multibody: the whole rocket hangs from the canopy force acting at
    // the cord attachment near the nose. The multibody of multibody.js is the model of a played flight.
    if (chuteOn && s.light) {
      const ry = chuteY - ycg;
      const ux = wx + oy * 0 - oz * ry, uy = wy, uz = wz + ox * ry; // body-frame air-relative velocity of the attachment point
      const um = Math.sqrt(ux * ux + uy * uy + uz * uz), kc = -0.5 * P.rho * chuteCdS(chute, tt) * um;
      const cx = kc * ux, cy = kc * uy, cz = kc * uz;
      Fx += cx; Fy += cy; Fz += cz;
      Tx += ry * cz; Tz += -ry * cx;
    }
    // after the ejection charge the rocket is the three body recovery system of multibody.js; this rhs is the intact rocket
    // world acceleration
    rotate(qn, Fx, Fy, Fz, B3v);
    d[0] = st[3]; d[1] = st[4]; d[2] = st[5];
    d[3] = B3v[0] / P.m; d[4] = B3v[1] / P.m - P.g; d[5] = B3v[2] / P.m;
    // attitude
    d[6] = 0.5 * (qw * ox + qy * oz - qz * oy);
    d[7] = 0.5 * (qw * oy + qz * ox - qx * oz);
    d[8] = 0.5 * (qw * oz + qx * oy - qy * ox);
    d[9] = -0.5 * (qx * ox + qy * oy + qz * oz);
    // Euler equations (axis is Y: Ia about Y, It transverse)
    d[10] = (Tx - (P.It - P.Ia) * oy * oz) / P.It;
    d[11] = Ty / P.Ia;
    d[12] = (Tz - (P.Ia - P.It) * ox * oy) / P.It;
  }

  function freeze(tt, cgPos, vel, quat, finalMotor) {
    const mm = motorMass(tt);
    const pp = props(mm, true);
    P.m = pp.m; P.cg = pp.cg; P.It = pp.It; P.Ia = pp.Ia; P.ycg = L - pp.cg;
    const yy = Math.max(cgPos[1], 0);
    const a = atm.at(yy);
    P.rho = a.rho; P.a = a.a; P.g = a.g; P.mu = a.mu; P.pO2 = a.pO2; P.P = a.P;
    const w = wind(yy, tt);
    P.wx = w[0]; P.wy = w[1]; P.wz = w[2];
    unrotate(quat, vel[0] - P.wx, vel[1] - P.wy, vel[2] - P.wz, tmp2);
    const V = Math.hypot(tmp2[0], tmp2[1], tmp2[2]);
    P.V = V;
    const M = V / P.a;
    P.burning = tt < tbn;
    // game scale hooks: Mach and Reynolds number follow the scaled world, the structural checks keep the true speed of sound
    P.co = aero.coefs(M * (s.mscale || 1));
    P.cd0 = aero.cd0(M * (s.mscale || 1), P.rho, P.mu / (s.rscale || 1), Math.max(V, 0.1), P.burning) * (P.broken ? 3 : 1);
    P.finLost = finsLost;
  }

  function originOf(cg, quat, ycgm, out) {
    rotate(quat, 0, ycgm, 0, out);
    return [cg[0] - out[0], cg[1] - out[1], cg[2] - out[2]];
  }

  // ---------- pad and rail ----------
  const railLen = rail.length;
  const cgPos = [0, ycg0 * u[1], 0];
  // initial sample on the pad
  const qCur = q0.slice();
  const zero3 = [0, 0, 0];
  put(0, [0, 0, 0], qCur, zero3, zero3, pr.m, pr.cg, 0, 0, 0, 0, 0, 0);
  ev('ignition', 0);
  {
    const hRail = 1 / 960;
    let tt = 0, nextSample = dt, step = 0;
    const cgOff = [u[0] * ycg0, u[1] * ycg0, u[2] * ycg0]; // cg offset from origin along the axis
    let onRail = true;
    while (onRail) {
      // frozen coefficients from the rail state
      const org = [sTravel * u[0], sTravel * u[1], sTravel * u[2]];
      const cgp = [org[0] + cgOff[0], org[1] + cgOff[1], org[2] + cgOff[2]];
      const vel = [sDot * u[0], sDot * u[1], sDot * u[2]];
      if (step % 8 === 0) freeze(tt, cgp, vel, qCur, false);
      const acc = (tg, sd) => {
        const thr = motor.thrust(tg);
        const vrx = sd * u[0] - P.wx, vry = sd * u[1] - P.wy, vrz = sd * u[2] - P.wz;
        const vr = Math.hypot(vrx, vry, vrz);
        const vax = vrx * u[0] + vry * u[1] + vrz * u[2];
        const dr = 0.5 * P.rho * vr * vax * P.cd0 * Aref;
        return (thr - dr - P.m * P.g * u[1] - (sd > 0.05 ? 0.06 * P.m * P.g * Math.sin(th) : 0)) / P.m;
      };
      // midpoint
      const a1 = acc(tt, sDot);
      let sd2 = sDot + a1 * hRail * 0.5;
      let a2 = acc(tt + hRail * 0.5, sd2);
      let sdn = sDot + a2 * hRail;
      if (sdn < 0 && sDot <= 0 && a1 <= 0) sdn = 0; // held by the pad
      sTravel += 0.5 * (sDot + sdn) * hRail;
      sDot = sdn;
      tt += hRail; step++;
      if (!Number.isFinite(sTravel + sDot)) throw new Error(`rail state is not finite at ${tt.toFixed(3)} s (check the launch environment)`); // never spin forever on bad input
      if (!burnoutLogged && tt >= tbn) { burnoutLogged = true; ev('burnout', tbn); }
      if (tt >= nextSample - 1e-12) {
        const o2 = [sTravel * u[0], sTravel * u[1], sTravel * u[2]];
        const vv = [sDot * u[0], sDot * u[1], sDot * u[2]];
        const pp = props(motorMass(tt), true);
        const V = Math.hypot(sDot * u[0] - P.wx, sDot * u[1] - P.wy, sDot * u[2] - P.wz);
        put(nextSample, o2, qCur, vv, zero3, pp.m, pp.cg, motor.thrust(tt), 0.5 * P.rho * V * V * P.cd0 * Aref, V / P.a, 0, 0, tt < tbn ? 1 : 0);
        nextSample += dt;
        if (tt > tbn + 3 && sDot <= 0.01) { // never left the pad
          fail('unstable', tt, [], 'Thrust never exceeded weight, the rocket stayed on the pad');
          ev('landing', tt);
          landed = true;
          onRail = false;
          break;
        }
      }
      if (sTravel >= railLen) {
        railExitT = tt; railExitSpeed = sDot; nextGrid = nextSample;
        ev('railExit', tt, sDot.toFixed(1) + ' m/s');
        onRail = false;
      }
    }
    t = tt;
    if (landed) return finish();
    // hand over to free flight, start state at the exit instant
    const pp = props(motorMass(t), true);
    const org = [sTravel * u[0], sTravel * u[1], sTravel * u[2]];
    y[0] = org[0] + cgOff[0]; y[1] = org[1] + cgOff[1]; y[2] = org[2] + cgOff[2];
    y[3] = sDot * u[0]; y[4] = sDot * u[1]; y[5] = sDot * u[2];
    y[6] = qCur[0]; y[7] = qCur[1]; y[8] = qCur[2]; y[9] = qCur[3];
    // tip-off: the rocket pivots about the aft rail guide while the cg overhangs it
    const dGuide = Math.max(0.05, ycg0 - 0.1 * L);
    const k2 = pp.It / pp.m;
    const alphaT = (P.g * Math.sin(th) * dGuide) / (k2 + dGuide * dGuide);
    const wt = Math.min(2.0, alphaT * (dGuide / Math.max(sDot, 1)));
    if (wt > 0) {
      // axis: rotate u toward the downhill direction
      let gx = 0 - 0 + u[1] * u[0], gy = -1 + u[1] * u[1], gz = u[1] * u[2];
      const gn = Math.hypot(gx, gy, gz);
      if (gn > 1e-6) {
        gx /= gn; gy /= gn; gz /= gn;
        const ax = u[1] * gz - u[2] * gy, ay = u[2] * gx - u[0] * gz, az = u[0] * gy - u[1] * gx;
        unrotate(qCur, ax * wt, ay * wt, az * wt, tmp);
        y[10] = tmp[0]; y[11] = 0; y[12] = tmp[2];
      }
    }
    // thrust tilt spin-up and random lateral kick are produced by the dynamics
  }

  // ---------- free flight ----------
  const quat = [y[6], y[7], y[8], y[9]];
  const vcg = [0, 0, 0];
  const cgv = [0, 0, 0];
  let tk = nextGrid; // next sample time after the rail exit
  const yp = new Float64Array(6);
  // the canopy no longer replaces the rocket's dynamics: after deploy the 6-DOF state keeps integrating, with the
  // cord force above. ( descent stays false; the point-mass branches below are dead and left for the landing block )
  const descent = false;
  let prevVy = y[4];
  const hangQ = [0, 0, 0, 1];

  // chute descent right-hand side (point mass)
  const dp = (tt, st, d) => {
    const vrx = st[3] - P.wx, vry = st[4] - P.wy, vrz = st[5] - P.wz;
    const vr = Math.hypot(vrx, vry, vrz);
    const cds = chuteCdS(chute, tt);
    const k = (-0.5 * P.rho * vr * cds) / P.m;
    d[0] = st[3]; d[1] = st[4]; d[2] = st[5];
    d[3] = k * vrx; d[4] = k * vry - P.g; d[5] = k * vrz;
  };

  // mass properties of whatever is flying: the whole rocket, or the airframe once the nose cone and canopy have left it
  const sysProps = { m: 0, cg: 0, It: 0, Ia: 0 };
  function curProps(tt) {
    if (!sys) return props(motorMass(tt), true);
    sysProps.m = sys.B.m; sysProps.cg = L - sys.info.ycgB; sysProps.It = sys.B.It; sysProps.Ia = sys.B.Ia;
    return sysProps;
  }

  function startRecovery(tt) {
    const pp = props(motorMass(tt), true);
    const wallT = Math.max(0.0008, (spec.print.walls || 2) * (spec.print.lineWidth || 0.0004));
    const bore = spec.recoveryBay ? spec.recoveryBay.bayDiameter / 2 : spec.refRadius - wallT;
    sys = buildRecovery({ spec, mat, pp: { m: pp.m, cg: pp.cg, It: pp.It, Ia: pp.Ia }, chute, sChute: spec.recoveryBay ? spec.recoveryBay.sBay : 0.35 * L, finsLost, g: P.g });
    sys.flags.canopyOn = true; // the canopy is its own point mass on suspension lines above the knot, with its apparent mass
    sys.canopy.CdS = chute.CdS; sys.canopy.mass = chute.mass || 0; sys.canopy.diameter = chute.diameter;
    sys.canopy.phase = ((Math.imul((launch.seed | 0) + 1, 2654435761) >>> 0) / 4294967296) * 2 * Math.PI; // shedding phase from the seed
    sys.cds = (t2) => {
      if (!chuteOn) return 0;
      const infl = inflation(chute, t2);
      if (infl <= 0) return 0;
      return chuteCdS(chute, t2) * (infl < 1 ? 1 + (chute.Cx - 1) * Math.sin(Math.PI * infl) : 1);
    };
    Y = separate(sys, y, L - pp.cg, bore);
    sys.info.bore = bore; sys.info.tSep = tt;
    y.set(Y.subarray(0, 13));
  }

  function setSysEnv(tt) {
    const e = sys.env, g0 = atm.at(Math.max(Y[1], 0));
    sys.g = g0.g;
    e.rhoB = g0.rho; e.wB = wind(Math.max(Y[1], 0), tt);
    const an = atm.at(Math.max(Y[14], 0)); e.rhoN = an.rho; e.wN = wind(Math.max(Y[14], 0), tt);
    const ak = atm.at(Math.max(Y[27], 0)); e.rhoK = ak.rho; e.wK = wind(Math.max(Y[27], 0), tt);
    // a canopy lying in the turf sits inside the surface layer, where the mean wind follows the log law: the speed at the
    // fabric's mid height (0.1 m above the knot) against the power-law profile the rest of the flight uses (the power law
    // is floored at 0.5 m). Roughness length of short grass 0.03 m: https://en.wikipedia.org/wiki/Roughness_length
    if (Y[27] < 2) {
      const hz = Math.max(Y[27], 0) + 0.1, z0 = 0.03;
      const logF = Math.log(hz / z0) / Math.log(10 / z0), powF = Math.pow(Math.max(Y[27], 0.5) / 10, 1 / 7);
      const f = Math.min(1, Math.max(0.05, logF / powF));
      e.wK = [e.wK[0] * f, e.wK[1], e.wK[2] * f];
    }
  }

  function sampleFlight(tt, final) {
    const pp = curProps(tt);
    let qn2;
    let vOrg, wOrg;
    if (!descent) {
      const inv = 1 / Math.hypot(y[6], y[7], y[8], y[9]);
      qn2 = [y[6] * inv, y[7] * inv, y[8] * inv, y[9] * inv];
      cgv[0] = y[0]; cgv[1] = y[1]; cgv[2] = y[2];
      const o = originOf(cgv, qn2, L - pp.cg, tmp);
      // origin velocity: v_cg + w x (r_origin - r_cg), w world
      rotate(qn2, y[10], y[11], y[12], tmp2);
      const rx = o[0] - y[0], ry = o[1] - y[1], rz = o[2] - y[2];
      vOrg = [y[3] + tmp2[1] * rz - tmp2[2] * ry, y[4] + tmp2[2] * rx - tmp2[0] * rz, y[5] + tmp2[0] * ry - tmp2[1] * rx];
      lastPose = { o: o.slice(), q: qn2.slice(), v: vOrg.slice(), w: [y[10], y[11], y[12]], m: pp.m, cg: pp.cg };
      if (sys) {
        // the drag the air puts on the whole system, along the air-relative velocity of the airframe; alpha from its own axis
        const wv = wind(Math.max(y[1], 0), tt), rv = [y[3] - wv[0], y[4] - wv[1], y[5] - wv[2]], rs = Math.hypot(rv[0], rv[1], rv[2]);
        rotate(qn2, 0, 1, 0, tmp);
        lastDrag = Math.max(0, -sys.pAir / Math.max(rs, 0.1));
        lastAlpha = rs > 0.05 ? Math.acos(Math.max(-1, Math.min(1, (tmp[0] * rv[0] + tmp[1] * rv[1] + tmp[2] * rv[2]) / rs))) : 0;
        lastMach = rs / P.a;
        if (nrec >= rcap) { const nb = new Float32Array(rcap * 2 * REC_STRIDE); nb.set(rbuf); rbuf = nb; rcap *= 2; }
        if (recI0 < 0) recI0 = ns;
        const cs = recordRow(sys, Y, tt, rbuf, nrec * REC_STRIDE);
        nrec++;
        peakTension = Math.max(peakTension, cs.TA, cs.TB);
      }
      put(tt, o, qn2, vOrg, [y[10], y[11], y[12]], pp.m, pp.cg, motor.thrust(tt), lastDrag, lastMach, lastAlpha, chuteOn ? Math.min(1, sys && sys.flags.dynCanopy ? Math.max(0, Y[36]) : inflation(chute, tt)) : 0, tt < tbn ? 1 : 0);
    } else {
      // slaved hanging pose: nose down, leaning into the relative flow
      const vrx = yp[3] - P.wx, vry = yp[4] - P.wy, vrz = yp[5] - P.wz;
      let ex = -0.5 * vrx * 0.1, ey = -1, ez = -0.5 * vrz * 0.1;
      const en = Math.hypot(ex, ey, ez);
      ex /= en; ey /= en; ez /= en;
      const qh = quatFromTo(ex, ey, ez);
      qn2 = qh;
      cgv[0] = yp[0]; cgv[1] = yp[1]; cgv[2] = yp[2];
      const o = originOf(cgv, qn2, L - pp.cg, tmp);
      const V = Math.hypot(yp[3] - P.wx, yp[4] - P.wy, yp[5] - P.wz);
      lastPose = { o: o.slice(), q: qn2.slice(), v: [yp[3], yp[4], yp[5]], w: [0, 0, 0], m: pp.m, cg: pp.cg };
      put(tt, o, qn2, [yp[3], yp[4], yp[5]], zero3, pp.m, pp.cg, 0, 0.5 * P.rho * V * V * chuteCdS(chute, tt), V / P.a, 0, inflation(chute, tt), 0);
    }
  }

  const stepOpts = { rtol: s.coarse ? 1e-5 : 1e-6, atol: 1e-8, hmax: dt };
  const sysOpts = { rtol: 1e-6, atol: 1e-7, hmax: dt, nErr: 32, accHi: 39, accTol: 1e-6, carry: true, onStep: (tt, yy) => sys.commit(yy) };
  let guard = 0, accPrevV = [y[3], y[4], y[5]];
  const iEnd = 3600 / dt;

  // first free-flight sample (at the exit instant it is not on the grid; start the grid at tk)
  while (!landed && guard++ < iEnd) {
    // integrate from t to tk
    if (tk > t + 1e-12) {
      const tgt = tk;
      if (!descent) {
        if (sys) {
          setSysEnv(t);
          dopri45(sys.rhs, t, Y, tgt, sysOpts);
          normalizeQuats(Y);
          y.set(Y.subarray(0, 13));
        } else {
          cgv[0] = y[0]; cgv[1] = y[1]; cgv[2] = y[2];
          quat[0] = y[6]; quat[1] = y[7]; quat[2] = y[8]; quat[3] = y[9];
          vcg[0] = y[3]; vcg[1] = y[4]; vcg[2] = y[5];
          freeze(t, cgv, vcg, quat);
          if (s.coarse) stepOpts.hmax = Math.max(dt, tgt - t);
          dopri45(rhs, t, y, tgt, stepOpts);
          const inv = 1 / Math.hypot(y[6], y[7], y[8], y[9]);
          y[6] *= inv; y[7] *= inv; y[8] *= inv; y[9] *= inv;
        }
      } else {
        cgv[0] = yp[0]; cgv[1] = yp[1]; cgv[2] = yp[2];
        vcg[0] = yp[3]; vcg[1] = yp[4]; vcg[2] = yp[5];
        const w = wind(Math.max(yp[1], 0), t);
        const a = atm.at(Math.max(yp[1], 0));
        P.rho = a.rho; P.a = a.a; P.g = a.g; P.P = a.P; P.pO2 = a.pO2;
        P.wx = w[0]; P.wy = w[1]; P.wz = w[2];
        P.m = props(motorMass(t), true).m;
        dopri45(dp, t, yp, tgt, stepOpts);
      }
      t = tgt;
    }
    // ---- bookkeeping at the new sample time t ----
    const pos = descent ? yp : y;
    const vy = pos[4];
    const spd = Math.hypot(pos[3], pos[4], pos[5]);
    if (spd > speedMax) speedMax = spd;
    const dvx = pos[3] - accPrevV[0], dvy = pos[4] - accPrevV[1], dvz = pos[5] - accPrevV[2];
    const acc = Math.hypot(dvx, dvy, dvz) / dt;
    if (acc > accMax && t > 0.05) accMax = acc;
    accPrevV = [pos[3], pos[4], pos[5]];
    if (lastMach > machMax) machMax = lastMach;
    if (!burnoutLogged && t >= tbn) { burnoutLogged = true; ev('burnout', tbn); }

    if (apogeeT === null && prevVy > 0 && vy <= 0 && t > 0.2) {
      const f = prevVy / (prevVy - vy);
      apogeeT = t - dt * (1 - f);
      apogeeY = pos[1];
      ev('apogee', apogeeT);
      if (launch.deploy === 'apogee') tEject = apogeeT + 0.3;
    }
    prevVy = vy;
    if (s.stopAtApogee && apogeeT !== null) break;

    // structure checks while the intact rocket flies
    if (!descent && !sys) {
      const mm = motorMass(t);
      const pp = props(mm, true);
      // buckling and compression during boost: inertial load of everything ahead of the thrust ring
      if (t < tbn + 0.05) {
        const thr = motor.thrust(t);
        const load = Math.max(0, (pp.m - mm - 0.0) * ((thr - lastDrag) / pp.m + 0)) + 0;
        if (load > maxCompress) maxCompress = load;
        if (!s.ideal && !bucklingLogged && load > tubeCap) {
          bucklingLogged = true;
          fail('buckling', t, spec.body.length ? [] : [], `Body tube buckled under ${load.toFixed(0)} N, capacity ${tubeCap.toFixed(0)} N`, { s: spec.length * 0.5 });
          P.broken = true; finsLost = true; aero = makeAero({ ...spec, finSets: [] }, { rng: null, protrusion: aero.protrusion });
        }
      }
      // fin flutter
      if (!s.ideal && !finsLost && spec.finSets.length && P.V > 15 && railExitT !== null) {
        let vfMin = Infinity, who = 0;
        for (let i = 0; i < spec.finSets.length; i++) {
          const vf = flutterVelocity(spec.finSets[i], Gfin[i], P.a, P.P);
          if (vf < vfMin) { vfMin = vf; who = i; }
        }
        if (P.V > vfMin) {
          flutterT += dt;
          if (flutterT > 0.05) {
            finsLost = true;
            const fs = spec.finSets[who];
            fail('flutter', t, fs.partId ? [fs.partId] : [], `Fin flutter at ${P.V.toFixed(0)} m/s, boundary ${vfMin.toFixed(0)} m/s`, { s: fs.s0 + fs.rootChord * 0.5, angle: aero.finAngles[who] ? aero.finAngles[who][0] : 0 });
            aero = makeAero({ ...spec, finSets: [] }, { rng: null, protrusion: aero.protrusion });
          }
        } else flutterT = Math.max(0, flutterT - dt);
      }
      // instability
      if (railExitT !== null && P.V > 10 && lastAlpha > 1.3) {
        unstableT += dt;
        if (!unstableLogged && unstableT > 0.1) {
          unstableLogged = true;
          fail('unstable', t, [], `Rocket went unstable, angle of attack ${(lastAlpha * 57.3).toFixed(0)} deg at ${P.V.toFixed(0)} m/s`);
        }
      } else unstableT = Math.max(0, unstableT - dt);
    }

    // ejection and deploy
    if (!deployed && !noChute && t >= tEject) {
      let ok = true;
      if (!kickoutChecked && thermal) {
        kickoutChecked = true;
        const hotRing = thermal.maxRingMeanAt(tEject);
        if (!s.ideal && hotRing > thermal.tgMount && !(spec.mount && spec.mount.retainer)) {
          kicked = true;
          fail('motorKickout', tEject, [], `Ejection pressure pushed the motor out of a softened mount (${(hotRing - 273.15).toFixed(0)} C), no chute`);
          ok = false;
        }
      }
      ev('ejection', tEject);
      if (ok) { tDeployAt = tEject + chute.lag; if (!s.light) startRecovery(t); } else noChute = true;
      tEject = Infinity;
    }
    if (!deployed && !noChute && launch.deploy === 'ejection' && !hasEjectCharge && !kickoutChecked && t > tbn + 0.5 && tEject === Infinity) {
      kickoutChecked = true;
      noChute = true;
      fail('noDeploy', t, [], 'Plugged motor has no ejection charge, nothing deployed the parachute');
    }
    if (!deployed && !noChute && t >= tDeployAt) {
      deployed = true;
      const pv = descent ? yp : y;
      const a = atm.at(Math.max(pv[1], 0));
      const w = wind(Math.max(pv[1], 0), t);
      const V = Math.hypot(pv[3] - w[0], pv[4] - w[1], pv[5] - w[2]);
      openChute(chute, t, V, a.rho);
      ev('deploy', t, `${V.toFixed(1)} m/s`);
      const shock = openingShock(chute);
      if (!s.ideal && shock > coupCap) {
        shearFail = true;
        fail('couplerShear', t, [], `Opening shock ${shock.toFixed(0)} N exceeded the coupler shear capacity ${coupCap.toFixed(0)} N`);
      }
      if (!shearFail) {
        // the canopy loads the cord from here on; no state is reset, so the pose and velocity stay continuous
        chuteOn = true;
      } else noChute = true;
    }

    // ground contact: lowest point of the rocket. With the recovery system the airframe's own skin points decide (the soil
    // model in multibody.js acts on them from the first touch); without it, the end points of the intact rocket.
    if (sys) {
      if (!touchdown && sys.airframeDepth(Y) > 0) { landed = true; landT = t; }
    } else {
      const pp = props(motorMass(t), true);
      rotate([y[6], y[7], y[8], y[9]], 0, 1, 0, tmp);
      const yc = y[1], ax = tmp[1];
      const lowest = Math.min(yc - ax * (L - pp.cg), yc + ax * pp.cg);
      if (t > 0.3 && lowest <= 0 && y[4] < 0) { landed = true; landT = t; }
    }
    // record the sample (clamped to ground on landing)
    if (landed) {
      const pv = descent ? yp : y;
      const vland = sys ? speedBeforeContact : Math.hypot(pv[3], pv[4], pv[5]);
      const ke = 0.5 * curProps(t).m * vland * vland;
      ev('landing', t);
      s.landingSpeed = vland;
      if (!deployed && !noChute) fail('noDeploy', t, [], Number.isFinite(tEject) ? `Landed at ${t.toFixed(1)} s, before the ejection charge at ${tEject.toFixed(1)} s; pick a shorter delay or open at the top` : 'Landed before the parachute opened');
      landKE = ke; landV = vland;
      sampleFlight(t, true);
      // crash: a ballistic or fast landing breaks the printed airframe; a canopy landing does not (BREAKUP_MIN_SPEED)
      if (!s.light && lastPose && landV > BREAKUP_MIN_SPEED) {
        breakup = simulateBreakup(spec, mat, { pos: lastPose.o, vel: lastPose.v, q: lastPose.q, w: lastPose.w, mass: lastPose.m, cgStation: lastPose.cg, seed: (launch.seed ^ 0x6c0ffee) >>> 0 });
        const words = describeBreakup(breakup);
        breakup.words = words;
        if (words.broke) fail('landingDamage', t, words.partIds, words.text, { detail: words.items });
        else if (sys) breakup = null; // the impact broke nothing: the canopy touchdown below plays it out (tip over, cord, canopy) to rest
      } else if (s.light && landKE > landCap) {
        fail('landingDamage', t, [], `Landing at ${landV.toFixed(1)} m/s (${landKE.toFixed(1)} J) exceeds what the printed shell absorbs (${landCap.toFixed(1)} J)`);
      }
      if (!sys || s.light || breakup) break;
      // a canopy touchdown: the soil contact, friction and the cord go on integrating until every body rests
      landed = false; touchdown = true; landIdx = ns - 1; tTouch = t; restT = 0;
      sys.flags.dynCanopy = true;
      sys.ma.lat = 0; sys.ma.ax = 0; // the canopy collapses on the ground: its apparent mass goes with the air it held
      Y[36] = chuteOn ? Math.min(1, inflation(chute, t)) : 0;
      tdLog = { t, E0: sys.energy(Y), acc0: Array.from(Y.subarray(32, 36)), U0: sys.soilElastic(Y), v: landV };
      tk += dt;
      continue;
    }
    sampleFlight(t, false);
    speedBeforeContact = Math.hypot(y[3], y[4], y[5]);
    // dispersion runs sample the coast four times and the settled canopy descent twenty times coarser (they read the landing point and speed)
    tk += dt * (s.coarse && t > tbn ? (chuteOn && inflation(chute, t) >= 1 ? 20 : 4) : s.coarse === 3 ? 3 : 1); // 3: ranking, the climb on a 40 Hz grid too
    if (touchdown) {
      // at rest: the bodies hold under REST_KE of their kinetic energy, 0.1 percent of the touchdown energy (a cone lying on the
      // turf can keep rolling in a tight circle for tens of seconds at a few millimetres per second; that is rest to the eye)
      restT = sys.kinetic(Y) < REST_KE * Math.max(tdLog.E0, 1e-3) ? restT + dt : 0;
      if (restT >= REST_HOLD || t - tTouch > TOUCH_MAX) {
        tdLog.tEnd = t; tdLog.atRest = restT >= REST_HOLD;
        tdLog.E1 = sys.energy(Y); tdLog.acc1 = Array.from(Y.subarray(32, 36)); tdLog.U1 = sys.soilElastic(Y);
        break;
      }
    }
  }
  return finish();

  function recoveryResult() {
    const info = sys.info;
    return {
      dt, i0: recI0, n: nrec, stride: REC_STRIDE, t0: recI0 * dt, data: rbuf.slice(0, nrec * REC_STRIDE),
      peakTension, impulse: sys.impulse, touchdown: tdLog, final: Float64Array.from(Y), finalDepth: sys.airframeDepth(Y),
      params: {
        mass: info.mass, noseEstimated: info.noseEstimated, cordLength: info.cordLength, chuteFromNose: info.chuteFromNose, cord: info.cord,
        canopyD: sys.canopy.diameter, yBase: info.yBase, noseLength: info.noseLength, cgNy: info.cgNy, airframeCg: info.ycgB, bore: info.bore, tSep: info.tSep,
      },
    };
  }

  /** From the ejection on, the recorded velocity and spin are the mean over the sample step (the backward difference of the
   *  recorded pose). The cord snatch and the ground contact change the airframe's rate within a fraction of a 1/120 s step;
   *  an instantaneous rate at the sample would not reproduce the pose the player interpolates, a mean does. */
  function meanRates() {
    if (!sys || recI0 < 1) return;
    for (let i = recI0; i < ns; i++) {
      const b = i * SAMPLE_STRIDE, a = b - SAMPLE_STRIDE;
      for (let k = 0; k < 3; k++) buf[b + 8 + k] = (buf[b + 1 + k] - buf[a + 1 + k]) / dt;
      const ax = buf[a + 4], ay = buf[a + 5], az = buf[a + 6], aw = buf[a + 7], bx = buf[b + 4], by = buf[b + 5], bz = buf[b + 6], bw = buf[b + 7];
      let rw = aw * bw + ax * bx + ay * by + az * bz;
      let rx = aw * bx - ax * bw - ay * bz + az * by, ry = aw * by + ax * bz - ay * bw - az * bx, rz = aw * bz - ax * by + ay * bx - az * bw;
      if (rw < 0) { rw = -rw; rx = -rx; ry = -ry; rz = -rz; }
      const sn = Math.sqrt(rx * rx + ry * ry + rz * rz);
      const k = sn > 1e-9 ? (2 * Math.atan2(sn, rw)) / (sn * dt) : 2 / dt;
      buf[b + 11] = rx * k; buf[b + 12] = ry * k; buf[b + 13] = rz * k;
    }
  }

  function finish() {
    meanRates();
    return {
      samples: buf.slice(0, ns * SAMPLE_STRIDE), events, failures, nSamples: ns,
      railExitT, railExitSpeed, apogeeT, apogeeY, speedMax, machMax, accMax, landT: landed ? landT : t,
      deployed, kicked, hasEjectCharge, tDeployAt, maxCompress, tubeCap, coupCap, landCap, shock: chute.shock,
      finsLost, breakup, rocketAero: aero, landingSpeed: s.landingSpeed || 0,
      landIdx: landIdx >= 0 ? landIdx : ns - 1,
      recovery: sys ? recoveryResult() : null,
    };
  }
}
