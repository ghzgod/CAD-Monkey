// Optional WebGL 2 compatibility path for machines without a WebGPU adapter.
// Uses the same scene graph, cameras and worker. Materials and sky are simpler.
import {Matrix4,Vector3 as V} from './vendor/tidewater/engine/math/index.js'
import {sun} from './physics.js'
const vs=`#version 300 es
layout(location=0) in vec3 point;
uniform mat4 vp,model,invProj;
uniform int sky;
out vec3 localP,P;
void main(){
 if(sky==1){
  vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.-1.;
  gl_Position=vec4(p,.9999999,1.);
  vec4 q=invProj*vec4(p,.1,1.);
  P=q.xyz/q.w;
 }else{
  localP=point;P=(model*vec4(point,1.)).xyz;gl_Position=vp*vec4(P,1.);
 }
}`
const fs=`#version 300 es
precision highp float;precision highp int;
in vec3 localP,P;
out vec4 outColor;
uniform int sky,field;
uniform vec3 eye,origin,light,weather,attr;
uniform vec4 paint;
uniform sampler2D pano,lawn,brick,roof,land;
vec3 env(vec3 d){return texture(pano,vec2(.27+atan(d.x,d.y)/6.2831853,.5-asin(clamp(d.z,-1.,1.))/3.141593)).rgb;}
void main(){
 vec3 cam=eye+origin;
 vec3 v=normalize(eye-P),q=P+origin;
 float day=field==1?.36+.64*smoothstep(-.2,.3,light.z):1.;
 if(sky==1){
  vec3 d=-v;
  vec3 color=mix(vec3(.77,.87,.96),vec3(.21,.46,.74),sqrt(max(0.,d.z)));
  if(d.z<-.001){
   vec3 g=cam-d*cam.z/d.z;
   float x=g.x,y=g.y,road=abs(g.y+43.);
   vec3 grass=texture(lawn,g.xy*.27).rgb*vec3(.85,1.14,.91);
   if(road<3.)grass=vec3(.31)+grass*.12;
   if((x<2.&&y> -39.5&&y< -15.&&abs(length(g.xy-vec2(2.,-37.))-20.9)<2.86)||(y< -7.&&x>12.&&abs(length(g.xy-vec2(12.,-7.))-9.16)<2.87)||(y>= -7.&&x>16.9&&x<24.1&&y<9.)||(abs(y+16.15)<2.85&&x>1.8&&x<12.1)||(abs(x)<1.29&&y> -16.&&y<1.))grass=vec3(.65,.62,.56)+grass*.1;
   grass*=1.-.53*exp(-dot(g.xy-origin.xy,g.xy-origin.xy)*8.);
   vec3 fields=texture(land,g.xy*vec2(1.,-1.)/2100.+vec2(.542,.483)).rgb;
   color=mix(color,mix(grass,fields,smoothstep(23.,114.,cam.z)),smoothstep(.001,.043,-d.z));
  } else color=mix(color,vec3(.73,.79,.87),weather.x*.51);
  outColor=vec4(mix(color,vec3(.72,.79,.86),weather.y*.17+weather.z*.31)*day,1.);return;
 }
 vec3 n=normalize(cross(dFdx(P),dFdy(P)));
 if(dot(v,n)<0.)n=-n;
 if(attr.z>0.&&P.y<0.||field==1&&q.z<-.01)discard;
 float diff=max(0.,dot(n,light)),spec=pow(max(0.,dot(n,normalize(light+v))),34.);
 vec3 col=paint.rgb;
 vec2 uv=vec2(abs(n.x)>.7?q.y:q.x,-q.z);
 float k=attr.x;
 if(k==6.||k==16.)col=texture(brick,uv/vec2(1.73,1.15)).rgb*vec3(1.32,1.1,1.);
 if(k==7.)col=texture(roof,vec2((abs(n.x)>abs(n.y)?q.y:q.x)*.21,-q.z*1.35)).rgb*.7;
 if(k==8.||k==12.||k==13.)col=mix(k==12.?vec3(.56):col,env(reflect(-v,n)),.25);
 col=col*(.54+.1*n.z+.48*diff)+vec3(.14*spec);
 if(k==9.)col*=.9+.3*sin(q.x*51.+sin(q.z*15.))*sin(q.y*32.);
 if(attr.y>0.)col*=.97+.052*sin(localP.z*6.283185/attr.y);
 if(k==3.)col=paint.rgb;
 outColor=vec4(day*col,paint.a*(k==5.?.5:1.));
}`
export function fallback(){
 let images
 async function meadow(){
  if(!images)images=await Promise.all(['meadow','grass','brick_wall_001','grey_roof_01','area'].map(async name=>createImageBitmap(await(await fetch('./'+name+'.jpg')).blob())))
 }
 function attach(canvas){
  const gl=canvas.getContext('webgl2',{alpha:true,antialias:true,preserveDrawingBuffer:true})
  if(!gl)throw Error('This device needs WebGPU or WebGL 2 to display the 3D view.')
  const pr=gl.createProgram()
  for(let [type,src] of [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]){
   const shader=gl.createShader(type);gl.shaderSource(shader,src);gl.compileShader(shader)
   if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader))
   gl.attachShader(pr,shader);gl.deleteShader(shader)
  }
  gl.linkProgram(pr)
  if(!gl.getProgramParameter(pr,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(pr))
  gl.useProgram(pr);gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);gl.enable(gl.BLEND)
  gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
  const uniforms=Object.fromEntries('vp invProj eye origin paint attr model sky field light weather pano lawn brick roof land'.split(' ').map(k=>[k,gl.getUniformLocation(pr,k)]))
  const matrix=(key,m)=>gl.uniformMatrix4fv(uniforms[key],false,m.elements)
  const cache=new Map(),textures=[]
  function setup(){
   for(const [i,name] of ['pano','lawn','brick','roof','land'].entries()){
    const tex=gl.createTexture();textures.push(tex)
    gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,tex)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,images[i])
    gl.generateMipmap(gl.TEXTURE_2D);gl.uniform1i(uniforms[name],i)
   }
  }
  return {
   render({eye,target,ortho,fov=.55,s,list,moving=false,origin=[0,0,0],up=new V(0,0,1)}){
    const scale=moving?.72:1,W=Math.max(2,Math.round(canvas.clientWidth*scale)),H=Math.max(2,Math.round(canvas.clientHeight*scale))
    if(W!==canvas.width||H!==canvas.height){canvas.width=W;canvas.height=H}
    const near=ortho?.001:.015,h=ortho||near*Math.tan(fov/2),w=h*W/H
    const vp=ortho?new Matrix4().makeOrthographic(-w,w,h,-h,near,1e5,2000,false):new Matrix4().makePerspective(-w,w,h,-h,near,6e4,2000,false)
    vp.multiply(new Matrix4().lookAt(new V(...eye),new V(...target),up).setPosition(...eye).invert())
    gl.viewport(0,0,W,H);gl.depthMask(true);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT)
    matrix('vp',vp);matrix('invProj',vp.clone().invert())
    gl.uniform3fv(uniforms.eye,eye);gl.uniform3fv(uniforms.origin,origin)
    gl.uniform3fv(uniforms.light,ortho?[-.48,-.64,.6]:sun(s))
    gl.uniform3f(uniforms.weather,s.cloud/100,s.haze/100,s.rain/100)
    gl.uniform1i(uniforms.field,ortho?0:1)
    if(!ortho){
     if(!textures.length)setup()
     gl.disableVertexAttribArray(0);gl.uniform1i(uniforms.sky,1);gl.depthMask(false);gl.drawArrays(gl.TRIANGLES,0,3)
    }
    gl.uniform1i(uniforms.sky,0);gl.enableVertexAttribArray(0)
    for(const o of list.sort((a,b)=>(a.alpha<1)-(b.alpha<1))){
     if(!o.p?.length)continue
     if(!cache.has(o.p)){
      const buffer=gl.createBuffer();cache.set(o.p,buffer);gl.bindBuffer(gl.ARRAY_BUFFER,buffer)
      gl.bufferData(gl.ARRAY_BUFFER,o.p instanceof Float32Array?o.p:new Float32Array(o.p),gl.STATIC_DRAW)
     }
     gl.bindBuffer(gl.ARRAY_BUFFER,cache.get(o.p));gl.vertexAttribPointer(0,3,gl.FLOAT,false,0,0)
     matrix('model',o.matrix);gl.depthMask(!(o.alpha<1))
     const c=parseInt(o.color.slice(1),16)
     gl.uniform4f(uniforms.paint,(c>>16)/255,(c>>8&255)/255,(c&255)/255,o.alpha??1)
     gl.uniform3f(uniforms.attr,o.kind||0,o.layer||0,+!!o.cut)
     gl.drawArrays(gl.TRIANGLES,0,o.p.length/3)
    }
    canvas.dataset.ready='true'
    return point=>{const v=new V(...point).applyMatrix4(vp);return [(v.x+1)*W/2,(1-v.y)*H/2]}
   },
   close(){gl.deleteProgram(pr);for(const b of cache.values())gl.deleteBuffer(b);for(const t of textures)gl.deleteTexture(t);gl.getExtension('WEBGL_lose_context')?.loseContext()}
  }
 }
 return {attach,meadow,clear(){},cpu:true}
}
