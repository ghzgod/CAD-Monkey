// Match the two corners of each short eave to the same end of the ridge.
export function hipShape(w,d,h){
 const u=w/2,v=d/2,s=Math.max(0,u-v),t=Math.max(0,v-u)
 const corners=[[-u,-v,0],[u,-v,0],[u,v,0],[-u,v,0]]
 const a=[-s,-t,h],b=w===d?a:[s,t,h]
 const peaks=w>=d?[a,b,b,a]:[a,a,b,b]
 const p=[],edges=[]
 for(let i=0;i<4;i++){
  const j=(i+1)%4
  p.push(...corners[i],...corners[j],...peaks[j])
  if(peaks[i]!==peaks[j])p.push(...corners[i],...peaks[j],...peaks[i])
  edges.push([corners[i],peaks[i]])
 }
 if(a!==b)edges.push([a,b])
 return {p,edges}
}
