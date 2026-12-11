// Real flights with measured apogee, flown with our simulator on the published rocket parameters.
//   Bella Lui (EPFL Rocket Team, 2020-02-22): measured apogee 458.97 m (Raven altimeter, data in RocketPy data/)
//   NDRT 2020 (Notre Dame Rocket Team, 2020-02-23): measured apogee 1320.37 m
// Ground conditions come from RocketPy's bundled ERA5 files via test/python/real_env.py (test/physics/real_env.json).
// The rocket parameters are those of RocketPy tests/acceptance. Drag comes from OUR build-up, not RocketPy's tuned Cd.
import fs from 'node:fs';
import path from 'node:path';
import { loadAll, bellaLui, ndrt, launchOf, baseEnv, HERE } from './rockets.mjs';
import { simulate } from '../../src/physics/simulate.js';
import { S, SAMPLE_STRIDE } from '../../src/physics/sample.js';

const envFile = JSON.parse(fs.readFileSync(path.join(HERE, 'real_env.json'), 'utf8'));

function csvMax(file, col, scale = 1) {
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').slice(1).map((l) => l.split(','));
  let m = -Infinity;
  for (const r of rows) { const v = parseFloat(r[col]); if (Number.isFinite(v) && v > m) m = v; }
  return m * scale;
}

const RP = process.env.RP_DATA || '/tmp/rpclone/src';

export function measured() {
  return {
    bellaLui: fs.existsSync(RP) ? csvMax(path.join(RP, 'data/rockets/EPFL_Bella_Lui/bella_lui_flight_data_filtered.csv'), 3) : 458.971,
    ndrt: fs.existsSync(RP) ? csvMax(path.join(RP, 'data/rockets/NDRT_2020/ndrt_2020_flight_data.csv'), 4, 1 / 3.28084) : 1320.357,
  };
}

const grainMass = (n, ro, ri, h, rho) => n * Math.PI * (ro * ro - ri * ri) * h * rho;

function mkEnv(e) {
  return baseEnv({ altitude: e.elevation, temperature: e.temperature, pressure: e.pressure, humidity: 0.5, windSpeed: e.windSpeed10, windFrom: (e.windFromDeg * Math.PI) / 180, gustiness: 0 });
}

export function flyBellaLui(extra = {}) {
  const prop = grainMass(3, 85.598 / 2000, 33.147 / 1000, 0.1524, 782.4);
  const { lib } = loadAll({ 'AeroTech_K828FJ.eng': { propMass: prop, totalMass: 1 + prop, cut: 2.43 } });
  const spec = bellaLui();
  Object.assign(spec, extra.spec || {});
  const launch = launchOf({
    motorId: 'val_K828FJ', delay: 0, deploy: 'apogee', parachute: { diameter: 1.0, cd: 1.0, mass: 0 },
    rail: { length: 4.2, angle: (1 * Math.PI) / 180, heading: (45 * Math.PI) / 180 }, env: mkEnv(envFile.bellaLui), seed: 7,
  });
  const r = simulate(spec, launch, { nominal: true, ideal: true, light: true });
  return { r, propMass: prop };
}

export function flyNdrt(extra = {}) {
  const prop = grainMass(5, 0.033, 0.015, 0.12, 1519.708);
  const { lib } = loadAll({ 'Cesaroni_4895L1395-P.eng': { propMass: prop, totalMass: 1 + prop, scale: extra.impulseScale ?? 1 } });
  const spec = ndrt();
  Object.assign(spec, extra.spec || {});
  const launch = launchOf({
    motorId: 'val_L1395', delay: 0, deploy: 'apogee', parachute: { diameter: 1.0, cd: 1.0, mass: 0 },
    rail: { length: 3.353, angle: 0, heading: (181 * Math.PI) / 180 }, env: mkEnv(envFile.ndrt), seed: 7,
  });
  const r = simulate(spec, launch, { nominal: true, ideal: true, light: true });
  return { r, propMass: prop };
}

// ---- NDRT 2020: delivered motor impulse from the flight accelerometer ----
// The L1395 curve is the manufacturer's nominal. The flight's own axial accelerometer gives the net force (thrust minus drag) actually
// delivered. The scale k below is the ratio of the measured to the nominal thrust impulse over the burn; it uses only the accelerometer
// and our drag, never the measured apogee, so the apogee comparison stays an independent check.
export function ndrtAccel() {
  const rows = fs.readFileSync(path.join(HERE, 'data/ndrt_2020_flight_data.csv'), 'utf8').trim().split('\n').slice(1).map((l) => l.split(','));
  return rows.map((r) => [parseFloat(r[0]), parseFloat(r[1])]).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
}
export function ndrtImpulseScale(t0 = 0.3, t1 = 3.3) {
  const acc = ndrtAccel();
  const g = 9.80665;
  let k = 1;
  for (let it = 0; it < 3; it++) {
    const { r } = flyNdrt({ impulseScale: k });
    const f = r.samples, n = SAMPLE_STRIDE;
    const at = (t) => Math.min(Math.round(t / r.dt), Math.floor(f.length / n) - 1) * n;
    let Tm = 0, Dm = 0, Net = 0;
    for (let i = 1; i < acc.length; i++) {
      const [t, G] = acc[i];
      if (t < t0 || t > t1) continue;
      const dt = t - acc[i - 1][0];
      const o = at(t);
      Net += G * g * f[o + S.mass] * dt; // measured net axial force times time
      Tm += f[o + S.thrust] * dt; Dm += f[o + S.drag] * dt;
    }
    k = ((Net + Dm) / (Tm / k)); // measured thrust impulse over nominal thrust impulse (Tm is already scaled by k)
  }
  return k;
}

if (process.argv[1] && process.argv[1].endsWith('realflights.mjs')) {
  const m = measured();
  const kN = ndrtImpulseScale();
  console.log(`NDRT delivered impulse scale from the flight accelerometer: ${kN.toFixed(4)}`);
  for (const [name, fn, ref] of [['Bella Lui', flyBellaLui, m.bellaLui], ['NDRT 2020 nominal motor', flyNdrt, m.ndrt], ['NDRT 2020 measured impulse', () => flyNdrt({ impulseScale: kN }), m.ndrt]]) {
    const { r } = fn();
    const s = r.summary;
    console.log(`${name}: ours ${s.apogee.toFixed(1)} m, measured ${ref.toFixed(1)} m, err ${(((s.apogee - ref) / ref) * 100).toFixed(2)} %, vmax ${s.maxSpeed.toFixed(0)} m/s, Mach ${s.maxMach.toFixed(2)}, t_ap ${s.timeToApogee.toFixed(1)}, margin ${s.staticMargin.toFixed(2)}`);
  }
}
