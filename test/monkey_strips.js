// Behaviour strips from the low ground camera: node test/monkey_strips.js [scene ...]   (TEST_PORT)
// Writes the frames to test/.shots/monkey/strips/<scene>/fNN.png; tools/monkey/strip_sheet.py joins them into <scene>_strip.png.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const out = resolve( root, 'test/.shots/monkey/strips' );
mkdirSync( out, { recursive: true } );
const names = process.argv.slice( 2 );
const PORT = Number( process.env.TEST_PORT || 5205 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true, hmr: false, watch: null } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chromium-headless-shell', headless: true, args: [ '--enable-unsafe-webgpu', '--use-angle=metal', '--enable-features=Vulkan', '--autoplay-policy=no-user-gesture-required' ] } );
try {

	const page = await browser.newPage( { viewport: { width: 640, height: 360 } } );
	page.on( 'pageerror', ( e ) => console.log( `[exception] ${ e.message }` ) );
	await page.goto( `http://127.0.0.1:${ PORT }/test/monkey.html?manual=1` );
	await page.waitForFunction( () => window.__ready || window.__result, null, { timeout: 120000 } );
	for ( const name of names ) {

		const dir = `${ out }/${ name }`;
		mkdirSync( dir, { recursive: true } );
		const { n, step } = await page.evaluate( ( s ) => window.__scene( s ), name );
		for ( let i = 0; i < n; i ++ ) {

			if ( i > 0 ) await page.evaluate( ( s ) => window.__tick( s ), step );
			await page.screenshot( { path: `${ dir }/f${ String( i ).padStart( 2, '0' ) }.png` } );

		}

		console.log( name, dir, n );

	}

} finally {

	await browser.close();
	await server.close();

}
