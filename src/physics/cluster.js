// Clustered motors: N identical motors of one certified type in the ports of a cluster mount.
//
// Ignition model (assumptions, not measurements). The public guidance on clustering black powder motors with electric
// match igniters (rec.models.rockets FAQ part 12 "Ignition and Launch Systems"; Rocketry Forum threads on cluster
// ignition and MJG starters) is qualitative: motors wired in parallel with one match each light within a fraction of a
// second of each other, a motor that does not light leaves the others to fly an unbalanced rocket, and one flier
// reported a dozen flights of seven motors with no missed motor once the matches were wired in parallel. So:
//   * ignition time of each motor after the fire signal: normal, mean 0.12 s, sd 0.06 s, clipped to 0..0.6 s
//     (a match heats a BP motor's propellant surface in about 0.05 to 0.3 s);
//   * chance a motor fails to light: 1.5 percent per motor (zero misses in about 84 motor-lights is a 95 percent upper
//     bound near 3.5 percent; 1.5 percent is a mid value for clean parallel wiring).
// Each motor draws its own impulse and delay scatter from motor.js, so every ejection charge fires at its own time.

import { makeMotor } from './motor.js';

export const IGNITE_MEAN = 0.12; // s
export const IGNITE_SD = 0.06; // s
export const IGNITE_MAX = 0.6; // s
export const FAIL_TO_LIGHT = 0.015; // per motor

const divisors = (n) => { const d = []; for (let k = 2; k <= n; k++) if (n % k === 0) d.push(k); return d; };

/**
 * The balanced sets a mount offers: Map count -> array of port indices. A port at the centre is port 0 (x = z = 0).
 * Ring ports must be evenly spaced; a subset is balanced when it is the centre alone, or ring ports repeated every
 * n/k places (k >= 2), with or without the centre. A bare ring offers its balanced subsets only (3 ports: 3 motors).
 */
export function portSets(ports) {
  const out = new Map();
  if (!ports || !ports.length) return out;
  const centre = ports.findIndex((p) => Math.hypot(p.x, p.z) < 1e-6);
  const ring = ports.map((p, i) => i).filter((i) => i !== centre);
  const n = ring.length;
  if (centre >= 0) out.set(1, [centre]);
  if (!n) return out;
  ring.sort((a, b) => Math.atan2(ports[a].z, ports[a].x) - Math.atan2(ports[b].z, ports[b].x));
  for (const k of divisors(n)) {
    const step = n / k, set = [];
    for (let j = 0; j < k; j++) set.push(ring[j * step]);
    if (!out.has(set.length)) out.set(set.length, set);
    if (centre >= 0 && !out.has(set.length + 1)) out.set(set.length + 1, [centre, ...set]);
  }
  if (n === 1 && centre < 0) out.set(1, [ring[0]]);
  return out;
}

/** the port indices flown for a requested count: the largest offered count not above it, else the smallest offered */
export function portsFor(ports, count) {
  const sets = portSets(ports);
  if (!sets.size) return [];
  const counts = [...sets.keys()].sort((a, b) => a - b);
  let pick = counts[0];
  for (const c of counts) if (c <= count) pick = c;
  return sets.get(pick);
}

/** mass-model view of a motor type loaded N times at port offsets (transverse inertia from the offsets) */
export function clusterMeta(meta, spec, count) {
  const ports = spec && spec.mount && spec.mount.ports;
  if (!ports || !ports.length || !(count > 1 || (count === 1 && ports.length > 1))) return meta;
  const set = portsFor(ports, count).map((i) => ports[i]);
  const n = set.length;
  const r2 = set.reduce((s, p) => s + p.x * p.x + p.z * p.z, 0) / n;
  return { ...meta, totalMass: meta.totalMass * n, propMass: meta.propMass * n, clusterN: n, clusterR2: r2, single: meta };
}

/**
 * A cluster of motors presented through the interface sixdof.js uses for one motor (thrust, mass, burnTime, ...), plus
 * moment(t): the torque about the axis from each motor's thrust acting at its port offset (Tx, Tz, N m about the
 * thrust plane origin; the flight code adds the arm along the body).
 * @param {object} meta  index entry of the motor type
 * @param {object} curve parsed thrust curve
 * @param {object[]} ports  ports of the mount ({x, z})
 * @param {number} count  motors requested
 * @param {import('./rng.js').Rng|null} rng  null gives nominal motors, all lit at once
 * @param {number} delay chosen ejection delay, s
 */
export function makeCluster(meta, curve, ports, count, rng, delay) {
  const idx = portsFor(ports, count);
  const motors = idx.map((pi) => {
    const m = makeMotor(meta, curve, rng, delay);
    let tIgn = 0, lit = true;
    if (rng) {
      tIgn = Math.min(IGNITE_MAX, Math.max(0, rng.normal(IGNITE_MEAN, IGNITE_SD)));
      lit = rng.uniform() >= FAIL_TO_LIGHT;
    }
    return { m, tIgn, lit, x: ports[pi].x, z: ports[pi].z };
  });
  const litMotors = motors.filter((k) => k.lit);
  const first = litMotors[0] || motors[0];
  const thrustAt = (k, t) => (k.lit ? k.m.thrust(t - k.tIgn) : 0);
  let tEnd = 0, total = 0, prop = 0, tot = 0;
  for (const k of motors) { tot += k.m.totalMass; prop += k.m.propMass; if (k.lit) { total += k.m.totalImpulse; tEnd = Math.max(tEnd, k.tIgn + k.m.burnTime); } }
  let peak = 0;
  for (let t = 0; t <= tEnd + 1e-9; t += 0.005) { let s = 0; for (const k of motors) s += thrustAt(k, t); if (s > peak) peak = s; }
  const ejection = litMotors.length ? Math.min(...litMotors.map((k) => k.tIgn + k.m.ejectionTime)) : Infinity;
  return {
    meta, motors, count: motors.length, burnTime: tEnd, totalImpulse: total, peakThrust: peak,
    ejectionTime: ejection, delay: litMotors.length ? ejection - litMotors.reduce((a, k) => (k.tIgn + k.m.ejectionTime < a.tIgn + a.m.ejectionTime ? k : a)).tIgn : delay,
    length: meta.length, diameter: meta.diameter, caseMass: tot - prop, propMass: prop, totalMass: tot,
    single: first.m,
    thrust(t) { let s = 0; for (const k of motors) s += thrustAt(k, t); return s; },
    moment(t) { let mx = 0, mz = 0; for (const k of motors) { const f = thrustAt(k, t); mx += -k.z * f; mz += k.x * f; } return [mx, mz]; },
    impulseTo(t) { let s = 0; for (const k of motors) if (k.lit) s += k.m.impulseTo(t - k.tIgn); return s; },
    mass(t) { let s = 0; for (const k of motors) s += k.lit ? k.m.mass(t - k.tIgn) : k.m.totalMass; return s; },
    heatCurve: first.m.heatCurve,
    /** per motor record for the field renderer: port, lit, ignition time, burn time, thrust sampled every dt */
    describe(dt) {
      return motors.map((k) => {
        const n = k.lit ? Math.ceil((k.tIgn + k.m.burnTime) / dt) + 2 : 0, th = new Float32Array(n);
        for (let i = 0; i < n; i++) th[i] = thrustAt(k, i * dt);
        return { x: k.x, z: k.z, lit: k.lit, tIgnite: k.tIgn, burnTime: k.m.burnTime, ejectionTime: k.lit ? k.tIgn + k.m.ejectionTime : null, thrust: th };
      });
    },
  };
}
