// Pure yard geometry (no rendering imports): trees, orchard blocks, roofs, solids, collision.
// Local meters, +X east, +Y north, origin at the front doorway.
const {hypot,abs,max,min}=Math
export const yard=[-16,-14,0]
// Yard trees read off leaf-on (June) and leaf-off (March) imagery. kind: 'conifer' (narrow dark cypress type),
// 'shade' (broad dark evergreen shade tree). crown and trunk are radii in meters, crownBase the height where
// the canopy starts. The orchards are separate: see orchardBlocks and orchardAt.
export const trees=[
 // the three dark spruces in the drive-loop island: dense, foliage nearly to the ground (2000 photo p34, aerial crowns 7 m across)
 {x:-6,y:-24,kind:'conifer',sp:'spruce',h:13,crown:3.4,trunk:.4,crownBase:.5},
 {x:5,y:-21.5,kind:'conifer',sp:'spruce',h:12,crown:3.6,trunk:.42,crownBase:.5},
 {x:14.5,y:-25.5,kind:'conifer',sp:'spruce',h:13,crown:3,trunk:.36,crownBase:.5},
 // narrow columnar cypress north of the shed
 {x:26.5,y:37.5,kind:'conifer',sp:'cypress',h:12,crown:1.6,trunk:.24,crownBase:.6},
 // west edge of the yard, along the walnut rows
 {x:-30,y:38,kind:'shade',sp:'oak',h:11,crown:5,trunk:.5,crownBase:3},
 {x:-29,y:30,kind:'shade',sp:'oak',h:10,crown:4.6,trunk:.45,crownBase:2.8},
 {x:-28,y:22,kind:'shade',sp:'oak',h:10,crown:4.2,trunk:.42,crownBase:2.6},
 {x:-28,y:15,kind:'shade',sp:'oak',h:8,crown:3.6,trunk:.35,crownBase:2.2},
 {x:-27,y:8,kind:'shade',sp:'oak',h:6,crown:2.8,trunk:.28,crownBase:1.6},
 // the back lawn is open (2000 photos p09 to p11, p18, p19): one big shade tree off the balcony, two young trees out
 // toward the orchard and the small magnolia beside the shed walk (p21)
 {x:-10,y:31,kind:'shade',sp:'elm',h:11,crown:4.4,trunk:.42,crownBase:2.6},
 {x:-3,y:38.5,kind:'shade',sp:'elm',h:6,crown:2,trunk:.16,crownBase:1.8},
 {x:10,y:39,kind:'shade',sp:'elm',h:6.5,crown:2.2,trunk:.17,crownBase:1.9},
 {x:19.9,y:34.2,kind:'shade',sp:'smag',h:6.5,crown:1.1,trunk:.09,crownBase:1.1},
 // white birches off the west wing (p28) and the dense evergreen in the bed east of the front walk (satellite)
 {x:-14.6,y:-6.8,kind:'shade',sp:'birch',h:8,crown:2.2,trunk:.13,crownBase:2.4},
 {x:-13.3,y:-5.6,kind:'shade',sp:'birch',h:7,crown:1.9,trunk:.11,crownBase:2.2},
 {x:8.6,y:-4.6,kind:'shade',sp:'magnolia',h:7,crown:3.4,trunk:.22,crownBase:1.2}]
export const firs=trees.filter(t=>t.kind==='conifer').map(t=>[t.x,t.y])
// Orchard blocks (rows run north to south in every block, lattice x = x0 + sx*i, y = y0 + sy*j).
// west: tall dense dark rows (walnut type); east and south: small crowns over grass alleys (stone fruit type).
// holes are the yard, the gravel yard and the road gap; the road gap is handled by the block bounds.
export const orchardBlocks=[
 {name:'west',kind:'walnut',x0:-.1,sx:7.25,y0:.7,sy:4.2,bounds:[-262,29.5,-38,150],holes:[[-28,29.5,-38,41]],h:9,crown:2.8,trunk:.3},
 {name:'east',kind:'stone',x0:46.2,sx:8.5,y0:0,sy:4.5,bounds:[33,227,-38,141],holes:[[33,56,-38,3]],h:4.6,crown:1.9,trunk:.15},
 {name:'south',kind:'stone',x0:0,sx:7.8,y0:0,sy:4.5,bounds:[-262,262,-262,-48],holes:[],h:4.6,crown:1.9,trunk:.15}]
export const inBox=(x,y,[x0,x1,y0,y1])=>x>x0&&x<x1&&y>y0&&y<y1
// the orchard tree nearest to (x,y): {x,y,d,block}, or null when the point is outside every block
export function orchardAt(x,y){
 for(const b of orchardBlocks){
  if(!inBox(x,y,b.bounds)||b.holes.some(h=>inBox(x,y,h)))continue
  const tx=b.x0+b.sx*Math.round((x-b.x0)/b.sx),ty=b.y0+b.sy*Math.round((y-b.y0)/b.sy)
  if(!inBox(tx,ty,b.bounds)||b.holes.some(h=>inBox(tx,ty,h)))continue
  return {x:tx,y:ty,d:hypot(x-tx,y-ty),block:b}
 }
 return null
}
// Hip roofs [x, y, base z, width, depth, rise], centered at x,y: house wings, upper block, porch, shed. These are the
// walking and camera footprints (solid below the roof); yard.js draws the porch and upper hips larger over open ground.
export const roofs=[
 [3.89,8.35,3.41,21.13,18.87,2.58],[12.43,3.63,3.61,10.3,11.94,1.73],[-7.615,8.785,3.4,9.37,18.63,.8],
 [-7.775,10.27,6.2,9.55,14.4,1.63],[10.43,8.376,3.317,10.92,7.743,1.306],[5.46,15.6,3.46,17.78,5.03,1.09],
 [26,30,2.4,5.7,4.3,.8]]
// roof surface height at (x,y) in meters, or -1 when the point is not over a roof
export function roofAt(x,y){
 let best=-1
 for(const [cx,cy,z,w,d,h] of roofs){
  const u=w/2,v=d/2,dx=abs(x-cx),dy=abs(y-cy)
  if(dx>u||dy>v)continue
  best=max(best,z+h*min(u-dx,v-dy)/min(u,v))
 }
 return best
}
// eave edge segments [[x0,y0,z0],[x1,y1,z1]]: the sides of every hip not buried under a higher roof
export const eaves=[]
for(const [cx,cy,z,w,d] of roofs){
 const u=w/2,v=d/2
 for(const [a,b] of [[[-u,-v],[u,-v]],[[u,-v],[u,v]],[[u,v],[-u,v]],[[-u,v],[-u,-v]]]){
  const p=[cx+a[0],cy+a[1],z],q=[cx+b[0],cy+b[1],z]
  if(roofAt((p[0]+q[0])/2,(p[1]+q[1])/2)>z+.4)continue
  eaves.push([p,q])
 }
}
// What the monkey and the camera cannot pass through. box: x0..x1, y0..y1 up to top; circle: x, y, r up to top.
// pad:true marks solids that only matter to the rocket pad (a person can walk under or beside them);
// tree:true marks trunks (the monkey may climb these).
export const solids=[
 {kind:'box',name:'house',x0:-12.3,x1:17.8,y0:-2.2,y1:18.1,top:3.8},
 {kind:'box',name:'shed',x0:23.15,x1:28.85,y0:27.85,y1:32.15,top:3.2},
 {kind:'box',name:'solar array',x0:22.7,x1:33.3,y0:9.1,y1:16.9,top:3.5,pad:true},
 {kind:'box',name:'rv body',x0:28.98,x1:31.42,y0:-1.15,y1:6.7,top:3.05},
 {kind:'box',name:'rv air conditioner',x0:29.6,x1:30.8,y0:2.2,y1:3.0,top:3.35},
 {kind:'box',name:'rv tongue',x0:29.9,x1:30.5,y0:-1.95,y1:-1.0,top:.6},
 {kind:'box',name:'rv ladder',x0:29.9,x1:30.5,y0:6.7,y1:6.95,top:3.05,ladder:true},
 ...Array.from({length:6},(_,j)=>({kind:'box',name:'ground rack',x0:38.5,x1:49.7,y0:-14.5+j*.5,y1:-14.5+(j+1)*.5,top:.95+j*.24,z0:j?.95+j*.24-.4:0})),
 {kind:'box',name:'combiner box',x0:37.4,x1:37.9,y0:-14.4,y1:-14.1,top:1.0},
 {kind:'box',name:'bench',x0:5.76,x1:7.4,y0:19.62,y1:20.14,top:.95},
 {kind:'box',name:'bench',x0:8.3,x1:9.94,y0:19.62,y1:20.14,top:.95},
 {kind:'circle',name:'stool',x:7.85,y:19.93,r:.22,top:.5},
 {kind:'box',name:'veranda base slab',walk:true,x0:-12.47,x1:13.75,y0:16.98,y1:19.63,top:.18},
 {kind:'box',name:'veranda base slab',walk:true,x0:-12.47,x1:1.65,y0:19.6,y1:19.92,top:.18},
 {kind:'box',name:'veranda stem wall',walk:true,x0:1.65,x1:11.4,y0:16.93,y1:19.6,top:.675},
 // the wheelchair ramp east of the deck, in slices that step down its slope: full depth to x 13.7, then a strip past the
 // corner bed to the side walk at x 16.6
 ...Array.from({length:11},(_,i)=>{const a=i<5?11.4+i*.46:13.7+(i-5)*2.9/6,b=i<5?a+.46:a+2.9/6,m=(a+b)/2
  return {kind:'box',name:'veranda ramp',walk:true,x0:a,x1:b,y0:i<5?16.93:18.1,y1:19.6,top:Math.max(.02,.675*(1-(m-11.4)/5.2))}}),
 ...[-1.0,4.52,10.87,14.08].map(x=>({kind:'box',name:'pillar',x0:x-.225,x1:x+.225,y0:19.18,y1:19.63,top:3.2})),
 {kind:'box',name:'pillar',x0:-1.225,x1:-.775,y0:17.56,y1:18.01,top:3.18},
 {kind:'box',name:'balcony pillar',x0:-1.15,x1:-.85,y0:17.7,y1:18.0,top:3.4},
 ...[-11.1,-7.73,-4.37].map(x=>({kind:'box',name:'balcony post',x0:x-.07,x1:x+.07,y0:19.03,y1:19.17,top:3.04})),
 ...[0,1,2,3].map(i=>({kind:'box',name:'veranda stair',walk:true,x0:2.48,x1:4.26,y0:19.57+i*.29,y1:19.89+i*.29,top:.675-.154*i})),
 {kind:'box',name:'front landing',walk:true,x0:-.25,x1:2.0,y0:-.4,y1:.62,top:.63},
 {kind:'box',name:'front landing',walk:true,x0:2.0,x1:2.5,y0:-.4,y1:0,top:.63},
 {kind:'box',name:'front middle step',walk:true,x0:.07,x1:3.2,y0:-.95,y1:-.4,top:.42},
 {kind:'box',name:'front bottom step',walk:true,x0:.38,x1:4.6,y0:-1.5,y1:-.95,top:.21},
 {kind:'circle',name:'porch pot',x:1.02,y:-.22,r:.25,top:.99},
 {kind:'circle',name:'porch pot',x:2.85,y:-.68,r:.24,top:.78},
 {kind:'circle',name:'birdbath',x:.35,y:-.66,r:.29,top:.94},
 {kind:'circle',name:'birdhouse post',x:1.93,y:-.28,r:.05,top:1.85},
 ...[[16.77,11.66],[17.038,12.181],[16.82,13.239],[17.002,14.92],[16.62,15.44]].map(([x,y])=>({kind:'circle',name:'bed pot',x,y,r:.22,top:.5})),
 {kind:'box',name:'hedge',x0:3.3,x1:8.0,y0:-.9,y1:-.2,top:.9,soft:true},
 {kind:'box',name:'bush clump',x0:13.8,x1:16.4,y0:17.4,y1:18.1,top:1,soft:true},
 {kind:'box',name:'bbq grill',x0:6.35,x1:7.05,y0:18.25,y1:18.85,top:1.2},
 {kind:'circle',name:'propane tank',x:7.4,y:18.3,r:.16,top:1.15},
 {kind:'circle',name:'lamp',x:17,y:22,r:.12,top:2.9},
 {kind:'box',name:'arbor',x0:4.5,x1:7.2,y0:34.3,y1:35.3,top:2.6,pad:true},
 ...trees.map(t=>({kind:'circle',name:t.kind+' trunk',x:t.x,y:t.y,r:t.trunk,top:t.h,tree:true}))]
const hit=(s,x,y)=>s.kind==='box'?x>s.x0&&x<s.x1&&y>s.y0&&y<s.y1:hypot(x-s.x,y-s.y)<s.r
// true when the straight line from a to b passes through a tree, an orchard tree, an outbuilding, the house or its roof
export function blocked(a,b){
 const n=Math.ceil(hypot(b[0]-a[0],b[1]-a[1],b[2]-a[2])/.2)
 for(let i=1;i<n;i++){
  const k=i/n,x=a[0]+(b[0]-a[0])*k,y=a[1]+(b[1]-a[1])*k,z=a[2]+(b[2]-a[2])*k
  if(trees.some(t=>z<t.h&&(t.kind==='conifer'||z>t.crownBase*.5)&&hypot(x-t.x,y-t.y)<t.crown+.9))return true
  if(solids.some(s=>!s.tree&&!s.pad&&!s.soft&&z<s.top&&z>=(s.z0||0)&&hit(s,x,y)))return true
  if(z<roofAt(x,y)+.1)return true
  const o=orchardAt(x,y)
  if(o&&z<o.block.h&&o.d<o.block.crown+.5)return true
 }
 return false
}
export function clear(x,y,pad=false){
 if(abs(x)>125||abs(y)>125||solids.some(s=>!s.tree&&!s.soft&&!s.walk&&!s.z0&&(!s.pad||pad)&&hit(s,x,y)))return false
 if(pad&&(abs(y+43)<4||y>19.65&&y<21.66&&x>1&&x<11||abs(x-5.85)<1.9&&abs(y-34.83)<1.1))return false
 if(y>19.9&&y<20.5&&x>5.47&&x<10.14||abs(x-5.85)<.68&&abs(y-34.83)<.36)return false
 if(trees.some(t=>hypot(x-t.x,y-t.y)<t.trunk+(pad?1.2:.25)))return false
 const o=abs(y+43)>5&&orchardAt(x,y)
 if(o&&o.d<(pad?1.32:.29))return false
 return true
}

// Paved or bare ground added by the yard build (veranda walk and deck, front porch and steps, small array bed): signed distance, negative inside
const pbox=(X,Y,x0,x1,y0,y1)=>Math.max(x0-X,X-x1,y0-Y,Y-y1)
// Curved concrete walk from the back walk's east end, round the shed's west end (the lattice face) to its north door (photos real51, p21 to p23)
export const WALK_W=1.2
const walkCtl=[[18.9,19.6],[20.5,20.8],[22.2,22.6],[23.3,23.9],[22.9,25.5],[22.35,27.4],[21.75,29.1],[21.6,30.6],[22.6,32.4],[24.7,32.75]]
// Catmull-Rom through control points, 8 samples per span
const spline=ctl=>{
 const out=[],n=ctl.length,P=i=>ctl[Math.max(0,Math.min(n-1,i))]
 for(let i=0;i<n-1;i++)for(let k=0;k<8;k++){
  const t=k/8,t2=t*t,t3=t2*t,a=P(i-1),b=P(i),c=P(i+1),d=P(i+2)
  out.push([0,1].map(j=>.5*(2*b[j]+(-a[j]+c[j])*t+(2*a[j]-5*b[j]+4*c[j]-d[j])*t2+(-a[j]+3*b[j]-3*c[j]+d[j])*t3)))
 }
 out.push(ctl[n-1])
 return out
}
export const walkLine=spline(walkCtl)
// Flower bed north of the shed walk behind a curved concrete edging strip (p21 marks 1 to 4, back-projected through the photo
// camera); its back edge is where the soil meets the lawn in the same photo. bedEdge runs west to east along the edging.
export const bedEdge=spline([[18.6,37.4],[19.4,36.1],[21.06,35.34],[21.78,33.64],[23.16,33.31]])
export const bedPoly=[...bedEdge,[23.6,33.45],[23.0,34.0],[22.3,35.0],[22.2,36.1],[21.9,38.0],[21.3,39.4],[20.0,39.4]]
// signed distance to the bed, negative inside (even-odd polygon distance)
export const bedSd=(X,Y)=>{
 let d=1e9,s=1
 for(let i=0,j=bedPoly.length-1;i<bedPoly.length;j=i++){
  const [ax,ay]=bedPoly[j],[bx,by]=bedPoly[i],ex=bx-ax,ey=by-ay,wx=X-ax,wy=Y-ay
  const t=Math.max(0,Math.min(1,(wx*ex+wy*ey)/(ex*ex+ey*ey)))
  d=Math.min(d,hypot(wx-ex*t,wy-ey*t))
  if((ay>Y)!==(by>Y)&&X<ax+ex*(Y-ay)/ey)s=-s
 }
 return s*d
}
export const walkDist=(X,Y)=>{
 let best=1e9
 for(let i=0;i<walkLine.length-1;i++){
  const [ax,ay]=walkLine[i],[bx,by]=walkLine[i+1],dx=bx-ax,dy=by-ay
  const t=Math.max(0,Math.min(1,((X-ax)*dx+(Y-ay)*dy)/(dx*dx+dy*dy)))
  best=Math.min(best,hypot(X-ax-t*dx,Y-ay-t*dy))
 }
 return best-WALK_W/2
}
export const paved=(X,Y)=>Math.min(pbox(X,Y,-12.6,16.7,16.8,21.9),pbox(X,Y,16.2,19.9,18.4,21.8),pbox(X,Y,15.5,17.2,16.8,19.6),pbox(X,Y,-1.3,4.7,-3.4,.8),pbox(X,Y,4.0,7.7,33.7,36.0),X>18&&X<24&&Y>33&&Y<40?bedSd(X,Y):1e3,pbox(X,Y,37.2,51.2,-16.2,-9.8),X>17&&X<26.5&&Y>18&&Y<34?walkDist(X,Y):1e3)

// The yard lawn and the bare orchard floor round it. The lawn is a rounded rectangle traced off the z19 satellite tile
// (g0.jpg, layout.json: x = (u - u0) / k, y = -(v - v0) / k): dark turf from the west oaks to the shed, the road verge to the
// back-lawn elms. Its edge is a shallow field ditch (1.2 m wide, 0.25 m deep, cosine section) on the west, north and east
// sides; the south edge is the road and the east edge below y 12 is the gravel drive, so the ditch fades out there.
// Everything outside the lawn and inside an orchard block is bare dirt (no grass blades, soil albedo, sparse dry weeds).
export const LAWN={x0:-25.4,x1:33.2,y0:-38.5,y1:41,r:3.5}
export const DITCH={half:.6,depth:.25}
const sstep=(a,b,x)=>{const t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t)}
// signed distance to the lawn edge, negative on the lawn
export function lawnSd(X,Y){
 const {x0,x1,y0,y1,r}=LAWN,qx=abs(X-(x0+x1)/2)-(x1-x0)/2+r,qy=abs(Y-(y0+y1)/2)-(y1-y0)/2+r
 return hypot(max(qx,0),max(qy,0))+min(max(qx,qy),0)-r
}
// how far the ground is dug at (X,Y), meters (0 away from the ditch); the shader copies this (terrain/Ditch.js)
export function ditchDepth(X,Y){
 const d=abs(lawnSd(X,Y)),{half,depth}=DITCH
 if(d>=half)return 0
 const on=X<(LAWN.x0+LAWN.x1)/2?sstep(-36,-30,Y):sstep(12,17,Y)
 return depth*.5*(1+Math.cos(Math.PI*d/half))*on
}
// the orchard blocks' extents plus the strip between the west and east blocks north of the lawn
export const orchardFloorBoxes=[...orchardBlocks.map(b=>b.bounds),[29.5,33,41,141]]
// signed distance to the bare orchard floor, negative on it (the lawn is cut out of the blocks)
export const orchardFloorSd=(X,Y)=>max(Math.min(...orchardFloorBoxes.map(([x0,x1,y0,y1])=>pbox(X,Y,x0,x1,y0,y1))),-lawnSd(X,Y))
// 1 on the lawn, 0.4 down in the ditch, 0 on the orchard floor: scales every grass channel of the sward mask
export function grassKeep(X,Y){
 const s=lawnSd(X,Y),inFloor=Math.min(...orchardFloorBoxes.map(([x0,x1,y0,y1])=>pbox(X,Y,x0,x1,y0,y1)))<0
 if(!inFloor)return 1
 return (1-.6*sstep(-1.2,-.4,s))*(1-sstep(.3,.9,s))
}
