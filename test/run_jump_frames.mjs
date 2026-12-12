// Run and jump as the monkey in third person, logging his root every rendered frame and taking crops as fast as the
// page allows. usage: node test/run_jump_frames.mjs <port> [label]
// Output: ~/Desktop/Claude_In_Progress/cad_monkey/render_check/runjump_<label>/f_###.png plus trace.json
import fs from 'node:fs';
import os from 'node:os';

const port = process.argv[ 2 ];
if ( ! port ) { console.error( 'usage: node test/run_jump_frames.mjs <port> [label]' ); process.exit( 2 ); }
const label = process.argv[ 3 ] || "now";
const camIx = process.argv[ 4 ] || "3";
const PW = process.env.PLAYWRIGHT || os.homedir() + '/.npm/_npx/9833c18b2d85bc59/node_modules/playwright/index.mjs';
const { chromium } = await import( PW );
const out = os.homedir() + '/Desktop/Claude_In_Progress/cad_monkey/render_check/runjump_' + label;
fs.rmSync( out, { recursive: true, force: true } );
fs.mkdirSync( out, { recursive: true } );
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
const errors = [];

const browser = await chromium.launch( { headless: true, args: [ '--enable-unsafe-webgpu', '--enable-features=Vulkan,WebGPU', '--use-angle=metal' ] } );
const page = await browser.newPage( { viewport: { width: 960, height: 600 } } );
page.on( 'pageerror', ( e ) => errors.push( String( e ).slice( 0, 300 ) ) );
await page.goto( `http://127.0.0.1:${ port }/` );
await page.evaluate( () => localStorage.clear() );
await page.reload();
await page.click( '[data-a="sample"]' );
await page.click( '[data-a="field"]' );
await page.waitForSelector( 'canvas[data-ready]', { timeout: 180000 } );
await page.waitForFunction( () => window.__tw && window.__tw.monkey, null, { timeout: 120000 } );
await page.locator( '[data-a="camera"]' ).click();
await page.locator( `[data-a="cam|${camIx}"]` ).click();
await wait( 2500 );

// per-frame trace: time, root ( y-up world ), the pose the app reports
await page.evaluate( () => {

	window.__trace = [];
	const c = document.querySelector( 'canvas' );
	const tick = ( t ) => {

		const p = window.__tw.monkey.root.position;
		window.__trace.push( [ +t.toFixed( 1 ), +p.x.toFixed( 4 ), +p.y.toFixed( 4 ), +p.z.toFixed( 4 ), c.dataset.pose || '', window.__mark || '' ] );
		requestAnimationFrame( tick );

	};
	requestAnimationFrame( tick );

} );

let n = 0;
const shoot = async ( until ) => { while ( Date.now() < until ) { await page.screenshot( { path: `${ out }/f_${ String( n ++ ).padStart( 3, '0' ) }.png`, clip: { x: 240, y: 150, width: 480, height: 400 } } ); } };
const mark = ( m ) => page.evaluate( ( m ) => { window.__mark = m; }, m );

await mark( 'run' );
await page.keyboard.down( 'w' ); await page.keyboard.down( 'Shift' );
await shoot( Date.now() + 2500 );
await mark( 'jump' );
await page.keyboard.down( 'Space' );
await shoot( Date.now() + 400 );
await page.keyboard.up( 'Space' );
await mark( 'after' );
await shoot( Date.now() + 2200 );
await mark( 'jump2' );
await page.keyboard.down( 'Space' ); await wait( 60 ); await page.keyboard.up( 'Space' );
await shoot( Date.now() + 2000 );
await page.keyboard.up( 'Shift' ); await page.keyboard.up( 'w' );
await mark( 'stop' );
await shoot( Date.now() + 1200 );

const trace = await page.evaluate( () => window.__trace );
fs.writeFileSync( `${ out }/trace.json`, JSON.stringify( trace ) );
console.log( 'frames traced', trace.length, 'crops', n, errors.length ? 'errors: ' + errors.join( ' | ' ) : 'no page errors' );
await browser.close();
