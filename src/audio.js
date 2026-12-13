let ctx,breeze,bed,windLevel=0,nextBird=0,bedAt=0
// active maps each live source to the gain that shapes it, so silence() can fade it instead of cutting it (a cut clicks)
const buffers={},active=new Map(),synth={}
// noise and click buffers are built once and cached, so ignition never stalls the frame loop filling 150k samples
function build(name){
 if(synth[name])return synth[name]
 const rate=ctx.sampleRate
 if(name==='roar'||name==='fuse'){
  const n=rate*3,b=ctx.createBuffer(1,n,rate),p=b.getChannelData(0)
  for(let i=1;i<n;i++)p[i]=name==='roar'?p[i-1]*.92+Math.random()*.32-.16:Math.random()-.5
  // the buffer loops: ease the last few ms to zero so the wrap back to the first sample has no step
  const tail=Math.min(n>>1,Math.round(rate*.012))
  for(let i=0;i<tail;i++)p[n-1-i]*=i/tail
  return synth[name]=b
 }
 if(name==='ignite'){
  // igniter pop and crackle: a sharp low click, then a burst of sparse hot noise, about 0.15 s
  const n=Math.floor(rate*.16),b=ctx.createBuffer(1,n,rate),p=b.getChannelData(0)
  for(let i=0;i<n;i++){const u=i/rate;p[i]=Math.sin(6.2832*210*u)*Math.exp(-u*85)*.9+(Math.random()*2-1)*Math.exp(-u*24)*(Math.random()<.22?1:.12)}
  return synth[name]=b
 }
 if(name==='air'){
  // a seamless loop of noise for the leaf and whistle beds: a tail crossfaded into the head, so the wrap has no step
  const n=rate*6,f=Math.round(rate*.4),raw=new Float32Array(n+f)
  for(let i=0;i<raw.length;i++)raw[i]=Math.random()*2-1
  const b=ctx.createBuffer(1,n,rate),p=b.getChannelData(0)
  for(let i=0;i<n;i++)p[i]=raw[i]
  for(let i=0;i<f;i++){const k=i/f;p[i]=raw[i]*Math.sin(k*1.5708)+raw[n+i]*Math.cos(k*1.5708)}
  return synth[name]=b
 }
 // light foot sounds, synthesized once: a hard concrete tap, a metal panel tick, a takeoff scuff, a landing thump
 if(name==='tapConcrete'){
  const n=Math.floor(rate*.07),b=ctx.createBuffer(1,n,rate),p=b.getChannelData(0)
  for(let i=0;i<n;i++){const u=i/rate;p[i]=((Math.random()*2-1)*.7+Math.sin(6.2832*2300*u)*.5)*Math.exp(-u*170)*Math.min(1,u*2500)}
  return synth[name]=b
 }
 if(name==='tapMetal'){
  const n=Math.floor(rate*.14),b=ctx.createBuffer(1,n,rate),p=b.getChannelData(0)
  for(let i=0;i<n;i++){const u=i/rate;p[i]=(Math.sin(6.2832*1480*u)*.55+Math.sin(6.2832*2310*u)*.4+Math.sin(6.2832*3720*u)*.25+(Math.random()*2-1)*.15*Math.exp(-u*300))*Math.exp(-u*52)*Math.min(1,u*3000)}
  return synth[name]=b
 }
 if(name==='scuff'){
  const n=Math.floor(rate*.16),b=ctx.createBuffer(1,n,rate),p=b.getChannelData(0)
  for(let i=0;i<n;i++){const u=i/rate;p[i]=(Math.random()*2-1)*Math.min(1,u*90)*Math.exp(-u*24)}
  return synth[name]=b
 }
 if(name==='thump'){
  const n=Math.floor(rate*.2),b=ctx.createBuffer(1,n,rate),p=b.getChannelData(0)
  let ph=0
  for(let i=0;i<n;i++){const u=i/rate;ph+=6.2832*(62+70*Math.exp(-u*30))/rate;p[i]=(Math.sin(ph)*.9+(Math.random()*2-1)*.25*Math.exp(-u*60))*Math.exp(-u*22)*Math.min(1,u*900)}
  return synth[name]=b
 }
 if(name==='breath'){
  const n=Math.floor(rate*.8),b=ctx.createBuffer(1,n,rate),d=b.getChannelData(0)
  for(let i=0;i<n;i++)d[i]=Math.random()*2-1
  return synth[name]=b
 }
}
function forget(o,gain){active.delete(o);try{gain.disconnect()}catch{}}
export function unlock(){
 if(!ctx){
  // a playback latency hint gives the output a deeper buffer, which rides out a busy main thread without dropouts
  ctx=new AudioContext({latencyHint:'playback'})
  // build the synthesized buffers one per timer slot, not all at once
  ;['ignite','roar','breath','fuse','air','tapConcrete','tapMetal','scuff','thump'].forEach((n,i)=>setTimeout(()=>{try{build(n)}catch{}},120+i*90))
  for(let name of ['bail_click','wind','line_out','line_snap','step_wood','step_grass']){
   fetch('./audio/'+name+'.ogg').then(r=>r.arrayBuffer()).then(b=>ctx.decodeAudioData(b)).then(b=>{buffers[name]=b;if(name==="wind"&&windLevel)ambient(windLevel)}).catch(()=>{})
  }
 }
 if(ctx.state==='suspended')ctx.resume()
}
export function ambient(speed){
 windLevel=speed
 if(!ctx||!buffers.wind||localStorage.muted==='1')return
 if(!breeze){
  const source=ctx.createBufferSource(),filter=ctx.createBiquadFilter(),gain=ctx.createGain()
  source.buffer=buffers.wind;source.loop=true
  filter.type='lowpass';gain.gain.value=0
  source.connect(filter).connect(gain).connect(ctx.destination)
  source.onended=()=>forget(source,gain)
  active.set(source,gain);source.start()
  breeze={filter,gain,source}
 }
 const t=ctx.currentTime
 breeze.gain.gain.setTargetAtTime(Math.min(.115,speed*.012),t,.45)
 breeze.filter.frequency.setTargetAtTime(740+speed*98,t,.5)
 breeze.source.playbackRate.setTargetAtTime(.82+speed*.018,t,.5)
}
function fade(o,g,now){
 try{const p=g.gain;p.cancelScheduledValues(now);p.setValueAtTime(p.value,now);p.setTargetAtTime(0,now,.02);o.stop(now+.12)}catch{}
}
// fade every live sound out over about 0.1 s, then stop it; the wind slot is freed so a later ambient() starts a fresh loop
export function silence(){
 windLevel=0;breeze=null;bed=null
 if(!ctx){active.clear();return}
 const now=ctx.currentTime
 for(const [o,g] of active)fade(o,g,now)
}
// stop engine and effect sounds but let the wind carry on without a gap
export function stopEffects(){
 if(!ctx)return
 const now=ctx.currentTime
 for(const [o,g] of active)if((!breeze||o!==breeze.source)&&(!bed||!bed.srcs.includes(o)))fade(o,g,now)
}
// countdown tick: a short hardware beep scheduled on the audio clock, rising from 3 to 1
export function tick(n){
 if(!ctx||localStorage.muted==='1')return
 const now=ctx.currentTime+.005,o=ctx.createOscillator(),g=ctx.createGain()
 o.type='square';o.frequency.setValueAtTime(({3:740,2:880,1:1175})[n]||880,now)
 g.gain.setValueAtTime(0,now);g.gain.linearRampToValueAtTime(.07,now+.006);g.gain.setTargetAtTime(0,now+.05,.03)
 o.connect(g).connect(ctx.destination)
 active.set(o,g);o.onended=()=>forget(o,g);o.start(now);o.stop(now+.22)
}
export function play(name,v=1,rate=1,loop=false,duration,delay=0){
 if(!ctx||localStorage.muted==='1')return
 const gain=ctx.createGain(),now=ctx.currentTime+delay
 let o
 if(buffers[name]){
  o=ctx.createBufferSource();o.buffer=buffers[name];o.playbackRate.value=rate;o.loop=loop
 }else if(name==='roar'||name==='fuse'){
  o=ctx.createBufferSource();o.buffer=build(name);o.loop=true
 }else if(name==='ignite'){
  o=ctx.createBufferSource();o.buffer=build('ignite')
 }else{
  o=ctx.createOscillator();o.type='triangle';o.frequency.setValueAtTime(380*rate,now);o.frequency.exponentialRampToValueAtTime(55,now+.03);duration=.045
 }
 gain.gain.setValueAtTime(v,now)
 o.connect(gain);gain.connect(ctx.destination);active.set(o,gain)
 o.onended=()=>forget(o,gain);o.start(now)
 if(duration){gain.gain.setValueAtTime(v,now+duration*.75);gain.gain.exponentialRampToValueAtTime(.0001,now+duration);o.stop(now+duration)}
 return o
}
// a two-note call whistle ( "whee-whoo" ), synthesized: a sine that glides up then falls, a little vibrato, a breath of noise
export function whistle(v=.16){
 if(!ctx||localStorage.muted==='1')return
 const t=ctx.currentTime+.02,out=ctx.createGain(),o=ctx.createOscillator(),lfo=ctx.createOscillator(),depth=ctx.createGain()
 out.gain.value=0;out.connect(ctx.destination)
 o.type='sine';lfo.frequency.value=6.5;depth.gain.value=22;lfo.connect(depth).connect(o.frequency)
 const f=o.frequency
 f.setValueAtTime(1500,t);f.exponentialRampToValueAtTime(2550,t+.16);f.setValueAtTime(2550,t+.3)
 f.exponentialRampToValueAtTime(2700,t+.38);f.exponentialRampToValueAtTime(1650,t+.72)
 const g=out.gain
 g.setValueAtTime(0,t);g.linearRampToValueAtTime(v,t+.04);g.setValueAtTime(v,t+.26);g.linearRampToValueAtTime(v*.15,t+.33)
 g.linearRampToValueAtTime(v,t+.4);g.setValueAtTime(v*.9,t+.62);g.exponentialRampToValueAtTime(.0001,t+.78)
 o.connect(out)
 const n=ctx.createBufferSource(),bp=ctx.createBiquadFilter(),ng=ctx.createGain()
 bp.type='bandpass';bp.frequency.value=2400;bp.Q.value=3;ng.gain.value=.08
 n.buffer=build('breath');n.connect(bp).connect(ng).connect(out)
 for(const s of [o,lfo,n]){active.set(s,out);s.onended=()=>active.delete(s);s.start(t);s.stop(t+.8)}
 o.addEventListener('ended',()=>{try{out.disconnect()}catch{}})
}

// ---- nature bed: leaves rustling, a thin wind whistle at higher wind, the odd distant bird ----
// wind is the same value the grass and flight use, gust is the field's gust percent, near is 0..1 for how close the listener is
// to trees (falls with distance and altitude), hour is the solar hour. Called every frame, acts about 8 times a second.
const clamp01=x=>x<0?0:x>1?1:x
export function nature(wind,gust,near,hour){
 if(!ctx||!buffers.wind||localStorage.muted==='1'||!synth.air)return
 if(!bed){
  // one shared noise loop feeds both voices; each voice has its own filter and gain
  const src=ctx.createBufferSource();src.buffer=synth.air;src.loop=true
  const out=ctx.createGain();out.gain.value=0;out.connect(ctx.destination)
  const hp=ctx.createBiquadFilter(),bp=ctx.createBiquadFilter(),leaf=ctx.createGain(),mod=ctx.createGain()
  hp.type='highpass';hp.frequency.value=1800;bp.type='bandpass';bp.frequency.value=5200;bp.Q.value=.55;leaf.gain.value=0
  src.connect(hp).connect(bp).connect(leaf).connect(mod).connect(out);mod.gain.value=.65
  // the flutter of leaves: a slow wobble added to the leaf level at the audio rate, no per-frame work
  const lfo=ctx.createOscillator(),lfoD=ctx.createGain();lfo.frequency.value=.27;lfoD.gain.value=.3;lfo.connect(lfoD).connect(mod.gain)
  const wb=ctx.createBiquadFilter(),wg=ctx.createGain();wb.type='bandpass';wb.frequency.value=1250;wb.Q.value=14;wg.gain.value=0
  src.connect(wb).connect(wg).connect(out)
  src.start();lfo.start()
  const srcs=[src,lfo]
  for(const x of srcs)active.set(x,out)
  bed={out,leaf,wg,wb,srcs,lvl:0,wl:0}
  out.gain.setTargetAtTime(1,ctx.currentTime,.6)
  nextBird=ctx.currentTime+4+Math.random()*5
 }
 const t=ctx.currentTime
 if(t-bedAt<.12)return
 bedAt=t
 // gusts: two slow sines of different periods, deeper when the gust setting is high
 const g=(Math.sin(t*.37)*.6+Math.sin(t*.91+1.7)*.4)*.5+.5,swell=1+((gust||0)/100)*1.4*(g-.4)
 const w=Math.max(0,wind)*Math.max(.35,swell)
 const prox=clamp01(near)
 const leaf=Math.pow(clamp01(w/9),1.15)*.085*prox
 const whistle=Math.pow(clamp01((w-3.5)/9),1.6)*.034*prox
 bed.leaf.gain.setTargetAtTime(leaf,t,.35)
 bed.wg.gain.setTargetAtTime(whistle,t,.5)
 // the whistle drifts in pitch with the wind and the gust
 bed.wb.frequency.setTargetAtTime(900+w*55+g*260,t,.6)
 bed.lvl=leaf;bed.wl=whistle
 // a bird now and then: quiet, daytime, calm enough to hear it, and only near trees
 if(t>nextBird){
  nextBird=t+5+Math.random()*10
  if(hour>=5.5&&hour<=19.5&&w<8&&prox>.08)bird(prox)
 }
}
export function natureLevels(){return bed?{leaf:bed.lvl,whistle:bed.wl}:null}
// a short phrase of two to five notes, each a small sine glide, placed on the audio clock
function bird(prox){
 const t0=ctx.currentTime+.05,notes=2+Math.floor(Math.random()*4),base=2600+Math.random()*1900,pan=ctx.createStereoPanner?ctx.createStereoPanner():null
 const out=ctx.createGain();out.gain.value=.02*prox
 if(pan){pan.pan.value=Math.random()*1.6-.8;out.connect(pan).connect(ctx.destination)}else out.connect(ctx.destination)
 const trill=Math.random()<.35,up=Math.random()<.6
 for(let i=0;i<notes;i++){
  const t=t0+i*(trill?.075:.16+Math.random()*.05),len=trill?.05:.09+Math.random()*.05,o=ctx.createOscillator(),g=ctx.createGain()
  o.type='sine';const f=base*(1+(up?i:-i)*.05)
  o.frequency.setValueAtTime(f,t);o.frequency.exponentialRampToValueAtTime(f*(up?1.28:.78),t+len)
  g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(1,t+.012);g.gain.setTargetAtTime(0,t+len*.5,len*.25)
  o.connect(g).connect(out);o.start(t);o.stop(t+len+.08)
  o.onended=()=>{try{g.disconnect()}catch{}if(i===notes-1){try{out.disconnect();pan&&pan.disconnect()}catch{}}}
 }
}
// ---- footsteps: the sound is picked by the surface under the paw, the gain by the caller ----
// recorded slices (grass, wood) played fast so a person's step reads as a small light animal; the rest are the synthesized taps above
const SLICE={grass:['step_grass',[[.08,.26],[.46,.62],[.89,1.05],[1.26,1.42],[1.59,1.75]]],wood:['step_wood',[[.1,.22],[.61,.75],[1.12,1.24],[1.6,1.74],[2.11,2.21]]]}
let lastSlice=-1
export function step(kind,v=1,pan=0,delay=0){
 if(!ctx||localStorage.muted==='1'||v<.004)return null
 const now=ctx.currentTime+delay,g=ctx.createGain(),vary=.88+Math.random()*.24,rate=.93+Math.random()*.14
 let o,len=.12
 const sl=SLICE[kind]
 if(sl&&buffers[sl[0]]){
  let i;do i=Math.floor(Math.random()*5);while(i===lastSlice);lastSlice=i
  const [a,b]=sl[1][i];o=ctx.createBufferSource();o.buffer=buffers[sl[0]]
  const r=(kind==='grass'?1.55:1.4)*rate;o.playbackRate.value=r
  len=Math.min(.17,(b-a)/r)
  o.connect(g);g.gain.setValueAtTime(0,now);g.gain.linearRampToValueAtTime(v*vary,now+.004);g.gain.setTargetAtTime(0,now+len*.55,len*.2)
  o.start(now,a,len+.1);o.stop(now+len+.12)
 }else{
  const name=kind==='metal'?'tapMetal':kind==='thump'?'thump':kind==='scuff'?'scuff':'tapConcrete'
  const buf=build(name);if(!buf)return null
  o=ctx.createBufferSource();o.buffer=buf;o.playbackRate.value=rate*(kind==='metal'?1.08:1)
  o.connect(g);g.gain.setValueAtTime(v*vary,now)
  len=buf.duration/o.playbackRate.value;o.start(now);o.stop(now+len+.02)
 }
 let tail=g
 if(ctx.createStereoPanner&&pan){const p=ctx.createStereoPanner();p.pan.value=pan;g.connect(p);tail=p}
 tail.connect(ctx.destination);active.set(o,g)
 o.onended=()=>{active.delete(o);try{g.disconnect();if(tail!==g)tail.disconnect()}catch{}}
 return o
}
