import {hipShape} from './roof.js'
// Local meters, +X east, +Y north, doorway origin. Approximate dimensions from
// reference photos, supplied aerial and Esri World Imagery, checked against NAIP.
import {block,T,S,R,rx,ry,align} from './renderer.js'
import {lathe,prism,smoothLathe,extrude,loft,leaf} from './shapes.js'
const {cos,sin,PI,hypot,abs,max,min}=Math
export * from './yard_geo.js'
import {trees,firs,orchardBlocks,roofs,inBox,roofAt,bedEdge,bedSd} from './yard_geo.js'
const TAUc=Math.PI*2
const lowBall=smoothLathe(Array.from({length:13},(_,i)=>[sin(PI*i/12),-cos(PI*i/12)]),28)
const stick=smoothLathe([[0,0,1],[1,0,1],[.7,1,1],[0,1,1]],10)
const rod=smoothLathe([[0,0,1],[1,0,1],[1,1,1],[0,1,1]],28)
const leafG=leaf(false),bladeG=leaf(true)
const potG=smoothLathe([[0,0,1],[.1,0,1],[.14,.012],[.185,.18],[.207,.26],[.216,.285],[.224,.3],[.222,.315],[.212,.323],[.2,.32],[.192,.306,1],[.18,.285,1],[.165,.25,1]],40)
const soilG=smoothLathe([[0,.268,1],[.1,.265],[.17,.255],[.176,.24,1],[0,.24,1]],28)
const sq=(h,z)=>Array.from({length:48},(_,i)=>{const a=TAUc*i/48,c=cos(a),s2=sin(a);return [h*Math.sign(c)*Math.pow(Math.abs(c),.25),h*Math.sign(s2)*Math.pow(Math.abs(s2),.25),z]})
const planterG=loft([sq(.15,0),sq(.165,.02),sq(.215,.4),sq(.225,.425),sq(.215,.45)],40)
const stoolG=smoothLathe([[0,0,1],[.15,0,1],[.185,.06],[.215,.22],[.185,.4],[.15,.46,1],[0,.46,1]],40)
const tyreG=smoothLathe([[.2,-.1,1],[.3,-.105],[.35,-.085],[.372,-.04],[.378,0],[.372,.04],[.35,.085],[.3,.105],[.2,.1,1]],36)
const rimG=smoothLathe([[0,.02,1],[.06,.026],[.12,.006],[.205,0,1],[.205,-.02,1],[0,-.02,1]],32)
const M90=T().set(0,0,1,0,1,0,0,0,0,1,0,0,0,0,0,1)
const wellG=smoothLathe([[0,0,1],[.5,0,1],[.5,.04,1],[0,.04,1]],32)
const tankG=smoothLathe([[0,0,1],[.13,0,1],[.15,.03],[.15,.32],[.12,.4],[.05,.44],[.04,.47,1],[0,.47,1]],24)
export function site(){
 const fixed=[],orchard=[]
 let seed=414
 const rnd=()=>{seed=Math.imul(seed,1664525)+1013904223|0;return (seed>>>0)/4294967296}
 const draw=(p,matrix,color,kind=0)=>fixed.push({p,matrix,color,kind,far:true})
 const cube=(x,y,z,w,d,h,c,k)=>draw(block,T(x,y,z).multiply(S(w,d,h)),c,k??(c===white||c==='#f1ead2'?17:c===plaster?10:c===wood?11:c===stone?23:0))
 const line=(p,q,r,c)=>draw(stick,align(p,q,r),c,c===white||c==='#f1ead2'?17:0)
 const brick='#b57156',plaster='#a8a398',wood='#573b2d',roof='#2f3438',glass='#26333a',stone='#bcb6a6',trim='#42342e',white='#e9e5d7'
 const TAU=PI*2
 const tint=(c,f)=>'#'+[1,3,5].map(i=>Math.max(0,Math.min(255,Math.round(parseInt(c.slice(i,i+2),16)*f))).toString(16).padStart(2,'0')).join('')
 // One leaf blade: base at (x,y,z), azimuth az of its lean, tilt from vertical, roll about its own axis
 const leafAt=(x,y,z,az,tilt,roll,len,wid,c,g=leafG)=>draw(g,T(x,y,z).multiply(R(az)).multiply(rx(tilt)).multiply(R(roll)).multiply(S(wid,wid,len)),c,18)
 // Soft foliage mass: a dark smooth core inside a shell of leaves, irregular silhouette, sun-lit on top
 const oval=(x,y,z,a,b,c,color)=>{
  const r=(a+b+c)/3
  draw(lowBall,T(x,y,z).multiply(S(a*.9,b*.9,c*.9)),tint(color,.5),0)
  if(r<.12)return
  const ls=Math.min(.2,Math.max(.07,.75*r)),count=Math.min(r<.3?28:200,Math.round(12.6*r*r/(ls*ls*.3)))
  for(let i=0;i<count;i++){
   const u=rnd()*1.3-.3,th=rnd()*TAU,rr=Math.sqrt(1-u*u),d=[rr*cos(th),rr*sin(th),u]
   const nx=d[0]/a,ny=d[1]/b,nz=d[2]/c,nl=hypot(nx,ny,nz),len=ls*(.75+.5*rnd())
   leafAt(x+a*d[0]*.93,y+b*d[1]*.93,z+c*d[2]*.93,Math.atan2(nx,-ny),Math.acos(Math.max(-1,Math.min(1,nz/nl))),rnd()*TAU,len,len*.6,tint(color,.78+.45*(.5*u+rnd()*.35)))
  }
 }
 // A rosette or tuft: leaves fanning from one base point
 const tuft=(x,y,z,n,len,c,g=leafG,spread=1.15,wid=.5)=>{
  for(let i=0;i<n;i++){
   const k=i/n,az=i*2.39996,tilt=.12+spread*Math.pow(k,.8)*.8+rnd()*.12,l=len*(.65+.5*(1-k*.4)*rnd()+.35*(1-k))
   leafAt(x+cos(az)*.01,y+sin(az)*.01,z,az+PI,tilt,rnd()*.5,l,l*wid,tint(c,.8+.4*rnd()),g)
  }
 }
 const flower=(x,y,z,r,c)=>draw(lowBall,T(x,y,z).multiply(S(r,r,r*.8)),c,21)
 // A smooth terracotta or painted pot with a rolled rim, real soil and a leafy plant
 const pot=(x,y,z,s,c,leafc='#466037',n=46,flowers=null)=>{
  draw(potG,T(x,y,z).multiply(S(s,s,s)),c,21)
  draw(soilG,T(x,y,z).multiply(S(s,s,s)),'#3b2c20',0)
  tuft(x,y,z+.25*s,n,.3*s,leafc,leafG,1.0,.42)
  if(flowers)for(let i=0;i<7;i++){const a=rnd()*TAU,r=.02+rnd()*.14*s;flower(x+cos(a)*r*1.5,y+sin(a)*r*1.5,z+(.36+rnd()*.14)*s,.028*s+.012,flowers[i%flowers.length])}
 }
 function hip(x,y,z,w,d,h){
  const u=w/2,v=d/2,{p,edges}=hipShape(w,d,h)
  draw(new Float32Array(p),T(x,y,z),roof,7)
  cube(x,y,z-.14,w,d,.14,wood)
  cube(x,y,z-.19,w-.036,d-.036,.05,trim)
  for(const sign of [-1,1]){
   line([x-u,y+sign*v,z-.018],[x+u,y+sign*v,z-.018],.052,'#463630')
   line([x+sign*u,y-v,z-.018],[x+sign*u,y+v,z-.018],.052,'#463630')
  }
  for(const [a,b] of edges)line([x+a[0],y+a[1],z+a[2]],[x+b[0],y+b[1],z+b[2]],.075,trim)
 }
 function windowAt(x,y,z,w,h,ang=0,k=h<1.6?12:8,tc=trim,sill=wood){
  const base=T(x,y,z).multiply(R(ang))
  const slab=(d,a,b,c,k=0)=>draw(block,base.clone().multiply(T(0,-d,0)).multiply(S(a,.052,b)),c,k)
  const m=k===19||tc==='#3a3330'?.05:.115
  slab(.01,w+m,h+m*.75,tc);slab(.047,w,h,glass,k)
  if(w>1)slab(.08,.034,h,wood)
  if(k===13)draw(block,base.clone().multiply(T(0,-.077,h*.43)).multiply(S(w,.044,.033)),trim)
  if(k!==19)draw(block,base.clone().multiply(T(0,-.08,-.08)).multiply(S(w+.16,.18,.09)),sill)
 }
 // Split-level AC condenser: pale gray cabinet, dark coil grille on every side but the back, corner posts, top fan guard.
 // (x,y) is the center, w wide along the wall, d deep, h tall, ang the direction its front faces
 function acUnit(x,y,w,d,h,ang){
  const base=T(x,y,0).multiply(R(ang)),k=(lx,ly,lz,a,b,c,col,kd=0)=>draw(block,base.clone().multiply(T(lx,ly,lz)).multiply(S(a,b,c)),col,kd)
  k(0,0,0,w+.1,d+.1,.06,'#8d8a83',23)
  k(0,0,.06,w,d,h-.06,'#4a4d4c')
  // corner posts stand 3 mm proud of the cabinet and the grille slats 8 mm off it, so no two faces share a plane (no flicker)
  for(const sx of [-1,1])for(const sy of [-1,1])k(sx*(w/2-.022),sy*(d/2-.022),.06,.056,.056,h-.06,'#b9bab5')
  k(0,0,h-.06,w+.01,d+.01,.06,'#b9bab5')
  k(0,0,.06,w+.01,d+.01,.05,'#b9bab5')
  for(let z=.14;z<h-.08;z+=.045){k(0,-d/2-.008,z,w-.07,.006,.012,'#9c9e9a');for(const sx of [-1,1])k(sx*(w/2+.008),0,z,.006,d-.07,.012,'#9c9e9a')}
  draw(smoothLathe([[0,0,1],[w*.36,0,1],[w*.36,.025,1],[0,.025,1]],28),base.clone().multiply(T(0,0,h)),'#2c2e2e',0)
  k(0,0,h+.026,w*.7,.012,.01,'#8a8c88');k(0,0,h+.026,.012,w*.7,.01,'#8a8c88')
 }
 // Split-level west wing and low center, recessed entry, garage facing east.
 // The rear wall is notched where the veranda slider sits: the slider runs at 45 degrees (real47, real48, real49), its east
 // end on the wall line at x 6.93 and its west end 1.47 m back at y 15.57, leaving a small pocket beside the brick pillar
 // the jacuzzi nook is cut 3 m into the rear wall between x -3.49 and -1.05 ( p05, p14, her notes ): its slider opens west
 // into the office, so the house body is three blocks around it
 cube(-7.62,8.85,0,8.26,16.3,3.31,plaster)
 cube(-2.27,7.37,0,2.44,13.34,3.31,plaster)
 cube(1.425,8.55,0,4.95,15.7,3.31,plaster)
 cube(1.425,16.7,0,4.95,.6,3.4,plaster)
 cube(5.415,8.135,0,3.03,14.87,3.31,plaster)
 cube(10.405,8.85,0,6.95,16.3,3.31,plaster)
 draw(extrude([[5.46,15.57],[6.93,17.04],[6.93,15.57]],0,3.31),T(),plaster,10)
 cube(-5.25,7.36,0,3.4,14.7,3.3,brick,6) // the wing's stucco front runs east to x -6.95 before the brick starts (p37)
 cube(-1.87,6.995,0,3.24,13.97,3.3,brick,6) // stops behind the jacuzzi nook's back wall; its east face is the entry's west return
 cube(5.355,7.1,0,6.71,14.2,3.3,brick,6)
 cube(-9.16,.68,0,4.42,.16,1.12,brick,6)
 cube(-11.81,3.14,0,.26,4.93,1.12,brick,6)
 cube(-11.67,.76,0,.6,.48,3.33,brick,6)
 cube(12.5,2.95,0,8.8,9.3,3.55,plaster)
 // the garage wing's brick wainscot is notched under both windows (p27 marks 1 to 3): it steps down, across and back up, and
 // the windows run down into the notch onto a rowlock sill
 for(const [a,b,h] of [[8.06,10.03,1.08],[10.03,11.07,.78],[11.07,13.83,1.08],[13.83,14.87,.78],[14.87,17.02,1.08]])cube((a+b)/2,-1.695,0,b-a,.14,h,brick,6)
 for(let x of [8.14,16.94])cube(x,-1.61,0,.38,.38,3.55,brick,6)
 // main roof stops short of the balcony deck at the rear; the porch hip carries the rear eave (p14, real46)
 // its east eave runs .575 m out from the north stretch of the east wall; a short hip carries the eave out the same
 // distance round the 0.4 m bump of the south stretch, so the gutter line steps with the wall (her east notes, p26)
 hip(3.89,7.68,3.41,21.13,17.535,2.58)
 hip(14.38,10.85,3.395,.95,2.73,.14)
 hip(...roofs[1])
 // The west wing roof stops at the upper rear wall: the balcony deck is a walkway with no roof inside its footprint (p14, real53)
 hip(-7.615,8.1,3.4,9.37,16.7,.8)
 // upper story: the west two thirds face the street; the east part steps back about 0.9 m under the same hip ( photo 59 )
 cube(-8.7,10.28,3.45,6.1,12.9,2.6,plaster)
 cube(-4.575,10.73,3.45,2.15,12,2.6,plaster)
 // the upper hip's north eave stops over the stucco post, so the deck sticks out past it (p14); roofs[3] keeps the walking footprint, which stops
 // at the upper rear wall so the deck and the porch under it stay open ground for the monkey
 // its west eave reaches 0.8 m past the wall (her p37/p38 notes), with three small dark soffit lights under it
 hip(-7.775,10.61,6.2,9.55,15.08,1.63)
 for(const y of [11.1,10.3,8.6]){cube(-12.15,y,5.985,.16,.16,.025,'#2a2622',0);cube(-12.15,y,5.981,.11,.11,.006,'#bdb8a8',0)}
 // Roof fixtures seen on the shingles (real55, real56, photo 01): a terracotta vent stack with its cap at the back, a louvered
 // box vent; none on the garage or the east slope (p26, p46)
 for(const [x,y] of [[4.1,13.2]]){
  const z=roofAt(x,y)-.06
  cube(x,y,z,.3,.3,.55,'#a8654a',0)
  cube(x,y,z+.55,.38,.38,.05,'#7a4a38',0)
 }
 {const x=-3.0,y=14.5,z=roofAt(x,y)-.05
  cube(x,y,z,.75,.6,.22,'#8e5a45',0)
  for(let q=0;q<4;q++)cube(x,y-.31,z+.04+q*.045,.65,.02,.025,'#2a1f1a',0)
 }
 // bronze aluminum sliders with light vertical blinds behind the glass: a wide one near the west end, a narrow one right of center
 for(const [x,w] of [[-10.68,1.3],[-6.83,.9]])windowAt(x,3.82,4.75,w,1.1,0,12,'#3a3330','#3a3330')
 // Upper west wall, as photo real53 shows it: a tall window each side of the chimney bay and a small high one toward the front
 // the two tall ones start higher above the wing roof ledge, and the small one is a taller single-hung with a meeting rail
 for(const [y,w,z,h] of [[5.4,1.35,4.55,1.3],[8.2,.9,4.6,1.2],[10.3,1.1,4.2,1.5],[15.05,.85,4.2,1.5]])windowAt(-11.73,y,z,w,h,-PI/2,8,'#3a3330','#3a3330')
 cube(-11.81,8.2,5.2,.05,.9,.04,'#3a3330',0)
 // the corner bedroom's west window lines up with its front window: same sill, head and bronze frame (real59, p37)
 windowAt(-11.8,4,1.69,1.64,1.27,-PI/2,12,'#3a3330','#3a3330')
 // Chimney (p37, p38, her notes): one thick plain stucco chase standing .55 m proud of the upper west wall from the wing roof
 // to well above the ridge line; on the first floor a firebox bump-out under the wing eave whose underside slants back to the wall
 for(const [x,y,z] of [[-11.825,12.0,8.45]]){
  cube(x,y,3.27,.95,1.2,z-3.27,plaster)
  draw(prism([[-11.74,1.55],[-11.74,3.22],[-12.3,3.22],[-12.3,1.95]],1.2),T(0,y,0),plaster,10)
  cube(x,y,z,.86,1.12,.12,stone);line([x,y,z],[x,y,z+.45],.17,trim)
  cube(x,y,z+.45,.49,.5,.08,trim)
 }
 // Front wall: tall openings behind dark solar screens between wide and narrow brick piers, as photo 59 spaces them
 for(const [x,w] of [[-6.224,.632],[-5.564,.421],[-4.776,.724],[-3.924,.724],[-3.118,.724],[-2.311,.724],[-1.679,.211],[-1.175,.541]])windowAt(x,-.026,1.0,w,2.05,0,19)
 for(let i=0;i<5;i++)windowAt(3.392+i*.874,-.04,1.0,.683,2.05,0,19)
 for(const x of [10.55,14.35])windowAt(x,-1.72,.9,.96,2.27,0,13,trim,tint(brick,.9))
 windowAt(-9.3,.69,1.69,1.5,1.27,0,12,'#3a3330','#3a3330')
 cube(-9.3,.6,1.55,1.98,.24,.12,plaster) // projecting stucco ledge under the west wing window
 // Brick rowlock courses (her p27 note): the ledge bricks stand on their long edge with their ends facing out, so the lip reads
 // as a row of short upright units over the running bond. Mortar bed behind, each unit's shade varied, a pale weathered top.
 // (x0, x1) along the wall, yf the course's front face, z its bottom, h its height
 const rowlock=(x0,x1,yf,z,h=.135,d=.16)=>{
  cube((x0+x1)/2,yf+d/2+.006,z,x1-x0,d,h-.004,'#a39687',0)
  const n=Math.max(1,Math.round((x1-x0)/.068)),u=(x1-x0)/n
  for(let i=0;i<n;i++){const v=Math.sin(i*91.7+x0*13.1)*43758.5;cube(x0+u*(i+.5),yf+d/2,z+.004,u-.012,d,h-.012,tint(brick,.8+.32*(v-Math.floor(v))),0)}
  cube((x0+x1)/2,yf+.029,z+h-.01,x1-x0,.058,.022,'#c7af91')
 }
 for(const [x,y,z,w] of [[-3.6,-.035,.87,6.7],[5.055,-.035,.87,6.11],[-9.16,.62,1.075,4.42]])rowlock(x-w/2,x+w/2,y-.08,z)
 for(const [a,b] of [[8.135,10.03],[11.07,13.83],[14.87,16.905]])rowlock(a,b,-1.85,1.047)
 // the notch sills, one course lower and a little prouder, under the two garage-wing windows
 for(const x of [10.55,14.35])rowlock(x-.52,x+.52,-1.87,.78,.12,.18)
 // Scuppers and front roof skylight.
 for(const [x,y,z] of [[-11.35,.43,3.37],[-6.92,-.15,3.37],[8.02,-1.85,3.57],[16.77,-1.85,3.57],[-11.18,4.03,6.2],[-11.18,16.62,6.2]]){
  const b=z>5?3.42:.13
  line([x,y,b],[x,y,z],.05,'#725248')
  line([x,y,b],[x,y-.22,b-.07],.053,'#765547')
 }
 draw(lowBall,T(.42,3.06,4.96).multiply(rx(.23)).multiply(S(.57,.71,.18)),'#efeee3')
 // Recessed entry (photos 59, 60, p29, p33): double raised-panel doors in natural stained wood with a white-framed
 // sidelight each side, set back in the brick front between brick returns; a porch light hangs on each return
 {
  const DY=.62,DX=.875,DZ=.63,door='#a8693a',shadow='#6a4222',field='#b67a48',cas='#ecebe4'
  // Square white casing flush between the brick returns (x -.25 to 2.0): head, jambs and mullions share one front plane,
  // with an equal sidelight each side of the door pair (her door note)
  const CY=.67,CT=.06,H=2.35,X0=-.25,X1=2.0
  const bar=(x0,x1,z,h)=>cube((x0+x1)/2,CY,z,x1-x0,CT,h,cas,17)
  bar(X0,X1,DZ+H,.1)
  bar(X0,-.175,DZ,H)
  bar(.105,.185,DZ,H)
  bar(1.565,1.645,DZ,H)
  bar(1.925,X1,DZ,H)
  for(const [x0,x1] of [[-.175,.105],[1.645,1.925]]){const x=(x0+x1)/2
   cube(x,CY,DZ,x1-x0,CT,.12,cas,17)
   cube(x,CY,DZ+H-.12,x1-x0,CT,.12,cas,17)
   cube(x,.655,DZ+.12,x1-x0-.06,.02,H-.24,glass,8)
  }
  for(const [x0,x1] of [[.185,DX],[DX,1.565]]){
   const x=(x0+x1)/2,w=x1-x0
   cube(x,.7,DZ,w,.05,H,door,11)
   for(const j of [-.165,.165])for(const [z,h] of [[.1,.72],[.9,.26],[1.24,.95]]){
    cube(x+j,.665,DZ+z,.23,.03,h,shadow,11)
    cube(x+j,.655,DZ+z+.035,.18,.02,h-.07,field,11)
   }
  }
  cube(DX,.69,DZ,.02,.05,H,shadow)
  for(const sign of [-1,1])line([DX+sign*.07,.645,DZ+.9],[DX+sign*.07,.645,DZ+1.05],.016,'#c9a45a')
  cube((X0+X1)/2,.66,DZ,X1-X0,.08,.02,'#8a8a85',0)
  // Porch lanterns, one on each brick return inside the recess, hanging out over the landing near the door head (p29, p33)
  for(const [lx,a] of [[X1-.005,-PI/2],[X0+.005,PI/2]]){
   const lb=T(lx,.32,2.75).multiply(R(a))
   const lk=(x,y,z,w,d,h,c)=>draw(block,lb.clone().multiply(T(x,y,z)).multiply(S(w,d,h)),c,0)
   lk(0,0,0,.15,.04,.31,trim)
   lk(0,-.13,.1,.03,.2,.03,trim)
   lk(0,-.24,-.1,.14,.14,.32,'#e1ce94')
   for(const sx of [-1,1])for(const sy of [-1,1])lk(.065*sx,-.24+.065*sy,-.11,.02,.02,.34,trim)
   lk(0,-.24,.22,.2,.2,.04,trim)
   lk(0,-.24,-.13,.18,.18,.03,trim)
  }
  // Concrete steps traced off real60 and photo 59 (door pair = 1.43 m for scale): the landing fills the recess and runs on
  // in front of the east brick return; the middle step has a rounded west end under the birdbath, a rough gray block
  // beside it, and reaches east to the right window's far jamb; the long bottom step starts under the west door leaf
  // and runs east past that window toward the walk
  const conc='#88857d'
  draw(extrude([[2.0,.62],[-.25,.62],[-.25,-.4],[2.5,-.4],[2.5,0],[2.0,0]],0,.63),T(),conc,23)
  const midW=Array.from({length:13},(_,k)=>{const a=PI/2+k*PI/12;return [.35+.275*cos(a),-.675+.275*sin(a)]})
  draw(extrude([[3.2,-.4],...midW,[3.2,-.95]],0,.42),T(),conc,23)
  draw(extrude([[4.6,-.95],[.38,-.95],[.38,-1.5],[4.6,-1.5]],0,.21),T(),conc,23)
  cube(-.15,-.66,0,.32,.4,.4,'#8f8c84',23)
  draw(smoothLathe([[0,0,1],[.13,0,1],[.09,.08],[.075,.36],[.1,.42],[.27,.47],[.29,.52,1],[0,.52,1]],28),T(.35,-.66,.42),'#a7a399',23)
  draw(smoothLathe([[0,.5,1],[.24,.5,1],[0,.5,1]],20),T(.35,-.66,.42),'#6f7a7c',21)
  pot(1.02,-.22,.63,1.1,'#a85a3e','#4f7a3a',60)
  pot(2.85,-.68,.42,1.05,'#a85a3e','#4f7a3a',60)
  // Birdhouse on its post at the sidelight
  const BX=1.93,BY=-.28,BZ=.63
  line([BX,BY,BZ],[BX,BY,BZ+1.0],.024,white)
  draw(smoothLathe([[0,0,1],[.11,0,1],[.113,.02],[.11,.2,1],[0,.2,1]],28),T(BX,BY,BZ+.98),white,20)
  draw(smoothLathe([[0,.17,1],[.03,.15],[.17,.01],[.175,0,1],[0,0,1]],28),T(BX,BY,BZ+1.18),'#4a4440',0)
  draw(lowBall,T(BX,BY-.105,BZ+1.11).multiply(S(.032,.02,.04)),'#1b1713',0)
 }
 // Garden hose coiled by the east bed
 for(let i=0;i<42;i++){
  const p=t=>[5.3+.49*cos(t*.33),-1.25+.33*sin(t*.33),.044+t*.0009]
  line(p(i),p(i+1),.012,'#296963')
 }
 line([5.35,-.07,.39],[5.32,-.93,.06],.018,'#296963')
 // East elevation: two recessed overhead doors, wide brick return and
 // two offset stucco bays. All dimensions in meters from the photo ratios.
 // Photo 54: the south door is the narrow one (about 2.8 m, four panels a row), the north door about 3.7 m (five),
 // both beige and shut, between a slim brick pier, a center pier with its light, and a wide brick return
 for(const [y,W,n] of [[.27,2.82,4],[4.33,3.72,5]]){
  cube(16.989,y,0,.158,W+.13,2.757,'#c9c1ab',17)
  for(let j=0;j<5;j++){
   cube(17.093,y,.051+j*.53,.088,W,.527,'#e9e1ca',17)
   if(j<4)for(let q=0;q<n;q++){
    const pw=(W-.1)/n,Y=y-W/2+.05+pw*(q+.5)
    cube(17.146,Y,.104+j*.53,.02,pw-.1,.409,'#d6cdb6',17)
    cube(17.161,Y,.125+j*.53,.025,pw-.13,.366,'#e6ddc6',17)
   }
  }
  for(const sign of [-1,1])cube(17.175,y+sign*(W/2+.03),0,.108,.073,2.749,'#d2c8ab')
  cube(17.163,y,2.714,.123,W+.18,.067,'#d9cfb7',17)
 }
 for(const [Y,W] of [[-1.575,.55],[2.04,.52],[6.94,1.4]])cube(17.041,Y,0,.476,W,3.434,brick,16)
 cube(17.332,2.04,2.987,.11,.21,.36,'#41352b')
 cube(17.409,2.04,3.016,.1,.181,.235,'#dac6a0')
 // The east wall steps at y 11.64 (p26 marks 1 and 2): the south stretch with the narrow window stands 0.4 m proud (x 14.28),
 // the north stretch with the big window is the plane at x 13.88 that runs to the back corner. One continuous eave over both
 cube(14.08,9.62,0,.4,4.04,3.31,plaster)
 // under one continuous eave (p26); the garage roof runs on north over the utility alcove and ends at y 9.6, where it meets
 // the house roof in a valley (real55, real56)
 for(const [X,Y,Z,W,H] of [[14.299,11.17,2.172,.52,.984],[13.899,15.78,1.724,1.42,1.475]]){
  windowAt(X,Y,Z,W,H,PI/2,W<1?12:8)
  cube(X+.089,Y,Z,.043,.039,H,trim)
 }
 // the big one is a horizontal slider: its north sash sits in front, the south one a step further in (her east note)
 {const X=13.899+.115,Y0=15.78,Y1=15.78+1.42/2,Z=1.724,H=1.475
  for(const y of [Y0+.02,Y1-.02])cube(X,y,Z,.03,.04,H,trim)
  for(const z of [Z,Z+H-.04])cube(X,(Y0+Y1)/2,z,.03,Y1-Y0,.04,trim)
 }
 for(let y of [12.122,14.4,16.391]){
  cube(13.917,y,.219,.045,.434,.164,'#302d26')
  for(let n=0;n<3;n++)cube(13.948,y,.237+.05*n,.028,.42,.015,'#8e7962')
 }
 // Red paved utility alcove and wheelie bins
 cube(15.925,9.093,.005,3.29,2.974,.043,brick,6)
 for(let [x,y,w,h,body] of [[15.663,8.371,.774,1.228,'#282b2a'],[16.236,8.96,.707,1.165,'#515961'],[15.42,10.05,.483,.759,'#757975']]){
  cube(x,y,.136,w*.95,w,h-.119,body)
  for(const s of [-1,1])line([x-w*.36,y+s*w*.45,.173],[x-w*.36,y+s*w*.55,.173],.132,'#151616')
  cube(x,y,h-.024,w*1.08,w*1.09,.076,'#393e40')
  draw(lowBall,T(x,y,h+.046).multiply(S(.506*w,.52*w,.108)),body)
  for(let j of [-1,1])cube(x+.489*w,y+j*w*.308,.18,.029,.03,h*.72,body)
  cube(x+.496*w,y,h*.742,.03,w*.42,.098,'#373b3a')
  cube(x+.524*w,y,h*.758,.023,w*.259,.031,'#a8a398')
 }
 // Electric service on the garage's north wall right beside its brick pier (real55, real56, p47, her east notes): a tall
 // cream meter panel with the round glass meter in its upper third and a small box under it; the gray disconnect box
 // sits on the house wall to the north, above the AC
 cube(16.45,7.625,.95,.4,.05,1.15,'#cfc9b4',0)
 cube(16.45,7.655,1.0,.34,.01,1.05,'#c3bda7',0)
 draw(rod,T(16.45,7.65,1.66).multiply(rx(-PI/2)).multiply(S(.09,.09,.06)),'#d8dad6',0)
 cube(16.45,7.625,.45,.22,.05,.22,'#cfc9b4',0)
 // downspout down the front of that pier from the garage gutter, kicking out onto the drive (p47)
 line([17.34,7.5,.13],[17.34,7.5,3.45],.05,'#725248')
 line([17.34,7.5,3.45],[17.55,7.5,3.57],.05,'#725248')
 line([17.34,7.5,.13],[17.56,7.5,.06],.053,'#765547')
 cube(14.32,9.4,1.3,.08,.2,.3,'#8e908c',0)
 cube(13.9,9.4,.72,.03,.03,.58,'#8a8c88',0)
 // AC condenser against the wall just north of the alcove corner, the little metal can in front of it (real55, real56)
 acUnit(14.7,10.05,.74,.74,.8,PI/2) // its back 0.05 m off the wall's south stretch at x 14.28
 // White garden chair and low stool at the end of the garage
 const chair=[17.694,7.432]
 for(const [x,y,w,h] of [[...chair,.561,.465],[17.654,6.949,.304,.415]]){
  cube(x,y,h,w,w,.053,white,17)
  for(let i of [-1,1])for(let j of [-1,1])line([x+i*w*.491,y+j*w*.47,.019],[x+i*w*.37,y+j*w*.376,h+.02],.026,white)
 }
 for(let i=-4;i<=4;i++)line([17.443,7.432+i*.057,.488],[17.351,7.432+i*.061,.947-.007*i*i],.019,white)
 for(let i=-4;i<4;i++)line([17.35,7.432+i*.061,.947-.007*i*i],[17.35,7.432+(i+1)*.061,.947-.007*(i+1)**2],.028,white)
 for(let i of [-1,1]){
  const y=7.432+i*.266
  line([17.423,y,.719],[17.894,y,.68],.029,white)
  line([17.894,y,.68],[17.913,y,.463],.026,white)
 }
 // Curved masonry edging, river stones, planters and low silvery foliage
 const edging=y=>17.55-.014*(y-10.7)**2-1.04*Math.max(0,y-16.85)**2/5
 const pebble=(x,y,z,w,h,d,c)=>draw(lowBall,T(x,y,z).multiply(S(w,h,d)),c)
 for(let j=0;j<26;j++){
  const y=10.72+j*.281,x=edging(y),angle=-Math.atan((edging(y+.07)-edging(y-.07))/.14)
  const piece=(z,d,h,c)=>draw(block,T(x,y,z).multiply(R(angle)).multiply(S(d,.281/cos(angle)-.008,h)),c,14)
  piece(.01,.172,.155,['#a69a84','#9b8f7a','#ada18b','#968a76'][j%4])
  piece(.165,.178,.075,'#b3a78f')
  cube((13.763+x)/2,y,.003,x-13.763,.295,.116,'#46372b')
  for(let n=0;n<3;n++)pebble(x-.219-rnd()*.853,y+rnd()*.16,.178,.093+rnd()*.089,.093,.065+rnd()*.132,['#ad8258','#b6ab96','#867564','#b9ac8e'][j%4])
  // north half: silver-white dusty miller billowing over the block wall toward the privet corner (real57); the middle
  // carries the big round hollyhock leaves (real56); the south half by the AC is the rock pile (below)
  if(j>=12&&j<27)for(let a=0;a<5;a++){
   const h=.16+rnd()*.3
   oval(x-.3-rnd()*.9,y+rnd()*.434,.21+h*.8,.2+rnd()*.1,.26,h,j>16&&j<25?['#c4cfcc','#b6c3c0','#d2dad6'][a%3]:j<17?['#4f7a3a','#5d8a40','#46703a'][a%3]:'#4c632f')
  }
 }
 // Photo 56 (pair 5), the bed's south half from the AC to the hollyhocks: a heaped pile of river rocks against the wall,
 // flat slate pieces leaning on it, a round black pond tub, a coiled green hose, loose red bricks on the block wall, a
 // white pedestal urn and one tall hollyhock with red blooms
 {
  let s2=20251;const r2=()=>{s2=Math.imul(s2,1664525)+1013904223|0;return (s2>>>0)/4294967296}
  const wallX=y=>y<11.64?14.28:13.88
  const rockC=['#a89c86','#8d8578','#b5a58a','#7d6e5e','#c2b8a4','#6f6a63','#9a8670']
  for(let n=0;n<120;n++){
   const y=10.8+r2()*2.6,w=wallX(y),e=edging(y)-.2,t=Math.sqrt(r2()),x=w+.1+t*(e-w-.1),heap=.12+.5*(1-t)*(1-Math.max(0,y-12.6)/1.2)
   const a=.05+r2()*.1,b=a*(.7+r2()*.5),c=a*(.55+r2()*.35)
   draw(lowBall,T(x,y,Math.max(.12,heap*(.5+.5*r2()))).multiply(R(r2()*TAU)).multiply(S(a,b,c)),rockC[n%rockC.length],14)
  }
  for(const [x,y,ang] of [[15.25,11.7,.35],[14.15,12.3,-.25],[14.05,12.75,.2]])draw(block,T(x,y,.05).multiply(R(PI/2)).multiply(ry(ang)).multiply(S(.36,.035,.3)),'#4e4c4a',14)
  draw(smoothLathe([[0,0,1],[.48,0,1],[.56,.2,1],[.6,.22,1],[.6,.24,1],[.53,.24,1],[.47,.06,1],[0,.06,1]],36),T(15.75,13.45,.1),'#1d1f1f',0)
  draw(smoothLathe([[0,.17,1],[.52,.17,1],[0,.17,1]],36),T(15.75,13.45,.1),'#28322f',21)
  for(let i=0;i<54;i++){
   const p=t=>[15.95+.34*cos(t*.3),12.55+.24*sin(t*.3),.34+t*.0012]
   line(p(i),p(i+1),.012,'#2f6a4f')
  }
  for(const [x,y,z,a] of [[17.47,12.75,.24,.1],[17.49,12.98,.24,-.08],[17.46,12.86,.3,.02],[17.45,13.2,.24,.15]])draw(block,T(x,y,z).multiply(R(a)).multiply(S(.1,.2,.06)),'#a5402e',0)
  draw(smoothLathe([[0,0,1],[.07,0,1],[.05,.1],[.055,.15],[.15,.22],[.17,.27,1],[.15,.27,1],[0,.25,1]],28),T(17.43,13.85,.24),'#ece9e0',21)
  line([14.25,14.55,.12],[14.2,14.5,1.55],.012,'#4f6a33')
  for(let k=0;k<7;k++)flower(14.23+(r2()-.5)*.08,14.52+(r2()-.5)*.08,.95+k*.08,.035,k%2?'#b8243a':'#d23c52')
 }
 // the block wall turns west along the bed's north end, just under the ramp's bed-side rail; the ramp and the walk
 // meet it, never the soil or the shrubs (real58)
 for(let k=0;k<10;k++){
  const x=13.72+(k+.5)*.2675,c=['#a69a84','#9b8f7a','#ada18b','#968a76'][k%4]
  cube(x,17.95,.01,.2595,.172,.155,c,14)
  cube(x,17.95,.165,.2595,.178,.075,'#b3a78f',14)
 }
 for(const [x,y,c] of [[16.77,11.66,white],[17.038,12.181,'#ba7455'],[16.82,13.239,'#985440'],[17.002,14.92,white],[16.62,15.44,'#a45e37']]){
  pot(x,y,.197,1,c===white?'#ece6d6':c,'#486a3a',50,rnd()<.5?['#e86d8d','#f2c1cf']:null)
 }
 // the big privet against the house's north-east corner, rooted in the corner bed (photo real58)
 for(let j=0;j<16;j++)oval(14.469+rnd()*.888,17.3+rnd()*.25,.37+rnd()*1.374,.433,.378,.663,'#2e492b')
 // Laundry door on the west wall (real53, p38): off-white door, a wide glass lite in its upper half over one raised panel,
 // white casing, brass knob and deadbolt; four gray concrete steps with a dark stained wood rail and balusters on the south side
 {
  const X=-11.75,Y=8.75,z0=.62,h=2.1,cas='#ecebe4',leaf='#e6e2d3'
  cube(X-.025,Y,z0-.01,.05,1.08,.02,'#8a8a85',0)
  cube(X-.025,Y-.495,z0,.05,.09,h+.1,cas,17)
  cube(X-.025,Y+.495,z0,.05,.09,h+.1,cas,17)
  cube(X-.025,Y,z0+h,.05,1.08,.1,cas,17)
  cube(X-.0225,Y,z0,.045,.9,h,leaf,17)
  cube(X-.04,Y,z0+.18,.02,.62,.8,'#d9d5c5',17)
  const gy=.27,l0=1.7,l1=2.62
  cube(X-.039,Y-gy-.03,l0-.06,.04,.06,l1-l0+.12,cas,17)
  cube(X-.039,Y+gy+.03,l0-.06,.04,.06,l1-l0+.12,cas,17)
  cube(X-.039,Y,l0-.06,.04,2*gy,.06,cas,17)
  cube(X-.039,Y,l1,.04,2*gy,.06,cas,17)
  cube(X-.05,Y,l0,.01,2*gy,l1-l0,glass,8)
  const kz=1.42
  cube(X-.047,Y-.34,kz-.09,.014,.05,.3,'#a8925a',0)
  draw(lowBall,T(X-.063,Y-.34,kz).multiply(S(.03,.03,.03)),'#c2a867',0)
  draw(lowBall,T(X-.056,Y-.34,kz+.2).multiply(S(.026,.026,.026)),'#c2a867',0)
  cube(-11.9,Y,0,.3,1.39,.61,'#9a968e',23)
 }
 for(let i=0;i<4;i++)cube(-11.57-i*.294,8.75,0,.305,1.39,.61-i*.152,'#9a968e',23)
 { // one handrail only, on the south side as seen from the lawn (real53, p38): stout newel at the foot, top and bottom rails
  const y=8.75-.68,stain='#3b2a1f'
  for(let i=0;i<=6;i++)cube(-11.59-i*.165,y,.56-i*.08,.045,.045,.88,stain)
  line([-11.6,y,1.45],[-12.75,y,.88],.055,stain)
  line([-11.6,y,.66],[-12.75,y,.09],.035,stain)
  cube(-12.78,y,0,.1,.1,1.0,stain)
 }
 windowAt(-11.75,10.95,2.45,.8,.95,-PI/2,12,trim,trim)
 // AC condenser on the west wall (p38): pale gray cabinet on a low pad, fine dark coil grille on the three open sides,
 // round fan guard on top, and the gray disconnect box on the stucco above it with its conduit running down
 acUnit(-12.15,11.44,.72,.74,.7,-PI/2)
 cube(-11.79,11.2,1.32,.08,.2,.28,'#9a9c98',0)
 cube(-11.77,11.2,.72,.03,.03,.6,'#8a8c88',0)
 line([-14.36,12,0],[-14.36,12,2.16],.024,white)
 for(let j=0;j<4;j++){
  const p=(j,r)=>[-14.36+r*cos(j*PI/2),12+r*sin(j*PI/2),1.94]
  line([-14.36,12,2.16],p(j,1.48),.016,white)
  for(let r=.67;r<1.48;r+=.194)line(p(j,r),p(j+1,r),.005,white)
 }
 // Back porch and balcony
 // The balcony floor projects as an overhang: one cream-brick pillar at the east end, three thin tan posts to the west,
 // a tan fascia beam along the deck edge and a flat stucco soffit underneath, no exposed joists (p14)
 const tan='#b9a988',rail='#3a281d'
 cube(-5.9875,18,3.38,10.425,2.4,.19,rail,11)
 cube(-5.9875,19.13,3.04,10.425,.14,.34,tan,10)
 cube(-11.13,18,3.04,.14,2.4,.34,tan,10)
 cube(-6.0,18.05,3.18,10.3,2.02,.03,'#cfccbc',10)
 // a white pipe runs along the beam top, at the line between the tan beam and the dark deck boards (p14, her 168)
 const pvc='#ecebe4'
 line([-.75,19.235,3.395],[-11.1,19.235,3.395],.024,pvc)
 // The upper roof runs out over the whole deck (p14, p15, p38). A square stucco post at the deck edge holds its corner,
 // the dark wood railing runs from that post to the west end and wraps it, and east of the post stucco knee walls close
 // the deck's corner nook on its north and east sides, open above them
 const bp=-1.0
 const rt=4.31,rcap=4.43,bz=3.7 // top rail, cap board on it, bottom rail a hand's width clear of the deck (p14: the cap sits about 0.9 m over the deck)
 cube((-11.2+bp)/2,19.18,rt,bp+11.2,.12,.12,rail);cube((-11.2+bp)/2,19.18,rcap,bp+11.3,.2,.045,rail)
 cube((-11.2+bp)/2,19.18,bz,bp+11.2,.1,.09,rail)
 cube(-11.2,18,rt,.12,2.4,.12,rail);cube(-11.2,18,rcap,.2,2.5,.045,rail)
 cube(-11.2,18,bz,.1,2.4,.09,rail)
 for(let x=-11.2;x<bp-.1;x+=.25)cube(x,19.18,bz,.045,.045,rt-bz,rail)
 for(let y=16.9;y<19.1;y+=.25)cube(-11.2,y,bz,.045,.045,rt-bz,rail)
 for(let i=1;i<6;i++)cube(-11.2+i*(bp+11.2)/6,19.18,3.57,.1,.1,rcap-3.57,rail) // newel posts between the balusters
 // the deck runs on past the roof: the rail turns at its north-east corner and runs back along the east edge to the stucco post
 cube(bp,18.59,rt,.12,1.18,.12,rail);cube(bp,18.59,rcap,.2,1.3,.045,rail);cube(bp,18.59,bz,.1,1.18,.09,rail)
 for(let y=18.15;y<19.1;y+=.25)cube(bp,y,bz,.045,.045,rt-bz,rail)
 cube(bp,19.18,3.57,.11,.11,rcap-3.57,rail)
 cube(-11.2,19.18,3.57,.11,.11,rcap-3.57,rail)
 // the stucco post at the deck's corner rises to the dropped ceiling, which sits about 0.3 m under the eave (p14)
 const ceil=5.8
 cube(bp,17.85,3.4,.3,.3,ceil-3.4,plaster,10)
 // The cubby (p14, her notes): the deck's east end runs back into the upper floor between x -3.5 and the stucco post.
 // Its east side is a stucco wall from the porch roof up, with a wide open port to look out east above a sill at rail
 // height. The chimney chase stands at the back end of that wall, a little proud of it, flush with the eave
 {const xe=bp,yb=15.0,o0=15.1,o1=17.45,sill=4.4,hd=ceil,ys=12
  cube(-2.25,(yb+16.8)/2,3.41,2.5,16.8-yb,.16,wood) // cubby floor, level with the deck, on top of the nook's ceiling
  cube(-2.25,(ys+yb)/2,3.45,2.5,yb-ys,2.6,plaster) // the rooms behind the cubby, out to the long east wall
  // the cubby sits deep under its roof, so its back and west walls read dark in p14 through the port: a shaded skin on both
  const shade='#6f685d'
  cube(-2.25,yb+.008,3.57,2.48,.016,ceil-3.57,shade)
  cube(-3.492,(yb+16.73)/2,3.57,.016,16.73-yb,ceil-3.57,shade)
  windowAt(-1.65,yb+.03,4.55,.7,.8,PI,12,'#3a3330','#3a3330') // small window in the back wall, seen through the port (her notes on 166)
  // two-panel sliding glass door in the cubby's west wall, like the office slider downstairs (her notes on 166): bronze frame,
  // meeting stiles, the inner panel set back
  {const sy=15.87,w=1.5,z0=3.6,h=2.05,dk='#2e1f17',wx=-3.5
   cube(wx+.04,sy,z0-.05,.1,w+.16,h+.1,dk,0)
   windowAt(wx+.02,sy,z0,w,h,PI/2,8,'#3a3330','#3a3330')
   for(const sx of [-w/2+.04,0,w/2-.04])cube(wx+.1,sy+sx,z0,.05,sx===0?.09:.07,h,dk,0)
   for(const z of [z0,z0+h-.07])cube(wx+.1,sy,z,.05,w,.07,dk,0)
   cube(wx+.135,sy+.12,z0+1.0,.04,.03,.22,'#6d5a3f',0)
  }
  cube(xe,(yb+17.85)/2,3.2,.22,17.85-yb,sill-3.2,plaster,10) // down to the porch roof, no dark board under it (her back note)
  cube(xe,(o0+o1)/2,sill,.28,o1-o0,.05,'#b9b2a4',10)
  cube(xe,(yb+o0)/2,sill,.22,o0-yb,hd-sill,plaster,10)
  cube(xe,(o1+17.85)/2,sill,.22,17.85-o1,hd-sill,plaster,10)
  cube(xe,(yb+17.85)/2,hd,.22,17.85-yb,6.05-hd,plaster,10)
  // its eave stops 3 cm short of the upper roof's and 12 mm higher, so where the two roofs overlap their fascias, trims and gutters never
  // share a face (a shared face shimmered over the balcony)
  hip(-2.15,(ys-.3+18.12)/2,6.212,3.3,18.12-ys+.3,.6)
  // dropped soffit along the east eave over the port, its outer face under the fascia, with small dark recessed lights (her 166)
  cube(-.75,(yb+18.15)/2,ceil,.5,18.15-yb,.02,'#cfccbc',10)
  cube(-.51,(yb+18.15)/2,ceil,.04,18.15-yb,6.01-ceil,'#5a4030',0)
  for(const y of [15.8,17.4]){cube(-.75,y,ceil-.028,.2,.2,.028,'#2a2622',0);cube(-.75,y,ceil-.032,.15,.15,.006,'#bdb8a8',0)}
  // chimney chase: from the porch roof up through the eave, its east face flush with the gutter, cap and flue on top
  const x=-1.17,y=14.2,z=8.05
  cube(x,y,3.4,.9,.9,z-3.4,plaster)
  cube(x,y,z,.98,.98,.1,stone);line([x,y,z],[x,y,z+.42],.15,trim)
  cube(x,y,z+.42,.42,.42,.07,trim)
 }
 // pale stucco ceiling over the deck, dropped under the eave with a face along its edge, and small recessed lights all
 // along it (p15, her 166): you see them overhead from anywhere on the balcony
 cube(-6.15,16.55,ceil,10.3,3.1,.02,'#cfccbc',10)
 cube(-6.15,18.13,ceil,10.3,.04,6.01-ceil,'#5a4030',0)
 cube(-11.3,16.55,ceil,.04,3.1,6.01-ceil,'#5a4030',0)
 for(const x of [-10.4,-8.6,-6.8,-5.0,-3.2,-1.6]){cube(x,17.75,ceil-.028,.2,.2,.028,'#2a2622',0);cube(x,17.75,ceil-.032,.15,.15,.006,'#bdb8a8',0)}
 // the balcony's corner rests on the first porch pillar (pale brick, below): no second pillar inside it
 for(const x of [-11.1,-7.73,-4.37])cube(x,19.1,0,.14,.14,3.04,tan,10)
 // the wall under the balcony is plain stucco with no windows (p14); the riding mower is parked there
 // John Deere style lawn tractor on the porch slab (top 0.18 m), nose to the west, twin-bag catcher on the back (p14, her
 // note): green body, yellow rims and stripe, black seat, grille and tires, a sloped hood. u runs nose-ward along -x
 {
  const mx=-7.0,my=18.25,g=.18,jd='#2f6b2e',ylw='#e3b51e',blk='#1a1b1c',bag='#74756f',hop='#2b2d2f'
  const X=u=>mx-u
  const wheel=(u,y,r,w)=>{draw(rod,align([X(u),y-w/2,g+r],[X(u),y+w/2,g+r],r),blk,22);draw(rod,align([X(u),y-w/2-.006,g+r],[X(u),y+w/2+.006,g+r],r*.55),ylw,17)}
  for(const sy of [-1,1]){wheel(-.42,my+sy*.4,.29,.2);wheel(.62,my+sy*.32,.18,.12)}
  cube(X(.08),my,g+.07,1.05,.86,.12,jd,17) // mower deck
  cube(X(.1),my,g+.2,1.5,.42,.1,'#26292a',0) // frame
  draw(prism([[-.62,.36],[.62,.3],[.98,.3],[.98,.5],[.9,.62],[.28,.7],[-.62,.6]].map(([u,z])=>[-u,g+z]),.6),T(mx,my,0),jd,17) // body and sloped hood
  cube(X(.985),my,g+.33,.02,.5,.26,blk,0) // grille
  for(const sy of [-1,1]){
   draw(prism([[.3,.6],[.9,.53],[.9,.56],[.3,.64]].map(([u,z])=>[-u,g+z]),.012),T(mx,my+sy*.302,0),ylw,17) // hood stripe
   cube(X(-.42),my+sy*.33,g+.58,.66,.16,.06,jd,17) // fender over the rear tire
   cube(X(.12),my+sy*.33,g+.3,.5,.2,.04,'#2a2c2d',22) // footboard
  }
  cube(X(-.36),my,g+.68,.42,.46,.09,blk,22) // seat
  cube(X(-.58),my,g+.72,.08,.44,.34,blk,22) // seat back
  draw(rod,align([X(.34),my,g+.68],[X(.2),my,g+.98],.025),blk,0)
  draw(rod,align([X(.2),my,g+.98],[X(.19),my,g+1.0],.17),blk,0)
  // catcher: a dark hopper lid over two gray fabric bags, on a frame off the rear, fed by a chute from the deck
  for(const sy of [-1,1]){
   cube(X(-1.0),my+sy*.22,g+.3,.46,.4,.62,bag,22)
   draw(rod,align([X(-.66),my+sy*.3,g+.45],[X(-.8),my+sy*.3,g+.45],.02),blk,0)
  }
  cube(X(-.98),my,g+.9,.56,.92,.2,hop,17)
  cube(X(-.98),my,g+1.1,.5,.86,.04,hop,17)
  cube(X(-1.27),my,g+.98,.03,.14,.07,'#d9d7d0',0)
  draw(rod,align([X(.0),my-.44,g+.16],[X(-.85),my-.32,g+.95],.075),hop,0)
 }
 // living room windows (p08, p16): a close pair, each about 1.05 x 1.55 m with a 0.15 m pier between, just west of the
 // middle porch pillar, sill and head level with the kitchen bay; bronze frames and wood blinds behind the glass
 for(const x of [2.1,3.3])windowAt(x,17.04,1.41,1.05,1.55,PI,15,'#3a3330','#3a3330')
 windowAt(-10.1,16.76,4.05,1.65,1.6,PI)
 // Bedroom sliding glass door onto the balcony deck (p14, p15, real46): dark bronze two-panel slider from the deck up,
 // just west of the corner post, with a mat on the deck in front of it and a smaller bedroom window to the west
 {
  const dx=-6.1,w=1.9,z0=3.6,h=2.05,dk='#2e1f17'
  cube(dx,17.12,3.57,1.1,.6,.012,'#5b4a3a',0)
  cube(dx,16.72,z0-.05,w+.16,.1,h+.1,dk,0)
  windowAt(dx,16.76,z0,w,h,PI,8,'#3a3330','#3a3330')
  for(const sx of [-w/2+.04,0,w/2-.04])cube(dx+sx,16.85,z0,sx===0?.09:.07,.05,h,dk,0)
  for(const z of [z0,z0+h-.07])cube(dx,16.85,z,w,.05,.07,dk,0)
  for(const sx of [-.1,.1])cube(dx+sx,16.895,z0+1.0,.03,.04,.22,'#6d5a3f',0)
 }
 // Jacuzzi nook (p04 to p07, p14, her notes): cut 3 m into the rear wall between the two pale brick pillars, so from the
 // yard you see past the west pillar into the open porch under the balcony. Its west wall carries a bronze slider into
 // the office; the back wall a dark-framed window over a cedar-skirted tub with a brown cover. Only the east wall runs on
 // the nook opens onto the porch
 {
  const ax0=-3.49,ax1=-1.05,cx=(ax0+ax1)/2,top=3.4,dkf='#3a3330',back=14.04
  cube(cx,(back+19.1)/2,0,ax1-ax0,19.1-back,.18,'#b4b0a6',23) // level with the porch slab
  cube(cx,(back+17.04)/2,top,ax1-ax0,17.04-back,.17,'#cfccbc',10) // the nook's ceiling, flush with the porch soffit
  // two-panel sliding glass door in the west wall (p05, p06, her notes): bronze frame, two glass panels in their own
  // stiles with silver meeting stiles, a sill track. Its south edge lines up with the tub's north side, leaving a wide
  // stretch of wall toward the back window; the north panel slides and sits inset, the south one is forward with the handle
  {
   const y0=back+1.31,y1=y0+1.8,z0=.19,h=2.1,st=.07,sil='#a7a69f'
   // the slider wall runs on past the door out toward the yard, ending in line with the balcony's corner pillar, and the
   // rear wall under the balcony comes out to meet its corner, so the two walls close flush. No return wall in front of
   // the slider: from the yard you see straight in to the door (her note)
   const yw=17.785
   cube(ax0-.1,(17.0+yw)/2,0,.2,yw-17.0,3.18,plaster,10)
   cube((-11.75+ax0)/2,(17.0+yw)/2,0,ax0+11.75,yw-17.0,3.18,plaster,10)
   cube(ax0+.01,(y0+y1)/2,z0,.05,y1-y0+.1,h+.05,dkf,0)
   cube(ax0+.07,(y0+y1)/2,z0,.14,y1-y0,.025,'#7d7a74',0)
   // jambs and head stand 0.13 m proud of the wall, so the north panel reads set back inside its frame
   for(const y of [y0-.03,y1+.03])cube(ax0+.065,y,z0,.13,.06,h+.05,dkf,0)
   cube(ax0+.065,(y0+y1)/2,z0+h-.01,.13,y1-y0+.12,.06,dkf,0)
   for(const [a,b,dx] of [[y0,(y0+y1)/2+.04,.11],[(y0+y1)/2-.04,y1,.04]]){
    const c=(a+b)/2,w=b-a,meet=dx>.1?b:a
    cube(ax0+dx,c,z0+.09,.012,w-2*st,h-.2,glass,8)
    for(const z of [z0+.025,z0+h-.08])cube(ax0+dx,c,z,.045,w,.08,dkf,0)
    for(const y of [a+st/2,b-st/2])cube(ax0+dx,y,z0+.025,.045,st,h-.025,Math.abs(y-meet)<st?sil:dkf,0)
   }
   cube(ax0+.145,(y0+y1)/2+.005,z0+.92,.03,.03,.24,'#cfcdc6',0)
  }
  // back-wall window beside the slider corner (p05): tall and narrow over the tub's slider end, its top raked up toward
  // the slider. Measured on p05 against the 0.95 m sill and the 3.4 m ceiling: the rake runs from 2.54 m to 3.03 m, so
  // its point stays about 0.37 m under the ceiling. The cut corner is stucco with the dark frame along the rake
  {
   const wx=ax0+.48,w=.8,z0=.95,lo=2.54,hi=3.03,ang=Math.atan2(hi-lo,w),len=Math.hypot(w,hi-lo)
   windowAt(wx,back,z0,w,hi-z0,PI,8,dkf,dkf)
   // stucco fills the frame's corner above the rake, flush in the opening (never past the frame), with the dark frame
   // bar along the rake. The rake rises toward -x (west, the slider); ry(ang) tips a block's -x end up
   const W=wx-w/2-.03,E=wx+w/2+.03,tp=hi+.04
   draw(prism([[E,lo],[W,tp],[E,tp]],.11),T(0,back+.02,0),plaster,10)
   draw(block,T(wx,back+.06,(lo+hi)/2-.025).multiply(ry(ang)).multiply(S(len,.04,.05)),dkf,0)
  }
  // the tub stands against the back and east walls (p05), leaving a half-meter aisle along the slider wall
  const tl=1.92,td=1.33,tx=ax1-tl/2,ty=back+.03+td/2
  cube(tx,ty,.18,tl,td,.6,'#9a5a30',11)
  // vinyl cover: dark brown and matte (the rubber finish, so it never mirrors the sky), soft lip, quilted seams
  cube(tx,ty,.775,tl+.06,td+.06,.12,'#4a2a1c',22)
  cube(tx,ty,.895,tl-.14,td-.14,.025,'#523020',22)
  for(let q=1;q<5;q++)cube(tx-(tl-.14)/2+q*(tl-.14)/5,ty,.918,.012,td-.14,.006,'#2e1a12',0)
  for(let q=1;q<4;q++)cube(tx,ty-(td-.14)/2+q*(td-.14)/4,.918,tl-.14,.012,.006,'#2e1a12',0)
 }
 // Rear veranda, viewed facing south. The east portion is raised above
 // the garden path. The cream guardrail follows the stairs beside the pier.
 const railIvory='#f1ead2',metal='#282c29',timber='#b18455'
 const pipe=(a,b,r=.018,c=railIvory)=>line(a,b,r,c)
 const solidOval=(x,y,z,a,b,c,color)=>draw(lowBall,T(x,y,z).multiply(S(a,b,c)),color)
 const deckZ=.675
 cube(.6375,18.3,0,26.225,2.65,.18,stone) // ends at the corner bed (photos real57, real58): the bed is soil, never slab
 cube(-5.41,19.77,0,14.13,.3,.18,stone) // under the balcony the slab comes a little farther out toward the yard (her note)
 // the raised deck runs from the steps to just past the kitchen bay; from there a wheelchair ramp falls east (her photos
 // u11, u12, 179 to 182): full deck depth to the house corner, then a 1.5 m strip past the last pillar and the corner bed
 // down onto the side walk that runs to the driveway. rampZ is its walking height
 const rx0=11.4,rx1=16.6,rampZ=x=>x<=rx0?deckZ:Math.max(.02,deckZ*(1-(x-rx0)/(rx1-rx0))),rA=rampZ(13.7)
 cube((1.655+rx0)/2,18.26,0,rx0-1.655,2.67,deckZ,'#9d9a92',23)
 draw(prism([[rx0,0],[13.7,0],[13.7,rA],[rx0,deckZ]],2.67),T(0,18.26,0),'#9d9a92',23)
 draw(prism([[13.7,0],[rx1,0],[rx1,.02],[13.7,rA]],1.5),T(0,18.85,0),'#9d9a92',23)
 // one porch eave: the hip stops at the fascia line, its east end a little inside the main roof's east eave and the last
 // pillar in line with the house's east wall (p26, her east notes), so no roof crosses another's edge and its gutter is
 // the only gutter. roofs[5] is the walking footprint, cut short at the house line so the porch under it stays open ground
 hip(8.675,16.39,3.46,11.35,6.6,1.2)
 // Porch roof carried over the whole deck on four square brick pillars: stucco beam, brown fascia and gutter, flat stucco soffit
 const pillars=[-1.0,4.52,10.87,14.08],bx0=3.0,bx1=pillars[3]+.1,bcx=(bx0+bx1)/2,bl=bx1-bx0
 cube(bcx,19.405,3.2,bl,.45,.2,plaster,10)
 cube(bcx,19.66,3.12,bl,.05,.36,'#5a4030',0)
 cube(bcx,18.3,3.214,bl,2.6,.046,'#cfccbc',10)
 // the fascia returns along the porch's east end, closing the gap between the soffit and the hip's eave (p14)
 cube(bx1+.025,18.33,3.12,.05,2.66,.36,'#5a4030',0)
 cube(14.055,17.0,3.12,.35,.05,.36,'#5a4030',0)
 // square recessed lights along the soffit (p13): pale lenses in a thin dark rim
 for(const x of [6.0,9.8,13.6]){cube(x,18.5,3.192,.3,.3,.028,'#5a5248',0);cube(x,18.5,3.188,.24,.24,.01,'#d9d5c6',0)}
 for(const x of pillars)cube(x,19.405,0,.45,.45,3.2,'#d6bda3',16)
 {const m0=-1.0,m1=3.0,mc=(m0+m1)/2,mw=m1-m0,pvc='#ecebe4'
  const ye=17.98,ze=3.2
  draw(prism([[ye,ze+.05],[16.2,ze+.05+.15*(ye-16.2)],[16.2,ze+.15*(ye-16.2)],[ye,ze]],mw+.1),T(mc,0,0).multiply(R(PI/2)),roof,7) // shingles, rising under the main eave
  cube(mc,ye+.01,ze-.16,mw+.1,.05,.21,plaster,10) // stucco fascia band under the deck end (p14)
  cube(mc,(17.04+ye)/2,ze-.16,mw,ye-17.04,.03,'#cfccbc',10) // soffit
  cube(.9,17.5,ze-.188,.3,.3,.028,'#5a5248',0);cube(.9,17.5,ze-.192,.24,.24,.01,'#d9d5c6',0)
  cube(2.975,18.33,3.12,.05,2.66,.36,'#5a4030',0) // the left roof's west fascia, facing the open gap
  cube(-.85,18.6,ze,.14,1.2,3.38-ze,tan,10) // the balcony's east ledge
  line([3.3,ye+.05,ze],[-.75,ye+.05,ze],.024,pvc)
  line([-.75,ye+.05,ze],[-.75,19.235,ze],.024,pvc)
  line([-.75,19.235,ze],[-.75,19.235,3.395],.024,pvc)
 }
 // the balcony reaches the jacuzzi's east side, and its two pale brick pillars stand in line with it, one at the corner and
 // one 1.6 m behind (p14, her notes); you walk between them from the porch in under the balcony
 cube(-1.0,17.785,0,.45,.45,3.18,'#d6bda3',16)
 cube(14.355,19.5,.03,.09,.09,3.6,'#4a3426',0)
 // Broom-finish slab on the deck, covered barbecue and a white propane tank
 cube((1.655+rx0)/2,18.26,deckZ-.012,rx0-1.655,2.67,.012,'#aaa69d',23)
 cube(6.7,18.55,deckZ,.55,.5,.5,'#222426',0)
 draw(rod,T(6.7,18.55,deckZ+.5).multiply(ry(PI/2)).multiply(S(.3,.3,.62)).multiply(T(0,0,-.5)),'#1c1d1f',0)
 draw(lowBall,T(6.7,18.55,deckZ+.52).multiply(S(.34,.3,.2)),'#1c1d1f',0)
 for(const dx of [-.3,.3])draw(rod,align([6.7+dx,18.55,deckZ],[6.7+dx,18.55,deckZ+.45],.025),'#222426',0)
 draw(tankG,T(7.4,18.3,deckZ),'#fbfaf5',0)
 for(const fx of [5.5,11.5]){
  draw(rod,align([fx,18.4,3.4],[fx,18.4,3.15],.015),'#2e2620',0)
  draw(lowBall,T(fx,18.4,3.1).multiply(S(.11,.11,.07)),'#2e2620',20)
  for(let b=0;b<5;b++){const a=b*TAU/5+.3;draw(block,T(fx,18.4,3.16).multiply(R(a)).multiply(T(.42,0,0)).multiply(S(.62,.16,.015)),'#3b2f26',0)}
  draw(lowBall,T(fx,18.4,3.0).multiply(S(.1,.1,.06)),'#f2ead0',21)
 }
 // Paired dark glass patio doors, bay windows and lanterns
 {
  // two-panel bronze slider like the office's (her note): each glass panel in its own stiles and rails, silver meeting
  // stiles, the east panel set back in the track and the west one forward with the handle. 2.05 m tall so the frame
  // stops under the porch's flat soffit. Every part sits at its own depth, so no two faces share one
  const C=[6.195,16.305],th=-3*PI/4,z0=.975,h=2.05,W=2.08,st=.07,dk='#2e1f17',dkf='#3a3330',sil='#a7a69f',conc='#88857d'
  const base=T(C[0],C[1],0).multiply(R(th))
  const k=(lx,ly,lz,w,d,hh,c,kd=0)=>draw(block,base.clone().multiply(T(lx,ly,lz)).multiply(S(w,d,hh)),c,kd)
  k(0,.1,z0-.085,W+.08,.19,h+.17,dk)
  k(0,-.07,z0,W,.14,.025,'#7d7a74',0)
  for(const lx of [-W/2-.03,W/2+.03])k(lx,-.065,z0,.06,.13,h+.05,dkf)
  k(0,-.065,z0+h-.01,W+.12,.13,.06,dkf)
  for(const [a,b,dy] of [[-W/2,.04,-.11],[-.04,W/2,-.04]]){
   const c=(a+b)/2,w=b-a,meet=dy<-.1?b:a
   k(c,dy,z0+.09,w-2*st,.012,h-.2,glass,8)
   for(const z of [z0+.025,z0+h-.08])k(c,dy,z,w,.045,.08,dkf)
   for(const x of [a+st/2,b-st/2])k(x,dy,z0+.025,st,.045,h-.025,Math.abs(x-meet)<st?sil:dkf)
  }
  k(-.06,-.15,z0+.92,.03,.03,.24,'#cfcdc6')
  // Two small concrete steps and sill plinth following the angle
  k(0,-.42,deckZ,2.6,.4,.12,conc,23)
  k(0,-.24,deckZ,2.4,.36,.24,conc,23)
  k(0,-.1,deckZ,2.2,.2,z0-deckZ,conc,23)
  draw(extrude([[3.9,15.57],[5.46,15.57],[6.93,17.04],[3.9,17.04]],0,deckZ-.004),T(),'#9d9a92',23)
  // the pocket's ceiling is the porch soffit carried in flat, same height and color, butting its edge (no lip). Both
  // sit 6 mm under the main roof's trim board, which runs through the pocket, so they hide it instead of fighting it
  draw(extrude([[3.9,15.57],[5.46,15.57],[6.89,17.0],[3.9,17.0]],3.214,3.26),T(),'#cfccbc',10)
 }
 for(const [x,o] of [[7.28,0],[4.47,-1.47]]){
  cube(x,17.13+o,2.66,.14,.15,.25,trim)
  pipe([x,17.13+o,2.96],[x,17.32+o,2.93],.018,wood)
  solidOval(x,17.31+o,2.776,.084,.085,.134,'#d7c89e')
  for(let k=0;k<4;k++)pipe([x+.081*cos(k*PI/2),17.31+o+.077*sin(k*PI/2),2.65],[x+.065*cos(k*PI/2),17.31+o+.063*sin(k*PI/2),2.92],.008,trim)
  for(const z of [2.632,2.913])solidOval(x,17.31+o,z,.093,.092,.032,trim)
 }
 cube(4.09,15.615,1.89,.084,.064,.125,railIvory)
 // One connected three-sided canted bay: wide flat center face and two angled returns, continuous sill and head
 {
  const poly=[[7.72,17.04],[8.6,17.62],[10.5,17.62],[11.38,17.04]],big=[[7.64,17.04],[8.55,17.7],[10.55,17.7],[11.46,17.04]],fr='#3a332c'
  draw(extrude(poly,deckZ,3.1),T(),plaster,10)
  draw(extrude(big,1.34,1.41),T(),fr,0)
  draw(extrude(big,3.02,3.1),T(),fr,0)
  draw(extrude(big,3.1,3.14),T(),fr,0)
  for(const [x,y] of [[8.6,17.62],[10.5,17.62]])cube(x,y,1.34,.07,.07,1.76,fr,0)
  windowAt(9.55,17.62,1.41,1.74,1.55,PI,13)
  windowAt(8.16,17.33,1.41,.9,1.55,PI+.583,13)
  windowAt(10.94,17.33,1.41,.9,1.55,PI-.583,12)
 }
 // east rear window sits inside the wall's corner at x 13.88 (frame and sill end 0.1 m short of it)
 windowAt(12.95,17.06,1.41,1.53,1.55,PI,15)
 // Guardrail across the raised terrace with closely spaced square pickets.
 function balusters(x,x2,y,z,top){
  const n=Math.ceil((x2-x)/.118)
  for(let j=0;j<=n;j++){
   const X=x+(x2-x)*j/n
   cube(X,y,z,j%15===0?.046:.022,.023,top-z,railIvory)
  }
  cube((x+x2)/2,y,z-.025,x2-x,.034,.033,railIvory)
  cube((x+x2)/2,y,top,x2-x+.04,.05,.043,railIvory)
  pipe([x,y,top+.033],[x2,y,top+.033],.027)
 }
 balusters(4.73,10.65,19.511,deckZ+.04,1.628)
 // the ramp's guardrails follow its slope: the front run between the last two pillars and on past the downspout, a run
 // along the bed side, and a short level one across the drop at the house corner
 function rampRail(x,x2,y){
  const n=Math.ceil((x2-x)/.118),hr=1.628-deckZ
  for(let j=0;j<=n;j++){const X=x+(x2-x)*j/n;cube(X,y,rampZ(X)+.04,j===0||j===n?.046:.022,.023,hr-.04,railIvory)}
  line([x,y,rampZ(x)+.025],[x2,y,rampZ(x2)+.025],.018,railIvory)
  line([x,y,rampZ(x)+hr+.02],[x2,y,rampZ(x2)+hr+.02],.026,railIvory)
  pipe([x,y,rampZ(x)+hr+.06],[x2,y,rampZ(x2)+hr+.06],.027)
 }
 rampRail(11.02,13.62,19.51)
 rampRail(14.45,rx1,19.51)
 rampRail(13.72,rx1,18.12)
 for(let y=17.1;y<18.1;y+=.12)cube(13.72,y,rA+.04,.023,.022,1.628-deckZ-.04,railIvory)
 cube(13.72,17.6,rA+.953,.05,1.04,.043,railIvory)
 balusters(1.7,2.46,19.51,deckZ+.04,1.628)
 for(let i=0;i<4;i++)cube(3.37,19.727+i*.29,0,1.78,.313,deckZ-.154*i,stone)
 for(const x of [2.474,4.245]){
  const z=t=>1.658-.605*t
  for(let i=0;i<=11;i++){
   const t=i/11,y=19.52+1.24*t
   pipe([x,y,z(t)-.97],[x,y,z(t)],i===0||i===11?.028:.014)
  }
  pipe([x,19.52,z(0)],[x,20.77,z(1)],.032)
  pipe([x,19.52,z(0)-.903],[x,20.765,z(1)-.903],.016)
  for(let i=0;i<8;i++){
   const p=i=>[x,20.77+.07*sin(i*PI/8),.983+.07*cos(i*PI/8)]
   pipe(p(i),p(i+1),.023)
  }
 }
 // Two garden benches: oak slats, black cast-iron ends, black diamond lattice back about .05 m off the stem wall
 for(const x of [6.58,9.12]){
  for(let i=0;i<5;i++)cube(x,19.713+i*.079,.455,1.64,.073,.038,'#e3a255',0)
  for(const z of [.558,.911])cube(x,19.659,z,1.62,.052,.066,'#e3a255',0)
  for(const j of [-1,1]){
   const X=x+j*.766
   for(const a of [-1,1])pipe([X,19.89+a*.254,.032],[X,19.89+a*.17,.491],.021,'#16181a')
   pipe([X,19.654,.435],[X,19.621,.969],.025,'#16181a')
   pipe([X,19.65,.688],[X,20.12,.66],.021,'#16181a')
   pipe([X,20.12,.66],[X,20.0,.456],.02,'#16181a')
   pipe([X,19.682,.453],[X,20.116,.451],.026,'#16181a')
  }
  for(let n=-6;n<=6;n++)for(const a of [-1,1])pipe([x+n*.102-a*.097,19.667,.606],[x+n*.102+a*.097,19.634,.914],.011,'#16181a')
 }
 // Teal barrel ceramic stool with pierced medallions, between the benches
 draw(stoolG,T(7.85,19.93,.034),'#a3d9cf',21)
 for(let r=0;r<2;r++)for(let k=0;k<8;k++){
  const an=k*TAU/8+r*PI/8,z=.1+r*.2,rr=.2+.008-Math.abs(z-.22)*.12,cxm=7.85+rr*cos(an),cym=19.93+rr*sin(an)
  // embossed medallion: a ring of petals round a boss, slightly darker mint
  for(let q=0;q<6;q++){const qa=q*TAU/6;draw(lowBall,T(cxm+cos(an)*.004+(-sin(an))*cos(qa)*.03,cym+sin(an)*.004+cos(an)*cos(qa)*.03,.034+z+sin(qa)*.03).multiply(S(.012,.012,.012)),'#7fc2b6',0)}
  draw(lowBall,T(cxm,cym,.034+z).multiply(S(.014,.014,.014)),'#86c8bc',0)
 }
 // Tapered square tan planters with agave rosettes
 for(const [x,y] of [[5.0,19.88],[10.45,19.88],[2.12,19.88]]){
  draw(planterG,T(x,y,.034),'#cdb994',0)
  draw(smoothLathe([[0,.43,1],[.17,.43,1],[.19,.4,1],[0,.4,1]],24),T(x,y,.034),'#3b2c20',0)
  tuft(x,y,.45,30,.62,'#6d9a78',bladeG,1.15,.2)
  tuft(x,y,.45,14,.42,'#7aa886',bladeG,.55,.2)
 }
 // White woven basket with pink and red flowers
 pot(.14,18.5,.18,1.35,'#f1ece0','#4f7a3a',50,['#e86d8d','#c8283c','#f2a1b8'])
 for(let i=0;i<16;i++){const an=rnd()*TAU,rr=rnd()*.3;flower(.14+cos(an)*rr,18.5+sin(an)*rr,.18+.46+rnd()*.12,.04,['#e86d8d','#c8283c','#f2a1b8'][i%3])}
 for(const x of [.94]){ // the west grill stood inside the jacuzzi alcove, so only the east one remains
  for(const d of [-.54,.54])cube(x+d,18.36,.18,.069,.57,.72,trim)
  cube(x,18.36,.91,1.38,.74,.1,trim)
  solidOval(x,18.36,1.05,.68,.4,.32,'#3b3c3a')
  cube(x,18.76,1.19,.88,.08,.063,trim)
 }
 for(const x of [-9,-5]){ // fans under the balcony; the gap past the middle roof is open sky, so no east fan
  pipe([x,18.07,2.84],[x,18.07,3.59],.026,metal)
  solidOval(x,18.07,2.799,.11,.11,.09,'#938c7f')
  for(let n=0;n<4;n++)draw(block,T(x,18.07,2.85).multiply(R(n*PI*.5)).multiply(T(.375,0,0)).multiply(S(.682,.137,.03)),wood)
 }

 // Garden shed: tan T1-11 board-and-batten, dark shake hip roof with brown fascia, lattice and pots on the west end.
 // Re-measured off real51, p21 to p23 and the satellite: about 4.7 x 3.3 m with 2.4 m walls (the 2.02 m door is 5/6 of the wall),
 // two windows 1.5 m apart on the south long face, the lattice on the west end, the door on the north face next to the west corner
 {
  const sx=26,sy=30,ww=4.7,wd=3.3,wh=2.4,x0=sx-ww/2,x1=sx+ww/2,y0=sy-wd/2,y1=sy+wd/2,t1='#c9bc9c',batten='#b3a684',base='#6b5a45'
  cube(sx,sy,0,ww,wd,wh,t1,0)
  cube(sx,sy,0,ww+.05,wd+.05,.12,base,0)
  for(let x=x0+.2;x<x1;x+=.305)for(const [y,s] of [[y0,-1],[y1,1]])cube(x,y+s*.012,.12,.045,.026,wh-.12,batten,0)
  for(let y=y0+.2;y<y1;y+=.305)for(const [x,s] of [[x0,-1],[x1,1]])cube(x+s*.012,y,.12,.026,.045,wh-.12,batten,0)
  hip(...roofs[6])
  // two tall narrow single-hung windows with a meeting rail across the middle (her shed notes)
  for(const wx of [x0+1.5,x0+3.43]){windowAt(wx,y0,1.1,.72,1.12,0,12,'#cfcabd','#cfcabd');cube(wx,y0-.075,1.64,.72,.05,.045,'#cfcabd',0)}
  // lattice panel with hanging pots on the west end, 0.5 m in from the south corner and 2.5 m wide (p21 to p23, real51); it
  // stops well under the roof (her note), with a small wall light above its south end
  const lw=2.5,lh=1.2,ly=y0+.5,lz=.8,lx=x0-.02
  cube(x0-.05,y0+.32,2.08,.07,.12,.18,'#2b2a27',0);draw(lowBall,T(x0-.1,y0+.32,2.12).multiply(S(.045,.045,.07)),'#efe3bf',21)
  for(const [u,z,w,h] of [[0,0,lw,.06],[0,lh-.06,lw,.06],[0,0,.06,lh],[lw-.06,0,.06,lh]])cube(lx-.01,ly+u+w/2,lz+z,.04,w,h,white,0)
  cube(lx+.005,ly+lw/2,lz,.02,lw,lh,'#8d8470',0)
  const ls=.16,lat=(u,z,v,q)=>line([lx-.02,ly+u,lz+z],[lx-.02,ly+v,lz+q],.011,white)
  for(let c=-lh;c<lw;c+=ls){const u0=Math.max(0,c),u1=Math.min(lw,c+lh);if(u1>u0)lat(u0,u0-c,u1,u1-c)}
  for(let c=0;c<lw+lh;c+=ls){const u0=Math.max(0,c-lh),u1=Math.min(lw,c);if(u1>u0)lat(u0,c-u0,u1,c-u1)}
  for(const [u,z,col,s] of [[.45,.95,'#a85d3d',.42],[1.25,.85,'#7f8b85',.34],[2.0,.95,'#b96b4a',.4],[.8,.5,'#d6cdb4',.36]]){
   pipe([lx-.03,ly+u,lz+z+.1],[lx-.12,ly+u,lz+z+.05],.008,metal)
   draw(potG,T(lx-.2,ly+u,lz+z-.1).multiply(S(s,s,s)),col,21)
  }
  // flush door in the siding's own color on the north face by the west corner (photo p22, her note): no panels, thin casing,
  // brass knob on its right as you face it, a concrete stoop where the walk ends
  {
   const dx=x0+1.05,dw=.9,dh=2.02
   cube(dx,y1+.035,.12,dw+.12,.05,dh+.06,batten,0)
   cube(dx,y1+.06,.13,dw,.04,dh,t1,0)
   draw(lowBall,T(dx-.36,y1+.11,1.0).multiply(S(.03,.03,.03)),'#b08a3e',0)
   cube(dx,y1+.45,0,1.3,.9,.08,'#8c8983',23)
  }
  // a louvered box vent on the south slope and a weathervane on the ridge (her shed notes)
  {const vx=sx+.9,vy=sy-.9,vz=roofAt(vx,vy)
   cube(vx,vy,vz-.05,.36,.36,.17,'#3a3b3a',0);cube(vx,vy,vz+.12,.42,.42,.03,'#3a3b3a',0)
   const rz=roofAt(sx,sy)+.02
   line([sx,sy,rz],[sx,sy,rz+1.0],.012,'#1e1f1e')
   for(const [a,b] of [[[sx-.22,sy,rz+.6],[sx+.22,sy,rz+.6]],[[sx,sy-.22,rz+.6],[sx,sy+.22,rz+.6]]])line(a,b,.006,'#1e1f1e')
   draw(block,T(sx,sy,rz+.88).multiply(S(.5,.012,.1)),'#1e1f1e',0)
   draw(prism([[sx+.25,rz+.83],[sx+.36,rz+.88],[sx+.25,rz+.93]],.012),T(0,sy,0),'#1e1f1e',0)
   draw(lowBall,T(sx,sy,rz+1.0).multiply(S(.03,.03,.03)),'#1e1f1e',0)}
  // white urns at the base
  for(const [x,y,s] of [[x0-.42,y0+.3,1.15],[x0-.4,y0+1.05,1.0]])draw(potG,T(x,y,0).multiply(S(s,s,s)),'#ece8dc',21)
 }
 // The back walk, its corner slab and the curved walk to the shed are flush concrete painted into the ground (decals.js)
 // TV antenna on the upper block's hip ridge, midway between its two front windows as photos 59 and 67 show it: a galvanized mast about
 // 6.5 m over the shingles, a long VHF/UHF yagi on top and a short UHF yagi below, booms swung to the south-west
 {
  const ax=-7.9,ay=9.4,az=roofAt(ax,ay),top=az+6.6,steel='#a7abae'
  draw(rod,align([ax,ay,az-.05],[ax,ay,top+.15],.024),steel,0)
  draw(rod,align([ax,ay,az+.02],[ax,ay,az+.5],.05),'#8e9295',0)
  const yagi=(z,len,n,e0,e1,yaw)=>{
   const dx=cos(yaw),dy=sin(yaw),px=-dy,py=dx
   draw(rod,align([ax-dx*len*.35,ay-dy*len*.35,z],[ax+dx*len*.65,ay+dy*len*.65,z],.013),steel,0)
   for(let i=0;i<n;i++){
    const u=i/(n-1),cxE=ax+dx*len*(-.35+u),cyE=ay+dy*len*(-.35+u),h=(e0+(e1-e0)*u)/2
    draw(rod,align([cxE-px*h,cyE-py*h,z],[cxE+px*h,cyE+py*h,z],.006),steel,0)
   }
  }
  yagi(top,2.6,11,1.5,.42,3.75)
  yagi(top-.95,1.3,7,.62,.3,3.75)
 }
 // Parked 25 ft bumper-pull travel trailer east of the garage apron, tongue to the south.
 // Smooth fibreglass shell, radiused corners, tandem axles, awning, ladder, A-frame tongue with jack and tanks.
 {
  const cx=30.2,yR=6.7,yF=-.7,hw=1.22,zb=.55,zt=3.0,ring=(f,zc,hh,hw2,yy)=>Array.from({length:72},(_,i)=>{
   const a=TAU*i/72,c=cos(a),s=sin(a),e=14
   return [cx+hw2*Math.sign(c)*Math.pow(Math.abs(c),2/e),yy,zc+hh*Math.sign(s)*Math.pow(Math.abs(s),2/e)]
  })
  const rings=[]
  rings.push(ring(1,(zb+zt)/2,(zt-zb)/2,hw,yR),ring(1,(zb+zt)/2,(zt-zb)/2,hw,yR-.02),ring(1,(zb+zt)/2,(zt-zb)/2,hw,yF))
  for(let k=1;k<=9;k++){
   const t=k/10,f=Math.pow(1-Math.pow(t,2.3),.45),top=zb+(zt-zb)*Math.pow(f,.7)
   rings.push(ring(f,(zb+top)/2,(top-zb)/2,hw*f,yF-.5*t))
  }
  draw(loft(rings,38),T(0,0,0),'#f3f3ef',20)
  const dark='#16181a',bronze='#2a2d30',glassC='#1d2a31'
  // swoosh decals: tapered curved bands that sweep up toward the rear, gray and charcoal
  const band=(z0,z1,w0,w1,ya=-.3,yb=6.55)=>{
   const up=[],lo=[]
   for(let i=0;i<=16;i++){const t=i/16,y=ya+(yb-ya)*t,zc=z0+(z1-z0)*(t*t*(3-2*t)*.6+t*.4),w=w0*(1-t)+w1*t;up.push([y,zc+w/2]);lo.push([y,zc-w/2])}
   return [...up,...lo.reverse()]
  }
  const rrect=(w,h,r)=>{const o=[],cs=[[1,1,0],[-1,1,PI/2],[-1,-1,PI],[1,-1,3*PI/2]];for(const [sx,sy,a0] of cs)for(let k=0;k<=5;k++){const a=a0+k*PI/10;o.push([sx*(w/2-r)+r*cos(a),sy*(h/2-r)+r*sin(a)])}return o}
  for(const sd of [-1,1]){
   // each band and the windows sit on their own layer ( 6 mm apart ): overlapping coplanar decals z-fight and shimmer
   const sw=(pts,c,l)=>draw(extrude(pts,-.002,.002),T(cx+sd*(hw+.004+l*.006),0,0).multiply(M90),c,0)
   sw(band(2.25,2.7,.5,.03),'#8a8f94',0);sw(band(1.95,2.42,.34,.03),'#1e2022',1);sw(band(1.62,2.08,.2,.02),'#5d6368',2)
  }
  const win=(sd,y,z,w,h)=>{
   const X=cx+sd*(hw+.004),M=T(X+sd*.022,0,0).multiply(M90),bar=(yy,zz,ww,hh)=>draw(extrude([[yy-ww/2,zz-hh/2],[yy+ww/2,zz-hh/2],[yy+ww/2,zz+hh/2],[yy-ww/2,zz+hh/2]],-.004,.045),T(X+sd*.022,0,0).multiply(M90),dark,0)
   draw(extrude(rrect(w,h,.1).map(q=>[q[0]+y,q[1]+z]),-.004,.012),M,'#34536f',8)
   bar(y,z+h/2+.03,w+.12,.06);bar(y,z-h/2-.03,w+.12,.06);bar(y-w/2-.03,z,.06,h);bar(y+w/2+.03,z,.06,h)
  }
  for(const [y,w] of [[5.3,1.1],[3.7,1.2],[1.9,1.0]])win(-1,y,1.65,w,.9)
  for(const [y,w] of [[5.2,1.0],[3.6,1.3]])win(1,y,1.65,w,.9)
  // black skirt line and fender flares over the tires
  for(const sd of [-1,1]){
   cube(cx+sd*(hw-.01),3.1,.5,.08,7.3,.2,dark,0)
   for(const y of [2.3,3.45])draw(extrude([...Array.from({length:13},(_,i)=>{const a=PI*i/12;return [y+.5*cos(a),.4+.5*sin(a)]}),...Array.from({length:13},(_,i)=>{const a=PI-PI*i/12;return [y+.43*cos(a),.4+.43*sin(a)]})],-.005,.07),T(cx+sd*(hw-.015)+(sd<0?-.06:0),0,0).multiply(M90),'#1b1d1f',0)
  }
  // entry door with small window, handle, fold-out step, baggage door
  cube(cx+hw+.008,1.15,.75,.03,.72,2.05,'#e9e9e5',20);cube(cx+hw+.03,1.15,1.7,.02,.3,.38,glassC,8);cube(cx+hw+.042,.9,1.25,.02,.1,.05,dark,0)
  cube(cx+hw+.15,1.15,.35,.34,.62,.04,'#8d9296',0);cube(cx+hw+.15,1.15,.18,.34,.5,.03,'#8d9296',0)
  cube(cx-hw-.008,4.7,.7,.03,1.0,.75,'#e2e2de',20);cube(cx-hw-.03,4.45,1.0,.015,.12,.04,dark,0)
  // front window and rear details
  {
   const MF=T(0,-1.03,0).multiply(T().set(1,0,0,0,0,0,1,0,0,1,0,0,0,0,0,1))
   draw(extrude(rrect(1.5,.72,.16).map(q=>[cx+q[0],2.25+q[1]]),-.06,.02),MF,dark,0)
   draw(extrude(rrect(1.36,.58,.12).map(q=>[cx+q[0],2.25+q[1]]),-.075,.03),MF,'#34536f',8)
  }
  // skirt, frame rails, bumper, tail lights
  cube(cx,3,.4,2.3,7.2,.16,dark,0);cube(cx-.7,3,.28,.09,7.0,.22,'#202224',0);cube(cx+.7,3,.28,.09,7.0,.22,'#202224',0)
  cube(cx,6.82,.36,2.3,.2,.2,'#1b1d1f',0)
  for(const sd of [-1,1]){cube(cx+sd*1.12,6.73,1.05,.16,.06,.5,'#b4141c',20);cube(cx+sd*1.12,6.735,1.62,.16,.05,.08,'#e6a21c',20)}
  // roof: air-conditioner shroud, two vents, skylight
  draw(lowBall,T(cx,2.6,3.02).multiply(S(.56,.42,.34)),'#e6e7e3',20)
  for(const y of [4.6,5.7])draw(lowBall,T(cx,y,3.02).multiply(S(.2,.2,.07)),'#dcdcd8',20)
  cube(cx,.9,2.98,.8,.8,.06,'#d8dde0',20);cube(cx,.9,3.02,.62,.62,.03,glassC,8)
  // rear ladder
  for(const sd of [-1,1])draw(rod,align([cx+sd*.22,6.78,.8],[cx+sd*.22,6.78,3.0],.025),'#a9adb0',0)
  for(let i=0;i<8;i++)draw(rod,align([cx-.22,6.78,.95+i*.27],[cx+.22,6.78,.95+i*.27],.02),'#a9adb0',0)
  // awning rolled along the door side, with arms and stabilizer jacks
  draw(rod,align([cx+hw+.1,-.2,2.92],[cx+hw+.1,6.1,2.92],.085),'#7d8387',0)
  for(const y of [-.2,6.1])draw(rod,align([cx+hw+.1,y,2.92],[cx+hw+.05,y,1.4],.02),'#a9adb0',0)
  for(const [dx,y] of [[-.95,-.35],[.95,-.35],[-.95,6.2],[.95,6.2]]){draw(rod,align([cx+dx,y,.62],[cx+dx,y,.06],.035),'#55595c',0);cube(cx+dx,y,0,.22,.22,.03,'#2a2c2e',0)}
  // tandem axles: smooth 15 inch tires on silver steel wheels in dark wheel wells
  for(const y of [2.3,3.45])for(const sd of [-1,1]){
   const X=cx+sd*(hw-.06)
   draw(wellG,T(X,y,.4).multiply(ry(PI/2)),'#0b0c0d',0)
   draw(tyreG,T(X+sd*.0,y,.4).multiply(ry(PI/2)),'#141414',22)
   draw(rimG,T(X+sd*.1,y,.4).multiply(ry(sd>0?PI/2:-PI/2)),'#b9bec3',20)
  }
  // A-frame tongue, coupler, jack, propane tanks and battery box
  for(const sd of [-1,1])draw(rod,align([cx+sd*.52,-.8,.38],[cx,-1.95,.42],.04),dark,0)
  draw(rod,align([cx-.52,-.8,.4],[cx+.52,-.8,.4],.035),dark,0)
  draw(lowBall,T(cx,-2.0,.45).multiply(S(.08,.08,.08)),'#2c2e30',0)
  draw(rod,align([cx,-1.7,.46],[cx,-1.7,.1],.032),'#2f3133',0);cube(cx,-1.7,0,.2,.2,.03,'#1f2022',0)
  for(const sd of [-1,1])draw(tankG,T(cx+sd*.22,-1.3,.43),'#f1f0ea',20)
  cube(cx,-1.0,.43,.5,.28,.2,'#1d1f21',0)
 }
 // The big carport array keeps its simple plane; the small ground array is built module by module below.
 for(const [x,y,w,d,h,rise,cols,rows] of [[28.0,13.0,10.6,7.8,2.58,.96,10,4]]){
  const slope=Math.atan(rise/d),plane=T(x,y,h).multiply(rx(slope)),depth=Math.hypot(d,rise)
  for(let sign of [-1,0,1])for(let dir of [-1,1]){
   const dy=dir*(d/2-.6)
   cube(x+sign*(w/2-.4),y+dy,0,.14,.14,h+dy*rise/d-.07,trim)
  }
  draw(block,plane.clone().multiply(T(0,0,-.085)).multiply(S(w,depth,.085)),'#bdc1c6')
  for(let i=0;i<cols;i++)for(let j=0;j<rows;j++){
   const cell=plane.clone().multiply(T(((i+.5)/cols-.5)*w,((j+.5)/rows-.5)*depth,0))
   draw(block,cell.multiply(S(w/cols-.047,depth/rows-.052,.055)),'#253950',8)
  }
 }
 // Small ground array: one tilted plane of 11 x 2 framed modules (1.05 x 1.65 m) on galvanized pipe racking, facing south
 {
  const gx=44.1,gy=-13,cols=11,rows=2,mw=1.05,mh=1.65,tilt=26*PI/180,dd=rows*mh*cos(tilt),rise=rows*mh*sin(tilt),zl=.8,w=cols*mw
  const zAt=yy=>zl+(yy-(gy-dd/2))*rise/dd,pl=T(gx,gy,zl+rise/2).multiply(rx(tilt)),zinc='#a9b0b4'
  draw(block,pl.clone().multiply(T(0,0,-.03)).multiply(S(w+.02,rows*mh+.02,.03)),'#101318',0)
  for(let i=0;i<cols;i++)for(let j=0;j<rows;j++){
   const m=pl.clone().multiply(T(((i+.5)/cols-.5)*w,((j+.5)/rows-.5)*rows*mh,0))
   draw(block,m.clone().multiply(S(mw-.02,mh-.02,.04)),'#8f969b',0)
   draw(block,m.clone().multiply(T(0,0,.012)).multiply(S(mw-.06,mh-.06,.04)),'#1a2234',0)
   for(let c=1;c<6;c++)draw(block,m.clone().multiply(T((c/6-.5)*(mw-.07),0,.034)).multiply(S(.01,mh-.07,.006)),'#2c3d60',0)
   for(let r=1;r<10;r++)draw(block,m.clone().multiply(T(0,(r/10-.5)*(mh-.07),.034)).multiply(S(mw-.07,.01,.006)),'#2c3d60',0)
  }
  for(let k=0;k<5;k++){
   const x=gx+(k-2)*2.75,yf=gy-dd/2+.25,yr=gy+dd/2-.25
   line([x,yf,0],[x,yf,zAt(yf)-.07],.045,zinc)
   line([x,yr,0],[x,yr,zAt(yr)-.07],.045,zinc)
   line([x,yf,.35],[x,yr,zAt(yr)-.5],.025,zinc)
  }
  for(const f of [.2,.5,.8]){const yy=gy-dd/2+dd*f;line([gx-w/2-.1,yy,zAt(yy)-.08],[gx+w/2+.1,yy,zAt(yy)-.08],.04,zinc)}
  // gray combiner box on a short post rack at the west end, conduit into the ground
  const bx=gx-w/2-1,by=gy-dd/2+.3
  for(const dx of [-.3,.3])line([bx+dx,by,0],[bx+dx,by,1.0],.04,zinc)
  cube(bx,by,.55,.62,.3,.46,'#8c9093',0)
  cube(bx,by-.16,.8,.2,.02,.12,'#6f7376',0)
  line([bx,by,.55],[bx,by,0],.03,'#6b6f72')
 }
 // Rural letter box by the road
 cube(-11.47,-38.37,0,.115,.115,1.16,'#3d6056')
 cube(-11.47,-38.38,1.15,.23,.49,.19,'#b1b8b2')
 line([-11.47,-38.63,1.34],[-11.47,-38.14,1.34],.117,'#b1b8b2')
 cube(-11.33,-38.51,1.22,.033,.036,.26,'#a03528')
 // Garden arbor and bench, globe lamp, lawn furniture and power lines
 // The garden arbor faces back down the lawn to the sliding glass doors.
 // Bright white vinyl (the 2000 photos), square posts capped with pointed pyramid finials and a small knob
 const arborX=5.85,arborY=34.42,aw='#f5f4f0',acube=(x,y,z,w,d,h)=>cube(x,y,z,w,d,h,aw,17),cap=lathe([[0,0],[.079,0],[.079,.035],[0,.17]],4)
 for(let x of [arborX-1.23,arborX+1.23]){
  for(let y of [arborY,arborY+.83]){
   acube(x,y,0,.124,.124,2.49)
   acube(x,y,2.475,.147,.147,.058)
   draw(cap,T(x,y,2.533).multiply(R(PI/4)),aw,17)
   draw(lowBall,T(x,y,2.71).multiply(S(.022,.022,.022)),aw,17)
  }
  for(let z of [.42,1.96,2.375])acube(x,arborY+.415,z,.052,1.12,.085)
  for(let m=-3;m<=8;m++)for(let sign of [1,-1]){
   const z=.42+m*.194
   const low=max(.42,z),high=min(1.96,z+.709)
   if(high>low)draw(stick,align([x,arborY+.42+sign*(low-z-.35),low],[x,arborY+.42+sign*(high-z-.35),high],.014),aw,17)
  }
 }
 for(let y of [arborY,arborY+.83])acube(arborX,y,2.301,2.87,.106,.157)
 for(let j=0;j<7;j++)acube(arborX+(j-3)*.417,arborY+.415,2.418,.043,1.344,.085)
 // terracotta garden bench under it (u13): a thick slab with a carved edge on two squatting animal figures, in a bark
 // mulch bed (paved in yard_geo, painted in Aerial.js) with a stepping stone of two red pavers in front and white pots
 const tc='#b4603e',tcd='#9a4e31',by=arborY+.404
 for(const x of [arborX-.42,arborX+.42]){
  cube(x,by,.02,.3,.3,.05,tcd,0)
  draw(lowBall,T(x,by,.17).multiply(S(.13,.12,.15)),tc,0)
  draw(lowBall,T(x,by-.06,.31).multiply(S(.085,.08,.08)),tc,0)
  for(const sx of [-.05,.05])draw(lowBall,T(x+sx,by-.07,.39).multiply(S(.025,.02,.035)),tc,0)
 }
 cube(arborX,by,.37,1.24,.4,.07,tc,0)
 cube(arborX,by,.335,1.18,.34,.035,tcd,0)
 for(const [x,y,w,d] of [[arborX-.2,arborY-.42,.62,.34],[arborX+.42,arborY-.42,.62,.34],[arborX-1.62,arborY+.1,.5,.5],[arborX+1.62,arborY+.75,.5,.5]])
  cube(x,y,.003,w-.02,d-.02,.03,'#a8574a',0)
 pot(arborX-1.62,arborY+.1,.033,1.05,'#e9e5dc','#3f6a35',50,['#e0457b','#f07aa0'])
 pot(arborX+1.62,arborY+.75,.033,1.05,'#e9e5dc','#4f7a3a',50)

 // four-globe cast-iron lamp post, dark green, beside the shed walk (her p23 note 7). Sized and placed off p23: the column is about
 // 1.9 m from that camera (its 11 cm column and 34 cm globes span 30 and 85 px), so the globes sit at about 2.7 m (2.3 m from the camera on the render check). A fluted
 // flared base, a collar under three scrolled arms at 120 degrees (one points away from the p23 camera) and a fourth globe on top
 {const lg='#22372b',LX=23.0,LY=21.88,f0=.95,ball=(x,y,z)=>{draw(lowBall,T(x,y,z+.17).multiply(S(.17,.17,.19)),'#f4f1e6',21);draw(lathe([[0,0],[.06,0],[.08,.05],[0,.05]],10),T(x,y,z-.02),lg,0)}
  draw(lathe([[0,0],[.18,0],[.18,.06],[.12,.16],[.095,.5],[.07,.6],[0,.6]],12),T(LX,LY,0),lg,0)
  line([LX,LY,.55],[LX,LY,2.62],.055,lg)
  for(const z of [1.2,2.2])draw(lathe([[0,0],[.075,0],[.085,.04],[.075,.08],[0,.08]],12),T(LX,LY,z),lg,0)
  for(let i=0;i<3;i++){const a=f0+i*2*PI/3,dx=sin(a),dy=cos(a),ax=LX+dx*.33,ay=LY+dy*.33
   line([LX,LY,2.3],[LX+dx*.18,LY+dy*.18,2.36],.025,lg);line([LX+dx*.18,LY+dy*.18,2.36],[ax,ay,2.5],.025,lg)
   line([LX+dx*.12,LY+dy*.12,2.32],[LX+dx*.2,LY+dy*.2,2.24],.014,lg);ball(ax,ay,2.52)}
  ball(LX,LY,2.68)
 }
 // curved concrete edging strip along the front of the flower bed north of the shed walk, low dark shrubs in the soil (p21)
 for(let i=0;i<bedEdge.length-1;i++){
  const [ax,ay]=bedEdge[i],[bx,by]=bedEdge[i+1],l=hypot(bx-ax,by-ay),ux=(bx-ax)/l,uy=(by-ay)/l,nx=-uy*.075,ny=ux*.075,e=.012
  draw(extrude([[ax-nx-ux*e,ay-ny-uy*e],[bx-nx+ux*e,by-ny+uy*e],[bx+nx+ux*e,by+ny+uy*e],[ax+nx-ux*e,ay+ny-uy*e]],0,.07),T(),'#a19e96',23)
 }
 // own hash so the yard's shared rnd() sequence (and everything placed after this) stays as it was
 const bh=i=>{const v=Math.sin(i*127.1+311.7)*43758.5453;return v-Math.floor(v)}
 const sv=seed
 for(let n=0,k=0;n<9&&k<200;k++){
  const x=18.8+bh(k)*4.6,y=33.4+bh(k+500)*5.8
  if(bedSd(x,y)>-.35)continue
  const r=.25+bh(k+900)*.25;oval(x,y,0,r,r*.9,r*.45,n%2?'#2f4a26':'#3a5530');n++
 }
 seed=sv
 for(let i=-2;i<3;i++){cube(i*48+19,-37.4,0,.22,.22,9.1,wood);line([i*48+19,-37.4,9],[i*48+67,-37.4,9],.018,trim)}
 for(let i=0;i<16;i++){
  const x=3.45+i*.29
  oval(x,-.56,.35,.47,.54,.42+rnd()*.27,i%2?'#576024':'#6d792a')
 }
 // orchard trees are drawn by the field's card vegetation; only their placement lives here
 for(const bl of orchardBlocks){
  const [x0,x1,y0,y1]=bl.bounds
  for(let i=Math.ceil((x0-bl.x0)/bl.sx);bl.x0+i*bl.sx<x1;i++)for(let j=Math.ceil((y0-bl.y0)/bl.sy);bl.y0+j*bl.sy<y1;j++){
   const x=bl.x0+i*bl.sx,y=bl.y0+j*bl.sy
   if(x<=x0||y<=y0||bl.holes.some(h=>inBox(x,y,h)))continue
   orchard.push([x,y,rnd(),bl.kind])
  }
 }
 // Yard trees (trunk and crown) are drawn by the field's mesh vegetation from the same yard_geo entries, so the trunk the monkey
 // climbs and collides with is the rendered one; nothing is drawn here
 fixed.sort((a,b)=>a.p.length-b.p.length)
 const visibleList=(eye,origin,dir,quick=false)=>{
  const len=hypot(...dir)||1;dir=dir.map(v=>v/len)
  const shift=T(...origin.map(v=>-v))
  const visible=(x,y,r)=>(x-eye[0])*dir[0]+(y-eye[1])*dir[1]>(quick?.25:-.18)*hypot(x-eye[0],y-eye[1])-r||Math.abs(dir[2])>.64
  const list=fixed.filter(o=>visible(o.matrix.elements[12],o.matrix.elements[13],6)).map(o=>({...o,matrix:shift.clone().multiply(o.matrix)}))
  return list
 }
 visibleList.trees={trees,firs:[],orchard,birches:[]}
 return visibleList
}
