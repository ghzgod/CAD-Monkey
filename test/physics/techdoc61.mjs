// OpenRocket technical documentation section 6.1 comparison (small 29 mm rocket, 56 cm long, 10 cm ogive nose,
// measured apogees 64.0 m on a B4-4 and 151.5 m on a C6-3; OpenRocket predicted 74.4 m and 161.4 m).
// The document does not publish the mass or the fin dimensions, so the fins here are an assumption (3 trapezoidal fins,
// 7 cm root, 3 cm tip, 5 cm span, 1.5 mm thick) and the mass is the single value that fits the B4 flight; the C6 apogee is then a prediction.
import { loadAll, specFrom, launchOf, baseEnv } from './rockets.mjs';
import { simulate } from '../../src/physics/simulate.js';

export function rocket(mass) {
  return specFrom({
    radius: 0.0145, mass, Ixx: 2e-5, Iyy: mass * 0.56 * 0.56 / 12, tip: 0.56, aft: 0, noseLen: 0.10, noseShape: 'ogive',
    fins: [{ n: 3, root: 0.07, tip: 0.03, span: 0.05, pos: 0.065, thickness: 0.0015, cross: 'square' }],
    motorNozzle: 0, mountDiameter: 0.018, mountLength: 0.07, roughness: 60e-6, filament: 'PLA',
  });
}
export function fly(mass, motorId, delay) {
  loadAll();
  const l = launchOf({ motorId, delay, deploy: 'ejection', rail: { length: 1.0, angle: 0, heading: 0 }, env: baseEnv(), seed: 1 });
  return simulate(rocket(mass), l, { nominal: true, ideal: true, light: true }).summary.apogee;
}
if (process.argv[1] && process.argv[1].endsWith('techdoc61.mjs')) {
  let best = null;
  for (let m = 0.040; m <= 0.120; m += 0.001) {
    const a = fly(m, 'Estes_B4_18', 4);
    if (!best || Math.abs(a - 64.0) < Math.abs(best.a - 64.0)) best = { m, a };
  }
  const c = fly(best.m, 'Estes_C6_18', 3);
  console.log(`mass fitting B4-4: ${(best.m * 1000).toFixed(0)} g -> ${best.a.toFixed(1)} m (measured 64.0, OpenRocket 74.4)`);
  console.log(`C6-3 prediction: ${c.toFixed(1)} m (measured 151.5, err ${(((c - 151.5) / 151.5) * 100).toFixed(1)} %, OpenRocket 161.4)`);
}
