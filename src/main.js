import './style.css'
import './panels.css'
import {$,nav,home,I,btn,ib,esc,select,slider,num,toggle,modal,toast} from './ui.js'
import {engine,hangarView} from './renderer.js'
import {defaults,filaments,motors} from './physics.js'
import {falconHash} from './falcon.js'
import {roles} from './import.js'
import {geometry} from './measure.js'
import {tube,lathe,fin,move} from './shapes.js'
import {unlock,play,silence} from './audio.js'
import {createField} from './field.js'
import {RESUME_KEY,putFiles,getFiles,readResume} from './resume.js'
const state={page:'home',dark:localStorage.dark==='1',muted:localStorage.muted==='1',s:{...defaults},model:null}
let resuming=true,lastRecord=''
let gpu,viewer,field,serial=0,revision=0,history=[],redo=[],original,loading=false
const log=JSON.parse(localStorage.flights||'[]')
const fileInput=$('#files'),dialog=$('dialog')
const worker=new Worker(new URL('./worker.js',import.meta.url),{type:'module'})
const jobs=new Map()
worker.onmessage=({data:{id,progress,error,result}})=>{
 const job=jobs.get(id);if(!job)return
 if(progress){job.progress?.(progress);return}
 jobs.delete(id);error?job.reject(Error(error)):job.resolve(result)
}
worker.onerror=e=>{for(let job of jobs.values())job.reject(Error(e.message));jobs.clear()}
const metadata=()=>state.model.parts.map(({p,...m})=>m)
function request(task,data={},progress){
 const id=++serial
 return new Promise((resolve,reject)=>{
  jobs.set(id,{resolve,reject,progress})
  worker.postMessage({id,task,...(task==='open'?{}:{parts:metadata(),s:state.s}),...data})
 })
}
const viewDefaults=()=>({layout:'Assembled',explode:0,iso:null,selected:null,markers:true,printed:false,cut:false,tab:'parts',right:'print',mobile:''})
const stop=()=>{viewer?.close();viewer=null;field?.close();field=null;silence();dialog.close()}
const pref=()=>{document.documentElement.classList.toggle('dark',state.dark);localStorage.dark=+state.dark;localStorage.muted=+state.muted;nav(state)}
function screen(page){
 stop();state.page=page;document.body.dataset.page=page;$('footer').innerHTML='';pref();window.scrollTo(0,0)
 saveResume()
}
// where she is, written about once a second and at once when the page is hidden or left
function saveResume(){
 if(resuming)return
 try{
  let rec={v:1,page:'home'}
  if(state.model&&state.page!=='home'){
   if(state.page==='field'&&!field)return
   const {layout,explode,tab,right}=state.view
   rec={v:1,page:state.page,model:{kind:state.model.hash===falconHash?'sample':'file',hash:state.model.hash},s:state.s,pad:field?.pad()||state.pad||null,view:{layout,explode,tab,right}}
   if(state.page==='field')rec.field=field.snapshot()
  }
  const text=JSON.stringify(rec)
  if(text!==lastRecord){localStorage.setItem(RESUME_KEY,text);lastRecord=text}
 }catch{}
}
setInterval(saveResume,1000)
addEventListener('pagehide',saveResume)
addEventListener('beforeunload',saveResume)
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')saveResume()})
// A newer deployed build: a bar with one Refresh button that saves her place, fetches the new files and reloads into them
let updateShown=false,updateBusy=false
async function checkUpdate(){
 if(updateShown||updateBusy||!navigator.onLine)return
 updateBusy=true
 try{
  const r=await fetch('./version.json?t='+Date.now(),{cache:'no-store'})
  if(!r.ok)return
  const {build}=await r.json()
  if(!build||build===__BUILD__)return
  updateShown=true
  const bar=document.createElement('div')
  bar.className='update';bar.setAttribute('role','status')
  bar.innerHTML='<span>A new version of CAD Monkey is ready.</span><button type="button" aria-label="Refresh to load the new version, you stay where you are">Refresh</button>'
  bar.querySelector('button').onclick=async()=>{
   saveResume();resuming=true
   // revalidate the page itself so the reload cannot come back from cache with the old script names
   try{await fetch(location.href.split('#')[0],{cache:'reload'})}catch{}
   location.reload()
  }
  document.body.append(bar)
 }catch{}finally{updateBusy=false}
}
setInterval(checkUpdate,60000)
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')checkUpdate()})
addEventListener('focus',checkUpdate)
addEventListener('online',checkUpdate)
setTimeout(checkUpdate,5000)
function start(){screen('home');home(state.model)}
const editable=['x','y','z','a','role','color','ignored','manual','removed','angle','hinged','axis','pivot','name','ballast']
function snapshot(){
 return state.model.parts.map((m,i)=>m.virtual?{...m,p:[...m.p]}:Object.fromEntries(editable.map(k=>[k,m[k]])))
}
function restore(data){
 state.model.parts=original.map((m,i)=>({...m,...data[i]})).concat(data.slice(original.length).map(m=>({...m,p:new Float32Array(m.p)})))
 state.view.selected=state.view.iso=null
}
function remember(){
 if(!state.model)return
 try{localStorage.setItem('cm4:'+state.model.hash,JSON.stringify({s:state.s,parts:snapshot()}))}catch{toast('Storage full. Changes are in memory.')}
}
function push(){history.push(snapshot());if(history.length>35)history.shift();redo=[]}
function progress({message,value}){if($('#status')){$('#status').textContent=message;$('progress').value=value;$('#pct').textContent=Math.round(value*100)+'%'}}
async function openModel(files,resume){
 if(loading||files&&!files.length)return
 loading=true
 modal('Opening model','<div class="row"><span id="status">Reading files</span><strong id="pct">0%</strong></div><progress max="1" value="0"></progress><p>Processing locally on this device.</p>')
 try{
  const startTime=performance.now()
  const model=await request('open',{files,url:new URL('./dragon.cm',location.href).href},progress)
  if(!dialog.open)return
  const elapsed=performance.now()-startTime
  const stored=JSON.parse(localStorage.getItem('cm4:'+model.hash)||'null')
  state.pad=null;state.model=model;state.view=viewDefaults();state.s={...defaults,...stored?.s,ride:false};history=[];redo=[]
  delete state.s.canopy;original=model.parts.map(m=>({...m}))
  if(resume){Object.assign(state.s,resume.s);state.pad=resume.pad||null;Object.assign(state.view,resume.view)}
  else if(files&&model.hash!==falconHash)putFiles(model.hash,files).catch(()=>{})
  if(stored)restore(stored.parts)
  progress({message:'Preparing hangar',value:1})
  state.r=await request('rate')
  try{gpu=await engine()}catch(e){console.warn(e);gpu=(await import('./fallback.js')).fallback()}
  gpu.clear()
  if(dialog.open){
   if(resume?.page==='field'){dialog.close();await launchField(resume.field);return}
   showHangar()
  }
  if(files&&!resume)toast(model.parts.reduce((n,m)=>n+m.triangles,0).toLocaleString()+' triangles · '+(elapsed/1000).toFixed(2)+' s')
 }finally{loading=false}
}
const tabs=(key,val,items)=>`<div class="seg">${items.map(a=>btn(key+'|'+a,null,a,a===val?'active':'')).join('')}</div>`
function showHangar(){
 screen('hangar')
 const {model,view:v}=state
 $('main').innerHTML=`<section class="workshop">
 <div class="topline bar"><div class="group">${ib('home','ArrowLeft','Back to start')}<h2>${esc(model.name)}</h2></div>
 <div class="group">${btn('batch','ChartNoAxesColumn','Fly 100','batchBtn')}${btn('field','','Launch field '+I('ArrowRight'),'primary')}</div></div>
 <aside class="left"></aside>
 <div class="stage grid">
 <canvas tabindex="0" aria-label="Model view. Arrow keys orbit. Drag to rotate, Shift and drag to pan."></canvas>
 <div class="stageTop"></div>
 <span id="cg" class="marker"><i></i>CG</span><span id="cp" class="marker"><i></i>CP</span>
 <div class="zoom">${ib('in','ZoomIn','Zoom in')}${ib('out','ZoomOut','Zoom out')}${ib('fit','Maximize','Fit model')}</div>
 <div class="stageBottom"></div>
 <div class="smallnav">${btn('mobileL','Layers','Parts')}${btn('mobileR','SlidersHorizontal','Settings')}</div>
 </div>
 <aside class="right"></aside></section>`
 v.mobile='';panels()
 viewer=hangarView(gpu,$('canvas'),()=>state,i=>{v.selected=i;v.mobile='left';panels()})
}
function left(){
 const {model,view:v,r}=state
 const line=(m,i)=>`<button data-a="part|${i}" class="part ${v.selected===i?'chosen':''}"><i style="background:${m.color}"></i><span>${esc(m.name)}</span>${m.removed?I('EyeOff',15):m.manual?I('TriangleAlert',14):'<em>'+r.mat[i].toFixed(1)+' g</em>'}</button>`
 const m=model.parts[v.selected]
 const remaining=model.parts.filter(m=>m.ignored)
 $('.left').innerHTML=`<div class="sidehead bar"><h3>Assembly</h3><div class="group">${ib('undo','Undo2','Undo','',history.length?'':'disabled')}${ib('redo','Redo2','Redo','',redo.length?'':'disabled')}${ib('hideSide','X','Close parts','smallOnly')}</div></div>
 ${m?`<div class="pad edit"><div class="bar">${btn('unpart','ChevronLeft','All parts','textButton')}<small>${Math.round(m.confidence*100)}% match</small></div>
 <h3>${esc(m.name)}</h3><p>${m.triangles.toLocaleString()} triangles · ${r.mat[v.selected].toFixed(1)} g</p>
 ${select('part.role',m.role,roles,'Role')}<label class="row">Paint<input type="color" value="${m.color}" data-k="part.color"></label>
 ${btn('isolate','Focus',v.iso!=null?'Show all parts':'Isolate part','full')}
 <h4>Placement · mm</h4>
 <div class="axes">${['x','y','z'].map(k=>num('part.'+k,+m[k].toFixed(2),k.toUpperCase(),.1)).join('')}</div>
 ${num('part.a',m.a,'Rotation °',1)}${btn('snap','Crosshair','Snap to joint','full')}${m.manual?btn('confirm','Check','Confirm placement','primary full'):''}
 <h4>Flight configuration</h4>${toggle('part.removed',m.removed,'Remove before flight')}${toggle('hinge',!!m.hinged||!!m.angle,'Hinge')}
 ${m.angle||m.hinged?slider('part.angle',m.angle||0,'Angle',-180,180,1,'°')+['pivot','axis'].map((k,j)=>'<small>'+k+'</small><div class="axes">'+[0,1,2].map(n=>num(k+'.'+n,(m[k]||[0,j,0])[n],'XYZ'[n],.1)).join('')+'</div>').join(''):''}
 ${btn('ignore','EyeOff',m.ignored?'Restore part':'Ignore part','full')}</div>`:
 `<div class="partgroup"><div class="bar"><small>Parts (${model.parts.length-remaining.length})</small><small>Mass</small></div>
 ${model.parts.map((m,i)=>m.ignored?'':line(m,i)).join('')}
 ${remaining.length?`<details><summary>Ignored (${remaining.length})</summary>${model.parts.map((m,i)=>m.ignored?line(m,i):'').join('')}</details>`:''}</div>`}
 <div class="sidefoot">${btn('layout|Display','RotateCcw','Original layout','full')}</div>`
}
function right(){
 const {r,view:v,s}=state
 const issueList=r.issues.map(a=>`<div class="problem"><small>${a.severity}</small><div>${a.text}</div>${btn('fix|'+a.fix,'Plus',a.fix)}</div>`).join('')
 $('.right').innerHTML=`<div class="sidehead bar"><h3>Flight setup</h3>${ib('hideSide','X','Close setup','smallOnly')}</div><div class="pad setup">
 <div class="rating"><div class="grade ${r.score<70?'poor':''}">${r.grade}</div><div><small>Flight rating</small><strong>${r.score} <em>/ 100</em></strong></div>${btn('issues',r.issues.length?'TriangleAlert':'Check',r.issues.length?r.issues.length+' checks':'Checks',r.issues.length?'alert':'ok')}</div>
 ${Object.entries(r.scores).map(([k,v])=>`<div class="score"><span>${k}</span><div><i style="width:${v}%"></i></div><b>${Math.round(v)}</b></div>`).join('')}
 <h4>Print settings</h4>
 ${select('filament',s.filament,Object.keys(filaments),'Filament')}${slider('infill',s.infill,'Infill',0,100,1,'%')}${slider('walls',s.walls,'Walls',1,8)}${select('layer',s.layer,[.08,.12,.16,.2,.24,.28,.32,.4].map(v=>[v,v+' mm']),'Layer height')}
 <h4>Motor & recovery</h4>
 <button class="motorBtn" data-a="motors">${I('Rocket',19)}<span>${r.motor.brand} ${r.motor.id}</span>${I('ChevronRight')}</button>
 ${select('count',s.count,[[1,'Single'],[2,'Dual'],[3,'Triple']],'Engines')}
 ${select('deploy',s.deploy,r.motor.delays.length?['Apogee','Motor delay']:['Apogee'],'Deployment')}
 ${s.deploy==='Motor delay'?select('delay',s.delay,r.motor.delays.map(t=>[t,t+' s']),'Delay'):''}
 ${select('chute',s.chute,[[0,'Auto · '+r.auto+' mm'],...[150,200,250,300,350,400,450,500,600,700,800,1000,1200,1500,2000].map(v=>[v,v+' mm'])],'Parachute')}
 <details><summary>Advanced settings</summary>${select('cord',s.cord,['Nylon','Elastic'],'Shock cord')}${slider('orientation',s.orientation,'Layer angle',0,90,1,'°')}${num('cant',s.cant,'Fin cant °',.1,-5,5)}${toggle('retained',s.retained,'Motor retained')}${num('seed',s.seed,'Seed',1,1,999999999)}</details>
 ${btn('batch','ChartNoAxesColumn','Fly 100','full smallOnly')}</div>`
}
function panels(){
 if(state.page!=='hangar')return
 const {r,s,view:v}=state
 const scroll=['.left','.right'].map(k=>$(k).scrollTop)
 left();right()
 for(const [i,k] of ['left','right'].entries()){$('.'+k).classList.toggle('shown',v.mobile===k);$('.'+k).scrollTop=scroll[i]}
 $('.stageTop').innerHTML=tabs('layout',v.layout,['Display','Assembled','Flight'])
 $('.stageBottom').innerHTML=`<div class="tools">${ib('cut','Slice','Section cut',v.cut?'active':'')}${ib('markers','Target','CG and CP markers',v.markers?'active':'')}<i></i>${btn('printLook','Palette',v.printed?'As printed':'Finished','textButton')}</div><label class="explode">Explode<input type="range" min="0" max="100" step="1" data-k="explode" value="${v.explode*100}" ${v.layout==='Display'?'disabled':''}></label>`
 $('footer').innerHTML=`<div><b class="light"></b>${gpu.software?'Software GPU':gpu.cpu?'Basic view':'WebGPU'}</div><div>Length <strong>${Math.round(r.L*1000)} mm</strong></div><div>Diameter <strong>${(r.d*1000).toFixed(1)} mm</strong></div><div>Mass <strong>${r.launch.toFixed(1)} g</strong></div><div>Margin <strong>${r.margin.toFixed(2)} cal</strong></div><div class="tip">${I('Mouse',15)} Orbit · Scroll to zoom</div>`
 viewer?.draw()
}
async function refresh(){
 const i=++revision
 remember()
 const r=await request('rate')
 if(i===revision){state.r=r;panels()}
}
function edit(k,val){
 const {view:v,model,s}=state,m=model.parts[v.selected]
 if(k==='explode'){v.explode=val/100;viewer.draw();return}
 if(k.includes('.')||k==='hinge'){
  push()
  const [a,b]=k.split('.')
  if(a==='part')m[b]=val
  else if(a==='hinge'){m.hinged=val;m.angle=val?30:0}
  else {m[a]=[...(m[a]||(a==='axis'?[0,1,0]:[0,0,0]))];m[a][b]=val}
 }else s[k]=val
 return refresh()
}
function checks(){
 const {r}=state
 modal('Preflight checks',`<p>Simulation estimates only. Confirm all dimensions, materials and flight conditions independently.</p>
 ${r.issues.length?r.issues.map(a=>`<div class="problem"><small>${a.severity}</small><div>${a.text}</div>${btn('fix|'+a.fix,'Plus',a.fix)}</div>`).join(''):'<p class="ok">No issues flagged by the current checks.</p>'}
 <h4>Flight configuration</h4>
 ${[['Launch mass',r.launch.toFixed(1)+' g'],['CG from base',r.cg.toFixed(1)+' mm'],['CP from base',r.cp.toFixed(1)+' mm'],['Mount bore',r.mountDia.toFixed(1)+' mm'],['Thrust / weight',r.tw.toFixed(1)],['Flutter estimate',isFinite(r.fl)?Math.round(r.fl)+' m/s':'None'],['Mount temperature',r.heat.toFixed(0)+' °C'],['Descent estimate',r.descent.toFixed(1)+' m/s']].map(([k,v])=>`<div class="row">${k}<b>${v}</b></div>`).join('')}`)
}
function fix(role){
 dialog.close()
 const {model,s,r,view:v}=state
 if(role==='Motor')return picker()
 if(role==='Assembly'){v.mobile='left';v.selected=model.parts.findIndex(m=>m.manual);panels();return}
 push()
 const R=r.d*500,L=r.L*1000,d=r.motor.dia
 const add=(name,role,p,z,other={})=>{
  const m=geometry({name,role,p:new Float32Array(p),x:0,y:0,a:0,z,stage:0,layout:[0,0,z,0],confidence:1,virtual:true,color:'#45abc8',...other})
  model.parts.push(m)
 }
 if(role==='Nose cone')add('Virtual nose',role,lathe([[R,0],[0,R*4],[0,R*3.86],[R-1,0]]),L,{r:R})
 if(role==='Nose weight')add('Nose weight','Decor',tube(R*.58,8),L-3*R,{ballast:Math.ceil(Math.max(1,(r.cp+3*R-r.cg)*r.launch/Math.max(R,L-6*R-r.cp)))})
 if(role==='Fins')for(let i=0;i<4;i++)add('Virtual fin '+(i+1),'Fin',fin(R,2.4*R,R*4),0,{a:i*90,root:R*4,tip:R*2.12,span:2.4*R,thickness:2})
 if(role==='Launch lug')add('Virtual guide',role,tube(4,26,3),.25*L,{x:R+4})
 if(role==='Body tube')add('Recovery bay',role,tube(R,80,Math.max(0,R-1)),L,{r:R})
 if(role==='Motor mount'){
  model.parts.filter(m=>m.role===role).forEach(m=>m.removed=true)
  const dr=s.count===1?0:d*(s.count===2?.51:.59)
  for(let i=0;i<s.count;i++)add('Virtual motor tube',role,tube(d/2+1.4,r.motor.length,d/2+.18),0,{bore:d/2+.18,x:dr*Math.cos(2*Math.PI*i/s.count),y:dr*Math.sin(2*Math.PI*i/s.count)})
  for(let z of [1,r.motor.length-6])if(R>d/2+dr+1.5)add('Virtual ring','Centring ring',tube(R-1,4,d/2+dr+1.4),z)
 }
 v.layout='Flight';v.iso=v.selected=null;refresh()
}
let rows=[],hideWeak=true,sort='peak',goal='Highest'
async function picker(){
 modal('Motor library','Calculating flight estimates…','wide')
 rows=await request('motors')
 if(dialog.open)showRows()
}
function showRows(){
 const list=rows.filter(m=>!hideWeak||!m.reason).sort((a,b)=>b[sort]-a[sort])
 const groups=[...new Set(list.map(m=>m.cls))]
 modal('Motor library',`<div class="bar picker">${select('sort',sort,[['peak','Best apogee'],['speed','Top speed'],['impulse','Impulse'],['tw','Thrust / weight']],'Sort by')}${toggle('hideWeak',hideWeak,'Hide motors that can’t fly')}</div>
 <div class="bar picker">${select('goal',goal,['Highest','Safest','Gentlest','Fastest'],'Goal')}${btn('auto','Target','Auto pick','primary')}</div>
 <div class="table"><div class="mrow"><span>Motor</span><span>Apogee</span><span>Speed</span><span>Impulse</span><span>T / W</span><span>Delay</span></div>
 ${groups.map(g=>`<h4>Class ${g}</h4>`+list.filter(m=>m.cls===g).map(m=>`<button data-a="motor|${m.id}" class="mrow ${state.s.motor===m.id?'chosen':''}"><span>${m.brand} ${m.id}<i style="width:${m.length*.15+1}px;height:${m.dia*.15+1}px"></i><em>${m.dia} × ${m.length} mm ${m.over?'· +'+Math.round(m.over)+' mm aft':''}</em>
 ${m.reason?'<em class="alert">'+m.reason+'</em>':!m.fit?'<em>Mount change</em>':''}</span><span>${Math.round(m.peak)} m</span><span>${Math.round(m.speed)} m/s</span><span>${m.impulse.toFixed(1)} Ns</span><span>${m.tw.toFixed(1)}</span><span>${m.delays.join(' / ')||'Plugged'}</span></button>`).join('')).join('')||'<p>No motors match the current filters. Turn off filtering to review all motors.</p>'}</div>
 <p>Simulated with apogee deployment. Motor data from ThrustCurve.org. ${state.s.size>1?'Game estimates at '+state.s.size+'× with virtual propulsion.':''} Review fit and preflight checks after selection.</p>`,'wide')
}
function pick(id){
 if(!id){toast('No suitable motor in this configuration');return}
 state.s.motor=id;const m=motors.find(m=>m.id===id)
 state.s.delay=m.delays[0]||0;if(!m.delays.length)state.s.deploy='Apogee'
 dialog.close();return refresh().then(()=>field?.rated())
}
async function batch(){
 modal('Fly 100','<div class="row"><span id="status">Simulating</span><b id="pct">0%</b></div><progress max="1" value="0"></progress>')
 const f=await request('batch',{},progress)
 if(!dialog.open||!$('progress'))return
 const scale=93/Math.max(1,f.axes[0]),point=([x,y])=>`<circle cx="${(x-f.x)*scale}" cy="${(y-f.y)*scale}" r="2.6" fill="currentColor"/>`
 modal('100 simulated flights',`<p>First seed ${state.s.seed}. ${state.s.size>1?'Game scale '+state.s.size+'× with virtual propulsion.':''} Ellipse shows estimated 95% landing dispersion, centred on the mean.</p><svg class="grid" viewBox="-145 -110 290 220" width="100%" height="230"><ellipse rx="${f.axes[0]*scale}" ry="${f.axes[1]*scale}" transform="rotate(${f.angle*180/Math.PI})" fill="#ff66221a" stroke="var(--hot)"/>${f.points.map(point).join('')}</svg>
 <div class="row">Apogee (mean ± σ)<b>${f.mean.toFixed(1)} ± ${f.sigma.toFixed(1)} m</b></div><div class="row">Ellipse radii<b>${f.axes.map(v=>v.toFixed(1)).join(' × ')} m</b></div><div class="row">Mean landing (X, Y)<b>${f.x.toFixed(1)}, ${f.y.toFixed(1)} m</b></div><div class="row">Failure rate<b>${f.fail}%</b></div>`)
}
function showLog(){
 modal('Flight log',log.length?log.map((f,i)=>`<div class="logItem"><small>${esc(f.date)} · SEED ${f.s.seed}</small><h3>${esc(f.name)} · ${f.s.motor}${f.s.size>1?' · Game scale '+f.s.size+'×':''}</h3><div class="row">${f.peak.toFixed(1)} m apogee · ${f.speed.toFixed(1)} m/s <strong class="${f.failed?'alert':'ok'}">${f.failed?'Failed':'Landed'}</strong></div><details><summary>Events</summary>${f.events.map(e=>`<div class="row">${esc(e.label)}<b>${e.t.toFixed(2)} s</b></div>`).join('')}</details>
 ${f.hash===state.model?.hash?`<div class="group">${btn('again|'+i,'RotateCcw','Fly again')}${btn('newseed|'+i,'Shuffle','New seed')}</div>`:'<p>Load this model to fly again.</p>'}</div>`).join(''):'<p>Completed flights will appear here with their seed, telemetry and event times.</p>'+(!state.model?btn('sample','Rocket','Try the sample','primary'):''),'log')
}
async function launchField(resume){
 screen('field')
 state.view.mobile=''
 field=await createField({state,gpu,request,remember,resume,motors:picker,back:showHangar,finish(f){
  log.unshift({date:new Date().toLocaleString(),s:{...state.s},parts:snapshot(),hash:state.model.hash,name:state.model.name,peak:f.peak,speed:f.maxSpeed,failed:f.failed,events:f.events})
  log.splice(20)
  try{localStorage.flights=JSON.stringify(log)}catch{toast('Flight recorded for this session')}
 }})
}
function downloads(){
 modal('Downloads',`<h3>Game and source</h3><p>Includes the playable build, sample, assets and setup instructions. Personal flight data stays in your browser.</p><p class="downloads"><a href="./cad-monkey.zip" download>Download project</a></p><h3>Personal save</h3><p>${state.model?esc(state.model.name):'Open a model to include its edits.'} · ${log.length} logged flights</p><p>Save your setup, pad and log as JSON. Loading returns you to the hangar. Reopen any custom model files first. Flights in progress and uploaded files are excluded.</p><div class="group">${btn('savegame','Download','Save game','primary')}${btn('loadgame','Upload','Load save')}</div>`)
}
function saveGame(){
 const active=state.model&&{hash:state.model.hash,s:state.s,parts:snapshot(),pad:field?.pad()||state.pad}
 const a=document.createElement('a')
 a.href=URL.createObjectURL(new Blob([JSON.stringify({format:'cad-monkey/1',active,log,dark:state.dark,muted:state.muted})],{type:'application/json'}))
 a.download='cad-monkey-save.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000)
}
const saves=document.createElement('input')
saves.type='file';saves.accept='.json';saves.hidden=true;document.body.append(saves)
saves.onchange=async()=>{
 const file=saves.files[0];saves.value=''
 if(!file)return
 try{
  function check(ok){if(!ok)throw Error('Invalid or incompatible CAD Monkey save.')}
  check(file.size<64*1024*1024)
  const data=JSON.parse(await file.text(),(k,v)=>{
   check(!['__proto__','prototype','constructor'].includes(k))
   if(typeof v==='number')check(Number.isFinite(v))
   if(typeof v==='string'&&!['date','name'].includes(k))check(!/[<>"'&]/.test(v))
   return v
  })
  const {active,log:rows}=data
  check(data.format==='cad-monkey/1'&&Array.isArray(rows)&&rows.length<=20)
  for(const entry of [...rows,...(active?[active]:[])]){
   check(typeof entry.hash==='string'&&Array.isArray(entry.parts)&&entry.s)
   const s=entry.s=Object.fromEntries(Object.entries(defaults).map(([k,v])=>[k,entry.s[k]??v]))
   check(Object.keys(defaults).every(k=>typeof s[k]===typeof defaults[k]))
   check(motors.some(m=>m.id===s.motor)&&Object.hasOwn(filaments,s.filament)&&[1,2,3].includes(s.count)&&s.size>=1&&s.size<=1000)
   for(const m of entry.parts){
    check(m&&typeof m==='object'&&(!m.color||/^#[\da-f]{6}$/i.test(m.color)))
    if(m.virtual)check(Array.isArray(m.p)&&m.p.length%9===0&&m.p.every(Number.isFinite))
    else check(Object.keys(m).every(k=>editable.includes(k)))
   }
   if(entry!==active)check(Number.isFinite(entry.peak)&&Number.isFinite(entry.speed)&&Array.isArray(entry.events)&&entry.events.every(e=>typeof e.label==='string'&&Number.isFinite(e.t)))
  }
  if(active){
   check(!active.pad||Array.isArray(active.pad)&&active.pad.length===3&&active.pad.every(Number.isFinite)&&active.pad[2]===0)
   if(active.hash===falconHash&&state.model?.hash!==falconHash)await openModel()
   if(active.hash!==state.model?.hash)throw Error('Open the matching model files first, then load this save.')
   check(active.parts.length>=original.length&&active.parts.slice(original.length).every(m=>m.virtual))
   const previous=snapshot(),old=state.s
   try{restore(active.parts);state.s=active.s;state.r=await request('rate')}
   catch(e){restore(previous);state.s=old;throw e}
   state.pad=active.pad;history=[];redo=[];remember()
  }
  const combined=new Map([...rows,...log].map(f=>[JSON.stringify([f.hash,f.date,f.s.seed,f.peak]),f]))
  log.splice(0,log.length,...[...combined.values()].slice(0,20))
  state.dark=!!data.dark;state.muted=!!data.muted
  if(active)showHangar();else start()
  try{localStorage.flights=JSON.stringify(log);toast('Save loaded')}catch{toast('Loaded for this session only')}
 }catch(e){error(e)}
}
async function action(code){
 const [a,k]=code.split('|'),{model,view:v,s,r}=state
 if(a==='downloads')return downloads()
 if(a==='savegame')return saveGame()
 if(a==='loadgame')return saves.click()
 if(a==='home')return start()
 if(a==='close')return dialog.close()
 if(a==='theme'||a==='sound'){
  if(a==='theme')state.dark=!state.dark
  else {state.muted=!state.muted;if(state.muted)silence()}
  pref();if(a==='sound')field?.audio();return
 }
 if(a==='help')return modal('CAD Monkey',`<h3>Import a rocket</h3><p>Drop one or more STL, 3MF or OBJ files. STL and OBJ dimensions are read in millimetres. Files are processed locally. Use the sample to try the supplied Crew Dragon kit.</p><h3>Inspect the assembly</h3><p>Drag to orbit, Shift-drag to pan and scroll to zoom. Select a part to edit its position, paint or flight pose. Blue marks the centre of gravity (CG), orange the centre of pressure (CP).</p><h3>Fly the simulation</h3><p>Use Scale to resize the rocket and motor. Cabin gives the sample a person-sized diameter. Above 1× the motor is fictional and the print checks stay at original size. Hold Launch for three seconds with a mouse, touch, Space or Enter. Release early or press Esc to cancel. C cycles cameras. Reset returns to the pad.</p><h3>Walk the yard</h3><p>Hold W or S to walk forward or backward and A or D to move sideways. Turn with Q/E or the left and right arrows. Drag to look around, or use the up and down arrows to look vertically. Hold Shift to run. The on-screen buttons can be held together. Press P or Place pad to move your rocket to the ring on open ground. Pick Back patio from the viewpoint list. R turns you around to face the white arbor.</p><h3>About this prototype</h3><p>Flight and material predictions are estimates. Do not rely on this simulation to certify a real launch or print. The model preset is inferred from the STL and reference video. The yard is reconstructed from photographs and aerial imagery. Dimensions are approximate.</p><small>Tidewater · Poly Haven · ThrustCurve.org</small><small>Imagery: USDA, USGS The National Map</small><p class="downloads"><a href="./cad-monkey.zip" download>Download project</a><a href="./validation.txt" target="_blank" rel="noopener">Test report</a></p>`)
 if(a==='log')return showLog()
 if(a==='again'||a==='newseed'){
  dialog.close();restore(log[k].parts);state.s={...defaults,...log[k].s}
  if(a==='newseed')state.s.seed=Math.floor(Math.random()*9e6+1)
  await refresh();return launchField()
 }
 if(a==='browse')return fileInput.click()
 if(a==='sample')return openModel()
 if(a==='resume'||a==='back')return showHangar()
 if(a==='field')return launchField()
 if(a==='motor'&&dialog.open)return pick(k)
 if(a==='auto'&&dialog.open&&rows.length){
  const by=m=>({Highest:m.peak,Fastest:m.speed,Safest:Math.min(m.margin,2)*10-Math.abs(10-m.tw),Gentlest:-m.tw})[goal]
  return pick(rows.filter(m=>!m.reason).sort((a,b)=>by(b)-by(a))[0]?.id)
 }
 if(state.page==='field')return field?.action(a,k)
 if(a==='batch')return batch()
 if(a==='motors')return picker()
 if(a==='issues')return checks()
 if(a==='fix')return fix(k)
 if(a==='fit')return viewer.reset()
 if(a==='in'||a==='out')return viewer.scale(a==='in'?1.3:1/1.3)
 if(a==='layout'){v.layout=k;v.explode=0;v.iso=null;v.mobile='';viewer.reset()}
 if(a==='part'){v.selected=+k;if(v.iso!=null)v.iso=+k}
 if(a==='unpart')v.selected=v.iso=null
 if(a==='isolate'){v.iso=v.iso==null?v.selected:null;v.mobile='';viewer.reset()}
 if(a==='cut'||a==='markers')v[a]=!v[a]
 if(a==='printLook')v.printed=!v.printed
 if(a==='mobileL'||a==='mobileR'||a==='hideSide')v.mobile=a==='mobileL'?'left':a==='mobileR'?'right':''
 if(a==='undo'||a==='redo'){
  const [from,to]=a==='undo'?[history,redo]:[redo,history]
  if(!from.length)return
  to.push(snapshot());restore(from.pop());return refresh()
 }
 if(['snap','ignore','confirm'].includes(a)){
  push()
  const m=model.parts[v.selected]
  if(a==='snap'){
   let n=model.parts.filter(t=>t!==m&&!t.ignored&&['Body tube','Transition','Fin can'].includes(t.role)).sort((x,y)=>Math.abs(x.z+x.hi-m.z)-Math.abs(y.z+y.hi-m.z))[0]
   const step=360/Math.max(1,model.parts.filter(t=>t.role===m.role).length)
   m.a=Math.round(m.a/step)*step
   if(m.role==='Fin'){
    const distance=(n?.r||n?.radius||0)+(m.span||m.radius*2)/2
    m.z=n?.z||0
    if(model.hash!==falconHash){m.x=distance*Math.cos(m.a*Math.PI/180);m.y=distance*Math.sin(m.a*Math.PI/180)}
   }
   else {m.z=n?n.z+n.hi:0;m.x=m.y=0}
   m.manual=false;v.layout='Assembled'
  }
  if(a==='ignore'){m.ignored=!m.ignored;v.selected=v.iso=null}
  if(a==='confirm')m.manual=false
  return refresh()
 }
 panels()
}
function error(e){console.error(e);modal('Unable to continue',`<p>${esc(e.message)}</p>${btn('close','','Close')}`)}
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-a]')
 if(b||e.target.closest('input,select,summary')){unlock();play('bail_click',.22,1.3,false,.095)}
 if(b){action(b.dataset.a).catch(error);return}
 if(e.target.closest('.drop'))fileInput.click()
})
document.addEventListener('change',e=>{
 const el=e.target,k=el.dataset.k;if(!k)return
 const x=el.type==='checkbox'?el.checked:el.value
 const val=typeof x==='string'&&x.trim()!==''&&isFinite(+x)?Number(x):x
 if(el.type==='number'&&!el.validity.valid||val===''){el.reportValidity();return}
 if(['sort','goal','hideWeak'].includes(k)){if(k==='sort')sort=val;if(k==='goal')goal=val;if(k==='hideWeak')hideWeak=val;showRows();return}
 if(state.page==='field')return field?.change(k,val)
 Promise.resolve(edit(k,val)).catch(error)
})
document.addEventListener('input',e=>{
 const el=e.target,k=el.dataset.k
 if(el.type==='range'){
  const out=el.parentElement.querySelector('output');if(out)out.value=el.value+out.value.replace(/^[-\d.]+/,'')
  if(k==='explode')edit(k,+el.value)
  if(k==='size')field?.scalePreview(+el.value)
 }
})
document.addEventListener('keydown',e=>{
 if(dialog.open||['INPUT','SELECT'].includes(e.target.tagName))return
 if(e.key==='?')action('help')
 if(state.page==='field'&&!e.repeat&&!e.ctrlKey&&!e.metaKey&&!e.altKey)field?.key(e.key)
 if(state.page==='hangar'&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();action(e.shiftKey?'redo':'undo')}
})
fileInput.onchange=()=>{openModel([...fileInput.files]).catch(error);fileInput.value=''}
window.ondragover=e=>{e.preventDefault();document.body.classList.add('drag')}
window.ondragleave=e=>{if(!e.relatedTarget)document.body.classList.remove('drag')}
window.ondrop=e=>{e.preventDefault();document.body.classList.remove('drag');if(state.page!=='field')openModel([...e.dataTransfer.files]).catch(error)}
// reload resumes where she was; a model that cannot be rebuilt falls back to the home page without a word
async function resumeOnLoad(){
 const rs=readResume()
 if(!rs||rs.page==='home'||!rs.model||!['hangar','field'].includes(rs.page)){resuming=false;start();return}
 try{
  const files=rs.model.kind==='file'?await getFiles(rs.model.hash):undefined
  if(rs.model.kind==='file'&&!files)throw Error('no stored file')
  screen(rs.page)
  await openModel(files,rs)
  if(!state.model||state.page==='home')throw Error('not restored')
 }catch(e){
  console.warn('resume skipped',e)
  if(dialog.open)dialog.close()
  state.model=null;resuming=false;start();return
 }
 resuming=false
 saveResume()
}
resumeOnLoad()

if(location.hash==='#downloads')downloads()
window.addEventListener('hashchange',()=>{if(location.hash==='#downloads')downloads()})
