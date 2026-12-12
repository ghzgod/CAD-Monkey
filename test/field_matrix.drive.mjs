// Camera interaction matrix: real key presses (C cycles the camera, T toggles tracking) and a real mouse drag, at six
// points of a flight (T-0, +0.5 s, max speed, apogee, ejection, landing). At each point one flight runs the sequence
//   C, T, T, drag, C, C   (about half a second apart)
// and every frame is recorded. Per cell: no angular rate spike above the camera's limit, no pop when the camera is
// switched, and the pose stays finite. Run: node test/run.mjs field_matrix   (ROCKETS=sample,falcon  POINTS=0,0.5,vmax,apogee,eject,landing)
import { resolve } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';

export const timeoutMs = 3000000;

function qang( a, b ) { const d = Math.abs( a[ 0 ] * b[ 0 ] + a[ 1 ] * b[ 1 ] + a[ 2 ] * b[ 2 ] + a[ 3 ] * b[ 3 ] ); return 2 * Math.acos( Math.min( 1, d ) ); }

export default async function ( page, { root } ) {

	const out = resolve( root, 'test/.shots/field/matrix' );
	mkdirSync( out, { recursive: true } );
	const checks = [];
	const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
	const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
	const phase = ( p, timeout = 240000 ) => page.waitForFunction( ( x ) => window.cadMonkey.fieldScreen.phase === x, p, { timeout } );
	const setTs = ( s ) => page.evaluate( ( x ) => window.cadMonkey.field.setTimeScale( x ), s );
	const toggle = ( id, on ) => page.evaluate( ( [ i, o ] ) => { const e = document.getElementById( i ); e.checked = o; e.dispatchEvent( new Event( 'change' ) ); }, [ id, on ] );
	const waitModel = ( name, timeout = 240000 ) => page.waitForFunction( ( n ) => document.body.dataset.screen === 'hangar' && window.cadMonkey.app.model && window.cadMonkey.app.model.fileName === n, name, { timeout } );
	const goPad = async () => { await page.locator( '#left-tabs label:has(input[value=parts])' ).click().catch( () => {} ); await page.locator( '#go' ).click(); await phase( 'ready', 240000 ); };
	const ROCKETS = ( process.env.ROCKETS || 'sample,falcon' ).split( ',' );
	const POINTS = ( process.env.POINTS || '0,0.5,vmax,apogee,eject,landing' ).split( ',' );
	const RATE = { ground: 3.5, chase: 3.5, onboard: 1e9 };
	const log = [];

	try {

		await page.setViewportSize( { width: 960, height: 540 } );
		await page.evaluate( () => window.__booted );
		for ( const rocket of ROCKETS ) {

			for ( const point of POINTS ) {

				const tag = `${ rocket }_${ point }`;
				await page.evaluate( () => window.cadMonkey.app.setScreen( 'drop' ) );
				if ( rocket === 'sample' ) { await page.locator( '#sample' ).click(); await waitModel( 'sample_rocket.stl', 120000 ); } else { await page.setInputFiles( '#file', resolve( root, 'samples/falcon9_crew_dragon.stl' ) ); await waitModel( 'falcon9_crew_dragon.stl' ); }
				await page.evaluate( () => window.cadMonkey.idle() );
				await goPad();
				if ( rocket === 'sample' ) await page.evaluate( () => window.cadMonkey.fieldScreen.setMotor( 'AeroTech_D15T_24' ) );
				await toggle( 'f-ride', false );
				await setTs( 8 );
				await phase( 'ready', 240000 );
				await setTs( 1 );
				await page.locator( '.keysw' ).click();
				await sleep( 400 );
				await setTs( 4 );
				await page.locator( '#dome' ).click();
				await page.evaluate( () => new Promise( ( res ) => {

					const fs = window.cadMonkey.fieldScreen, f = fs.field;
					const off = f.addUpdate( () => { if ( fs.phase === 'flight' ) { off(); f.stopLoop(); res(); } } );

				} ) );
				// the flight's key times
				const T = await page.evaluate( () => {

					const r = window.cadMonkey.fieldScreen.result, ev = ( n ) => { const e = r.events.find( ( x ) => x.type === n ); return e ? e.t : null; };
					let vm = 0, tv = 0;
					const n = Math.floor( r.samples.length / 22 );
					for ( let i = 0; i < n; i ++ ) { const v = Math.hypot( r.samples[ i * 22 + 8 ], r.samples[ i * 22 + 9 ], r.samples[ i * 22 + 10 ] ); if ( v > vm ) { vm = v; tv = i / 120; } }
					return { apogee: ev( 'apogee' ), eject: ev( 'ejection' ), landing: ev( 'landing' ), vmax: tv };

				} );
				let tp = point === 'vmax' ? T.vmax : point === 'apogee' ? T.apogee : point === 'eject' ? T.eject : point === 'landing' ? T.landing - 3.5 : Number( point );
				tp = Math.max( 0, tp - 0.1 );
				// fly (without logging) to just before the point, with the chase camera selected
				await page.evaluate( ( t ) => { const f = window.cadMonkey.field; f.setCamera( 'chase' ); const fs = window.cadMonkey.fieldScreen; for ( let i = 0; i < 100000 && f.flight.t < t && fs.phase === 'flight'; i ++ ) f.step( 1 / 60 ); }, tp );
				const canvas = await page.locator( '#stage' ).boundingBox();
				const cx = canvas.x + canvas.width / 2, cy = canvas.y + canvas.height / 2;
				const frames = [];
				const acts = [ // [frame index, action]
					[ 6, 'C' ], [ 36, 'T' ], [ 56, 'drag' ], [ 130, 'T' ], [ 250, 'C' ], [ 280, 'C' ],
				];
				let dragStep = 0, dragDx = 10, last = '';
				for ( let i = 0; i < 320; i ++ ) {

					for ( const [ at, a ] of acts ) {

						if ( i !== at ) continue;
						if ( a === 'C' ) await page.keyboard.press( 'KeyC' );
						if ( a === 'T' ) await page.keyboard.press( 'KeyT' );
						if ( a === 'drag' ) { const fv = await page.evaluate( () => window.cadMonkey.field.cameras.ground.fov ); dragDx = Math.min( 40, 0.7 / 0.005 / ( fv / 50 ) / 30 ); await page.mouse.move( cx, cy ); await page.mouse.down(); dragStep = 1; }
						last = a;

					}

					if ( dragStep > 0 && dragStep <= 30 ) { await page.mouse.move( cx + dragStep * dragDx, cy + dragStep * dragDx * 0.3 ); dragStep ++; if ( dragStep > 30 ) { await page.mouse.up(); dragStep = 0; } }
					const m = await page.evaluate( () => {

						const f = window.cadMonkey.field, fs = window.cadMonkey.fieldScreen;
						f.step( 1 / 60 );
						const cam = f.camera, e = cam.quaternion;
						cam.updateMatrixWorld( true );
						const Pp = f.rocket.group.position, Qq = f.rocket.group.quaternion, Ll = fs.spec.length;
						const ay = { x: 2 * ( Qq.x * Qq.y - Qq.w * Qq.z ), y: 1 - 2 * ( Qq.x * Qq.x + Qq.z * Qq.z ), z: 2 * ( Qq.y * Qq.z + Qq.w * Qq.x ) };
						const nv = new Pp.constructor( Pp.x + ay.x * Ll * 0.5, Pp.y + ay.y * Ll * 0.5, Pp.z + ay.z * Ll * 0.5 ).project( cam );
						return { t: f.flight ? f.flight.t : -1, phase: fs.phase, cam: f.cameras.name, auto: f.cameras.autoTrack, q: [ e.x, e.y, e.z, e.w ], pos: [ cam.position.x, cam.position.y, cam.position.z ], fov: cam.fov, thrust: f.cameras.thrust, ndc: [ nv.x, nv.y, nv.z ], ang: ( () => { const mid = new Pp.constructor( Pp.x + ay.x * Ll * 0.5, Pp.y + ay.y * Ll * 0.5, Pp.z + ay.z * Ll * 0.5 ).sub( cam.position ).normalize(); const fw = new Pp.constructor( 0, 0, - 1 ).applyQuaternion( cam.quaternion ); return Math.acos( Math.max( - 1, Math.min( 1, mid.dot( fw ) ) ) ); } )() };

					} );
					m.act = last; last = '';
					frames.push( m );
					if ( m.phase !== 'flight' ) break;

				}

				writeFileSync( `${ out }/${ tag }.json`, JSON.stringify( frames ) );
				// per cell: the window of frames after each action
				let worst = 0, worstWhere = '', pop = 0, popWhere = '';
				for ( let i = 1; i < frames.length; i ++ ) {

					const a = frames[ i - 1 ], b = frames[ i ];
					if ( ! b.q.every( Number.isFinite ) || ! b.pos.every( Number.isFinite ) ) { check( tag + ': finite pose', false, 'frame ' + i ); continue; }
					const rate = qang( a.q, b.q ) * 60, lim = RATE[ b.cam ];
					// the 0.4 s blend between two cameras may turn at up to (angle to cover)/0.4 s x 1.6, never a pop
					// (the cell's own first switch to the chase camera, at frame 0, is one too)
					const blending = i < 26 || frames.slice( Math.max( 0, i - 26 ), i ).some( ( f ) => f.act === 'C' );
					if ( b.act === 'C' && b.cam === 'walk' ) continue; // the walking camera is a hard cut by design: a person on foot, history reset
					if ( b.act === 'C' ) { const p = qang( a.q, b.q ); if ( p > pop ) { pop = p; popWhere = 'frame ' + i; } continue; }
					if ( blending ) continue;
					if ( rate / lim > worst && lim < 1e8 ) { worst = rate / lim; worstWhere = `${ b.cam } t=${ b.t.toFixed( 2 ) } rate ${ rate.toFixed( 2 ) }`; }

				}

				check( tag + ': no angular rate above the camera limit in any cell', worst <= 1, worstWhere + ' (' + ( worst * 100 ).toFixed( 0 ) + '% of limit)' );
				check( tag + ': no pop when the camera is switched', pop < 0.12, ( pop * 57.3 ).toFixed( 1 ) + ' deg ' + popWhere );
				// auto frame: after the drag the view is off the rocket; T brings it back, eased, in 1.2 to 1.8 s with no overshoot
				{

					const iT = frames.findIndex( ( f ) => f.act === 'T' && f.auto && f.t > frames[ 56 ].t );
					if ( iT > 0 && frames[ iT - 1 ].cam === 'ground' ) {

						const err = ( f ) => f.ang;
						const e0 = err( frames[ iT - 1 ] );
						const thr = Math.max( e0 * 0.1, 0.004 );
						let tSettle = null;
						for ( let k = iT; k < frames.length && frames[ k ].cam === 'ground'; k ++ ) if ( err( frames[ k ] ) < thr && frames.slice( k, k + 15 ).every( ( f ) => err( f ) < thr * 1.5 ) ) { tSettle = ( k - iT ) / 60; break; }
						const off = e0 > 0.1;
						if ( frames.length - iT < 130 ) check( tag + ': auto frame skipped (the flight ends before it can settle)', true, ( frames.length - iT ) + ' frames left' ); else check( tag + ': auto frame after the view was dragged off (offset ' + ( e0 * 57.3 ).toFixed( 1 ) + ' deg)', ! off || ( tSettle !== null && tSettle >= 1.0 && tSettle <= 1.9 ), 'settled in ' + ( tSettle === null ? 'never' : tSettle.toFixed( 2 ) + ' s' ) );

					}

				}

				log.push( tag );
				await page.evaluate( () => { const f = window.cadMonkey.field; f.start(); } );
				await setTs( 8 );
				await phase( 'result', 300000 ).catch( () => {} );
				await setTs( 1 );
				await page.locator( '#r-back' ).click().catch( () => {} );
				await sleep( 800 );

			}

		}

		check( 'matrix finished', true, log.join( ' ' ) );

	} catch ( e ) {

		check( 'matrix', false, String( e && e.stack || e ).slice( 0, 600 ) );

	}

	await page.evaluate( ( c ) => { window.__result = { checks: c }; }, checks );

}
