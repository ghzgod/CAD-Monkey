// The fixed yard, shifted to the floating origin once and kept (same objects every frame, so the item layer can skip
// them) while the origin holds still; culled per frame with yard.js's own test, without allocating. While the origin
// moves (far flight) the yard's own per-call path is used unchanged.
const {hypot,abs}=Math
export function stillYard(siteObjects,T){
 let yardOrigin=null,yardStill=0,yardCache=null
 return (eye,origin,dir,quick)=>{
  const same=yardOrigin&&yardOrigin[0]===origin[0]&&yardOrigin[1]===origin[1]&&yardOrigin[2]===origin[2]
  if(!same){yardOrigin=[origin[0],origin[1],origin[2]];yardStill=0;yardCache=null;return siteObjects(eye,origin,dir,quick)}
  if(++yardStill<3)return siteObjects(eye,origin,dir,quick)
  if(!yardCache){
   const raw=siteObjects(eye,[0,0,0],[0,0,1],false),shift=T(-origin[0],-origin[1],-origin[2])
   const items=raw.map(o=>({...o,matrix:shift.clone().multiply(o.matrix),stable:true}))
   yardCache={items,x:Float64Array.from(raw,o=>o.matrix.elements[12]),y:Float64Array.from(raw,o=>o.matrix.elements[13])}
  }
  const len=hypot(...dir)||1,dx=dir[0]/len,dy=dir[1]/len,dz=dir[2]/len,{items,x,y}=yardCache
  if(abs(dz)>.64)return items.slice()
  const k=quick?.25:-.18,out=[]
  for(let i=0;i<items.length;i++){
   const u=x[i]-eye[0],v=y[i]-eye[1]
   if(u*dx+v*dy>k*hypot(u,v)-6)out.push(items[i])
  }
  return out
 }
}
