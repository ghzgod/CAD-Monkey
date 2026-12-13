struct Env {
  vp:mat4x4f, inv:mat4x4f, light:mat4x4f,
  eye:vec4f, sun:vec4f, weather:vec4f, params:vec4f, origin:vec4f, site:mat4x4f,
}
struct Draw { model:mat4x4f, paint:vec4f, attrs:vec4f }
@group(0) @binding(0) var<uniform> g:Env;
@group(0) @binding(1) var<storage,read> items:array<Draw>;
@group(0) @binding(2) var pano:texture_2d<f32>;
@group(0) @binding(3) var smp:sampler;
@group(0) @binding(4) var depthTex:texture_depth_2d;
@group(0) @binding(5) var shadowSampler:sampler_comparison;

@group(0) @binding(6) var lawn:texture_2d<f32>;
@group(0) @binding(7) var area:texture_2d<f32>;
@group(0) @binding(8) var facade:texture_2d_array<f32>;
@group(0) @binding(9) var siteDepth:texture_depth_2d;
@vertex fn siteVs(@location(0) p:vec3f,@builtin(instance_index) i:u32)->@builtin(position) vec4f {
 return g.site*(items[i].model*vec4f(p,1.)+vec4f(g.origin.xyz,0.));
}
struct Out {
 @builtin(position) clip:vec4f,
 @location(0) p:vec3f,
 @location(1) local:vec3f,
 @location(2) @interpolate(flat) id:u32,
}
fn worldPos(p:vec3f,i:u32)->vec4f {
 var v=items[i].model*vec4f(p,1.);
 if(items[i].attrs.x==2.){
  v.x+=p.z*p.z*(sin(v.x*8.+g.eye.w*3.)+0.9)*g.params.x;
 }
 return v;
}
@vertex fn shadowVs(@location(0) p:vec3f,@builtin(instance_index) i:u32)->@builtin(position) vec4f {
 return g.light*worldPos(p,i);
}
@vertex fn vs(@location(0) p:vec3f,@builtin(instance_index) i:u32)->Out {
 let v=worldPos(p,i);
 return Out(g.vp*v,v.xyz,p,i);
}
fn shadow(p:vec3f)->f32{
 let c=(g.light*vec4f(p,1.)).xyz;
 let uv=c.xy*vec2f(.5,-.5)+.5;
 let s=textureSampleCompareLevel(depthTex,shadowSampler,uv,c.z-.0005);
 let C=(g.site*vec4f(p+g.origin.xyz,1.)).xyz;
 let W=textureSampleCompareLevel(siteDepth,shadowSampler,C.xy*vec2f(.5,-.5)+.5,C.z-.0007);
 let region=select(1.,W,all(abs(C.xy)<vec2f(.995))&&C.z>0.&&C.z<1.);
 return region*select(1.,s,all(abs(c.xy)<vec2f(.999))&&c.z>0.&&c.z<1.);
}
fn grade(c:vec3f)->vec3f{
 let tint=mix(vec3f(1.0,.62,.34),vec3f(1.),smoothstep(-.05,.42,g.sun.z));
 return clamp(c*mix(.32,1.,smoothstep(-.22,.28,g.sun.z))*tint,vec3f(0.),vec3f(1.));
}
fn bh(p:vec2f)->f32{ var q=fract(p*vec2f(.1031,.103)); q+=dot(q,q.yx+33.33); return fract((q.x+q.y)*q.x); }
// Procedural running-bond brick: 0.21 x 0.0675 m module, 10 mm recessed light mortar, per-brick tone from red to buff.
// fw is the uv footprint of one pixel in metres per axis. Joints are box filtered per axis; tone variation, speckle, bevel and
// mortar contrast fade to the mean brick colour as the footprint nears the brick size, so grazing angles stay smooth.
fn brickTex(uv:vec2f,fw:vec2f,pale:f32)->vec3f{
 let ph=vec2f(.21,.0675);
 let r=floor(uv.y/ph.y);
 let x=uv.x+select(0.,.105,(i32(r)&1)==1);
 let bx=floor(x/ph.x);
 let f=vec2f(x-bx*ph.x,uv.y-r*ph.y);
 let d=vec2f(min(f.x,ph.x-f.x),min(f.y,ph.y-f.y));
 let e=max(fw*.75,vec2f(.0004));
 let rel=max(fw.x/ph.x,fw.y/ph.y);
 let calm=1.-smoothstep(.08,.45,rel);
 let jm=vec2f(.005);
 let covX=mix(smoothstep(jm.x-e.x,jm.x+e.x,d.x),1.-2.*jm.x/ph.x,smoothstep(.15,.7,fw.x/ph.x));
 let covY=mix(smoothstep(jm.y-e.y,jm.y+e.y,d.y),1.-2.*jm.y/ph.y,smoothstep(.15,.7,fw.y/ph.y));
 let on=covX*covY;
 let id=vec2f(bx,r);
 let h1=bh(id); let h2=bh(id+17.3);
 let paleC=vec3f(.88,.74,.66);
 let mean=vec3f(.70,.40,.29);
 var c=mix(mix(vec3f(.60,.27,.20),vec3f(.76,.42,.30),smoothstep(0.,.6,h1)),vec3f(.82,.52,.40),smoothstep(.78,1.,h1)*.55);
 c*=.9+.2*h2;
 let sp=bh(floor(uv/.012)+id*3.1)-.5;
 c*=1.+.14*sp*(1.-smoothstep(.004,.012,max(fw.x,fw.y)));
 c=mix(c,paleC,pale);
 let bevel=smoothstep(.005,.0085,min(d.x,d.y));
 c*=.9+.1*mix(1.,bevel,calm);
 c=mix(mix(mean,paleC,pale*.5),c,calm);
 let joint=mix(.94,.84,step(d.y,d.x));
 let m=vec3f(.82,.80,.76)*mix(.89,joint,calm)*(.95+.1*mix(.5,bh(floor(uv/.02)),calm));
 return mix(m,c,on);
}
@fragment fn fs(v:Out)->@location(0) vec4f{
 let item=items[v.id]; let kind=item.attrs.x; let field=g.sun.w>0.;
 let norm=normalize(cross(dpdy(v.p),dpdx(v.p)));
 let view=normalize(g.eye.xyz-v.p);
 let n=select(-norm,norm,dot(norm,view)>0.);
 let l=g.sun.xyz; let bg=vec3f(.7,.8,.93);
 let ht=max(.01,item.attrs.y);
 let aa=1.-smoothstep(.2,1.1,fwidth(v.local.z/ht));
 let Pq=v.p+g.origin.xyz;
 let fwq=max(fwidth(vec2f(select(Pq.x,Pq.y,abs(n.x)>.7),-Pq.z)),vec2f(.0002));
 if(g.weather.w>.5){
  let P=v.p+g.origin.xyz;
  let uv=vec2f(select(P.x,P.y,abs(n.x)>.7),-P.z);
  var c=item.paint.rgb;
  if(kind==6.||kind==16.){c=brickTex(uv,fwq,select(0.,.42,kind==16.))*1.2;}
  if(kind==7.){c=textureSampleLevel(facade,smp,vec2f(select(P.x,P.y,abs(n.x)>abs(n.y))*.21,-P.z*1.35),1,2.).rgb*.57;}
  if(kind==3.){return item.paint;}
  return vec4f(grade(c*(.63+.37*max(0.,dot(n,l)))),item.paint.a);
 }
 let ao=shadow(v.p+n*.001);
 let dist=length(g.eye.xyz-v.p);
 let grain=interleavedGradientNoise(v.clip.xy)-.5;
 let paint=item.paint.rgb;
 let diff=max(0.,dot(n,l));
 let spec=pow(max(0.,dot(n,normalize(l+view))),34.);
 let rim=pow(1.-abs(dot(n,view)),3.);
 var lum=.46+.11*n.z+.5*diff+.1*abs(n.y);
 if(field){lum=.46+.1*n.z+mix(.55,.18,g.weather.x)*diff*ao;}
 var col=paint*lum+vec3f(.17*spec+.13*rim+.012*grain);
 if(item.attrs.y>0.){col*=.969+.062*aa*sin(TWO_PI*v.local.z/ht);}
 if(kind==2.){
  col=mix(vec3f(.38,.47,.23),paint,smoothstep(.0,.083,v.local.z))*(.73+.27*ao)*(.95+.14*sin(v.p.y*154.));
 }
 if(kind==6.||kind==7.||kind==8.||kind>=10.){
  let P=v.p+g.origin.xyz;
  let uv=vec2f(select(P.x,P.y,abs(n.x)>.7),-P.z);
  let lod=clamp(log2(max(.01,dist*.46)),0.,6.);
  let aoTrim=1.-.19*exp(-abs(P.z-.04)*2.1);
  let diffuse=(.63+.09*n.z+mix(.48,.15,g.weather.x)*diff*ao)*aoTrim;
  if(kind==6.||kind==16.){
   let bt=brickTex(uv,fwq,select(0.,.42,kind==16.));
   col=bt*1.22*select(diffuse,.8+.18*diff*ao,kind==16.);
  }
  if(kind==17.){
   col=paint*(.79+.14*diff*ao+.073*n.z);
  }
  if(kind==7.){
   let tile=vec2f(select(P.x,P.y,abs(n.x)>abs(n.y))*.21,-P.z*1.35);
   let tex=textureSampleLevel(facade,smp,tile,1,max(0.,lod-1.)).rgb;
   col=tex*vec3f(.40,.44,.48)*diffuse;
  }
  if(kind==8.||kind==12.||kind==13.||kind==15.){
   let reflectDir=reflect(-view,n);
   let reflected=env(reflectDir)*.78+vec3f(.12,.16,.19);
   let blinds=.72+.08*sin(uv.x*128.)+.05*cos(uv.x*49.);
   let back=select(vec3f(.13,.161,.183),vec3f(.79,.78,.70)*blinds,kind==12.||(kind==13.&&v.local.z>.43));
   let screen=.012*sin(uv.y*310.)*sin(uv.x*363.);
   col=mix(back*diffuse,reflected,.17+.29*rim)+screen;
  }
  if(kind==15.){
   col=mix(0.13*vec3f(.9,1.,1.1),env(reflect(-view,n)),.28);
   let shade=step(.73,fract(P.z*21.));
   col=mix(col+.03,vec3f(.42,.41,.38),shade*.67);
  }
  if(kind==10.||kind==11.||kind==14.){
   let layer=select(2,select(3,4,kind==14.),kind!=10.);
   let texture=textureSampleLevel(facade,smp,select(uv,P.xy,abs(n.z)>.65)/1.84,layer,lod).rgb;
   let ratio=select(1.21,select(3.75,2.,kind==14.),kind!=10.);
   col=paint*diffuse*mix(vec3f(1.),texture*ratio,.73);
   if(kind==10.){col*=1.-.17*smoothstep(2.85,3.55,P.z%3.6);}
  }
  col+=grain*.021;
 }
 if(kind==9.){
  let leaf=perlin3((v.p+g.origin.xyz)*8.)+perlin3((v.p+g.origin.xyz)*2.)*.57;
  col=paint*(.61+.56*diff*ao+grain*.42+leaf*.67+v.local.z*.19);
  if(leaf<-.28+rim*.36&&dist<65.){discard;}
 }
 if(kind==3.){return item.paint;}
 if(kind==4.){
  let tangent=normalize(n+vec3f(.2+sin(g.eye.w+v.p.x*5.)*.1,0.,-.6));
  let kk=sqrt(max(.0,1.-pow2(dot(tangent,normalize(l+view)))));
  col=paint*(lum+grain*.16)+.09*pow(kk,28.);
 }
 if(kind==5.){
  let q=normalize(v.local);let f=clamp(dot(view,q),.0,1.);
  var opacity=0.;
  for(var j=0;j<7;j++){
   let point=v.local*2.+view*(f*f32(j)*.34);
   opacity+=.22*max(0.,.8+perlin3(point*1.9+g.eye.w*.12)-length(point)*.34);
  }
  return vec4f(grade(paint*(.84+.16*diff)),item.paint.a*min(1.,opacity)*f);
 }
 if(field&&v.p.z+g.origin.z<-.01){discard;}
 if(item.attrs.z>0.&&v.p.y<0.){discard;}
 if(field){col=grade(mix(col,bg,1.-exp(-dist*.00019*g.weather.y)));}
 return vec4f(col,item.paint.a);
}
struct SkyOut { @builtin(position) clip:vec4f,@location(0) uv:vec2f }
@vertex fn skyVertex(@builtin(vertex_index) idx:u32)->SkyOut{
 let uv=vec2f(f32((idx<<1u)&2u),f32(idx&2u))*2.-1.;
 return SkyOut(vec4f(uv,.999999,1.),uv);
}
fn env(d:vec3f)->vec3f{
 let coord=vec2f(.27+atan2(d.x,d.y)/TWO_PI,.5-asin(clamp(d.z,-1.,1.))/PI);
 return textureSampleLevel(pano,smp,coord,0.).rgb;
}
@fragment fn sky(v:SkyOut)->@location(0) vec4f{
 let p=g.inv*vec4f(v.uv,.1,1.);
 let d=normalize(p.xyz/p.w-g.eye.xyz);
 let cam=g.eye.xyz+g.origin.xyz;
 let ground=cam-d*cam.z/min(-.0001,d.z);
 let range=length(ground.xy);
 let alt=max(0.,cam.z);
 let day=mix(vec3f(.77,.87,.96),vec3f(.75,.828,.88),smoothstep(4.,65.,alt));
 let dist=length(cam-ground);
 var light=1.;if(g.weather.w<.5){light=shadow(ground-g.origin.xyz);}
 var col=day;
 if(d.z<-.001){
  let turf=textureSampleLevel(lawn,smp,ground.xy*.42,clamp(log2(dist*.43),.5,5.)).rgb*vec3f(.83,1.15,.84);
  let detail=textureSampleLevel(lawn,smp,ground.xy*.057,clamp(log2(dist*.07),.1,5.)).rgb*vec3f(.87,1.24,.91);
  var horizon=mix(turf,detail,smoothstep(1.7,22.,dist))*(.96+.12*perlin2(ground.xy*.41));
  let X=ground.x;let Y=ground.y;
  let road=abs(Y+43.);
  let left=length(ground.xy-vec2f(2.,-37.));
  let right=length(ground.xy-vec2f(12.,-7.));
  let concrete=(X<2.&&Y> -39.5&&Y< -15.&&abs(left-20.9)<2.86)||(Y< -7.&&X>12.&&abs(right-9.16)<2.87)||(Y>= -7.&&X>16.9&&X<24.1&&Y<9.)||(abs(Y+16.15)<2.85&&X>1.8&&X<12.1)||(abs(X)<1.29&&Y> -16.&&Y<1.);
  if(road<4.2||(X>24.&&X<30.8&&Y> -43.&&Y<11.)){horizon=vec3f(.52,.49,.42)+turf*.14;}
  if(road<2.87){horizon=vec3f(.32,.33,.32)+turf*.13;}
  if(road<.057&&fract(X/9.)>.57){horizon=vec3f(.87,.75,.44);}
  if(concrete){
   let paved=textureSampleLevel(facade,smp,ground.xy*.31,4,clamp(log2(dist*.25),0.,6.)).rgb;
   horizon=vec3f(.39,.405,.41)+paved*.51-vec3f(.08)*step(.993,fract(Y*.25));
  }
  if(X>17.15&&X<30.7&&Y>7.72&&Y<18.6){
    let edge=17.55-.014*pow2(Y-10.7);
    let stone=textureSampleLevel(facade,smp,ground.xy*.32,4,1.).rgb;
    let walk=vec3f(.39,.405,.41)+textureSampleLevel(facade,smp,ground.xy*.31,4,clamp(log2(dist*.25),0.,6.)).rgb*.51-vec3f(.08)*step(.993,fract(Y*.25));
    horizon=select(vec3f(.194,.205,.211)+stone*.21,walk,X<edge+1.49);
  }
  if(X> -13.1&&X<17.5&&Y> -2.&&Y<19.){horizon*=.65;}
  let sp=select(select(vec2f(7.8,4.5),vec2f(8.5,4.5),Y> -47.),vec2f(7.25,4.2),X<30.&&Y> -47.);let off=select(vec2f(0.,0.),select(vec2f(46.2,0.),vec2f(-.1,.7),X<30.),Y> -47.);let tree=length(ground.xy-off-round((ground.xy-off)/sp)*sp);
  if((X< -28.||X>34.||Y< -47.||Y>41.)&&road>4.&&!(X>33.&&X<56.&&Y> -40.&&Y<3.)){horizon*=.6+.34*smoothstep(.8,3.8,tree);}
  let uv=ground.xy*.0024;
  let fields=.35+.1*perlin2(uv*5.)+.14*perlin2(floor(uv)*1.3)+.025*perlin2(uv*83.);
  let map=textureSampleLevel(area,smp,ground.xy*vec2f(1.,-1.)/2100.+vec2f(.5418,.4807),0.).rgb;
  let farmland=mix(map,vec3f(fields*.94,fields+.065,fields*.52),.16);
  let band=mix(horizon,farmland,max(smoothstep(18.,105.,alt),smoothstep(85.,196.,range)));
  col=mix(day,band,smoothstep(.001,.043,-d.z));
  let contact=1.-.38*exp(-dot(ground.xy-g.origin.xy,ground.xy-g.origin.xy)*14.);
  col*=mix(1.,(.59+.41*light)*contact,smoothstep(.01,.12,-d.z));
  col=mix(col,vec3f(.74,.82,.9),1.-exp(-dist*(.00004+.00019*g.weather.y)));
 }else{
  let h=max(.04,d.z);
  let sun=max(0.,dot(d,g.sun.xyz));
  let skyBlue=mix(vec3f(.77,.87,.98),vec3f(.21,.46,.74),sqrt(h))+.2*pow(sun,9.);
  col=mix(day,skyBlue,smoothstep(.0,.13,d.z));
  if(h>.05&&g.weather.x>.01&&g.weather.w<.5){
   var clouds=0.;var shade=0.;
   for(var k=0;k<6;k++){
    let t=f32(k);
    let uvw=vec3f(d.xy*(1.7+t*.09)/h-vec2f(g.eye.w*g.params.x*.001,0.),t*.14);
    let density=perlin3(uvw)*.62+perlin3(uvw*3.1)*.23+g.weather.x-.52;
    let a=clamp(density*1.8,0.,.83)*(1.-clouds);
    shade+=a*(.78+.22*t/6.);clouds+=a;
   }
   col=mix(col,vec3f(shade/max(.02,clouds)),clouds*smoothstep(.06,.24,h));
  }
  col=mix(col,vec3f(.03,.055,.12),smoothstep(6000.,42000.,alt)*smoothstep(-.05,.43,d.z));
  col+=vec3f(1.,.92,.74)*(.4*pow(sun,150.)+1.5*pow(sun,24000.))*(1.-g.weather.x);
 }
 col=mix(col,vec3f(.71,.76,.81),g.weather.y*.19+g.weather.z*.31);
 if(g.weather.z>0.){
  let n=hash21(floor(vec2f(v.clip.x*.63+v.clip.y*.08,(v.clip.y+g.eye.w*680.)*.054)));
  if(n>1.-.032*g.weather.z){col+=.09;}
 }
 return vec4f(grade(col),1.);
}
