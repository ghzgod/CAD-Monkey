// Flight spec from the app's rated rocket: the printed parts with their roles and measured geometry become the body
// profile, fin sets, mount, recovery bay and mass properties the flight model reads. Meters, kilograms, stations from
// the nose tip. Parts carry millimeters and grams; z runs from the base up.
import { hinge } from '../physics.js';
import { segmentProfile, ogive } from './profile.js';

const { abs, max, min, sin, cos, PI, sqrt, floor, ceil } = Math;
const STACK = ['Nose cone', 'Body tube', 'Transition', 'Fin can'];
const MISALIGN = 0.0044; // 0.25 deg, 1-sigma per fin, a printed-and-glued fin
const MATERIAL = { 'CF nylon': 'PA-CF' };
export const materialName = (name) => MATERIAL[name] || name;

/** outer radius (mm) of a stack part at height z (mm), from the measured slices when the part has them */
function radiusAt(m, z) {
  const u = (z - m.z) / m.hi;
  if (m.slices) return m.slices[min(m.slices.length - 1, max(0, floor(u * m.slices.length)))][1];
  if (m.role === 'Nose cone') return ogive(1 - u, m.r, m.hi);
  return m.r;
}

export function buildSpec(r, parts, s) {
  const all = parts.filter((m) => !m.ignored && !m.removed && !m.manual);
  const grams = (m) => r.mat[parts.indexOf(m)];
  const stack = all.filter((m) => STACK.includes(m.role) && m.hi > 0);
  const bot = min(...stack.map((m) => m.z)), top = max(...stack.map((m) => m.z + m.hi));
  const length = (top - bot) / 1000;
  const n = max(2, ceil(top - bot));
  const rOfZ = new Float64Array(n); // mm, aft to nose in cells of about 1 mm
  for (let i = 0; i < n; i++) {
    const z = bot + ((i + 0.5) * (top - bot)) / n;
    for (const m of stack) if (z >= m.z && z <= m.z + m.hi) rOfZ[i] = max(rOfZ[i], radiusAt(m, z));
  }
  const ds = (top - bot) / n / 1000, rS = Float64Array.from({ length: n }, (_, i) => rOfZ[n - 1 - i] / 1000);
  const refRadius = max(...rS);
  let body = segmentProfile(rS, ds);
  if (!body.length) body = [{ type: 'tube', s0: 0, length, r0: refRadius, r1: refRadius, shape: 'cone' }];
  const bodyR = (z) => rOfZ[min(n - 1, max(0, floor(((z - bot) * n) / (top - bot))))];

  // fins: identical fin parts form one set; a deployed landing leg is a fin as the rating treats it
  const fins = all.filter((m) => m.role === 'Fin' || m.fins || (m.role === 'Landing leg' && m.angle));
  const sets = new Map();
  for (const f of fins) {
    const leg = f.role === 'Landing leg', b = leg ? abs(sin((f.angle * PI) / 180)) * f.hi : f.span || f.radius;
    const c = f.root || f.hi || 1, t = f.tip || 0.35 * c, base = f.z + (f.finBase || 0);
    const key = [leg, b, c, t, f.thickness, base].map((v) => (typeof v === 'number' ? v.toFixed(2) : v)).join('|');
    const set = sets.get(key) || {
      n: 0, s0: (top - base - c) / 1000, rootChord: c / 1000, tipChord: t / 1000, span: b / 1000, sweep: (c - t) / 1000,
      thickness: (f.thickness || 2) / 1000, bodyRadius: bodyR(base + c / 2) / 1000, cant: (s.cant * PI) / 180, misalignment: MISALIGN,
      crossSection: leg ? 'rounded' : 'square', partId: 'p' + parts.indexOf(f),
      ...(leg ? { leg: { frontalArea: ((f.vol || 0) / max(f.hi, 1)) * 1e-6, azimuth: 0 } } : {}),
    };
    set.n += f.fins || 1;
    sets.set(key, set);
  }
  const finSets = [...sets.values()];

  // mass properties of the printed airframe about its own center (the rating's lumped model)
  const pos = (m) => m.z + hinge(m.centroid, m)[2];
  const dryG = all.reduce((a, m) => a + grams(m), 0), cgZ = all.reduce((a, m) => a + grams(m) * pos(m), 0) / max(dryG, 1e-9);
  const rEff = (m) => (m.r || m.radius || 0) * (m.role === 'Fin' ? 1.4 : 0.8);
  const Iyy = 1e-9 * all.reduce((a, m) => a + grams(m) * (abs(m.inertia[0]) + (pos(m) - cgZ) ** 2), 0);
  const Ixx = 1e-9 * all.reduce((a, m) => a + grams(m) * rEff(m) ** 2, 0);

  // motor mount: aft end station, bore, length; a cluster gets balanced ports
  const mp = all.find((m) => m.role === 'Motor mount');
  const mm = r.motor.dia / 1000;
  const mount = {
    sAft: min(length, (top - (mp ? mp.z : bot)) / 1000), innerDiameter: mp ? (2 * mp.bore) / 1000 : mm + 0.0005,
    length: (mp?.mountLength || mp?.hi || r.motor.length) / 1000, wall: mp && mp.radius > mp.bore ? (mp.radius - mp.bore) / 1000 : 0.002, retainer: !!s.retained,
  };
  if (s.count > 1) {
    const k = s.count, ring = k === 2 ? mm / 2 : mm / sqrt(3), phase = k === 2 ? 0 : PI / 2;
    mount.ports = Array.from({ length: k }, (_, i) => ({ x: ring * cos((2 * PI * i) / k + phase), z: ring * sin((2 * PI * i) / k + phase), r: mm / 2, depth: mount.length }));
  }

  // recovery bay: free bore between the top of the mount and the base of the nose shoulder
  const nose = all.find((m) => m.role === 'Nose cone');
  let recoveryBay = null;
  if (nose && mp) {
    const y0 = mp.z + (mp.mountLength || mp.hi), y1 = nose.z, wallT = max(0.0008, s.walls * 0.00042) * 1000;
    if (y1 > y0) {
      let rmin = Infinity;
      for (let z = y0; z < y1; z += 1) rmin = min(rmin, bodyR(z));
      recoveryBay = { bayLength: (y1 - y0) / 1000, bayDiameter: (2 * max(1, rmin - wallT)) / 1000, sBay: (top - y1) / 1000 };
    }
  }

  const protuberances = all.filter((m) => ['Launch lug', 'Rail button', 'Decor'].includes(m.role)).map((m) => {
    const frontal = ((m.vol || 0) / max(m.hi, 1)) * 1e-6;
    return { s: (top - pos(m)) / 1000, frontalArea: frontal, wetArea: 2 * frontal + (2 * sqrt(PI * frontal) * m.hi) / 1000, length: m.hi / 1000, partId: 'p' + parts.indexOf(m) };
  });

  let noseCone = null;
  if (nose && grams(nose) > 0) {
    const nm = grams(nose) / 1000, nr = (nose.r || nose.radius) / 1000;
    noseCone = { mass: nm, cg: (top - pos(nose)) / 1000, Ia: 0.7 * nm * nr * nr, It: 1e-9 * grams(nose) * abs(nose.inertia[0]), partId: 'p' + parts.indexOf(nose) };
  }

  return {
    length, topZ: top, refRadius, body, finSets, protuberances, noseCone,
    dry: { mass: dryG / 1000, cg: (top - cgZ) / 1000, Ixx, Iyy },
    mount, roughness: (0.3 * s.layer) / 1000, recoveryBay,
    print: { filament: materialName(s.filament), layerHeight: s.layer / 1000, walls: s.walls, lineWidth: 0.00042, infill: s.infill / 100, finOrientation: s.orientation >= 45 ? 'edge' : 'flat' },
    stack: stack.map((m) => ({ id: 'p' + parts.indexOf(m), role: m.role === 'Nose cone' ? 'nose' : m.role, y0: (m.z - bot) / 1000, y1: (m.z + m.hi - bot) / 1000 })).sort((a, b) => a.y0 - b.y0),
  };
}
