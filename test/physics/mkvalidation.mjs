// Writes data/motors/validation/index.json for the three motors copied from RocketPy (MIT) data/motors, used by the
// validation flights. Header values (mass, size) come from the .eng files; impulse is integrated from the curve.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from '../../src/physics/nodeData.js';
import { parseEng, integrateImpulse } from '../../src/physics/motor.js';

const dir = path.join(DATA_ROOT, 'motors/validation');
const defs = [
  ['AeroTech_K828FJ.eng', 'AeroTech', 'K828FJ', 'aluminum', 'K'],
  ['Cesaroni_4895L1395-P.eng', 'Cesaroni', 'L1395', 'composite', 'L'],
  ['Cesaroni_M1670.eng', 'Cesaroni', 'M1670', 'aluminum', 'M'],
];
const out = defs.map(([file, mfr, des, caseType, cls]) => {
  const c = parseEng(fs.readFileSync(path.join(dir, file), 'utf8'));
  const I = integrateImpulse(c.t, c.F);
  const bt = c.t[c.t.length - 1];
  return { id: 'val_' + des, file, manufacturer: mfr, designation: des, diameter: c.diameter, length: c.length, totalMass: c.totalMass, propMass: c.propMass,
    totalImpulse: +I.toFixed(2), avgThrust: +(I / bt).toFixed(1), burnTime: bt, delays: [], plugged: true, caseType, impulseClass: cls,
    license: 'MIT (RocketPy data/motors)', sourceUrl: 'https://github.com/RocketPy-Team/RocketPy/tree/master/data/motors' };
});
fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(out, null, 1) + '\n');
console.log(out.map((m) => `${m.id} ${m.totalImpulse} Ns ${m.burnTime} s ${m.totalMass} kg`).join('\n'));
