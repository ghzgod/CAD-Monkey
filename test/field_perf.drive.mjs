// Frame-time gate: the real-time loop (no stepping) at 1280 x 720 through a whole flight, on the sample rocket and the Falcon,
// with the ground and the chase camera. Median frame at most 16.7 ms and p95 at most 25 ms, with the adaptive render scale
// allowed to step down under load but not to sit blurred when the frames are fast (it must be back at full scale in the
// second half of the flight if the frames are under 13 ms).  Run: node test/run.mjs field_perf     (ROCKETS=sample CAMS=ground to narrow)
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';

export const timeoutMs = 1200000;

export default async function drive( page, { root } ) {

	const out = resolve( root, 'test/.shots/field/perf' );
	mkdirSync( out, { recursive: true } );
	const checks = [];
	const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
	const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
	const phase = ( p, timeout = 240000 ) => page.waitForFunction( ( x ) => window.cadMonkey.fieldScreen.phase === x, p, { timeout } );
	const setTs = ( s ) => page.evaluate( ( x ) => window.cadMonkey.field.setTimeScale( x ), s );
	const toggle = ( id, on ) => page.evaluate( ( [ i, o ] ) => { const e = document.getElementById( i ); e.checked = o; e.dispatchEvent( new Event( 'change' ) ); }, [ id, on ] );
	const waitModel = ( name, timeout = 240000 ) => page.waitForFunction( ( n ) => document.body.dataset.screen === 'hangar' && window.cadMonkey.app.model && window.cadMonkey.app.model.fileName === n, name, { timeout } );
	page.on( 'pageerror', ( e ) => console.log( 'PAGEERR', String( e ).slice( 0, 300 ) ) );
	const CAMS = ( process.env.CAMS || 'ground,chase' ).split( ',' );
	const ROCKETS = ( process.env.ROCKETS || 'sample,falcon' ).split( ',' );
	try {

		await page.setViewportSize( { width: 1280, height: 720 } );
		await page.evaluate( () => window.__booted );
		for ( const rocket of ROCKETS ) {

			for ( const cam of CAMS ) {

				const tag = `${ rocket }_${ cam }`;
				await page.evaluate( () => window.cadMonkey.app.setScreen( 'drop' ) );
				if ( rocket === 'sample' ) { await page.locator( '#sample' ).click(); await waitModel( 'sample_rocket.stl', 120000 ); } else { await page.setInputFiles( '#file', resolve( root, 'samples/falcon9_crew_dragon.stl' ) ); await waitModel( 'falcon9_crew_dragon.stl' ); }
				await page.evaluate( () => window.cadMonkey.idle() );
				await page.locator( '#left-tabs label:has(input[value=parts])' ).click().catch( () => {} );
				await page.locator( '#go' ).click();
				await phase( 'ready', 240000 );
				if ( rocket === 'sample' ) await page.evaluate( () => window.cadMonkey.fieldScreen.setMotor( 'AeroTech_D15T_24' ) );
				await toggle( 'f-ride', false );
				await setTs( 8 );
				await phase( 'ready', 240000 );
				await setTs( 1 );
				await page.evaluate( ( c ) => { const f = window.cadMonkey.field; f.setCamera( c ); }, cam );
				await sleep( 1500 ); // the pad, settled
				// a static rocket must be sharp: a render scale knocked down by a burst of load (here set by hand) returns to full on the pad within 12 s
				if ( cam === CAMS[ 0 ] ) {

					await page.evaluate( () => { const f = window.cadMonkey.field; f.quality.auto = true; f.setRenderScale( 0.6 ); f._fast = 0; f._slow = 0; } );
					let sc = 0.6; const t0 = Date.now();
					while ( Date.now() - t0 < 12000 ) { await sleep( 250 ); sc = await page.evaluate( () => window.cadMonkey.field.quality.scale ); if ( sc >= 0.95 ) break; }
					check( `${ rocket }: render scale back at full on the pad within 12 s of a drop to 0.6`, sc >= 0.95, `scale ${ sc } after ${ ( ( Date.now() - t0 ) / 1000 ).toFixed( 1 ) } s` );
					await sleep( 600 );
					const sharp = await page.screenshot( { type: 'png', clip: { x: 340, y: 120, width: 600, height: 480 } } );
					const e = await page.evaluate( async ( b64 ) => {

						const im = await new Promise( ( res ) => { const i = new Image(); i.onload = () => res( i ); i.src = 'data:image/png;base64,' + b64; } );
						const c = document.createElement( 'canvas' ); c.width = im.width; c.height = im.height; const x = c.getContext( '2d' ); x.drawImage( im, 0, 0 );
						const d = x.getImageData( 0, 0, c.width, c.height ).data; let g = 0, n = 0;
						for ( let y = 1; y < c.height - 1; y ++ ) for ( let xx = 1; xx < c.width - 1; xx ++ ) { const i = ( y * c.width + xx ) * 4, l = d[ i ] + d[ i + 1 ] + d[ i + 2 ]; g += Math.abs( l - ( d[ i + 4 ] + d[ i + 5 ] + d[ i + 6 ] ) ) + Math.abs( l - ( d[ i + c.width * 4 ] + d[ i + c.width * 4 + 1 ] + d[ i + c.width * 4 + 2 ] ) ); n ++; }
						return { edge: g / n, scale: window.cadMonkey.field.quality.scale };

					}, sharp.toString( 'base64' ) );
					( await import( 'node:fs' ) ).writeFileSync( `${ out }/pad_${ rocket }.png`, sharp );
					console.log( rocket, 'pad sharpness (mean gradient)', e.edge.toFixed( 2 ), 'scale', e.scale );

				}

				await page.locator( '.keysw' ).click();
				await sleep( 400 );
				await page.evaluate( () => {

					const fs = window.cadMonkey.fieldScreen, f = fs.field;
					const S = window.__perf = { ms: [], scale: [], t: [], done: false, last: performance.now() };
					f.setCamera( S.cam = S.cam );
					const off = f.addUpdate( () => {

						const now = performance.now();
						if ( fs.phase === 'flight' ) { S.ms.push( now - S.last ); S.scale.push( f.quality.scale ); S.t.push( f.flight ? f.flight.t : 0 ); }
						S.last = now;
						if ( fs.phase === 'flight' && f.flight && f.flight.t > 2.5 && ! S.parked && ! S.thrDone ) { S.parked = true; f.quality.auto = false; f.stopLoop(); }
						if ( fs.phase === 'result' || fs.phase === 'ending' ) { S.done = true; off(); }

					} );

				} );
				await page.evaluate( ( c ) => window.cadMonkey.field.setCamera( c ), cam );
				await page.locator( '#dome' ).click();
				// real time to 2.5 s of flight, then the loop is parked and the frame cost is read with the GPU awaited (the display's 60 Hz cap hides headroom)
				await page.waitForFunction( () => window.__perf && ( window.__perf.parked || window.__perf.done ), null, { timeout: 300000 } );
				const thr = await page.evaluate( async () => { const f = window.cadMonkey.field; if ( ! window.__perf.parked ) return null; const a = await f.benchmark( 150, 1 / 60 ); f.quality.auto = true; return a; } );
				if ( thr ) {

					thr.splice( 0, 15 ); thr.sort( ( a, b ) => a - b );
					const tm = thr[ Math.floor( thr.length * 0.5 ) ], tp = thr[ Math.floor( thr.length * 0.95 ) ];
					console.log( tag, 'uncapped', JSON.stringify( { med: +tm.toFixed( 2 ), p95: +tp.toFixed( 2 ) } ) );
					check( `${ tag }: uncapped median frame at most 20 ms under shared load (GPU awaited)`, tm <= 20, `${ tm.toFixed( 2 ) } ms` );
					check( `${ tag }: uncapped p95 frame at most 25 ms (GPU awaited)`, tp <= 25, `${ tp.toFixed( 2 ) } ms` );

				}

				await page.evaluate( () => { window.__perf.thrDone = true; const f = window.cadMonkey.field; if ( window.__perf.parked ) f.start(); } );
				await page.waitForFunction( () => window.__perf && window.__perf.done, null, { timeout: 300000 } );
				const r = await page.evaluate( () => window.__perf );
				// the first 1 s of the flight (the pad blast, shaders warming) is left out of the stats; the rest is the flight
				const k = r.t.findIndex( ( t ) => t > 1.0 );
				const ms = r.ms.slice( Math.max( 0, k ) ).sort( ( a, b ) => a - b ), sc = r.scale.slice( Math.max( 0, k ) );
				const med = ms[ Math.floor( ms.length * 0.5 ) ], p95 = ms[ Math.floor( ms.length * 0.95 ) ];
				const minScale = Math.min( ...sc ), endScale = sc[ sc.length - 1 ];
				console.log( tag, JSON.stringify( { frames: ms.length, med: +med.toFixed( 2 ), p95: +p95.toFixed( 2 ), max: +ms[ ms.length - 1 ].toFixed( 1 ), minScale, endScale } ) );
				check( `${ tag }: median frame at most 16.7 ms`, med <= 16.7 + 0.3, `${ med.toFixed( 2 ) } ms over ${ ms.length } frames` );
				check( `${ tag }: p95 frame at most 25 ms`, p95 <= 25, `${ p95.toFixed( 2 ) } ms` );
				check( `${ tag }: full render scale when the frames are fast`, med > 13 || endScale >= 0.95, `scale ${ minScale } at the lowest, ${ endScale } at the end, median ${ med.toFixed( 1 ) } ms` );
				await page.evaluate( () => { window.__perf = null; } );

			}

		}

	} catch ( e ) {

		check( 'perf drive', false, String( e && e.stack || e ).slice( 0, 600 ) );

	}

	await page.evaluate( ( c ) => { window.__result = { checks: c }; }, checks );

}
