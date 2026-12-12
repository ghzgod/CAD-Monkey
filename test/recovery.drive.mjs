// Recovery browser suite: the nose cone on its shock cord and the touchdown, played from the simulated recovery track.
// For each rocket (sample, Falcon 9) and wind (calm, 6 m/s) it flies one fixed seed through the real app, steps the field
// frame by frame at 60 Hz, and takes 30 fps strips in the chase and ground cameras: from the ejection to 3 s after, and
// from just before touchdown to the rocket at rest. Per frame it records the nose cone, the knot and the cord ends from
// the simulated track and checks them: the cord never stretches past its elastic limit, the nose cone never jumps, the
// bodies never sink into the turf, every body ends lying down.
// Run: TEST_PORT=5224 node test/run.mjs recovery     (ROCKETS=sample WINDS=0 CAMS=chase narrow it; NOSHOTS=1 skips the strips)
import { resolve } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';

export const timeoutMs = 3000000;

export default async function drive( page, { root } ) {

	const out = resolve( root, 'test/.shots/recovery' );
	mkdirSync( out, { recursive: true } );
	const checks = [];
	const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
	const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
	const phase = ( p, timeout = 240000 ) => page.waitForFunction( ( x ) => window.cadMonkey.fieldScreen.phase === x, p, { timeout } );
	const setTs = ( s ) => page.evaluate( ( x ) => window.cadMonkey.field.setTimeScale( x ), s );
	const toggle = ( id, on ) => page.evaluate( ( [ i, o ] ) => { const e = document.getElementById( i ); e.checked = o; e.dispatchEvent( new Event( 'change' ) ); }, [ id, on ] );
	const waitModel = ( name, timeout = 240000 ) => page.waitForFunction( ( n ) => document.body.dataset.screen === 'hangar' && window.cadMonkey.app.model && window.cadMonkey.app.model.fileName === n, name, { timeout } );
	const ROCKETS = ( process.env.ROCKETS || 'sample,falcon' ).split( ',' );
	const WINDS = ( process.env.WINDS || '0,6' ).split( ',' ).map( Number );
	const CAMS = ( process.env.CAMS || 'chase,ground' ).split( ',' );
	const SEED = Number( process.env.SEED || 1234 );
	const noShots = process.env.NOSHOTS === '1';
	const CLOSE = process.env.CLOSE === '1'; // one close chase strip of the steady descent (10 s after the ejection, 3 s long)
	page.on( 'pageerror', ( e ) => console.log( 'PAGEERR', String( e ).slice( 0, 400 ) ) );
	try {

		await page.setViewportSize( { width: 960, height: 540 } );
		await page.evaluate( () => window.__booted );
		for ( const rocket of ROCKETS ) {

			for ( const wind of WINDS ) {

				for ( const cam of CAMS ) {

					const tag = `${ rocket }_w${ wind }_${ cam }`;
					await page.evaluate( () => window.cadMonkey.app.setScreen( 'drop' ) );
					if ( rocket === 'sample' ) { await page.locator( '#sample' ).click( { timeout: 180000 } ); await waitModel( 'sample_rocket.stl', 120000 ); } else { await page.setInputFiles( '#file', resolve( root, 'samples/falcon9_crew_dragon.stl' ) ); await waitModel( 'falcon9_crew_dragon.stl' ); }
					await page.evaluate( () => window.cadMonkey.idle() );
					await page.locator( '#left-tabs label:has(input[value=parts])' ).click().catch( () => {} );
					await page.locator( '#go' ).click();
					await phase( 'ready', 240000 );
					if ( rocket === 'sample' ) await page.evaluate( () => window.cadMonkey.fieldScreen.setMotor( 'AeroTech_D15T_24' ) );
					await page.evaluate( ( [ s, w ] ) => {

						const fs = window.cadMonkey.fieldScreen;
						fs.launch.seed = s; fs.app.L.seed = s;
						fs.launch.env.windSpeed = w; fs.launch.env.gustiness = 0; fs.launch.env.windFrom = 0; // from the north: the wind blows toward +z
						fs.applyWeather();

					}, [ SEED, wind ] );
					await toggle( 'f-ride', false );
					await setTs( 8 );
					await phase( 'ready', 240000 );
					await setTs( 4 );
					await page.locator( '#dome' ).click();
					await page.evaluate( () => new Promise( ( res ) => {

						const fs = window.cadMonkey.fieldScreen, f = fs.field;
						const off = f.addUpdate( () => { if ( fs.phase === 'flight' ) { off(); f.stopLoop(); res(); } } );

					} ) );
					await page.evaluate( ( c ) => { const f = window.cadMonkey.field; f.setTimeScale( 1 ); f.setCamera( c ); f.cameras.blend = 1; }, cam );
					if ( CLOSE ) await page.evaluate( () => { window.cadMonkey.field.cameras.chase.dist = 0.3; } ); // the closest chase distance: cone and cord fill the frame
					const dir = `${ out }/${ tag }${ CLOSE ? '_close' : '' }`;
					mkdirSync( dir, { recursive: true } );
					const info = await page.evaluate( () => { const r = window.cadMonkey.fieldScreen.result, F = window.cadMonkey.field.flight; return { launch: window.cadMonkey.fieldScreen.launch, hasRec: !! r.recovery, ej: F.ejectedAt, land: F.landedAt, dur: F.duration, params: r.recovery && r.recovery.params, td: r.recovery && r.recovery.touchdown, fails: ( r.failures || [] ).map( ( x ) => x.type ) }; } );
					if ( process.env.DUMP ) console.log( 'LAUNCH ' + JSON.stringify( info.launch ) );
					check( tag + ': the result carries the simulated recovery track', info.hasRec, `eject ${ info.ej.toFixed( 2 ) } s, landing ${ info.land.toFixed( 2 ) } s, flight ${ info.dur.toFixed( 2 ) } s` );
					if ( ! info.hasRec ) continue;
					const rows = [];
					let n = 0, shots = 0, lastShot = -1;
					for ( ;; ) {

						const m = await page.evaluate( () => {

							const fs = window.cadMonkey.fieldScreen, f = fs.field;
							f.step( 1 / 60 );
							const F = f.flight, rs = f._rs;
							if ( ! F ) return { done: true };
							const P = f.rocket.group.position, Q = f.rocket.group.quaternion;
							const ay = { x: 2 * ( Q.x * Q.y - Q.w * Q.z ), y: 1 - 2 * ( Q.x * Q.x + Q.z * Q.z ), z: 2 * ( Q.y * Q.z + Q.w * Q.x ) };
							const L = fs.spec.length;
							const rc = fs.result.recovery;
							const yBase = rc.params.yBase;
							const gy = ( x, z ) => f.terrainData.heightAt( x, z );
							const fwd = { x: P.x + ay.x * yBase, y: P.y + ay.y * yBase, z: P.z + ay.z * yBase };
							const out = { t: F.t, done: fs.phase !== 'flight', pos: [ P.x, P.y, P.z ], ay: [ ay.x, ay.y, ay.z ], aft: P.y - gy( P.x, P.z ), fwd: fwd.y - gy( fwd.x, fwd.z ), L };
							if ( rs && F.t >= F.ejectedAt ) {

								out.nose = [ rs.origin.x, rs.origin.y, rs.origin.z ]; out.nq = [ rs.q.x, rs.q.y, rs.q.z, rs.q.w ];
								out.knot = [ rs.knot.x, rs.knot.y, rs.knot.z ]; out.aa = [ rs.airAttach.x, rs.airAttach.y, rs.airAttach.z ]; out.na = [ rs.noseAttach.x, rs.noseAttach.y, rs.noseAttach.z ];
								out.TA = rs.TA; out.TB = rs.TB; out.lA = rs.lA; out.lB = rs.lB; out.l0A = rs.l0A; out.l0B = rs.l0B;
								out.knotGround = rs.knot.y - gy( rs.knot.x, rs.knot.z );
								out.noseGround = rs.noseAttach.y - gy( rs.noseAttach.x, rs.noseAttach.z ); // the cone base plane (the track's own origin is the model origin, a rocket length away)

							}

							return out;

						} );
						if ( m.done ) { rows.push( m ); break; }
						rows.push( m );
						n ++;
						// 30 fps strips: ejection to 3 s after, and the touchdown (0.5 s before the landing event to 6 s after)
						const inEj = ! CLOSE && m.t >= info.ej - 0.1 && m.t <= info.ej + 3.0, inTd = ! CLOSE && m.t >= info.land - 0.5 && m.t <= info.land + 6.0, inCl = CLOSE && m.t >= info.ej + 12 && m.t <= info.ej + 15;
						if ( ! noShots && ( inEj || inTd || inCl ) && n % 2 === 0 ) {

							const kind = inEj ? 'ej' : inTd ? 'td' : 'cl';
							await page.screenshot( { path: `${ dir }/${ kind }_${ String( Math.round( m.t * 100 ) ).padStart( 5, '0' ) }.jpg`, type: 'jpeg', quality: 80 } );
							shots ++; lastShot = m.t;

						}

						if ( CLOSE && m.t > info.ej + 15.5 ) break;
						if ( n > 60 * 400 ) break;

					}

					writeFileSync( `${ dir }.json`, JSON.stringify( rows ) );
					const rec = rows.filter( ( r ) => r.nose );
					check( tag + ': the recovery track plays from the ejection to the end', rec.length > 60, `${ rec.length } frames with a nose track, ${ shots } shots` );
					// the cord: never past its elastic limit (a nylon cord breaks at 20 percent elongation at the very most), tension never negative
					let maxStretch = 0, minT = 1e9;
					for ( const r of rec ) { maxStretch = Math.max( maxStretch, r.lA / r.l0A - 1, r.lB / r.l0B - 1 ); minT = Math.min( minT, r.TA, r.TB ); }
					check( tag + ': the cord stays under 20 percent elongation and never pushes', maxStretch < 0.2 && minT >= 0, `max stretch ${ ( maxStretch * 100 ).toFixed( 1 ) } %, min tension ${ minT.toFixed( 3 ) } N` );
					// the nose cone never jumps: the step between frames is bounded by the speed the cord and gravity allow, and its acceleration is finite
					let maxStep = 0, maxAcc = 0, tAcc = 0;
					for ( let i = 2; i < rec.length; i ++ ) {

						const a = rec[ i - 2 ].na, b = rec[ i - 1 ].na, c = rec[ i ].na;
						const dt = rec[ i ].t - rec[ i - 1 ].t, dt0 = rec[ i - 1 ].t - rec[ i - 2 ].t;
						if ( dt <= 0 || dt > 0.05 || Math.abs( dt - dt0 ) > 0.1 * dt0 ) continue; // the second difference needs even steps (the last frame is clamped to the flight's end)
						const s = Math.hypot( c[ 0 ] - b[ 0 ], c[ 1 ] - b[ 1 ], c[ 2 ] - b[ 2 ] ) / dt; maxStep = Math.max( maxStep, s );
						const acc = Math.hypot( c[ 0 ] - 2 * b[ 0 ] + a[ 0 ], c[ 1 ] - 2 * b[ 1 ] + a[ 1 ], c[ 2 ] - 2 * b[ 2 ] + a[ 2 ] ) / ( dt * dt );
						if ( acc > maxAcc && rec[ i ].t > info.ej + 0.25 ) { maxAcc = acc; tAcc = rec[ i ].t; }

					}

					check( tag + ': nose cone speed stays physical (under 40 m/s)', maxStep < 40, `max ${ maxStep.toFixed( 1 ) } m/s` );
					// after the snatch settles, a hanging mass pulled by a cord feels at most a few g plus the cord's tension over its mass
					const noseMass = info.params.mass.nose;
					const maxAllow = 9.81 + ( 0.2 * info.params.cord.EA * 0.2 ) / Math.max( noseMass, 1e-3 ); // gravity plus the force at 20 percent elongation
					check( tag + ': nose cone acceleration bounded after the snatch (no flopping or snapping)', maxAcc < maxAllow, `max ${ maxAcc.toFixed( 0 ) } m/s2 at t=${ tAcc.toFixed( 2 ) }, bound ${ maxAllow.toFixed( 0 ) }` );
					// the turf: nothing sinks below it beyond the soil dent
					let minAft = 1e9, minFwd = 1e9, minNose = 1e9, minKnot = 1e9;
					for ( const r of rows ) { if ( r.t < info.land ) continue; minAft = Math.min( minAft, r.aft ); minFwd = Math.min( minFwd, r.fwd ); if ( r.noseGround !== undefined ) { minNose = Math.min( minNose, r.noseGround ); minKnot = Math.min( minKnot, r.knotGround ); } }
					check( tag + ': nothing sinks into the turf after touchdown', minAft > - 0.03 && minFwd > - 0.03 && minNose > - 0.03 && minKnot > - 0.03, `aft ${ ( minAft * 1000 ).toFixed( 0 ) } mm, forward end ${ ( minFwd * 1000 ).toFixed( 0 ) } mm, nose ${ ( minNose * 1000 ).toFixed( 0 ) } mm, knot ${ ( minKnot * 1000 ).toFixed( 0 ) } mm` );
					// the rocket ends lying down
					// a landing that broke the airframe plays the crash (test/crash.drive.mjs owns its pose): the canopy touchdown checks stop here
					if ( info.fails.includes( 'landingDamage' ) ) { console.log( tag + ': landing broke the airframe, crash suite owns the pose' ); continue; }
					const last = rows[ rows.length - 1 ];
					const tilt = Math.acos( Math.max( - 1, Math.min( 1, last.ay[ 1 ] ) ) ) * 180 / Math.PI;
					check( tag + ': the airframe ends more than 60 degrees from vertical', tilt > 60, tilt.toFixed( 1 ) + ' deg' );
					// the rendered rocket, frame to frame, in the touchdown: its pose never teleports
					let worstJump = 0, tJ = 0;
					for ( let i = 1; i < rows.length; i ++ ) {

						if ( rows[ i ].t < info.land - 0.5 ) continue;
						const a = rows[ i - 1 ].pos, b = rows[ i ].pos, dt = Math.max( 1e-3, rows[ i ].t - rows[ i - 1 ].t );
						const s = Math.hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ], b[ 2 ] - a[ 2 ] ) / dt;
						if ( s > worstJump ) { worstJump = s; tJ = rows[ i ].t; }

					}

					check( tag + ': the airframe never teleports through the touchdown (under 20 m/s)', worstJump < 20, `max ${ worstJump.toFixed( 2 ) } m/s at t=${ tJ.toFixed( 2 ) }` );
					void lastShot;

				}

			}

		}

	} catch ( e ) {

		check( 'recovery suite ran to the end', false, String( e && e.stack || e ).slice( 0, 600 ) );

	}

	await page.evaluate( ( c ) => { window.__result = { checks: c }; }, checks );

}
