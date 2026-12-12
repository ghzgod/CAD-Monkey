// Long motors that stick out of a short mount (Falcon 9 sample: 228 mm, 29 mm mount). Run: node test/node/overhang.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const I = await import(root + '/src/import/index.js');
const SIM = await import(root + '/src/physics/simulate.js');
const M = await import(root + '/src/physics/motor.js');
const SD = await import(root + '/src/physics/sixdof.js');
const AERO = await import(root + '/src/physics/aero.js');
const ML = await import(root + '/src/ui/motorlist.js');
const MC = await import(root + '/src/import/motorcase.js');
await I.importFiles([], { inThread: true }).catch(() => null);

let pass = 0, fail = 0;
const ok = (name, cond, info = '') => { if (cond) { pass++; console.log('ok   ' + name + (info ? '  ' + info : '')); } else { fail++; console.log('FAIL ' + name + (info ? '  ' + info : '')); } };

// every check here flies the Falcon preset: the STL is not in the repository (a fresh checkout skips this file)
if (!fs.existsSync(root + '/samples/falcon9_crew_dragon.stl')) { console.log('falcon: sample file missing, skipped'); console.log('RESULT 0 0'); process.exit(0); }
const bytes = new Uint8Array(fs.readFileSync(root + '/samples/falcon9_crew_dragon.stl'));
const fm = await I.importFiles([{ name: 'falcon9_crew_dragon.stl', bytes }], { inThread: true });
const spec = fm.spec, mount = spec.mount;
ok('falcon preset mount is 29 mm by 228 mm', Math.abs(mount.innerDiameter - 0.0293) < 1e-4 && Math.abs(mount.length - 0.228) < 1e-3, `${(mount.innerDiameter * 1000).toFixed(1)} x ${(mount.length * 1000).toFixed(1)} mm`);

// --- long motors are offered, with the right overhang
const list = SIM.motorsFor(mount);
const long = list.filter((m) => M.overhangOf(m, mount) > 0);
const cls = (c) => list.filter((m) => m.impulseClass === c).length;
console.log(`falcon offered: ${list.length} total, H ${cls('H')}, I ${cls('I')}, sticking out ${long.length}`);
ok('Falcon mount now offers H and I motors that are longer than the mount', long.some((m) => m.impulseClass === 'H') && long.some((m) => m.impulseClass === 'I'));
const h = long.filter((m) => m.impulseClass === 'H').sort((a, b) => b.length - a.length)[0];
ok('overhang is motor length minus mount length', Math.abs(M.overhangOf(h, mount) - (h.length - mount.length)) < 1e-9, `${h.id}: ${(h.length * 1000).toFixed(0)} mm, sticks out ${(M.overhangOf(h, mount) * 1000).toFixed(1)} mm`);
ok('a motor that fits has no overhang', list.filter((m) => m.length <= mount.length + 0.001).every((m) => M.overhangOf(m, mount) === 0));
ok('every offered overhang is within half the motor length', list.every((m) => M.overhangOf(m, mount) <= m.length * M.MAX_OVERHANG_FRAC + 1e-12));

// --- mass, CG and inertia follow the case aft
const ov = M.overhangOf(h, mount);
const flush = { ...mount, length: h.length }; // the same motor in a mount long enough to hold it all
const A = { ...SD.makeMassModel(spec, h, 0)(h.totalMass, false) };
const B = { ...SD.makeMassModel({ ...spec, mount: flush }, h, 0)(h.totalMass, false) };
const wantShift = (h.totalMass * ov) / A.m;
ok('CG moves aft by motor mass x overhang / total mass', Math.abs((A.cg - B.cg) - wantShift) < 1e-9, `shift ${((A.cg - B.cg) * 1000).toFixed(3)} mm, expected ${(wantShift * 1000).toFixed(3)} mm`);
ok('total mass is unchanged by the overhang', Math.abs(A.m - B.m) < 1e-12);
ok('transverse inertia about the CG differs from the flush seat', Math.abs(A.It - B.It) > 0);

// --- stability is judged with the overhang
const stab = SIM.stability(spec, h.id);
const stabFlush = SIM.stability({ ...spec, mount: flush }, h.id);
ok('stability margin drops with the aft CG', stab.margin < stabFlush.margin && stab.cg > stabFlush.cg, `margin ${stab.margin.toFixed(3)} cal vs ${stabFlush.margin.toFixed(3)} cal flush, CG ${(stab.cg * 1000).toFixed(1)} mm vs ${(stabFlush.cg * 1000).toFixed(1)} mm`);
console.log(`falcon example: ${h.id} sticks out ${(ov * 1000).toFixed(1)} mm, CG +${((stab.cg - stabFlush.cg) * 1000).toFixed(2)} mm aft, margin ${stab.margin.toFixed(3)} cal`);

// --- drag: skin friction of the protruding case
const p = SIM.protrusionOf(spec, h);
ok('protrusion is the case radius and the overhang', p && Math.abs(p.length - ov) < 1e-12 && Math.abs(p.radius - h.diameter / 2) < 1e-12);
const a0 = AERO.makeAero(spec, { rng: null }), a1 = AERO.makeAero(spec, { rng: null, protrusion: p });
const c0 = a0.cd0(0.1, 1.2, 1.8e-5, 34, false), c1 = a1.cd0(0.1, 1.2, 1.8e-5, 34, false);
ok('a protruding case adds a little drag', c1 > c0 && c1 - c0 < 0.05 * c0, `cd0 ${c0.toFixed(4)} -> ${c1.toFixed(4)}`);

// --- the cap
const tubeMount = { sAft: 0.5, innerDiameter: 0.0293, length: 0.1, wall: 0.001 };
const mk = (id, len) => ({ id, diameter: 0.029, length: len });
const idx = [mk('fits', 0.1), mk('ok', 0.14), mk('edge', 0.2), mk('toolong', 0.21), mk('way', 0.4)];
const got = M.motorsFor(idx, tubeMount).map((m) => m.id);
ok('a motor sticking out more than half its length is excluded', got.join() === 'fits,ok,edge', got.join());
ok('a motor of the wrong diameter is still excluded', M.motorsFor([{ id: 'big', diameter: 0.038, length: 0.1 }], tubeMount).length === 0);

// --- picker label and the hide toggle
const meta = { id: 'x', designation: 'H1', manufacturer: 'T', caseType: 'aluminum', length: 0.23, diameter: 0.029 };
const row = ML.motorRow(meta, { tw: 9, railExit: 12, apogee: 100, maxSpeed: 50, totalImpulse: 200, burnTime: 2, overhang: 3.4, margin: 1.2 }, false, 1);
ok('picker row says "sticks out 3 mm"', row.includes('sticks out 3 mm'));
const none = ML.motorRow(meta, { tw: 9, railExit: 12, apogee: 100, maxSpeed: 50, totalImpulse: 200, burnTime: 2, overhang: 0 }, false, 1);
ok('a motor inside the mount has no label', !none.includes('sticks out'));
ok('flies(): a stable overhanging motor flies', ML.flies({ tw: 9, railExit: 12, apogee: 100, overhang: 40, margin: 1.2 }));
ok('flies(): an overhanging motor that puts the CG behind the CP is hidden', !ML.flies({ tw: 9, railExit: 12, apogee: 100, overhang: 40, margin: -0.3 }));

// --- the drawn part
const part = MC.motorCasePart(h, spec);
let yMin = Infinity;
if (part) for (let i = 1; i < part.positions.length; i += 3) yMin = Math.min(yMin, part.positions[i]);
ok('motorCasePart reaches the overhang below the mount end', part && part.indices.length > 0 && Math.abs((spec.length - mount.sAft) - ov - yMin) < 1e-6, `lowest y ${(yMin * 1000).toFixed(1)} mm`);
ok('motorCasePart is null for a motor that fits', MC.motorCasePart(list.find((m) => M.overhangOf(m, mount) === 0), spec) === null);

console.log(`RESULT ${pass} ${fail}`);
process.exit(fail ? 1 : 0);
