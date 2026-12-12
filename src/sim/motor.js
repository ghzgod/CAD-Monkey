// Motor: RASP .eng parser, thrust interpolation, mass burn-down proportional to impulse delivered, per-flight
// scatter of total impulse and ejection delay from certified tolerances.
// Tolerances: NAR/TRA certification allows total impulse within 10 percent of the nominal; production lots scatter
// about 2.5 percent (composite) to 4 percent (black powder, paper case); delay times scatter 10 to 15 percent.

export function parseEng(text) {
  const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim() && !l.trim().startsWith(';'));
  const h = lines[0].trim().split(/\s+/);
  const delays = h[3] === 'P' || h[3] === 'p' ? [] : h[3].split('-').map(Number).filter(Number.isFinite);
  const pts = lines.slice(1).map((l) => l.trim().split(/\s+/).map(Number)).filter((p) => p.length >= 2 && p.every(Number.isFinite));
  if (!(pts[0][0] === 0)) pts.unshift([0, 0]);
  const asKg = (v) => (v > 40 ? v / 1000 : v); // RASP headers are kg; a few files give grams (no real motor here exceeds 40 kg)
  return {
    designation: h[0], diameter: Number(h[1]) / 1000, length: Number(h[2]) / 1000, delays,
    propMass: asKg(Number(h[4])), totalMass: asKg(Number(h[5])),
    t: Float64Array.from(pts.map((p) => p[0])), F: Float64Array.from(pts.map((p) => p[1])),
  };
}

export function integrateImpulse(t, F) {
  let I = 0;
  for (let i = 1; i < t.length; i++) I += 0.5 * (F[i] + F[i - 1]) * (t[i] - t[i - 1]);
  return I;
}

/** Index entries and thrust data, loaded by whoever has file access (Node: fs; browser: fetch). */
export function makeMotorLibrary(index, loadText) {
  const byId = new Map(index.map((m) => [m.id, m]));
  const cache = new Map();
  return {
    index, byId,
    meta: (id) => byId.get(id),
    curve(id) {
      if (!cache.has(id)) cache.set(id, parseEng(loadText(byId.get(id).file)));
      return cache.get(id);
    },
  };
}

/**
 * A motor instance for one flight.
 * @param {object} meta index.json entry
 * @param {{t:Float64Array,F:Float64Array,propMass:number,totalMass:number}} curve
 * @param {import('./rng.js').Rng|null} rng null gives the nominal motor
 * @param {number} delay chosen delay, s
 */
export function makeMotor(meta, curve, rng, delay) {
  const bp = meta.caseType === 'paper';
  const sdI = bp ? 0.04 : 0.025;
  const kI = rng ? Math.min(1.1, Math.max(0.9, rng.normal(1, sdI))) : 1;
  const kT = rng ? Math.min(1.08, Math.max(0.92, rng.normal(1, 0.02))) : 1; // burn time scatter, impulse held
  const kD = rng ? Math.max(0.7, rng.normal(1, bp ? 0.1 : 0.06)) : 1;
  const n = curve.t.length;
  const t = new Float64Array(n), F = new Float64Array(n), cum = new Float64Array(n);
  for (let i = 0; i < n; i++) { t[i] = curve.t[i] * kT; F[i] = (curve.F[i] * kI) / kT; }
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + 0.5 * (F[i] + F[i - 1]) * (t[i] - t[i - 1]);
  const total = cum[n - 1];
  const burnTime = t[n - 1];
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, F[i]);
  const propMass = curve.propMass, totalMass = curve.totalMass;
  let k = 0;
  function seek(time) { while (k > 0 && t[k] > time) k--; while (k < n - 2 && t[k + 1] <= time) k++; }
  return {
    meta, burnTime, totalImpulse: total, peakThrust: peak, ejectionTime: burnTime + delay * kD, delay: delay * kD,
    length: meta.length, diameter: meta.diameter, caseMass: totalMass - propMass, propMass, totalMass,
    thrust(time) {
      if (time <= 0 || time >= burnTime) return 0;
      seek(time);
      const f = (time - t[k]) / Math.max(t[k + 1] - t[k], 1e-12);
      return F[k] + f * (F[k + 1] - F[k]);
    },
    impulseTo(time) {
      if (time <= 0) return 0;
      if (time >= burnTime) return total;
      seek(time);
      const dt = time - t[k], f = dt / Math.max(t[k + 1] - t[k], 1e-12);
      return cum[k] + 0.5 * (F[k] + (F[k] + f * (F[k + 1] - F[k]))) * dt;
    },
    mass(time) { return totalMass - propMass * (this.impulseTo(time) / total); },
    massRate(time) { return time <= 0 || time >= burnTime ? 0 : -(propMass * this.thrust(time)) / total; },
    heatCurve: { t, F },
  };
}

// A motor longer than its mount is seated with its forward end on the mount's forward stop and the extra length hangs out
// behind the mount's aft end, as a real long H or I motor does in a short tube. A motor that fits stays aft-flush as before.
// The cap: at most half of the motor's own length may hang out. Past that the motor is held by less than half of its case,
// its thrust and the ejection pressure bend it out of the tube, and no flier would seat it. 1 mm of length is slop.
export const MAX_OVERHANG_FRAC = 0.5;
const LENGTH_SLOP = 0.001;

/** metres of the motor case that stick out behind the mount's aft end; 0 when it fits or there is no mount */
export function overhangOf(meta, mount) {
  if (!mount || !meta) return 0;
  const o = meta.length - mount.length;
  return o > LENGTH_SLOP ? o : 0;
}

/** Motors whose diameter fits a mount and whose overhang is within the cap. Sizes in metres; 1 mm of diameter slop each way. */
export function motorsFor(index, mount) {
  if (!mount) return [];
  return index.filter((m) => m.diameter <= mount.innerDiameter + 0.001 && m.diameter >= mount.innerDiameter - 0.0035 && overhangOf(m, mount) <= m.length * MAX_OVERHANG_FRAC);
}
