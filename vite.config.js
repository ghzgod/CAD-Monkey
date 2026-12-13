// Each build carries one id: baked into the app and written beside it as version.json, so a running game can tell
// when a newer build has been deployed and offer to load it.
import {execSync} from 'node:child_process'
const build=Date.now().toString(36)
// the commit the build was made from, shown in the footer beside how long ago the build was made
let commit=''
try{commit=execSync('git rev-parse --short HEAD',{stdio:['ignore','pipe','ignore']}).toString().trim()}catch{}
export default {
 base:'./',
 worker:{format:'es'},
 define:{__BUILD__:JSON.stringify(build),__COMMIT__:JSON.stringify(commit)},
 plugins:[{name:'build-version',apply:'build',generateBundle(){this.emitFile({type:'asset',fileName:'version.json',source:JSON.stringify({build})})}}]
}
