// Test rockets as RocketSpec and Launch objects, built from published parameters. Coordinates of the published
// rockets are in the RocketPy convention (axis toward the nose positive, origin at the dry centre of mass); this file
// converts them to stations from the nose tip.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setMotorLibrary, setFilaments } from '../../src/physics/simulate.js';
import { makeMotorLibrary } from '../../src/physics/motor.js';
import { loadNodeData, DATA_ROOT } from '../../src/physics/nodeData.js';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
const VAL = path.join(DATA_ROOT, 'motors/validation');

/** library = bundled index plus the validation motors, with optional header mass overrides */
export function loadAll(overrides = {}) {
  const { filaments } = loadNodeData();
  filaments.materials.GFRP = { name: 'glass or carbon fibre composite', density: 1800, tg: 520, hdt: 520, melt: 600, youngsModulus: 20e9, shearModulus: 4.1e9,
    tensileXY: 300e6, tensileZ: 300e6, conductivity: 0.4, specificHeat: 1100, emissivity: 0.9, weibull: 20, elongation: 0.02, toughness: 50e3 };
  const idx = JSON.parse(fs.readFileSync(path.join(DATA_ROOT, 'motors/index.json'), 'utf8'));
  const val = JSON.parse(fs.readFileSync(path.join(VAL, 'index.json'), 'utf8'));
  const all = [...idx, ...val];
  const lib = makeMotorLibrary(all, (file) => {
    let t = fs.existsSync(path.join(VAL, file)) ? fs.readFileSync(path.join(VAL, file), 'utf8') : fs.readFileSync(path.join(DATA_ROOT, 'motors', file), 'utf8');
    const ov = overrides[file];
    if (ov) {
      const lines = t.replace(/\r/g, '').split('\n');
      const hi = lines.findIndex((l) => l.trim() && !l.trim().startsWith(';'));
      const h = lines[hi].trim().split(/\s+/);
      h[4] = String(ov.propMass); h[5] = String(ov.totalMass);
      lines[hi] = h.join(' ');
      if (ov.cut) {
        const kept = lines.slice(hi + 1).filter((l) => l.trim() && !l.trim().startsWith(';') && parseFloat(l) <= ov.cut);
        lines.splice(hi + 1, lines.length, ...kept, `${ov.cut} 0`);
      }
      if (ov.scale) {
        for (let i = hi + 1; i < lines.length; i++) {
          const q = lines[i].trim().split(/\s+/);
          if (q.length >= 2 && Number.isFinite(parseFloat(q[0])) && !lines[i].trim().startsWith(';')) lines[i] = `${q[0]} ${(parseFloat(q[1]) * ov.scale).toFixed(4)}`;
        }
      }
      t = lines.join('\n');
    }
    return t;
  });
  setMotorLibrary(lib);
  setFilaments(filaments);
  return { lib, filaments };
}

const deg = Math.PI / 180;

/**
 * Convert a published rocket (RocketPy style coordinates) into a RocketSpec.
 * p.tip: coordinate of the nose tip. p.aft: coordinate of the aft-most point.
 */
export function specFrom(p) {
  const L = p.tip - p.aft;
  const R = p.radius;
  const body = [{ type: 'nose', s0: 0, length: p.noseLen, r0: 0, r1: R, shape: p.noseShape }];
  const sTail = p.tail ? p.tip - p.tail.pos : L;
  body.push({ type: 'tube', s0: p.noseLen, length: sTail - p.noseLen, r0: R, r1: R, shape: 'cone' });
  if (p.tail) body.push({ type: 'transition', s0: sTail, length: p.tail.len, r0: p.tail.top, r1: p.tail.bottom, shape: 'cone' });
  const finSets = (p.fins || []).map((f) => ({
    n: f.n, s0: p.tip - f.pos, rootChord: f.root, tipChord: f.tip, span: f.span, sweep: f.sweep ?? (f.root - f.tip), thickness: f.thickness ?? 0.003,
    bodyRadius: R, cant: (f.cant || 0) * deg, misalignment: (f.mis ?? 0.05) * deg, crossSection: f.cross || 'rounded',
  }));
  const spec = {
    length: L, refRadius: R, body, finSets, protuberances: p.protuberances || [],
    dry: { mass: p.mass, cg: p.tip - (p.cgCoord ?? 0), Ixx: p.Ixx, Iyy: p.Iyy },
    mount: { sAft: p.tip - p.motorNozzle, innerDiameter: p.mountDiameter ?? 0.075, length: p.mountLength ?? 0.8, wall: 0.003 },
    roughness: p.roughness ?? 20e-6,
    recoveryBay: { bayLength: 0.3, bayDiameter: 2 * R, sBay: 0.35 * L },
    print: { filament: p.filament || 'GFRP', layerHeight: 0.0002, walls: 6, lineWidth: 0.0005, infill: 1 },
  };
  Object.defineProperty(spec, '_rp', { value: p, enumerable: false });
  return spec;
}

export const baseEnv = (o = {}) => ({
  altitude: 0, temperature: 288.15, pressure: 101325, humidity: 0, windSpeed: 0, windFrom: 0, gustiness: 0, cloud: 0, rain: 0,
  sun: { latitude: 45, dayOfYear: 100, hour: 12 }, ...o,
});

export const launchOf = (o) => ({
  motorId: 'Estes_C6_18', delay: 5, deploy: 'ejection', parachute: { diameter: 0.5, cd: 0.8, mass: 0.01 },
  rail: { length: 1.0, angle: 0, heading: 0 }, env: baseEnv(), monkey: { ride: false, canopy: 'umbrella' }, seed: 1, ...o,
});

// ---- the rockets ----
export const calisto = () => specFrom({
  radius: 0.0635, mass: 14.426, Ixx: 0.034, Iyy: 6.321, tip: 1.278, aft: -1.254656, noseLen: 0.55829, noseShape: 'haack',
  tail: { top: 0.0635, bottom: 0.0435, len: 0.06, pos: -1.194656 }, fins: [{ n: 4, root: 0.12, tip: 0.06, span: 0.11, pos: -1.04956, cant: 0.5 }],
  motorNozzle: -1.255, mountDiameter: 0.075, mountLength: 0.8, roughness: 30e-6,
});

export const bellaLui = () => specFrom({
  radius: 0.078, mass: 17.227, Ixx: 0.064244, Iyy: 0.78267, tip: 1.542, aft: -1.1356, noseLen: 0.242, noseShape: 'ogive',
  tail: { top: 0.078, bottom: 0.0675, len: 0.05, pos: -1.0856 }, fins: [{ n: 3, root: 0.28, tip: 0.125, span: 0.2, pos: -0.75 }],
  motorNozzle: -1.1356, mountDiameter: 0.054, mountLength: 0.6, roughness: 40e-6,
});

export const ndrt = () => specFrom({
  radius: 0.1015, mass: 23.321 - 2.475 - 1, Ixx: 0.15982, Iyy: 83.351, tip: 0.71971 + 0.61, aft: -1.194656 - 0.127, noseLen: 0.61, noseShape: 'ogive',
  tail: { top: 0.1015, bottom: 0.0775, len: 0.127, pos: -1.194656 }, fins: [{ n: 3, root: 0.152, tip: 0.0762, span: 0.165, pos: -1.04956 }],
  motorNozzle: -1.255, mountDiameter: 0.075, mountLength: 0.7, roughness: 40e-6,
});

/** the small 24 mm hobby rocket (BT-50 class) used for the Estes C6 cross-check; masses are assumptions */
export const hobby24 = () => specFrom({
  radius: 0.0124, mass: 0.055, Ixx: 5.5e-6, Iyy: 9.3e-4, tip: 0.27 + 0.0, aft: -0.18, noseLen: 0.1, noseShape: 'ogive',
  fins: [{ n: 3, root: 0.06, tip: 0.03, span: 0.04, pos: -0.12, thickness: 0.002, cross: 'square' }],
  motorNozzle: -0.18, mountDiameter: 0.018, mountLength: 0.07, roughness: 60e-6, filament: 'PLA',
});
