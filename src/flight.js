// Flight results for the game, from the six degree of freedom model in ./sim. The model works in meters with y up and
// the pad at the origin; the game world is z up with +x the way the wind blows. This file builds the model's spec and
// launch from the rated rocket, runs it, and returns the track, events and summary in the shape the field reads.
import './sim/library.js'
import {simulate as run} from './sim/simulate.js'
import {makeAtmosphere} from './sim/atmosphere.js'
import {makeWind} from './sim/wind.js'
import {flyMonkey} from './sim/monkey.js'
import {SAMPLE_STRIDE as N,SAMPLE_DT as DT,S} from './sim/sample.js'
import {specFor} from './sim/margin.js'
import {rideFit} from './ride.js'
import {atmosphere} from './physics.js'
const {min,max,sqrt,hypot,PI,round}=Math
const G=9.80665,clamp=(v,l=0,h=1)=>max(l,min(v,h))
const STEP=3 // log every third model sample, 40 Hz
export const up=([x,y,z,w])=>[2*(x*z+w*y),2*(y*z-w*x),1-2*(x*x+y*y)]
// model (x east, y up, z south) to game (x east, y north, z up)
const point=(a,o=0)=>[a[o],-a[o+2],a[o+1]]
const turn=(a,o)=>[a[o],-a[o+2],a[o+1],a[o+3]]

function launchOf(r,s){
 const ground=atmosphere(s.alt,s)
 return {
  motorId:r.motor.id,delay:s.delay,deploy:s.deploy==='Apogee'?'apogee':'ejection',motorCount:s.count,seed:s.seed>>>0,
  parachute:{diameter:r.chute/1000,cd:1.38,mass:(r.cloth+5)/1000},rail:{length:r.rail,angle:0,heading:0},
  env:{altitude:s.alt,temperature:ground.T,pressure:ground.P,humidity:s.humidity/100,windSpeed:s.wind,windFrom:1.5*PI,gustiness:s.gust/30,cloud:0,rain:0,sun:{latitude:s.lat,dayOfYear:s.day,hour:s.hour}},
  monkey:{ride:false,canopy:'parachute'}
 }
}
const LABELS={ignition:'Ignition',railExit:'Rail exit',burnout:'Burnout',apogee:'Apogee',ejection:'Ejection',deploy:'Deployment'}
const FAULTS={flutter:'Flutter limit',buckling:'Compression limit',couplerShear:'Joint separated',motorKickout:'Mount softened · motor lost',unstable:'Unstable flight',noDeploy:'No parachute',landingDamage:'Landing damage'}

// the last ridden flight, kept so a player release can re-fly only the monkey's part
let ctx=null
export function rerelease(t){
 if(!ctx)return null
 const {base,res,spec,launch,s,world,clock}=ctx
 const result={...base,events:base.events.map(e=>({...e})),log:base.log.map(a=>({...a}))}
 ride(result,res,spec,launch,s,world,clock,t)
 result.forced=t
 result.log.at(-1).landed=true
 return result
}

export function simulate(r,s,mode='flight'){
 const world=clamp(s.size||1,1,250),clock=sqrt(world),full=mode==='flight',spec=specFor(r,r.parts,s),launch=launchOf(r,s)
 const res=run(spec,launch,{world,noMonkey:true,light:!full,coarse:mode==='predict'?3:!full,stopAtApogee:mode==='predict',skipThermal:!full&&!!s.retained})
 const {summary:m,detail,failures}=res,rail=!(m.railExitSpeed>0)
 const events=[]
 for(const e of res.events){
  if(e.type==='landing')continue
  if(LABELS[e.type])events.push({t:e.t*clock,label:LABELS[e.type]})
 }
 for(const f of failures)if(FAULTS[f.type])events.push({t:f.t*clock,label:FAULTS[f.type]})
 const ejection=res.events.find(e=>e.type==='ejection'),open=ejection?ejection.t*clock:-1
 const landTime=(detail.landIdx??0)*DT*clock
 let impact=0 // fastest in the quarter second before the first touch
 for(let i=max(0,(detail.landIdx??0)-30);i<=(detail.landIdx??0);i++){const b=i*N;impact=max(impact,hypot(res.samples[b+S.vx],res.samples[b+S.vy],res.samples[b+S.vz]))}
 const rough=impact>8 // judged in model units, as the game world is a similarity scale
 impact*=clock
 const result={
  peak:m.apogee*world,maxSpeed:m.maxSpeed*clock,maxG:0,events,log:[],apogee:m.timeToApogee*clock,railSpeed:m.railExitSpeed*clock,
  shock:detail.openingShock||0,impact,failed:false,t:landTime,landing:[m.landing[0]*world,-m.landing[2]*world,0],open,seed:s.seed
 }
 const hard=failures.some(f=>f.type!=='mountSoftening'&&!(f.type==='landingDamage'&&!full))
 result.failed=hard||rough||rail||!m.apogee||(open<0&&mode!=='predict')
 if(!full)return result
 events.push({t:landTime,label:rail?'Failed to clear rail':rough?'Hard landing':'Landing'})
 events.sort((a,b)=>a.t-b.t)
 result.breakup=res.breakup
 // the track
 const wind=makeWind(launch.env,launch.seed),samples=res.samples,n=samples.length/N,rec=res.recovery,cutAt=failures.find(f=>f.type==='couplerShear')?.t??Infinity
 const log=[]
 for(let i=0;i<n;i+=STEP){
  const b=i*N,h=max(0,i-STEP),c=h*N,t=samples[b+S.t],dt=max(DT,(i-h)*DT)
  const v=point(samples,b+S.vx),p=point(samples,b+S.x),w=wind(max(samples[b+S.y],0)*world,t*clock)
  const row={t:t*clock,p:p.map(x=>x*world),v:v.map(x=>x*clock),q:turn(samples,b+S.qx),speed:hypot(...v)*clock,acc:i?hypot(samples[b+8]-samples[c+8],samples[b+9]-samples[c+9],samples[b+10]-samples[c+10])/dt/G:0,
   wind:[w[0],-w[2],w[1]],temp:s.temp,inflated:samples[b+S.chute],cut:t>=cutAt,load:0}
  if(rec&&i>=rec.i0&&(i-rec.i0)<rec.n){
   const o=(i-rec.i0)*rec.stride,d=rec.data
   row.nose=point(d,o+14).map(x=>x*world);row.hook=point(d,o+11).map(x=>x*world);row.chute=point(d,o+21).map(x=>x*world);row.load=d[o+17]
  }
  log.push(row)
 }
 result.log=log
 result.maxG=max(...log.filter(a=>a.t<=result.apogee).map(a=>a.acc))
 result.t=log.at(-1).t
 if(s.ride&&rideFit({L:r.L,d:r.d,noseLen:r.noseLen,size:s.size}).ok){
  ctx=mode==='flight'?{base:{...result,events:result.events.map(e=>({...e})),log:log.map(a=>({...a}))},res,spec,launch,s,world,clock}:null
  ride(result,res,spec,launch,s,world,clock)
 }
 log.at(-1).landed=true
 return result
}

// The monkey rides to a seeded release between burnout and the last safe opening height, then steers its own
// canopy toward the pad. The model runs in the scaled world's units here: samples and events are put into world
// meters and seconds, and the air and wind stay the real ones.
function ride(result,res,spec,launch,s,world,clock,force=null){
 const n=res.samples.length/N,iL=min(n-1,res.detail.landIdx)
 let samples=res.samples.subarray(0,(iL+1)*N),events=res.events,failures=res.failures
 if(world>1){
  const out=new Float32Array((Math.ceil(iL*DT*clock/DT)+1)*N)
  for(let k=0;k*N<out.length;k++){
   const f=k*DT/clock/DT,i=min(iL-1,Math.floor(f)),u=f-i,a=i*N,b=a+N,o=k*N
   out[o]=k*DT
   for(let j=1;j<=3;j++)out[o+j]=(samples[a+j]+(samples[b+j]-samples[a+j])*u)*world
   for(let j=4;j<=7;j++)out[o+j]=samples[u<.5?a+j:b+j]
   for(let j=8;j<=10;j++)out[o+j]=(samples[a+j]+(samples[b+j]-samples[a+j])*u)*clock
   for(let j=11;j<=13;j++)out[o+j]=(samples[a+j]+(samples[b+j]-samples[a+j])*u)/clock
  }
  samples=out
  events=events.map(e=>({...e,t:e.t*clock}));failures=failures.map(f=>({...f,t:f.t*clock}))
 }
 const env=launch.env,flown=flyMonkey({samples,events,failures,spec:{...spec,length:spec.length*world,refRadius:spec.refRadius*world},plan:{ride:true,canopy:'parachute'},wind:makeWind(env,launch.seed),atm:makeAtmosphere(env),seed:launch.seed,forceRelease:force})
 if(!flown)return
 result.release=flown.tRelease;result.releaseReason=flown.reason;result.releaseHeight=flown.releaseHeight;result.safeMin=flown.safeMin
 if(flown.reason!=='ground')result.events.push({t:flown.tRelease,label:'Monkey release'});result.events.sort((a,b)=>a.t-b.t)
 const log=result.log,m=flown.samples,count=m.length/7,end=flown.tLanding
 // the rocket may land before the monkey does: hold it on the ground until the monkey is down
 const last=log.at(-1)
 for(let t=last.t+.1;t<end+.05;t+=.1)log.push({...last,t,v:[0,0,0],speed:0,acc:0,load:0})
 for(const a of log){
  const k=min(count-1,round(a.t/DT)),o=k*7
  a.monkey=[m[o],-m[o+2],m[o+1]]
 }
 result.t=log.at(-1).t
}

// 100 flights over the per-flight scatter, ellipse of landings at 90 percent
export function monte(r,s,progress){
 const rows=[]
 for(let i=0;i<100;i++){rows.push(simulate(r,{...s,seed:s.seed+7919*i},'batch'));if(i%5===0)progress(i+1)}
 const avg=fn=>rows.reduce((z,a)=>z+fn(a),0)/100,x=avg(a=>a.landing[0]),y=avg(a=>a.landing[1]),mean=avg(a=>a.peak)
 const xx=avg(a=>(a.landing[0]-x)**2),yy=avg(a=>(a.landing[1]-y)**2),xy=avg(a=>(a.landing[0]-x)*(a.landing[1]-y)),d=hypot(xx-yy,2*xy)
 return {mean,sigma:sqrt(avg(a=>(a.peak-mean)**2)),fail:rows.filter(a=>a.failed).length,x,y,axes:[1,-1].map(k=>2.448*sqrt(max(0,(xx+yy+k*d)/2))),angle:.5*Math.atan2(2*xy,xx-yy),points:rows.map(a=>a.landing)}
}
