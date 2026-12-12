// Millimetres, right-handed, Z points to the nose. Each shape is a triangle soup.
export const tau=Math.PI*2
export function lathe(profile,n=64){
 const p=[],v=([r,z],a)=>[r*Math.cos(a),r*Math.sin(a),z]
 for(let j=0;j<profile.length;j++){
  const u=profile[j],w=profile[(j+1)%profile.length]
  for(let i=0;i<n;i++){
   const a=tau*i/n,b=tau*(i+1)/n
   if(u[0])p.push(...v(u,a),...v(u,b),...v(w,a))
   if(w[0])p.push(...v(w,a),...v(u,b),...v(w,b))
  }
 }
 return p
}
// Lathe with smooth per-vertex normals (returned as .normals on the position array). A profile point
// [r,z,1] is a hard crease: it keeps each neighbouring segment's own normal.
export function smoothLathe(profile,n=32){
 const m=profile.length,pos=[],nor=[]
 const segN=[]
 for(let j=0;j<m-1;j++){
  const dr=profile[j+1][0]-profile[j][0],dz=profile[j+1][1]-profile[j][1],l=Math.hypot(dr,dz)||1
  segN.push([dz/l,-dr/l])
 }
 const at=(j,seg)=>{
  const crease=profile[j][2]||j===0||j===m-1
  if(crease)return segN[seg]
  const a=segN[j-1],b=segN[j],x=a[0]+b[0],z=a[1]+b[1],l=Math.hypot(x,z)||1
  return [x/l,z/l]
 }
 for(let j=0;j<m-1;j++){
  const u=profile[j],w=profile[j+1],nu=at(j,j),nw=at(j+1,j)
  for(let i=0;i<n;i++){
   const a=tau*i/n,b=tau*(i+1)/n
   const V=(q,t,nn)=>{pos.push(q[0]*Math.cos(t),q[0]*Math.sin(t),q[1]);nor.push(nn[0]*Math.cos(t),nn[0]*Math.sin(t),nn[1])}
   if(u[0]){V(u,a,nu);V(u,b,nu);V(w,a,nw)}
   if(w[0]){V(w,a,nw);V(u,b,nu);V(w,b,nw)}
  }
 }
 const out=new Float32Array(pos);out.normals=new Float32Array(nor);return out
}
// Per-vertex normals for any triangle soup: corners average the faces that meet them within `crease` degrees
export function smoothify(p,crease=50){
 const n=Math.floor(p.length/9),fn=new Float32Array(n*3),map=new Map(),key=(x,y,z)=>Math.round(x*2e3)+','+Math.round(y*2e3)+','+Math.round(z*2e3)
 for(let i=0;i<n;i++){
  const o=i*9,ax=p[o+3]-p[o],ay=p[o+4]-p[o+1],az=p[o+5]-p[o+2],bx=p[o+6]-p[o],by=p[o+7]-p[o+1],bz=p[o+8]-p[o+2]
  let x=ay*bz-az*by,y=az*bx-ax*bz,z=ax*by-ay*bx;const l=Math.hypot(x,y,z)||1
  fn[i*3]=x/l;fn[i*3+1]=y/l;fn[i*3+2]=z/l
  for(let k=0;k<3;k++){const kk=key(p[o+k*3],p[o+k*3+1],p[o+k*3+2]);if(!map.has(kk))map.set(kk,[]);map.get(kk).push(i)}
 }
 const c=Math.cos(crease*Math.PI/180),nor=new Float32Array(n*9)
 for(let i=0;i<n;i++)for(let k=0;k<3;k++){
  const o=i*9+k*3,list=map.get(key(p[o],p[o+1],p[o+2]));let x=0,y=0,z=0
  for(const j of list){const d=fn[i*3]*fn[j*3]+fn[i*3+1]*fn[j*3+1]+fn[i*3+2]*fn[j*3+2];if(d>=c){x+=fn[j*3];y+=fn[j*3+1];z+=fn[j*3+2]}}
  const l=Math.hypot(x,y,z)||1;nor[o]=x/l;nor[o+1]=y/l;nor[o+2]=z/l
 }
 const out=p instanceof Float32Array?p:new Float32Array(p);out.normals=nor;return out
}
// Loft closed rings [[x,y,z],...] (same point count) into a skin with flat end caps, smoothed across `crease` degrees
export function loft(rings,crease=40){
 const p=[],n=rings[0].length
 for(let r=0;r<rings.length-1;r++)for(let i=0;i<n;i++){
  const j=(i+1)%n,a=rings[r][i],b=rings[r][j],c=rings[r+1][i],d=rings[r+1][j]
  p.push(...a,...b,...c,...b,...d,...c)
 }
 for(const [k,flip] of [[0,1],[rings.length-1,0]]){
  const q=rings[k],m=q.reduce((u,v)=>[u[0]+v[0]/n,u[1]+v[1]/n,u[2]+v[2]/n],[0,0,0])
  for(let i=0;i<n;i++){const a=q[i],b=q[(i+1)%n];p.push(...(flip?[m,b,a]:[m,a,b]).flat())}
 }
 return smoothify(p,crease)
}
// Leaf blade along +z: lens (or tapering, base-wide) outline, folded along the midrib and curved back
export function leaf(taper=false,segs=6){
 const p=[],pt=(t,s)=>{
  const w=taper?Math.pow(1-t,.75)*.5*(t<.04?t/.04:1):Math.sin(Math.PI*Math.pow(t,.85))*.5
  return [s*w,(.22*Math.abs(s)*w)-.2*t*t,t]
 }
 for(let i=0;i<segs;i++){
  const t0=i/segs,t1=(i+1)/segs
  for(const s of [-1,0]){
   const a=pt(t0,s),b=pt(t0,s+1),c=pt(t1,s),d=pt(t1,s+1)
   p.push(...a,...b,...c,...b,...d,...c)
  }
 }
 return smoothify(p,80)
}
// Extrude a convex-or-simple polygon [[x,y],...] from z0 to z1 (flat planes: bays, slabs)
export function extrude(poly,z0,z1){
 const p=[],n=poly.length
 for(let i=1;i<n-1;i++){p.push(...poly[0],z1,...poly[i],z1,...poly[i+1],z1,...poly[0],z0,...poly[i+1],z0,...poly[i],z0)}
 for(let i=0;i<n;i++){const a=poly[i],b=poly[(i+1)%n];p.push(...a,z0,...b,z0,...b,z1,...a,z0,...b,z1,...a,z1)}
 return new Float32Array(p)
}
export const tube=(r,h,b=0,n)=>lathe([[b,0],[r,0],[r,h],[b,h]],n)
export function prism(points,width){
 const p=[],a=points.map(([x,z])=>[x,-width/2,z]),b=a.map(([x,y,z])=>[x,-y,z])
 for(let i=0;i<a.length;i++){
  const j=(i+1)%a.length
  p.push(...a[i],...b[i],...a[j],...a[j],...b[i],...b[j])
  if(i>=2)p.push(...a[0],...a[i-1],...a[i],...b[0],...b[i],...b[i-1])
 }
 return p
}
export function move(p,x=0,y=0,z=0,theta=0) {
 const out=new Float32Array(p.length),s=Math.sin(theta),c=Math.cos(theta)
 for(let i=0;i<p.length;i+=3){out[i]=x+c*p[i]-s*p[i+1];out[i+1]=y+s*p[i]+c*p[i+1];out[i+2]=z+p[i+2]}
 return out
}
export const box=(x,y,z)=>prism([[-x/2,0],[x/2,0],[x/2,z],[-x/2,z]],y)
export const fin=(r,s,h,tip=h*.53,w=2)=>prism([[r,0],[r+s,0],[r+s,tip],[r,h]],w)
export function sample(){
 const blk='#21252e',white='#eff1f0',silver='#9ba2a9',orange='#fa5016',blue='#94bdd5',parts=[]
 function add(name,role,color,z,p,stage=0,extra={}){
  parts.push({name,role,color,z,x:0,y:0,a:0,stage,p:new Float32Array(p),confidence:1,...extra})
 }
 const ring=(r,h,b=24.9)=>tube(r,h,b,96)
 const around=(number,fn,offset=0)=>Array.from({length:number},(_,i)=>[...move(fn(i),0,0,0,offset+i*tau/number)]).flat()
 const band=(z,h,c,r=26.2,stage=1)=>add('Trim '+z,'Decor',c,z,ring(r,h,r-.35),stage)
 add('Engine skirt','Fin can',blk,0,lathe([[16,0],[24,0],[26,1],[26,32],[25,34],[24.6,34],[24.6,2],[16,2]],96))
 add('Engine bells','Decor','#41434a',-10,around(8,()=>move(lathe([[4.6,0],[5.3,0],[3,7],[3.3,10],[2.5,10],[2.5,6]],32),19.6)))
 for(let i=0;i<4;i++){
  add('Stabilizer '+(i+1),'Fin',blue,25,fin(26,53,102,57,1.8),0,{a:i*90+8,span:53,root:102,tip:57})
  add('Landing leg '+(i+1),'Landing leg',blk,24,prism([[26,0],[30,0],[32,14],[26.5,143],[26,143]],5),0,{a:i*90+53})
 }
 add('Fin barrel','Body tube',white,34,ring(26,138))
 add('Motor tube','Motor mount','#b07844',0,tube(15.7,126,14.6),0,{bore:14.6})
 add('Retainer','Centring ring',blk,120,ring(24.8,3,15.7))
 band(2,2,silver,26.35,0);band(27,3,blk,27.1,0);band(166,5,orange,26.2,0)
 add('Lower fuselage','Body tube',white,172,ring(26,197),1)
 add('Internal collar','Coupler','#898f95',157,ring(24.65,30,23.5),1)
 add('Avionics conduit','Decor','#d5d9de',173,move(box(2.4,4,195),26),1)
 add('Launch guide','Launch lug',silver,200,move(tube(3.6,39,2.7),-29),1)
 band(175,1.3,blk);band(360,2,blk)
 add('Interstage','Coupler',blk,369,ring(26,71),2)
 add('Grid fins','Decor','#34363c',378,around(4,()=>[...move(box(2,16,29),27),...Array.from({length:7},(_,i)=>[...move(box(2,16,1.3),29,0,i*4.5)]).flat(),...Array.from({length:5},(_,i)=>[...move(box(2,1.3,29),29,-8+i*4)]).flat()],.4),2)
 band(433,3.8,orange,26.3,2)
 add('Upper stage','Body tube',white,440,ring(26,107),2)
 band(446,1,silver,26.5,2);band(528,2.2,silver,26.5,2);band(542,4,blk,26.5,2)
 add('Trunk','Body tube','#263545',547,ring(26,51),3)
 add('Trunk ribs','Decor',silver,547,around(32,()=>move(box(1.3,.5,51),26)),3)
 add('Trunk strakes','Fin can',white,548,around(4,()=>prism([[26,0],[34,0],[33,7],[26,49]],2),.2),3)
 const profile=[[28,0],[29,2],[29,6],[27,16],[22,31],[15,45],[10,51],[6,54],[0,55]]
 add('Crew Dragon','Nose cone',white,598,lathe([...profile,...profile.slice().reverse().map(([r,z])=>[Math.max(0,r-1.6),z*.97])],96),3)
 band(598,3,blk,29.3,3);band(609,1,silver,28.5,3);band(636,1,blk,19,3)
 add('Capsule windows','Decor','#18232c',621,around(4,()=>prism([[24,0],[25,0],[22,8],[21,8]],6),.5),3)
 for(let i=0;i<parts.length;i++){
  const m=parts[i];m.layout=[(m.stage-1.5)*175+(m.role==='Fin'?90:0),0,m.z-[0,172,369,547][m.stage],m.a]
 }
 return parts
}
