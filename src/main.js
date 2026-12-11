import './ui/app.css';
import { App } from './ui/App.js';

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

// The field half replaces this. Until it does: log the hand-off and show a placeholder.
if ( ! window.cadMonkey.goToField ) {

	window.cadMonkey.goToField = ( model, spec, launch ) => {

		console.log( 'cadMonkey.goToField (stub)', { file: model.fileName, motor: launch.motorId, seed: launch.seed } );
		app.showPlaceholder( model, spec, launch );

	};

}

app.readyPromise = app.init();
app.readyPromise.catch( ( e ) => console.error( 'init failed', e ) );
