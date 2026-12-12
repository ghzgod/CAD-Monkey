let ctx,breeze,windLevel=0
const buffers={},active=new Set()
export function unlock(){
 if(!ctx){ctx=new AudioContext()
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
  source.onended=()=>{active.delete(source);gain.disconnect()}
  active.add(source);source.start()
  breeze={filter,gain,source}
 }
 const t=ctx.currentTime
 breeze.gain.gain.setTargetAtTime(Math.min(.115,speed*.012),t,.45)
 breeze.filter.frequency.setTargetAtTime(740+speed*98,t,.5)
 breeze.source.playbackRate.setTargetAtTime(.82+speed*.018,t,.5)
}
export function silence(){windLevel=0;breeze=null;for(let o of active)try{o.stop()}catch{}active.clear()}
export function play(name,v=1,rate=1,loop=false,duration,delay=0){
 if(!ctx||localStorage.muted==='1')return
 const gain=ctx.createGain(),now=ctx.currentTime+delay
 let o
 if(buffers[name]){
  o=ctx.createBufferSource();o.buffer=buffers[name];o.playbackRate.value=rate;o.loop=loop
 }else if(name==='roar'||name==='fuse'){
  o=ctx.createBufferSource()
  const b=ctx.createBuffer(1,ctx.sampleRate*3,ctx.sampleRate),p=b.getChannelData(0)
  for(let i=1;i<p.length;i++)p[i]=name==='roar'?p[i-1]*.92+Math.random()*.32-.16:Math.random()-.5
  o.buffer=b;o.loop=true
 }else{
  o=ctx.createOscillator();o.type='triangle';o.frequency.setValueAtTime(380*rate,now);o.frequency.exponentialRampToValueAtTime(55,now+.03);duration=.045
 }
 gain.gain.setValueAtTime(v,now)
 o.connect(gain);gain.connect(ctx.destination);active.add(o)
 o.onended=()=>{active.delete(o);gain.disconnect()};o.start(now)
 if(duration){gain.gain.setValueAtTime(v,now+duration*.75);gain.gain.exponentialRampToValueAtTime(.0001,now+duration);o.stop(now+duration)}
 return o
}
