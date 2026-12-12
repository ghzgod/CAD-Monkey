import {Matrix4,Quaternion,Vector3 as V} from './vendor/tidewater/engine/math/index.js'
import {T,S,R,rx,ry,align,block,rod,ball,assembly} from './renderer.js'
import {tube,lathe} from './shapes.js'
import {site,yard} from './yard.js'
import {createPet} from './pet.js'
const {sin,cos,hypot,PI,min,max,atan2}=Math
const TAU=2*PI
export const plus=(a,b,k=1)=>a.map((v,i)=>v+b[i]*k)
export const minus=(a,b)=>plus(a,b,-1)
export const lerp=(a,b,t)=>plus(a,minus(b,a),t)
export const clamp=(a,b=0,c=1)=>max(b,min(c,a))
const lowBall=lathe(Array.from({length:8},(_,j)=>[sin(PI*j/7),-cos(PI*j/7)]),10)
const disc=tube(1,1,0,44)
const jet=lathe([[.005,0],[.5,.67],[1,1],[0,1]],18)
const ring=tube(.7,.018,.675,64)
const fabric=[[],[]]
for(let j=0;j<64;j++)for(let i=0;i<9;i++){
 const v=(i,j)=>{
  const t=i*.172+.023,a=j*TAU/64,b=sin(t)*(.48-.018*cos(a*12)),h=cos(t)*.32
  return [b*cos(a),b*sin(a),h]
 }
 fabric[Math.floor(j/4)%2].push(...v(i,j),...v(i+1,j),...v(i+1,j+1),...v(i,j),...v(i+1,j+1),...v(i,j+1))
}
const unitOrUp=v=>hypot(...v)<.00001?[0,0,1]:v.map(x=>x/hypot(...v))
function orientation(axis){
 const v=new V(...axis).normalize()
 return new Matrix4().makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(new V(0,0,1),v))
}
export function platform(r,s){
 const k=s.size||1,stand=max(1,r.d*k*2.7)
 return {k,stand,offset:.335*stand+r.overhang*k*.001,burn:r.motor.burn*k**.34}
}
export function outdoors(state){
 const siteObjects=site()
 const pet=createPet()
 let touchAt=-1,touchBase=null,monkey=[-.6,0,0],previous=0
 const {s,model,r}=state
 const scene=function({eye,dir,pad,origin,time,phase,a,f,t,settle=0,walking,quick=false,place,elapsed,cam,valid}){
  let list=eye[2]<140?siteObjects(eye,origin,dir,quick):[]
  const o=minus(pad,origin),root=T(...o)
  const draw=(p,matrix,color,kind=0,alpha=1)=>list.push({p,matrix,color,kind,alpha})
  const line=(u,v,d,c,kind=0)=>draw(rod,align(u,v,d),c,kind)
  const add=(p,matrix,c,k=0)=>draw(p,root.clone().multiply(matrix),c,k)
  const padLine=(u,v,d,c)=>line(plus(o,u,stand),plus(o,v,stand),d*stand,c)
  const silver='#bcc0bf',black='#24282c',orange='#fc5a1d'
  const dist=hypot(...minus(pad,eye)),counting=phase==='count',flying=phase==='flight'||phase==='landed'
  const frameTime=clamp(time-previous,0,.2);previous=time
  const {k,stand,offset:padHeight,burn}=platform(r,s)
  if(dist<54*k){
   root.multiply(S(stand))
   for(let j=0;j<3;j++){
    const a=TAU*j/3+.21,pt=[cos(a)*.37,sin(a)*.37,.03]
    padLine([0,0,.215],pt,.018,black)
    add(rod,T(...pt).multiply(S(.036,.036,.035)),orange)
    padLine([0,0,.08],[pt[0]*.63,pt[1]*.63,.092],.008,silver)
   }
   add(rod,T(0,0,.07).multiply(S(.041,.041,.19)),black)
   add(rod,T(0,0,.16).multiply(S(.07,.07,.07)),orange)
   add(disc,T(0,0,.254).multiply(S(.15,.15,.006)),silver)
   add(disc,T(0,0,.261).multiply(S(.058,.058,.001)),'#756b61')
   padLine([r.d*k/(2*stand)+.006,0,.16],[r.d*k/(2*stand)+.006,0,r.rail*k/stand+.28],r.motor.dia>29?.007:.0036,silver)
   padLine([.005,0,.24],[.005,0,.323],.005,black)
   const points=[[-.84,-1,.014],[-.81,-.6,.019],[-.43,-.31,.014],[-.24,-.13,.027],[-.12,0,.21],[-.04,0,.3],[0,0,padHeight/stand]]
   for(let i=1;i<points.length;i++)padLine(points[i-1],points[i],.004,orange)
   if(counting){
    const u=clamp(elapsed/3)*5.99,j=Math.floor(u),pos=lerp(points[j],points[j+1],u-j)
    add(ball,T(...pos).multiply(S(.014)), '#fff59a',3)
    for(let i=0;i<7;i++)add(lowBall,T(pos[0]+sin(i*765+time*73)*.033,pos[1]-.02,pos[2]+cos(i*965+time*36)*.032).multiply(S(.003)),orange,3)
   }
  }
  if(walking)draw(ring,T(...minus(place,origin)),valid?'#ff8b38':'#bf2a1c',3)
  let centre=plus(o,a.p);centre[2]+=padHeight
  const Q=new Matrix4().makeRotationFromQuaternion(new Quaternion(...a.q).normalize())

  if(phase==='landed'){
   const fall=clamp(settle*2.7),ease=fall*fall*(3-2*fall)
   centre[2]=o[2]+max(.03,r.finSpan*k)+max(0,padHeight-max(.03,r.finSpan*k))*(1-ease)
   const from=new Quaternion(...a.q).normalize()
   Q.makeRotationFromQuaternion(from.slerp(new Quaternion().setFromAxisAngle(new V(0,1,0),PI*.49),ease))
  }
  const base=T(...centre).multiply(Q)
  const distance=hypot(...minus(plus(pad,a.p),eye))
  let detached=a.nose&&plus(plus(o,a.nose),[0,0,padHeight])
  if(detached&&settle)detached=lerp(detached,plus(centre,[.72*r.L*k,.27*r.L*k,0]),settle)
  if(quick&&distance>8*k){
   draw(rod,base.clone().multiply(S(r.d*k/2,r.d*k/2,r.L*k)), '#eeeef0')
  }else if(distance<155*k||cam===0){
   const modelView=assembly(model,s,r,{layout:'Flight',nose:detached,noseAxis:a.nose&&minus(a.nose,a.chute)},base.clone().multiply(S(.001*k)))
   if(phase==='landed'&&f.impact>8){
    for(let l of modelView)if(model.parts[l.part]?.role==='Fin'){
     const angle=l.part*2.4;l.matrix.premultiply(T(cos(angle)*.23*k,sin(angle)*.26*k,.018))
    }
   }
   if(phase==='landed'&&f.impact>8){
    for(let i=0;i<39;i++){
     const angle=i*2.3999,radius=.087+.51*(sin(i*7)+1)*.5
     draw(lowBall,T(centre[0]+radius*cos(angle),centre[1]+radius*sin(angle),o[2]+.004).multiply(S(.012+.02*(i%3),.028,.017)),'#553b25')
    }
    for(const piece of modelView)if(model.parts[piece.part]?.role==='Body tube'){
     const angle=piece.part*2.11
     piece.matrix.premultiply(T(.13*k*cos(angle),.07*k*sin(angle),-.01))
    }
   }
   list.push(...modelView)
   if(flying&&t<burn){
    for(let i=0;i<s.count;i++){
     const alpha=TAU*i/s.count,d=k*r.motor.dia/1000,b=s.count===1?0:d*(s.count===2?.51:.59),len=(5+sin(t*125))*d
     const m=base.clone().multiply(T(b*cos(alpha),b*sin(alpha),-k*r.overhang/1000))
     draw(jet,m.clone().multiply(T(0,0,-len)).multiply(S(.4*d,.4*d,len)),'#ff912a',3)
     draw(jet,m.clone().multiply(T(0,0,-len*.68)).multiply(S(.32*d,.32*d,len*.68)),'#fffdd1',3)
     for(let j=0;j<13;j++){
      const u=(t*28+j*.357)%1,w=.13*d*u
      draw(lowBall,m.clone().multiply(T(w*cos(j*32.),w*sin(j*27.),-len*(.48+u*.88))).multiply(S(d*(.14-.087*u))),j%2?'#ffbf57':'#fff4cf',3,.77*(1-u))
     }
    }
   }
  }
  // the delay grain keeps smoking after burnout until the ejection charge: that is most of the visible trail
  const smokeEnd=f&&f.open>=0?f.open:burn+5
  if(flying&&t<smokeEnd+8){
   // a black-powder motor lays a thick white trail: puffs sampled along the flown path so they overlap into one column,
   // each growing and drifting with the wind as it ages, and a billow that rolls out over the grass at ignition
   const life=8,at=(h,age)=>{const p=plus(plus(o,h.p),h.wind,age);p[2]+=max(.23*stand,.20*stand+age*.14);return p}
   let n=0
   let last=1;while(last<f.log.length&&f.log[last-1].t<min(t,smokeEnd))last++
   for(let j=last-1;j>=1&&n<300;j--){ // newest first, so the cap thins the oldest smoke, never the column at the rocket
    const h0=f.log[j-1],h1=f.log[j],a0=t-h0.t
    if(a0>life)continue
    const d=hypot(h1.p[0]-h0.p[0],h1.p[1]-h0.p[1],h1.p[2]-h0.p[2])
    const r0=.06*k+a0*.3*Math.sqrt(k),steps=min(16,max(1,Math.ceil(d/max(.06*k,r0*.75))))
    for(let i=0;i<steps&&n<300;i++,n++){
     const u=i/steps,tt=h0.t+(h1.t-h0.t)*u
     if(tt>min(t,smokeEnd))break
     const age=t-tt,thin=tt>burn?.6:1,radius=(.06*k+age*.3*Math.sqrt(k))*thin,q=lerp(at(h0,age),at(h1,age),u)
     const wob=sin(tt*53.1)*cos(tt*17.3)*radius*.12
     draw(lowBall,T(q[0]+wob,q[1]-wob,q[2]).multiply(S(radius,radius,radius*1.25)),age<.4?'#f6f1ea':'#e8e5e0',5,.5*thin*(1-age/life)*min(1,age*6+.3))
    }
   }
   if(t<min(burn,1.2)+life){
    const g=min(t,1.2)
    for(let i=0;i<14;i++){
     const ang=i*2.399,age=t-(i%7)*.08,spread=min(1,age/1.5)
     if(age<0)continue
     const dist=(.25+.9*spread)*k*(.6+.4*sin(i*1.7)**2),radius=(.12+.35*spread)*Math.sqrt(k)
     const p=plus(plus(o,[cos(ang)*dist,sin(ang)*dist,radius*.55+.05*age]),f.log[0]?.wind||[0,0,0],age*.4)
     draw(lowBall,T(...p).multiply(S(radius,radius,radius*.7)),'#ebe8e3',5,.5*min(1,g*4)*max(0,1-age/life))
    }
   }
  }
  if(flying&&f.open>=0&&t>=f.open&&t<f.open+2){
   const age=t-f.open;draw(lowBall,T(...centre).multiply(S((.038+.068*age)*k)),'#eedfcd',5,.32*(1-age*.5))
  }
  function canopy(p,q,D,inflate,col,flatten=1,upAxis){
   const axis=upAxis||minus(p,q),rot=hypot(...axis)>.0001?orientation(axis):R(0)
   const lift=T(...p).multiply(rot)
   for(let i=0;i<2;i++)draw(fabric[i],lift.clone().multiply(S(D*inflate,D*inflate,D*(.22+.78*inflate)*flatten)),i?'#fff5d8':col)
   for(let i=0;i<12;i++){
    const u=TAU*i/12
    const tip=new V(.466*D*inflate*cos(u),.466*D*inflate*sin(u),.008*D*flatten).applyMatrix4(lift)
    line(q,tip.toArray(),max(.0014,D*.003),'#e1d7bc')
   }
  }
  if(a.chute){
   const hook=new V(0,0,clamp(r.L-r.noseLen*.001,.51*r.L,.97*r.L)*k).applyMatrix4(base).toArray()
   let top=plus(plus(o,a.chute),[0,0,padHeight])
   const D=r.chute*.001*k
   const dir=minus(top,hook)
   const axis=unitOrUp(dir)
   let junction=plus(top,axis,-min(.72*D,.57*hypot(...dir)))
   if(settle){
    const landing=plus(centre,[r.L*k+D,.55*D,0])
    landing[2]=o[2]+.025
    junction=lerp(junction,landing,settle)
    top=lerp(top,plus(landing,[0,0,.018]),settle)
   }
   if(!a.cut)line(hook,junction,.0028*k,black)
   line(detached,plus(top,axis,-min(.21*D,.21*hypot(...dir))),.0019*k,black)
   canopy(top,junction,D,max(.055,a.inflated),orange,1-.94*settle)
  }
  // the capuchin lives in pet.js ( where he is, what he does, the helmet ); this draws the canopy and hands over the frame
  const fp=s.ride&&a.monkey?[...a.monkey]:null
  const down=!!fp&&(fp[2]<=.06||phase==='landed')
  if(fp&&down&&touchAt<0){touchAt=time;touchBase=[...fp];touchBase[2]=0}
  if(!fp||!down){touchAt=-1;touchBase=null}
  if(fp){
   const base=plus(o,down?touchBase:fp),hand=plus(base,[0,0,.76]),D=1.55,born=t-f.release-1.5
   if(!down){
    // the canopy opens 1.5 s after release, as the capuchin's own clips expect
    if(born>=0)canopy(plus(hand,[0,0,.82]),hand,D,clamp(born*2,.1,1),'#138aca',1,[0,0,1])
   }else{
    // touchdown: the rope lets go, the dome sags and settles flat on the grass beside him over 1.5 s
    const u=clamp((time-touchAt)/1.5),e=u*u*(3-2*u)
    const drape=plus(base,[cos(1.9)*.8*D,sin(1.9)*.8*D,.03])
    canopy(lerp(plus(hand,[0,0,.82]),drape,e),lerp(hand,plus(base,[0,0,.05]),e),D,1,'#138aca',1-.94*e,[0,0,1])
   }
  }
  const monkeyState=pet.frame({dt:frameTime,time,phase,ride:!!s.ride,flying,counting,pad,stand,padHeight,
   nose:plus(plus(pad,a.p),[0,0,padHeight+r.L*k]),q:a.q,rocketPos:plus(plus(pad,a.p),[0,0,padHeight]),length:r.L*k,radius:r.d*k/2,
   landing:f&&f.landing?plus(pad,f.landing):null,afterApogee:flying&&f&&t>f.apogee,t,release:f?.release??-1,flightPos:fp,down})
  monkey=minus(monkeyState.pos,pad)
  return {list,pose:monkeyState.pose,monkey,monkeyState,
   // what the field reads: hold the countdown until he grips, the text to show, the player's steering under the canopy, and his own events
   monkeyReady:!s.ride||pet.gripped,monkeyStatus:pet.status,monkeyAct:pet.act,steer:pet.steer,petEvents:pet.consumeEvents(),
   fuse:counting?clamp(elapsed/3):0,puff:flying&&f.open>=0&&t>=f.open&&t<f.open+2?.038+.068*(t-f.open):0}
 }
 scene.trees=siteObjects.trees
 scene.pet=pet
 return scene
}
