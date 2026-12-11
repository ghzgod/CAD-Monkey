// Screenshot runner for the field: node test/field_shots.js [shot ...]   (TEST_PORT, VIEW=1280x720)
// Each shot is a name understood by window.__shot( name ) in test/field.js. Saved to test/.shots/field/.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const out = resolve( root, 'test/.shots/field' );
mkdirSync( out, { recursive: true } );
const names = process.argv.slice( 2 );
const [ W, H ] = ( process.env.VIEW || '1280x720' ).split( 'x' ).map( Number );
const PORT = Number( process.env.TEST_PORT || 5204 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true, hmr: false, watch: null } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chromium-headless-shell', headless: true, args: [ '--enable-unsafe-webgpu', '--use-angle=metal', '--enable-features=Vulkan', '--autoplay-policy=no-user-gesture-required' ] } );
try {

	const page = await browser.newPage( { viewport: { width: W, height: H } } );
	page.on( 'console', ( m ) => { if ( m.type() === 'error' || m.type() === 'warning' ) console.log( `[${ m.type() }] ${ m.text().slice( 0, 400 ) }` ); } );
	page.on( 'pageerror', ( e ) => console.log( `[exception] ${ e.message }` ) );
	page.on( 'response', ( r ) => { if ( r.status() >= 400 ) console.log( `[http ${ r.status() }] ${ r.url() }` ); } );
	await page.goto( `http://127.0.0.1:${ PORT }/test/field.html?manual=1` );
	await page.waitForFunction( () => window.__ready || window.__result, null, { timeout: 180000 } );
	if ( process.env.FRAMETIME ) {

		if ( process.env.FRAMESHOT ) await page.evaluate( ( n ) => window.__shot( n ), process.env.FRAMESHOT );
		const ms = await page.evaluate( () => window.__frameTime( 200 ) );
		console.log( `frame wall time ${ ms.toFixed( 2 ) } ms (${ W }x${ H })` );

	}

	for ( const name of names ) {

		if ( process.env.PRE ) await page.evaluate( process.env.PRE );
		const info = await page.evaluate( ( n ) => window.__shot( n ), name );
		await page.screenshot( { path: `${ out }/${ name }${ process.env.SUF || '' }_${ W }.png` } );
		console.log( name, JSON.stringify( info ) );

	}

} finally {

	await browser.close();
	await server.close();

}
