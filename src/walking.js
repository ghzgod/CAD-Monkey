// Inputs are in the camera's local horizontal plane. Integrate small time
// slices so turning, sliding along walls and braking don't depend on key repeat.
export function walker(clear){
 let forward=0,right=0,yaw=0,tilt=0,turn=null
 const ease=(v,target,dt,tau)=>target+(v-target)*Math.exp(-dt/tau)
 function stop(){forward=right=yaw=tilt=0;turn=null}
 function reverse(heading){turn={from:heading,t:0};yaw=0}
 function update(eye,az,pitch,dt,down){
  const v=+down('w')-down('s'),u=+down('d')-down('a')
  const h=Number(down('arrowright')||down('e'))-Number(down('arrowleft')||down('q'))
  const p=+down('arrowup')-down('arrowdown')
  const rate=(down('shift')?6:2.65)/Math.max(1,Math.hypot(u,v))
  if(h)turn=null
  for(let left=Math.min(dt,.1);left>1e-8;){
   const t=Math.min(left,1/120);left-=t
   forward=ease(forward,v*rate,t,v?.085:.052)
   right=ease(right,u*rate,t,u?.085:.052)
   yaw=ease(yaw,h*2.15,t,.057)
   tilt=ease(tilt,p*1.35,t,.057)
   if(turn){
    turn.t=Math.min(1,turn.t+t/.49)
    az=turn.from+Math.PI*turn.t**2*(3-2*turn.t)
    if(turn.t===1)turn=null
   }else az+=yaw*t
   pitch=Math.max(-1.51,Math.min(1.51,pitch+tilt*t))
   const dx=(Math.sin(az)*forward+Math.cos(az)*right)*t
   const dy=(Math.cos(az)*forward-Math.sin(az)*right)*t
   if(clear(eye[0]+dx,eye[1]))eye[0]+=dx
   if(clear(eye[0],eye[1]+dy))eye[1]+=dy
   eye[2]=Math.max(1.57,eye[2]-Math.hypot(dx,dy)*.92)
  }
  return {az,pitch,moving:!!turn||Math.hypot(right,forward,yaw,tilt)>.015}
 }
 return {stop,reverse,update,cancelTurn(){turn=null;yaw=tilt=0}}
}
