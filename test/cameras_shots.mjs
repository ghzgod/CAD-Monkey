// Screenshots of the launch field camera modes and play-as-monkey, on desktop and on touch devices.
//
//   node test/cameras_shots.mjs <port> [desktop|touch]
//
// Needs a Vite server already running on that port (npx vite --port <port> --strictPort --host 127.0.0.1) and the
// Playwright package; set PLAYWRIGHT to its index.mjs if it is not at the default below.
// Output: ~/Desktop/Claude_In_Progress/cad_monkey/render_check/cam_*.png
//   desktop: cam_<mode>.png and cam_play_*.png
//   touch:   cam_<device>_<orientation>_<mode>.png, cam_<device>_<orientation>_menu.png, cam_<device>_<orientation>_stick.png
import fs from 'node:fs';
import os from 'node:os';

const port = process.argv[ 2 ];
if ( ! port ) { console.error( 'usage: node test/cameras_shots.mjs <port> [desktop|touch]' ); process.exit( 2 ); }
const part = process.argv[ 3 ] || 'all';
const PW = process.env.PLAYWRIGHT || os.homedir() + '/.npm/_npx/9833c18b2d85bc59/node_modules/playwright/index.mjs';
const { chromium } = await import( PW );
const out = os.homedir() + '/Desktop/Claude_In_Progress/cad_monkey/render_check';
fs.mkdirSync( out, { recursive: true } );
const base = `http://127.0.0.1:${ port }`;
const errors = [];
const modes = [ 'Ground', 'Free', 'Monkey first person', 'Monkey third person', 'Chase', 'Onboard' ];
const slug = ( m ) => m.toLowerCase().replace( / /g, '_' );
const wait = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );

const browser = await chromium.launch( { headless: true, args: [ '--enable-unsafe-webgpu', '--enable-features=Vulkan,WebGPU', '--use-angle=metal' ] } );

async function openField( context, w, h ) {

	const page = await context.newPage();
	page.on( 'pageerror', ( e ) => errors.push( `pageerror (${ w }x${ h }): ` + String( e.message ).slice( 0, 300 ) ) );
	page.on( 'console', ( m ) => { if ( m.type() === 'error' ) errors.push( `console (${ w }x${ h }): ` + m.text().slice( 0, 300 ) ); } );
	await page.goto( base + '/' );
	await page.click( '[data-a="sample"]' );
	await page.click( '[data-a="field"]' );
	await page.waitForSelector( 'canvas[data-ready]', { timeout: 120000 } );
	await wait( 600 );
	return page;

}

// tap with a short timeout; when something blocks it, say what, and click it from the page instead so the run goes on
async function press( page, sel ) {

	const dialog = await page.evaluate( () => { const d = document.querySelector( 'dialog[open]' ); return d ? d.textContent.trim().slice( 0, 200 ) : ''; } );
	if ( dialog ) {

		console.log( `BLOCKED by open dialog before ${ sel }: ${ dialog }` );
		await page.evaluate( () => document.querySelector( 'dialog[open]' ).close() );

	}

	try { await page.tap( sel, { timeout: 4000 } ); } catch ( e ) {

		const why = await page.evaluate( ( q ) => {

			const el = document.querySelector( q );
			if ( ! el ) return 'not in the DOM';
			const r = el.getBoundingClientRect(), top = document.elementFromPoint( r.left + r.width / 2, r.top + r.height / 2 );
			return `box ${ [ r.left, r.top, r.width, r.height ].map( Math.round ) } topmost ${ top ? top.tagName.toLowerCase() + '.' + top.className : 'none' } display ${ getComputedStyle( el ).display }`;

		}, sel );
		console.log( `TAP FAILED ${ sel }: ${ why }` );
		await page.evaluate( ( q ) => document.querySelector( q )?.click(), sel );

	}

}

const dataset = ( page ) => page.evaluate( () => ( { ...document.querySelector( 'canvas' ).dataset } ) );

async function chooseMode( page, i ) {

	await page.click( '[data-a="camera"]' );
	await page.click( `[data-a="cam|${ i }"]` );
	await wait( 500 );

}

// every pair of visible controls that overlap, and every control that leaves the viewport
async function audit( page, tag ) {

	const found = await page.evaluate( () => {

		const sel = [ 'header', 'footer', '.fieldTop button', '.camMenu', '.camMenu button', '.console .controller', '.telemetry', '.petUi button', '.walkUi > *', '.weather .hardware', '.sizePanel .hardware', '.countdown:not(:empty)' ];
		const items = [];
		for ( const el of document.querySelectorAll( sel.join( ',' ) ) ) {

			const cs = getComputedStyle( el ), r = el.getBoundingClientRect();
			if ( cs.display === 'none' || cs.visibility === 'hidden' || r.width < 1 || r.height < 1 ) continue;
			items.push( { el, r, name: el.tagName.toLowerCase() + ( el.className && typeof el.className === 'string' ? '.' + el.className.trim().split( /\s+/ ).join( '.' ) : '' ) + ( el.dataset.a ? '[' + el.dataset.a + ']' : '' ) } );

		}

		const rows = [], W = innerWidth, H = innerHeight;
		for ( const a of items ) {

			if ( a.r.left < -0.5 || a.r.top < -0.5 || a.r.right > W + 0.5 || a.r.bottom > H + 0.5 ) rows.push( `OFFSCREEN ${ a.name } ${ [ a.r.left, a.r.top, a.r.right, a.r.bottom ].map( Math.round ) }` );

		}

		for ( let i = 0; i < items.length; i ++ ) for ( let j = i + 1; j < items.length; j ++ ) {

			const a = items[ i ], b = items[ j ];
			if ( a.el.contains( b.el ) || b.el.contains( a.el ) ) continue;
			const w = Math.min( a.r.right, b.r.right ) - Math.max( a.r.left, b.r.left ), h = Math.min( a.r.bottom, b.r.bottom ) - Math.max( a.r.top, b.r.top );
			if ( w > 1 && h > 1 ) rows.push( `OVERLAP ${ a.name } x ${ b.name } ${ Math.round( w ) }x${ Math.round( h ) }` );

		}

		const small = items.filter( ( a ) => a.el.matches( '.fieldTop button, .petUi button, .camMenu button' ) && ( a.r.width < 43.5 || a.r.height < 43.5 ) ).map( ( a ) => `SMALL ${ a.name } ${ Math.round( a.r.width ) }x${ Math.round( a.r.height ) }` );
		return rows.concat( small );

	} );
	console.log( `audit ${ tag }: ${ found.length ? '\n  ' + found.join( '\n  ' ) : 'clean' }` );

}

async function desktop() {

	const context = await browser.newContext( { viewport: { width: 1280, height: 800 } } );
	const page = await openField( context, 1280, 800 );
	const shot = ( name ) => page.screenshot( { path: `${ out }/cam_${ name }.png` } );

	// every mode through the menu, and the menu itself
	await page.click( '[data-a="camera"]' );
	await shot( 'menu' );
	await page.keyboard.press( 'ArrowDown' );
	await page.keyboard.press( 'Escape' );
	console.log( 'menu closed by Escape:', ! ( await page.$( '.camMenu' ) ) );
	for ( let i = 0; i < modes.length; i ++ ) {

		await chooseMode( page, i );
		if ( i === 1 ) {

			await page.keyboard.down( 'w' ); await page.keyboard.down( 'Shift' ); await wait( 900 );
			await page.keyboard.up( 'w' ); await page.keyboard.up( 'Shift' );
			await page.keyboard.down( 'Space' ); await wait( 1200 ); await page.keyboard.up( 'Space' );

		}

		await shot( slug( modes[ i ] ) );
		console.log( modes[ i ], JSON.stringify( await dataset( page ) ) );

	}

	// C cycles
	for ( let i = 0; i < 6; i ++ ) await page.keyboard.press( 'c' );
	await wait( 300 );
	console.log( 'after six C presses:', ( await dataset( page ) ).camera );

	// play as the monkey: third person, then first person
	await chooseMode( page, 3 ); // choosing a monkey view possesses him
	await wait( 400 );
	console.log( 'possessed:', ( await dataset( page ) ).possessed );
	await shot( 'play_third_start' );
	await page.keyboard.down( 'Shift' ); await page.keyboard.down( 'w' ); await wait( 1500 );
	await shot( 'play_third_run' );
	await page.keyboard.up( 'w' ); await page.keyboard.up( 'Shift' );
	await page.keyboard.down( 'Space' ); await wait( 250 ); await shot( 'play_third_jump' ); await page.keyboard.up( 'Space' );
	await wait( 600 );

	// grab a tree and climb: face the nearest fir and hold W with F held
	await page.keyboard.down( 'f' ); await page.keyboard.down( 'w' ); await wait( 2500 );
	await shot( 'play_third_grab' );
	await page.keyboard.up( 'w' ); await page.keyboard.up( 'f' );

	// walk to the helmet and interact
	await page.keyboard.down( 'a' ); await wait( 600 ); await page.keyboard.up( 'a' );
	await page.keyboard.down( 'w' ); await wait( 1800 ); await page.keyboard.up( 'w' );
	await page.keyboard.press( 'e' ); await wait( 600 );
	await shot( 'play_third_interact' );

	await chooseMode( page, 2 );
	await wait( 400 );
	await shot( 'play_first' );
	await page.keyboard.down( 'w' ); await wait( 1200 );
	await shot( 'play_first_moving' );
	await page.keyboard.up( 'w' );
	console.log( 'first person:', JSON.stringify( await dataset( page ) ) );
	console.log( 'footer hint:', await page.textContent( '.footHint' ) );

	// any other camera hands him back
	await chooseMode( page, 0 );
	await wait( 300 );
	console.log( 'after leaving the monkey views:', ( await dataset( page ) ).possessed );
	await audit( page, 'desktop 1280x800' );
	await context.close();

}

// a touch drag through CDP, since page.touchscreen only taps
async function touchDrag( page, from, to, hold ) {

	const cdp = await page.context().newCDPSession( page );
	const pt = ( x, y ) => [ { x, y, id: 1 } ];
	await cdp.send( 'Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt( ...from ) } );
	for ( let i = 1; i <= 8; i ++ ) {

		await cdp.send( 'Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt( from[ 0 ] + ( to[ 0 ] - from[ 0 ] ) * i / 8, from[ 1 ] + ( to[ 1 ] - from[ 1 ] ) * i / 8 ) } );
		await wait( 30 );

	}

	await wait( hold );
	return async () => { await cdp.send( 'Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] } ); await cdp.detach(); };

}

async function touch() {

	const devices = [ [ 'phone375', 375, 667 ], [ 'phone390', 390, 844 ], [ 'tablet768', 768, 1024 ], [ 'tablet1024', 1024, 1366 ] ];
	for ( const [ name, w0, h0 ] of devices ) for ( const orientation of [ 'portrait', 'landscape' ] ) {

		const w = orientation === 'portrait' ? w0 : h0, h = orientation === 'portrait' ? h0 : w0;
		const context = await browser.newContext( { viewport: { width: w, height: h }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } );
		const page = await openField( context, w, h );
		const tag = `${ name }_${ orientation }`;
		const shot = ( n ) => page.screenshot( { path: `${ out }/cam_${ tag }_${ n }.png` } );

		await press( page, '[data-a="camera"]' );
		await wait( 200 );
		await shot( 'menu' );
		await audit( page, `${ tag } menu open` );
		await page.keyboard.press( 'Escape' );
		await wait( 200 );

		for ( let i = 0; i < modes.length; i ++ ) {

			await press( page, '[data-a="camera"]' );
			await press( page, `[data-a="cam|${ i }"]` );
			await wait( 600 );
			await shot( slug( modes[ i ] ) );
			await audit( page, `${ tag } ${ modes[ i ] }` );

		}

		// Free: thumbstick forward, then look with the right half
		await press( page, '[data-a="camera"]' ); await press( page, '[data-a="cam|1"]' ); await wait( 400 );
		let end = await touchDrag( page, [ w * 0.2, h * 0.62 ], [ w * 0.2, h * 0.62 - 50 ], 700 );
		await shot( 'free_stick' ); await audit( page, `${ tag } free stick held` ); await end();

		// Monkey, possessed: stick, jump tap, grab hold
		await press( page, '[data-a="camera"]' ); await press( page, '[data-a="cam|3"]' ); await wait( 400 );
		console.log( tag, 'possessed:', ( await dataset( page ) ).possessed, 'touch class:', await page.evaluate( () => document.querySelector( '.field' ).className ) );
		end = await touchDrag( page, [ w * 0.22, h * 0.6 ], [ w * 0.22 + 40, h * 0.6 - 40 ], 900 );
		await shot( 'stick' ); await audit( page, `${ tag } possessed stick held` ); await end();
		const jump = await page.$( '.petUi [data-a="step|jump"]' );
		if ( jump ) { await press( page, '.petUi [data-a="step|jump"]' ); await wait( 250 ); await shot( 'jump' ); } else console.log( tag, 'no jump button; petUi html:', await page.evaluate( () => document.querySelector( '.petUi' ).innerHTML.slice( 0, 120 ) ) );
		await press( page, '[data-a="camera"]' ); await press( page, '[data-a="cam|2"]' ); await wait( 400 );
		await shot( 'possessed_eyes' ); await audit( page, `${ tag } possessed eyes` );

		// rotate mid-session: swap the viewport and check the canvas still fills the screen
		await page.setViewportSize( { width: h, height: w } ); await wait( 800 );
		const box = await page.evaluate( () => { const c = document.querySelector( 'canvas' ), r = c.getBoundingClientRect(); return [ Math.round( r.width ), Math.round( r.height ), c.width, c.height ]; } );
		await shot( 'rotated' );
		console.log( tag, 'after rotation canvas css/backing:', box.join( ' ' ), 'dataset:', JSON.stringify( await dataset( page ) ) );
		await audit( page, `${ tag } rotated` );
		await context.close();

	}

}

try {

	if ( part === 'all' || part === 'desktop' ) await desktop();
	if ( part === 'all' || part === 'touch' ) await touch();

} finally {

	console.log( 'page errors:', errors.length ? '\n  ' + [ ...new Set( errors ) ].join( '\n  ' ) : 'none' );
	await browser.close();

}
