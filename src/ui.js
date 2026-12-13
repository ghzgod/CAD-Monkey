import {ArrowRight,ArrowLeft,BookOpen,Volume2,VolumeX,Sun,Moon,CircleHelp,FolderOpen,ShieldCheck,X,ChevronRight,ChevronDown,ChevronLeft,Box,Settings2,Rocket,Layers,SlidersHorizontal,Undo2,Redo2,ZoomIn,ZoomOut,Maximize,RefreshCcw,RotateCcw,Eye,EyeOff,Crosshair,Slice,Check,Plus,Minus,TriangleAlert,Wind,Camera,Shuffle,ChartNoAxesColumn,Orbit,CloudSun,Cpu,Target,Focus,FileBox,ClipboardList,Move3d,Palette,Waypoints,Download,Mouse,LoaderCircle,Expand,Scan,Timer,History,Dices,Activity,KeyRound,CloudUpload,Upload,LockKeyhole,Play,Pause,Info,Trash2} from 'lucide'
const icons={ArrowRight,ArrowLeft,BookOpen,Volume2,VolumeX,Sun,Moon,CircleHelp,FolderOpen,ShieldCheck,X,ChevronRight,ChevronDown,ChevronLeft,Box,Settings2,Rocket,Layers,SlidersHorizontal,Undo2,Redo2,ZoomIn,ZoomOut,Maximize,RefreshCcw,RotateCcw,Eye,EyeOff,Crosshair,Slice,Check,Plus,Minus,TriangleAlert,Wind,Camera,Shuffle,ChartNoAxesColumn,Orbit,CloudSun,Cpu,Target,Focus,FileBox,ClipboardList,Move3d,Palette,Waypoints,Download,Mouse,LoaderCircle,Expand,Scan,Timer,History,Dices,Activity,KeyRound,CloudUpload,Upload,LockKeyhole,Play,Pause,Info,Trash2}
export const $=s=>document.querySelector(s)
// running build: version, commit and how long ago it was built (the build id is its base-36 build time)
const built=parseInt(__BUILD__,36),since=new Intl.RelativeTimeFormat('en',{numeric:'auto'})
const ago=()=>{const s=(built-Date.now())/1000;for(const [u,n] of [['year',31536e3],['month',2592e3],['week',604800],['day',86400],['hour',3600],['minute',60]])if(Math.abs(s)>=n)return since.format(Math.round(s/n),u);return 'just now'}
export const buildTag=()=>`<span class="built" data-built title="Built ${new Date(built).toLocaleString()}"><b>v0.1.0${__COMMIT__?' '+__COMMIT__:''}, </b>updated <i>${ago()}</i></span>`
setInterval(()=>{for(const e of document.querySelectorAll('[data-built] i'))e.textContent=ago()},30000)
export const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
export const I=(name,size=18)=>`<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${icons[name].map(([n,a])=>'<'+n+' '+Object.entries(a).map(([k,v])=>k+'="'+v+'"').join(' ')+'/>').join('')}</svg>`
export const btn=(act,icon,label,cl='',attr='')=>`<button data-a="${act}" class="${cl}" ${attr}>${icon?I(icon):''}${label}</button>`
export const ib=(act,icon,title,cl='',attr='')=>btn(act,icon,'','ib '+cl,`aria-label="${title}" title="${title}" ${attr}`)
export const select=(key,val,opts,label='')=>`<label class="row">${label}<select aria-label="${label||key}" data-k="${key}">${opts.map(v=>{const [a,b]=Array.isArray(v)?v:[v,v];return `<option value="${a}" ${String(val)===String(a)?'selected':''}>${b}</option>`}).join('')}</select></label>`
export const slider=(key,val,label,min,max,step=1,unit='')=>`<label class="range"><span>${label}</span><input data-k="${key}" aria-label="${label}" type="range" min="${min}" max="${max}" step="${step}" value="${val}"><output>${val}${unit}</output></label>`
export const toggle=(key,val,label,disabled=false)=>`<label class="row switch">${label}<input aria-label="${label}" type="checkbox" role="switch" data-k="${key}" ${val?'checked':''} ${disabled?'disabled':''}></label>`
export const num=(key,val,label,step=1,min=-1e5,max=1e5)=>`<label class="row">${label}<input aria-label="${label}" data-k="${key}" type="number" step="${step}" min="${min}" max="${max}" value="${val}"></label>`
let timeout
// on the launch field the toast rises above the launch card and telemetry, so it never covers the button it is about
export function toast(msg){const t=$('.toast'),low=[...document.querySelectorAll('.field .console .controller,.field .telemetry')].map(e=>e.getBoundingClientRect()).filter(r=>r.height>0);t.style.bottom=low.length?(innerHeight-Math.min(...low.map(r=>r.top))+12)+'px':'';t.textContent=msg;t.classList.add('on');clearTimeout(timeout);timeout=setTimeout(()=>t.classList.remove('on'),4300)}
export function modal(title,body,cls=''){
 const d=$('dialog');d.className=cls;d.innerHTML=`<div class="bar"><h2>${title}</h2>${ib('close','X','Close')}</div><div class="modalBody">${body}</div>`;if(!d.open)d.showModal()
}
export function nav(state){
 const {page,muted,dark}=state
 $('header').innerHTML=`<button class="logo" aria-label="CAD Monkey home" data-a="home"><img src="./monkey.svg" alt="">CAD MONKEY</button>
 ${page==='home'?'':`<div class="crumbs">${I('ChevronRight',15)}<b>${page==='field'?'Launch field':'Hangar'}</b></div>`}
 <nav>${btn('log','BookOpen','<span>Flight log</span>','textButton','aria-label="Flight log"')}<i></i>${ib('downloads','Download','Downloads')}${ib('sound',muted?'VolumeX':'Volume2',muted?'Turn sound on':'Mute sound')}${ib('theme',dark?'Sun':'Moon',dark?'Light theme':'Dark theme')}${ib('help','CircleHelp','Help')}</nav>`
}
export function home(model){
 $('main').innerHTML=`<section class="start">
 <div class="intro">
 <div class="eyebrow"><i class="stripes"></i>Model rocket simulator</div>
 <h1>Load a rocket<span>.</span></h1>
 <p>Assemble, inspect, and flight-test your 3D-printed rocket in a virtual launch field.</p>
 <div class="drop" role="group" aria-label="File drop zone">
 <svg class="upload" width="46" height="46" viewBox="0 0 44 44" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 25v8q0 5 5 5h24q5 0 5-5v-8"/><path d="M22 28V5M12 15 22 5l10 10" stroke="var(--hot)"/></svg>
 <h2>Drop model files here</h2>
 <div class="types">STL <i></i> 3MF <i></i> OBJ</div>
 ${btn('browse','FolderOpen','Browse files','primary')}
 </div>
 <div class="or">or</div>
 <button class="sample" data-a="${model?'resume':'sample'}"><div class="thumb">${!model||model.name==='Falcon 9 Crew Dragon'?'<img src="./falcon.png" alt="">':I('FileBox',32)}</div>
 <div><small>${model?'Resume in hangar':'Try a sample rocket'}</small><strong>${esc(model?.name||'Falcon 9 Crew Dragon')}</strong></div>${I('ArrowRight',23)}</button>
 </div>
 <div class="plate" aria-label="Exploded view of Falcon 9 Crew Dragon">
 <svg viewBox="0 0 680 730" class="diagram" role="img" aria-label="Falcon 9 Crew Dragon assembly drawing">
 <defs><pattern id="ticks" width="8" height="20" patternUnits="userSpaceOnUse"><path d="M0 0v5" stroke="currentColor" opacity=".58"/></pattern></defs>
 <g stroke="currentColor" stroke-width="1" opacity=".48" fill="none">
 ${[[42,60],[630,60],[42,665],[630,665]].map(([x,y])=>`<path d="M${x-7} ${y}h14m-7 -7v14"/>`).join('')}
 <g transform="rotate(35 340 365)"><path d="M340 -70V806" stroke-dasharray="8 5"/><path d="M224 5h-21m10 0v729m-10 0h21" opacity=".55"/></g></g>
 <image href="./falcon.png" x="226" y="-42" width="228" height="814" transform="rotate(35 340 365)"/>
 ${[[483,106,417,56,293,'Crew Dragon'],[387,263,448,324,588,'Interstage'],[260,438,196,374,81,'Body tube'],[212,590,273,637,395,'Fin assembly']].map(([x,y,b,c,d,label])=>`<g><path d="M${x} ${y}L${b} ${c}H${d}" fill="none" stroke="currentColor" stroke-width="1.05" opacity=".7"/><circle cx="${x}" cy="${y}" r="5" fill="var(--hot)" stroke="#fff" stroke-width="1.6"/><text x="${Math.min(b,d)+2}" y="${c-10}">${label.toUpperCase()}</text></g>`).join('')}
 </svg>
 </div></section>`
 $('footer').innerHTML=`<div><b class="light"></b>System ready</div><div class="private">${I('LockKeyhole',14)} Files stay on this device</div><div>CAD Monkey ${buildTag()}<i class="stripes"></i></div>`
}
