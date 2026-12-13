import test from 'node:test'
import assert from 'node:assert/strict'
import {roofAt,roofs,eaves,solids,trees,orchardAt,blocked,clear} from '../src/yard_geo.js'
test('roofAt follows the hip planes and is -1 off the house',()=>{
 for(const [x,y,z,w,d,h] of roofs){
  const ridge=roofAt(x,y)
  assert.ok(ridge>=z+h-1e-9&&ridge<=Math.max(...roofs.map(r=>r[2]+r[5]))+1e-9,'ridge '+ridge)
  assert.ok(roofAt(x+w/2-.01,y)<z+.1||roofAt(x+w/2-.01,y)>=z,'eave')
 }
 assert.ok(Math.abs(roofAt(-7.775,10.27)-(6.2+1.63))<1e-9)
 assert.equal(roofAt(-40,-10),-1)
 assert.equal(roofAt(0,-20),-1)
 assert.ok(eaves.length>8&&eaves.every(([a,b])=>a.length===3&&b.length===3))
})
test('trees, solids and orchard are well formed',()=>{
 assert.ok(trees.every(t=>t.h>t.crownBase&&t.crown>0&&t.trunk>0&&['conifer','shade'].includes(t.kind)))
 assert.ok(solids.every(s=>s.top>0))
 assert.ok(orchardAt(-36.35,.7).d<.01&&orchardAt(-20,10)===null)
 assert.equal(clear(0,5),false)
 assert.equal(blocked([-16,-14,.9],[-16,-14,.9]),false)
})
