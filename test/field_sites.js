// Prints the orthophoto tree sites nearest the pad (debug aid): node test/field_sites.js
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
const PORT = Number( process.env.TEST_PORT || 5204 );
const server = await createServer( { root, logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true, hmr: false, watch: null } } );
await server.listen();
const browser = await chromium.launch( { channel: 'chromium-headless-shell', headless: true, args: [ '--enable-unsafe-webgpu', '--use-angle=metal', '--enable-features=Vulkan', '--autoplay-policy=no-user-gesture-required' ] } );
try {

	const page = await browser.newPage();
	await page.goto( `http://127.0.0.1:${ PORT }/test/field.html?manual=1` );
	await page.waitForFunction( () => window.__ready, null, { timeout: 180000 } );
	const r = await page.evaluate( async () => {

		const m = await import( '/src/field/world/terrain/Aerial.js' );
		const s = m.getAerialSites().trees.map( ( [ x, z ] ) => [ x, z, Math.hypot( x, z ) ] );
		const bins = {};
		for ( const [ x, z, d ] of s ) { const k = Math.floor( d / 100 ) * 100; bins[ k ] = ( bins[ k ] || 0 ) + 1; }
		const near = s.filter( ( a ) => a[ 2 ] > 90 && a[ 2 ] < 400 ).sort( ( a, b ) => a[ 2 ] - b[ 2 ] ).slice( 0, 400 ).map( ( a ) => a.map( ( v ) => Math.round( v ) ) );
		const az = new Array( 24 ).fill( 0 );
		for ( const [ x, z, d ] of s ) if ( d > 400 && d < 1500 ) az[ Math.floor( ( Math.atan2( z, x ) + Math.PI ) / ( Math.PI / 12 ) ) % 24 ] ++;
		return { total: s.length, bins, near, az };

	} );
	console.log( JSON.stringify( r.bins ), r.total );
	console.log( JSON.stringify( r.near ) );
	console.log( 'az', JSON.stringify( r.az ) );

} finally {

	await browser.close();
	await server.close();

}
