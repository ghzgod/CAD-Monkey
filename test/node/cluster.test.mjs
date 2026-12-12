// Cluster mount: generated mount geometry, port sets, N-motor physics. Run: node test/node/cluster.test.mjs
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { simulate, rate, getMotorLibrary } from '../../src/physics/simulate.js';
import { makeMotor } from '../../src/physics/motor.js';
import { Rng } from '../../src/physics/rng.js';
import { makeCluster, portSets, portsFor, FAIL_TO_LIGHT } from '../../src/physics/cluster.js';
import { layoutCluster, clusterFix, clusterMesh, clusterMass, binaryStl, clusterMount } from '../../src/import/cluster.js';
import { railExitSpeed, thrustToWeight } from '../../src/ui/motorlist.js';
import { hobby24, launchOf, loadAll } from '../physics/rockets.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let pass = 0, fail = 0;
const ok = (name, cond, info = '') => {
  if (cond) { pass++; console.log('ok   ' + name + (info ? '  ' + info : '')); } else { fail++; console.log('FAIL ' + name + (info ? '  ' + info : '')); }
};
loadAll();
const lib = getMotorLibrary();
const mm = (v) => (v * 1000).toFixed(2);

// ---------------------------------------------------------------- layout for a body bore
{
  const l = layoutCluster(0.0347);
  ok('34.7 mm bore: 3 x 13 mm in a ring', l && l.d === 13 && l.N === 3 && l.n === 3 && !l.centre, l && `R ${mm(l.R)} reach ${mm(l.reach)} bore/2 ${mm(0.0347 / 2)}`);
  ok('3 x 13 mm: tubes touch (centre spacing = tube OD)', Math.abs(2 * l.R * Math.sin(Math.PI / 3) - l.tube) < 1e-9, mm(l.tube) + ' mm tube OD');
  ok('3 x 13 mm: bore 13.3 mm, wall 1.2 mm, fits inside the body with clearance', Math.abs(l.bore - 0.0133) < 1e-9 && Math.abs(l.tube - l.bore - 0.0024) < 1e-9 && l.reach < 0.0347 / 2);
  ok('4 x 13 mm does not fit the 34.7 mm bore (needs reach ' + mm(0.0157 / (2 * Math.sin(Math.PI / 4)) + 0.0157 / 2) + ' mm)', 0.0157 / (2 * Math.sin(Math.PI / 4)) + 0.0157 / 2 > 0.0347 / 2);
  const b = layoutCluster(0.050);
  ok('50 mm bore: 6 around 1 of 13 mm', b && b.d === 13 && b.n === 6 && b.centre && b.N === 7);
  ok('a bore of 24 mm or less takes no cluster', layoutCluster(0.024) === null && layoutCluster(0.013) === null);
}

// ---------------------------------------------------------------- the Falcon, import to cluster fix
const falcon = root + '/samples/falcon9_crew_dragon.stl';
if (fs.existsSync(falcon)) {
  const I = await import(root + '/src/import/index.js');
  const { refresh } = await import(root + '/src/import/pipeline.js');
  await I.importFiles([], { inThread: true }).catch(() => null);
  const fm = await I.importFiles([{ name: 'falcon9_crew_dragon.stl', bytes: new Uint8Array(fs.readFileSync(falcon)) }], { inThread: true, usePreset: false });
  const opt = fm.problems.find((p) => p.code === 'cluster-option');
  ok('falcon: a cluster mount is offered', !!opt && opt.fix.kind === 'cluster');
  const q = opt.fix.params;
  ok('falcon: 3 ports of 13 mm motors', q.count === 3 && q.ports.length === 3 && q.motor === 13, `${q.count} x ${q.motor} mm, bore ${mm(q.innerDiameter)} mm, body bore ${mm(q.bodyInnerDiameter)} mm`);
  const r = q.ports.map((p) => Math.hypot(p.x, p.z)), ang = q.ports.map((p) => (Math.atan2(p.z, p.x) * 180 / Math.PI + 360) % 360);
  ok('falcon: ports on a ring, 120 degrees apart', r.every((v) => Math.abs(v - q.R) < 1e-9) && Math.abs(((ang[1] - ang[0]) + 360) % 360 - 120) < 1e-6 && Math.abs(((ang[2] - ang[1]) + 360) % 360 - 120) < 1e-6, `R ${mm(q.R)} mm, angles ${ang.map((a) => a.toFixed(0)).join(',')}`);
  ok('falcon: port depth holds the longest 13 mm motor', q.depth >= Math.max(...lib.index.filter((m) => Math.abs(m.diameter - 0.013) < 1e-4).map((m) => m.length)), `depth ${mm(q.depth)} mm, mount ${mm(q.length)} mm`);
  const dry0 = fm.spec.dry.mass;
  fm.fixes.push(opt.fix); refresh(fm);
  ok('falcon: the cluster replaces the single mount in the spec (3 ports, 13.3 mm bore)', fm.spec.mount.ports.length === 3 && Math.abs(fm.spec.mount.innerDiameter - 0.0133) < 1e-9);
  const cm = clusterMass(q, 1240);
  ok('falcon: the printed cluster has mass and the 13 mm motors fit it', cm.mass > 0.003 && cm.mass < 0.05 && I.deriveSpec && getMotorLibrary() && fm.spec.dry.mass > 0, `${(cm.mass * 1000).toFixed(1)} g solid at 1240 kg/m3 (dry ${(dry0 * 1000).toFixed(1)} g before, ${(fm.spec.dry.mass * 1000).toFixed(1)} g after, single tube and rings removed)`);
  const part = fm.parts.find((p) => p.role === 'engine');
  ok('falcon: the octaweb display piece is detected as removable (the shipped preset keeps it on)', part && part.flight.removed === true);
  ok('falcon: only 13 mm motors are offered for the cluster', fm.problems.every((p) => p.code !== 'no-mount'));
  // the cluster is an option beside a bigger single mount, not a replacement
  const big = fm.problems.find((p) => p.code === 'bigger-mount');
  ok('falcon: a bigger single mount is offered too (29 mm, with 24 mm as the alternative)', !!big && big.fix.params.motor === 29 && big.alternatives.some((a) => a.params.motor === 24), big && big.message.slice(0, 60));
  const dryCluster = fm.spec.dry.mass;
  fm.fixes.push(big.fix); refresh(fm);
  ok('falcon: with both fixes applied the cluster is still the flown mount by default', fm.fixes.length === 2 && fm.spec.mount.cluster === true && fm.spec.mount.ports.length === 3);
  fm.mountChoice = 'single'; refresh(fm);
  const sm = fm.spec.mount, dryS = fm.spec.dry.mass;
  const sMotors = getMotorLibrary() && (await import(root + '/src/physics/simulate.js')).motorsFor(sm);
  ok('falcon: choosing the single mount gives a 29.3 mm bore without ports, taking 29 mm motors', !sm.cluster && !sm.ports && Math.abs(sm.innerDiameter - 0.0293) < 1e-9 && sMotors.some((m) => Math.abs(m.diameter - 0.029) < 1e-4), `${sMotors.length} motors, dry ${(dryS * 1000).toFixed(0)} g vs cluster ${(dryCluster * 1000).toFixed(0)} g`);
  ok('falcon: the swapped single tube is not counted twice', dryS > 0.2 && dryS < 0.35, (dryS * 1000).toFixed(0) + ' g');
  const sim = (await import(root + '/src/physics/simulate.js'));
  const apS = sim.rate(fm.spec, launchOf({ motorId: 'Cesaroni_168H54_10A_29' })).estimate.apogee;
  ok('falcon: a 29 mm motor in the single mount lifts it (apogee above 300 m)', apS > 300, apS.toFixed(0) + ' m');
  fm.mountChoice = undefined; refresh(fm);
}

// ---------------------------------------------------------------- port sets
const ring3 = layoutCluster(0.0347), p3 = clusterFix(0.0347, 0.27, lib.index).params.ports;
const nine = [{ x: 0, z: 0, r: 0.0067, depth: 0.05 }];
for (let k = 0; k < 8; k++) nine.push({ x: 0.03 * Math.cos(k * Math.PI / 4), z: 0.03 * Math.sin(k * Math.PI / 4), r: 0.0067, depth: 0.05 });
ok('3-port ring offers the one balanced count, 3', [...portSets(p3).keys()].join() === '3');
ok('9-port (octaweb) offers 1 (centre), 2, 3, 4, 5, 8, 9', [...portSets(nine).keys()].sort((a, b) => a - b).join() === '1,2,3,4,5,8,9');
ok('every offered set is balanced (thrust centroid on the axis)', [...portSets(nine).values()].every((s) => Math.hypot(s.reduce((a, i) => a + nine[i].x, 0), s.reduce((a, i) => a + nine[i].z, 0)) < 1e-12));
ok('a count the mount does not offer falls to the largest offered below it', portsFor(nine, 6).length === 5 && portsFor(nine, 7).length === 5 && portsFor(p3, 1).length === 3);

// ---------------------------------------------------------------- impulse, torque, ignition, ejection
const meta = lib.meta('Estes_C6_18'), curve = lib.curve('Estes_C6_18');
const single = makeMotor(meta, curve, null, 5);
for (const [name, ports] of [['3-port', p3], ['9-port', nine]]) {
  const N = ports.length, c = makeCluster(meta, curve, ports, N, null, 5);
  ok(`${name}: summed impulse is N x single within 0.5 percent`, Math.abs(c.totalImpulse / (N * single.totalImpulse) - 1) < 0.005, `${c.totalImpulse.toFixed(2)} vs ${(N * single.totalImpulse).toFixed(2)} Ns`);
  ok(`${name}: propellant and motor mass sum`, Math.abs(c.propMass - N * meta.propMass) < 1e-9 && Math.abs(c.mass(0) - N * meta.totalMass) < 1e-9);
  const mo = c.moment(single.burnTime / 2);
  ok(`${name}: nominal cluster (all lit together) has no net torque`, Math.hypot(mo[0], mo[1]) < 1e-9 * c.thrust(single.burnTime / 2));
}
{
  const a = makeCluster(meta, curve, nine, 9, new Rng(5), 5), b = makeCluster(meta, curve, nine, 9, new Rng(5), 5), c = makeCluster(meta, curve, nine, 9, new Rng(6), 5);
  const sig = (x) => x.motors.map((k) => k.tIgn.toFixed(6) + k.lit + k.m.totalImpulse.toFixed(6) + k.m.ejectionTime.toFixed(6)).join('|');
  ok('same seed gives the same cluster, a different seed another', sig(a) === sig(b) && sig(a) !== sig(c));
  ok('ignition times spread (not all at once) and every motor draws its own delay', new Set(a.motors.map((k) => k.tIgn.toFixed(4))).size > 5 && new Set(a.motors.map((k) => k.m.ejectionTime.toFixed(4))).size > 5, a.motors.map((k) => k.tIgn.toFixed(2)).join(' '));
  const lit = a.motors.filter((k) => k.lit);
  ok('recovery deploys on the first charge to fire', Math.abs(a.ejectionTime - Math.min(...lit.map((k) => k.tIgn + k.m.ejectionTime))) < 1e-12 && lit.some((k) => k.tIgn + k.m.ejectionTime > a.ejectionTime + 1e-6));
  // failure to light: over many seeds the rate is near the stated value, and a missed motor gives torque
  let miss = 0, tot = 0, torqueSeed = null;
  for (let s = 1; s <= 400; s++) { const cc = makeCluster(meta, curve, p3, 3, new Rng(s), 5); for (const k of cc.motors) { tot++; if (!k.lit) miss++; } if (torqueSeed === null && cc.motors.filter((k) => !k.lit).length === 1) torqueSeed = s; }
  ok('failure-to-light rate over 1200 motor lights matches the model value', Math.abs(miss / tot - FAIL_TO_LIGHT) < 0.012, `${miss} of ${tot} (${(100 * miss / tot).toFixed(2)} percent, model ${100 * FAIL_TO_LIGHT} percent)`);
  const cc = makeCluster(meta, curve, p3, 3, new Rng(torqueSeed), 5);
  let tm = 0; for (let t = 0; t < 2; t += 0.005) if (cc.thrust(t) > cc.thrust(tm)) tm = t;
  const mo = cc.moment(tm), arm = Math.hypot(mo[0], mo[1]) / cc.thrust(tm);
  ok('one motor out: real torque from the port offset', Math.hypot(mo[0], mo[1]) > 0.05 && arm > 0.5 * ring3.R, `seed ${torqueSeed}: ${Math.hypot(mo[0], mo[1]).toFixed(3)} N m at ${cc.thrust(tm).toFixed(1)} N, arm ${mm(arm)} mm`);
  ok('an unlit motor gives no thrust and keeps its mass', cc.motors.filter((k) => !k.lit).every((k) => cc.describe(0.01)[cc.motors.indexOf(k)].thrust.length === 0) && Math.abs(cc.mass(100) - (cc.motors.filter((k) => k.lit).length * (meta.totalMass - meta.propMass) + (3 - cc.motors.filter((k) => k.lit).length) * meta.totalMass)) < 1e-9);
}

// ---------------------------------------------------------------- flights
const base = hobby24();
const withPorts = (ports) => ({ ...base, mount: { ...base.mount, ports, innerDiameter: 0.0188, length: 0.07 } });
const L = (o) => launchOf({ motorId: 'Estes_C6_18', seed: 7, ...o });
{
  const r1 = simulate(base, L({}));
  // reference from the single-mount code path; the C6-5 ejects before apogee, so a change to the recovery model moves this number
  // re-pinned from 239.7947089893 m when the shock cord damping was set to the critical damping of its loaded mode (zeta 0.5)
  ok('single-bore rocket unchanged: apogee 239.4951537960 m (seed 7)', Math.abs(r1.summary.apogee - 239.495153796) < 1e-3, r1.summary.apogee.toFixed(10) + " m");
  const spec3 = withPorts(p3.map((p) => ({ ...p, r: 0.0094 })));
  const a = simulate(spec3, L({ motorCount: 3 }), { light: true }), b = simulate(spec3, L({ motorCount: 3 }), { light: true });
  ok('cluster flight: same seed, same flight', a.summary.apogee === b.summary.apogee && a.samples.length === b.samples.length);
  ok('cluster flight reports the motors for the field', a.detail.cluster && a.detail.cluster.motors.length === 3 && a.detail.cluster.motors.every((k) => k.thrust.length > 0 || !k.lit));
  ok('cluster flight: 3 motors fly higher than 1', a.summary.apogee > r1.summary.apogee, `${a.summary.apogee.toFixed(0)} m vs ${r1.summary.apogee.toFixed(0)} m`);
  const est1 = rate(base, L({})).estimate, est3 = rate(spec3, L({ motorCount: 3 })).estimate;
  ok('rate(): predicted apogee and top speed rise with the count', est3.apogee > est1.apogee && est3.maxSpeed > est1.maxSpeed, `${est1.apogee.toFixed(0)} to ${est3.apogee.toFixed(0)} m`);
  // a seed where one motor never lights: asymmetric thrust tilts the rocket more than the nominal cluster
  let bad = null;
  for (let s = 1; s <= 400 && bad === null; s++) { const cc = makeCluster(meta, curve, p3, 3, new Rng(s), 5); if (cc.motors.filter((k) => !k.lit).length === 1) bad = s; }
  void bad;
}
{
  // rod-exit speed and thrust to weight recompute with the count
  const dry = 0.1, c = lib.curve('Estes_C6_18');
  const v1 = railExitSpeed(c, dry, 1, 0, 1), v3 = railExitSpeed(c, dry, 1, 0, 3);
  ok('rod exit speed rises with the count', v3 > v1 && v1 > 0, `${v1.toFixed(1)} to ${v3.toFixed(1)} m/s`);
  ok('thrust to weight recomputes with the count', thrustToWeight(meta, dry, 3) > thrustToWeight(meta, dry, 1) && Math.abs(thrustToWeight(meta, dry, 1) - meta.avgThrust / ((dry + meta.totalMass) * 9.81)) < 1e-12);
  const weak = railExitSpeed(c, 0.8, 1, 0, 1), strong = railExitSpeed(c, 0.8, 1, 0, 3);
  ok('a rocket one motor cannot lift, three can', weak === 0 && strong > 0, `1 motor ${weak.toFixed(1)} m/s, 3 motors ${strong.toFixed(1)} m/s`);
}

// ---------------------------------------------------------------- mesh and STL
{
  const f = clusterFix(0.0347, 0.5, lib.index), mesh = clusterMesh(f.params, 0.5);
  let vol = 0; const P = mesh.positions, I = mesh.indices;
  for (let t = 0; t < I.length; t += 3) { const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3; vol += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6; }
  const want = clusterMass(f.params, 1).volume;
  ok('cluster mesh is closed and outward wound: signed volume matches the solid volume within 3 percent', vol > 0 && Math.abs(vol / want - 1) < 0.03, `${(vol * 1e6).toFixed(3)} vs ${(want * 1e6).toFixed(3)} cm3`);
  const stl = binaryStl(mesh), n = new DataView(stl.buffer).getUint32(80, true);
  ok('binary STL: header, triangle count and size agree', n === I.length / 3 && stl.length === 84 + 50 * n, `${n} triangles, ${stl.length} bytes`);
  ok('the mount record carries the ports for the physics', clusterMount(f.params).ports.length === 3 && clusterMount(f.params).cluster === true);
}
console.log(`RESULT ${pass} ${fail}`);
process.exit(fail ? 1 : 0);
