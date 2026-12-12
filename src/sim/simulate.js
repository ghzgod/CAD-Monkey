// Public physics entry points: simulate, stability, rate, monteCarlo, motorsFor.
// Data (motor library, filaments) is injected once with setMotorLibrary / setFilaments (see nodeData.js for Node,
// index.js for the browser) so this file stays free of file system and fetch calls.

import { Rng } from './rng.js';
import { makeAtmosphere, SEA_LEVEL_P } from './atmosphere.js';
import { makeWind } from './wind.js';
import { makeMotor, motorsFor as filterMotors, overhangOf } from './motor.js';
import { makeCluster, clusterMeta } from './cluster.js';
import { makeAero } from './aero.js';
import { flyRocket, makeMassModel } from './sixdof.js';
import { makeChute } from './recovery.js';
import { runThermal } from './thermal.js';
import { flyMonkey } from './monkey.js';
import { SAMPLE_DT, SAMPLE_STRIDE, S } from './sample.js';
import { flutterVelocity, effectiveShear, tubeCapacity, couplerCapacity, landingCapacity } from './structure.js';

let LIB = null;
let FIL = null;
export const setMotorLibrary = (lib) => { LIB = lib; };
export const setFilaments = (f) => { FIL = f; };
export const motorsFor = (mount) => (LIB ? filterMotors(LIB.index, mount) : []);
export const getMotorLibrary = () => LIB;

export function material(spec) {
  const m = FIL.materials[spec.print.filament] || FIL.materials.PLA;
  return m;
}

function needData() {
  if (!LIB || !FIL) throw new Error('physics data not loaded: call setMotorLibrary and setFilaments first');
}

/** the motor case hanging out behind the body base: { radius, length } in metres, or null when the motor sits inside the mount */
export function protrusionOf(spec, meta) {
  const length = overhangOf(meta, spec.mount);
  return length > 0 ? { radius: meta.diameter / 2, length } : null;
}

/** one motor, or the cluster of them when the mount has ports; the launch's motorCount picks how many (default: every port) */
function buildMotor(spec, meta, curve, rng, launch) {
  const ports = spec.mount && spec.mount.ports;
  if (!ports || !ports.length) return { motor: makeMotor(meta, curve, rng, launch.delay), pmeta: meta };
  const want = launch.motorCount > 0 ? launch.motorCount : ports.length;
  const motor = makeCluster(meta, curve, ports, want, rng, launch.delay);
  return { motor, pmeta: clusterMeta(meta, spec, motor.count) };
}

/** CP, CG and margin in calibers at Mach 0.3 and 0 deg angle of attack with the named motor loaded. */
export function stability(spec, motorId, count = 1, chuteMass = 0) {
  needData();
  const meta = clusterMeta(LIB.meta(motorId), spec, count);
  const aero = makeAero(spec, { rng: null, protrusion: protrusionOf(spec, meta) });
  const props = makeMassModel(spec, meta, chuteMass);
  const pp = props(meta.totalMass > 0 ? meta.totalMass : 0, chuteMass > 0);
  const cp = aero.slopes(0.3).cp;
  return { cp, cg: pp.cg, margin: (cp - pp.cg) / aero.dRef };
}

const clamp = (x, a = 0, b = 100) => Math.min(b, Math.max(a, x));
const gradeOf = (x) => (x >= 90 ? 'A' : x >= 80 ? 'B' : x >= 70 ? 'C' : x >= 55 ? 'D' : 'F');

/** shared scorer; every input optional */
function scoreRocket(i) {
  const notes = [];
  // stability
  let stab = 100;
  if (i.margin < 0) { stab = 0; notes.push(`Unstable: CP ${(-i.margin).toFixed(2)} cal ahead of CG`); }
  else if (i.margin < 1) { stab = 30 + 70 * i.margin; notes.push(`Margin ${i.margin.toFixed(2)} cal, aim for 1 to 2`); }
  else if (i.margin > 4) { stab = 100 - 12 * (i.margin - 4); notes.push(`Overstable at ${i.margin.toFixed(1)} cal, it will weathercock hard`); }
  else if (i.margin > 2.5) stab = 100 - 8 * (i.margin - 2.5);
  if (i.maxAlpha !== undefined && i.maxAlpha > 0.35) { stab -= 15; notes.push(`Angle of attack reached ${(i.maxAlpha * 57.3).toFixed(0)} deg`); }
  if (i.unstableFlight) stab = Math.min(stab, 10);
  // structure
  let str = 100;
  if (i.flutterRatio !== undefined) {
    if (i.flutterRatio < 1) { str -= 60; notes.push('Fin flutter speed is below the top speed'); }
    else if (i.flutterRatio < 1.5) { str -= 30 * (1.5 - i.flutterRatio) / 0.5 + 10; notes.push(`Flutter margin only ${(i.flutterRatio * 100 - 100).toFixed(0)} percent`); }
  }
  if (i.bucklingRatio !== undefined) {
    if (i.bucklingRatio > 1) { str -= 50; notes.push('Body tube load exceeds its buckling capacity'); }
    else if (i.bucklingRatio > 0.6) { str -= 25 * (i.bucklingRatio - 0.6) / 0.4; notes.push(`Tube at ${(i.bucklingRatio * 100).toFixed(0)} percent of buckling load`); }
  }
  if (i.shockRatio !== undefined) {
    if (i.shockRatio > 1) { str -= 40; notes.push('Opening shock exceeds the coupler shear capacity'); }
    else if (i.shockRatio > 0.6) str -= 20 * (i.shockRatio - 0.6) / 0.4;
  }
  for (const f of i.failures || []) {
    if (f.type === 'flutter') str -= 40;
    if (f.type === 'buckling') str -= 60;
    if (f.type === 'couplerShear') str -= 50;
    if (f.type === 'landingDamage') str -= 25;
  }
  // heat
  let heat = 100;
  if (i.peakMount !== undefined) {
    const over = i.peakMount - i.hdt;
    if (over > 0) { heat = clamp(70 - over * 1.2); notes.push(`Mount reaches ${(i.peakMount - 273.15).toFixed(0)} C, past the ${(i.hdt - 273.15).toFixed(0)} C softening point`); }
    else if (over > -15) heat = 70 + (-over / 15) * 25;
  }
  for (const f of i.failures || []) {
    if (f.type === 'mountSoftening') heat = Math.min(heat, 45);
    if (f.type === 'motorKickout') heat = Math.min(heat, 10);
  }
  // recovery
  let rec = 100;
  if (i.descentRate !== undefined) {
    if (i.descentRate > 9) { rec -= 50; notes.push(`Descent rate ${i.descentRate.toFixed(1)} m/s is too fast`); }
    else if (i.descentRate > 6.5) rec -= (i.descentRate - 6.5) * 14;
    else if (i.descentRate < 1.5) { rec -= 10; notes.push('Very slow descent will drift far'); }
  }
  if (i.deployTiming !== undefined) {
    if (Math.abs(i.deployTiming) > 1) { rec -= Math.min(40, 12 * Math.abs(i.deployTiming)); notes.push(i.deployTiming < 0 ? `Ejection ${(-i.deployTiming).toFixed(1)} s before apogee` : `Ejection ${i.deployTiming.toFixed(1)} s after apogee`); }
  }
  for (const f of i.failures || []) {
    if (f.type === 'noDeploy') rec = Math.min(rec, 5);
    if (f.type === 'motorKickout') rec = Math.min(rec, 10);
    if (f.type === 'couplerShear') rec = Math.min(rec, 30);
    if (f.type === 'landingDamage') rec -= 15;
  }
  // performance
  let perf = 100;
  if (i.railSpeed !== undefined) {
    if (i.railSpeed < 8) { perf -= 50; notes.push(`Rail exit speed ${i.railSpeed.toFixed(1)} m/s is too slow for stable flight`); }
    else if (i.railSpeed < 14) perf -= (14 - i.railSpeed) * 5;
  }
  if (i.tw !== undefined && i.tw < 5) perf -= (5 - i.tw) * 8;
  if (i.efficiency !== undefined) perf = Math.min(perf, 40 + 60 * i.efficiency);
  const sc = { stability: clamp(stab), structure: clamp(str), heat: clamp(heat), recovery: clamp(rec), performance: clamp(perf) };
  let overall = 0.28 * sc.stability + 0.2 * sc.structure + 0.17 * sc.heat + 0.2 * sc.recovery + 0.15 * sc.performance;
  overall = Math.min(overall, 60 + Math.min(sc.stability, sc.structure, sc.recovery, sc.heat));
  const worst = Math.min(sc.stability, sc.structure, sc.recovery, sc.heat);
  if (worst < 30) overall = Math.min(overall, 45);
  overall = clamp(overall);
  return { ...sc, overall: Math.round(overall), grade: gradeOf(overall), notes: notes.slice(0, 8) };
}

/** rough 1-D vertical flight for the pre-flight estimate (drag, gravity, thrust, no wind) */
function quickAscent(spec, motor, aero, props, env, atm) {
  let t = 0, y = 0, v = 0, vmax = 0, tMax = 0;
  const dt = 0.02;
  const tb = motor.burnTime;
  let vRail = 0;
  const Aref = aero.Aref;
  let aMax = 0;
  for (let k = 0; k < 4000; k++) {
    const mm = motor.mass(t);
    const pp = props(mm, true);
    const a = atm.at(y);
    const V = Math.abs(v);
    const M = V / a.a;
    const cd = aero.cd0(M, a.rho, a.mu, Math.max(V, 1), t < tb);
    const D = 0.5 * a.rho * v * V * cd * Aref;
    const thr = motor.thrust(t + dt / 2);
    const acc = (thr - D) / pp.m - a.g;
    if (t === 0 && acc < 0) { /* held on pad */ }
    else { v += acc * dt; y += v * dt; }
    if (acc > aMax) aMax = acc;
    t += dt;
    if (v > vmax) { vmax = v; }
    if (y >= 2 && vRail === 0) vRail = v;
    if (v <= 0 && t > 0.1) { tMax = t; break; }
  }
  return { apogee: y, vmax, tApogee: t, vRail, aMax };
}

function chuteDescent(launch, mass, rho = 1.2) {
  const CdS = launch.parachute.cd * Math.PI * launch.parachute.diameter * launch.parachute.diameter / 4;
  return Math.sqrt((2 * mass * 9.81) / (rho * Math.max(CdS, 1e-6)));
}

/**
 * Fast pre-flight estimate, no full simulation (target under 50 ms).
 * @returns {import('../contracts.js').Rating}
 */
export function rate(spec, launch) {
  needData();
  const mat = material(spec);
  const meta = LIB.meta(launch.motorId);
  const curve = LIB.curve(launch.motorId);
  const { motor, pmeta } = buildMotor(spec, meta, curve, null, launch);
  const aero = makeAero(spec, { rng: null, protrusion: protrusionOf(spec, pmeta) });
  const props = makeMassModel(spec, pmeta, launch.parachute.mass || 0);
  const atm = makeAtmosphere(launch.env);
  const stab = stability(spec, launch.motorId, motor.count || 1);
  const asc = quickAscent(spec, motor, aero, props, launch.env, atm);
  const pp0 = props(motor.totalMass, true);
  const a0 = atm.at(Math.max(asc.apogee * 0.4, 0));
  // flutter at the burnout-ish speed
  let flutterRatio;
  if (spec.finSets.length && asc.vmax > 1) {
    let vf = Infinity;
    for (const f of spec.finSets) vf = Math.min(vf, flutterVelocity(f, effectiveShear(mat, spec.print, f.thickness, spec.print.finOrientation || 'flat'), a0.a, a0.P));
    flutterRatio = vf / asc.vmax;
  }
  const cap = tubeCapacity(spec, mat, 1).capacity;
  const mm = motor.totalMass - 0;
  const load = Math.max(0, (pp0.m - mm) * (motor.peakThrust / pp0.m));
  const vDesc = chuteDescent(launch, pp0.m - (pmeta.propMass || 0));
  const qShock = 0.5 * 1.2 * Math.pow(Math.max(asc.apogee > 0 ? (launch.deploy === 'ejection' ? Math.max(0, 9.81 * (motor.ejectionTime - asc.tApogee)) : 0) : 0, 1), 2);
  const shock = 1.6 * qShock * launch.parachute.cd * Math.PI * launch.parachute.diameter * launch.parachute.diameter / 4;
  const coup = couplerCapacity(spec, mat, 1);
  // thermal, nominal
  const th = runThermal({ spec, motor: motor.single || motor, material: mat, tEnd: motor.burnTime + 25, rng: new Rng(1), Tamb: launch.env.temperature });
  const tEjectOffset = motor.ejectionTime - asc.tApogee;
  const hasCharge = meta.delays.length > 0 && !meta.plugged;
  const failures = [];
  if (launch.deploy === 'ejection' && !hasCharge) failures.push({ type: 'noDeploy' });
  const r = scoreRocket({
    margin: stab.margin, flutterRatio, bucklingRatio: load / cap, shockRatio: shock / coup,
    peakMount: th.peakMount, hdt: mat.hdt, descentRate: vDesc,
    deployTiming: launch.deploy === 'ejection' ? tEjectOffset : undefined,
    railSpeed: asc.vRail, tw: motor.peakThrust / (pp0.m * 9.81), failures,
  });
  r.estimate = { apogee: asc.apogee, maxSpeed: asc.vmax, tApogee: asc.tApogee, descentRate: vDesc, margin: stab.margin, flutterRatio, peakMount: th.peakMount };
  return r;
}

/**
 * Full 6-DOF flight.
 * @param {import('../contracts.js').RocketSpec} spec
 * @param {import('../contracts.js').Launch} launch
 * @param {{light?:boolean, nominal?:boolean, ideal?:boolean, world?:number, stopAtApogee?:boolean, skipThermal?:boolean, noMonkey?:boolean, coarse?:boolean|3}} [opts] ideal switches off structural failures that feed back into the dynamics (validation against real flights); light skips the monkey (Monte Carlo); nominal removes every random
 *        per-flight scatter (motor, fin misalignment, thrust tilt, strength draws, opening shock factor) for oracle runs
 * @returns {import('../contracts.js').FlightResult}
 */
export function simulate(spec, launch, opts = {}) {
  needData();
  const seed = launch.seed >>> 0;
  const rng = new Rng(seed);
  // Game scale: the flight is integrated in model units while the air, the wind and the motor clock follow the scaled world
  // (similarity transform; the caller multiplies the output back). world 1 leaves everything untouched.
  const world = Math.max(1, opts.world || 1), clock = Math.sqrt(world), tempo = Math.pow(world, 0.16);
  const rMotor = rng.fork(11), rAero = rng.fork(12), rTherm = rng.fork(13), rChute = rng.fork(14), rFlight = rng.fork(15);
  const mat = material(spec);
  const meta = LIB.meta(launch.motorId);
  if (!meta) throw new Error('unknown motor ' + launch.motorId);
  const nominal = !!opts.nominal;
  let curve = LIB.curve(launch.motorId);
  if (world > 1) curve = { ...curve, t: curve.t.map((x) => x / tempo) };
  const { motor, pmeta } = buildMotor(spec, meta, curve, nominal ? null : rMotor, launch);
  const aero = makeAero(spec, { rng: nominal ? null : rAero, protrusion: protrusionOf(spec, pmeta) });
  const props = makeMassModel(spec, pmeta, launch.parachute.mass || 0);
  const chute = makeChute(launch, nominal ? null : rChute);
  const baseAtm = makeAtmosphere(launch.env);
  const atm = world > 1 ? { ...baseAtm, at: (y) => baseAtm.at(y * world) } : baseAtm;
  const baseWind = makeWind(launch.env, seed);
  const wind = world > 1 ? (y, t) => { const w = baseWind(y * world, t * clock); return [w[0] / clock, w[1] / clock, w[2] / clock]; } : baseWind;

  // skipThermal: dispersion and motor-ranking runs leave the case heat model out unless a retainer-less mount needs it
  const therm = opts.skipThermal
    ? { thermal: null, hotSpot: null, peakMount: launch.env.temperature, caseOuterPeak: launch.env.temperature, firstSoft: null, tgMount: Infinity, maxRingMeanAt: () => 0 }
    : runThermal({ spec, motor: motor.single || motor, material: mat, tEnd: motor.burnTime + 40, rng: rTherm, Tamb: launch.env.temperature });
  const fly = flyRocket({ spec, launch, motor, chute, atm, wind, rng: rFlight, thermal: therm, mat, props, aero, nominal, ideal: !!opts.ideal, light: !!opts.light, stopAtApogee: !!opts.stopAtApogee, coarse: !!opts.coarse, mscale: clock, rscale: Math.pow(world, 1.5) });

  const failures = fly.failures.slice();
  if (therm.firstSoft) {
    failures.push({ type: 'mountSoftening', t: therm.firstSoft.t, partIds: [], angle: therm.firstSoft.angle, s: therm.firstSoft.s,
      message: `Motor mount reached ${(therm.peakMount - 273.15).toFixed(0)} C, past ${mat.name} softening at ${(mat.hdt - 273.15).toFixed(0)} C` });
  }
  failures.sort((a, b) => a.t - b.t);
  const events = fly.events.slice();

  const n = fly.nSamples;
  const samples = fly.samples;
  const dt = SAMPLE_DT;
  // summary
  let maxAlpha = 0, last5 = [];
  for (let i = 0; i < n; i++) {
    const a = samples[i * SAMPLE_STRIDE + S.alpha];
    if (a > maxAlpha && samples[i * SAMPLE_STRIDE + S.t] > (fly.railExitT || 0)) maxAlpha = a;
  }
  const iL = Math.min(n - 1, fly.landIdx ?? n - 1); // first touchdown; the samples after it are the settling
  const lx = samples[iL * SAMPLE_STRIDE + S.x], lz = samples[iL * SAMPLE_STRIDE + S.z];
  const i5 = Math.max(0, iL - Math.round(5 / dt));
  const descentRate = Math.max(0, (samples[i5 * SAMPLE_STRIDE + S.y] - samples[iL * SAMPLE_STRIDE + S.y]) / Math.max((iL - i5) * dt, 1e-6));
  const stab = (() => { const pp = props(motor.totalMass, true); const cp = aero.slopes(0.3).cp; return (cp - pp.cg) / aero.dRef; })();
  const summary = {
    apogee: fly.apogeeY, maxSpeed: fly.speedMax, maxMach: fly.machMax, maxAccel: fly.accMax, railExitSpeed: fly.railExitSpeed,
    timeToApogee: fly.apogeeT ?? 0, flightTime: iL * dt, landing: [lx, 0, lz], landingDistance: Math.hypot(lx, lz),
    descentRate, staticMargin: stab,
  };

  let monkey = null;
  if (!opts.light && !opts.noMonkey) {
    monkey = flyMonkey({ samples: iL < n - 1 ? samples.subarray(0, (iL + 1) * SAMPLE_STRIDE) : samples, events, failures, spec, plan: launch.monkey, wind, atm });
    if (monkey) events.push({ type: 'monkeyRelease', t: monkey.tRelease, detail: monkey.reason });
  }
  events.sort((a, b) => a.t - b.t);

  // post-flight rating
  const vfMin = spec.finSets.length ? Math.min(...spec.finSets.map((f) => flutterVelocity(f, effectiveShear(mat, spec.print, f.thickness, spec.print.finOrientation || 'flat'), 330, SEA_LEVEL_P * 0.8))) : undefined;
  const hasCharge = fly.hasEjectCharge;
  const tEj = (events.find((e) => e.type === 'ejection') || {}).t;
  const rating = scoreRocket({
    margin: stab, maxAlpha, unstableFlight: failures.some((f) => f.type === 'unstable'),
    flutterRatio: vfMin !== undefined && fly.speedMax > 1 ? vfMin / fly.speedMax : undefined,
    bucklingRatio: fly.maxCompress / fly.tubeCap, shockRatio: fly.deployed || fly.shock ? fly.shock / fly.coupCap : undefined,
    peakMount: therm.peakMount, hdt: mat.hdt, descentRate: fly.deployed ? descentRate : undefined,
    deployTiming: tEj !== undefined && fly.apogeeT !== null ? tEj - fly.apogeeT : undefined,
    railSpeed: fly.railExitSpeed, tw: motor.peakThrust / (props(motor.totalMass, true).m * 9.81),
    efficiency: undefined, failures,
  });
  if (!fly.deployed && !failures.some((f) => f.type === 'noDeploy' || f.type === 'motorKickout' || f.type === 'couplerShear')) rating.notes.push('No parachute deployed');

  return {
    dt, samples, events, failures, breakup: fly.breakup, recovery: fly.recovery,
    thermal: therm.thermal, monkey, rating, summary,
    detail: { landIdx: iL, deployed: fly.deployed, landingSpeed: fly.landingSpeed, openingShock: fly.shock, railExitT: fly.railExitT, apogeeY: fly.apogeeY, hotSpot: therm.hotSpot, peakMountK: therm.peakMount, caseOuterPeakK: therm.caseOuterPeak, shockN: fly.shock, motor: { totalImpulse: motor.totalImpulse, burnTime: motor.burnTime, delay: motor.delay }, cluster: motor.describe ? { dt: 0.01, motors: motor.describe(0.01) } : undefined },
  };
}

/**
 * Monte Carlo over per-flight scatter (seed varies the wind, motor, fins, hot spot, strengths, opening shock).
 * @returns {{n:number, apogee:{mean:number,sd:number,min:number,max:number}, landing:{center:number[],sigma:number[],a:number,b:number,angle:number}, failureRate:Object<string,number>, failedFraction:number, descentRate:{mean:number,sd:number}}}
 */
export function monteCarlo(spec, launch, n, onProgress) {
  const ap = [], lx = [], lz = [], dr = [];
  const counts = {};
  let failed = 0;
  for (let i = 0; i < n; i++) {
    const l = { ...launch, seed: (Math.imul(launch.seed >>> 0 || 1, 2654435761) + Math.imul(i + 1, 0x9e3779b1)) >>> 0 };
    const r = simulate(spec, l, { light: true });
    ap.push(r.summary.apogee); lx.push(r.summary.landing[0]); lz.push(r.summary.landing[2]); dr.push(r.summary.descentRate);
    const seen = new Set();
    for (const f of r.failures) seen.add(f.type);
    for (const k of seen) counts[k] = (counts[k] || 0) + 1;
    if (seen.size) failed++;
    if (onProgress) onProgress(i + 1, n);
  }
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) * (x - m), 0) / Math.max(a.length - 1, 1)); };
  const mx = mean(lx), mz = mean(lz);
  let sxx = 0, szz = 0, sxz = 0;
  for (let i = 0; i < n; i++) { sxx += (lx[i] - mx) ** 2; szz += (lz[i] - mz) ** 2; sxz += (lx[i] - mx) * (lz[i] - mz); }
  const dn = Math.max(n - 1, 1);
  sxx /= dn; szz /= dn; sxz /= dn;
  const tr = sxx + szz, det = sxx * szz - sxz * sxz;
  const disc = Math.sqrt(Math.max(tr * tr / 4 - det, 0));
  const l1 = tr / 2 + disc, l2 = Math.max(tr / 2 - disc, 0);
  const angle = 0.5 * Math.atan2(2 * sxz, sxx - szz);
  const failureRate = {};
  for (const k of Object.keys(counts)) failureRate[k] = counts[k] / n;
  return {
    n,
    apogee: { mean: mean(ap), sd: sd(ap), min: Math.min(...ap), max: Math.max(...ap) },
    landing: { center: [mx, mz], sigma: [Math.sqrt(sxx), Math.sqrt(szz)], a: 2 * Math.sqrt(l1), b: 2 * Math.sqrt(l2), angle },
    failureRate, failedFraction: failed / n, descentRate: { mean: mean(dr), sd: sd(dr) },
  };
}
