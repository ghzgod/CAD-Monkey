// Runs the hangar test page and writes its screenshots: node test/hangar_shots.js   ( TEST_PORT, QUERY=falcon=0 )
// Saved to test/.shots/hangar/<name>.png. The checks are printed as they come.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const out = resolve( root, 'test/.shots/hangar' );
mkdirSync( out, { recursive: true } );
const PORT = Number( process.env.TEST_PORT || 5203 );
const query = process.env.QUERY ? '?' + process.env.QUERY : '';
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true, hmr: false, watch: null } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chromium-headless-shell', headless: true, args: [ '--enable-unsafe-webgpu', '--use-angle=metal', '--enable-features=Vulkan', '--autoplay-policy=no-user-gesture-required' ] } );
let code = 0;
try {

	const page = await browser.newPage( { viewport: { width: 1920, height: 1080 } } );
	page.on( 'console', ( m ) => console.log( m.text().slice( 0, 600 ) ) );
	page.on( 'pageerror', ( e ) => console.log( `[exception] ${ e.message }` ) );
	await page.goto( `http://127.0.0.1:${ PORT }/test/hangar.html${ query }` );
	await page.waitForFunction( () => window.__result, null, { timeout: Number( process.env.RESULT_MS ) || 900000 } );
	const shots = await page.evaluate( () => window.__shots );
	for ( const [ name, url ] of Object.entries( shots ) ) writeFileSync( `${ out }/${ name }.png`, Buffer.from( url.split( ',' )[ 1 ], 'base64' ) );
	const r = await page.evaluate( () => window.__result );
	if ( r.error ) { console.log( 'ERROR ' + r.error ); code = 1; }
	const bad = r.checks.filter( ( c ) => ! c.pass );
	console.log( `${ r.checks.length - bad.length }/${ r.checks.length } checks passed; shots: ${ Object.keys( shots ).join( ', ' ) }` );
	if ( bad.length ) code = 1;

} finally {

	await browser.close();
	await server.close();

}

process.exit( code );
