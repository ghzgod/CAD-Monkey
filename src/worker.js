import {sha256} from '@noble/hashes/sha2.js'
import {falconHash} from './falcon.js'
import {loadFiles,unpack} from './import.js'
import {rate,motors,fitsMount} from './physics.js'
import {modelKey} from './sim/margin.js'
import {simulate,monte,rerelease} from './flight.js'
const table=new Map()
self.onmessage=async({data:{id,task,files,url,parts,s,t}})=>{
 const report=(message,value)=>postMessage({id,progress:{message,value}})
 try{
  let result,transfers=[]
  if(task==='open'){
   let match=false
   if(files?.length===1&&files[0].size===132791384){
    // Stream the fingerprint of the known exploded layout. The measurement
    // bundle is generated from every source triangle by tools/pack.js.
    const hash=sha256.create()
    let bytes=0,last=0
    for await(const buf of files[0].stream()){
     hash.update(buf);bytes+=buf.length
     if(bytes-last>2e6){report('Verifying Falcon 9',bytes/files[0].size*.79);last=bytes}
    }
    match=Array.from(hash.digest(),n=>n.toString(16).padStart(2,'0')).join('')===falconHash
   }
   if(files&&!match)result=await loadFiles(files,report)
   else{
    report('Reading Falcon 9',match?.80:.1)
    const b=await fetch(url)
    if(!b.ok)throw Error('Sample could not be loaded.')
    report('Opening assemblies',.9);result=unpack(new Uint8Array(await b.arrayBuffer()))
   }
   transfers=result.parts.map(m=>m.p.buffer)
  }else if(task==='rate')result=rate(parts,s)
  else if(task==='fly')result=simulate(rate(parts,s),s)
  else if(task==='release')result=rerelease(t)
  else if(task==='batch')result=monte(rate(parts,s),s,v=>report('Simulating '+v+' / 100',v/100))
  else if(task==='motors'){
   // Only motors that fit the mount are flown, on the light path; the table is kept for this model and these settings.
   const key=modelKey(parts)+JSON.stringify(s)
   if(!table.has(key)){
    if(table.size>3)table.clear()
    const base=rate(parts,s)
    table.set(key,motors.filter(m=>fitsMount(m,base,s)).map(m=>{
     const conf={...s,motor:m.id,deploy:'Apogee'},r=rate(parts,conf)
     const reason=!r.fit&&m.dia>r.d*1000?'Too wide':r.overhang>m.length*.3?'Too long':r.tw<3?'Low thrust':r.margin<1?'Unstable':''
     let f={}
     if(!reason||reason==='Low thrust')try{f=simulate(r,conf,'predict')}catch{}
     return {...m,margin:r.margin,fit:r.fit,over:r.overhang,tw:r.tw,reason:reason||(f.railSpeed<10?'Slow exit':''),peak:f.peak||0,speed:f.maxSpeed||0,exit:f.railSpeed||0}
    }))
   }
   result=table.get(key)
  }
  postMessage({id,result},transfers)
 }catch(e){postMessage({id,error:e.message})}
}
