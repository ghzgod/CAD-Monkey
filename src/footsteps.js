// Monkey footsteps. Contacts come from the gait phase the animation itself runs on (Monkey._loco.phase, phase 0 = left hind
// touchdown), so a paw sounds when it lands, not on a timer. Four contacts per cycle, spaced as the walk and gallop place them.
import {paved} from './yard_geo.js'
import {step} from './audio.js'
const {hypot,min,max}=Math
// fraction of the cycle at which LH, LF, RH, RF touch down: diagonal-sequence walk and amble, transverse gallop
const WALK=[0,.25,.5,.75],GALLOP=[0,.08,.5,.58]
const SOLAR={x0:22.7,x1:33.3,y0:9.1,y1:16.9}
export function surfaceOf(b){
 if(b.on==='plate')return 'metal'
 if(b.on==='roof')return 'wood'
 if(b.on==='crown')return 'grass'
 if(b.on==='solid')return b.x>SOLAR.x0&&b.x<SOLAR.x1&&b.y>SOLAR.y0&&b.y<SOLAR.y1?'metal':'wood'
 return paved(b.x,b.y)<0?'concrete':'grass'
}
// a 3 kg animal: light. Base loudness per surface, before distance.
const LOUD={grass:.22,concrete:.3,wood:.3,metal:.26}
// stride per cycle (m) of the walk, amble and gallop clips, the same numbers Monkey.js advances its phase by
const STRIDE=v=>v<1.1?.4153:v<2.9?.6002:.962
export function footsteps(log){
 let prev=-1,state='ground',px=NaN,py=NaN,own=0,vel=0
 return function update({body,loco:model,cam,right,silent,dt=.016}){
  const out=[]
  // with no animated model (software rendering, or before it loads) the same phase is advanced from the distance he covers
  let loco=model
  if(!loco&&body){
   const moved=Number.isFinite(px)?hypot(body.x-px,body.y-py):0
   vel+=(moved/Math.max(.004,dt)-vel)*.25;own=(own+moved/STRIDE(vel))%1
   loco={phase:own,v:vel,on:true}
  }
  if(body){px=body.x;py=body.y}
  if(!body||silent||body.state==='ride'){prev=-1;state=body?.state||'ground';return out}
  const d=hypot(body.x-cam[0],body.y-cam[1],(body.z||0)-cam[2])
  if(d>45){prev=loco?loco.phase:-1;state=body.state;return out}
  const att=1/(1+d*.32)**1.3
  const pan=max(-.8,min(.8,((body.x-cam[0])*right[0]+(body.y-cam[1])*right[1])/max(1,d)))
  const kind=surfaceOf(body),v=loco?loco.v:0
  const fire=(k,g,label)=>{step(k,g*att,pan);out.push([label,k,+(g*att).toFixed(3)])}
  // takeoff and landing, from the body's own state change
  if(state==='ground'&&body.state==='air'&&body.vz>.5)fire('scuff',.2,'takeoff')
  if(state==='air'&&body.state==='ground'){
   const imp=body.impact||0
   fire('thump',min(.45,.05+imp*.045),'land')
   fire(kind,LOUD[kind]*min(1.4,.6+imp*.12),'land-paw')
  }
  state=body.state
  if(body.state==='ground'&&loco&&loco.on&&v>.2){
   const ph=loco.phase,offs=v>2.5?GALLOP:WALK
   if(prev>=0){
    for(let i=0;i<4;i++){
     const o=offs[i],hit=prev<=ph?(o>prev&&o<=ph):(o>prev||o<=ph)
     if(hit){
      // a hand (front paw) lands a touch softer than a hind foot; faster gaits hit harder
      const front=i===1||i===3,g=LOUD[kind]*(front?.8:1)*(.7+min(.6,v*.12))
      fire(kind,g,(front?'hand':'foot')+(i<2?'L':'R'))
     }
    }
   }
   prev=ph
  }else prev=-1
  if(log&&out.length)for(const e of out)log.push([+performance.now().toFixed(0),+body.x.toFixed(2),+body.y.toFixed(2),...e])
  return out
 }
}
