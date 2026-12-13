// Screenshots of the capuchin: the standalone test page (18 scenes plus the frame-cost bench) and the real app flow.
//
//   node test/monkey_shots.mjs <port> [page|app|bench|roam|ride]
//
// Needs a Vite server already running on that port (npx vite --port <port> --strictPort --host 127.0.0.1) and the
// Playwright package installed somewhere; set PLAYWRIGHT to its index.mjs if it is not at the default below.
// Output: ~/Desktop/Claude_In_Progress/cad_monkey/render_check/monkey_*.png (test page), monkey_app_*.png (app).
import fs from 'node:fs';
import os from 'node:os';

const port = process.argv[ 2 ];
if ( ! port ) { console.error( 'usage: node test/monkey_shots.mjs <port> [page|app|bench|roam|ride]' ); process.exit( 2 ); }
const part = process.argv[ 3 ] || 'all';
const PW = process.env.PLAYWRIGHT || os.homedir() + '/.npm/_npx/9833c18b2d85bc59/node_modules/playwright/index.mjs';
const { chromium } = await import( PW );
const out = os.homedir() + '/Desktop/Claude_In_Progress/cad_monkey/render_check';
fs.mkdirSync( out, { recursive: true } );
const base = `http://127.0.0.1:${ port }`;
const errors = [];

const browser = await chromium.launch( { headless: true, args: [ '--enable-unsafe-webgpu', '--enable-features=Vulkan,WebGPU', '--use-angle=metal' ] } );
const open = async ( w = 1280, h = 800 ) => {

	const page = await browser.newPage( { viewport: { width: w, height: h } } );
	page.on( 'console', ( m ) => { if ( m.type() === 'error' ) errors.push( 'console: ' + m.text().slice( 0, 300 ) ); } );
	page.on( 'pageerror', ( e ) => errors.push( 'pageerror: ' + String( e ).slice( 0, 400 ) ) );
	return page;

};

// ---------------------------------------------------------------- the standalone test page

const SHOTS = [
	[ 'idle', 1.2, 'idle' ], [ 'walk', 2.0, 'walk' ], [ 'amble', 2.0, 'amble' ], [ 'gallop', 2.0, 'gallop' ], [ 'hop', 0.6, 'hop' ],
	[ 'flinch', 0.25, 'flinch' ], [ 'look', 1.4, 'look' ],
	[ 'climb', 0.35, 'climb_a' ], [ 'climb', 0.9, 'climb_b' ], [ 'grip', 0.6, 'grip_boost' ],
	[ 'flight', 0.2, 'release_a' ], [ 'flight', 0.9, 'release_tumble' ], [ 'flight', 3.2, 'canopy_hang' ], [ 'flight', 4.8, 'canopy_steer' ],
	[ 'flight', 6.1, 'landing' ], [ 'flight', 7.6, 'landing_draped' ], [ 'flight', 9.5, 'celebrate' ],
	[ 'furclose', 1.0, 'fur_closeup' ], [ 'furback', 1.0, 'fur_back' ],
];

async function testPage( doShots, doBench ) {

	const page = await open();
	await page.goto( `${ base }/test/monkey_tw.html` );
	await page.waitForFunction( () => document.querySelector( 'canvas' ).dataset.loaded === 'true' || document.body.dataset.error, null, { timeout: 180000 } );
	const err = await page.evaluate( () => document.body.dataset.error );
	if ( err ) { errors.push( 'boot: ' + err.slice( 0, 600 ) ); await page.close(); return; }
	const frames = ( n ) => page.evaluate( ( n ) => new Promise( ( r ) => { const f0 = window.__frames(); const c = () => window.__frames() - f0 >= n ? r() : requestAnimationFrame( c ); c(); } ), n );
	if ( doShots ) {

		for ( const [ name, sec, label ] of SHOTS ) {

			await page.evaluate( ( [ n, s ] ) => { window.__scene( n ); window.__advance( s ); window.__hold( true ); }, [ name, sec ] );
			await frames( 40 );
			const info = await page.evaluate( () => window.__info() );
			await page.screenshot( { path: `${ out }/monkey_${ label }.png` } );
			console.log( 'shot', label, JSON.stringify( info ) );
			await page.evaluate( () => window.__hold( false ) );

		}

	}

	if ( doBench ) {

		for ( const [ scene, tag ] of [ [ 'furclose', 'close-up' ], [ 'idle', 'mid range' ] ] ) {

			await page.evaluate( ( s ) => window.__scene( s ), scene );
			await frames( 30 );
			console.log( 'bench', tag, JSON.stringify( await page.evaluate( () => window.__bench( 120 ) ) ) );

		}

	}

	await page.close();

}

// ---------------------------------------------------------------- the real app

async function app() {

	const page = await open();
	await page.goto( `${ base }/` );
	const snap = async ( label ) => { await page.screenshot( { path: `${ out }/monkey_app_${ label }.png` } ); console.log( 'shot app', label, await page.evaluate( () => { const c = document.querySelector( '.field canvas' ); return c ? c.dataset.pose + ' ' + c.dataset.monkey : 'no canvas'; } ) ); };
	const pose = () => page.evaluate( () => ( document.querySelector( '.field canvas' ) || {} ).dataset?.pose || '' );
	const waitPose = async ( test, ms ) => { const t0 = Date.now(); while ( Date.now() - t0 < ms ) { const p = await pose(); if ( test( p ) ) return p; await page.waitForTimeout( 100 ); } return null; };
	const phase = () => page.evaluate( () => document.querySelector( '.field' )?.dataset.phase || '' );
	const hold = async ( ms ) => {

		const b = await page.locator( '[data-a="launch"]' ).boundingBox();
		await page.mouse.move( b.x + b.width / 2, b.y + b.height / 2 );
		await page.mouse.down();
		await page.waitForTimeout( ms );
		await page.mouse.up();

	};

	// his screen position from the engine camera ( the app exposes the field as window.__tw ), for centered crops
	const monkeyScreen = () => page.evaluate( () => {

		const tw = window.__tw;
		if ( ! tw || ! tw.monkey ) return null;
		const p = tw.monkey.root.position, v = tw.camera.matrixWorldInverse.elements, q = tw.camera.projectionMatrix.elements;
		const x = p.x, y = p.y + 0.22, z = p.z;
		const vx = v[ 0 ] * x + v[ 4 ] * y + v[ 8 ] * z + v[ 12 ], vy = v[ 1 ] * x + v[ 5 ] * y + v[ 9 ] * z + v[ 13 ], vz = v[ 2 ] * x + v[ 6 ] * y + v[ 10 ] * z + v[ 14 ], vw = v[ 3 ] * x + v[ 7 ] * y + v[ 11 ] * z + v[ 15 ];
		const cx = q[ 0 ] * vx + q[ 4 ] * vy + q[ 8 ] * vz + q[ 12 ] * vw, cy = q[ 1 ] * vx + q[ 5 ] * vy + q[ 9 ] * vz + q[ 13 ] * vw, cw = q[ 3 ] * vx + q[ 7 ] * vy + q[ 11 ] * vz + q[ 15 ] * vw;
		if ( cw <= 0 ) return null;
		const c = document.querySelector( '.field canvas' ).getBoundingClientRect();
		return { x: c.left + ( cx / cw * 0.5 + 0.5 ) * c.width, y: c.top + ( 0.5 - cy / cw * 0.5 ) * c.height };

	} );
	const monkeyZ = () => page.evaluate( () => { const m = ( document.querySelector( '.field canvas' ) || {} ).dataset?.monkey; return m ? parseFloat( m.split( ',' )[ 2 ] ) : NaN; } );
	const flightT = () => page.evaluate( () => { const m = /T\+([\d.]+)/.exec( document.querySelector( '#where' )?.textContent || '' ); return m ? parseFloat( m[ 1 ] ) : NaN; } );
	const waitT = async ( sec, ms = 60000 ) => { const t0 = Date.now(); while ( Date.now() - t0 < ms ) { const t = await flightT(); if ( t >= sec ) return t; await page.waitForTimeout( 30 ); } return null; };
	const crop = async ( label, w = 480, h = 320 ) => {

		const m = await monkeyScreen();
		const vp = page.viewportSize();
		const x = m ? Math.max( 0, Math.min( vp.width - w, m.x - w / 2 ) ) : ( vp.width - w ) / 2, y = m ? Math.max( 0, Math.min( vp.height - h, m.y - h / 2 ) ) : ( vp.height - h ) / 2;
		await page.screenshot( { path: `${ out }/monkey_app_${ label }.png`, clip: { x, y, width: w, height: h } } );
		console.log( 'shot app', label, m ? `centered on ${ m.x.toFixed( 0 ) },${ m.y.toFixed( 0 ) }` : 'no projection, centered on the frame' );

	};

	await page.click( '[data-a="sample"]' );
	await page.click( '[data-a="field"]' );
	await page.waitForSelector( 'canvas[data-ready]', { timeout: 180000 } );
	await page.waitForTimeout( 2500 );
	await snap( 'idle' );
	await crop( 'closeup' );
	await page.waitForTimeout( 2500 ); // idle for more than 2 s: he sits
	await crop( 'sitting' );

	await hold( 3200 );
	await page.waitForTimeout( 1200 );
	await snap( 'watching' );
	const chase = await waitPose( ( p ) => [ 'walk', 'amble', 'gallop' ].includes( p ), 90000 );
	console.log( 'chase pose', chase );
	await page.waitForTimeout( 600 );
	await snap( 'chase' );
	for ( let i = 0; i < 400 && ( await phase() ) !== 'landed'; i ++ ) await page.waitForTimeout( 250 );

	// ride
	await page.click( '[data-a="reset"]' );
	await page.waitForTimeout( 800 );
	await page.locator( 'input[data-k="ride"]' ).check( { force: true } );
	await page.click( '[data-a="camera"]' );
	await page.click( '[data-a="cam|4"]' ); // Chase, framed on the rocket where he clings
	await page.mouse.move( 640, 400 );
	await page.mouse.wheel( 0, - 700 );
	await page.waitForTimeout( 300 );
	await hold( 3200 );
	const grip = await waitPose( ( p ) => p === 'grip', 15000 );
	console.log( 'grip pose seen', grip );
	await waitT( 0.5 ); await snap( 'boost_t0_5' );
	await waitT( 1.5 ); await snap( 'boost_t1_5' );
	const rel = await waitPose( ( p ) => p === 'steer', 120000 );
	console.log( 'release pose', rel );
	await snap( 'release' );
	await page.waitForTimeout( 3000 );
	await snap( 'canopy' );
	// touchdown: only once he is under 0.3 m ( the pose alone can fire much higher up )
	for ( let i = 0; i < 2400; i ++ ) { const z = await monkeyZ(); if ( z < 0.3 ) break; await page.waitForTimeout( 50 ); }
	console.log( 'landing height', await monkeyZ() );
	await snap( 'landing' );
	await page.waitForTimeout( 1700 );
	await snap( 'landing_draped' );
	await page.waitForTimeout( 1500 );
	await snap( 'celebrate' );
	await page.close();

}

// ---------------------------------------------------------------- roaming life and the call-back

// the field helper writes position and activity into canvas.dataset.monkey ( "x,y,z,activity" )
async function bootField() {

	const page = await open();
	await page.goto( `${ base }/` );
	await page.click( '[data-a="sample"]' );
	await page.click( '[data-a="field"]' );
	await page.waitForSelector( 'canvas[data-ready]', { timeout: 180000 } );
	await page.waitForTimeout( 2500 );
	const info = () => page.evaluate( () => { const c = document.querySelector( '.field canvas' ); return c && c.dataset.monkey ? c.dataset.monkey : ''; } );
	const screen = () => page.evaluate( () => {

		const tw = window.__tw;
		if ( ! tw || ! tw.monkey ) return null;
		const p = tw.monkey.root.position, v = tw.camera.matrixWorldInverse.elements, q = tw.camera.projectionMatrix.elements;
		const x = p.x, y = p.y + 0.3, z = p.z;
		const vx = v[ 0 ] * x + v[ 4 ] * y + v[ 8 ] * z + v[ 12 ], vy = v[ 1 ] * x + v[ 5 ] * y + v[ 9 ] * z + v[ 13 ], vz = v[ 2 ] * x + v[ 6 ] * y + v[ 10 ] * z + v[ 14 ], vw = v[ 3 ] * x + v[ 7 ] * y + v[ 11 ] * z + v[ 15 ];
		const cx = q[ 0 ] * vx + q[ 4 ] * vy + q[ 8 ] * vz + q[ 12 ] * vw, cy = q[ 1 ] * vx + q[ 5 ] * vy + q[ 9 ] * vz + q[ 13 ] * vw, cw = q[ 3 ] * vx + q[ 7 ] * vy + q[ 11 ] * vz + q[ 15 ] * vw;
		if ( cw <= 0 ) return null;
		const c = document.querySelector( '.field canvas' ).getBoundingClientRect();
		return { x: c.left + ( cx / cw * 0.5 + 0.5 ) * c.width, y: c.top + ( 0.5 - cy / cw * 0.5 ) * c.height };

	} );
	// a crop centered on him, labeled with the activity name
	const shot = async ( label, w = 640, h = 420 ) => {

		const m = await screen(), vp = page.viewportSize(), txt = await info();
		const x = m ? Math.max( 0, Math.min( vp.width - w, m.x - w / 2 ) ) : ( vp.width - w ) / 2, y = m ? Math.max( 0, Math.min( vp.height - h, m.y - h / 2 ) ) : ( vp.height - h ) / 2;
		const act = ( txt.split( ',' )[ 3 ] || 'unknown' ).replace( /[^a-z0-9_-]+/gi, '_' );
		await page.screenshot( { path: `${ out }/monkey_${ label }_${ act }.png`, clip: { x, y, width: w, height: h } } );
		console.log( 'shot', label, act, txt );
		return txt;

	};
	return { page, info, shot, screen };

}

// three minutes of him left alone, one picture every 20 s
async function roam() {

	const { page, shot } = await bootField();
	for ( let i = 0; i <= 9; i ++ ) {

		await shot( `roam_${ String( i * 20 ).padStart( 3, '0' ) }s` );
		await page.waitForTimeout( 20000 );

	}

	await page.close();

}

// Monkey ride on: he calls back, fetches the helmet, wears it, climbs on; launch; landing: helmet carried back and set down
async function ride() {

	const { page, shot } = await bootField();
	const hold = async ( ms ) => {

		const b = await page.locator( '[data-a="launch"]' ).boundingBox();
		await page.mouse.move( b.x + b.width / 2, b.y + b.height / 2 );
		await page.mouse.down();
		await page.waitForTimeout( ms );
		await page.mouse.up();

	};
	await shot( 'ride_0_helmet_on_ground' );
	await page.locator( 'input[data-k="ride"]' ).check( { force: true } );
	for ( let i = 1; i <= 14; i ++ ) { await page.waitForTimeout( 700 ); await shot( `ride_call_${ String( i ).padStart( 2, '0' ) }` ); }
	await hold( 3500 ); // the launch needs a 3 s hold; if he is still on his way the countdown waits for him to board
	console.log( 'status', await page.evaluate( () => ( document.querySelector( '#statusName' ) || {} ).textContent ) );
	for ( let i = 1; i <= 8; i ++ ) { await page.waitForTimeout( 800 ); await shot( `ride_up_${ i }` ); }
	for ( let i = 0; i < 400 && ( await page.evaluate( () => document.querySelector( '.field' )?.dataset.phase || '' ) ) !== 'landed'; i ++ ) await page.waitForTimeout( 250 );
	for ( let i = 1; i <= 12; i ++ ) { await page.waitForTimeout( 900 ); await shot( `ride_after_${ String( i ).padStart( 2, '0' ) }` ); }
	await page.close();

}

try {

	if ( part === 'roam' ) await roam();
	if ( part === 'ride' ) await ride();
	if ( part === 'all' || part === 'page' ) await testPage( true, part === 'all' );
	if ( part === 'bench' ) await testPage( false, true );
	if ( part === 'all' || part === 'app' ) await app();

} catch ( e ) {

	errors.push( 'script: ' + String( e && e.stack || e ).slice( 0, 600 ) );

}

console.log( errors.length ? 'ERRORS:\n' + errors.join( '\n' ) : 'no page errors' );
await browser.close();
process.exit( errors.length ? 1 : 0 );
