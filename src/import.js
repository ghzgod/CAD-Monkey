import {sha256} from '@noble/hashes/sha2.js'
import {unzipSync,strFromU8} from 'fflate'
import {XMLParser} from 'fast-xml-parser'
import {move} from './shapes.js'
const median=a=>a.sort((x,y)=>x-y)[a.length>>1]||0
const lengths=a=>a.hi.map((v,k)=>v-a.lo[k])
export function bounds(p){
 let lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity]
 for(let i=0;i<p.length;i+=3)for(let k=0;k<3;k++){
  const v=p[i+k]; if(!Number.isFinite(v))throw Error('Invalid mesh coordinates')
  if(v<lo[k])lo[k]=v;if(v>hi[k])hi[k]=v
 }
 return {lo,hi,size:hi.map((v,k)=>v-lo[k]),center:hi.map((v,k)=>(v+lo[k])/2)}
}
// Open-addressed vertex table. Slots point directly into the input, without JS strings per vertex.
export function split(p){
 const n=p.length/9
 if(!n||!Number.isInteger(n))throw Error('No complete triangles found')
 let mask=(2**Math.ceil(Math.log2(n*4)))-1
 const slots=new Uint32Array(mask+1),parent=new Int32Array(n).fill(-1)
 function root(t){while(parent[t]>=0){if(parent[parent[t]]>=0)parent[t]=parent[parent[t]];t=parent[t]}return t}
 for(let i=0;i<p.length;i+=3){
  let x=Math.round(p[i]*10000),y=Math.round(p[i+1]*10000),z=Math.round(p[i+2]*10000)
  let k=(Math.imul(x,73856093)^Math.imul(y,19349663)^Math.imul(z,83492791))&mask
  for(;;k=(k+1)&mask){
   const j=slots[k]-1
   if(j===-1){slots[k]=i+1;break}
   if(Math.round(p[j]*10000)===x&&Math.round(p[j+1]*10000)===y&&Math.round(p[j+2]*10000)===z){
    let a=root((j/9)|0),b=root((i/9)|0)
    if(a!==b){if(parent[a]>parent[b]){let t=a;a=b;b=t}parent[a]+=parent[b];parent[b]=a}
    break
   }
  }
 }
 const map=new Map(),parts=[]
 for(let i=0;i<n;i++){
  const a=root(i);let obj=map.get(a)
  if(!obj){
   if(map.size>100000)throw Error('Too many disconnected fragments. Repair this mesh first.')
   obj={id:parts.length,p:new Float32Array(-parent[a]*9),count:0};map.set(a,obj);parts.push(obj)
  }
  for(let j=0;j<9;j++)obj.p[obj.count++]=p[9*i+j]
 }
 return parts.map(a=>Object.assign(a,bounds(a.p)))
}
export async function readMesh(file,hash=sha256.create(),onProgress=()=>{}){
 const ext=file.name.toLowerCase().split('.').pop()
 const header=new DataView(await file.slice(0,84).arrayBuffer())
 const n=header.byteLength===84?header.getUint32(80,true):0
 if(ext==='stl'&&n>0&&n*50+84<=file.size){
  const p=new Float32Array(n*9)
  hash.update(new Uint8Array(header.buffer))
  for(let i=0;i<n;i+=50000){
   const end=Math.min(n,i+50000),v=new DataView(await file.slice(84+i*50,84+end*50).arrayBuffer())
   hash.update(new Uint8Array(v.buffer))
   for(let j=i;j<end;j++)for(let k=0;k<9;k++)p[j*9+k]=v.getFloat32((j-i)*50+12+k*4,true)
   onProgress(end/n)
  }
  if(file.size>n*50+84)hash.update(new Uint8Array(await file.slice(n*50+84).arrayBuffer()))
  return p
 }
 if(ext==='3mf'){
  const bytes=new Uint8Array(await file.arrayBuffer());hash.update(bytes);onProgress(.5)
  return read3mf(bytes)
 }
 if(!['obj','stl'].includes(ext))throw Error('Choose an STL, OBJ or 3MF file.')
 const verts=[],p=[],decoder=new TextDecoder()
 let carry='',size=0
 function line(s){
  const a=s.trim().split(/\s+/),tag=a.shift()
  if(tag==='vertex'&&ext==='stl')p.push(...a.slice(0,3).map(Number))
  if(tag==='v')verts.push(a.slice(0,3).map(Number))
  if(tag==='f'){
   const f=a.filter(Boolean).map(s=>{const i=parseInt(s);return verts[i<0?verts.length+i:i-1]})
   for(let i=2;i<f.length;i++)p.push(...f[0],...f[i-1],...f[i])
  }
 }
 for await(const buf of file.stream()){
  hash.update(buf);size+=buf.length;onProgress(size/file.size)
  const rows=(carry+decoder.decode(buf,{stream:true})).split(/\r?\n/);carry=rows.pop()
  rows.forEach(line)
 }
 if(carry)line(carry)
 return new Float32Array(p)
}
function read3mf(bytes){
 const files=unzipSync(bytes,{filter:f=>/\.model$/i.test(f.name)&&f.originalSize<450e6})
 const name=Object.keys(files).sort((a,b)=>a.length-b.length)[0]
 if(!name)throw Error('No printable model in this 3MF.')
 const m=new XMLParser({ignoreAttributes:false,attributeNamePrefix:'',removeNSPrefix:true,processEntities:false}).parse(strFromU8(files[name])).model
 const list=v=>v?[v].flat():[],objects=list(m.resources.object),p=[]
 const unit=({inch:25.4,meter:1000,centimeter:10,micron:.001,foot:304.8})[m.unit]||1
 function add(item,xf,depth=0){
  if(depth>32)throw Error('Cyclic 3MF component')
  const obj=objects.find(o=>o.id===item.objectid)
  const t=item.transform?.trim().split(/\s+/).map(Number)
  const apply=(x,y,z)=>t?xf(...[0,1,2].map(i=>x*t[i]+y*t[3+i]+z*t[6+i]+t[9+i])):xf(x,y,z)
  if(obj?.mesh){
   let v=list(obj.mesh.vertices.vertex).map(q=>apply(+q.x,+q.y,+q.z))
   for(let f of list(obj.mesh.triangles.triangle))p.push(...v[f.v1],...v[f.v2],...v[f.v3])
  }
  for(let child of list(obj?.components?.component))add(child,apply,depth+1)
 }
 for(let q of list(m.build?.item))add(q,(...a)=>a.map(v=>v*unit))
 return new Float32Array(p)
}
import {preset,falconHash} from './falcon.js'
import {geometry} from './measure.js'
import {gunzipSync} from 'fflate'
export function unpack(bytes){
 const data=gunzipSync(bytes),end=data.indexOf(10)
 let offset=end+1
 const parts=JSON.parse(strFromU8(data.subarray(0,end)))
 for(let m of parts){
  m.p=Float32Array.from(new Int16Array(data.slice(offset,offset+2*m.count).buffer),x=>x/m.scale)
  offset+=2*m.count
 }
 return {parts,hash:falconHash,name:'Falcon 9 Crew Dragon'}
}
const standards=[13,18,24,29,38,54,75,98]
export const roles=['Nose cone','Body tube','Transition','Coupler','Centring ring','Motor mount','Fin','Fin can','Launch lug','Rail button','Landing leg','Decor']
function scan(m){
 const {p,hi:h}=m,n=48
 const hist=new Map(),ang=new Uint32Array(180)
 const slices=Array.from({length:n},()=>[Infinity,0])
 for(let i=0;i<p.length;i+=3){
  let x=p[i],y=p[i+1],z=p[i+2],r=Math.hypot(x,y),bin=Math.round(r*50)
  hist.set(bin,(hist.get(bin)||0)+1)
  let j=(i%9===6?i-6:i+3),b=p[j+2]
  if(z>b)[z,b]=[b,z]
  for(let k=Math.max(0,Math.ceil(z*n/h-.5));k<n&&(k+.5)*h/n<b;k++){
   const t=((k+.5)*h/n-p[i+2])/(p[j+2]-p[i+2])
   const v=Math.hypot(x+t*(p[j]-x),y+t*(p[j+1]-y))
   slices[k][0]=Math.min(slices[k][0],v);slices[k][1]=Math.max(slices[k][1],v)
  }
 }
 for(const a of slices)if(!Number.isFinite(a[0]))a[0]=0
 const peaks=[...hist].filter(([r])=>r>0).sort((a,b)=>b[1]-a[1])
 const r=Math.max(...peaks.slice(0,2).filter(q=>q[1]>=peaks[0][1]*.4).map(q=>q[0]/50),0)||m.radius
 let distal=0,base=h,top=0
 for(let i=0;i<p.length;i+=3)if(Math.hypot(p[i],p[i+1])>r*1.12){
   ang[(Math.round(Math.atan2(p[i+1],p[i])*90/Math.PI)+180)%180]++
   distal++;base=Math.min(base,p[i+2]);top=Math.max(top,p[i+2])
 }
 let fins=0,best=.89
 for(let k=2;k<=10&&distal;k++){
  let a=0,b=0
  ang.forEach((v,i)=>{a+=v*Math.cos(i*k*Math.PI/90);b+=v*Math.sin(i*k*Math.PI/90)})
  let strength=Math.hypot(a,b)/distal
  if(strength>best){best=strength;fins=k;break}
 }
 const bore=median(slices.map(q=>q[0]).filter(v=>v>0&&v<r*.998))
 Object.assign(m,{r,bore,slices,fins,open:slices.map(q=>q[0]).filter((v,i)=>!i||i===n-1).map(v=>v>.01&&v<r*.998),shoulders:slices.filter((q,k)=>k&&Math.abs(q[1]-slices[k-1][1])>.4)})
 if(fins){
  // Separate root and tip stations of projecting triangles from the axial hull.
  let lo=h,hi=0,t0=h,t1=0,outside=0,width=0
  for(let i=0;i<p.length;i+=9){
   const radius=j=>Math.hypot(p[j],p[j+1])
   if(Math.max(radius(i),radius(i+3),radius(i+6))<=r*1.12)continue
   for(let j=i;j<i+9;j+=3){
    const a=Math.round(Math.atan2(p[j+1],p[j])*fins/(2*Math.PI))*Math.PI*2/fins
    const z=p[j+2],x=p[j]*Math.cos(a)+p[j+1]*Math.sin(a)
    if(radius(j)<r*1.1){lo=Math.min(lo,z);hi=Math.max(hi,z)}
    if(radius(j)>.985*m.radius){t0=Math.min(t0,z);t1=Math.max(t1,z)}
    width=Math.max(width,2*Math.abs(p[j+1]*Math.cos(a)-p[j]*Math.sin(a)))
    outside=Math.max(x,outside)
   }
  }
  Object.assign(m,{span:outside-r,root:hi>lo?hi-lo:top-base,tip:t1>t0?t1-t0:(top-base)*.6,finBase:hi>lo?lo:base,thickness:width})
  if(slices.at(-1)[1]<r*.38){
   const tail=slices.map((q,i)=>[h*(1-(i+.5)/n),q[1]]).filter(([z,q])=>q>0&&q<.96*r&&z<h/2)
   m.noseLength=median(tail.map(([z,q])=>z*r/q))
  }
 }
}
// Group shells already in contact in one print layout, without joining
// aligned parts across independent uploads. Filters thin backdrop geometry.
export function groupContacts(objects){
 if(objects.length>800)return objects
 const group=objects.map((_,i)=>i)
 for(let i=0;i<objects.length;i++)for(let j=i+1;j<objects.length;j++){
  const a=objects[i],b=objects[j]
  if(Math.min(...a.size,...b.size)<.02)continue
  if(a.hi.some((x,k)=>x<b.lo[k]-.025||b.hi[k]<a.lo[k]-.025))continue
  // Require either coincident axial centres or a panel reaching a circular shell.
  const [big,small]=a.size[2]>b.size[2]?[a,b]:[b,a]
  const r=(big.size[0]+big.size[1])/4
  if(Math.abs(big.size[0]-big.size[1])>r*.1)continue
  const gap=[0,1].map(k=>Math.max(0,Math.abs(big.center[k]-small.center[k])-small.size[k]/2))
  const far=[0,1].map(k=>Math.abs(big.center[k]-small.center[k])+small.size[k]/2)
  if(Math.hypot(...gap)>r+.05||Math.hypot(...far)<r*.82)continue
  const from=group[j],to=group[i]
  for(let q=0;q<group.length;q++)if(group[q]===from)group[q]=to
 }
 return Array.from(new Set(group),g=>{
  const members=objects.filter((_,k)=>group[k]===g)
  if(members.length===1)return members[0]
  const p=new Float32Array(members.reduce((n,a)=>n+a.p.length,0))
  let k=0
  for(let a of members){p.set(a.p,k);k+=a.p.length}
  return {p,...bounds(p)}
 })
}
export function identify(objects){
 const sizes=objects.map(o=>Math.max(...o.size)),scale=median([...sizes]),mid=[0,1,2].map(k=>median(objects.map(o=>o.center[k])))
 const out=objects.map((o,i)=>{
  let [w,d,h]=o.size,axis=2
  if(Math.abs(w-d)>.05*Math.max(w,d)){
   if(Math.abs(w-h)<Math.abs(w-d)&&Math.abs(w-h)<Math.abs(d-h))axis=1
   else if(Math.abs(d-h)<Math.abs(w-d))axis=0
  }
  let p=move(o.p,-o.center[0],-o.center[1],-o.lo[2])
  if(axis!==2){
   for(let j=0;j<p.length;j+=3){let x=p[j+axis];p[j+axis]=h/2-p[j+2];p[j+2]=x+o.size[axis]/2}
   h=o.size[axis]
  }
  const m=geometry({p,principalAxis:axis,layout:[o.center[0],o.center[1],o.lo[2],0],x:0,y:0,a:0,z:0,stage:i,confidence:.85,ignored:sizes[i]>scale*15||Math.hypot(...o.center.map((v,k)=>v-mid[k]))>scale*25})
  scan(m)
  const {r,bore,fins,slices}=m
  const thin=Math.min(...o.size),flat=thin<Math.max(...o.size)*.11&&Math.abs(w-d)>.1*Math.max(w,d)
  const taper=slices.at(-1)[1]<r*.65||slices[0][1]<r*.65
  m.thickness||=thin;m.planarity=thin/sizes[i]
  let role=flat?'Fin':fins>=2?'Fin can':taper?'Nose cone':h<r*.6&&bore?'Centring ring':h<r?'Rail button':m.shoulders.length?'Transition':'Body tube'
  if(role==='Nose cone'&&slices[0][1]<slices.at(-1)[1]){
   for(let j=0;j<p.length;j+=3){p[j+2]=h-p[j+2];p[j]=-p[j]}
   geometry(m);m.flipped=true
  }
  return Object.assign(m,{role})
 })
 const R=Math.max(...out.filter(m=>!m.ignored&&m.role!=='Fin').map(m=>m.r),1)
 for(const m of out){
  if(m.role==='Body tube'&&m.r<R*.92){
   m.role=m.r<6?'Launch lug':standards.some(d=>Math.abs(m.bore*2-d)<1)?'Motor mount':m.hi<2*R?'Coupler':'Body tube'
  }
  if(m.role==='Fin'&&m.hi>R*6&&m.radius<R*.4)m.role='Landing leg'
  if(m.triangles<8||!m.vol){m.role='Decor';m.confidence=.25;m.manual=true}
  m.name=m.role+' '+(out.indexOf(m)+1)
  m.color=({'Motor mount':'#c89052','Fin':'#ed5628','Coupler':'#515866','Nose cone':'#f45925','Launch lug':'#646b72'})[m.role]||'#e5e9ec'
 }
 const priority=['Fin can','Body tube','Transition','Nose cone']
 let stack=out.filter(m=>priority.includes(m.role)&&!m.ignored).sort((a,b)=>priority.indexOf(a.role)-priority.indexOf(b.role))
 let last,z=0
 for(const m of stack){
  if(last){
   const delta=Math.min(Math.abs(m.r-last.r),Math.abs(m.slices[0][1]-last.bore),Math.abs(m.bore-last.slices.at(-1)[1]))
   m.confidence=Math.max(.15,.99-delta/R*3)
   if(m.confidence<.55)m.manual=true
   if(m.slices[0][1]<m.r*.98&&Math.abs(m.slices[0][1]-last.bore)<.6)z-=Math.max(0,m.slices.findIndex(s=>s[1]>.98*m.r))*m.hi/48
  }
  m.stage=stack.indexOf(m);m.z=z;z+=m.hi;last=m
 }
 const fins=out.filter(m=>m.role==='Fin')
 for(const m of out){
  if(m.role==='Fin'){
   m.span=m.radius*2;m.root=m.hi;m.tip=m.hi*.6;m.x=R+m.radius;m.a=fins.indexOf(m)*360/fins.length;m.stage=0
   m.y=m.x*Math.sin(m.a*Math.PI/180);m.x*=Math.cos(m.a*Math.PI/180)
  }
  if(m.role==='Launch lug'){m.x=R+m.r;m.z=z*.2}
  if(!priority.includes(m.role)&&m.role!=='Fin')m.stage=0
 }
 return out
}
export async function loadFiles(files,report=()=>{}){
 let meshes=[],hash=sha256.create(),bytes=0,total=files.reduce((s,f)=>s+f.size,0)
 for(const file of files){
  const p=await readMesh(file,hash,x=>report('Reading triangles',(bytes+file.size*x)/total*.55))
  bytes+=file.size;report('Welding vertices',bytes/total*.6)
  meshes.push(...groupContacts(split(p)))
 }
 const digest=Array.from(hash.digest(),v=>v.toString(16).padStart(2,'0')).join('')
 report('Measuring parts',.83)
 const parts=digest===falconHash?preset(meshes).map(geometry):identify(meshes)
 report('Assembling',.97)
 return {parts,hash:digest,name:digest===falconHash?'Falcon 9 Crew Dragon':files[0].name.replace(/\.[^.]+$/,'')}
}
