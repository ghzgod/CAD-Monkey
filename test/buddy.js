// The page for test/buddy.drive.mjs: the real entry point, plus a promise that resolves once the app and the buddy are ready.
// Playwright drives the page and sets window.__result itself.
import '../src/main.js';

window.__booted = window.cadMonkey.app.readyPromise.then( () => new Promise( ( resolve, reject ) => {

	const t0 = performance.now();
	const poll = () => {

		const b = window.cadMonkey.buddy;
		if ( b && b.ready ) resolve( true );
		else if ( b && b.failed ) reject( new Error( 'buddy failed: ' + b.failed ) );
		else if ( performance.now() - t0 > 60000 ) reject( new Error( 'buddy never became ready' ) );
		else setTimeout( poll, 50 );

	};

	poll();

} ) );
