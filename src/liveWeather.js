// Live conditions for the launch field: one coarse, fixed area, no key, no place name.
const URL='https://api.open-meteo.com/v1/forecast?latitude=39.0&longitude=-121.5&current=temperature_2m,relative_humidity_2m,cloud_cover,wind_speed_10m,wind_gusts_10m,precipitation,rain,surface_pressure,visibility,is_day&wind_speed_unit=ms&timezone=auto'
const {round,min,max}=Math,clamp=(v,a,b)=>min(b,max(a,v))
// not persisted: every page load starts live, the first manual change holds for the session
let live=true,fetchedAt='',pending=null

export function mapCurrent(c){
 const wind=round(c.wind_speed_10m*10)/10
 const mm=max(c.precipitation||0,c.rain||0)
 const vis=(c.visibility??24000)/1000
 const [date,clock='12:00']=String(c.time).split('T'),[h,m]=clock.split(':').map(Number)
 const [y,mo,d]=date.split('-').map(Number)
 const day=round((Date.UTC(y,mo-1,d)-Date.UTC(y,0,0))/864e5)
 return {
  temp:round(c.temperature_2m),humidity:round(c.relative_humidity_2m),cloud:round(c.cloud_cover),wind,
  gust:clamp(round((c.wind_gusts_10m/max(wind,.5)-1)*100),0,80),
  rain:round(clamp(mm/4,0,1)*100),
  haze:round(vis>=24?5:vis<=1?90:90-(vis-1)/23*85),
  pressure:clamp(round(c.surface_pressure-1013.25),-80,80),
  day,hour:clamp(round((h+m/60)*4)/4,5,20)
 }
}
const stamp=t=>{const [h,m]=String(t).split('T')[1].split(':').map(Number);return (h%12||12)+':'+String(m).padStart(2,'0')+(h<12?' AM':' PM')}

export function liveWeather({s,safe,applied}){
 let timer=0,stopped=false
 function put(){if(!pending)return;Object.assign(s,pending.values);fetchedAt=pending.at;pending=null;applied()}
 async function refresh(){
  const ctl=new AbortController(),kill=setTimeout(()=>ctl.abort(),6000)
  try{
   const res=await fetch(URL,{signal:ctl.signal,cache:'no-store'})
   if(!res.ok)return
   const c=(await res.json()).current
   if(stopped||!live||!c||c.temperature_2m==null)return
   pending={values:mapCurrent(c),at:stamp(c.time)}
   if(safe())put()
  }catch{}finally{clearTimeout(kill)}
 }
 return {
  start(){stopped=false;if(live)refresh();clearInterval(timer);timer=setInterval(()=>{if(live)refresh()},9e5)},
  stop(){stopped=true;clearInterval(timer)},
  flush(){if(live)put()},
  manual(){if(!live)return false;live=false;pending=null;return true},
  resume(){live=true;pending=null;return refresh()},
  isLive:()=>live,
  line:()=>live?'Live weather'+(fetchedAt?', '+fetchedAt:''):'Manual'
 }
}
