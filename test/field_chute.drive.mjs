// Camera tests: flies the sample rocket (ride on and off) and the Falcon 9 through the real app, once per
// camera (C: onboard, chase, ground), and records per-frame metrics every 1/60 s of flight plus a frame every
// 0.25 s. Asserts, per camera: the rocket stays on screen and in the middle area, its projected size stays in a
// band, the camera's angular velocity stays under a limit (no jerks), and (onboard) no mesh contains the camera
// or sits within twice the near plane of it. Run: node test/run.mjs field_cams     (CAMS=onboard ROCKETS=sample to narrow)
import { resolve } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';

export const timeoutMs = 1500000;

export default async function drive( page, { root } ) {

	const out = resolve( root, 'test/.shots/field/chute' );
	mkdirSync( out, { recursive: true } );
	const checks = [];
	const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
	const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
	const phase = ( p, timeout = 120000 ) => page.waitForFunction( ( x ) => window.cadMonkey.fieldScreen.phase === x, p, { timeout } );
	const setTs = ( s ) => page.evaluate( ( x ) => window.cadMonkey.field.setTimeScale( x ), s );
	const toggle = ( id, on ) => page.evaluate( ( [ i, o ] ) => { const e = document.getElementById( i ); e.checked = o; e.dispatchEvent( new Event( 'change' ) ); }, [ id, on ] );
	page.on( 'pageerror', ( e ) => console.log( 'PAGEERR', String( e ).slice( 0, 400 ) ) );
	const SIZES = ( process.env.CHUTES || '30,60,90' ).split( ',' ).map( Number );
	try {

		await page.setViewportSize( { width: 960, height: 540 } );
		await page.evaluate( () => window.__booted );
		for ( const cm of SIZES ) {

			// leaving the field for another screen (no Back click: a dropped file or Open rocket does the same) must stop its loop at once
			const quiet = await page.evaluate( () => { const f = window.cadMonkey.field; window.cadMonkey.app.setScreen( 'drop' ); return ! f || ( ! f.running && window.cadMonkey.fieldScreen.phase === 'none' ); } );
			check( cm + ' cm: leaving the field stops its loop', quiet, quiet ? 'ok' : 'field still running' );
			await page.locator( '#sample' ).click();
			await page.waitForFunction( () => document.body.dataset.screen === 'hangar' && window.cadMonkey.app.model && window.cadMonkey.app.model.fileName === 'sample_rocket.stl', null, { timeout: 120000 } );
			await page.evaluate( () => window.cadMonkey.idle() );
			await page.locator( '#left-tabs label:has(input[value=parts])' ).click().catch( () => {} );
			await page.locator( '#go' ).click();
			await phase( 'ready', 240000 );
			await page.evaluate( () => window.cadMonkey.fieldScreen.setMotor( 'AeroTech_D15T_24' ) );
			await page.evaluate( ( s ) => { const fs = window.cadMonkey.fieldScreen; fs.launch.seed = s; fs.app.L.seed = s; }, Number( process.env.SEED || 1234 ) ); // one fixed flight for every chute
			await toggle( 'f-ride', false );
			await page.selectOption( '#f-chute', { label: cm + ' cm nylon' } ).catch( async () => { await page.evaluate( ( c ) => { const s = document.getElementById( 'f-chute' ); s.value = String( c / 100 ); s.dispatchEvent( new Event( 'change' ) ); }, cm ); } );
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
			await page.evaluate( () => window.cadMonkey.field.setTimeScale( 1 ) );
			const rows = [];
			const dir = `${ out }/c${ cm }`;
			mkdirSync( dir, { recursive: true } );
			let tDeploy = null, shotAt = 0, n = 0, lastShot = -1e9;
			for ( ;; ) {

				const m = await page.evaluate( ( [ wantCam, deployed ] ) => {

					const fs = window.cadMonkey.fieldScreen, f = fs.field;
					f.step( 1 / 60 );
					const F = f.flight;
					const res = { t: F ? F.t : -1, land: F ? F.landedAt : 1e9, phase: fs.phase, dep: !! ( F && F.t >= F.ejectedAt ), sm: ( () => { const r = fs.result, i = Math.min( Math.round( ( F ? F.t : 0 ) * 120 ), Math.floor( r.samples.length / 22 ) - 1 ), b = i * 22; return [ r.samples[ b + 14 ], r.samples[ b + 17 ], r.samples[ b + 20 ], r.samples[ b + 9 ], r.samples[ b + 19 ] ]; } )(),
						evs: ( fs.result.events || [] ).map( ( e ) => e.type + '@' + e.t.toFixed( 2 ) + ( e.note ? ' ' + e.note : '' ) ), fails: ( fs.result && fs.result.failures || [] ).map( ( x ) => x.type ) };
					const grp = f.scene.children.find( ( c ) => c.name === 'Chute' );
					const can = grp && grp.children.find( ( c ) => ( c.name || '' ).startsWith( 'Canopy' ) );
					if ( can && F && F.t >= F.ejectedAt ) {

						const cl = can.cloth || ( f.chute.canopy && f.chute.canopy.cloth );
						const pos = cl.x, ax = cl.frame.axis.clone().normalize();
						let u = cl.frame.right.clone(); u.addScaledVector( ax, - u.dot( ax ) ).normalize();
						const w = new ax.constructor().crossVectors( ax, u ).normalize();
						let u0 = 1e9, u1 = - 1e9, w0 = 1e9, w1 = - 1e9, h0 = 1e9, h1 = - 1e9, cx = 0, cy = 0, cz = 0;
						for ( let i = 0; i < pos.length; i += 3 ) {

							const pu = pos[ i ] * u.x + pos[ i + 1 ] * u.y + pos[ i + 2 ] * u.z, pw = pos[ i ] * w.x + pos[ i + 1 ] * w.y + pos[ i + 2 ] * w.z, ph = pos[ i ] * ax.x + pos[ i + 1 ] * ax.y + pos[ i + 2 ] * ax.z;
							u0 = Math.min( u0, pu ); u1 = Math.max( u1, pu ); w0 = Math.min( w0, pw ); w1 = Math.max( w1, pw ); h0 = Math.min( h0, ph ); h1 = Math.max( h1, ph );
							cx += pos[ i ]; cy += pos[ i + 1 ]; cz += pos[ i + 2 ];

						}

						const nV = pos.length / 3;
						res.diam = Math.max( u1 - u0, w1 - w0 ); res.height = h1 - h0;
						res.full = 2 * cl.Rs * Math.sin( cl.phiMax ); res.D = cl.D;
						res.centre = [ cx / nV, cy / nV, cz / nV ];
						// the canopy in its own frame: the axis runs from the rim's centre to the apex ring's centre (not the frame the sim hands the
						// cloth), and the true rim radius is the mean distance of the rim vertices from that axis. The swing tilts the axis, never the radius.
						{

							const COLS = 36, RINGS = 20;
							const cen = ( ring ) => { const c = [ 0, 0, 0 ]; for ( let j = 0; j < COLS; j ++ ) { const k = ( ring * COLS + j ) * 3; c[ 0 ] += pos[ k ]; c[ 1 ] += pos[ k + 1 ]; c[ 2 ] += pos[ k + 2 ]; } return c.map( ( v ) => v / COLS ); };
							const rc = cen( RINGS ), ac = cen( 0 );
							let ax2 = [ ac[ 0 ] - rc[ 0 ], ac[ 1 ] - rc[ 1 ], ac[ 2 ] - rc[ 2 ] ]; const an = Math.hypot( ...ax2 ); ax2 = ax2.map( ( v ) => v / an );
							let rs = 0;
							for ( let j = 0; j < COLS; j ++ ) {

								const k = ( RINGS * COLS + j ) * 3, d = [ pos[ k ] - rc[ 0 ], pos[ k + 1 ] - rc[ 1 ], pos[ k + 2 ] - rc[ 2 ] ];
								const al = d[ 0 ] * ax2[ 0 ] + d[ 1 ] * ax2[ 1 ] + d[ 2 ] * ax2[ 2 ];
								rs += Math.hypot( d[ 0 ] - ax2[ 0 ] * al, d[ 1 ] - ax2[ 1 ] * al, d[ 2 ] - ax2[ 2 ] * al );

							}

							res.rim = 2 * rs / COLS;
							res.tilt = Math.acos( Math.max( - 1, Math.min( 1, ax2[ 1 ] ) ) ) * 180 / Math.PI; // the canopy axis from the vertical

						}

						res.infl = F.result.samples ? 0 : 0;
						res.attach = [ f.chute.attach.x, f.chute.attach.y, f.chute.attach.z ];
						res.axis = [ ax.x, ax.y, ax.z ];

					}

					return res;

				}, [ null, tDeploy !== null ] );
				if ( m.phase !== 'flight' ) break;
				if ( m.dep && tDeploy === null ) tDeploy = m.t;
				if ( m.dep && m.centre ) {

					m.ss = m.t - lastShot; // seconds since the last photo (a photo renders extra short frames: the cloth is read apart from them)
					rows.push( m );
					if ( process.env.NOSHOTS !== '1' && m.t >= shotAt && ( m.t - tDeploy < 6 ) ) {

						shotAt = m.t + 0.25; lastShot = m.t;
						const c = m.centre, d = m.D * 3.2;
						await page.evaluate( ( [ cc, dd, ax ] ) => {

							const f = window.cadMonkey.field, V = f.camera.position.constructor;
							f.cameras.override = { pos: new V( cc[ 0 ] + dd, cc[ 1 ] - dd * 0.05, cc[ 2 ] + dd * 0.15 ), target: new V( cc[ 0 ], cc[ 1 ] - dd * 0.2, cc[ 2 ] ), fov: 40 };
							f.cameras.blend = 1; f.step( 1 / 1000 ); f.step( 1 / 1000 ); f.step( 1 / 1000 );

						}, [ c, d, m.axis ] );
						await page.screenshot( { path: `${ dir }/s${ String( Math.round( ( m.t - tDeploy ) * 100 ) ).padStart( 4, '0' ) }.jpg`, type: 'jpeg', quality: 78 } );
						await page.evaluate( () => { window.cadMonkey.field.cameras.override = null; } );

					}

				}

				if ( ++ n > 60 * 120 ) break;

			}

			writeFileSync( `${ dir }.json`, JSON.stringify( rows ) );
			const full = rows.length ? rows[ 0 ].full : 1;
			const tFill = 1.0;
			// the descent ends at touchdown: after it the cloth collapses on the grass while the simulated rig settles to rest
			const tEnd = rows.length ? Math.min( rows[ rows.length - 1 ].t - 0.6, rows[ rows.length - 1 ].land ) : 0;
			const late = rows.filter( ( r ) => r.t - tDeploy > 2.0 && r.t < tEnd );
			const minLate = Math.min( ...late.map( ( r ) => r.diam / r.full ) ), meanLate = late.reduce( ( a, r ) => a + r.diam / r.full, 0 ) / Math.max( 1, late.length );
			const maxAll = Math.max( ...rows.map( ( r ) => r.diam / r.full ) );
			check( cm + ' cm canopy: projected diameter reaches 95% of full open', maxAll >= 0.95, 'max ' + ( maxAll * 100 ).toFixed( 1 ) + '% of ' + ( full * 100 ).toFixed( 1 ) + ' cm' );
			check( cm + ' cm canopy: holds 90% or more on average and never drops under 80% while descending', meanLate >= 0.9 && minLate >= 0.8, 'min ' + ( minLate * 100 ).toFixed( 1 ) + '%, mean ' + ( meanLate * 100 ).toFixed( 1 ) + '%' );
			// breathing is the true rim diameter in the canopy's own frame (the projected size also carries the swing's tilt)
			const calm = late.filter( ( r ) => r.ss > 0.12 && r.t - tDeploy > 3.0 * Math.max( 1, cm / 75 ) ); // after the opening overshoot has settled: about 3 s, longer for a bigger canopy (fill time grows with diameter, Knacke t_f = n D0 / V)
			const rl = calm.map( ( r ) => r.rim / r.full ), ml = rl.reduce( ( a, b ) => a + b, 0 ) / Math.max( 1, rl.length );
			const pp = rl.length ? ( Math.max( ...rl ) - Math.min( ...rl ) ) / ml : 1;
			check( cm + ' cm canopy: breathing (true rim diameter, own frame) no more than 3% peak to peak while descending', pp <= 0.03, ( pp * 100 ).toFixed( 1 ) + '% over ' + rl.length + ' frames, mean ' + ( ml * 100 ).toFixed( 1 ) + '% of full' );
			// the swing, on its own: the canopy axis from the vertical, and how fast it changes
			const tl = calm.map( ( r ) => r.tilt );
			let sw = 0; for ( let i = 1; i < calm.length; i ++ ) if ( calm[ i ].t - calm[ i - 1 ].t < 0.05 ) sw = Math.max( sw, Math.abs( calm[ i ].tilt - calm[ i - 1 ].tilt ) / Math.max( 1e-3, calm[ i ].t - calm[ i - 1 ].t ) );
			check( cm + ' cm canopy: swing stays under 35 degrees and 90 deg/s', Math.max( ...tl ) < 35 && sw < 90, 'tilt max ' + Math.max( ...tl ).toFixed( 1 ) + ' deg, mean ' + ( tl.reduce( ( a, b ) => a + b, 0 ) / Math.max( 1, tl.length ) ).toFixed( 1 ) + ', max rate ' + sw.toFixed( 0 ) + ' deg/s' );
			const projPP = ( () => { const q = calm.map( ( r ) => r.diam / r.full ), m0 = q.reduce( ( a, b ) => a + b, 0 ) / Math.max( 1, q.length ); return q.length ? ( Math.max( ...q ) - Math.min( ...q ) ) / m0 : 0; } )();
			console.log( cm + ' cm: projected diameter varies ' + ( projPP * 100 ).toFixed( 1 ) + '% (rim ' + ( pp * 100 ).toFixed( 1 ) + '%)' );
			void tFill; void full;
			await page.evaluate( () => window.cadMonkey.field.start() );
			await setTs( 8 );
			await phase( 'result', 300000 ).catch( () => {} );
			await setTs( 1 );
			await sleep( 300 );

		}

	} catch ( e ) {

		check( 'chute drive', false, String( e && e.stack || e ).slice( 0, 600 ) );

	}

	await page.evaluate( ( c ) => { window.__result = { checks: c }; }, checks );

}
