import './ui/app.css';
import { App } from './ui/App.js';
import { FieldScreen } from './ui/fieldscreen.js';
import { Buddy } from './buddy/Buddy.js';
import { getSetting } from './ui/settings.js';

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
// the buddy follows the Monkey setting ( off by default ); ?buddy=0 leaves him out on test pages
let buddy = null;
const buddyAllowed = ! /[?&]buddy=0/.test( location.search );
const syncBuddy = () => {

	const want = buddyAllowed && getSetting( 'monkey' );
	if ( want && ! buddy ) buddy = new Buddy();
	else if ( ! want && buddy ) { buddy.dispose(); buddy = null; }

};
syncBuddy();
window.addEventListener( 'cadmonkey:setting', ( e ) => { if ( e.detail.key === 'monkey' ) syncBuddy(); } );

const fieldScreen = new FieldScreen( app );
app.fieldScreen = fieldScreen;
window.cadMonkey.fieldScreen = fieldScreen;
window.cadMonkey.goToField = ( model, spec, launch ) => fieldScreen.enter( model, spec, launch );

app.readyPromise = app.init();
app.readyPromise.catch( ( e ) => console.error( 'init failed', e ) );
