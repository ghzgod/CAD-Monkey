// Multibody recovery tests (nose cone on its elastic shock cord, canopy, touchdown contact). Run: node test/node/recovery.test.mjs
import { dopri45, makeMassModel } from '../../src/physics/sixdof.js';
import { simulate, getMotorLibrary, material } from '../../src/physics/simulate.js';
import { buildRecovery, separate, N_STATE, CD_AX } from '../../src/physics/multibody.js';
import { hobby24, launchOf, baseEnv, loadAll } from '../physics/rockets.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, info = '') => {
  if (cond) { pass++; console.log('ok   ' + name + (info ? '  ' + info : '')); } else { fail++; console.log('FAIL ' + name + (info ? '  ' + info : '')); }
};
loadAll();
const FALCON_MOTOR = 'AeroTech_D21T_18', FALCON_DELAY = 6;
const spec = hobby24();
const meta = getMotorLibrary().meta('Estes_C6_18');
const props = makeMassModel(spec, meta, 0.01);
const pp = props(0.012, true);
const rig = (g = 9.80665) => {
  const sys = buildRecovery({ spec, mat: material(spec), pp: { m: pp.m, cg: pp.cg, It: pp.It, Ia: pp.Ia }, chute: { mass: 0.01 }, sChute: 0.35 * spec.length, finsLost: false, g });
  sys.canopy.CdS = 0.3; sys.canopy.mass = 0.01; sys.canopy.diameter = 0.5;
  sys.env.rhoB = sys.env.rhoN = sys.env.rhoK = 1.2;
  return sys;
};
const run = (sys, s, t0, t1, every, cb) => {
  let t = t0;
  while (t < t1 - 1e-12) {
    const te = Math.min(t1, t + every);
    dopri45(sys.rhs, t, s, te, { rtol: 1e-8, atol: 1e-9, nErr: 32, accTol: 1e-7, hmax: 1e-3, onStep: (tt, yy) => sys.commit(yy) });
    t = te; if (cb) cb(t);
  }
};

// ---- free phase in vacuum: the charge fires a rocket in motion, the cord snatches. Momentum, angular momentum, energy.
{
  const sys = rig(0);
  Object.assign(sys.flags, { aero: false, ground: false, twist: false }); // the canopy end of a twisting cord holds its heading: it takes angular momentum, so twist is tested separately below
  const whole = new Float64Array(13); whole[1] = 100; whole[9] = 1;
  whole[3] = 0.4; whole[5] = -0.2; whole[10] = 0.3; // moving and rolling when it fires
  const s = separate(sys, whole, spec.length - pp.cg, 0.0124);
  const Mt = sys.mass(), p0 = sys.momentum(s), L0 = sys.angularMomentum(s), E0 = sys.energy(s);
  // the charge is an internal force: the pair's momentum right after it equals that of the same state separated with no charge
  const pNo = (() => { const q = rig(0); const x = separate(q, whole, spec.length - pp.cg, 0.0124, { pressure: 0 }); return q.momentum(x); })();
  ok('charge: total momentum is unchanged by the internal charge', [0, 1, 2].every((i) => Math.abs(p0[i] - pNo[i]) < 1e-6), p0.slice(0, 3).map((v) => v.toFixed(5)).join(' ') + ' vs ' + pNo.slice(0, 3).map((v) => v.toFixed(5)).join(' '));
  let minT = 1e9, maxE = 0, maxL = 0, maxP = 0, peak = 0;
  const Lscale = Math.hypot(...L0) + sys.impulse.J * sys.info.cordLength;
  run(sys, s, 0, 3, 0.002, () => {
    const cs = sys.cordState(s); minT = Math.min(minT, cs.TA, cs.TB); peak = Math.max(peak, cs.TA, cs.TB);
    const E = sys.energy(s) + s[33] + s[34] - E0; maxE = Math.max(maxE, Math.abs(E));
    const p = sys.momentum(s); maxP = Math.max(maxP, Math.hypot(p[0] - p0[0], p[1] - p0[1], p[2] - p0[2]));
    const L = sys.angularMomentum(s); maxL = Math.max(maxL, Math.hypot(L[0] - L0[0], L[1] - L0[1], L[2] - L0[2]));
  });
  const Ek = 0.5 * sys.impulse.J * sys.impulse.vRel; // kinetic energy the charge gave the pair (J v_rel / 2)
  ok('free flight: momentum conserved through the snatch (< 1 percent of the charge impulse)', maxP < 0.01 * sys.impulse.J, `drift ${maxP.toExponential(2)} of J ${sys.impulse.J.toFixed(4)}`);
  ok('free flight: angular momentum conserved (< 1 percent)', maxL < 0.01 * Lscale, `drift ${maxL.toExponential(2)} of ${Lscale.toFixed(4)}`);
  ok('free flight: energy plus cord damping closes (< 1 percent of the charge energy)', maxE < 0.01 * Ek, `${maxE.toExponential(2)} J of ${Ek.toFixed(4)} J`);
  ok('cord tension never negative', minT >= 0, 'min ' + minT.toFixed(4));
  ok('the snatch loads the cord', peak > 1, `peak ${peak.toFixed(1)} N`);
}

// ---- terminal velocity of the hanging system against CdS and the two axial drags
{
  const sys = rig();
  Object.assign(sys.flags, { ground: false, bodies: false });
  sys.cds = () => 0.3; // scripted: fully open
  const { B, N } = sys;
  const s = new Float64Array(N_STATE);
  const lA = sys.info.cord.l0A, lB = sys.info.cord.l0B;
  s[27] = 1000;
  s[1] = 1000 - lA - B.ya; s[9] = 1; // airframe upright, hanging from its forward end
  s[14] = 1000 - lB - N.ya; s[19] = 1; // the cone hangs tip down: rotated half a turn about x
  for (const o of [0, 13, 26]) s[o + 4] = -7;
  run(sys, s, 0, 40, 1, null);
  const M = sys.mass(), rho = 1.2;
  const CdA = 0.3 + CD_AX.bodyAft * B.A + CD_AX.noseFwd * N.A;
  const vT = Math.sqrt(2 * M * 9.80665 / (rho * CdA));
  const v = -s[4];
  ok('steady descent rate within 3 percent of the CdS terminal velocity', Math.abs(v - vT) / vT < 0.03, `sim ${v.toFixed(3)} m/s, analytic ${vT.toFixed(3)} m/s`);
}

// ---- pendulum: the airframe hanging from the pinned knot, vacuum, undamped, lowest mode
{
  const sys = rig();
  Object.assign(sys.flags, { aero: false, ground: false, bodies: false, pinKnot: true, noNose: true, twist: false });
  sys.cordA.c = 0;
  const { B } = sys;
  const m = B.m, a = B.ya, I = B.It, g = 9.80665;
  const l = sys.info.cord.l0A + m * g / sys.cordA.k; // the stretched cord length
  // coordinates: cord angle phi, body angle theta; x_cg = l phi + a theta
  const M11 = m * l * l, M12 = m * l * a, M22 = m * a * a + I, K1 = m * g * l, K2 = m * g * a;
  const A = M11 * M22 - M12 * M12, Bq = -(K1 * M22 + K2 * M11), C = K1 * K2;
  const w2 = (-Bq - Math.sqrt(Bq * Bq - 4 * A * C)) / (2 * A);
  const th = 1, phi = (K2 - w2 * M22) * th / (w2 * M12); // mode shape from the second row
  const amp = 0.01 / Math.max(Math.abs(phi), 1);
  const phi0 = phi * amp, th0 = th * amp;
  const s = new Float64Array(N_STATE);
  s[26] = 0; s[27] = 100; s[28] = 0;
  const px = l * Math.sin(phi0), py = 100 - l * Math.cos(phi0);
  s[0] = px + a * Math.sin(th0); s[1] = py - a * Math.cos(th0);
  s[8] = Math.sin(th0 / 2); s[9] = Math.cos(th0 / 2);
  const T = 2 * Math.PI / Math.sqrt(w2);
  const xs = [];
  run(sys, s, 0, 6 * T, 0.002, (t) => xs.push([t, s[0]]));
  const cross = [];
  for (let i = 1; i < xs.length; i++) if (xs[i - 1][1] < 0 && xs[i][1] >= 0) cross.push(xs[i - 1][0] + (xs[i][0] - xs[i - 1][0]) * (-xs[i - 1][1]) / (xs[i][1] - xs[i - 1][1]));
  const Tm = (cross[cross.length - 1] - cross[0]) / (cross.length - 1);
  ok('pendulum period within 5 percent of the two degree of freedom analytic value', cross.length >= 4 && Math.abs(Tm - T) / T < 0.05, `sim ${Tm.toFixed(4)} s, analytic ${T.toFixed(4)} s`);
}

// ---- cord torsion: a cone rolling on its cord winds it up, the cord unwinds and rewinds in decaying oscillation, the roll stops
{
  const sys = rig();
  Object.assign(sys.flags, { ground: false, bodies: false });
  sys.cds = () => 0.3; // scripted: fully open canopy, the system hangs taut
  const { B, N } = sys;
  const s = new Float64Array(N_STATE);
  const lA = sys.info.cord.l0A, lB = sys.info.cord.l0B;
  s[27] = 1000;
  s[1] = 1000 - lA - B.ya; s[9] = 1; // airframe upright, hanging from its forward end
  s[14] = 1000 - lB - N.ya; s[19] = 1; // the cone hangs tip down
  for (const o of [0, 13, 26]) s[o + 4] = -2.1;
  s[13 + 11] = 4.5; // rolling about its axis at 4.5 rad/s (body axis y)
  s[2 + 1] = 0; // (no other motion)
  let maxRoll = 0, signs = 0, last = 0, peakEarly = 0, peakLate = 0;
  run(sys, s, 0, 2, 0.001, (t) => {
    const phi = s[38];
    if (last !== 0 && Math.sign(phi) !== Math.sign(last) && phi !== 0) signs++;
    if (phi !== 0) last = phi;
    if (t < 0.3) peakEarly = Math.max(peakEarly, Math.abs(phi));
    if (t > 1.4) peakLate = Math.max(peakLate, Math.abs(phi));
    if (t > 1.5) maxRoll = Math.max(maxRoll, Math.abs(s[24]));
  });
  // energy in vacuum without gravity: a slightly stretched cord holds both ends, the roll winds and unwinds it
  let maxE = 0, kin0 = 0;
  {
    const v = rig(0);
    Object.assign(v.flags, { aero: false, ground: false, bodies: false });
    const w = new Float64Array(N_STATE), a0 = v.info.cord.l0A * (1 + 1e-5), b0 = v.info.cord.l0B * (1 + 1e-5);
    w[27] = 1000; w[1] = 1000 - a0 - v.B.ya; w[9] = 1; w[14] = 1000 - b0 - v.N.ya; w[19] = 1; w[24] = 4.5;
    kin0 = 0.5 * v.N.Ia * 4.5 * 4.5;
    const E0 = v.energy(w);
    run(v, w, 0, 2, 0.001, () => { maxE = Math.max(maxE, Math.abs(v.energy(w) + w[33] + w[34] - E0)); });
  }
  ok('cord torsion: GJ of the 3 mm nylon cord is in the published range', sys.info.cord.GJ > 2e-3 && sys.info.cord.GJ < 2e-2, `GJ ${sys.info.cord.GJ.toExponential(2)} N m2`);
  ok('cord torsion: the cord unwinds and rewinds (twist changes sign)', signs >= 2, `${signs} sign changes`);
  ok('cord torsion: the oscillation decays', peakLate < 0.2 * peakEarly, `peak ${peakEarly.toExponential(2)} rad early, ${peakLate.toExponential(2)} late`);
  ok('cord torsion: the cone roll stops (under 1 rad/s after 1.5 s)', maxRoll < 1, `max ${maxRoll.toFixed(3)} rad/s`);
  ok('cord torsion: energy accounted (< 1 percent of the roll energy)', maxE < 0.01 * kin0, `${maxE.toExponential(2)} J of ${kin0.toExponential(2)} J`);
}

// ---- touchdown: whole flights, calm and 6 m/s, several seeds
const flights = [];
for (const [wind, seeds] of [[0, [1, 2, 3]], [6, [1, 2, 3]]]) {
  for (const seed of seeds) {
    const t0 = performance.now();
    const r = simulate(spec, launchOf({ motorId: 'Estes_C6_18', delay: 5, env: baseEnv({ windSpeed: wind, gustiness: 0 }), seed }), { nominal: true });
    flights.push({ wind, seed, r, ms: performance.now() - t0 });
  }
}
const tilt = (f, o) => { const x = f[o + 6], z = f[o + 8]; return Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (x * x + z * z)))) * 180 / Math.PI; };
for (const { wind, seed, r, ms } of flights) {
  const rc = r.recovery, f = rc && rc.final, td = rc && rc.touchdown;
  const tag = `wind ${wind} seed ${seed}`;
  ok(tag + ': recovery track and touchdown recorded', !!(rc && td), `${(ms / 1000).toFixed(1)} s to simulate`);
  if (!rc || !td) continue;
  ok(tag + ': airframe lies down (tilt over 60 degrees from vertical)', tilt(f, 0) > 60, tilt(f, 0).toFixed(1) + ' deg');
  ok(tag + ': nose cone at rest in a valid pose (tilt over 60 degrees)', tilt(f, 13) > 60, tilt(f, 13).toFixed(1) + ' deg');
  ok(tag + ': every body comes to rest', td.atRest, `after ${(td.tEnd - td.t).toFixed(1)} s`);
  ok(tag + ': no interpenetration beyond the soil dent', rc.finalDepth < 6e-3 && rc.finalDepth > -1e-3, rc.finalDepth.toExponential(2) + ' m');
  const dE = td.E1 - td.E0, dA = td.acc1[0] - td.acc0[0], dC = td.acc1[1] - td.acc0[1], dF = td.acc1[2] - td.acc0[2], dS = td.acc1[3] - td.acc0[3];
  const res = dE - (dA - dC - dF - dS);
  ok(tag + ': touchdown energy accounted (< 1 percent of the energy at first contact)', Math.abs(res) < 0.01 * td.E0, `residual ${res.toExponential(2)} J of ${td.E0.toFixed(3)} J`);
  let minT = 1e9;
  for (let i = 0; i < rc.n; i++) minT = Math.min(minT, rc.data[i * rc.stride + 17], rc.data[i * rc.stride + 18]);
  ok(tag + ': cord tension never negative', minT >= 0, 'min ' + minT.toFixed(4));
  if (wind > 0) {
    // the wind blows toward +z. The airframe slides on past the canopy it dragged, so the canopy is compared with the upwind-most
    // body (airframe or cone) and must sit within one cord length of the airframe
    const downwind = f[28] - Math.min(f[2], f[15]);
    ok(tag + ': canopy ends on the ground, downwind of the upwind-most body, near the rig', f[27] < 0.05 && downwind > 0 && Math.hypot(f[26] - f[0], f[28] - f[2]) < r.recovery.params.cordLength, `knot y ${f[27].toFixed(3)} m, ${downwind.toFixed(2)} m downwind`);
  } else ok(tag + ': canopy ends on the ground', f[27] < 0.05, `knot y ${f[27].toFixed(3)} m`);
}
{
  const spread = new Set(flights.filter((x) => x.wind === 0 && x.r.recovery).map((x) => x.r.recovery.final[2].toFixed(2)));
  ok('touchdown differs between seeds (no canned animation)', spread.size > 1, [...spread].join(' '));
}
// ---- steady descent: from 10 s after the ejection to 0.5 s before touchdown the cone hangs from its cord under a steady canopy,
// a damped pendulum: spin small, no taut-slack chatter, tension near its weight
const quantile = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
export function descentStats(r) {
  const rc = r.recovery, d = rc.data, S = rc.stride, dt = rc.dt, P = rc.params;
  const ej = rc.i0 * dt, tl = rc.touchdown.t;
  const rows = [];
  for (let i = 0; i < rc.n; i++) { const t = (rc.i0 + i) * dt; if (t >= ej + 10 && t < tl - 0.5) rows.push(i); }
  const qa = (i) => [d[i * S + 4], d[i * S + 5], d[i * S + 6], d[i * S + 7]];
  const spin = [], dspin = [], ang = [], TB = [], roll = [], tumble = [];
  let prevW = null, slackEv = 0, snaps = 0, prevSlack = false;
  for (let k = 1; k < rows.length; k++) {
    const a = qa(rows[k - 1]), b = qa(rows[k]);
    const rw = a[3] * b[3] + a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const rx = a[3] * b[0] - a[0] * b[3] - a[1] * b[2] + a[2] * b[1], ry = a[3] * b[1] + a[0] * b[2] - a[1] * b[3] - a[2] * b[0], rz = a[3] * b[2] - a[0] * b[1] + a[1] * b[0] - a[2] * b[3];
    const w = 2 * Math.atan2(Math.hypot(rx, ry, rz), Math.abs(rw)) / dt;
    const sn = Math.hypot(rx, ry, rz) || 1, o0 = rows[k] * S, [qx0, qy0, qz0, qw0] = qa(rows[k]);
    const axw = [2 * (qx0 * qy0 - qz0 * qw0), 1 - 2 * (qx0 * qx0 + qz0 * qz0), 2 * (qy0 * qz0 + qx0 * qw0)];
    // the relative rotation is in the frame of a: rotate its axis by a to the world frame (a is close to b, the error is second order)
    const wr = [rx / sn, ry / sn, rz / sn], ca = Math.abs(wr[0] * axw[0] + wr[1] * axw[1] + wr[2] * axw[2]);
    roll.push(w * ca); tumble.push(w * Math.sqrt(Math.max(0, 1 - ca * ca)));
    spin.push(w); if (prevW !== null) dspin.push(Math.abs(w - prevW)); prevW = w;
    const o = rows[k] * S, [x, y, z, ww] = qa(rows[k]);
    const ax = [2 * (x * y - z * ww), 1 - 2 * (x * x + z * z), 2 * (y * z + x * ww)];
    const cd = [d[o + 8] - d[o + 14], d[o + 9] - d[o + 15], d[o + 10] - d[o + 16]], cl = Math.hypot(...cd);
    // 180 degrees = hanging by its base, tip down (the cg above the attach point); a body whose cg sits below the base (the Falcon
    // payload) hangs tip up, so its angle is measured the other way
    const aa = Math.acos(Math.max(-1, Math.min(1, (ax[0] * cd[0] + ax[1] * cd[1] + ax[2] * cd[2]) / cl))) * 180 / Math.PI;
    ang.push(P.cgNy < 0 ? 180 - aa : aa);
    TB.push(d[o + 18]);
    const sl = d[o + 18] < 1e-6; if (sl && !prevSlack) slackEv++; if (!sl && prevSlack) snaps++; prevSlack = sl;
  }
  const win = []; for (let k = 0; k + 1200 <= tumble.length; k += 1200) win.push(+quantile(tumble.slice(k, k + 1200), 0.5).toFixed(2));
  return { win, n: rows.length, rollMed: quantile(roll, 0.5), roll95: quantile(roll, 0.95), tumbleMed: quantile(tumble, 0.5), tumble95: quantile(tumble, 0.95), tumbleMax: Math.max(...tumble), spin, dspin, ang, TB, slackEv, snaps, weight: P.mass.nose * 9.80665,
    spinMed: quantile(spin, 0.5), spin95: quantile(spin, 0.95), spinMax: Math.max(...spin), dspin95: quantile(dspin, 0.95), dspinMax: Math.max(...dspin),
    angMed: quantile(ang, 0.5), ang95: quantile(ang, 0.95), angMin: Math.min(...ang), offMed: 180 - quantile(ang, 0.5), off95: 180 - quantile(ang, 0.05), TBmed: quantile(TB, 0.5) };
}
for (const { wind, seed, r } of flights.filter((x) => x.seed === 1)) {
  if (!r.recovery) continue;
  const s = descentStats(r), f3 = (v) => v.toFixed(3);
  console.log(`# tumble median per 10 s: ${s.win.join(' ')}`);
  console.log(`# descent wind ${wind}: n ${s.n} spin rad/s median ${f3(s.spinMed)} p95 ${f3(s.spin95)} max ${f3(s.spinMax)}; about the axis median ${f3(s.rollMed)} p95 ${f3(s.roll95)}, across it median ${f3(s.tumbleMed)} p95 ${f3(s.tumble95)} max ${f3(s.tumbleMax)}; per-step spin change p95 ${f3(s.dspin95)} max ${f3(s.dspinMax)}; axis to cord deg median ${f3(s.angMed)} p95 ${f3(s.ang95)}; cord B tension median ${f3(s.TBmed)} N (cone weight ${f3(s.weight)} N), slack ${s.slackEv}, snaps ${s.snaps}`);
  const tag = `steady descent wind ${wind}`;
  ok(tag + ': cord never goes slack or snaps taut (no chatter)', s.slackEv === 0 && s.snaps === 0, `${s.slackEv} slack, ${s.snaps} snaps`);
  ok(tag + ': cone cord tension within 15 percent of the cone weight (hanging, drag small)', Math.abs(s.TBmed / s.weight - 1) < 0.15, `${f3(s.TBmed)} N against ${f3(s.weight)} N`);
  ok(tag + ': cone axis hangs along the cord (median under 5 degrees, worst swing under 25)', 180 - s.angMin < 25 && 180 - s.angMed < 5, `median ${f3(180 - s.angMed)} deg, worst ${f3(180 - s.angMin)} deg`);
  ok(tag + ': cone spin changes smoothly (per-step change under 0.8 rad/s at 120 Hz, no jitter)', s.dspinMax < 0.8, `p95 ${f3(s.dspin95)}, max ${f3(s.dspinMax)} rad/s per step`);
  if (wind === 0) {
    ok(tag + ': cone roll about its axis stays under 1 rad/s from 10 s after ejection (cord torsion)', s.rollMed < 1 && s.roll95 < 1.5, `median ${f3(s.rollMed)}, p95 ${f3(s.roll95)} rad/s`);
    ok(tag + ': cross-axis spin median under 2 rad/s (the canopy shedding sway, Knacke 5 to 10 degree coning)', s.tumbleMed < 2, `median ${f3(s.tumbleMed)}, p95 ${f3(s.tumble95)} rad/s`);
  }
  ok(tag + ': cone does not tumble (rate across its axis under 8 rad/s)', s.tumbleMax < 8, `p95 ${f3(s.tumble95)}, max ${f3(s.tumbleMax)} rad/s`);
}
// ---- the imported rockets the app flies: the sample and the Falcon 9 (calm, seed 1). The cone hangs tip down from its cord, the
// loop tied round its eyelet rubs when the body tilts against the cord (nylon on printed polymer): median under 10 degrees off
// the cord, p95 under 25
{
  const fs = await import('node:fs'), path = await import('node:path'), I = await import('../../src/import/index.js');
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
  await I.importFiles([], { inThread: true }).catch(() => null);
  for (const [name, file, motorId, delay] of [['sample_rocket', 'public/samples/sample_rocket.stl', 'AeroTech_D15T_24', 5], ['falcon9', 'samples/falcon9_crew_dragon.stl', FALCON_MOTOR, FALCON_DELAY]].filter(([n, f]) => fs.existsSync(path.join(root, f)) || (console.log(n + ': sample file missing, skipped'), false))) {
    const model = await I.importFiles([{ name: path.basename(file), bytes: new Uint8Array(fs.readFileSync(path.join(root, file))) }], { inThread: true, usePreset: false });
    const r = simulate(model.spec, launchOf({ motorId, delay, env: baseEnv({ windSpeed: 0, gustiness: 0 }), seed: 1 }), { nominal: true });
    ok(name + ': recovery track recorded', !!r.recovery);
    if (!r.recovery) continue;
    const s = descentStats(r), f3 = (v) => v.toFixed(3);
    console.log(`# ${name} calm descent: cord tension ${f3(s.TBmed)} N, off-cord median ${f3(s.offMed)} p95 ${f3(s.off95)} deg, cross-axis spin median ${f3(s.tumbleMed)} rad/s`);
    ok(name + ': cone hangs along its cord (median under 10 degrees off, p95 under 25)', s.offMed < 10 && s.off95 < 25, `median ${f3(s.offMed)}, p95 ${f3(s.off95)} deg`);
    ok(name + ': cone does not tumble (rate across its axis under 8 rad/s)', s.tumbleMax < 8, `max ${f3(s.tumbleMax)} rad/s`);
    // the sway: the dominant lateral frequency of the cone's cord, the canopy coning (cord A against the vertical) and how fast
    // the cone turns against its cord
    const rc = r.recovery, S = rc.stride, d = rc.data, ej = rc.i0 * rc.dt, tl = rc.touchdown.t;
    const idx = []; for (let i = 0; i < rc.n; i++) { const t = (rc.i0 + i) * rc.dt; if (t >= ej + 10 && t < tl - 0.5) idx.push(i); }
    const lat = idx.map((i) => d[i * S + 8] - d[i * S + 14]), mean = lat.reduce((a, b) => a + b, 0) / lat.length;
    let fBest = 0, pBest = 0;
    for (let f = 0.1; f <= 4; f += 0.01) {
      let re = 0, im = 0;
      for (let k = 0; k < lat.length; k += 2) { const a = 2 * Math.PI * f * k / 120; re += (lat[k] - mean) * Math.cos(a); im += (lat[k] - mean) * Math.sin(a); }
      if (re * re + im * im > pBest) { pBest = re * re + im * im; fBest = f; }
    }
    const tiltA = idx.map((i) => { const o = i * S; return Math.acos(Math.max(-1, Math.min(1, (d[o + 9] - d[o + 12]) / Math.hypot(d[o + 8] - d[o + 11], d[o + 9] - d[o + 12], d[o + 10] - d[o + 13])))) * 180 / Math.PI; });
    const offs = s.ang.map((a) => 180 - a), dOff = [];
    for (let k = 0; k + 12 < offs.length; k++) dOff.push(Math.abs(offs[k + 12] - offs[k]));
    const vDesc = (d[idx[0] * S + 9] - d[idx[idx.length - 1] * S + 9]) / ((idx[idx.length - 1] - idx[0]) / 120), fShed = 0.13 * vDesc / rc.params.canopyD;
    const coning = quantile(tiltA, 0.95);
    console.log(`# ${name} sway ${f3(fBest)} Hz (shedding 0.13 V / D = ${f3(fShed)} Hz, V ${f3(vDesc)} m/s, D ${f3(rc.params.canopyD)} m); coning p95 ${f3(coning)} deg (Knacke 5 to 10); off-cord change per 0.1 s p95 ${f3(quantile(dOff, 0.95))} deg`);
    ok(name + ': the cone sways at the canopy shedding frequency 0.13 V / D (within 15 percent), the forced response', Math.abs(fBest - fShed) < 0.15 * fShed, `${f3(fBest)} Hz against ${f3(fShed)} Hz`);
    ok(name + ': the cone turns against its cord by under 5 degrees per 0.1 s (p95)', quantile(dOff, 0.95) < 5, `p95 ${f3(quantile(dOff, 0.95))} deg`);
    ok(name + ': the canopy cones under 10 degrees (p95 of cord A from the vertical)', coning < 10 && coning > 0.3, `p95 ${f3(coning)} deg`);
  }
}
// ---- the snatch after ejection: a real shock-cord snatch is one or two hits that decay (airframe to the knot, then the nose cone
// at the end of its cord), not a sustained yo-yo. The cord damping is the critical damping of the mode the cord rings in
// (reduced mass against the body on the other side of the knot), at zeta 0.5 (rebound slight, Irvin AFFDL-TR-78-151 ch. 6).
// Measured on the 480 samples (4 s) from the first cord load of the recovery track, both cords: slack/taut flips (tension crossing zero), tension
// peaks above 3 N, and the largest second difference of the airframe origin (the visible jitter of the body).
export function snatchStats(r, n = 480) {
  const rc = r.recovery, d = rc.data, S = rc.stride;
  let first = -1;
  for (let i = 0; i < rc.n && first < 0; i++) if (d[i * S + 17] > 1 || d[i * S + 18] > 1) first = i;
  const i0 = Math.max(first, 0), N = Math.min(i0 + n, rc.n);
  let flips = 0, peaks = 0, lateMax = 0, jit = 0;
  for (const c of [17, 18]) {
    let prev = null;
    for (let i = i0; i < N; i++) { const slack = d[i * S + c] < 1e-6; if (prev !== null && slack !== prev) flips++; prev = slack; }
  }
  for (let i = i0 + 1; i < N - 1; i++) {
    for (const c of [17, 18]) { const v = d[i * S + c]; if (v > 3 && v > d[(i - 1) * S + c] && v >= d[(i + 1) * S + c]) peaks++; }
    jit = Math.max(jit, Math.hypot(...[1, 2, 3].map((k) => d[(i + 1) * S + k] - 2 * d[i * S + k] + d[(i - 1) * S + k])));
  }
  for (let i = Math.min(N, i0 + 240); i < N; i++) lateMax = Math.max(lateMax, d[i * S + 17], d[i * S + 18]);
  return { flips, peaks, lateMax, jit, first };
}
falconCord: {
  const fs = await import('node:fs'), path = await import('node:path'), I = await import('../../src/import/index.js');
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
  if (!fs.existsSync(path.join(root, 'samples/falcon9_crew_dragon.stl'))) { console.log('falcon: sample file missing, skipped'); break falconCord; }
  const bytes = new Uint8Array(fs.readFileSync(path.join(root, 'samples/falcon9_crew_dragon.stl')));
  const model = await I.importFiles([{ name: 'falcon9_crew_dragon.stl', bytes }], { inThread: true, usePreset: false });
  const cord = buildRecovery({ spec: model.spec, mat: material(model.spec), pp: { m: 0.4, cg: 0.4 * model.spec.length, It: 0.02, Ia: 0.0001 }, chute: { mass: 0.01 }, sChute: 0.35 * model.spec.length, finsLost: false }).info.cord;
  const mb = 0.2868, mn = 0.0632, mk = 0.0255;
  const crit = (k, a, b) => 2 * Math.sqrt(k * (a * b) / (a + b));
  ok('snatch: cord A damping ratio on the body-to-knot mode is 0.5 (reduced against the knot plus nose cone)', Math.abs(cord.cA / crit(cord.kA, mb, mk + mn) - 0.5) < 0.05, `${(cord.cA / crit(cord.kA, mb, mk + mn)).toFixed(3)}`);
  const f3 = (v) => v.toFixed(3);
  for (const delay of [5, 6, 8]) {
    const r = simulate(model.spec, launchOf({ motorId: 'AeroTech_E23T_29', delay, env: baseEnv({ windSpeed: 0, gustiness: 0 }), seed: 1 }), { nominal: true });
    if (!r.recovery) { ok(`falcon E23 delay ${delay}: recovery recorded`, false); continue; }
    const s = snatchStats(r), tag = `falcon E23 delay ${delay} snatch`;
    console.log(`# ${tag}: flips ${s.flips}, peaks over 3 N ${s.peaks}, first load sample ${s.first}, tension after 2 s max ${f3(s.lateMax)} N, origin second difference max ${f3(s.jit)} m`);
    ok(tag + ': slack/taut flips in 4 s stay under 24 (the lightly damped cord gave 26 to 46)', s.flips < 24, `${s.flips} flips`);
    ok(tag + ': tension peaks above 3 N stay under 24', s.peaks < 24, `${s.peaks} peaks`);
    ok(tag + ': the snatch has decayed by 2 s after first load (tension after 2 s under 12 N)', s.lateMax < 12, `max ${f3(s.lateMax)} N`);
    ok(tag + ': the airframe origin does not jitter (second difference under 0.6 m per step)', s.jit < 0.6, `max ${f3(s.jit)} m`);
  }
}
console.log(`RESULT ${pass} ${fail}`);
process.exit(fail ? 1 : 0);
