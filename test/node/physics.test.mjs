// Physics module tests. Run: node test/node/physics.test.mjs   (or node test/node/run.mjs for the whole suite)
import fs from 'node:fs';
import path from 'node:path';
import { makeAtmosphere, moistDensity, geopotential } from '../../src/physics/atmosphere.js';
import { finCNalpha, makeAero } from '../../src/physics/aero.js';
import { flutterVelocity, wallThickness } from '../../src/physics/structure.js';
import { dopri45 } from '../../src/physics/sixdof.js';
import { parseEng, integrateImpulse } from '../../src/physics/motor.js';
import { makeRng } from '../../src/physics/rng.js';
import { simulate, rate, stability, monteCarlo, motorsFor } from '../../src/physics/simulate.js';
import { loadAll, hobby24, launchOf, baseEnv, calisto } from '../physics/rockets.mjs';
import { flyBellaLui, flyNdrt, measured, ndrtImpulseScale } from '../physics/realflights.mjs';
import { fly as flyTechdoc } from '../physics/techdoc61.mjs';
import { SAMPLE_STRIDE, SAMPLE_DT } from '../../src/physics/sample.js';
import { DATA_ROOT } from '../../src/physics/nodeData.js';

let pass = 0, fail = 0;
const ok = (name, cond, info = '') => {
  if (cond) { pass++; console.log('ok   ' + name + (info ? '  ' + info : '')); } else { fail++; console.log('FAIL ' + name + (info ? '  ' + info : '')); }
};
const near = (name, got, ref, relTol) => {
  const e = Math.abs(got - ref) / Math.abs(ref);
  ok(name, e <= relTol, `got ${got} ref ${ref} err ${(e * 100).toFixed(4)} %`);
};

// ---- USSA 1976: published values at geopotential altitudes (km): T K, P Pa ----
{
  const atm = makeAtmosphere({ altitude: 0, temperature: 288.15, pressure: 101325, humidity: 0 });
  const R = 6356766;
  const table = [[0, 288.15, 101325], [1, 281.651, 89874.6], [5, 255.676, 54019.9], [11, 216.650, 22632.1], [20, 216.650, 5474.89], [32, 228.650, 868.019], [47, 270.650, 110.906]];
  for (const [H, T, P] of table) {
    const h = (R * H * 1000) / (R - H * 1000); // geometric height of that geopotential altitude
    const s = atm.at(h);
    near(`USSA76 T at ${H} km`, s.T, T, 0.001);
    near(`USSA76 P at ${H} km`, s.P, P, 0.001);
    near(`USSA76 rho at ${H} km`, s.rho, P / (287.053 * T), 0.001);
  }
  ok('geopotential helper', Math.abs(geopotential(1000) - 999.843) < 0.01);
}

// ---- CIPM-2007 moist air density (dry value 1.2041 at 20 C is the CIPM/Picard figure for 400 ppm CO2) ----
near('CIPM dry air 20 C 101325 Pa', moistDensity(293.15, 101325, 0), 1.2041, 0.0015);
near('CIPM 20 C 101325 Pa 50 % RH', moistDensity(293.15, 101325, 0.5), 1.1992, 0.0015);
near('CIPM 15 C 101325 Pa dry', moistDensity(288.15, 101325, 0), 1.2250, 0.002);
ok('humid air lighter than dry', moistDensity(293.15, 101325, 0.8) < moistDensity(293.15, 101325, 0));

// ---- Barrowman CP vs the rocketmime MinieMagg worked example (lengths in cm) ----
{
  const dRef = 5.54;
  const f = finCNalpha({ n: 3, span: 5.25, rootChord: 10, tipChord: 0, sweep: 9, bodyRadius: 2.77, s0: 27, Lf: 6.5 }, dRef, 0);
  near('Barrowman fin CNa (ref 5.49166)', f.cna, 5.49166, 1e-5);
  near('Barrowman fin CP station (ref 31.6667 cm)', f.xcp, 31.6667, 1e-5);
  const cn = 2 + f.cna; // ogive nose CNa = 2
  const aeroN = makeAero({ refRadius: 2.77, length: 40, body: [{ type: 'nose', s0: 0, length: 12.5, r0: 0, r1: 2.77, shape: 'ogive' }, { type: 'tube', s0: 12.5, length: 27.5, r0: 2.77, r1: 2.77, shape: 'cone' }], finSets: [] });
  const noseCp = aeroN.slopes(0).parts.find((p) => p.name === 'nose');
  near('tangent ogive nose CP fraction (Barrowman 0.466 L; exact volume at fineness 4.5 gives 0.459)', noseCp.x / 12.5, 0.466, 0.02);
  near('nose CNa = 2', noseCp.cna, 2, 1e-9);
  const cp = (2 * 5.825 + f.cna * f.xcp) / cn;
  near('Barrowman rocket CP (ref 24.76788 cm)', cp, 24.76788, 1e-4);
}

// ---- Fin flutter vs the Bennett (2023) worked example ----
{
  const ft = 0.3048, psi = 6894.757;
  const f = { span: 3 * 0.0254, rootChord: 7.5 * 0.0254, tipChord: 2.5 * 0.0254, thickness: 0.125 * 0.0254 };
  const vf = flutterVelocity(f, 600000 * psi, 1043.36 * ft, 7.2 * psi, 54.88 * psi) / ft;
  near('flutter velocity (ref 1425 ft/s)', vf, 1425, 0.002);
  const thin = flutterVelocity({ ...f, thickness: f.thickness / 2 }, 600000 * psi, 1043.36 * ft, 7.2 * psi, 54.88 * psi);
  ok('thinner fin flutters at lower speed (cubic)', Math.abs(thin / (vf * ft) - Math.pow(2, -1.5)) < 1e-6, `${(thin / ft).toFixed(0)} ft/s`);
}

// ---- Dormand-Prince ----
{
  // vacuum ballistic: x'=vx, y'=vy, vx'=0, vy'=-g
  const g = 9.80665, v0 = 100, th = 0.7;
  const y = Float64Array.from([0, 0, v0 * Math.cos(th), v0 * Math.sin(th)]);
  const tEnd = 10;
  dopri45((t, s, d) => { d[0] = s[2]; d[1] = s[3]; d[2] = 0; d[3] = -g; }, 0, y, tEnd, { rtol: 1e-10, atol: 1e-12 });
  near('DP45 vacuum x', y[0], v0 * Math.cos(th) * tEnd, 1e-9);
  near('DP45 vacuum y', y[1], v0 * Math.sin(th) * tEnd - 0.5 * g * tEnd * tEnd, 1e-9);
  // quadratic drag, horizontal: v = v0 / (1 + k v0 t), x = ln(1 + k v0 t) / k
  const k = 0.002, vh = 80;
  const z = Float64Array.from([0, vh]);
  dopri45((t, s, d) => { d[0] = s[1]; d[1] = -k * s[1] * Math.abs(s[1]); }, 0, z, 30, { rtol: 1e-10, atol: 1e-12 });
  near('DP45 quadratic drag v', z[1], vh / (1 + k * vh * 30), 1e-8);
  near('DP45 quadratic drag x', z[0], Math.log(1 + k * vh * 30) / k, 1e-8);
  // fall with quadratic drag: v = vt tanh(g t / vt)
  const vt = 40;
  const w = Float64Array.from([0]);
  dopri45((t, s, d) => { d[0] = g - (g / (vt * vt)) * s[0] * s[0]; }, 0, w, 6, { rtol: 1e-10, atol: 1e-12 });
  near('DP45 terminal-velocity fall', w[0], vt * Math.tanh((g * 6) / vt), 1e-8);
}

// ---- RNG ----
{
  const a = makeRng(42), b = makeRng(42), c = makeRng(43);
  const sa = Array.from({ length: 8 }, () => a.uniform()), sb = Array.from({ length: 8 }, () => b.uniform()), sc = Array.from({ length: 8 }, () => c.uniform());
  ok('rng same seed identical', sa.every((v, i) => v === sb[i]));
  ok('rng different seed differs', sa.some((v, i) => v !== sc[i]));
  const r = makeRng(5);
  let m = 0, v = 0; const n = 20000;
  const xs = Array.from({ length: n }, () => r.normal(0, 1));
  for (const x of xs) m += x; m /= n; for (const x of xs) v += (x - m) * (x - m); v /= n;
  ok('rng normal mean/variance', Math.abs(m) < 0.03 && Math.abs(v - 1) < 0.05, `mean ${m.toFixed(3)} var ${v.toFixed(3)}`);
}

// ---- Motors: every bundled motor integrates to its listed total impulse ----
{
  const idx = JSON.parse(fs.readFileSync(path.join(DATA_ROOT, 'motors/index.json'), 'utf8'));
  ok('at least 120 bundled motors', idx.length >= 120, `${idx.length}`);
  const sizes = new Set(idx.map((m) => Math.round(m.diameter * 1000)));
  ok('diameters span 13..98 mm', Math.min(...sizes) <= 13 && Math.max(...sizes) >= 98, [...sizes].sort((a, b) => a - b).join(','));
  let bad = 0, badRated = 0, relaxed = 0;
  for (const m of idx) {
    const c = parseEng(fs.readFileSync(path.join(DATA_ROOT, 'motors', m.file), 'utf8'));
    const I = integrateImpulse(c.t, c.F);
    if (Math.abs(I - m.totalImpulse) / m.totalImpulse > 0.005) { bad++; console.log('  integrated mismatch', m.id, I, m.totalImpulse); }
    if (m.impulseWithinHalfPercent === false) relaxed++;
    else if (Math.abs(I - m.ratedImpulse) / m.ratedImpulse > 0.005) badRated++;
  }
  ok('integrated impulse of every motor within 0.5 % of index totalImpulse', bad === 0, `${idx.length} motors, ${bad} off`);
  ok('motors whose curve matches the manufacturer rated impulse within 0.5 % (rest flagged)', badRated === 0, `${relaxed} small motors flagged with impulseWithinHalfPercent=false`);
  const dm = idx.filter((m) => m.impulseWithinHalfPercent === false).every((m) => Math.abs(m.integratedImpulse - m.ratedImpulse) / m.ratedImpulse <= 0.10);
  ok('flagged motors are within 10 % of rated', dm);
  const classes = new Set(idx.map((m) => m.impulseClass));
  ok('class coverage 1/2A..M', ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M'].every((c) => classes.has(c) || [...classes].some((x) => x.endsWith(c))), [...classes].join(' '));
  const mans = new Set(idx.map((m) => m.manufacturer));
  ok('manufacturers', mans.size >= 4, [...mans].join(', '));
}

// ---- Flights ----
loadAll();
const mkLaunch = (o = {}) => launchOf({ motorId: 'Estes_C6_18', delay: 5, ...o });
const specH = hobby24();
let first;
{
  const cpuMs = (c) => (c.user + c.system) / 1000; // the machine is shared: the bounds below are on CPU time, wall time is reported beside it
  const c0 = process.cpuUsage(), t0 = performance.now();
  first = simulate(specH, mkLaunch());
  const warm = performance.now() - t0, cpuCold = cpuMs(process.cpuUsage(c0));
  const c1 = process.cpuUsage(), t1 = performance.now();
  const second = simulate(specH, mkLaunch({ seed: 2 }));
  const dt = performance.now() - t1, cpuWarm = cpuMs(process.cpuUsage(c1));
  ok('flight reaches a sensible apogee', first.summary.apogee > 100 && first.summary.apogee < 450, `${first.summary.apogee.toFixed(1)} m`);
  ok('flight lands', first.events.some((e) => e.type === 'landing'));
  // the pose of the body datum is continuous through ejection and deploy (a rigid body cannot teleport)
  {
    const SS = SAMPLE_STRIDE, dtS = SAMPLE_DT, d = first.samples, n = d.length / SS;
    const L = specH.length;
    const tDep = (first.events.find((e) => e.type === 'deploy') || {}).t;
    let worstP = 0, worstQ = 0, wmax = 0, bad = '';
    for (let i = 1; i < n; i++) {
      const a = (i - 1) * SS, b = i * SS;
      const step = Math.hypot(d[b + 1] - d[a + 1], d[b + 2] - d[a + 2], d[b + 3] - d[a + 3]);
      const v = Math.hypot(d[b + 8], d[b + 9], d[b + 10]), w = Math.hypot(d[b + 11], d[b + 12], d[b + 13]);
      const lim = (v + w * L) * dtS * 1.5 + 0.001;
      if (step - lim > worstP) { worstP = step - lim; bad = 'pos t=' + d[b].toFixed(3); }
      const dot = Math.abs(d[a + 4] * d[b + 4] + d[a + 5] * d[b + 5] + d[a + 6] * d[b + 6] + d[a + 7] * d[b + 7]);
      const ang = 2 * Math.acos(Math.min(1, dot));
      const qlim = w * dtS * 1.5 + 1e-3;
      if (ang - qlim > worstQ) { worstQ = ang - qlim; bad = 'quat t=' + d[b].toFixed(3); }
      if (w > wmax) wmax = w;
    }
    ok('datum position continuous over the whole flight (step <= |v| dt + w L dt + 1 mm)', worstP <= 0, bad || 'ok');
    ok('attitude continuous over the whole flight (angle step <= w dt)', worstQ <= 0, bad || 'ok');
    ok('angular rate finite through deploy', Number.isFinite(wmax) && wmax < 200, wmax.toFixed(1) + ' rad/s');
    // under the canopy the body swings round to hang nose up from the cord
    const last = (first.summary.flightTime / dtS | 0) * SS; // the first touchdown: the samples after it are the settling
    const qx = d[last + 4], qy = d[last + 5], qz = d[last + 6], qw = d[last + 7];
    const axisY = 1 - 2 * (qx * qx + qz * qz);
    ok('hangs from the cord at landing (axis within 25 deg of vertical, nose up)', axisY > 0.9, 'axis.y ' + axisY.toFixed(3) + (tDep ? ', deploy at ' + tDep.toFixed(2) : ''));
  }
  // a dispersion run (light: the whole rocket under the canopy) stays under 300 ms; a played flight integrates the stiff three body
  // recovery system and its settling on the turf, about 1.7 s CPU for the 90 s descent of this rocket since the canopy became its own point on stiff suspension lines (a 2000 rad/s axial mode sets the explicit step; bound 2.5 s)
  const cl = process.cpuUsage(), tl = performance.now(); simulate(specH, mkLaunch({ seed: 3 }), { light: true }); const lightWall = performance.now() - tl, light = cpuMs(process.cpuUsage(cl));
  ok('single dispersion flight under 300 ms CPU', light < 300, `${light.toFixed(0)} ms cpu, ${lightWall.toFixed(0)} ms wall`);
  ok('played flight with the recovery multibody under 2.5 s CPU', cpuCold < 2500 && cpuWarm < 2500, `${cpuCold.toFixed(0)} ms cpu / ${warm.toFixed(0)} ms wall cold, ${cpuWarm.toFixed(0)} ms cpu / ${dt.toFixed(0)} ms wall warm`);
  ok('different seeds differ', second.summary.apogee !== first.summary.apogee);
  const again = simulate(specH, mkLaunch());
  let same = again.samples.length === first.samples.length;
  for (let i = 0; same && i < first.samples.length; i++) if (first.samples[i] !== again.samples[i]) same = false;
  ok('same seed gives identical samples', same);
  ok('rating present', first.rating && typeof first.rating.overall === 'number', JSON.stringify(first.rating).slice(0, 80));
}
{
  const t0 = performance.now();
  let r;
  for (let i = 0; i < 20; i++) r = rate(specH, mkLaunch());
  const per = (performance.now() - t0) / 20;
  ok('rate() under 50 ms', per < 50, `${per.toFixed(2)} ms`);
  ok('rate() returns an overall score', r && typeof r.overall === 'number');
  const st = stability(specH, 'Estes_C6_18');
  ok('stability margin positive for the hobby rocket', st.margin > 1 && st.margin < 6, JSON.stringify(st).slice(0, 100));
  const list = motorsFor({ innerDiameter: 0.018, length: 0.07 });
  ok('motorsFor 18 mm mount returns motors', list.length > 0, `${list.length}`);
}
{
  const c0 = process.cpuUsage(), t0 = performance.now();
  const mc = monteCarlo(specH, mkLaunch(), 100);
  const dt = (performance.now() - t0) / 1000, cpu = (() => { const c = process.cpuUsage(c0); return (c.user + c.system) / 1e6; })();
  ok('Monte Carlo of 100 under 20 s CPU', cpu < 20, `${cpu.toFixed(2)} s cpu, ${dt.toFixed(2)} s wall`);
  ok('Monte Carlo statistics', mc.apogee && mc.apogee.sd > 0 && mc.apogee.mean > 100, JSON.stringify(mc.apogee));
  ok('Monte Carlo landing ellipse', mc.landing && mc.landing.a >= mc.landing.b && mc.landing.b >= 0, JSON.stringify(mc.landing));
}

// ---- Structure and failures ----
{
  // a hot motor in a thin PLA rocket should lose its fins to flutter or soften; a stiff composite one should not
  const strong = calisto();
  const res = simulate(strong, launchOf({ motorId: 'val_M1670', delay: 0, deploy: 'apogee', parachute: { diameter: 2, cd: 1.2, mass: 0.2 }, rail: { length: 5, angle: 0, heading: 0 }, env: baseEnv(), seed: 3 }), { nominal: true, ideal: true, light: true });
  ok('Calisto with M1670 reaches 3 km', res.summary.apogee > 2900 && res.summary.apogee < 3400, `${res.summary.apogee.toFixed(0)} m`);
  ok('wall thickness helper', typeof wallThickness === 'function');
}

// ---- Real flights (measured apogee) ----
{
  const m = measured();
  const bl = flyBellaLui().r.summary.apogee;
  near('Bella Lui apogee vs measured 458.97 m (3 %)', bl, m.bellaLui, 0.03);
  const kN = ndrtImpulseScale();
  ok('NDRT 2020 delivered impulse (from the flight accelerometer) is inside the 10 % certification band', kN > 0.9 && kN < 1.1, `scale ${kN.toFixed(4)}`);
  const nd = flyNdrt({ impulseScale: kN }).r.summary;
  near('NDRT 2020 apogee vs measured 1320.37 m (3 %), motor impulse from the accelerometer', nd.apogee, m.ndrt, 0.03);
  near('NDRT 2020 time to apogee vs measured 17.1 s (3 %)', nd.timeToApogee, 17.15, 0.03);
  const nom = flyNdrt().r.summary.apogee;
  ok('NDRT 2020 with the nominal catalogue curve overshoots (documented, about +16 %)', nom > m.ndrt * 1.10 && nom < m.ndrt * 1.20, `ours ${nom.toFixed(1)}`);
  loadAll();
  const c = flyTechdoc(0.091, 'Estes_C6_18', 3);
  near('OpenRocket techdoc 6.1 C6-3 flight vs measured 151.5 m (3 %), mass fitted to the B4-4 flight', c, 151.5, 0.03);
}

console.log(`RESULT ${pass} ${fail}`);
process.exit(fail ? 1 : 0);
