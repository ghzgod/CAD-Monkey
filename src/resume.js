// Reload-resume: one small record in localStorage, and the bytes of a dropped model file in IndexedDB (latest only).
export const RESUME_KEY='cm:resume:v1'
const DB='cm-resume',STORE='files'
const open=()=>new Promise((resolve,reject)=>{
 const q=indexedDB.open(DB,1)
 q.onupgradeneeded=()=>q.result.createObjectStore(STORE)
 q.onsuccess=()=>resolve(q.result)
 q.onerror=()=>reject(q.error)
})
export async function putFiles(hash,files){
 const db=await open()
 await new Promise((resolve,reject)=>{
  const tx=db.transaction(STORE,'readwrite')
  tx.objectStore(STORE).clear()
  tx.objectStore(STORE).put({hash,files:files.map(f=>({name:f.name,type:f.type,blob:f}))},'latest')
  tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error)
 })
 db.close()
}
export async function getFiles(hash){
 const db=await open()
 const rec=await new Promise((resolve,reject)=>{
  const q=db.transaction(STORE).objectStore(STORE).get('latest')
  q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)
 })
 db.close()
 if(!rec||rec.hash!==hash)return null
 return rec.files.map(f=>new File([f.blob],f.name,{type:f.type}))
}
export function readResume(){
 try{
  const r=JSON.parse(localStorage.getItem(RESUME_KEY)||'null')
  return r&&r.v===1?r:null
 }catch{return null}
}
