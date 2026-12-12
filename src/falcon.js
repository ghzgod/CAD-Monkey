import {move} from './shapes.js'
export const falconHash='2f10854eaaf3854d6ddaf31aeacb1feef88f8ab72c5e2fe4737e8bfe32d3c13b'
const seq=(a,b)=>Array.from({length:b-a+1},(_,i)=>a+i)
// Stations inferred from the shoulder lengths in the supplied print layout.
// The lower tube, core and top barrel expose 206, 206 and 126 mm respectively.
export function preset(meshes){
 const out=[],dark='#272931',white='#e5e8ec',silver='#a7acb3',blue='#9ec9e6'
 function add(ids,name,role,cx,base,z,stage,color,other={}){
  const count=ids.reduce((s,i)=>s+meshes[i].p.length,0),p=new Float32Array(count)
  let index=0
  for(const id of ids){const v=meshes[id].p;p.set(v,index);index+=v.length}
  out.push({name,role,p:move(p,-cx,0,-base),layout:[cx,0,base,0],x:0,y:0,a:0,z,stage,color,confidence:1,...other})
 }
 add([...seq(1104,1108)],'Crew Dragon','Nose cone',-180,485.36,658.96,5,white,{r:20})
 add([...seq(101,1100)],'Solar array','Decor',-180,443.9,617.5,5,'#223b57')
 add([1102,1103,...seq(1109,1113)],'Capsule trunk','Body tube',-180,443.9,617.5,5,'#314361',{r:18.3})
 add([1101],'Capsule shoulder','Coupler',-180,420.4,594,5,silver)
 add([94,95,96,97,100],'Upper stage','Body tube',-410,509,456,4,white,{r:18.3})
 add(seq(73,93),'Interstage','Body tube',-505,437.5,427,3,dark,{r:18.3})
 add([63,64,65,66,67,99],'Centre barrel','Body tube',-410,257,221,2,white,{r:18.3})
 add(seq(69,72),'Grid fin fittings','Decor',-190,293.05,413,2,dark)
 add([0,98],'Lower barrel','Fin can',-410,2,15,1,white,{r:18.3})
 for(let i=0;i<4;i++)add([55+i],'Fin '+(i+1),'Fin',-65,155,15,1,blue,{span:34.15,root:60,tip:35,thickness:2.93})
 add(seq(22,54),'Landing collar','Centring ring',-75,8.7,21.7,1,dark)
 add(seq(1170,1186),'Strut collar','Centring ring',-75,28.9,41.9,1,dark)
 for(let i=0;i<4;i++){
  const ids=[...seq(1114,1169),...seq(1187,1210)].filter(k=>{const [x,y]=meshes[k].center;return ((x<-75?1:0)+(y<0?2:0))===i})
  add(ids,'Landing leg '+(i+1),'Landing leg',-75,14.2,27.2,1,dark,{pivot:[(i%2?-1:1)*14,(i<2?1:-1)*14,2.7],axis:[i<2?1:-1,i%2?1:-1,0]})
 }
 add([59],'Aft launch lug','Launch lug',-190,175,95,1,silver,{x:22.8})
 add([68],'Forward launch lug','Launch lug',-190,225,323,2,silver,{x:22.8})
 add([61],'Inner tube','Body tube',-505,171,140,1,'#b38954',{r:12.25})
 add([60],'Aft centring ring','Centring ring',-190,122.5,140,1,silver)
 add([62],'Forward centring ring','Centring ring',-190,152.5,362,2,silver)
 add([1],'Motor mount','Motor mount',-505,-.5,5,0,dark,{bore:14.6,mountLength:120})
 add([2],'Retaining ring','Centring ring',-190,-6.75,0,0,dark)
 add(seq(3,21),'Twist-off engine cover','Decor',-190,-32.35,-25.6,0,dark,{removed:true})
 for(const id of [1211,1212])add([id],'Backdrop '+(id-1210),'Decor',-300,-13768,0,0,silver,{ignored:true,y:-12000,confidence:0})
 return out
}
