// Tetrahedral moments about the part-local origin, from simplex integration.
// See Mirtich, Fast and Accurate Computation of Polyhedral Mass Properties (1996).
export function properties(p){
 let vol=0,sx=0,sy=0,sz=0,xx=0,yy=0,zz=0,xy=0,xz=0,yz=0,wall=0,cap=0
 const second=(a,b,c)=>a*a+b*b+c*c+a*b+b*c+c*a
 const prod=(a,b,c,x,y,z)=>((a+b+c)*(x+y+z)+a*x+b*y+c*z)
 for(let i=0;i<p.length;i+=9){
  let a=p[i],b=p[i+1],c=p[i+2],d=p[i+3],e=p[i+4],f=p[i+5],g=p[i+6],h=p[i+7],k=p[i+8]
  const u=(e-b)*(k-c)-(f-c)*(h-b),v=(f-c)*(g-a)-(d-a)*(k-c),w=(d-a)*(h-b)-(e-b)*(g-a)
  const dv=(a*u+b*v+c*w)/6
  wall+=Math.sqrt(u*u+v*v)*.5;cap+=Math.abs(w)*.5
  vol+=dv;sx+=dv*(a+d+g);sy+=dv*(b+e+h);sz+=dv*(c+f+k)
  xx+=dv*second(a,d,g);yy+=dv*second(b,e,h);zz+=dv*second(c,f,k)
  xy+=dv*prod(a,d,g,b,e,h);xz+=dv*prod(a,d,g,c,f,k);yz+=dv*prod(b,e,h,c,f,k)
 }
 const q=vol||1,x=sx/q/4,y=sy/q/4,z=sz/q/4
 const X=xx/q/10-x*x,Y=yy/q/10-y*y,Z=zz/q/10-z*z
 return {vol:Math.abs(vol),wall,cap,centroid:[x,y,z],inertia:[Y+Z,X+Z,X+Y,x*y-xy/q/20,x*z-xz/q/20,y*z-yz/q/20]}
}
export function geometry(m){
 const p=m.p
 let lo=Infinity,hi=-Infinity,r2=0
 for(let i=0;i<p.length;i+=3){lo=Math.min(p[i+2],lo);hi=Math.max(hi,p[i+2]);r2=Math.max(r2,p[i]**2+p[i+1]**2)}
 Object.assign(m,properties(p),{lo,hi,radius:Math.sqrt(r2),triangles:p.length/9})
 if(m.centroid[2]>hi||m.centroid[2]<lo)m.centroid=[0,0,(hi+lo)/2]
 return m
}
