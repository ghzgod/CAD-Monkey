import {Matrix4,Quaternion,Vector3 as V} from './vendor/tidewater/engine/math/index.js'
import {T,S,R,rx,ry,align,block,rod,ball,assembly} from './renderer.js'
import {tube,lathe,loft} from './shapes.js'
import {site,yard} from './yard.js'
import {stillYard} from './yard_still.js'
import {createPet} from './pet.js'
import {harness} from './tw/monkey/harness.js'
import {rideFit,shoulderOf} from './ride.js'
const {sin,cos,hypot,PI,min,max,atan2,abs,sign,sqrt}=Math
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
const thin=tube(1,1,0,8)
// hand-held launch controller shell: a rounded box 0.16 x 0.09 x 0.05 m, squircle plan, rounded top and bottom edges
const ctlBody=(()=>{
 const H=.05,e=.011,A=.08,B=.045,hs=[]
 for(let i=0;i<=6;i++){const th=i*PI/12;hs.push([e*(1-cos(th)),e*(1-sin(th))])}
 for(let i=6;i>=0;i--){const th=i*PI/12;hs.push([H-e*(1-cos(th)),e*(1-sin(th))])}
 return loft(hs.map(([z,g])=>Array.from({length:64},(_,j)=>{const a=TAU*j/64,c=cos(a),s=sin(a);return [(A-g)*sign(c)*sqrt(abs(c)),(B-g)*sign(s)*sqrt(abs(s)),z]})),50)
})()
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
 const yardList=stillYard(siteObjects,T)
 const pet=createPet()
 let touchAt=-1,touchBase=null,monkey=[-.6,0,0],previous=0
 const {s,model}=state
 const scene=function({eye,dir,pad,origin,time,phase,a,f,t,settle=0,walking,quick=false,place,elapsed,cam,valid}){
  const r=state.r // read each frame so a motor change in the field shows at once
  let list=eye[2]<140?yardList(eye,origin,dir,quick):[]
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
  }
  if(dist<54*k){
   // launch controller, twin lead and clipped igniter, in true meters (the pad scale 'stand' only moves where the lead meets the pad)
   const gz=o[2],ctl=pet.controller({pad,stand}),cx=ctl[0]-pad[0],cy=ctl[1]-pad[1],ch=hypot(cx,cy)||1
   const ux=cx/ch,uy=cy/ch,wx=-uy,wy=ux
   const pt=(a,b,z)=>[o[0]+ux*a+wx*b,o[1]+uy*a+wy*b,z]
   const Cm=T(o[0]+cx,o[1]+cy,gz).multiply(R(atan2(-uy,-ux)))
   const part=(p,m,c,kind=0,al=1)=>draw(p,Cm.clone().multiply(m),c,kind,al)
   const lit=counting,hot='#ffd45a'
   part(ctlBody,S(1),'#2b2f35')
   part(rod,T(-.012,0,.0486).multiply(S(.0215,.0215,.0034)),'#14161a')
   part(ball,T(-.012,0,.0498).multiply(S(.0165,.0165,.0112)),'#d11f1a')
   part(rod,T(.045,0,.0494).multiply(S(.0082,.0082,.0022)),'#14161a')
   part(ball,T(.045,0,.0504).multiply(S(.0056,.0056,.0038)),lit?hot:'#5b1a12',lit?3:0)
   if(lit)part(ball,T(.045,0,.0516).multiply(S(.017,.017,.009)),'#ffb02e',3,.2)
   part(rod,T(-.056,0,.0489).multiply(S(.0108,.0108,.0027)),'#a4aaad')
   part(rod,T(-.056,0,.0508).multiply(S(.0072,.0072,.0012)),'#25282b')
   const keyZ=counting||flying?0:.014
   part(thin,align([-.056,0,.042+keyZ],[-.056,0,.0545+keyZ],.0017),'#c4c9cc')
   part(rod,T(-.056,0,.0545+keyZ).multiply(S(.0066,.0092,.0022)),'#d0a93c')
   part(rod,T(-.056,.0035,.0568+keyZ).multiply(S(.0022,.0022,.0012)),'#2b2f35')
   part(thin,align([-.072,-.036,.0502],[-.072,.036,.0502],.0007),'#0d0f11')
   for(const y of [-.031,.031])part(rod,T(-.0655,y,.0497).multiply(S(.0032,.0032,.0008)),'#9ca2a5')
   part(rod,align([.074,0,.024],[.1,0,.024],.0052),'#17191c')
   // twin lead: two thin insulated conductors, red and black, lying in slow curves on the grass
   const D=ch-.1-.42*stand,E=[cx-ux*.1,cy-uy*.1],Sp=[ux*.42*stand,uy*.42*stand],amp=clamp(.2*D,0,.4),N=44
   const mid=[],tan=[]
   for(let i=0;i<=N;i++){
    const s=i/N,lat=amp*sin(PI*s)*(.6*sin(TAU*s*1.4+.7)+.4*sin(TAU*s*.5+2.1))
    mid.push([E[0]+(Sp[0]-E[0])*s+wx*lat,E[1]+(Sp[1]-E[1])*s+wy*lat,gz+.0036+.0214*max(0,1-s*10)**2])
   }
   const nrm=i=>{const a=mid[max(0,i-1)],b=mid[min(N,i+1)],l=hypot(b[0]-a[0],b[1]-a[1])||1;return [-(b[1]-a[1])/l,(b[0]-a[0])/l]}
   const n0=nrm(N),s0=Math.sign(n0[0]*wx+n0[1]*wy)||1
   const wirePts=(c,off=.0013)=>mid.map((m,i)=>{const n=nrm(i);return [o[0]+m[0]+n[0]*off*c*s0,o[1]+m[1]+n[1]*off*c*s0,m[2]]})
   const strand=(pts,rad,col)=>{for(let i=1;i<pts.length;i++)draw(thin,align(pts[i-1],pts[i],rad),col);for(let i=1;i<pts.length-1;i++)draw(ball,T(...pts[i]).multiply(S(rad)),col)}
   const bez=(p,q,r,n)=>Array.from({length:n+1},(_,i)=>{const u=i/n;return p.map((_,j)=>(1-u)*(1-u)*p[j]+2*u*(1-u)*q[j]+u*u*r[j])})
   const unit=v=>{const l=hypot(...v)||1;return v.map(x=>x/l)}
   const zn=o[2]+padHeight-k*r.overhang/1000,rn=max(.0035,k*r.motor.dia*.00026)
   const since=flying?max(0,t):0,e=flying?1-Math.exp(-since*7):0
   for(const c of [1,-1]){
    const col=c>0?'#b3261e':'#1c1d1f',clipCol=c>0?'#c42a22':'#1b1c1e',lead=wirePts(c)
    strand(lead,.0011,col)
    // micro alligator clip gripping one igniter lead
    let jaw=pt(0,c*.04,zn-.016)
    const ax0=unit([ux*.7+wx*c*.25,uy*.7+wy*c*.25,-.25]),back0=plus(jaw,ax0,.027)
    const sw=flying?.02*sin(since*8.5+c)*Math.exp(-since*.9):0
    const back=plus(back0,[wx*c*sw,wy*c*sw,0]),ax=unit(plus(ax0,[0,0,1.6],e)),jawP=plus(back,ax,-.027)
    draw(thin,align(plus(jawP,ax,-.002),plus(jawP,ax,.009),.0026),'#b9bdbf')
    draw(thin,align(plus(jawP,ax,.0085),plus(jawP,ax,.0215),.0037),clipCol)
    draw(thin,align(plus(jawP,ax,.0215),back,.0024),clipCol)
    const endP=lead[N],mp=lerp(back,endP,.5),dip=bez(back,[mp[0],mp[1],max(gz+.012,mp[2]*.5-.02)],endP,16)
    strand(dip,.0011,col)
    if(!flying){
     // the igniter lead: out of the plug, bent outward and clipped
     const q0=[o[0],o[1],zn+.003],q1=pt(0,c*.012,zn-.004),q2=pt(0,c*.05,zn-.025)
     strand(bez(q0,[q1[0],q1[1],zn-.002],q2,10),.0005,'#aeb3b6')
    }else{
     const tip=plus(jawP,[wx*c*.006,wy*c*.006,-.004])
     draw(thin,align(jawP,tip,.0005),'#8e8a85')
    }
   }
   if(!flying){
    draw(rod,align([o[0],o[1],zn-.003],[o[0],o[1],zn+.005],rn*.8),'#e2c13a')
    draw(rod,align([o[0],o[1],zn-.0045],[o[0],o[1],zn-.003],rn*.95),'#cfae2a')
   }else if(t<.3){
    const f=1-t/.3,tip=[o[0],o[1],zn+.003]
    draw(ball,T(...tip).multiply(S(.0065*f+.001)),'#fffbea',3)
    draw(ball,T(...plus(tip,[0,0,-.004])).multiply(S(.016*f+.002)),'#ff8a2a',3,.5)
    for(let i=0;i<9;i++){
     const ag=i*2.39996,sp=1.6+(i%4)*.7,dv=unit([cos(ag)*.4,sin(ag)*.4,-1])
     const p=[tip[0]+dv[0]*sp*t,tip[1]+dv[1]*sp*t,tip[2]+dv[2]*sp*t-4.9*t*t*.5]
     draw(lowBall,T(...p).multiply(S(.0032*f+.0006)),i%2?'#ffb347':'#fff1c0',3)
    }
   }
  }
  if(walking)draw(ring,T(...minus(place,origin)),valid?'#ff8b38':'#bf2a1c',3)
  let center=plus(o,a.p);center[2]+=padHeight
  const Q=new Matrix4().makeRotationFromQuaternion(new Quaternion(...a.q).normalize())

  if(phase==='landed'){
   const fall=clamp(settle*2.7),ease=fall*fall*(3-2*fall)
   center[2]=o[2]+max(.03,r.finSpan*k)+max(0,padHeight-max(.03,r.finSpan*k))*(1-ease)
   const from=new Quaternion(...a.q).normalize()
   Q.makeRotationFromQuaternion(from.slerp(new Quaternion().setFromAxisAngle(new V(0,1,0),PI*.49),ease))
  }
  const base=T(...center).multiply(Q)
  const distance=hypot(...minus(plus(pad,a.p),eye))
  let detached=a.nose&&plus(plus(o,a.nose),[0,0,padHeight])
  if(detached&&settle)detached=lerp(detached,plus(center,[.72*r.L*k,.27*r.L*k,0]),settle)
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
     draw(lowBall,T(center[0]+radius*cos(angle),center[1]+radius*sin(angle),o[2]+.004).multiply(S(.012+.02*(i%3),.028,.017)),'#553b25')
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
   const age=t-f.open;draw(lowBall,T(...center).multiply(S((.038+.068*age)*k)),'#eedfcd',5,.32*(1-age*.5))
  }
  // q2: a second line anchor ( the monkey's two risers ): each rim line goes to the anchor on its own side
  function canopy(p,q,D,inflate,col,flatten=1,upAxis,q2){
   const axis=upAxis||minus(p,q),rot=hypot(...axis)>.0001?orientation(axis):R(0)
   const side=q2?minus(q2,q):null,mid=q2?plus(q,q2).map(v=>v/2):null
   const lift=T(...p).multiply(rot)
   for(let i=0;i<2;i++)draw(fabric[i],lift.clone().multiply(S(D*inflate,D*inflate,D*(.22+.78*inflate)*flatten)),i?'#fff5d8':col)
   for(let i=0;i<12;i++){
    const u=TAU*i/12
    const tip=new V(.466*D*inflate*cos(u),.466*D*inflate*sin(u),.008*D*flatten).applyMatrix4(lift)
    const tp=tip.toArray(),to=side&&((tp[0]-mid[0])*side[0]+(tp[1]-mid[1])*side[1]>0)?q2:q
    line(to,tp,max(.0014,D*.003),'#e1d7bc')
   }
  }
  if(a.chute){
   const hook=new V(0,0,shoulderOf(r.L,r.noseLen)*k).applyMatrix4(base).toArray()
   let top=plus(plus(o,a.chute),[0,0,padHeight])
   const D=r.chute*.001*k
   const dir=minus(top,hook)
   const axis=unitOrUp(dir)
   let junction=plus(top,axis,-min(.72*D,.57*hypot(...dir)))
   if(settle){
    const landing=plus(center,[r.L*k+D,.55*D,0])
    landing[2]=o[2]+.025
    junction=lerp(junction,landing,settle)
    top=lerp(top,plus(landing,[0,0,.018]),settle)
   }
   if(!a.cut)line(hook,junction,.0028*k,black)
   line(detached,plus(top,axis,-min(.21*D,.21*hypot(...dir))),.0019*k,black)
   canopy(top,junction,D,max(.055,a.inflated),orange,1-.94*settle)
  }
  // the capuchin lives in pet.js ( where he is, what he does, the helmet ); this draws the canopy and hands over the frame
  const rides=!!s.ride&&rideFit({L:r.L,d:r.d,noseLen:r.noseLen,size:k}).ok // too wide, thin or short: he watches from the ground
  const fp=rides&&a.monkey?[...a.monkey]:null
  const down=!!fp&&(fp[2]<=.06||phase==='landed')
  if(fp&&down&&touchAt<0){touchAt=time;touchBase=[...fp];touchBase[2]=0}
  if(!fp||!down){touchAt=-1;touchBase=null}
  if(fp){
   const base=plus(o,down?touchBase:fp),D=1.55,born=t-f.release-1.5
   // the canopy lines end on the two risers of his harness, just above his shoulders ( monkey/Pack.js reports where they are );
   // before the pack has reported, the same spot is estimated from where he hangs
   const link=(side,rel)=>harness.valid?plus(base,rel):plus(base,[side*.07,0,.9])
   const left=link(1,harness.left),right=link(-1,harness.right)
   const mid=plus(left,right).map(v=>v/2),finalTop=plus(mid,[0,0,.9])
   if(!down){
    // the canopy opens 1.5 s after release, as the capuchin's own clips expect: a small pilot chute and the canopy come out of the pack
    if(born>=0){
     const e=clamp(born/.5),ee=e*e*(3-2*e),mouth=harness.worn?plus(base,harness.mouth):plus(mid,[0,0,-.35])
     const top=lerp(plus(mouth,[0,0,.06]),finalTop,ee),inf=clamp(born*2,.1,1)
     canopy(top,left,D,inf,'#138aca',1,[0,0,1],right)
     if(born<1.1){
      // the pilot chute leads the bundle out and rides the apex until the dome has filled
      const pl=plus(top,[0,0,.2+.1*D*inf]),fade=1-clamp((born-.7)/.4)
      if(fade>0)canopy(pl,top,.2*(.6+.4*fade),1,'#fc5a1d',1,[0,0,1])
     }
    }
   }else{
    // touchdown: the rope lets go, the dome sags and settles flat on the grass beside him over 1.5 s
    const u=clamp((time-touchAt)/1.5),e=u*u*(3-2*u)
    const drape=plus(base,[cos(1.9)*.8*D,sin(1.9)*.8*D,.03]),ground=plus(base,[0,0,.05])
    canopy(lerp(finalTop,drape,e),lerp(left,plus(ground,[.05,0,0]),e),D,1,'#138aca',1-.94*e,[0,0,1],lerp(right,plus(ground,[-.05,0,0]),e))
   }
  }
  const monkeyState=pet.frame({dt:frameTime,time,phase,ride:rides,flying,counting,pad,stand,padHeight,
   nose:plus(plus(pad,a.p),[0,0,padHeight+r.L*k]),q:a.q,rocketPos:plus(plus(pad,a.p),[0,0,padHeight]),length:r.L*k,radius:r.d*k/2,shoulder:shoulderOf(r.L,r.noseLen)*k,
   landing:f&&f.landing?plus(pad,f.landing):null,afterApogee:flying&&f&&t>f.apogee,t,release:f?.release??-1,flightPos:fp,down})
  monkey=minus(monkeyState.pos,pad)
  return {list,pose:monkeyState.pose,monkey,monkeyState,
   // what the field reads: hold the countdown until he grips, the text to show, the player's steering under the canopy, and his own events
   monkeyReady:!rides||pet.gripped,monkeyStatus:pet.status,monkeyAct:pet.act,steer:pet.steer,petEvents:pet.consumeEvents(),
   fuse:counting?clamp(elapsed/3):0,puff:flying&&f.open>=0&&t>=f.open&&t<f.open+2?.038+.068*(t-f.open):0}
 }
 scene.trees=siteObjects.trees
 scene.pet=pet
 return scene
}
