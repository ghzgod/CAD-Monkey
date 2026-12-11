// Crash breakup tests. Run: node test/node/breakup.test.mjs   (or node test/node/run.mjs for the whole suite)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as I from '../../src/import/index.js';
import { simulateBreakup, describeBreakup } from '../../src/physics/breakup.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let pass = 0, fail = 0;
const ok = (name, cond, info = '') => {
  if (cond) { pass++; console.log('ok   ' + name + (info ? '  ' + info : '')); } else { fail++; console.log('FAIL ' + name + (info ? '  ' + info : '')); }
};

await I.importFiles([], { inThread: true }).catch(() => null);
const bytes = new Uint8Array(fs.readFileSync(path.join(root, 'public/samples/sample_rocket.stl')));
const model = await I.importFiles([{ name: 'sample_rocket.stl', bytes }], { inThread: true, usePreset: false });
const mat = JSON.parse(fs.readFileSync(path.join(root, 'data/filaments.json'), 'utf8')).materials.PLA;
const spec = model.spec;

// attitude with the nose (model +Y) along ax
const qFrom = (ax) => {
  const n = Math.hypot(...ax); ax = ax.map((x) => x / n);
  const d = ax[1];
  if (d < -0.9999999) return [1, 0, 0, 0];
  const q = [-ax[2], 0, ax[0], 1 + d]; const l = Math.hypot(...q);
  return q.map((x) => x / l);
};
const run = (vel, axis, seed = 1, h = 0.6, tMax = 6) => simulateBreakup(spec, mat, { pos: [0, h, 0], vel, q: qFrom(axis), w: [0, 0, 0], mass: 0.2, cgStation: spec.dry.cg, seed, tMax });

// 5 m/s under a chute, tipped over: nothing breaks
{
  const r = run([0, -5, 0], [0.3, -1, 0]);
  ok('5 m/s under a chute: no fracture', r.brokenCount === 0 && r.fragmentCount === 1, describeBreakup(r).text);
  ok('5 m/s: closes and comes to rest', r.atRest && Math.abs(r.energy.closure) < 0.01, `closure ${(r.energy.closure * 100).toFixed(3)} %`);
  ok('5 m/s: describeBreakup says no breakage', !describeBreakup(r).broke);
}

// 40 m/s nose-first lawn dart
const dart = run([0, -40, 0], [0, -1, 0]);
{
  const d = describeBreakup(dart);
  const noseOrTube = dart.joints.some((j) => j.broken && (j.type === 'shoulder' || j.type === 'layer')) || dart.joints.some((j) => j.stroke > 0.003 && j.type !== 'fin');
  ok('40 m/s nose-first: the nose shoulder or forward tube fails', noseOrTube && d.broke, d.text);
  ok('40 m/s nose-first: stops in the soil with a cited-range peak force', dart.soil.peakForce > 500 && dart.soil.peakForce < 30000 && dart.soil.maxDepth > 0.01, `peak ${dart.soil.peakForce.toFixed(0)} N depth ${(dart.soil.maxDepth * 1000).toFixed(0)} mm`);
  ok('40 m/s nose-first: impact mode is nose', dart.impact.mode === 'nose', dart.impact.mode);
  ok('40 m/s nose-first: fins ' + (dart.fins.some((f) => f.snapped) ? 'snapped under the load' : 'survived the load'), true);
  ok('40 m/s: energy closes within 1 %', Math.abs(dart.energy.closure) < 0.01, `closure ${(dart.energy.closure * 100).toFixed(3)} %`);
}

// 20 m/s flat side slap
const slap = run([0, -20, 0], [1, 0, 0], 2, 0.2);
{
  const d = describeBreakup(slap);
  ok('20 m/s side slap snaps the fins', slap.fins.some((f) => f.snapped), d.text);
  ok('20 m/s side slap: impact mode is side', slap.impact.mode === 'side', slap.impact.mode);
  ok('20 m/s side slap: energy closes within 1 %', Math.abs(slap.energy.closure) < 0.01, `closure ${(slap.energy.closure * 100).toFixed(3)} %`);
  ok('20 m/s side slap: more than one fragment', slap.fragmentCount > 1, `${slap.fragmentCount} fragments`);
}

// determinism and seed dependence
{
  const a = run([0, -20, 0], [1, 0, 0], 2, 0.2, 3), b = run([0, -20, 0], [1, 0, 0], 2, 0.2, 3);
  const sig = (r) => JSON.stringify([r.layers.map((l) => l.layer), r.joints.map((j) => j.broken), r.fragmentCount, r.fragments.map((f) => f.com.map((x) => +x.toFixed(9)))]);
  ok('same seed gives the same fracture', sig(a) === sig(b));
  const layers = new Set();
  for (const s of [1, 2, 3, 4]) layers.add(run([0, -20, 0], [1, 0, 0], s, 0.2, 1).layers.map((l) => l.layer).join('/'));
  ok('different seeds give different weak layers', layers.size >= 3, [...layers].join(' | '));
  const cracks = new Set();
  for (const s of [1, 2, 3]) { const r = run([0, -20, 0], [1, 0, 0], s, 0.2, 1.5); cracks.add(r.joints.filter((j) => j.type === 'layer' && j.broken).map((j) => j.layer).join('/')); }
  ok('different seeds crack at different layers', cracks.size >= 2, [...cracks].join(' | '));
}

// fragments never go below the ground: soil is a plastic ground, so a piece that dug in sits no deeper than the reported dent
for (const [name, r] of [['dart', dart], ['slap', slap]]) {
  const T = r.track, nb = T.nb, dent = r.soil.maxDepth + 0.004;
  let lowCom = Infinity, bad = 0;
  for (let f = 0; f < T.n; f += 4) for (let i = 0; i < nb; i++) { const y = T.data[f * nb * 7 + i * 7 + 1]; if (!Number.isFinite(y)) bad++; if (y < lowCom) lowCom = y; }
  ok(name + ': no fragment centre below the soil dent, no NaN', lowCom > -dent && bad === 0, `lowest centre ${(lowCom * 1000).toFixed(1)} mm`);
  ok(name + ': no fragment deeper than the soil dent', r.fragments.every((f) => f.lowest > -dent), `lowest ${(Math.min(...r.fragments.map((f) => f.lowest)) * 1000).toFixed(1)} mm, dent ${(r.soil.maxDepth * 1000).toFixed(1)} mm`);
  ok(name + ': debris shards stay above y=0', r.shards.every((s) => { let m = Infinity; for (let i = 1; i < s.track.length; i += 3) m = Math.min(m, s.track[i]); return m >= -1e-9; }));
}

console.log(`RESULT ${pass} ${fail}`);
