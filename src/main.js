import './ui/app.css';
import { App } from './ui/App.js';
import { FieldScreen } from './ui/fieldscreen.js';
import { Buddy } from './buddy/Buddy.js';

// URLs that depend on the deploy base ( a subpath on GitHub Pages ) are built here, never written as /paths
const BASE = new URL( import.meta.env.BASE_URL, document.baseURI ).href; // absolute: a url() inside a custom property resolves against the stylesheet that uses it
const style = document.createElement( 'style' );
style.textContent = `@font-face { font-family: Archivo; src: url(${ BASE }fonts/Archivo-VF.ttf) format('truetype'); font-weight: 100 900; font-stretch: 62% 125%; font-display: swap; }
@font-face { font-family: DSEG7; src: url(${ BASE }fonts/DSEG7Classic-Bold.woff2) format('woff2'); font-display: block; }
:root { --hangar-img: url(${ BASE }img/f9_parts.png); }`;
document.head.appendChild( style );

const app = new App( document.getElementById( 'app' ), document.getElementById( 'stage' ) );
window.cadMonkey = window.cadMonkey || {};
window.cadMonkey.app = app;
if ( ! /[?&]buddy=0/.test( location.search ) ) new Buddy(); // ?buddy=0 leaves him out ( test pages )

const fieldScreen = new FieldScreen( app );
app.fieldScreen = fieldScreen;
window.cadMonkey.fieldScreen = fieldScreen;
window.cadMonkey.goToField = ( model, spec, launch ) => fieldScreen.enter( model, spec, launch );

app.readyPromise = app.init();
app.readyPromise.catch( ( e ) => console.error( 'init failed', e ) );
