let ctx,breeze,windLevel=0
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
  ;['ignite','roar','breath','fuse'].forEach((n,i)=>setTimeout(()=>{try{build(n)}catch{}},120+i*90))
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
 windLevel=0;breeze=null
 if(!ctx){active.clear();return}
 const now=ctx.currentTime
 for(const [o,g] of active)fade(o,g,now)
}
// stop engine and effect sounds but let the wind carry on without a gap
export function stopEffects(){
 if(!ctx)return
 const now=ctx.currentTime
 for(const [o,g] of active)if(!breeze||o!==breeze.source)fade(o,g,now)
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
