// Reload-resume checks: reload the page in each state and compare what comes back.
//
//   node test/resume_shots.mjs <port>
//
// Needs the built app served on that port (npm run build, then npx vite preview --port <port> --strictPort --host 127.0.0.1)
// and the Playwright package; set PLAYWRIGHT to its index.mjs if it is not at the default below.
// Output: ~/Desktop/Claude_In_Progress/cad_monkey/render_check/resume_<case>_before.png and _after.png
import fs from 'node:fs';
import os from 'node:os';

const port = process.argv[ 2 ];
if ( ! port ) { console.error( 'usage: node test/resume_shots.mjs <port>' ); process.exit( 2 ); }
const PW = process.env.PLAYWRIGHT || os.homedir() + '/.npm/_npx/9833c18b2d85bc59/node_modules/playwright/index.mjs';
const { chromium } = await import( PW );
const out = os.homedir() + '/Desktop/Claude_In_Progress/cad_monkey/render_check';
fs.mkdirSync( out, { recursive: true } );
const base = `http://127.0.0.1:${ port }/`;
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
const errors = [];
const results = [];

const browser = await chromium.launch( { headless: true, args: [ '--enable-unsafe-webgpu', '--enable-features=Vulkan,WebGPU', '--use-angle=metal' ] } );

async function fresh( phone ) {

	const context = await browser.newContext( phone ? { viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : { viewport: { width: 1280, height: 800 } } );
	const page = await context.newPage();
	page.on( 'pageerror', ( e ) => errors.push( 'pageerror: ' + String( e.message ).slice( 0, 300 ) ) );
	await page.goto( base );
	await page.evaluate( () => { localStorage.clear(); } );
	await page.reload();
	return { context, page };

}

async function toField( page ) {

	await page.click( '[data-a="sample"]' );
	await page.click( '[data-a="field"]' );
	await page.waitForSelector( 'canvas[data-ready]', { timeout: 120000 } );
	await wait( 800 );

}

async function mode( page, i ) {

	await page.click( '[data-a="camera"]' );
	await page.click( `[data-a="cam|${ i }"]` );
	await wait( 500 );

}

const read = ( page ) => page.evaluate( () => {

	const c = document.querySelector( 'canvas' );
	if ( ! c ) return null;
	const nums = ( s ) => ( s || '' ).split( ',' ).map( Number );
	return { page: document.body.dataset.page, phase: document.querySelector( '.field' )?.dataset.phase, camera: c.dataset.camera, possessed: c.dataset.possessed, view: nums( c.dataset.view ), look: nums( c.dataset.look ), pet: nums( c.dataset.pet ), pad: c.dataset.pad };

} );

async function reloadToField( page ) {

	await wait( 1300 ); // past the one second save, so the reload path is the pagehide write plus the interval
	await page.reload();
	await page.waitForSelector( 'canvas[data-ready]', { timeout: 120000 } );
	await wait( 1200 );

}

const dist = ( a, b ) => Math.hypot( ...a.map( ( v, i ) => v - b[ i ] ) );

async function fieldCase( name, { phone = false, cam, drive, pet = false } ) {

	const { context, page } = await fresh( phone );
	await toField( page );
	await mode( page, cam );
	await drive( page );
	await wait( 1200 );
	const before = await read( page );
	await page.screenshot( { path: `${ out }/resume_${ name }_before.png` } );
	await reloadToField( page );
	const after = await read( page );
	await page.screenshot( { path: `${ out }/resume_${ name }_after.png` } );
	const ok = [];
	const check = ( label, pass, detail ) => ok.push( { label, pass, detail } );
	check( 'page is the field', after?.page === 'field', after?.page );
	check( 'same camera', after?.camera === before.camera, `${ before.camera } -> ${ after?.camera }` );
	if ( after ) {

		const dv = dist( before.view, after.view ), dy = Math.abs( before.look[ 0 ] - after.look[ 0 ] ), dp = Math.abs( before.look[ 1 ] - after.look[ 1 ] );
		check( 'eye within 0.01 m', dv <= 0.01, dv.toFixed( 4 ) + ' m' );
		check( 'yaw within 1e-4', dy <= 1e-4, dy.toExponential( 2 ) );
		check( 'pitch within 1e-4', dp <= 1e-4, dp.toExponential( 2 ) );
		if ( pet ) {

			const dm = dist( before.pet, after.pet );
			check( 'he had moved from the start', Math.hypot( before.pet[ 0 ] + 6, before.pet[ 1 ] + 8 ) > 1, before.pet.join( ',' ) );
			check( 'possessed again', after.possessed === 'true', after.possessed );
			check( 'monkey within 0.05 m', dm <= 0.05, dm.toFixed( 4 ) + ' m' );

		}

	}

	results.push( { name, checks: ok } );
	await context.close();

}

const free = async ( page ) => {

	await page.keyboard.down( 'w' ); await wait( 900 ); await page.keyboard.up( 'w' );
	await page.keyboard.down( 'Space' ); await wait( 500 ); await page.keyboard.up( 'Space' );
	for ( let i = 0; i < 5; i ++ ) await page.keyboard.press( 'ArrowRight' );
	for ( let i = 0; i < 3; i ++ ) await page.keyboard.press( 'ArrowUp' );

};

await fieldCase( 'free', { cam: 1, drive: free } );
await fieldCase( 'monkey_third', {
	cam: 3, pet: true, drive: async ( page ) => {

		await page.keyboard.down( 'Shift' ); await page.keyboard.down( 'w' ); await wait( 1200 ); await page.keyboard.up( 'w' ); await page.keyboard.up( 'Shift' );
		for ( let i = 0; i < 4; i ++ ) await page.keyboard.press( 'ArrowLeft' );
		await wait( 2000 ); // past the 1.2 s look pause and settled

	},
} );
await fieldCase( 'ground', { cam: 0, drive: async ( page ) => { for ( let i = 0; i < 3; i ++ ) await page.keyboard.press( 'ArrowLeft' ); await page.keyboard.press( 'ArrowUp' ); } } );
await fieldCase( 'free_phone375', { phone: true, cam: 1, drive: free } );

// the hangar stays the hangar, with the same rocket
{

	const { context, page } = await fresh( false );
	await page.click( '[data-a="sample"]' );
	await page.waitForSelector( '.workshop', { timeout: 120000 } );
	const name = await page.textContent( '.workshop h2' );
	await page.screenshot( { path: `${ out }/resume_hangar_before.png` } );
	await wait( 1300 );
	await page.reload();
	await page.waitForSelector( '.workshop', { timeout: 120000 } );
	await wait( 600 );
	const after = await page.textContent( '.workshop h2' );
	await page.screenshot( { path: `${ out }/resume_hangar_after.png` } );
	results.push( { name: 'hangar', checks: [ { label: 'still the hangar', pass: await page.evaluate( () => document.body.dataset.page ) === 'hangar', detail: '' }, { label: 'same rocket', pass: name === after, detail: `${ name } -> ${ after }` } ] } );
	// back to the start clears the field part: reload lands on home
	await page.click( '[data-a="home"]' );
	await wait( 1300 );
	await page.reload();
	await page.waitForSelector( '.start', { timeout: 30000 } );
	results.push( { name: 'home_after_leaving', checks: [ { label: 'home stays home', pass: true, detail: '' } ] } );
	await context.close();

}

// reload in the middle of a flight: back at the pad, ready to launch, camera kept
{

	const { context, page } = await fresh( false );
	await toField( page );
	await mode( page, 4 );
	const box = await ( await page.$( '.fire' ) ).boundingBox();
	await page.mouse.move( box.x + box.width / 2, box.y + box.height / 2 );
	await page.mouse.down();
	await wait( 3600 );
	await page.mouse.up();
	await wait( 1500 );
	const before = await read( page );
	await page.screenshot( { path: `${ out }/resume_flight_before.png` } );
	await reloadToField( page );
	const after = await read( page );
	await page.screenshot( { path: `${ out }/resume_flight_after.png` } );
	results.push( {
		name: 'flight', checks: [
			{ label: 'was flying', pass: before.phase === 'flight' || before.phase === 'landed', detail: before.phase },
			{ label: 'field page', pass: after?.page === 'field', detail: after?.page },
			{ label: 'back at the pad, ready', pass: after?.phase === 'safe', detail: after?.phase },
			{ label: 'same camera', pass: after?.camera === before.camera, detail: `${ before.camera } -> ${ after?.camera }` },
		],
	} );
	await context.close();

}

// a dropped file: a small rocket as a binary STL, loaded through the real file input, then reloaded
function rocketStl() {

	const tris = [];
	const seg = 360, R = 12, L = 200, N = 60;
	const P = ( x, y, z ) => [ x, y, z ];
	const ring = ( r, z, i ) => P( r * Math.cos( 2 * Math.PI * i / seg ), r * Math.sin( 2 * Math.PI * i / seg ), z );
	for ( let i = 0; i < seg; i ++ ) {

		const a = ring( R, 0, i ), b = ring( R, 0, i + 1 ), c = ring( R, L, i ), d = ring( R, L, i + 1 );
		tris.push( [ a, b, c ], [ b, d, c ], [ P( 0, 0, 0 ), b, a ], [ P( 0, 0, L ), c, d ] );
		// cone nose, split from the body by a small gap
		const e = ring( R, L + 4, i ), f = ring( R, L + 4, i + 1 );
		tris.push( [ e, f, P( 0, 0, L + 4 + N ) ], [ P( 0, 0, L + 4 ), f, e ] );

	}

	for ( let k = 0; k < 3; k ++ ) {

		const a = 2 * Math.PI * k / 3, ca = Math.cos( a ), sa = Math.sin( a ), nx = - sa, ny = ca;
		const v = ( r, t, z ) => P( ca * r + nx * t, sa * r + ny * t, z );
		const pts = [ v( R + 1, - 1, 0 ), v( R + 1, 1, 0 ), v( R + 1, 1, 60 ), v( R + 1, - 1, 60 ), v( R + 28, - 1, 0 ), v( R + 28, 1, 0 ), v( R + 28, 1, 20 ), v( R + 28, - 1, 20 ) ];
		for ( const q of [ [ 0, 1, 2, 3 ], [ 4, 7, 6, 5 ], [ 0, 4, 5, 1 ], [ 3, 2, 6, 7 ], [ 0, 3, 7, 4 ], [ 1, 5, 6, 2 ] ] ) tris.push( [ pts[ q[ 0 ] ], pts[ q[ 1 ] ], pts[ q[ 2 ] ] ], [ pts[ q[ 0 ] ], pts[ q[ 2 ] ], pts[ q[ 3 ] ] ] );

	}

	const buf = Buffer.alloc( 84 + tris.length * 50 );
	buf.write( 'resume test rocket', 0 );
	buf.writeUInt32LE( tris.length, 80 );
	tris.forEach( ( t, i ) => {

		const o = 84 + i * 50;
		t.flat().forEach( ( v, j ) => buf.writeFloatLE( v, o + 12 + j * 4 ) );

	} );
	return { buf, count: tris.length };

}

const hangarFacts = ( page ) => page.evaluate( () => {

	const rec = JSON.parse( localStorage.getItem( 'cm:resume:v1' ) || 'null' );
	return { name: document.querySelector( '.workshop h2' )?.textContent, parts: document.querySelectorAll( '[data-a^="part|"]' ).length, hash: rec?.model?.hash, kind: rec?.model?.kind, page: document.body.dataset.page };

} );

const stlPath = os.tmpdir() + '/cm_resume_rocket.stl';
try {

	const { buf, count } = rocketStl();
	fs.writeFileSync( stlPath, buf );
	console.log( `dropped file: ${ count } triangles, ${ buf.length } bytes` );
	const { context, page } = await fresh( false );
	await page.setInputFiles( '#files', stlPath );
	await page.waitForSelector( '.workshop', { timeout: 120000 } );
	await wait( 1500 );
	const first = await hangarFacts( page );
	console.log( 'loaded:', JSON.stringify( first ) );
	await page.screenshot( { path: `${ out }/resume_file_hangar_before.png` } );

	// reload in the hangar
	await page.reload();
	await page.waitForSelector( '.workshop', { timeout: 120000 } );
	await wait( 1500 );
	const h2 = await hangarFacts( page );
	await page.screenshot( { path: `${ out }/resume_file_hangar_after.png` } );
	results.push( { name: 'file_hangar', checks: [
		{ label: 'was a file model', pass: first.kind === 'file' && ! ! first.hash, detail: first.kind },
		{ label: 'still the hangar', pass: h2.page === 'hangar', detail: h2.page },
		{ label: 'same hash', pass: h2.hash === first.hash, detail: `${ String( first.hash ).slice( 0, 12 ) } -> ${ String( h2.hash ).slice( 0, 12 ) }` },
		{ label: 'same name', pass: h2.name === first.name, detail: `${ first.name } -> ${ h2.name }` },
		{ label: 'same part count', pass: h2.parts === first.parts && first.parts > 0, detail: `${ first.parts } -> ${ h2.parts }` },
	] } );

	// field, move the camera, reload
	await toField( page );
	await mode( page, 1 );
	await free( page );
	await wait( 1200 );
	const before = await read( page );
	await page.screenshot( { path: `${ out }/resume_file_field_before.png` } );
	await reloadToField( page );
	const after = await read( page );
	await page.screenshot( { path: `${ out }/resume_file_field_after.png` } );
	await page.click( '[data-a="back"]' );
	await page.waitForSelector( '.workshop', { timeout: 30000 } );
	await wait( 1500 );
	const h3 = await hangarFacts( page );
	const dv = dist( before.view, after.view ), dy = Math.abs( before.look[ 0 ] - after.look[ 0 ] ), dp = Math.abs( before.look[ 1 ] - after.look[ 1 ] );
	results.push( { name: 'file_field', checks: [
		{ label: 'page is the field', pass: after?.page === 'field', detail: after?.page },
		{ label: 'same camera', pass: after?.camera === before.camera, detail: `${ before.camera } -> ${ after?.camera }` },
		{ label: 'eye within 0.01 m', pass: dv <= 0.01, detail: dv.toFixed( 4 ) + ' m' },
		{ label: 'yaw within 1e-4', pass: dy <= 1e-4, detail: dy.toExponential( 2 ) },
		{ label: 'pitch within 1e-4', pass: dp <= 1e-4, detail: dp.toExponential( 2 ) },
		{ label: 'same hash', pass: h3.hash === first.hash, detail: `${ String( first.hash ).slice( 0, 12 ) } -> ${ String( h3.hash ).slice( 0, 12 ) }` },
		{ label: 'same name', pass: h3.name === first.name, detail: `${ first.name } -> ${ h3.name }` },
		{ label: 'same part count', pass: h3.parts === first.parts, detail: `${ first.parts } -> ${ h3.parts }` },
	] } );

	// leave no state behind
	await page.evaluate( async ( hash ) => {

		localStorage.removeItem( 'cm:resume:v1' ); if ( hash ) localStorage.removeItem( 'cm4:' + hash );
		await new Promise( ( resolve ) => { const q = indexedDB.deleteDatabase( 'cm-resume' ); q.onsuccess = q.onerror = q.onblocked = resolve; } );

	}, first.hash );
	await context.close();

} catch ( e ) {

	results.push( { name: 'file_resume', checks: [ { label: 'ran to the end', pass: false, detail: String( e.message ).slice( 0, 300 ) } ] } );

} finally {

	fs.rmSync( stlPath, { force: true } );

}

let failed = 0;
for ( const r of results ) {

	console.log( r.name );
	for ( const c of r.checks ) { console.log( `  ${ c.pass ? 'PASS' : 'FAIL' } ${ c.label } ${ c.detail }` ); if ( ! c.pass ) failed ++; }

}

console.log( 'page errors:', errors.length ? '\n  ' + [ ...new Set( errors ) ].join( '\n  ' ) : 'none' );
console.log( failed ? `${ failed } checks failed` : 'all checks passed' );
await browser.close();
process.exit( failed ? 1 : 0 );
