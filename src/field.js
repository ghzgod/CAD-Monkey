import {walker} from './walking.js'
import {$,btn,ib,I,slider,toggle,select,num,toast,esc,buildTag} from './ui.js'
import {unlock,play,silence,ambient,whistle,tick as beep,nature,natureLevels} from './audio.js'
import {footsteps} from './footsteps.js'
import {platform,outdoors,plus,minus,lerp,clamp} from './outdoors.js'
import {yard,clear,blocked,trees,solids,roofAt,orchardAt} from './yard.js'
import {up} from './flight.js'
import {rideFit} from './ride.js'
import {liveWeather} from './liveWeather.js'
import {Vector3} from './vendor/tidewater/engine/math/index.js'
import {attachField} from './tw/surface.js'
import './field.css'
const {cos,sin,atan2,PI,min,max,hypot,abs}=Math
const cams=['Ground','Free','Monkey first person','Monkey third person','Chase','Onboard']
const GROUND=0,FREE=1,EYES=2,MONKEY=3,CHASE=4,ONBOARD=5
const monkeyHint='WASD move · Shift run · Space jump · F grab · E use · C camera'
const touchHints=['Drag to look · Pads to walk','Stick fly · Up · Down · Fast · Drag to look','Stick move · Run · Jump · Grab · Use','Stick move · Run · Jump · Grab · Use','Drag to orbit','']
const hints=['WASD move · Q/E turn · Drag to look · T turn around','WASD fly · Space/Ctrl up/down · Shift fast · Drag to look',monkeyHint,monkeyHint,'Drag to orbit · Scroll to zoom','Scroll to zoom']
const rest={t:0,p:[0,0,0],v:[0,0,0],q:[0,0,0,1],speed:0,acc:0}
const norm3=v=>{const n=hypot(...v)||1;return v.map(x=>x/n)}
const turn=(a,b,k)=>a+atan2(sin(b-a),cos(b-a))*k
function sample(f,t){
 if(!f||t<=0)return rest
 const frames=f.log
 let i=0,j=frames.length-1
 while(j-i>1){let k=(i+j)>>1;if(frames[k].t<t)i=k;else j=k}
 const a=frames[i],b=frames[j],k=clamp((t-a.t)/(b.t-a.t||1)),o={...a}
 for(const key of ['p','v','q','nose','chute','monkey','hook'])if(a[key]&&b[key])o[key]=lerp(a[key],b[key],k)
 for(const key of ['inflated','load','acc','speed'])if(a[key]!=null&&b[key]!=null)o[key]=a[key]+k*(b[key]-a[key])
 const norm=hypot(...o.q)||1
 o.q=o.q.map(x=>x/norm)
 return o
}
export function createField({state,gpu,request,remember,finish,resume:rs,motors:openMotors}){
 const {s,model}=state
 let r=state.r // re-read after a motor pick, see rated()
 let touchdown=0,treeAt=0
 const stepLog=localStorage.stepLog==='1'?(window.__steps=[]):null,steps=footsteps(stepLog)
 let phase='safe',cam=0,walk=false,track=true,holding=null,conditions=false,speed=1,ready=false,ended=false,elapsed=0,clock=0,frames=0,benchmark=0
 let time=0,t=0,start=0,last=0,raf,drag,held=new Set(),pad=[...(state.pad||yard)],eye,az,pitch,zoom,place,valid=true,f=null,lastAudio=-1,flightId=0
 const viewpoints={'Front walk':[0,-18.95,0,.064],'Front doors':[0,-5,0,.018],'Driveway':[29,-9,-.85,.052],'Garage side':[22.52,8.34,-1.475,-.115,2.88],'West roof':[-19,-5,.69,-.39,10.12],'Solar arrays':[21,0,1.51,-.059,2.47],'West lawn':[-24,-7,.89,.075],'Back patio':[5.85,26.35,Math.PI,.018],'Garden arbor':[5.85,26.35,0,-.038],'The road':[-15,-37,.39,.044],'Orchard':[-36,19,1.92,-.04]}
 let pendingMonkey=null,coverAt=0
 let sizing=false,ignitionTimer=0,menu=false,possessed=false,fpState=false,petSig=null
 let lockRocket=false,lockLens=.9,fp=[0,0,2],fv=[0,0,0],faz=0,fpitch=0,mAz=0,mAzS=0,mPitch=-.22,orbitArm=1.7,arm=1.7,mFocus=null,gallop=false,lastW=0,rmb=false,prevJump=false,prevInteract=false
 let rawVz=0,eyeOff=null,eyeP=null,eyeH=.3,eyeF=.15,eyeAz=null,dip=0,dipV=0,lastVz=0,bob=0,bobAmp=0,lastPos=null,lastSpeed=0,lastMonkey=null,prevRocket=null,fpRide=false,lookAt=-1e9,freeLookAt=-1e9,yawV=0,pitchV=0,pvel=[0,0,0]
 const keys=new Set(),touches=new Map()
 let stick=[0,0],stickId=null,stickO=[0,0],pinch=null,orient=innerWidth>innerHeight
 const STICK=56
 let chase=.52,chasePitch=.24,orbitDistance=2.2,fieldOfView=.72
 const motion=walker(clear),touchKeys=new Map(),taps=new Map()
 const reduced=matchMedia('(prefers-reduced-motion: reduce)')
 let activeUntil=0
 function halt(){motion.stop();held.clear();touchKeys.clear();taps.clear();drag=null}
 const scene=outdoors(state)

 // the monkey brain and body live in outdoors.js; until it exports them these stand in with the same shape
 const fallbackPet={possess(){},input(){},view(){
  const m=lastMonkey||[-.6,0,0],pos=plus(pad,m)
  return {head:plus(pos,[0,0,.42]),forward:[sin(mAz),cos(mAz),0],yaw:PI/2-mAz,pos,activity:'idle',riding:!!s.ride}
 }}
 const pet=()=>scene.pet||fallbackPet
 const setFirstPerson=on=>{const d=surface.field?.monkey,m=d?.setFirstPerson?d:d?.monkey;if(m?.setFirstPerson)m.setFirstPerson(on);else fpState=null}
 $('main').innerHTML=`<section class="field"><canvas tabindex="0" aria-label="Launch field. Drag to look, scroll to zoom, W A S D to walk. P places the pad."></canvas>
 <div class="fieldTop"></div><div class="rocketCue" aria-hidden="true"><i></i><b></b></div><div class="weather"></div><div class="sizePanel"></div><div class="countdown" role="status"></div>
 <div class="console"></div><div class="walkUi"></div><div class="petUi"></div><div class="stickUi"><i></i><i></i></div><div class="telemetry hardware">
 <div class="bar"><small>Telemetry</small><span class="seed"></span></div>
 <div class="lcd">${['Altitude','Speed','Accel'].map((k,i)=>`<div><label>${k}</label><b id="num${i}">0.0</b><em>${['m','m/s','g'][i]}</em></div>`).join('')}</div>
 <div class="events"></div></div><div class="loading">Preparing the launch field…</div></section>`
 const canvas=$('.field canvas'),surface=attachField(gpu,canvas);surface.place(scene.trees)
 function resetEye(){
  pitch=-.047;zoom=1;fieldOfView=.853
  const d=max(2.18,r.L*s.size*1.67),h=.81+max(0,r.L*s.size-2)*.34
  // start from the usual heading, then pan around the pad a little at a time until nothing stands between the eye and the rocket
  const mid=plus(pad,[0,0,r.L*s.size*.5]),nose=plus(pad,[0,0,r.L*s.size*.95])
  const at=a=>plus(pad,[-sin(a)*d,-cos(a)*d,h])
  az=.675
  for(const k of [0,.15,-.15,.3,-.3,.45,-.45,.6,-.6,.8,-.8,1,-1]){const e=at(.675+k);if(!blocked(e,mid)&&!blocked(e,nose)){az=.675+k;break}}
  eye=at(az)
  // look straight at the rocket from the first frame: otherwise the Ground camera starts level and tilts up to it as the first frames ease in
  const {k:sc,offset:off}=platform(r,s),aim=minus(plus(pad,[0,0,off+r.L*.45*sc]),eye)
  az=atan2(aim[0],aim[1]);pitch=atan2(aim[2],hypot(aim[0],aim[1]))
 }
 resetEye()
 const wx=liveWeather({s,safe:()=>phase==='safe',applied(){ambient(s.wind);weather();remember()}})
 const wxKeys=new Set(['hour','day','lat','cloud','haze','rain','wind','gust','temp','humidity','alt','pressure'])
 function wxHtml(){return '<p>'+wx.line()+'</p>'+(wx.isLive()?'':btn('live','','Use live weather','full'))}
 function wxLine(){const e=$('.wxStatus');if(e)e.innerHTML=wxHtml()}
 wx.start()
 function audio(){
  silence()
  if(!state.muted)ambient(s.wind)
 }
 function controls(){
  if(!walk&&!possessed&&cam!==FREE)halt()
  const safe=phase==='safe',count=phase==='count',live=phase==='flight',done=phase==='landed'
  $('.field').dataset.phase=phase
  $('.field').classList.toggle('walk',walk)
  $('.field').classList.toggle('act',!walk&&(possessed||cam===FREE))
  $('.fieldTop').innerHTML=`<div class="group">${btn('back','ArrowLeft','<span>Hangar</span>','fieldBtn','aria-label="Back to hangar"')}${btn('weather','CloudSun','Conditions '+I(conditions?'ChevronDown':'ChevronRight',14),'fieldBtn')}</div>
   <div class="group centerBtns"><div class="camWrap">${btn('camera','Camera','<span class="camName">'+cams[cam]+'</span> <kbd>C</kbd>','fieldBtn','aria-haspopup="menu" aria-expanded="'+menu+'" aria-label="Camera: '+cams[cam]+'"')}${menu?`<div class="camMenu hardware" role="menu" aria-label="Camera">${cams.map((c,i)=>btn('cam|'+i,i===cam?'Check':null,c,i===cam?'active':'','role="menuitemradio" aria-checked="'+(i===cam)+'" tabindex="'+(i===cam?0:-1)+'"')).join('')}</div>`:''}</div>${cam===GROUND&&!walk?ib('track','Crosshair','Auto-track',track?'fieldBtn active':'fieldBtn'):''}${cam===FREE&&!walk&&(phase==='flight'||phase==='landed')?btn('lock','Crosshair',lockRocket?'Following rocket <kbd>L</kbd>':'Follow rocket <kbd>L</kbd>',lockRocket?'fieldBtn active':'fieldBtn','aria-pressed="'+lockRocket+'" aria-label="'+(lockRocket?'Following rocket, press to stop':'Follow rocket, keep the camera pointed at it')+'"'):''}</div>
   <div class="group">${safe&&!walk?btn('size','Expand',s.size===1?'Scale':s.size+'×','fieldBtn')+(openMotors?btn('motors','Rocket','Motor '+esc(r.motor.id),'fieldBtn','aria-label="Change motor, now '+esc(r.motor.id)+'"'):''):''}${safe?btn('walk','Move3d',walk?'Stop walking':'Walk','fieldBtn'):''}${btn('reset','RotateCcw','Reset <kbd>R</kbd>','fieldBtn','aria-keyshortcuts="R"')}${live?btn('faster',null,speed+'×','fieldBtn','title="Playback speed"'):''}</div>`
  if(!count)$('.console').innerHTML=walk?'':`<div class="hardware controller">
  <div class="bar"><small><i class="lamp ${safe?'':'lit'}"></i><span id="statusName">${safe?'Ready':live?'In flight':'Landed'}</span></small><small>${r.motor.id} · ${esc(s.filament)}</small></div>
  ${done?`<div class="group">${btn('log','BookOpen','Flight log')}${btn('new','Shuffle','New seed')}</div>`:live?`<div class="liveNote">Tracking flight</div>`:`
  <div class="switches"><div class="cage">
  <button class="fire" aria-label="Hold Launch for 3 seconds" data-a="launch" ${!ready?'disabled':''}>LAUNCH</button>
  </div><div class="holdText"><strong>Hold 3 sec</strong><small>to launch</small></div></div>
  <div class="ride">${rideRow()}</div>`}</div>`
  if(count){
   $('#statusName').textContent='Countdown'
   $('.lamp').classList.add('lit')
   $('.holdText').innerHTML='<strong>Keep holding</strong><small>Release to stop</small>'
   document.querySelectorAll('.ride input,.ride select').forEach(el=>el.disabled=true)
  }
  if(safe&&!walk)bindLaunch($('.fire'))
  $('.walkUi').innerHTML=walk?`<div class="movePad">${['q','w','e','a','s','d'].map((k,i)=>btn('step|'+k,null,['↶','W','↷','A','S','D'][i],'', 'aria-label="'+['Turn left','Forward','Turn right','Strafe left','Backward','Strafe right'][i]+'"')).join('')}</div><div class="walkControls hardware">${select('viewpoint','',['',...Object.keys(viewpoints)],'View from')}<div class="group">${ib('reverse','RotateCcw','Turn around (T)')}${btn('place','Target','Place pad','primary')}${btn('yard','','Return to yard')}</div></div>`:''
  if(walk)for(const button of document.querySelectorAll('.movePad button')){
   const key=button.dataset.a.split('|')[1]
   button.oncontextmenu=e=>e.preventDefault()
   button.onpointerdown=e=>{
    if(e.button!==0)return
    e.preventDefault();button.setPointerCapture(e.pointerId)
    touchKeys.set(e.pointerId,key);button.classList.add('pressed')
    taps.set(key,performance.now()+115)
   }
   button.onpointerup=button.onpointercancel=button.onlostpointercapture=e=>{
    touchKeys.delete(e.pointerId);button.classList.remove('pressed')
    if(e.type==='pointercancel')taps.delete(key)
   }
   button.onclick=e=>{e.stopPropagation();if(e.detail===0)taps.set(key,performance.now()+160)}
  }
  petUi();hint()
  canvas.dataset.camera=cams[cam];canvas.dataset.possessed=String(possessed)
  if(menu){fitMenu();document.querySelector('.camMenu .active,.camMenu button')?.focus({preventScroll:true})}
  $('.seed').textContent='SEED '+s.seed
  weather()
  $('.sizePanel').innerHTML=sizing&&safe?`<div class="hardware"><div class="bar"><h3>Rocket scale</h3>${ib('size','X','Close scale')}</div>
  ${slider('size',s.size,'Size',1,Math.min(250,Math.max(100,Math.ceil(2.4/r.d))),1,'×')}
  <div class="group presets">${[1,10,Math.min(250,Math.max(20,Math.ceil(2.4/r.d))),100].map((v,i)=>btn('resize|'+v,'',['STL','10×','Cabin','100×'][i])).join('')}</div>
  <div id="sizeInfo"></div><p>Above 1× the game uses a fictional scaled motor. Print checks stay at the original size.</p></div>`:''
  sizeInfo()
 }
 // the menu never reaches the footer: two columns when the list is too tall, then a scroll as the last resort
 function fitMenu(){
  const m=document.querySelector('.camMenu'),fl=$('.field')
  if(!m)return
  m.classList.remove('cols');m.style.maxHeight=''
  const room=fl.getBoundingClientRect().bottom-m.getBoundingClientRect().top-8
  if(m.scrollHeight>room)m.classList.add('cols')
  m.style.maxHeight=Math.max(80,room)+'px'
  m.style.marginLeft=''
  const r=m.getBoundingClientRect(),vw=document.documentElement.clientWidth
  if(r.right>vw-8)m.style.marginLeft=(vw-8-r.right)+'px'
  else if(r.left<8)m.style.marginLeft=(8-r.left)+'px'
 }
 // the action arc sits 12 px above the telemetry panel, measured, not assumed
 function liftArc(){
  const u=$('.petUi'),t=$('.telemetry'),f=$('.field').getBoundingClientRect()
  if(!u||!t)return
  const base=parseFloat(getComputedStyle($('.field')).getPropertyValue('--arcBase'))||10
  const r=t.getBoundingClientRect(),shown=r.height>0&&getComputedStyle(t).visibility!=='hidden'
  u.style.bottom=(shown?max(base,f.bottom-r.top+12):base)+'px'
 }
 // can he grip this rocket at its current scale: the switch is off-limits with the reason beside it when he cannot
 function rideFits(){return rideFit({L:r.L,d:r.d,noseLen:r.noseLen,size:s.size})}
 function rideRow(){const fit=rideFits();return toggle('ride',s.ride,'Monkey ride',phase!=='safe'||!fit.ok)+(fit.ok?'':`<small class="why">${fit.why}</small>`)}
 function rideNow(){return !!s.ride&&rideFits().ok}
 // holding on to the rocket: on the pad before the climb is done, or in flight until his own release
 function riding(){const p=scene.pet;return !!p&&((p.job==='board'&&p.gripped)||(p.job==='flight'&&!(f&&f.release>=0&&t>=f.release)))}
 let wasRiding=false,letting=false
 function letGo(){
  if(letting||phase!=='flight'||!f||(f.release>=0&&t>=f.release))return
  letting=true;const job=flightId,at=t
  request('release',{t:at}).then(d=>{if(d&&job===flightId&&!ended)f=d}).catch(()=>{}).finally(()=>{letting=false})
 }
 function dismount(){if(!s.ride)return;s.ride=false;remember();controls()}
 function hint(){
  let text=($('.field').classList.contains('touch')?touchHints:hints)[cam]+(cam===FREE&&(phase==='flight'||phase==='landed')?' · L '+(lockRocket?'stop following':'follow rocket'):''),el=$('.footHint')
  if(riding()&&(cam===EYES||cam===MONKEY))text=text.replace('Space jump','Space let go').replace('Jump','Let go')
  // each hint is a key chip and what it does: 'WASD move' -> [WASD] move; a single word stays plain
  if(el&&el.dataset.text!==text){el.dataset.text=text;el.innerHTML=text.split(' · ').filter(Boolean).map(h=>{const i=h.indexOf(' ');return i<0?`<span>${esc(h)}</span>`:`<span><kbd>${esc(h.slice(0,i))}</kbd>${esc(h.slice(i+1))}</span>`}).join('')}
 }
 function petUi(){
  const kind=walk?'':cam===FREE?'free':possessed?'pet':''
  if(kind===petSig)return
  petSig=kind
  const b=(k,l)=>btn('step|'+k,null,l,'pet_'+k,'aria-label="'+l+'"')
  $('.petUi').innerHTML=kind==='pet'?b('jump',riding()?'Let go':'Jump')+b('grab','Grab')+b('interact','Use')+b('run','Run'):kind==='free'?b('up','Up')+b('down','Down')+b('fast','Fast'):''
  for(const button of document.querySelectorAll('.petUi button')){
   const key=button.dataset.a.split('|')[1]
   button.oncontextmenu=e=>e.preventDefault()
   button.onpointerdown=e=>{
    if(e.button!==0)return
    e.preventDefault();e.stopPropagation();button.setPointerCapture(e.pointerId)
    touchKeys.set(e.pointerId,key);button.classList.add('pressed')
    taps.set(key,performance.now()+115)
   }
   button.onpointerup=button.onpointercancel=button.onlostpointercapture=e=>{
    touchKeys.delete(e.pointerId);button.classList.remove('pressed')
    if(e.type==='pointercancel')taps.delete(key)
   }
   button.onclick=e=>{e.stopPropagation();if(e.detail===0)taps.set(key,performance.now()+160)}
  }
 }
 function setPossessed(on){
  if(on===possessed)return
  possessed=on;prevJump=prevInteract=false;gallop=false
  try{pet().possess(on)}catch(e){console.error(e)}
  if(on){walk=false;halt()}
  controls()
 }
 function setCam(i){
  const next=((i%cams.length)+cams.length)%cams.length
  if(next===FREE&&cam!==FREE){fp=[...eye];fp[2]=max(eye[2],1.7);fv=[0,0,0];faz=az;fpitch=pitch}
  if((next===MONKEY||next===EYES)&&cam!==MONKEY&&cam!==EYES){
   const v=pet().view();mAz=mAzS=PI/2-(v.yaw??PI/2-az);mFocus=null;lastPos=null
   mPitch=next===EYES?0:-.23
  }
  if(next===EYES&&cam===MONKEY)mPitch=clamp(mPitch*.5,-1.2,1.2)
  if(next===MONKEY&&cam===EYES)mPitch=-.23
  cam=next;zoom=1;track=true;menu=false
  if(cam===GROUND)halt()
  setPossessed(cam===EYES||cam===MONKEY)
  const fpOn=cam===EYES
  if(fpOn!==fpState){fpState=fpOn;setFirstPerson(fpOn)}
 }
 const isDown=(k,now)=>keys.has(k)||[...touchKeys.values()].includes(k)||(taps.get(k)||0)>now
 const wrap=a=>atan2(sin(a),cos(a))
 // a point the camera may sit at: 0.25 m clear of roofs, outbuildings, trunks and crowns
 function camFree(p,m=.25){
  const [x,y,z]=p
  if(z<.1)return false
  for(const [dx,dy] of [[0,0],[m,0],[-m,0],[0,m],[0,-m]])if(z<roofAt(x+dx,y+dy)+m)return false
  for(const o of solids){
   if(o.tree||o.pad||z>=o.top+m)continue
   if(o.kind==='box'?x>o.x0-m&&x<o.x1+m&&y>o.y0-m&&y<o.y1+m:hypot(x-o.x,y-o.y)<o.r+m)return false
  }
  // conifers are cones (wide at the skirt, narrow at the tip); the broadleaf crowns are rounded
  for(const t of trees)if(z<t.h+m&&(t.kind==='conifer'||z>t.crownBase*.5)&&hypot(x-t.x,y-t.y)<(t.kind==='conifer'?t.crown*max(.2,1-.8*z/t.h):t.crown)+m)return false
  const o=orchardAt(x,y)
  return !(o&&z<o.block.h+m&&o.d<o.block.crown+m)
 }
 // far from the rocket the pad's controls step aside (launch card, telemetry, scale, motor, walk, hangar, conditions)
 // and come back on the way in; the 20% band keeps them from flickering at the edge. Countdown and flight keep them up
 let far=false
 function farCheck(eyeAt,rocketAt,scale){
  const reach=max(15,r.L*scale*8),d=hypot(...minus(eyeAt,rocketAt))
  const next=phase!=='count'&&phase!=='flight'&&(far?d>reach*.8:d>reach)
  if(next===far)return
  far=next;$('.field').classList.toggle('far',far);liftArc()
 }
 // keeps the monkey views behind him: a critically damped swing toward his heading, paused while the player looks
 // In the free camera the rocket is marked on screen: a ring over it when it is in view, an arrow at the edge pointing the way when it is not
 let cueText=''
 function rocketCue(aim,fov,aspect){
  const el=$('.rocketCue')
  if(!el)return
  if(!aim){if(!el.hidden)el.hidden=true;return}
  const cp=cos(fpitch),fw=[sin(faz)*cp,cos(faz)*cp,sin(fpitch)],rg=[cos(faz),-sin(faz),0]
  const upv=[rg[1]*fw[2]-rg[2]*fw[1],rg[2]*fw[0]-rg[0]*fw[2],rg[0]*fw[1]-rg[1]*fw[0]]
  const d=minus(aim,fp),dot=v=>d[0]*v[0]+d[1]*v[1]+d[2]*v[2]
  const x=dot(rg),y=dot(upv),z=dot(fw),tv=Math.tan(fov/2),th=tv*aspect
  const W=el.parentElement.clientWidth,H=el.parentElement.clientHeight
  const inView=z>0&&abs(x/(z*th))<.9&&abs(y/(z*tv))<.86
  let px,py,ang=0
  if(inView){px=W/2*(1+x/(z*th));py=H/2*(1-y/(z*tv))}
  else{
   // behind you counts as whichever side is nearer, so the arrow never points at the middle of the screen
   ang=atan2(-y,z>0?x:x||1e-3)
   const m=56,rx=W/2-m,ry=H/2-m,c=cos(ang),sn=sin(ang),f=min(rx/max(1e-6,abs(c)),ry/max(1e-6,abs(sn)))
   px=W/2+c*f;py=H/2+sn*f
  }
  const range=hypot(...d),txt=`Rocket ${range<1000?Math.round(range)+' m':(range/1000).toFixed(1)+' km'}`
  if(txt!==cueText){cueText=txt;el.querySelector('b').textContent=txt}
  el.hidden=false;el.classList.toggle('off',!inView)
  el.style.transform=`translate(${px.toFixed(1)}px,${py.toFixed(1)}px)`
  el.querySelector('i').style.transform=inView?'':`rotate(${(ang*180/Math.PI).toFixed(1)}deg)`
 }
 function follow(pv,dt,now){
  if(!lastPos||dt<=0)return
  const sp=lastSpeed,manual=now-lookAt<1200
  if(manual){yawV=pitchV=0;return}
  const dtc=min(dt,.04),climbing=/climb|hang/.test(pv.activity||'')
  // riding, the look turns with the rocket's damped heading, never toward his travel: the drift under the canopy is noise
  if(pv.riding&&/^flight/.test(pv.activity||'')&&cam===EYES){yawV=0;return}
  if(sp>.25){
   const want=atan2(pvel[0],pvel[1]),off=Math.abs(wrap(want-mAz))
   if(cam===MONKEY||off<1.3){
    const w=6.5*(sp>4?1.8:sp>2.2?1.4:1),err=clamp(wrap(want-mAz),-1.6,1.6)
    yawV=clamp(yawV+(w*w*err-2*w*yawV)*dtc,-4.5,4.5);mAz=wrap(mAz+yawV*dtc)
   }else yawV*=Math.exp(-dt*10)
  }else yawV*=Math.exp(-dt*10)
  if(cam===MONKEY){
   const w=4,err=(climbing?-.42:-.23)-mPitch
   pitchV+=(w*w*err-2*w*pitchV)*dtc;mPitch=clamp(mPitch+pitchV*dtc,-1.3,1.3)
  }
 }
 function sendIntent(now,dt){
  const dn=k=>isDown(k,now),kb=k=>dn(k)?1:0
  const idle=cam===FREE
  const move=idle?[0,0]:[clamp(kb('w')-kb('s')+stick[1],-1,1),clamp(kb('d')-kb('a')+stick[0],-1,1)]
  if(!idle){
   const spin=kb('tr')-kb('tl')
   if(spin){mAz+=spin*dt*1.9;lookAt=performance.now()}
  }
  const jump=!idle&&(dn(' ')||dn('jump')),interact=!idle&&(dn('e')||dn('interact'))
  // the body's yaw is atan2(dy,dx); the field's heading is clockwise from north
  const yaw=PI/2-(cam===GROUND?az:cam===CHASE?chase:mAz)
  pet().input({move,yaw,pitch:mPitch,face:cam===EYES,run:idle?0:gallop?2:(dn('shift')||dn('run'))?1:0,jump,grab:!idle&&(dn('f')||rmb||dn('grab')),crouch:!idle&&dn('z'),interact})
  prevJump=jump;prevInteract=interact
 }
 function stickShow(on,x=0,y=0,dx=0,dy=0){
  const u=$('.stickUi'),b=canvas.getBoundingClientRect()
  u.classList.toggle('on',on)
  if(on){u.children[0].style.transform=`translate(${x-b.left-STICK}px,${y-b.top-STICK}px)`;u.children[1].style.transform=`translate(${x-b.left-22+dx}px,${y-b.top-22+dy}px)`}
 }
 function sizeInfo(){
  if(!$('#sizeInfo'))return
  $('#sizeInfo').innerHTML=`<strong>${(s.size*r.L).toFixed(2)} m</strong> tall · <strong>${(s.size*r.d).toFixed(2)} m</strong> wide<p>${s.size===1?'Original STL':s.size+'× game scale'} · ${r.motor.id} ${s.size===1?'':'scaled motor'}</p>`
 }
 function weather(){
  $('.weather').innerHTML=conditions?`<div class="hardware weatherPanel"><div class="bar"><h3>Conditions</h3>${ib('weather','X','Close conditions')}</div>
  <div class="wxStatus">${wxHtml()}</div>
  ${slider('hour',s.hour,'Solar hour',5,20,.25)}${slider('day',s.day,'Day of year',1,365)}${slider('lat',s.lat,'Latitude',-80,80,.001,'°')}
  ${slider('cloud',s.cloud,'Clouds',0,100,1,'%')}${slider('haze',s.haze,'Haze',0,100,1,'%')}${slider('rain',s.rain,'Rain',0,100,1,'%')}
  ${slider('wind',s.wind,'Wind',0,15,.1,' m/s')}${slider('gust',s.gust,'Gusts',0,80,1,'%')}${slider('temp',s.temp,'Temp',-10,46,1,' °C')}${slider('humidity',s.humidity,'Humidity',0,100,1,'%')}
  ${num('alt',s.alt,'Elevation (m)',1,-100,4800)}${num('pressure',s.pressure,'Pressure offset (hPa)',1,-80,80)}${num('seed',s.seed,'Seed',1,1,999999999)}
  ${btn('day','Shuffle','Random day','full')}</div>`:''
  if(phase!=='safe')$('.weather').querySelectorAll('input,button[data-a=day],button[data-a=live]').forEach(x=>x.disabled=true)
 }
 // the 3-2-1 readout: set only when the number changes, one tick on the audio clock per number
 let shown='',liftoffTimer=0,tickTimers=[]
 function readout(v){
  const el=$('.countdown'),text=String(v)
  if(text===shown)return
  shown=text;el.innerHTML='<b>'+text+'</b>';el.dataset.n=text
  if(v===3||v===2||v===1)beep(v)
 }
 function clearReadout(){clearTimeout(liftoffTimer);tickTimers.forEach(clearTimeout);tickTimers=[];shown='';const el=$('.countdown');el.textContent='';el.dataset.n=''}
 function reset(){
  clearTimeout(ignitionTimer);clearReadout()
  phase='safe';holding=null;sizing=false;walk=false;lockRocket=false;elapsed=t=0;speed=1;flightId++;f=null;lastAudio=-1;track=true
  wx.flush();$('.events').innerHTML='';audio();controls()
 }
 function command(k){
  if(k==='Escape'&&sizing){sizing=false;controls();return}
  if(k==='Escape'&&(phase==='count'||walk))reset()
  if(k==='Escape'&&menu){menu=false;controls();canvas.focus({preventScroll:true});return}
  if(k.toLowerCase()==='c')action('cycle')
  if(k.toLowerCase()==='l'&&cam===FREE&&!walk&&(phase==='flight'||phase==='landed'))action('lock')
  if(k.toLowerCase()==='p'&&walk)action('place')
  if(k.toLowerCase()==='r')action('reset')
  if(k.toLowerCase()==='t'&&walk)action('reverse')
 }
 let armedReset=false,resetTimer=0
 function action(a,k){
  if(a==='reset'&&!armedReset){
   // a reset asks once: the button turns into the confirm for 3 s
   const b=$('[data-a="reset"]');armedReset=true
   if(b){b.classList.add('armed');const l=[...b.childNodes].find(n=>n.nodeType===3&&n.textContent.trim());if(l)l.textContent=' Reset flight? '}
   clearTimeout(resetTimer);resetTimer=setTimeout(()=>{armedReset=false;controls()},3000);return
  }
  if(a==='reset'||a==='new'){
   armedReset=false;clearTimeout(resetTimer)
   if(a==='new'){s.seed=Math.floor(Math.random()*9e6+1);remember()}
   reset();resetEye();return
  }
  if(a==='cycle'){walk=false;setCam(cam+1)}
  if(a==='camera')menu=!menu
  if(a==='cam'){walk=false;setCam(Number(k));canvas.focus({preventScroll:true})}
  if(a==='motors'&&phase==='safe'&&!walk&&openMotors){sizing=conditions=false;openMotors();return}
  if(a==='size'&&phase==='safe'){sizing=!sizing;conditions=false}
  if(a==='resize'&&phase==='safe'){s.size=Number(k);remember();resetEye();setCam(GROUND);track=true}
  if(a==='weather'){conditions=!conditions;sizing=false}
  if(a==='track')track=!track
  if(a==='lock')lockRocket=!lockRocket
  if(a==='faster')speed=({1:4,4:16,16:64,64:256,256:1})[speed]
  if(a==='walk'&&phase==='safe'){
   walk=!walk
   if(walk){setPossessed(false);setCam(GROUND);sizing=false;eye[2]=1.57;pitch=-.1;zoom=1;track=false;conditions=false}
   else {track=true;if(s.size>1)resetEye()}
  }
  if(a==='step')return
  if(a==='reverse'&&walk){if(reduced.matches)az+=PI;else motion.reverse(az);zoom=1;const v=$('[data-k=viewpoint]');v.value=v.value==='Back patio'?'Garden arbor':v.value==='Garden arbor'?'Back patio':'';return}
  if(a==='yard'){state.pad=null;pad=[...yard];walk=false;resetEye();track=true}
  if(a==='place'&&walk){
   if(!valid){toast('Choose open ground outside buildings and the road.');return}
   pad=[...place];state.pad=[...pad];walk=false;track=true;eye[2]=1.04;zoom=1;if(s.size>1)resetEye()
  }
  if(a==='launch')return
  controls()
 }
 function ignite(){
  if(phase!=='count'||ended)return
  if(document.hidden||$('dialog').open){reset();return}
  clearTimeout(ignitionTimer)
  const duration=performance.now()/1000-start
  if(duration<3||!f){
   ignitionTimer=setTimeout(ignite,Math.max(8,Math.ceil(3000-duration*1000)))
   return
  }
  phase='flight';holding=null;canvas.dataset.hold=duration.toFixed(3);t=0
  last=performance.now();readout('LIFTOFF');liftoffTimer=setTimeout(clearReadout,1100);controls()
  const d=cam===0?hypot(...minus(pad,eye)):0
  play('ignite',.5,1,false,.15,d/343)
  play('roar',.83/(1+d*.085),1,false,platform(r,s).burn+.25,d/343+.12)
 }
 function bindLaunch(button){
  const begin=id=>{
   if(phase!=='safe'||!ready||walk||holding!=null)return
   if(s.ride&&!rideFits().ok)toast(rideFits().notice) // he stays on the ground for this one
   holding=id
   unlock()
   const job=++flightId
   conditions=sizing=false;phase='count';elapsed=0;start=performance.now()/1000;track=true
   ignitionTimer=setTimeout(ignite,3000)
   readout(3);tickTimers=[setTimeout(()=>{if(phase==='count')readout(2)},1000),setTimeout(()=>{if(phase==='count')readout(1)},2000)] // on timers, so a slow frame cannot stretch a second
   request('fly').then(data=>{if(job===flightId&&!ended)f=data}).catch(e=>{if(!ended&&job===flightId){reset();toast(e.message)}})
   controls()
  }
  const release=(id,when=performance.now())=>{
   if(id!==holding||phase!=='count'||ended)return
   if(when/1000-start>=3){holding=null;ignite();return}
   const keyboard=typeof id==='string'
   reset()
   if(keyboard)$('.fire')?.focus()
  }
  button.oncontextmenu=e=>e.preventDefault()
  button.onpointerdown=e=>{
   if(!e.isPrimary||e.button!==0)return
   e.preventDefault()
   button.setPointerCapture(e.pointerId)
   begin(e.pointerId)
  }
  button.onpointerup=button.onlostpointercapture=e=>release(e.pointerId,e.timeStamp)
  button.onpointercancel=e=>{if(phase==='count'&&holding===e.pointerId)reset()}
  button.onkeydown=e=>{
   if(e.key===' '||e.key==='Enter'){e.preventDefault();if(!e.repeat)begin(e.key)}
  }
  button.onkeyup=e=>release(e.key,e.timeStamp)
  button.onblur=()=>{if(typeof holding==='string')release(holding)}
 }
 function change(k,value){
  if(phase!=='safe'){controls();return}
  if(k==='viewpoint'&&!viewpoints[value])return
  if(k==='viewpoint'&&walk&&viewpoints[value]){
   halt();canvas.focus({preventScroll:true})
   const [x,y,a,p,h=1.62]=viewpoints[value];eye=[x,y,h];az=a;pitch=p;zoom=value==='Garage side'?.822:1;track=false;return
  }
  if(wxKeys.has(k)&&wx.manual())wxLine()
  s[k]=value;if(k==='wind')ambient(s.wind);remember();if(k==='ride'){controls();if(value){unlock();whistle()}} // she whistles him over; pet.js sends him running to the pad
 }
 function scalePreview(v){
  if(phase!=='safe')return
  s.size=v;setCam(GROUND);resetEye();track=true;sizeInfo();canvas.dataset.size=String(v)
  if($('.ride'))$('.ride').innerHTML=rideRow()
  $('[data-a=size]').innerHTML=I('Expand')+v+'×'
 }
 function menuKey(e,k){
  const items=[...document.querySelectorAll('.camMenu button')],i=items.indexOf(document.activeElement)
  if(k==='arrowdown'||k==='arrowup'||k==='home'||k==='end'){
   e.preventDefault()
   items[k==='home'?0:k==='end'?items.length-1:(i+(k==='arrowdown'?1:-1)+items.length)%items.length]?.focus()
   return true
  }
  return false
 }
 function lookBy(dx,dy){
  if(cam===FREE){faz+=dx;fpitch=clamp(fpitch-dy,-1.5,1.5);freeLookAt=performance.now()}
  if(cam===MONKEY||cam===EYES){mAz+=dx;mPitch=clamp(mPitch-dy,-1.3,1.3);lookAt=performance.now()}
 }
 function keyDown(e){
  if($('dialog').open||['INPUT','SELECT','TEXTAREA'].includes(e.target.tagName))return
  const k=e.key.toLowerCase()
  if(menu&&e.target.closest?.('.camMenu')&&menuKey(e,k))return
  if(e.altKey||e.metaKey)return
  const petKeys=!walk&&(cam===FREE||cam===MONKEY||cam===EYES||possessed)
  const onButton=e.target.tagName==='BUTTON'
  if((k==='control'||!e.ctrlKey||cam===FREE)&&!(k===' '&&onButton))keys.add(k)
  if(petKeys){
   if(k==='w'&&!e.repeat){const n=performance.now();gallop=n-lastW<320;lastW=n}
   if([' ','w','a','s','d','q','e','f','z'].includes(k)&&!(k===' '&&onButton)&&!e.ctrlKey)e.preventDefault()
  }
  if(e.ctrlKey)return
  if(k==='shift')held.add(k)
  if(!petKeys&&phase==='safe'&&['w','a','s','d','q','e'].includes(k)){
   if(!walk&&!e.repeat)action('walk')
   if(walk){held.add(k);e.preventDefault()}
  }
  if(k.startsWith('arrow')){
   e.preventDefault()
   if(walk){held.add(k);return}
   const d=[k==='arrowright'?.09:k==='arrowleft'?-.09:0,k==='arrowup'?.09:k==='arrowdown'?-.09:0]
   if(cam===FREE){faz+=d[0];fpitch=clamp(fpitch+d[1],-1.5,1.5);freeLookAt=performance.now()}
   else if(cam===MONKEY||cam===EYES){mAz+=d[0];mPitch=clamp(mPitch+d[1],-1.3,1.3);lookAt=performance.now()}
   else{az+=d[0];pitch=clamp(pitch+d[1],-1.5,1.5);track=false}
  }
 }
 function keyUp(e){const k=e.key.toLowerCase();held.delete(k);keys.delete(k);if(k==='w')gallop=false}
 const blur=()=>{halt();keys.clear();rmb=false;gallop=false;if(!ended&&phase==='count')reset()}
 const resize=()=>{fitMenu();liftArc();$('.field').classList.toggle('short',innerHeight<=520);const o=innerWidth>innerHeight;if(o===orient)return;orient=o;stickId=null;stick=[0,0];pinch=null;touches.clear();drag=null;stickShow(false)}
 const outside=e=>{if(menu&&!e.target.closest('.camWrap')){menu=false;controls()}}
 window.addEventListener('resize',resize);document.addEventListener('pointerdown',outside)
 window.addEventListener('keydown',keyDown);window.addEventListener('keyup',keyUp);window.addEventListener('blur',blur)
 const locked=()=>document.pointerLockElement===canvas
 const looks=()=>[...touches.keys()].filter(id=>id!==stickId)
 const seed=(x,y,id)=>{drag=[x,y,az,pitch,chase,chasePitch,id,faz,fpitch,mAz,mPitch]}
 const stickMode=()=>!walk&&(cam===FREE||possessed)
 if(matchMedia('(pointer: coarse)').matches)$('.field').classList.add('touch')
 $('.field').classList.toggle('short',innerHeight<=520)
 canvas.onpointerdown=e=>{
  if(e.pointerType==='touch'){
   if(!$('.field').classList.contains('touch')){$('.field').classList.add('touch');hint()}
   touches.set(e.pointerId,[e.clientX,e.clientY]);motion.cancelTurn();canvas.focus({preventScroll:true})
   try{canvas.setPointerCapture(e.pointerId)}catch{}
   const b=canvas.getBoundingClientRect()
   if(stickMode()&&stickId===null&&e.clientX<b.left+b.width/2){stickId=e.pointerId;stickO=[e.clientX,e.clientY];stick=[0,0];stickShow(true,e.clientX,e.clientY);return}
   const ids=looks()
   if(ids.length>=2){drag=null;const [p,q]=ids.map(id=>touches.get(id));pinch={d:hypot(p[0]-q[0],p[1]-q[1])||1,zoom,arm:orbitArm};return}
   seed(e.clientX,e.clientY,e.pointerId);return
  }
  if(e.button===2){rmb=true;try{canvas.setPointerCapture(e.pointerId)}catch{};return}
  if(drag)return
  motion.cancelTurn();canvas.focus({preventScroll:true});canvas.setPointerCapture(e.pointerId);seed(e.clientX,e.clientY,e.pointerId)
  if(e.pointerType==='mouse'&&e.button===0&&cam>=FREE&&cam<=MONKEY)try{canvas.requestPointerLock?.()?.catch?.(()=>{})}catch{}
 }
 canvas.oncontextmenu=e=>e.preventDefault()
 canvas.onpointermove=e=>{
  if(e.pointerType==='touch'&&touches.has(e.pointerId)){
   touches.set(e.pointerId,[e.clientX,e.clientY])
   if(e.pointerId===stickId){
    let dx=e.clientX-stickO[0],dy=e.clientY-stickO[1];const m=hypot(dx,dy)
    if(m>STICK){dx*=STICK/m;dy*=STICK/m}
    const live=m<8?0:1
    stick=[dx/STICK*live,-dy/STICK*live];stickShow(true,stickO[0],stickO[1],dx,dy);return
   }
   if(pinch){
    const ids=looks()
    if(ids.length>=2){
     const [p,q]=ids.map(id=>touches.get(id)),ratio=(hypot(p[0]-q[0],p[1]-q[1])||1)/pinch.d
     if(cam===MONKEY)orbitArm=clamp(pinch.arm/ratio,.6,8);else zoom=clamp(pinch.zoom*ratio,.45,8)
    }
    return
   }
  }
  if(e.pointerType==='mouse'&&locked()&&cam>=FREE&&cam<=MONKEY){lookBy(e.movementX*.0025,e.movementY*.0025);return}
  if(!drag||drag[6]!==e.pointerId)return
  const sens=e.pointerType==='touch'?.005:.004
  const dx=(e.clientX-drag[0])*sens,dy=(e.clientY-drag[1])*sens
  if(cam===FREE){faz=drag[7]+dx;fpitch=clamp(drag[8]-dy,-1.5,1.5);freeLookAt=performance.now()}
  if(cam===MONKEY||cam===EYES){mAz=drag[9]+dx;mPitch=clamp(drag[10]-dy,-1.3,1.3);lookAt=performance.now()}
  if(cam===CHASE){chase=drag[4]+dx;chasePitch=clamp(drag[5]+dy,-1.47,1.47)}
  if(cam===GROUND){track=false;az=drag[2]+(walk?dx:-dx)/zoom;pitch=clamp(drag[3]+(walk?-dy:dy)/zoom,-1.54,1.54)}
 }
 canvas.onpointerup=canvas.onpointercancel=e=>{
  if(e.pointerType==='touch'){
   touches.delete(e.pointerId)
   if(e.pointerId===stickId){stickId=null;stick=[0,0];stickShow(false);return}
   const ids=looks()
   if(pinch&&ids.length<2){pinch=null;if(ids.length===1){const q=touches.get(ids[0]);seed(q[0],q[1],ids[0])}}
  }else if(e.button===2||e.type==='pointercancel'){rmb=false;if(e.button===2)return}
  if(drag?.[6]===e.pointerId){drag=null;if(!walk)controls()}
  // the cursor comes back as soon as the drag ends, so the launch button and the menus stay clickable
  if(e.pointerType==='mouse'&&e.button===0&&locked())try{document.exitPointerLock()}catch{}
 }
 canvas.onwheel=e=>{e.preventDefault();if(cam===MONKEY)orbitArm=clamp(orbitArm*Math.exp(e.deltaY*.001),.6,8);else zoom=clamp(zoom*Math.exp(-e.deltaY*.001),.45,8)}
 function tick(now){
  if(ended)return
  raf=requestAnimationFrame(tick)
  const dt=last?clamp((now-last)/1000,0,.38):0
  last=now;time=now/1000
  if(!ready)return
  const {k:scale,offset}=platform(r,s)
  if(cam===FREE&&!walk){
   const kb=k=>isDown(k,now)?1:0
   const fast=kb('shift')||kb('fast')?4.5:1
   const cp=cos(fpitch),fw=[sin(faz)*cp,cos(faz)*cp,sin(fpitch)],rg=[cos(faz),-sin(faz),0]
   const mf=clamp(kb('w')-kb('s')+stick[1],-1,1),mr=clamp(kb('d')-kb('a')+stick[0],-1,1),mu=clamp(kb('e')+kb(' ')+kb('up')-kb('q')-kb('control')-kb('down'),-1,1)
   const want=[0,1,2].map(i=>(fw[i]*mf+rg[i]*mr+(i===2?mu:0))*7*fast),kd=1-Math.exp(-dt*7)
   fv=fv.map((v,i)=>v+(want[i]-v)*kd)
   // the free camera is solid: it slides along walls, roofs and crowns instead of passing through them
   // ( a camera already caught inside, say after a resize, may always move out )
   const step=plus(fp,fv,dt);step[2]=clamp(step[2],.15,135)
   if(camFree(step,.2)||!camFree(fp,.2))fp=step
   else{
    for(let i=0;i<3;i++){const q=[...fp];q[i]=step[i];if(camFree(q,.2))fp=q;else fv[i]=0}
   }
  }
  if(possessed)sendIntent(now,dt)
  const pv=cam===MONKEY||cam===EYES?pet().view():null
  if(pv){
   if(lastPos&&dt>0){
    const k=1-Math.exp(-dt*10),v=[0,1,2].map(i=>(pv.pos[i]-lastPos[i])/dt)
    if(hypot(...v)>20)pvel=[0,0,0];else pvel=pvel.map((x,i)=>x+(v[i]-x)*k)
    lastSpeed=hypot(pvel[0],pvel[1]);rawVz=hypot(...v)>20?0:v[2]
   }
   follow(pv,dt,now)
   lastPos=[...pv.pos]
  }
  if(walk){
   if($('dialog').open)halt()
   const down=k=>held.has(k)||[...touchKeys.values()].includes(k)||(taps.get(k)||0)>now
   const next=motion.update(eye,az,pitch,dt,down)
   az=next.az;pitch=next.pitch
   if(drag||next.moving)activeUntil=now+180
   for(const b of document.querySelectorAll('.movePad button'))b.classList.toggle('pressed',down(b.dataset.a.split('|')[1]))
  }
  const moving=walk&&now<activeUntil
  place=plus(eye,[sin(az)*3,cos(az)*3,-eye[2]])
  valid=clear(place[0],place[1],true)
  if(phase==='count'){
   if($('dialog').open){reset();return}
   elapsed=time-start
   $('.cage').style.setProperty('--sweep',Math.min(360,120*elapsed)+'deg')
   if(elapsed>=3&&f)ignite()
  }else if(phase==='flight'){
   t=min(f.t,t+dt*speed)
   if(t>=f.open&&lastAudio<0&&f.open>=0){
    lastAudio=t;const d=cam===0?f.peak:0
    play('line_snap',.6/(1+.012*d),.69,false,.21,d/343)
   }
   if(t>=f.t){phase='landed';touchdown=time;finish(f);controls()}
  }
  const a=sample(f,t),flying=phase==='flight'||phase==='landed'
  // his pose was computed last frame; on the rocket the cameras lead it by how far the rocket has moved since, or at 100 m/s they trail a frame behind
  const rocketNow=plus(pad,a.p),rideLead=prevRocket&&flying?minus(rocketNow,prevRocket):[0,0,0]
  let target=phase==='landed'?plus(plus(pad,a.p),[r.L*.44*scale,0,max(.055*scale,r.finSpan*scale)]):plus(plus(pad,a.p),[0,0,offset+r.L*.45*scale]),position=eye,fov=.78,vertical=new Vector3(0,0,1)
  const settle=phase==='landed'?clamp((time-touchdown)/1.44):0
  const recovery=a.chute?clamp((t-f.open)/1.2)*(1-settle):0
  if(a.chute&&cam!==ONBOARD){
   const axis=up(a.q)
   const anchor=plus(plus(pad,a.p),[0,0,offset])
   const focus=plus(plus(anchor,axis,r.L*scale*.41),minus(a.chute,a.p),.25)
   const center=plus(anchor,minus(a.chute,a.p),.54)
   target=lerp(lerp(focus,center,recovery),plus(plus(pad,a.p),[r.L*.44*scale,0,max(.055*scale,r.finSpan*scale)]),settle)
  }
  const aim=[...target]
  if(cam===GROUND){
   const diff=minus(target,eye),range=hypot(...diff)
   if(track&&!drag){
    let A=atan2(diff[0],diff[1]),P=atan2(diff[2],hypot(diff[0],diff[1]))
    const limit=dt*(phase==='count'?1.42:flying?32:4)
    az+=clamp(atan2(sin(A-az),cos(A-az)),-limit,limit)
    pitch+=clamp(P-pitch,-limit,limit)
   }
   const lens=track&&flying?clamp(max(4.5,r.L*scale*2.5)/max(2,range),.004,.72):walk?1.06:.853
   fieldOfView+=clamp(lens-fieldOfView,-dt*2,dt*2)
   fov=clamp(fieldOfView/zoom,.002,1.5)
   target=plus(eye,[sin(az)*cos(pitch),cos(az)*cos(pitch),sin(pitch)])
  }
  if(cam===FREE){
   // following: look and fly freely; a moment after you stop steering the view, it drifts back onto the rocket
   const steering=!!drag||now-freeLookAt<1500
   if(lockRocket&&flying&&!steering){
    const d=minus(target,fp),range=hypot(...d),back=min(1,(now-freeLookAt-1500)/2500),k=1-Math.exp(-dt*(.6+2.4*back*back))
    faz=turn(faz,atan2(d[0],d[1]),k);fpitch+=(clamp(atan2(d[2],hypot(d[0],d[1])),-1.5,1.5)-fpitch)*k
    // the lens closes in while it flies; once it is down in the grass it stays wide enough to show where it lies
    const size=max(r.L*scale,a.chute?r.chute*.001*scale*2.4:0)
    lockLens+=(clamp(size*3/max(1,range),phase==='landed'?.45:.004,.9)-lockLens)*(1-Math.exp(-dt*3))
   }else lockLens+=(.9-lockLens)*(1-Math.exp(-dt*3))
   position=[...fp];fov=clamp(lockLens/zoom,.003,1.5)
   target=plus(fp,[sin(faz)*cos(fpitch),cos(faz)*cos(fpitch),sin(fpitch)])
  }
  if(cam===MONKEY&&pv){
   const act=pv.activity||'',climbing=/climb|hang/.test(act),air=/air/.test(act),rf=roofAt(pv.pos[0],pv.pos[1])
   const onRoof=rf>=0&&pv.pos[2]>rf-.4,lead=onRoof||air?.22:0
   const rideOn=!!pv.riding&&/^flight/.test(act),pp=rideOn?plus(pv.pos,rideLead):pv.pos
   const want=[pp[0]+clamp(pvel[0]*lead,-.7,.7),pp[1]+clamp(pvel[1]*lead,-.7,.7),pp[2]+.4+(climbing?.35:0)+(air?clamp(pvel[2]*.1,-.4,.4):0)]
   if(!mFocus)mFocus=[...want]
   // on the rocket he is held to its grip point, so the focus locks to him: any lag at rocket speed drops him out of frame
   const kxy=pendingMonkey?0:rideOn?1:1-Math.exp(-dt*12),kz=pendingMonkey?0:rideOn?1:1-Math.exp(-dt*3)
   mFocus[0]+=(want[0]-mFocus[0])*kxy;mFocus[1]+=(want[1]-mFocus[1])*kxy;mFocus[2]+=(want[2]-mFocus[2])*kz
   mAzS=turn(mAzS,mAz,1-Math.exp(-dt*22))
   const cp=cos(mPitch),dir=[sin(mAzS)*cp,cos(mAzS)*cp,sin(mPitch)]
   const at=l=>[mFocus[0]-dir[0]*l,mFocus[1]-dir[1]*l,mFocus[2]-dir[2]*l]
   const ok=l=>!blocked(mFocus,at(l+.25))&&camFree(at(l))
   const inside=blocked(mFocus,[mFocus[0],mFocus[1],mFocus[2]+.5])
   const wantArm=orbitArm*(climbing?1.7:1)
   let L=inside?min(wantArm,1.4):wantArm
   if(!inside&&!ok(L)){
    let lo=.25,hi=L
    for(let i=0;i<8;i++){const m=(lo+hi)/2;if(ok(m))lo=m;else hi=m}
    L=lo
   }
   arm=L<arm?L:arm+(L-arm)*(1-Math.exp(-dt*1.8))
   position=at(arm);target=plus(mFocus,[0,0,.02]);fov=clamp(.95/zoom,.1,1.5)
  }
  if(cam===EYES&&pv){
   // a game first-person camera at his eye height, not glued to the animated head bone: the body path is smoothed,
   // the eye rides a little ahead of the chest, a stride-locked bob plays while he moves and a landing dips the view
   const act=pv.activity||'',hang=/climb|hang/.test(act)||pv.riding,rideOn=!!pv.riding&&/^flight/.test(act)
   const body=PI/2-(pv.bodyYaw??pv.yaw??0)
   if(eyeAz===null||!eyeP)eyeAz=body
   // riding, the view turns with a slowly damped rocket heading ( the raw heading swings under the canopy and would shake
   // it ), and looks out over his shoulder: facing the tube, his own gripping arms would fill the frame
   if(rideOn&&!fpRide)mAz=wrap(eyeAz+PI)
   fpRide=rideOn
   const rel=clamp(wrap(mAz-(rideOn?eyeAz+PI:body)),-1.745,1.745)
   eyeAz=turn(eyeAz,body,1-Math.exp(-dt*(rideOn?2.5:10)))
   if(!possessed)mAz=wrap((rideOn?eyeAz+PI:body)+rel)
   mPitch=clamp(mPitch,-1.22,1.22)
   const hd=pv.head||[pv.pos[0]+sin(body)*.14,pv.pos[1]+cos(body)*.14,pv.pos[2]+.3]
   // eye height above his feet follows the pose slowly ( sitting up raises it ), never the gallop's head swing
   eyeH+=(clamp(hd[2]-pv.pos[2],.2,.62)-eyeH)*(1-Math.exp(-dt*(hang?8:2.5)))
   // how far ahead of his hips the head is ( about 0.3 m in a gallop, less standing ), smoothed so the stride never shakes it
   eyeF+=(clamp((hd[0]-pv.pos[0])*sin(body)+(hd[1]-pv.pos[1])*cos(body),0,.4)-eyeF)*(1-Math.exp(-dt*(lastSpeed>2.5?10:3)))
   const fwd=hang?0:eyeF+.02+clamp((lastSpeed-2)/3)*.3 // a gallop throws his head ahead of the smoothed eye: lead it so the back of the head stays behind the lens
   // on the rocket the eye is damped against the rocket's own frame ( his grip point ), never in world space: the world
   // follow would lag a rocket doing 100 m/s, and the bone follow would carry every shake of the airframe
   if(rideOn){
    const o=[hd[0]-pv.pos[0],hd[1]-pv.pos[1],hd[2]-pv.pos[2]]
    if(!eyeOff||hypot(...o)>1.5)eyeOff=[...o]
    const ko=1-Math.exp(-dt*5);for(let i=0;i<3;i++)eyeOff[i]+=(o[i]-eyeOff[i])*ko
   }else eyeOff=null
   const want=rideOn?plus(plus(pv.pos,eyeOff),rideLead):hang?[...hd]:[pv.pos[0]+sin(eyeAz)*fwd,pv.pos[1]+cos(eyeAz)*fwd,pv.pos[2]+eyeH+clamp((lastSpeed-2)/3)*.13]
   if(!eyeP||pendingMonkey||hypot(want[0]-eyeP[0],want[1]-eyeP[1],want[2]-eyeP[2])>2)eyeP=[...want]
   const kxy=rideOn?1:1-Math.exp(-dt*20),kz=rideOn?1:1-Math.exp(-dt*(hang?10:14))
   eyeP[0]+=(want[0]-eyeP[0])*kxy;eyeP[1]+=(want[1]-eyeP[1])*kxy;eyeP[2]+=(want[2]-eyeP[2])*kz
   // landing: a falling body that stops kicks a short spring dip, bigger for a harder landing
   const vz=rawVz
   if(lastVz<-1.2&&vz>-.3&&!hang)dipV-=min(1.6,-lastVz*.35)
   lastVz=vz
   dipV+=(-dip*160-dipV*18)*dt;dip+=dipV*dt;dip=clamp(dip,-.12,.04)
   const still=reduced.matches||dt===0||hang||/air/.test(act)
   bobAmp+=((still?0:clamp(lastSpeed/3))-bobAmp)*(1-Math.exp(-dt*6))
   // two vertical bounces per stride cycle, one sway left and right; the cycle speeds up with his speed
   bob+=dt*(5+lastSpeed*1.6)
   const vert=(abs(sin(bob))-.64)*.032*bobAmp,side=sin(bob)*.012*bobAmp
   const cp=cos(mPitch)
   position=[eyeP[0]+cos(mAz)*side,eyeP[1]-sin(mAz)*side,eyeP[2]+vert+(reduced.matches?0:dip)]
   target=plus(position,[sin(mAz)*cp,cos(mAz)*cp,sin(mPitch)+(reduced.matches?0:sin(bob*2)*.006*bobAmp)]);fov=clamp(1.05/zoom,.1,1.5)
  }
  if(cam!==EYES)fpRide=false
  if(cam===CHASE){
   const span=max(orbitDistance,3.8*r.L*scale+.85*r.chute*.001*scale,2.1*r.chute*.001*scale)
   const normal=orbitDistance*max(1,r.L*scale*1.34)
   const d=(normal+(span-normal)*recovery)/zoom
   const slope=min(1.47,chasePitch+.31*recovery)
   position=plus(target,[sin(chase)*d*cos(slope),-cos(chase)*d*cos(slope),d*sin(slope)])
   position[2]=max(.087,position[2])
  }
  if(cam===ONBOARD){
   const n=up(a.q)
   position=plus(plus(target,n,r.L*.44*scale),[.064*scale,0,.018*scale])
   target=plus(plus(position,n,-1),[.092,0,0])
   vertical=new Vector3(-1,0,0);fov=1.36/zoom
  }
  const aspect=canvas.clientWidth/max(1,canvas.clientHeight)
  if(cam>=FREE&&cam<=MONKEY&&aspect<1)fov=min(1.5,2*Math.atan(Math.tan(fov/2)*min(1.8,1/aspect)))
  const origin=flying&&hypot(...a.p)>34?plus(pad,a.p):pad
  const result=surface.busy?null:scene({dir:surface.all?[0,0,1]:minus(target,position),eye:position,pad,origin,time,phase,a,f,t,settle,walking:walk,quick:moving&&(gpu.software||gpu.cpu),place,elapsed,cam:cam<CHASE?0:cam-3,valid})
  let held1=false
  if(result&&pendingMonkey&&scene.pet?.started){
   const m=pendingMonkey;pendingMonkey=null;held1=true;mFocus=null;eyeP=null // the cameras that follow him start at his restored spot, not at the spawn
   scene.pet.body.teleport(m.pos[0],m.pos[1],m.pos[2],Number.isFinite(m.heading)?m.heading:undefined)
  }
  if(result){lastMonkey=result.monkey;prevRocket=rocketNow}
  if(result){
   // sound that follows the world: the leaf bed from the same wind the grass uses, quieter with distance from the trees and with height; paw steps from the gait
   const mkey=surface.field?.monkey?.monkey,body=scene.pet?.body
   if(now-treeAt>240){
    treeAt=now;let near=1e9
    for(const tr of scene.trees.trees)near=min(near,hypot(tr.x-position[0],tr.y-position[1])-tr.crown)
    const fall=1/(1+max(0,near-2)/16)*Math.exp(-max(0,position[2]-6)/32)
    nature(a.wind?.[0]??s.wind,s.gust,fall,s.hour)
    canvas.dataset.natureNear=fall.toFixed(3);const nl=natureLevels();if(nl)canvas.dataset.nature=nl.leaf.toFixed(4)+','+nl.whistle.toFixed(4)
   }
   if(body){
    const fx=target[0]-position[0],fy=target[1]-position[1],fl=hypot(fx,fy)||1
    steps({body,loco:mkey?._loco,dt:dt,cam:position,right:[fy/fl,-fx/fl],silent:phase==='flight'&&rideNow()})
   }
  }
  if(result){
   for(const e of result.petEvents||[]){if(e==='letgo')letGo();else if(e==='dismount')dismount()}
   const rd=riding();if(rd!==wasRiding){wasRiding=rd;petSig=null;petUi();hint()}
  }
  rocketCue(cam===FREE&&!walk&&flying?aim:null,fov,aspect)
  farCheck(position,rocketNow,scale)
  if(result&&!held1)surface.render({near:cam===EYES?(pv&&pv.riding&&/^flight/.test(pv.activity||'')?.06:.02):undefined,eye:minus(position,origin),target:minus(target,origin),origin,s,moving,list:result.list,monkey:result.monkeyState,fov,time,wind:a.wind?.[0]??s.wind,up:vertical})
  // the cover stays up until a reload has put him and the camera back, so the first visible frame is the saved view
  if(canvas.dataset.ready&&!coverAt)coverAt=now
  if(coverAt&&(!pendingMonkey||now-coverAt>5000)&&!held1&&$('.loading'))$('.loading').remove()
  if(now-clock>=75||result&&gpu.software){
   clock=now
   ;[max(0,a.p[2]),phase==='landed'?0:a.speed,phase==='landed'?0:a.acc].forEach((v,i)=>$('#num'+i).textContent=v.toFixed(1))
   $('.events').innerHTML=flying?f.events.filter(e=>e.t<=t).slice(-4).map(e=>`<div><span>T+${e.t.toFixed(2)}</span> ${e.label}</div>`).join(''):''
   if(walk)$('[data-a=place]').disabled=!valid
   if(possessed||cam===FREE)liftArc()
   const meter=$('#where')
   meter.textContent=a.chute&&phase==='flight'?'Descending · '+Math.max(0,-a.v[2]).toFixed(1)+' m/s ↓':walk?'Walking · '+hypot(...minus(eye,pad)).toFixed(1)+' m from pad':flying?'T+'+t.toFixed(2)+' s':s.wind.toFixed(1)+' m/s wind'
   if(result){
    canvas.dataset.descent=a.chute?'true':'false';canvas.dataset.size=scale;canvas.dataset.fuse=result.fuse;canvas.dataset.puff=result.puff;canvas.dataset.pose=result.pose
    canvas.dataset.monkey=result.monkey.map(x=>x.toFixed(2)).join(',')
   }
   canvas.dataset.pad=pad.slice(0,2).map(v=>v.toFixed(2)).join(',');canvas.dataset.pitch=pitch.toFixed(5);canvas.dataset.yaw=az.toFixed(5);canvas.dataset.eye=eye.map(v=>v.toFixed(2)).join(',');canvas.dataset.camera=cams[cam];canvas.dataset.possessed=String(possessed)
   if((cam===EYES)!==fpState){fpState=cam===EYES;setFirstPerson(fpState)} // retries until the monkey has loaded
   canvas.dataset.view=position.map(v=>v.toFixed(3)).join(',')
   canvas.dataset.look=(cam===FREE?[faz,fpitch]:cam===MONKEY||cam===EYES?[mAz,mPitch]:[az,pitch]).map(v=>v.toFixed(5)).join(',')
   const pb=scene.pet?.body;if(pb)canvas.dataset.pet=[pb.x,pb.y,pb.z].map(v=>v.toFixed(3)).join(',')
  }
  if(!gpu.software)frames++
  if(now-benchmark>=1300){
   let n=gpu.software?+canvas.dataset.frames||0:frames
   if(n>0&&benchmark)$('#fps').innerHTML=`<b>${Math.round(n*1000/(now-benchmark))}</b> fps<b>${((now-benchmark)/n).toFixed(1)}</b> ms`
   frames=0;canvas.dataset.frames=0;benchmark=now
  }
 }
 $('footer').innerHTML=`<div class="fStat"><i class="light"></i><span>Launch field</span><b id="where"></b></div><div class="footHint"></div><div class="fEnd">${buildTag()}<div id="fps"></div></div>`
 function snapshot(){
  const b=scene.pet?.body
  return {phase,cam,walk,track,sizing,conditions,eye:[...eye],az,pitch,zoom,fov:fieldOfView,fp:[...fp],faz,fpitch,mAz,mPitch,orbitArm,arm,mFocus:mFocus?[...mFocus]:null,chase,chasePitch,orbitDistance,possessed,monkey:b?{pos:[b.x,b.y,b.z],heading:b.heading}:null}
 }
 // a reload puts the camera exactly where it was; a flight in progress comes back at the pad, ready to launch
 if(rs){
  try{
   const n=(v,d)=>Number.isFinite(v)?v:d,vec=(v,d)=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite)?[...v]:d
   eye=vec(rs.eye,eye)
   setCam(Number.isInteger(rs.cam)?clamp(rs.cam,0,cams.length-1):0)
   az=n(rs.az,az);pitch=n(rs.pitch,pitch);zoom=n(rs.zoom,1);fieldOfView=n(rs.fov,fieldOfView)
   track=rs.track!==false;conditions=!!rs.conditions;sizing=!!rs.sizing;walk=!!rs.walk&&cam===GROUND
   chase=n(rs.chase,chase);chasePitch=n(rs.chasePitch,chasePitch);orbitDistance=n(rs.orbitDistance,orbitDistance)
   fp=vec(rs.fp,fp);fv=[0,0,0];faz=n(rs.faz,faz);fpitch=n(rs.fpitch,fpitch)
   mAz=mAzS=n(rs.mAz,mAz);mPitch=n(rs.mPitch,mPitch);orbitArm=n(rs.orbitArm,orbitArm);arm=n(rs.arm,arm);mFocus=vec(rs.mFocus,null)
   if(rs.monkey&&vec(rs.monkey.pos,null))pendingMonkey=rs.monkey
  }catch(e){console.warn('camera resume skipped',e)}
 }
 controls()
 surface.meadow().then(()=>{if(!ended){ready=true;controls();audio()}}).catch(e=>{if(!ended)toast(e.message)})
 raf=requestAnimationFrame(tick)
 // main.js calls this after a motor pick has been re-rated: take the new rating and redraw the controls and size readout
 function rated(){
  if(ended)return
  r=state.r;controls()
 }
 return {pad:()=>[...pad],snapshot,rated,action(a,k){
  if(a==='live'&&phase==='safe'){wx.resume().then(wxLine);wxLine();return}
  if(a==='day'&&phase==='safe'){
   wx.manual()
   Object.assign(s,{hour:8+Math.round(Math.random()*10),day:1+Math.floor(Math.random()*364),wind:Math.round(Math.random()*65)/10,cloud:Math.round(Math.random()*90),temp:Math.round(9+Math.random()*21),haze:Math.round(Math.random()*45),rain:Math.random()>.8?30:0});ambient(s.wind);weather();remember();return
  }
  action(a,k)
 },change,scalePreview,audio,key:command,close(){
  ended=true;wx.stop();clearTimeout(ignitionTimer);clearTimeout(liftoffTimer);tickTimers.forEach(clearTimeout);cancelAnimationFrame(raf);if(possessed)pet().possess(false);if(fpState)setFirstPerson(false);surface.close();silence()
  window.removeEventListener('resize',resize);document.removeEventListener('pointerdown',outside)
  window.removeEventListener('keydown',keyDown);window.removeEventListener('keyup',keyUp);window.removeEventListener('blur',blur)
 }}
}
