// The flight model's own stability numbers for a rated rocket: centre of gravity, centre of pressure (Barrowman with
// body lift at Mach 0.3) and the margin in calibres, with the named motor loaded. rate() reports these so the score
// and the flight agree. The parts arrive by structured copy on every worker request, so results are kept by a
// signature of the parts and the settings that reach the model, not by object identity.
import './library.js'
import {stability} from './simulate.js'
import {buildSpec} from './spec.js'

const specs=new Map(),margins=new Map(),KEEP=600
const ids=new Map()
let lastParts=null,lastId=0,serial=0
// equal parts get one small number, so the long text is hashed once per request, not once per lookup
export const modelKey=parts=>sigOf(parts)
const sigOf=parts=>{
 if(lastParts===parts)return lastId
 const text=JSON.stringify(parts,(k,v)=>k==='p'?undefined:v) // the point buffers are geometry, not rating inputs
 if(!ids.has(text)){if(ids.size>20)ids.clear();ids.set(text,++serial)}
 lastParts=parts;return lastId=ids.get(text)
}
const remember=(map,key,value)=>{map.set(key,value);if(map.size>KEEP)map.delete(map.keys().next().value);return value}
const build=s=>[s.filament,s.infill,s.walls,s.layer,s.orientation,s.count,s.cant,s.retained].join('|')

/** the flight spec for this rocket and settings, built once per model, filament and print change */
export function specFor(r,parts,s){
 const key=sigOf(parts)+'#'+build(s)+'#'+(parts.some(m=>m.role==='Motor mount'&&!m.removed&&!m.ignored&&!m.manual)?'':r.motor.id)
 return specs.get(key)||remember(specs,key,buildSpec(r,parts,s))
}

/** {cg, cp (mm from the base), margin (calibres)} at launch with the chosen motor, once per model, filament and motor */
export function flightMargin(r,parts,s){
 const key=sigOf(parts)+'#'+build(s)+'#'+r.motor.id+'#'+r.cloth
 const hit=margins.get(key)
 if(hit)return hit
 const spec=specFor(r,parts,s),st=stability(spec,r.motor.id,s.count,(r.cloth+5)/1000)
 return remember(margins,key,{cg:spec.topZ-st.cg*1000,cp:spec.topZ-st.cp*1000,margin:st.margin})
}
