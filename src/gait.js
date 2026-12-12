// Planar two-link inverse kinematics for the flat lawn. The authored contacts are
// in metres, relative to the primate's root. Store the feet in world coordinates
// through the stance phase, including during turns.
import {Vector3 as V,Quaternion,Matrix4} from './vendor/tidewater/engine/math/index.js'
const shift=p=>new Matrix4().makeTranslation(p.x,p.y,p.z)
function bone(a,b,c,d){
 const q=new Quaternion().setFromUnitVectors(b.clone().sub(a).normalize(),d.clone().sub(c).normalize())
 return shift(c).multiply(new Matrix4().makeRotationFromQuaternion(q)).multiply(shift(a.clone().negate()))
}
export function reach(a,b,c,foot,front){
 const ab=a.distanceTo(b),bc=b.distanceTo(c)
 const axis=foot.clone().sub(a),distance=Math.max(.0001,Math.min(axis.length(),ab+bc-1e-6))
 axis.normalize()
 const projection=(ab*ab-bc*bc+distance**2)/(2*distance)
 const normal=new V(front?-1:1,0,0)
 normal.addScaledVector(axis,-axis.dot(normal)).normalize()
 const elbow=a.clone().addScaledVector(axis,projection).addScaledVector(normal,Math.sqrt(Math.max(0,ab*ab-projection**2)))
 const end=a.clone().addScaledVector(axis,distance)
 return [bone(a,b,a,elbow),bone(b,c,elbow,end)]
}
export function gait(){
 const contacts=new Map()
 return function solve(pose,distance,root){
  const run=pose==='gallop',moving=run||pose==='amble'||pose==='walk'
  if(!moving){contacts.clear();return {}}
  const out={},cycle=run?.81:.52,duty=run?.184:.306
  for(const front of [true,false])for(const side of [-1,1]){
   const key=(front?'arm':'leg')+side
   const a=new V(front?.09:-.118,side*.051,.221)
   const b=new V(front?.067:-.058,side*.067,.116)
   const c=new V(front?.13:-.142,side*.065,.023)
   const phase=distance/cycle+(front?.5:0)+(side===1?(run?.115:.5):0)
   const t=phase%1,step=Math.floor(phase),u=(t-duty)/(1-duty)
   const goal=c.clone()
   goal.x=a.x+cycle*(t<=duty?duty*.5-t:-.5*duty+duty*u*u*(3-2*u))
   if(t>duty){
    goal.z+=(run?.074:.039)*Math.sin(Math.PI*u)
    contacts.delete(key)
   }else{
    if(contacts.get(key)?.step!==step)contacts.set(key,{step,p:goal.clone().applyMatrix4(root)})
    goal.copy(contacts.get(key).p).applyMatrix4(root.clone().invert())
   }
   ;[out[key],out[key+'End']]=reach(a,b,c,goal,front)
  }
  return out
 }
}
