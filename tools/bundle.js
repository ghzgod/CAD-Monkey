// Bundle only project files and the release build. Do not copy uploads or user data.
import {zipSync,strToU8,strFromU8} from 'fflate'
import {readFileSync,writeFileSync,readdirSync,statSync,existsSync} from 'node:fs'
const files={}
function collect(path){
 if(statSync(path).isDirectory()){
  for(const name of readdirSync(path))collect(path+'/'+name)
  return
 }
 if(path.endsWith('/birds_dawn.ogg')||path.endsWith('.zip')||path.endsWith('.pyc'))return
 let bytes=readFileSync(path)
 if(path.startsWith('dist/assets/index-')&&path.endsWith('.js')){
  bytes=strToU8(strFromU8(bytes).replace(/<h3>Game and source<\/h3>.*?<h3>Personal save<\/h3>/g,'<h3>Personal save</h3>').replace(/<a href=["']\.\/cad-monkey\.zip["'] download>Download project<\/a>/g,''))
 }
 files[path]=[bytes,{level:/\.(jpg|png|woff2|ogg|cm)$/.test(path)?0:6}]
}
for(const path of ['README.md','src','public','tools','tests','index.html','package.json','package-lock.json','vite.config.js','dist'])collect(path)
if(existsSync('work/Capuchin.blend'))collect('work/Capuchin.blend')
writeFileSync('dist/cad-monkey.zip',zipSync(files))
