// Production build check: node test/prod.mjs
// Builds, serves dist with `vite preview` on 5197 and again under the /CAD-Monkey/ subpath ( how GitHub Pages serves it ),
// then loads the page, drops a rocket, and fails on any 404, failed request, console error or missing font and logo.
import { build, preview } from 'vite';
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve( dirname( fileURLToPath( import.meta.url ) ), '..' );
process.chdir( root );
await build( { root, logLevel: 'error' } );

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.hdr': 'application/octet-stream', '.eng': 'text/plain', '.wasm': 'application/wasm' };
const sub = createServer( async ( req, res ) => {

	const u = decodeURIComponent( new URL( req.url, 'http://x' ).pathname );
	if ( ! u.startsWith( '/CAD-Monkey/' ) ) { res.writeHead( 404 ).end(); return; }
	let f = join( root, 'dist', u.slice( '/CAD-Monkey/'.length ) || 'index.html' );
	try { if ( ( await stat( f ) ).isDirectory() ) f = join( f, 'index.html' ); res.writeHead( 200, { 'content-type': MIME[ extname( f ) ] || 'application/octet-stream' } ).end( await readFile( f ) ); } catch { res.writeHead( 404 ).end(); }

} );
await new Promise( ( r ) => sub.listen( 0, '127.0.0.1', r ) );
const subPort = sub.address().port;
const pv = await preview( { root, logLevel: 'error', preview: { host: '127.0.0.1', port: 5197, strictPort: true } } );

const browser = await chromium.launch( { channel: 'chromium-headless-shell', headless: true, args: [ '--enable-unsafe-webgpu', '--use-angle=metal', '--enable-features=Vulkan', '--autoplay-policy=no-user-gesture-required' ] } );
let failed = 0;
for ( const url of [ 'http://127.0.0.1:5197/', `http://127.0.0.1:${ subPort }/CAD-Monkey/` ] ) {

	const page = await browser.newPage();
	const bad = [];
	page.on( 'response', ( r ) => { if ( r.status() >= 400 ) bad.push( r.status() + ' ' + r.url() ); } );
	page.on( 'requestfailed', ( r ) => bad.push( 'failed ' + r.url() ) );
	page.on( 'console', ( m ) => { if ( m.type() === 'error' && ! /Failed to load resource/.test( m.text() ) ) bad.push( 'console ' + m.text().slice( 0, 160 ) ); } );
	page.on( 'pageerror', ( e ) => bad.push( 'exception ' + e.message ) );
	await page.goto( url );
	await page.evaluate( () => window.cadMonkey.app.readyPromise );
	await page.locator( '#sample' ).click();
	await page.waitForFunction( () => document.body.dataset.screen === 'hangar' || document.body.dataset.screen === 'error', null, { timeout: 120000 } );
	const sample = await page.evaluate( () => ( { screen: document.body.dataset.screen, name: window.cadMonkey.app.model && window.cadMonkey.app.model.fileName } ) );
	if ( sample.screen !== 'hangar' || sample.name !== 'sample_rocket.stl' ) bad.push( 'sample rocket button failed: ' + JSON.stringify( sample ) );
	await page.setInputFiles( '#file', resolve( root, 'samples/generated/rocket_exploded.stl' ) );
	await page.waitForFunction( () => document.body.dataset.screen === 'hangar' || document.body.dataset.screen === 'error', null, { timeout: 120000 } );
	await page.locator( '#right-tabs label:has(input[value=launch])' ).click();
	await page.waitForTimeout( 2500 );
	const r = await page.evaluate( async () => {

		await Promise.all( [ document.fonts.load( '16px Archivo' ), document.fonts.load( '16px DSEG7' ) ] );
		const a = window.cadMonkey.app, logo = document.querySelector( '.brand img' );
		const cs = ( sel ) => getComputedStyle( document.querySelector( sel ) );
		const loaded = [ ...document.fonts ].filter( ( f ) => f.family.replace( /\"/g, '' ) === 'Archivo' && f.status === 'loaded' ).length;
		return { bodyFont: cs( 'body' ).fontFamily, archivoLoaded: loaded, brandStretch: parseFloat( cs( '.brand b' ).fontStretch ), goStretch: parseFloat( cs( '#go-t' ).fontStretch ), screen: document.body.dataset.screen, motors: a.motors.length, grade: a.rating && a.rating.grade, archivo: document.fonts.check( '16px Archivo' ), dseg: document.fonts.check( '16px DSEG7' ), logo: logo.naturalWidth > 0, curves: document.querySelectorAll( 'svg.curve[data-drawn="1"]' ).length, gpu: a.gpuError };

	} );
	const fontsOk = /^"?Archivo/.test( r.bodyFont ) && r.archivoLoaded > 0 && r.brandStretch > 100 && r.goStretch > 100;
	if ( ! fontsOk ) bad.push( 'typography broken: ' + JSON.stringify( { f: r.bodyFont, loaded: r.archivoLoaded, brand: r.brandStretch, go: r.goStretch } ) );
	const ok = fontsOk && r.screen === 'hangar' && r.motors > 0 && !! r.grade && r.archivo && r.dseg && r.logo && r.curves > 0 && ! bad.length;
	console.log( ( ok ? 'PASS ' : 'FAIL ' ) + url + ' ' + JSON.stringify( r ) + ( bad.length ? '\n  ' + bad.join( '\n  ' ) : ' (no 404s, no failed requests)' ) );
	if ( ! ok ) failed ++;
	await page.close();

}

await browser.close(); sub.close(); await pv.close();
process.exit( failed ? 1 : 0 );
