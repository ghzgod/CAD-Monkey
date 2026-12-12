// SI except input stations & dimensions (mm), part and catalogue masses (g).
// Recreational simulation. Print strength, case temperatures and recovery parameters
// are illustrative estimates, not measured properties of a particular print.
import raw from './curves.json' with {type:'json'}
import {flightMargin} from './sim/margin.js'
const {sqrt,abs,min,max,hypot,sin,cos,PI,exp,log,pow}=Math
const G=9.80665,clamp=(x,l=0,h=1)=>max(l,min(x,h)),sum=a=>a.reduce((x,y)=>x+y,0)
export const filaments={
 PLA:[1.24,1.25,56,48,'#ec6739'],PETG:[1.27,.78,76,43,'#359fbe'],ABS:[1.04,.83,96,39,'#dac287'],ASA:[1.07,.84,100,44,'#a2b3c5'],PC:[1.2,.88,131,62,'#d7e3ef'],'CF nylon':[1.15,2.4,143,72,'#404650'],TPU:[1.21,.025,67,24,'#9b66d8']
}
export const defaults={size:1,filament:'PLA',infill:20,walls:2,layer:.2,orientation:75,motor:'F50',count:1,delay:6,deploy:'Apogee',chute:0,cord:'Nylon',seed:314159,wind:2.2,gust:15,temp:15,alt:23,pressure:0,humidity:50,cloud:28,rain:0,haze:22,hour:15,lat:39,day:168,ride:false,cant:0,retained:true}
export const motors=raw.map(m=>{
 const pts=[[0,0,0]]
 let impulse=0,peak=0
 for(const line of m.rasp.split(/\r?\n/)){
  const fields=line.trim().split(/\s+/),[t,f]=fields.map(Number),[a,b]=pts.at(-1)
  if(fields.length!==2||!isFinite(t+f)||t<=a)continue
  impulse+=(f+b)*(t-a)*.5;peak=max(peak,f);pts.push([t,f,impulse])
 }
 const burn=pts.at(-1)[0]
 return {...m,pts,burn,peak,integral:impulse,avg:impulse/burn,cls:(m.name.match(/^[\d/]*([A-Z])\d/)||m.name.match(/([A-Z])\d/))[1]}
}).sort((a,b)=>a.impulse-b.impulse)
export function thrust(m,t){
 if(t>=m.burn)return [0,1]
 for(let i=1;i<m.pts.length;i++){
  const [u,v]=m.pts[i]
  if(t>u)continue
  const [a,b,j]=m.pts[i-1],f=b+(v-b)*(t-a)/(u-a)
  return [f,(j+(t-a)*(b+f)/2)/m.integral]
 }
 return [0,1]
}
// 1976 US Standard Atmosphere, geopotential layers. CIPM-2007 compressibility
// and saturation vapour pressure from Picard et al. Metrologia 45, 149 (2008).
export function atmosphere(height,s={}){
 const H=6356766*height/(6356766+height)
 let T=288.15,P=101325
 const bases=[0,11000,20000,32000,47000,51000,71000,84852]
 for(let i=0;i<7;i++){
  const L=[-.0065,0,.001,.0028,0,-.0028,-.002][i],d=min(H,bases[i+1])-bases[i]
  P*=L?pow(1+L*d/T,-G/(287.05287*L)):exp(-G*d/(287.05287*T))
  T+=L*d;if(H<=bases[i+1])break
 }
 T+=(s.temp??15)-15;P*=1+(s.pressure||0)/1013.25
 const c=T-273.15,ps=exp(1.2378847e-5*T*T-.019121316*T+33.93711047-6343.1645/T)
 const x=clamp((s.humidity||0)*.01*ps/P*(1.00062+3.14e-8*P+5.6e-7*c*c),0,.1)
 const Z=1-P/T*(1.58123e-6-2.9331e-8*c+1.1043e-10*c*c+(5.707e-6-2.051e-8*c)*x+(1.9898e-4-2.376e-6*c)*x*x)+(P/T)**2*(1.83e-11-.765e-8*x*x)
 const rho=P/(287.05287*T)*(1-.378*x)/(s.humidity?Z:1)
 return {T,P,rho,sound:sqrt(1.4*P/rho),mu:1.716e-5*(T/273.15)**1.5*383.55/(T+110.4)}
}
// NOAA fractional year & declination (local solar hour).
export function sun(s){
 const a=2*PI/365*(s.day-1+(s.hour-12)/24),l=s.lat*PI/180,h=(s.hour-12)*PI/12
 const d=.006918-.399912*cos(a)+.070257*sin(a)-.006758*cos(2*a)+.000907*sin(2*a)-.002697*cos(3*a)+.00148*sin(3*a)
 return [-cos(d)*sin(h),cos(l)*sin(d)-sin(l)*cos(d)*cos(h),sin(l)*sin(d)+cos(l)*cos(d)*cos(h)]
}
function generator(seed){
 let x=seed|0
 return ()=>{x=x+0x6d2b79f5|0;let y=Math.imul(x^x>>>15,1|x);y^=y+Math.imul(y^y>>>7,61|y);return ((y^y>>>14)>>>0)/4294967296}
}
// Power law profile + equal energy per octave random-phase turbulence.
// Niskanen, Development of an Open Source model rocket simulation software, ch. 5.
export function wind(s,z,t){
 let v=0,w=0
 for(let k=0;k<8;k++){let a=t*.22*2**k+s.seed*(k+1)*.321;v+=sin(a);w+=cos(a*1.14)}
 return [s.wind*(max(.5,z)/10)**.143*(1+s.gust*v*.005),s.wind*s.gust*w*.005,0]
}
// Barrowman, NASA/TM-2001-209983. Trapezoidal fins with body interference.
// Input root leading edge is measured from the nose, all lengths in common units.
export function finAero(n,d,span,root,tip,sweep,leading){
 const mid=hypot(span,sweep+(tip-root)*.5)
 const cna=(1+d/(2*span+d))*4*n*(span/d)**2/(1+sqrt(1+(2*mid/(root+tip))**2))
 const cp=leading+sweep*(root+2*tip)/(3*(root+tip))+(root+tip-root*tip/(root+tip))/6
 return {cna,cp}
}
// NACA TN 4197, Martin's empirical flutter boundary. G and pressure in Pa.
export function flutter(Gs,t,c,ar,taper,air){
 return air.sound*sqrt(Gs*(ar+2)*(t/c)**3/(1.337*ar**3*((taper+1)/2)*air.P))
}
// Motors the picker offers: diameter within 1 mm over to 3.5 mm under the measured bore, and no more than half the case
// hanging out of the mount (the original app's window). Clusters and the scaled game (virtual propulsion) keep the plain rules.
export const fitsMount=(m,r,s)=>{
 if(s.size>1||s.count!==1||!r.mountDia)return true
 const out=m.length-r.mountLength
 return m.dia<=r.mountDia+1&&m.dia>=r.mountDia-3.5&&(out<=1||out<=m.length*.5)
}
export function hinge(point,m){
 const {axis=[0,1,0],pivot=[0,0,0],angle=0}=m
 if(!angle)return point
 const [x,y,z]=point.map((v,i)=>v-pivot[i]),[a,b,c]=axis.map(v=>v/(hypot(...axis)||1)),u=angle*PI/180,d=cos(u),e=sin(u),f=(1-d)*(a*x+b*y+c*z)
 return [x*d+(b*z-c*y)*e+a*f,y*d+(c*x-a*z)*e+b*f,z*d+(a*y-b*x)*e+c*f].map((v,i)=>v+pivot[i])
}
export function rate(parts,s){
 const all=parts.filter(m=>!m.ignored&&!m.removed&&!m.manual)
 const [density,shear,soft,strength]=filaments[s.filament]
 const mat=parts.map(m=>{
  if(m.ballast)return m.ballast
  const walls=min(m.vol,m.wall*s.walls*.42+m.cap*4*s.layer)
  return max(0,(walls+(m.vol-walls)*s.infill/100)*density/1000)
 })
 const pos=m=>m.z+hinge(m.centroid,m)[2]
 const mass=m=>mat[parts.indexOf(m)]
 const mount=all.find(m=>m.role==='Motor mount'),guide=all.some(m=>['Launch lug','Rail button'].includes(m.role))
 const tube=all.filter(m=>['Body tube','Fin can','Transition'].includes(m.role)).sort((a,b)=>b.z+b.hi-a.z-a.hi)
 const diameter=max(1,...(tube.length?tube:all).map(m=>2*(m.r||m.radius)))
 const length=max(1,...all.map(m=>m.z+m.hi))
 const motor=motors.find(m=>m.id===s.motor)||motors[0],overhang=max(0,motor.length-(mount?.mountLength||mount?.hi||motor.length))
 const engineMass=motor.mass*s.count,engineZ=motor.length/2-overhang
 const nose=all.find(m=>m.role==='Nose cone'),fins=all.filter(m=>m.role==='Fin'||m.fins||m.role==='Landing leg'&&m.angle)
 const noseLen=nose?.hi||tube[0]?.noseLength||((tube[0]?.slices?.at(-1)?.[1]||diameter)<diameter*.1?diameter*2:0)
 const bodyMass=sum(all.map(mass)),dry=max(1,bodyMass+engineMass-motor.prop*s.count)
 const air=atmosphere(s.alt,s),auto=Math.ceil(1000*sqrt(8*(dry*.001)*G/(PI*air.rho*1.38*4.8**2))/50)*50
 const chute=s.chute||auto,cloth=(chute/1000)**2*PI/4*36+4,cord=5,launch=bodyMass+engineMass+cloth+cord,station=length*.72
 let cg=(sum(all.map(m=>mass(m)*pos(m)))+engineMass*engineZ+(cloth+cord)*station)/launch
 let cna=noseLen?2:0,cpSum=cna*(length-2*noseLen/3),finArea=0,finSpan=0,fl=Infinity
 for(const f of fins){
  const n=f.fins||1,b=f.role==='Landing leg'?abs(sin(f.angle*PI/180))*f.hi:(f.span||f.radius),c=f.root||f.hi||1,t=f.tip||.35*c
  const a=finAero(n,diameter,b,c,t,c-t,length-f.z-(f.finBase||0)-c)
  cna+=a.cna;cpSum+=a.cna*(length-a.cp)
  finArea+=n*b*(c+t)/2;finSpan=max(finSpan,b)
  fl=min(fl,flutter(shear*1e9*(1-.5*s.orientation/90),f.thickness||2,c,max(.01,2*b/(c+t)),t/c,air))
 }
 for(const m of tube.filter(m=>m.role==='Transition'&&m.slices)){
  const top=m.slices.at(-1)[1],base=m.slices[0][1],cn=8*(base*base-top*top)/diameter**2
  cpSum+=cn*(m.z+m.hi*(base+2*top)/(3*(top+base||1)));cna+=cn
 }
 let cp=cna>0?cpSum/cna:cg,margin=(cg-cp)/diameter
 // The flight model decides stability, so the rating reports its CG, CP and margin; the analytic ones above are the fallback for a rocket it cannot build.
 try{({cg,cp,margin}=flightMargin({mat,motor,cloth},parts,s))}catch{}
 const inertia=max(1e-6,1e-9*(sum(all.map(m=>mass(m)*(abs(m.inertia[0])+(pos(m)-cg)**2)))+engineMass*((engineZ-cg)**2+motor.length**2/12)+(cloth+cord)*(cg-station)**2))
 const d=diameter*.001,A=PI*d*d/4,L=length*.001,tw=motor.avg*s.count/(launch*.001*G)
 const wall=s.walls*.00042,adhesion=clamp(1.05-.8*s.layer-.003*s.orientation,.22,1),compression=PI*d*wall*strength*1e6*adhesion
 const buckle=PI**3*shear*2.6e9*d**3*wall*adhesion/(8*max(.001,L**2))
 const descent=sqrt(8*(launch-s.count*motor.prop)*.001*G/(air.rho*1.38*PI*(chute*.001)**2))
 const heat=s.temp+(175-s.temp)*(1-exp(-motor.burn*.24))*clamp(1.1-.12*s.walls,.25,1)
 const safety=min(compression,buckle)/(s.count*motor.peak)
 const mountDia=mount?.bore*2||0,fit=mountDia>=motor.dia*(s.count===1?1:s.count===2?2:2.155)-.1
 const issues=[]
 const warn=(text,fix,severity='Warning')=>issues.push({text,fix,severity})
 if(!noseLen)warn('Open top or missing nose','Nose cone','Critical')
 if(!fit||![13,18,24,29,38,54,75,98].some(v=>abs(v-mountDia)<1))warn('No matching motor mount','Motor mount','Critical')
 if(margin<1){warn('Static margin below 1 calibre','Fins','Critical');warn('Centre of gravity too far aft','Nose weight')}
 if(!guide)warn('No launch guide','Launch lug')
 if(!tube.length||chute**2*.008>diameter**2*.25*length*.25)warn('Check canopy packing space','Body tube')
 if(tw<4||overhang>motor.length*.3)warn('Check motor selection','Motor')
 if(parts.some(m=>m.manual&&!m.ignored))warn('Unconfirmed part placement','Assembly')
 const scores={Stability:clamp((margin+.05)/1.65)*97,Structure:clamp(min(safety/4,adhesion*1.37,fl/120))*99,Heat:clamp(.65+(soft-heat)/65)*98,Recovery:clamp(1.63-descent*.15)*97,Performance:clamp((tw-1)/7)*96}
 const score=Math.round(sum(Object.values(scores))/5),grade=score>=90?'A':score>=80?'B':score>=70?'C':score>=60?'D':'F'
 const rated={scores,score,grade,issues,mat,bodyMass,mountDia,mountLength:mount?.mountLength||mount?.hi||0,engineZ,overhang,fit,motor,tw,cg,cp,margin,inertia,L,A,d,cna,finArea:finArea*1e-6,finSpan:finSpan*.001,guide,noseLen,launch,chute,auto,descent,fl,heat,soft,adhesion,cloth,noseMass:nose?mass(nose):0,decor:all.filter(m=>m.role==='Decor').length,safety,rail:motor.dia<=18?1:motor.dia<=29?1.8:3}
 // The flight model rebuilds its spec from the parts; they stay off the enumerable result that crosses the worker boundary.
 return Object.defineProperty(rated,'parts',{value:parts})
}
