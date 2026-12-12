import {readMesh,split} from '../src/import.js'
import {preset,falconHash} from '../src/falcon.js'
import {geometry} from '../src/measure.js'
import {openAsBlob,writeFileSync} from 'node:fs'
import {MeshoptSimplifier as sim} from 'meshoptimizer'
import {gzipSync} from 'node:zlib'
import {sha256} from '@noble/hashes/sha2.js'
const f=await openAsBlob(process.argv[2]||'work/kit.stl');f.name='kit.stl'
const hash=sha256.create(),p=await readMesh(f,hash)
if(Buffer.from(hash.digest()).toString('hex')!==falconHash)throw Error('Incorrect model')
const parts=preset(split(p)).map(geometry)
await sim.ready
let chunks=[],meta=[]
for(const {p,...m} of parts){
 let pos=p
 if(p.length>9000&&!m.ignored){
  const grid=p.map(x=>Math.round(x*1000)*.001);let remap=sim.generatePositionRemap(grid,3)
  const [ix]=sim.simplifySloppy(remap,grid,3,null,Math.max(3000,Math.min(79998,Math.floor(p.length/30/3)*3)),.04)
  pos=new Float32Array(ix.length*3)
  for(let i=0;i<ix.length;i++)for(let j=0;j<3;j++)pos[i*3+j]=p[ix[i]*3+j]
 }
 m.scale=m.ignored?1:100
 const data=Int16Array.from(pos,x=>Math.round(x*m.scale))
 console.log(m.name,m.triangles,pos.length/9,Math.round(m.vol/1000),m.centroid.map(a=>a.toFixed(2)))
 chunks.push(Buffer.from(data.buffer));meta.push({...m,count:data.length})
}
const header=Buffer.from(JSON.stringify(meta)+'\n')
writeFileSync('public/dragon.cm',gzipSync(Buffer.concat([header,...chunks]),{level:9}))

