// Screenshot runner: node test/monkey_shots.js [shot ...]   (TEST_PORT, VIEW=1280x720). Saved to test/.shots/monkey/.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const out = resolve( root, 'test/.shots/monkey' );
mkdirSync( out, { recursive: true } );
const names = process.argv.slice( 2 );
const [ W, H ] = ( process.env.VIEW || '1280x720' ).split( 'x' ).map( Number );
const PORT = Number( process.env.TEST_PORT || 5205 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true, hmr: false, watch: null } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chromium-headless-shell', headless: true, args: [ '--enable-unsafe-webgpu', '--use-angle=metal', '--enable-features=Vulkan', '--autoplay-policy=no-user-gesture-required' ] } );
try {

	const page = await browser.newPage( { viewport: { width: W, height: H } } );
	page.on( 'console', ( m ) => { if ( m.type() === 'error' || m.type() === 'warning' ) console.log( `[${ m.type() }] ${ m.text().slice( 0, 500 ) }` ); } );
	page.on( 'pageerror', ( e ) => console.log( `[exception] ${ e.message }` ) );
	await page.goto( `http://127.0.0.1:${ PORT }/test/monkey.html?manual=1` );
	await page.waitForFunction( () => window.__ready || window.__result, null, { timeout: 120000 } );
	const r = await page.evaluate( () => window.__result );
	if ( r ) console.log( JSON.stringify( r ).slice( 0, 800 ) );
	if ( process.env.EYEUV ) { const uv = await page.evaluate( () => window.__eyeUV() ); console.log( 'EYEUV', JSON.stringify( uv ) ); }
	for ( const name of names ) {

		const info = await page.evaluate( ( n ) => window.__shot( n ), name );
		await page.screenshot( { path: `${ out }/${ name }_${ W }.png` } );
		console.log( name, JSON.stringify( info ) );

	}

} finally {

	await browser.close();
	await server.close();

}
