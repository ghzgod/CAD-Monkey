// Runs our nominal flights and writes the shared inputs for the RocketPy oracle: rocket geometry in RocketPy
// coordinates, the motor curve, our zero-incidence Cd(Mach) tables, and our results. Usage:
//   node test/physics/export_inputs.mjs <out.json>
import fs from 'node:fs';
import { loadAll, calisto, hobby24, launchOf, baseEnv } from './rockets.mjs';
import { simulate } from '../../src/physics/simulate.js';
import { SAMPLE_STRIDE, S } from '../../src/physics/sample.js';

const { lib } = loadAll();
const cases = [
  { name: 'calisto_M1670', spec: calisto(), launch: launchOf({ motorId: 'val_M1670', delay: 0, deploy: 'apogee', rail: { length: 5.2, angle: 5 * Math.PI / 180, heading: 0 }, parachute: { diameter: 0.1, cd: 0.1, mass: 0 } }) },
  { name: 'hobby24_C6', spec: hobby24(), launch: launchOf({ motorId: 'Estes_C6_18', delay: 5, rail: { length: 1.0, angle: 0, heading: 0 }, parachute: { diameter: 0.1, cd: 0.1, mass: 0 } }) },
];
const out = [];
for (const c of cases) {
  const r = simulate(c.spec, c.launch, { light: true, nominal: true, ideal: true });
  const n = r.samples.length / SAMPLE_STRIDE;
  const on = [], off = [];
  const Aref = Math.PI * c.spec.refRadius ** 2;
  // Cd(M) from our own ascent: drag / (q Aref), small angle samples only
  const burnEnd = r.events.find((e) => e.type === 'burnout').t;
  const tAp = r.summary.timeToApogee;
  const rho0 = 1.225;
  for (let i = 0; i < n; i++) {
    const b = i * SAMPLE_STRIDE;
    const t = r.samples[b], M = r.samples[b + S.mach], D = r.samples[b + S.drag], y = r.samples[b + S.y];
    if (t > tAp || M < 0.02 || r.samples[b + S.alpha] > 0.05) continue;
    const speed = M * Math.sqrt(1.4 * 287.05 * (288.15 - 0.0065 * y));
    const rho = 1.225 * Math.pow(1 - 2.25577e-5 * y, 4.2559);
    const cd = D / (0.5 * rho * speed * speed * Aref);
    (r.samples[b + S.burning] ? on : off).push([M, cd]);
  }
  const bin = (a) => { const m = new Map(); for (const [M, cd] of a) { const k = Math.round(M / 0.01); const v = m.get(k) || [0, 0, 0]; v[0] += M; v[1] += cd; v[2]++; m.set(k, v); } return [...m.values()].map((v) => [v[0] / v[2], v[1] / v[2]]).sort((a, b) => a[0] - b[0]); };
  const meta = lib.meta(c.launch.motorId);
  const cv = lib.curve(c.launch.motorId);
  out.push({
    name: c.name, params: c.spec._rp, spec: { length: c.spec.length, refRadius: c.spec.refRadius },
    rail: { length: c.launch.rail.length, angle: c.launch.rail.angle },
    motor: { id: meta.id, diameter: meta.diameter, length: meta.length, totalMass: meta.totalMass, propMass: meta.propMass, t: Array.from(cv.t), F: Array.from(cv.F) },
    cdOn: bin(on), cdOff: bin(off),
    ours: { apogee: r.summary.apogee, maxSpeed: r.summary.maxSpeed, timeToApogee: r.summary.timeToApogee, railExitSpeed: r.summary.railExitSpeed, staticMargin: r.summary.staticMargin, maxMach: r.summary.maxMach },
  });
}
fs.writeFileSync(process.argv[2], JSON.stringify(out));
console.log(out.map((o) => `${o.name}: apogee ${o.ours.apogee.toFixed(1)} m, vmax ${o.ours.maxSpeed.toFixed(1)}, t_ap ${o.ours.timeToApogee.toFixed(2)}, Cd points ${o.cdOn.length}/${o.cdOff.length}`).join('\n'));
