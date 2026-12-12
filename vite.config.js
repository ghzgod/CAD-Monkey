// Each build carries one id: baked into the app and written beside it as version.json, so a running game can tell
// when a newer build has been deployed and offer to load it.
const build=Date.now().toString(36)
export default {
 base:'./',
 worker:{format:'es'},
 define:{__BUILD__:JSON.stringify(build)},
 plugins:[{name:'build-version',apply:'build',generateBundle(){this.emitFile({type:'asset',fileName:'version.json',source:JSON.stringify({build})})}}]
}
