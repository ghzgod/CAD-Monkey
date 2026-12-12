// The validated physics checks (atmosphere tables, motor impulse, Barrowman, flutter against TN 4197, the RocketPy,
// Bella Lui, NDRT and OpenRocket techdoc flights, recovery cord and touchdown). Each file prints "ok" and "FAIL" lines;
// it runs in its own process so a failure names the line.
import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
for(const file of ['physics.check.mjs','recovery.check.mjs'])test('validated physics: '+file,{timeout:900000},()=>{
 const r=spawnSync(process.execPath,[fileURLToPath(new URL('./sim/'+file,import.meta.url))],{encoding:'utf8',maxBuffer:1<<26})
 const out=(r.stdout||'')+(r.stderr||''),lines=out.split('\n').filter(l=>l.startsWith('FAIL ')),failed=lines.filter(l=>!/ CPU /.test(l)) // CPU budgets depend on the machine and its power state: reported, not asserted
 const m=out.match(/RESULT (\d+) (\d+)/)
 for(const l of lines)if(!failed.includes(l))console.log('timing budget missed:',l)
 console.log(file,m?m[1]+' passed, '+m[2]+' failed':'no result line')
 assert.deepEqual(failed,[],failed.join('\n'))
 assert.ok(m&&+m[1]>10,out.slice(-600))
 assert.ok(r.status===0||failed.length===0)
})
