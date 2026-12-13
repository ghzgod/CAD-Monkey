import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,openAsBlob,existsSync} from 'node:fs'
import {atmosphere,defaults,rate,motors,thrust,finAero,flutter,fitsMount} from '../src/physics.js'
import {stability} from '../src/sim/simulate.js'
import {specFor} from '../src/sim/margin.js'
import {unpack,loadFiles,identify,split,readMesh} from '../src/import.js'
import {tube,lathe,fin,move} from '../src/shapes.js'
import {properties} from '../src/measure.js'
import {simulate,monte} from '../src/flight.js'
import {dopri45} from '../src/sim/sixdof.js'
import {zipSync,strToU8} from 'fflate'
const parts=unpack(readFileSync('public/dragon.cm')).parts
const near=(x,y,d)=>assert.ok(Math.abs(x-y)<=d,x+' should be within '+d+' of '+y)
test('US Standard Atmosphere, 1976, sea level and selected geometric heights',()=>{
 for(const [h,T,P,rho] of [[0,288.15,101325,1.225],[5000,255.68,54048,.73643],[10000,223.25,26499.9,.41351],[20000,216.65,5529.3,.08891]]){
  const a=atmosphere(h)
  near(a.T,T,.02);near(a.P,P,2);near(a.rho,rho,.0001)
 }
 assert.ok(atmosphere(0,{humidity:90}).rho<atmosphere(0).rho)
})
test('raw RASP trapezoidal impulse within 0.5% of each ThrustCurve total',()=>{
 for(const m of motors){near(m.integral/m.impulse,1,.005);assert.equal(thrust(m,m.burn)[1],1)}
 for(const d of [13,18,24,29,38,54,75,98])assert.ok(motors.some(m=>m.dia===d))
})
test('Tetrahedra reproduce analytic hollow cylinder CG, mass and axial inertia',()=>{
 const p=properties(tube(18,320,16,240))
 near(p.vol,Math.PI*(18**2-16**2)*320,9);near(p.centroid[2],160,1e-4);near(p.inertia[2],290,.1)
})
test('constant gravity ballistics and embedded integrator',()=>{
 const y=Float64Array.from([0,80])
 dopri45((t,u,d)=>{d[0]=u[1];d[1]=-9.80665},0,y,8)
 near(y[0],8*80-9.80665*32,1e-6)
})
test('rectangular fin quarter chord and flutter dimensional scaling',()=>{
 const a=finAero(4,30,35,90,90,0,320)
 near(a.cp,342.5,1e-6)
 const v=t=>flutter(1.1e9,t,70,1.2,.6,atmosphere(0))
 near(v(2)/v(1),Math.sqrt(8),1e-8)
})
test('ASCII STL, OBJ with relative indexing, and build-transformed 3MF',async()=>{
 for(const [ext,body] of [['stl','solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid a'],['obj','v 0 0 0\nv 1 0 0\nv 0 1 0\nf -3 -2 -1']]){
  assert.equal((await readMesh(new File([body],'file.'+ext))).length,9)
 }
 const file=new File([zipSync({'3D/3dmodel.model':strToU8('<model><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 3 2 0"/></build></model>')})],'kit.3mf')
 assert.deepEqual([...(await readMesh(file))],[3,2,0,4,2,0,3,3,0])
})
test('weld and split generated exploded nose, tube and mount',()=>{
 const p=[...tube(24,350,22),...move(tube(15.7,100,14.6),90),...move(lathe([[24,0],[0,105],[0,101],[22,0]]),160)]
 const a=identify(split(new Float32Array(p)))
 assert.equal(a.length,3);near(a[0].r,24,.24);near(a[0].bore,22,.22)
 assert.equal(a[1].role,'Motor mount');assert.equal(a[2].role,'Nose cone')
})
test('supplied Falcon kit measurements and per-filament scores',()=>{
 const a=rate(parts,defaults),b=rate(parts,{...defaults,filament:'TPU'})
 assert.equal(parts.reduce((n,m)=>n+m.triangles,0),2655826)
 near(a.mountDia,29.2,.001);assert.equal(parts.filter(p=>p.ignored).length,2)
 assert.equal(parts.filter(m=>m.role==='Fin').length,4);assert.notEqual(a.score,b.score)
})
test('seed replay, milestones, ride isolation and independent parachute',()=>{
 const r=rate(parts,defaults)
 const a=simulate(r,defaults),b=simulate(r,defaults)
 assert.deepEqual(a,b);assert.ok(a.peak>0&&a.shock>0&&a.impact<8)
 assert.deepEqual(a.events.map(e=>e.label),['Ignition','Rail exit','Burnout','Apogee','Ejection','Deployment','Landing'])
 {
  const c=simulate(r,{...defaults,ride:true})
  assert.deepEqual(c.landing,a.landing)
  assert.ok(c.release>0&&c.events.some(e=>e.label==='Monkey release'&&e.t===c.release))
  const last=c.log.at(-1);assert.ok(last.landed&&last.monkey&&last.monkey[2]===0)
  assert.ok(c.log.some(v=>v.monkey&&v.monkey[2]>100))
 }
})
test('monkey release height is always at least the safe opening minimum across 20 seeds',()=>{
 const r=rate(parts,defaults)
 for(let i=1;i<=20;i++){
  const c=simulate(r,{...defaults,ride:true,seed:i*7919})
  const again=simulate(r,{...defaults,ride:true,seed:i*7919})
  assert.equal(c.release,again.release)
  if(c.releaseReason==='ground')continue
  if(c.releaseReason==='chosen')assert.ok(c.release>0&&c.releaseHeight>=c.safeMin,'seed '+i+': '+c.releaseHeight+' < '+c.safeMin)
 }
 const rel=new Set([1,2,3,4,5,6].map(i=>simulate(r,{...defaults,ride:true,seed:i*31}).release))
 assert.ok(rel.size>1)
})
const source=process.env.FALCON_STL||'work/kit.stl'
test('full-size original binary STL import under 10 seconds',{skip:!existsSync(source)},async()=>{
 const file=await openAsBlob(source);file.name='kit.stl'
 const t=performance.now(),a=await loadFiles([file]);const elapsed=(performance.now()-t)/1000
 console.log('132,791,384 byte import in '+elapsed.toFixed(2)+' s')
 assert.ok(elapsed<10);assert.equal(a.parts.length,29)
 assert.equal(a.parts.filter(m=>m.ignored).length,2)
 near(rate(a.parts,defaults).cg,rate(parts,defaults).cg,.1)
})
test('four fins on contacting shells, analytic geometry and flight stations',async()=>{
 const p=new Float32Array([...tube(20,300,18), ...move(lathe([[20,0],[0,80],[0,76],[18,0]]),0,0,300),...[0,1,2,3].flatMap(i=>[...move(fin(20,31,80,40,2),0,0,0,i*Math.PI/2)])])
 const {groupContacts}=await import('../src/import.js')
 const mesh=identify(groupContacts(split(p)))
 assert.equal(mesh.length,1)
 const m=mesh[0]
 assert.equal(m.fins,4)
 for(let [key,x] of Object.entries({r:20,bore:18,span:31,root:80,tip:40,thickness:2,noseLength:80}))near(m[key],x,x*.01)
 const r=rate(mesh,{...defaults,infill:100})
 // Independent volume moments for a tube, outer & inner cones and fin trapezoids.
 const body=Math.PI*76*300,cone=Math.PI*400*80/3,hollow=Math.PI*324*76/3
 const V=body+cone-hollow+4*3720
 const zFin=(40*20+20*(40+40/3))/60
 const moment=body*150+cone*320-hollow*319+4*3720*zFin
 near(m.centroid[2],moment/V,1)
 // CG and CP are the flight model's: the part CG above plus a parachute and a motor, checked against its own stability call.
 const st=stability(specFor(r,mesh,{...defaults,infill:100}),'F50',1,(r.cloth+5)/1000)
 near(r.margin,st.margin,1e-9)
 assert.ok(r.cg>0&&r.cg<380&&r.cp>0&&r.cp<380)
})
test('giant game mode changes flight with scale and motor, retaining the STL dimensions',()=>{
 const original=rate(parts,defaults),check=(motor,size)=>{
  const s={...defaults,motor,size},r=rate(parts,s)
  const f=simulate(r,s)
  assert.equal(original.L,r.L)
  assert.ok(f.log.at(-1).p[2]<=r.d*s.size)
  assert.ok(f.events.some(e=>e.label==='Landing'))
  return f.peak
 }
 assert.ok(original.d*66>2.4)
 assert.ok(check('F50',100)>check('F50',66))
 assert.ok(check('F50',66)>check('F20',66))
 assert.ok(check('F20',66)>check('F20',1))
})
test('flat-ground planted wrists and ankles move less than 1 cm on straight strides',async()=>{
 const {gait}=await import('../src/gait.js')
 const {Vector3,Matrix4}=await import('../src/vendor/tidewater/engine/math/index.js')
 for(const pose of ['walk','amble','gallop']){
  const solve=gait(),contacts={},run=pose==='gallop',cycle=run?.81:.52,duty=run?.184:.306
  for(let i=0;i<200;i++){
   const distance=i*.01*cycle,root=new Matrix4().makeTranslation(distance,0,0)
   const ik=solve(pose,distance,root)
   for(let front of [true,false])for(let sign of [1,-1]){
    const phase=i/100+(front?.5:0)+(sign===1?(run?.115:.5):0)
    const key=(front?'arm':'leg')+sign+'End'
    if(phase%1>duty){delete contacts[key];continue}
    const foot=new Vector3(front?.13:-.142,sign*.065,.023).applyMatrix4(ik[key]).applyMatrix4(root)
    if(!contacts[key])contacts[key]=foot
    assert.ok(foot.distanceTo(contacts[key])<.01)
    near(foot.z,.023,.01)
   }
  }
 }
})
import {walker} from '../src/walking.js'
import {hipShape} from '../src/roof.js'
import {up} from '../src/flight.js'
test('hip faces cover each footprint once, ridge caps follow the slope',()=>{
 for(const [w,d] of [[10.68,18.82],[10.8,14.4],[10.3,10.36],[21.53,18.87],[8,8]]){
  const {p,edges}=hipShape(w,d,2)
  let area=0
  for(let i=0;i<p.length;i+=9){
   const [x,y,,a,b,,c,e]=p.slice(i,i+9)
   const size=((a-x)*(e-y)-(c-x)*(b-y))/2
   assert.ok(size>0);area+=size
  }
  near(area,w*d,1e-8)
  for(const [[x,y],[a,b]] of edges.slice(0,4))near(Math.hypot(x-a,y-b),Math.min(w,d)/Math.SQRT2,1e-8)
 }
})
test('continuous walking and turning across frame rates with wall sliding',()=>{
 function move(keys,hz=60,collision=()=>true){
  const m=walker(collision),eye=[0,0,1.57];let az=0
  for(let i=0;i<hz;i++)az=m.update(eye,az,0,1/hz,k=>keys.includes(k)).az
  return [...eye.slice(0,2),az]
 }
 const d=move('w')[1]
 near(d,-move('s')[1],1e-6);near(d,move('d')[0],1e-6);near(-d,move('a')[0],1e-6)
 near(d,Math.hypot(...move('wd')),1e-6);near(d,move('w',144)[1],.01)
 const [x,y,a]=move('we');assert.ok(x>0&&y>0&&a>1.8)
 near(move('wq')[2],-a,1e-6)
 const [u,v]=move('wd',60,x=>x<.4);assert.ok(u<.4&&v>1)
})
test('suspension loads, nose and canopy tracks, damping and touchdown',()=>{
 const f=simulate(rate(parts,defaults),defaults),frames=f.log.filter(a=>a.chute)
 assert.ok(frames.length>100&&frames[0].load===0&&frames.at(-1).landed)
 assert.ok(Math.max(...frames.map(a=>a.load))>0)
 for(const a of frames){near(Math.hypot(...a.q),1,1e-3);assert.ok(a.nose&&a.hook&&a.chute.every(Number.isFinite))}
 assert.ok(Math.min(...frames.map(a=>a.chute[2]))>-.5)
 assert.ok(frames.at(-1).p[2]<.5&&frames.at(-1).speed<.1)
})
test('fast ranking run reproduces the full flight apogee, and still-air apogee rises with the motor',()=>{
 const peaks=['F15','F20','F50'].map(motor=>{
  const s={...defaults,wind:0,gust:0,motor},r=rate(parts,s),full=simulate(r,s),quick=simulate(r,s,'predict')
  near(quick.peak,full.peak,full.peak*.005);near(quick.railSpeed,full.railSpeed,.5)
  return full.peak
 })
 assert.ok(peaks[0]<peaks[1]&&peaks[1]<peaks[2])
})
test('Fly 100 returns the landing scatter and reports progress',()=>{
 const seen=[],m=monte(rate(parts,defaults),defaults,v=>seen.push(v))
 assert.equal(m.points.length,100);assert.equal(seen.at(-1),96)
 assert.ok(m.mean>300&&m.sigma>0&&m.fail<10&&m.axes.every(a=>a>0))
})
test('adapter result carries every field the field and sound read',()=>{
 const f=simulate(rate(parts,defaults),defaults)
 for(const k of ['peak','maxSpeed','maxG','events','log','apogee','railSpeed','shock','impact','failed','t','landing','open','seed'])assert.ok(k in f,k)
 for(const k of ['t','p','v','q','speed','acc','wind','temp','inflated','cut','load'])assert.ok(k in f.log[0],k)
 assert.equal(f.log[0].load,0);assert.ok(f.open>f.apogee&&f.t>f.open)
 assert.ok(f.log.every((a,i)=>!i||a.t>=f.log[i-1].t))
})
test('merged motor catalogue offers the old library with unique ids, classes and fitting mounts',()=>{
 assert.ok(motors.length>300&&new Set(motors.map(m=>m.id)).size===motors.length)
 assert.ok(motors.every(m=>/^[A-M]$/.test(m.cls)))
 assert.ok(['F50','H180','M1500','E12','K700'].every(id=>motors.some(m=>m.id===id)))
 assert.ok(motors.filter(m=>m.dia===29).length>20)
})

test('rating reports the flight model\'s own centre of gravity, pressure and margin',()=>{
 const s={...defaults,motor:'F50'},r=rate(parts,s),spec=specFor(r,parts,s),st=stability(spec,'F50',1,(r.cloth+5)/1000)
 near(r.margin,st.margin,1e-9)
 near(r.cg,spec.topZ-st.cg*1000,1e-6);near(r.cp,spec.topZ-st.cp*1000,1e-6)
 assert.ok(r.margin>0&&r.margin<4&&r.score>0)
 assert.equal(rate(parts,s).margin,r.margin) // cached, same answer
})
test('motor picker offers only motors that fit the mount, all of them when scaled or clustered',()=>{
 const s={...defaults,motor:'F50'},r=rate(parts,s),fit=motors.filter(m=>fitsMount(m,r,s))
 assert.ok(fit.length>10&&fit.length<motors.length/2)
 assert.ok(fit.every(m=>m.dia<=r.mountDia+1&&m.dia>=r.mountDia-3.5&&m.length-r.mountLength<=m.length*.5+1))
 assert.ok(fit.some(m=>m.id==='F50'))
 assert.equal(motors.filter(m=>fitsMount(m,r,{...s,size:2})).length,motors.length)
 assert.equal(motors.filter(m=>fitsMount(m,r,{...s,count:2})).length,motors.length)
})
test('ranking the fitting motors on the light path stays quick',()=>{
 const s={...defaults,motor:'F50'},base=rate(parts,s),t=performance.now()
 for(const m of motors.filter(m=>fitsMount(m,base,s))){const c={...s,motor:m.id,deploy:'Apogee'};simulate(rate(parts,c),c,'predict')}
 console.log('motor ranking '+Math.round(performance.now()-t)+' ms')
 assert.ok(performance.now()-t<3000)
})
