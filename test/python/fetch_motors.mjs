// Downloads certified motors from thrustcurve.org into data/motors/ and writes data/motors/index.json.
// Usage: node test/python/fetch_motors.mjs   (polite: one request per 700 ms, batches of 20 downloads)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.join(root, 'data/motors');
const API = 'https://www.thrustcurve.org/api/v1';
const UA = 'research-bot contact@example.org (cad-monkey motor data fetch)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(ep, body) {
  for (let k = 0; k < 4; k++) {
    const r = await fetch(`${API}/${ep}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': UA }, body: JSON.stringify(body) });
    await sleep(700);
    if (r.ok) return r.json();
    await sleep(3000 * (k + 1));
  }
  throw new Error('request failed ' + ep);
}

const plan = [
  ['Estes', ['1/4A', '1/2A', 'A', 'B', 'C', 'D', 'E', 'F']],
  ['Quest', ['1/2A', 'A', 'B', 'C', 'D', 'E']],
  ['AeroTech', ['D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M']],
  ['Cesaroni', ['F', 'G', 'H', 'I', 'J', 'K', 'L', 'M']],
];
const motors = new Map();
for (const [mfr, classes] of plan) {
  for (const c of classes) {
    const r = await post('search.json', { manufacturer: mfr, impulseClass: c, availability: 'available', hasDataFiles: true, maxResults: 0 });
    for (const m of r.results || []) {
      if (m.diameter < 13 || m.diameter > 98 || !m.certOrg || m.type === 'hybrid') continue;
      motors.set(m.motorId, m);
    }
    console.log(mfr, c, motors.size);
  }
}
// motors used by the validation flights, fetched even when out of production
for (const [mfr, des] of [['Cesaroni', 'M1670'], ['AeroTech', 'K828'], ['Cesaroni', 'L1395'], ['Estes', 'A8'], ['Estes', 'B6'], ['Estes', 'C6']]) {
  const r = await post('search.json', { manufacturer: mfr, commonName: des, hasDataFiles: true, maxResults: 0 }).catch(() => ({}));
  for (const m of r.results || []) if (m.certOrg && m.diameter >= 13 && m.diameter <= 98) motors.set(m.motorId, m);
  console.log('extra', mfr, des, motors.size);
}
const list = [...motors.values()];
const files = new Map(); // motorId -> array of simfiles
for (let i = 0; i < list.length; i += 20) {
  const ids = list.slice(i, i + 20).map((m) => m.motorId);
  const r = await post('download.json', { motorIds: ids, format: 'RASP', data: 'file' });
  for (const f of r.results || []) {
    if (!files.has(f.motorId)) files.set(f.motorId, []);
    files.get(f.motorId).push(f);
  }
  console.log('download', i, files.size);
}

const slug = (s) => s.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
const index = [];
const dropped = [];
for (const f of fs.readdirSync(out)) if (f.endsWith('.eng')) fs.unlinkSync(path.join(out, f));
for (const m of list) {
  // pick the simfile whose integrated impulse is closest to the listed total, cert files first on ties
  const rank = { cert: 0, mfr: 1, user: 2 };
  let best = null;
  for (const f of files.get(m.motorId) || []) {
    const text = Buffer.from(f.data, 'base64').toString('utf8').replace(/\r/g, '');
    const lines = text.split('\n').filter((l) => l.trim() && !l.startsWith(';'));
    const h = (lines[0] || '').trim().split(/\s+/);
    const propMass = parseFloat(h[4]), totalMass = parseFloat(h[5]);
    const pts = lines.slice(1).map((l) => l.trim().split(/\s+/).map(Number)).filter((p) => p.length >= 2 && p.every(Number.isFinite));
    if (!(propMass > 0 && totalMass > 0) || pts.length < 3) continue;
    if (pts[0][0] > 0) pts.unshift([0, 0]);
    let I = 0;
    for (let i = 1; i < pts.length; i++) I += 0.5 * (pts[i][1] + pts[i - 1][1]) * (pts[i][0] - pts[i - 1][0]);
    const err = Math.abs(I - m.totImpulseNs) / m.totImpulseNs;
    const score = err + 1e-6 * (rank[f.source] ?? 3);
    if (!best || score < best.score) best = { f, text, propMass, totalMass, I, err, score };
  }
  const small = ['Estes', 'Quest'].includes(m.manufacturerAbbrev) || m.diameter <= 29 && 'ABCDEF'.includes(m.impulseClass);
  const relaxed = best && best.err > 0.005 && best.err <= 0.10 && small;
  if (!best || (best.err > 0.005 && !relaxed)) { dropped.push(`${m.manufacturerAbbrev} ${m.designation} ${m.diameter} ${best ? (best.err * 100).toFixed(1) + '%' : 'nofile'}`); continue; }
  const { f, text, propMass, totalMass } = best;
  const id = slug(`${m.manufacturerAbbrev}_${m.designation}_${m.diameter}`);
  const fname = `${id}.eng`;
  fs.writeFileSync(path.join(out, fname), text.endsWith('\n') ? text : text + '\n');
  const sold = m.availability;
  const mfr = m.manufacturerAbbrev;
  let caseType = 'composite';
  if (mfr === 'Estes' || mfr === 'Quest') caseType = 'paper';
  else if (m.type === 'reload') caseType = 'aluminum';
  const delays = (m.delays || '').split(/[,-]/).map((s) => s.trim()).filter((s) => /^\d+$/.test(s)).map(Number);
  index.push({
    id, file: fname, manufacturer: mfr, designation: m.designation, commonName: m.commonName,
    diameter: m.diameter / 1000, length: m.length / 1000,
    totalMass: totalMass / (totalMass > 40 ? 1000 : 1), propMass: propMass / (propMass > 40 ? 1000 : 1),
    ratedImpulse: m.totImpulseNs, impulseWithinHalfPercent: !relaxed, totalImpulse: relaxed ? +best.I.toFixed(3) : m.totImpulseNs, integratedImpulse: +best.I.toFixed(3), avgThrust: m.avgThrustN, maxThrust: m.maxThrustN, burnTime: m.burnTimeS,
    delays, plugged: /P/i.test(m.delays || '') || delays.length === 0, delayAdjustable: !!m.delayAdjustable,
    caseType, motorType: m.type, impulseClass: m.impulseClass, certOrg: m.certOrg, propellant: m.propInfo || '',
    license: f.license || 'unspecified', simfileSource: f.source, simfileId: f.simfileId, thrustcurveId: m.motorId,
    sourceUrl: f.source_url, availability: sold,
  });
}
index.sort((a, b) => a.diameter - b.diameter || a.totalImpulse - b.totalImpulse);
fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(index, null, 1) + '\n');
console.log('motors written', index.length, 'dropped (no simfile within 0.5% of listed impulse)', dropped.length);
fs.writeFileSync(path.join(out, 'dropped.txt'), dropped.join('\n') + '\n');
