// Runs every test/node/*.test.mjs in its own node process and prints pass/fail counts.
// Each test file prints lines starting with "ok " or "FAIL " (see test/node/physics.test.mjs) and may end with a
// "RESULT <pass> <fail>" line; a non-zero exit counts as one failure.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const only = process.argv[2];
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.test.mjs') && (!only || f.includes(only))).sort();
let pass = 0, fail = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, [path.join(dir, f)], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  const out = (r.stdout || '') + (r.stderr || '');
  process.stdout.write(out.endsWith('\n') || !out ? out : out + '\n');
  const m = out.match(/RESULT (\d+) (\d+)/);
  let p = 0, q = 0;
  if (m) { p = +m[1]; q = +m[2]; }
  else { p = (out.match(/^ok /gm) || []).length; q = (out.match(/^FAIL /gm) || []).length; }
  if (r.status !== 0 && q === 0) q = 1;
  console.log(`== ${f}: ${p} passed, ${q} failed`);
  pass += p; fail += q;
}
console.log(`TOTAL ${pass} passed, ${fail} failed across ${files.length} file(s)`);
process.exit(fail ? 1 : 0);
