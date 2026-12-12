import {GPU} from './vendor/tidewater/engine/gpu/GPU.js'
import {Matrix4,Quaternion,Vector3 as V} from './vendor/tidewater/engine/math/index.js'
import {commonModule} from './vendor/tidewater/engine/render/wgsl/common.js'
import shader from './scene.wgsl?raw'
import {filaments,sun} from './physics.js'
import {tube,box,lathe} from './shapes.js'
const {cos,sin,PI,min,max,hypot}=Math
const M=()=>new Matrix4(),Z=new V(0,0,1)
export const T=(x=0,y=0,z=0)=>M().makeTranslation(x,y,z),R=a=>M().makeRotationZ(a),S=(x,y=x,z=x)=>M().makeScale(x,y,z)
export const rx=a=>M().makeRotationX(a),ry=a=>M().makeRotationY(a)
export function align(p,q,r=1){
 const v=new V(...q).sub(new V(...p))
 return T(...p).multiply(M().makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(Z,v.clone().normalize()))).multiply(S(r,r,v.length()))
}
const rgb=c=>c.slice(1).match(/../g).map(a=>parseInt(a,16)/255)
const aim=(p,q,up=Z)=>M().lookAt(new V(...p),new V(...q),up).setPosition(...p).invert()
export const rod=tube(1,1,0,12),block=box(1,1,1)
export const ball=lathe(Array.from({length:15},(_,j)=>[sin(PI*j/14),-cos(PI*j/14)]),22)
const globe=lathe(Array.from({length:33},(_,j)=>[sin(PI*j/32),-cos(PI*j/32)]),48)
const casing=tube(1,1,.46,40)
let init
export async function engine(){
 if(init)return init
 init=(async()=>{
  await GPU.init({headless:true})
  const d=GPU.device,fmt=GPU.adapter.info?.isFallbackAdapter?'rgba8unorm':navigator.gpu.getPreferredCanvasFormat()
  const software=!!GPU.adapter.info?.isFallbackAdapter||/swiftshader/i.test(GPU.adapter.info?.architecture||'')
  const reduced=shader.replaceAll('perlin3(','cheap3(').replaceAll('perlin2(','cheap2(')+`
  fn cheap3(p:vec3f)->f32{return .29*sin(p.x*3.+cos(p.z*3.+p.y*2.))+.16*cos(p.y*4.+p.x)+.05*sin((p.x+p.y+p.z)*20.);}
  fn cheap2(p:vec2f)->f32{return sin(dot(p,vec2f(2.3,3.6)))*.32;}
  `
  const src=commonModule.code.replace(/\/\/ ---- depth[^]*?\/\/ ---- hashes/,'// ---- hashes')+(software?reduced:shader)
  const mod=d.createShaderModule({code:src})
  const info=await mod.getCompilationInfo()
  const errors=info.messages.filter(m=>m.type==='error')
  if(errors.length){console.error(errors.map(m=>m.lineNum+' '+m.message).join('\n'));throw Error('WebGPU shader failed to compile')}
  const uniform=d.createBuffer({size:336,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST})
  const instances=d.createBuffer({size:96*16384,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST})
  const ents=[{binding:0,visibility:3,buffer:{}},{binding:1,visibility:3,buffer:{type:'read-only-storage'}},{binding:2,visibility:2,texture:{}},{binding:3,visibility:2,sampler:{}},{binding:4,visibility:2,texture:{sampleType:'depth'}},{binding:5,visibility:2,sampler:{type:'comparison'}},{binding:6,visibility:2,texture:{}},{binding:7,visibility:2,texture:{}},{binding:8,visibility:2,texture:{viewDimension:"2d-array"}},{binding:9,visibility:2,texture:{sampleType:"depth"}}]
  const layouts=[ents,ents.slice(0,2)].map(entries=>d.createBindGroupLayout({entries}))
  const l=layouts.map(bindGroupLayouts=>d.createPipelineLayout({bindGroupLayouts:[bindGroupLayouts]}))
  const depthTex=(w,h,samples)=>d.createTexture({size:[w,h],sampleCount:samples,format:'depth24plus',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING})
  const shadow=depthTex(software?512:1024,software?512:1024,1).createView()
  const siteDepth=depthTex(software?1024:2048,software?1024:2048,1).createView()
  const vertices=[{arrayStride:12,attributes:[{shaderLocation:0,format:'float32x3',offset:0}]}]
  const blend={color:{srcFactor:'src-alpha',dstFactor:'one-minus-src-alpha'},alpha:{srcFactor:'one',dstFactor:'one-minus-src-alpha'}}
  const pipeline=(vertex,frag,sampleCount,zw=true)=>d.createRenderPipeline({layout:l[frag?0:1],
   vertex:{module:mod,entryPoint:vertex,buffers:vertex==='skyVertex'?[]:vertices},
   fragment:frag?{module:mod,entryPoint:frag,targets:[{format:fmt,blend}]}:undefined,
   multisample:{count:sampleCount},
   depthStencil:{depthWriteEnabled:zw,depthCompare:'less-equal',format:'depth24plus'}})
  const draw=pipeline('vs','fs',1),ghost=pipeline('vs','fs',1,false),sky=pipeline('skyVertex','sky',1,false),cast=pipeline('shadowVs',null,1),castWide=pipeline('siteVs',null,1)
  const bind=(layout,resources)=>d.createBindGroup({layout,entries:resources.map((resource,binding)=>({binding,resource}))})
  const uniforms=[{buffer:uniform},{buffer:instances}],shade=bind(layouts[1],uniforms)
  function group(tex,grass=tex,map=tex,facade=tex){return bind(layouts[0],[...uniforms,tex.createView(),GPU.samplers.linearRepeat,shadow,GPU.samplers.shadow,grass.createView(),map.createView(),facade.createView({dimension:'2d-array'}),siteDepth])}
  let main=group(d.createTexture({size:[1,1],format:'rgba8unorm',usage:GPUTextureUsage.TEXTURE_BINDING}))
  const cache=new Map()
  function buffer(p){
   if(!cache.has(p)){
    const b=d.createBuffer({size:p.length*4,usage:GPUBufferUsage.VERTEX,mappedAtCreation:true})
    new Float32Array(b.getMappedRange()).set(p);b.unmap();cache.set(p,b)
   }
   return cache.get(p)
  }
  let loaded=false
  async function meadow(){
   if(loaded)return
   async function load(...paths){
    const images=await Promise.all(paths.map(async path=>createImageBitmap(await(await fetch('./'+path+'.jpg')).blob())))
    const {width:w,height:h}=images[0],mipLevelCount=paths[0]==='meadow'?1:7
    const tex=d.createTexture({size:[w,h,paths.length],format:'rgba8unorm',mipLevelCount,usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT})
    const pixels=new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true})
    for(const [z,image] of images.entries()){
     for(let i=0;i<mipLevelCount;i++){
      const W=w>>i,H=h>>i
      pixels.drawImage(image,0,0,W,H)
      d.queue.writeTexture({texture:tex,mipLevel:i,origin:[0,0,z]},pixels.getImageData(0,0,W,H).data,{bytesPerRow:4*W},[W,H])
     }
     image.close()
    }
    return tex
   }
   main=group(...await Promise.all([load('meadow'),load('grass'),load('area'),load('brick_wall_001','grey_roof_01','white_stucco','fine_grained_wood','brushed_concrete')]))
   loaded=true
  }
  function attach(canvas){
   const ctx=canvas.getContext(software?'2d':'webgpu')
   if(!software)ctx.configure({device:d,format:fmt,alphaMode:'premultiplied'})
   let depth,busy=false,closed=false,retry
   return {
    get busy(){return busy},
    render({eye,target,ortho,fov=.55,s,time=0,list,origin=[0,0,0],up=Z,wind=2,moving=false}){
     if(software&&busy){
       if(ortho)retry=arguments[0]
       return this.project||(()=>[0,0])
     }
     const field=!ortho
     const quick=field&&moving&&software
     const scale=canvas.dataset.native?1:min(window.devicePixelRatio||1,quick?Math.sqrt(100000/(canvas.clientWidth*canvas.clientHeight)):2,field&&software?.54:field?1.25:2)
     const W=max(2,Math.round(canvas.clientWidth*scale)),H=max(2,Math.round(canvas.clientHeight*scale))
     if(!depth||W!==canvas.width||H!==canvas.height){
      canvas.width=W;canvas.height=H;depth?.destroy();depth=depthTex(W,H,1)
     }
     const near=field?.032:.001,h=ortho||near*Math.tan(fov/2),w=h*W/H
     const proj=field?M().makePerspective(-w,w,h,-h,near,60000,2001,false):M().makeOrthographic(-w,w,h,-h,near,100000,2001,false)
     const vp=proj.multiply(aim(eye,target,up)),inv=vp.clone().invert()
     const light=field?sun(s):[-.48,-.64,.6],sunVP=M().makeOrthographic(-2.3,2.3,2.3,-2.3,.01,18,2001,false).multiply(aim(light.map(x=>x*8),[0,0,0]))
     const siteVP=M().makeOrthographic(-42,42,42,-42,.05,160,2001,false).multiply(aim(light.map(x=>x*80),[0,0,0]))
     d.queue.writeBuffer(uniform,0,new Float32Array([...vp.elements,...inv.elements,...sunVP.elements,...eye,time,...light,+field,s.cloud/100,s.haze/100,s.rain/100,+quick,wind,0,0,0,...origin,0,...siteVP.elements]))
     const entries=list.filter(o=>o.p?.length>=9).sort((a,b)=>(a.alpha<1)-(b.alpha<1))
     const indices=new Map()
     for(const o of entries)if(!indices.has(o.p))indices.set(o.p,indices.size)
     entries.sort((a,b)=>a.alpha<1||b.alpha<1?(a.alpha<1)-(b.alpha<1):indices.get(a.p)-indices.get(b.p))
     const data=new Float32Array(entries.length*24)
     entries.forEach(({matrix,color,alpha=1,kind=0,layer=0,cut=0},i)=>data.set([...matrix.elements,...rgb(color),alpha,kind,layer,+cut,0],24*i))
     if(entries.length)d.queue.writeBuffer(instances,0,data)
     const encoder=GPU.beginFrame()
     const passDepth=view=>({view,depthClearValue:1,depthLoadOp:'clear',depthStoreOp:'store'})
     function meshes(pass,isShadow){
      let prev
      for(let i=0;i<entries.length;i++){
       const o=entries[i];if(isShadow&&(o.kind===2||o.kind===5||o.alpha<1||!!o.far!==(isShadow===2)))continue
       const pipe=isShadow===2?castWide:isShadow?cast:o.alpha<1?ghost:draw
       if(pipe!==prev){pass.setPipeline(pipe);prev=pipe}
       let n=1
       while(entries[i+n]?.p===o.p&&entries[i+n].alpha===o.alpha&&(!isShadow||entries[i+n].far===o.far))n++
       pass.setVertexBuffer(0,buffer(o.p));pass.draw(o.p.length/3,n,0,i);i+=n-1
      }
     }
     if(field&&!quick){
      const ps=encoder.beginRenderPass({colorAttachments:[],depthStencilAttachment:passDepth(shadow)})
      ps.setBindGroup(0,shade);meshes(ps,true);ps.end()
      const wide=encoder.beginRenderPass({colorAttachments:[],depthStencilAttachment:passDepth(siteDepth)})
      wide.setBindGroup(0,shade);meshes(wide,2);wide.end()
     }
     const output=software?d.createTexture({size:[W,H],format:fmt,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC}):ctx.getCurrentTexture()
     const pass=encoder.beginRenderPass({colorAttachments:[{view:output.createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}],depthStencilAttachment:passDepth(depth.createView())})
     pass.setBindGroup(0,main)
     if(field){pass.setPipeline(sky);pass.draw(3)}
     meshes(pass,false);pass.end()
     // Chromium software adapters may provide compute and graphics but no swap chain.
     if(software){
      const bytesPerRow=Math.ceil(W/64)*256
      const read=d.createBuffer({size:bytesPerRow*H,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST})
      encoder.copyTextureToBuffer({texture:output},{buffer:read,bytesPerRow},[W,H])
      busy=true;GPU.submit();output.destroy()
      read.mapAsync(GPUMapMode.READ).then(()=>{
       if(!closed){
        ctx.putImageData(new ImageData(new Uint8ClampedArray(read.getMappedRange()),bytesPerRow/4,H),0,0)
        if(canvas.dataset.native&&W===canvas.width&&H===canvas.height)canvas.dataset.nativeFrames=1+(+canvas.dataset.nativeFrames||0)
        canvas.dataset.ready='true';canvas.dataset.frames=1+(+canvas.dataset.frames||0)
       }
       read.unmap();read.destroy();busy=false
       if(retry&&!closed){const next=retry;retry=null;this.render(next)}
      })
     }else{GPU.submit();canvas.dataset.ready='true';if(canvas.dataset.native)canvas.dataset.nativeFrames=1+(+canvas.dataset.nativeFrames||0)}
     return this.project=p=>{const v=new V(...p).applyMatrix4(vp);return [(v.x+1)*canvas.clientWidth/2,(1-v.y)*canvas.clientHeight/2]}
    },close(){closed=true;depth?.destroy();ctx.unconfigure?.()}
   }
  }
  return {attach,meadow,software,clear(){for(const b of cache.values())b.destroy();cache.clear()}}
 })()
 return init
}
function pose(m,flight){
 const matrix=T(m.x,m.y,m.z).multiply(R(m.a*PI/180))
 if(flight&&m.angle){
  const p=m.pivot||[0,0,0]
  matrix.multiply(T(...p)).multiply(M().makeRotationAxis(new V(...(m.axis||[0,1,0])).normalize(),m.angle*PI/180)).multiply(T(...p.map(a=>-a)))
 }
 return matrix
}
export function assembly(model,s,r,view={},base=M()){
 const flight=view.layout==='Flight',display=view.layout==='Display',list=[]
 for(const [i,m] of model.parts.entries()){
  if(m.ignored||flight&&(m.removed||m.manual)||view.iso!=null&&i!==view.iso)continue
  let matrix=display?T(...m.layout.slice(0,3)).multiply(R(m.layout[3]*PI/180)):pose(m,flight)
  if(display&&m.principalAxis===0)matrix.multiply(ry(PI/2)).multiply(T(0,0,-m.hi/2))
  if(display&&m.principalAxis===1)matrix.multiply(rx(-PI/2)).multiply(T(0,0,-m.hi/2))
  if(!display&&view.explode){
   let z=m.stage*view.explode*r.L*.91
   matrix.premultiply(T(m.centroid[0]*view.explode*.012,m.centroid[1]*view.explode*.012,z))
  }
  if(view.nose&&m.role==='Nose cone')matrix=T(...view.nose).multiply(M().makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(Z,new V(...view.noseAxis).normalize()))).multiply(S(.001*(s.size||1)))
  else matrix.premultiply(base)
  list.push({matrix,p:m.p,part:i,alpha:m.virtual?.56:1,color:view.selected===i?'#ff7b32':view.printed?filaments[s.filament][4]:m.color,layer:view.printed?s.layer:0,cut:view.cut})
 }
 if(flight&&view.iso==null)for(let i=0;i<s.count;i++){
  const a=i*PI*2/s.count,d=r.motor.dia,dr=s.count===1?0:d*(s.count===2?.51:.59)
  const transform=base.clone().multiply(T(dr*cos(a),dr*sin(a),-r.overhang-2))
  list.push({matrix:transform.clone().multiply(S(d/2,d/2,r.motor.length)),p:casing,color:'#ac7742',cut:view.cut})
  list.push({matrix:transform.multiply(T(0,0,-1)).multiply(S(d/2,d/2,4)),p:casing,color:'#3b3531'})
 }
 return list
}
export function hangarView(gpu,canvas,get,choose){
 const surface=gpu.attach(canvas)
 let yaw=.43,pitch=-.115,zoom=1,pan=0,drag,projected=[]
 const draw=()=>{
  const {model,s,r,view}=get()
  const list=assembly(model,s,r,view)
  const bounds=[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity]
  for(const a of list){
   const m=model.parts[a.part];if(!m)continue
   const v=new V(...m.centroid).applyMatrix4(a.matrix)
   const size=view.iso!=null?max(m.hi,m.radius*2):m.hi
   const center=new V(0,0,(m.lo+m.hi)/2).applyMatrix4(a.matrix)
   ;[v.x,v.y,center.z].forEach((x,i)=>{const u=i===2?size*.5:m.radius;bounds[i]=min(bounds[i],x-u);bounds[i+3]=max(bounds[i+3],x+u)})
  }
  const b=bounds[0]===Infinity?[0,0,0,0,0,100]:bounds
  const center=b.slice(0,3).map((x,i)=>(x+b[i+3])/2)
  const length=max(1,b[5]-b[2]),h=max(length,(b[3]-b[0]+b[4]-b[1])*.74*canvas.clientHeight/max(1,canvas.clientWidth))
  const focus=center.slice();focus[2]+=pan*h
  const eye=[focus[0]+sin(yaw)*h*3,focus[1]-cos(yaw)*h*3,focus[2]+pitch*h*3]
  const project=surface.render({list,eye,target:focus,ortho:h*.661/zoom,s})
  for(const [key,z] of [['cg',r.cg],['cp',r.cp]]){
   const e=document.getElementById(key),[x,y]=project([0,0,z]);if(!e)continue
   e.hidden=!view.markers||view.layout==='Display'||view.iso!=null||view.explode>0
   e.style.left=x+'px';e.style.top=y+'px'
  }
  projected=list.filter(a=>a.part!=null).map(a=>{const m=model.parts[a.part],v=new V(...m.centroid).applyMatrix4(a.matrix);return [a.part,...project(v.toArray())]})
 }
 const reset=()=>{yaw=.43;pitch=-.115;zoom=1;pan=0;draw()}
 const scale=k=>{zoom=min(18,max(.3,zoom*k));draw()}
 canvas.onwheel=e=>{e.preventDefault();scale(Math.exp(-e.deltaY*.001))}
 canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);drag=[e.clientX,e.clientY,yaw,pitch,pan]}
 canvas.onpointermove=e=>{if(!drag)return
  const dx=e.clientX-drag[0],dy=e.clientY-drag[1]
  if(e.shiftKey||e.buttons===2)pan=drag[4]+dy/(canvas.clientHeight*zoom)
  else{yaw=drag[2]-dx*.012;pitch=max(-4,min(4,drag[3]+dy*.008))}
  draw()
 }
 canvas.oncontextmenu=e=>e.preventDefault()
 canvas.onpointerup=e=>{
  if(drag&&hypot(e.clientX-drag[0],e.clientY-drag[1])<4){
   const a=projected.map(([i,x,y])=>[i,hypot(e.offsetX-x,e.offsetY-y)]).sort((a,b)=>a[1]-b[1])[0]
   if(a&&a[1]<70)choose(a[0])
  }
  drag=null
 }
 canvas.onpointercancel=()=>drag=null
 canvas.onkeydown=e=>{if(e.key.startsWith('Arrow')){e.preventDefault();yaw+=e.key==='ArrowRight'?.2:e.key==='ArrowLeft'?-.2:0;pitch+=e.key==='ArrowUp'?.15:e.key==='ArrowDown'?-.15:0;draw()}}
 const resize=new ResizeObserver(draw);resize.observe(canvas);draw()
 return {draw,reset,scale,close(){resize.disconnect();surface.close()}}
}
