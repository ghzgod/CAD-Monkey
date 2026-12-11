// Sky tests: no dot grid (a regular dither, upscaler or cloud-march pattern) across a clear sky at any sun angle. For each sun
// elevation and two views (away from the sun, and 40 degrees from it) the field is stepped to a settled frame and a sky-only crop
// is taken. The crop is high passed (a 9 x 9 box removed) and its autocorrelation over lags of 4 to 24 px (smaller lags are glare and flare structure, not a pitch) is read: a regular grid
// of dots makes a peak at its pitch; smooth sky and white noise make none. Run: node test/run.mjs field_sky
import { resolve } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';

export const timeoutMs = 900000;

export default async function drive( page, { root } ) {

	const out = resolve( root, 'test/.shots/field/sky' );
	mkdirSync( out, { recursive: true } );
	const checks = [];
	const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
	const phase = ( p, timeout = 240000 ) => page.waitForFunction( ( x ) => window.cadMonkey.fieldScreen.phase === x, p, { timeout } );
	page.on( 'pageerror', ( e ) => console.log( 'PAGEERR', String( e ).slice( 0, 300 ) ) );
	try {

		await page.setViewportSize( { width: 1280, height: 720 } );
		await page.evaluate( () => window.__booted );
		await page.locator( '#sample' ).click();
		await page.waitForFunction( () => document.body.dataset.screen === 'hangar' && window.cadMonkey.app.model && window.cadMonkey.app.model.fileName === 'sample_rocket.stl', null, { timeout: 120000 } );
		await page.evaluate( () => window.cadMonkey.idle() );
		await page.locator( '#left-tabs label:has(input[value=parts])' ).click().catch( () => {} );
		await page.locator( '#go' ).click();
		await phase( 'ready', 240000 );
		await page.addStyleTag( { content: '#app { visibility: hidden !important; }' } );
		await page.evaluate( () => { const f = window.cadMonkey.field; f.stopLoop(); } );
		const ELS = ( process.env.ELS || '4,12,25,40,60,80' ).split( ',' ).map( Number );
		for ( const el of ELS ) {

			for ( const off of [ 'away', 'near' ] ) {

				// clear sky (no cloud), the sun at el degrees due south; the view is level azimuth-wise and pitched up to 30 degrees for a sky-only frame
				await page.evaluate( ( [ el, off ] ) => {

					const f = window.cadMonkey.field, V = f.camera.position.constructor;
					f.setEnvironment( { ...f.env, cloud: 0, sun: { ...f.env.sun, elevation: el, azimuth: 180 } } );
					const sd = f._sunTarget;
					// view azimuth: away from the sun, or 40 degrees off it
					const az0 = Math.atan2( sd.x, - sd.z );
					const az = off === 'away' ? az0 + Math.PI : az0 + 40 * Math.PI / 180;
					const pitch = off === 'away' ? 28 * Math.PI / 180 : Math.min( 70, el + 40 ) * Math.PI / 180;
					const pos = new V( 0, 40, 0 ), dir = new V( Math.sin( az ) * Math.cos( pitch ), Math.sin( pitch ), - Math.cos( az ) * Math.cos( pitch ) );
					f.cameras.override = { pos, target: new V( pos.x + dir.x * 50, pos.y + dir.y * 50, pos.z + dir.z * 50 ), fov: 55 };

				}, [ el, off ] );
				const t0 = Date.now();
				await page.evaluate( () => { const f = window.cadMonkey.field; for ( let i = 0; i < 150; i ++ ) f.step( 1 / 60 ); } );
				const shot = await page.screenshot( { type: 'png', clip: { x: 340, y: 60, width: 600, height: 300 } } );
				writeFileSync( `${ out }/sky_${ el }_${ off }.png`, shot );
				const m = await page.evaluate( async ( b64 ) => {

					const im = await new Promise( ( res ) => { const i = new Image(); i.onload = () => res( i ); i.src = 'data:image/png;base64,' + b64; } );
					const W = im.width, H = im.height;
					const c = document.createElement( 'canvas' ); c.width = W; c.height = H; const x = c.getContext( '2d' ); x.drawImage( im, 0, 0 );
					const d = x.getImageData( 0, 0, W, H ).data;
					const L = new Float32Array( W * H );
					for ( let i = 0; i < W * H; i ++ ) L[ i ] = ( d[ i * 4 ] + d[ i * 4 + 1 ] + d[ i * 4 + 2 ] ) / 3;
					// high pass: minus a 9 x 9 box (separable)
					const tmp = new Float32Array( W * H ), bl = new Float32Array( W * H ), R = 4;
					for ( let y = 0; y < H; y ++ ) for ( let xx = R; xx < W - R; xx ++ ) { let s = 0; for ( let k = - R; k <= R; k ++ ) s += L[ y * W + xx + k ]; tmp[ y * W + xx ] = s / ( 2 * R + 1 ); }
					for ( let y = R; y < H - R; y ++ ) for ( let xx = R; xx < W - R; xx ++ ) { let s = 0; for ( let k = - R; k <= R; k ++ ) s += tmp[ ( y + k ) * W + xx ]; bl[ y * W + xx ] = s / ( 2 * R + 1 ); }
					const hp = new Float32Array( W * H ); let s2 = 0, n = 0;
					for ( let y = R; y < H - R; y ++ ) for ( let xx = R; xx < W - R; xx ++ ) { const v = L[ y * W + xx ] - bl[ y * W + xx ]; hp[ y * W + xx ] = v; s2 += v * v; n ++; }
					const std = Math.sqrt( s2 / n );
					let best = 0, bestLag = 0, bestDir = '';
					if ( std > 1e-6 ) for ( const [ dx, dy, nm ] of [ [ 1, 0, 'x' ], [ 0, 1, 'y' ], [ 1, 1, 'xy' ] ] ) for ( let lag = 4; lag <= 24; lag ++ ) {

						let s = 0, k = 0;
						for ( let y = R; y < H - R - lag; y += 1 ) for ( let xx = R; xx < W - R - lag; xx += 1 ) { s += hp[ y * W + xx ] * hp[ ( y + dy * lag ) * W + xx + dx * lag ]; k ++; }
						const ac = s / k / ( s2 / n );
						if ( ac > best ) { best = ac; bestLag = lag; bestDir = nm; }

					}

					const mean = L.reduce( ( a, b ) => a + b, 0 ) / L.length;
					return { std, best, bestLag, bestDir, mean };

				}, shot.toString( 'base64' ) );
				// a visible grid needs both energy (above 1 level of 255) and a regular pitch (autocorrelation peak well above what blur leaves)
				const bad = m.std > 1.0 && m.best > 0.4;
				check( `sun ${ el } deg, view ${ off }: no dot grid in the clear sky`, ! bad, `high-pass std ${ m.std.toFixed( 2 ) } levels, autocorrelation peak ${ m.best.toFixed( 2 ) } at ${ m.bestLag } px (${ m.bestDir }), mean ${ m.mean.toFixed( 0 ) }, ${ ( ( Date.now() - t0 ) / 1000 ).toFixed( 1 ) } s` );

			}

		}

		await page.evaluate( () => { window.cadMonkey.field.cameras.override = null; } );

	} catch ( e ) {

		check( 'sky drive', false, String( e && e.stack || e ).slice( 0, 600 ) );

	}

	await page.evaluate( ( c ) => { window.__result = { checks: c }; }, checks );

}
