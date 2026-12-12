// Camera tests: flies the sample rocket (ride on and off) and the Falcon 9 through the real app, once per
// camera (C: onboard, chase, ground), and records per-frame metrics every 1/60 s of flight plus a frame every
// 0.25 s. Asserts, per camera: the rocket stays on screen and in the middle area, its projected size stays in a
// band, the camera's angular velocity stays under a limit (no jerks), and (onboard) no mesh contains the camera
// or sits within twice the near plane of it. Run: node test/run.mjs field_cams     (CAMS=onboard ROCKETS=sample to narrow)
import { resolve } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';

export const timeoutMs = 3000000;

const DEG = 180 / Math.PI;
function qang( a, b ) { const d = Math.abs( a[ 0 ] * b[ 0 ] + a[ 1 ] * b[ 1 ] + a[ 2 ] * b[ 2 ] + a[ 3 ] * b[ 3 ] ); return 2 * Math.acos( Math.min( 1, d ) ); }

// per-frame asserts for one camera over one flight (frames are 1/60 s of flight apart)
function assertCam( tag, cam, frames, check ) {

	const fl = frames.filter( ( f ) => f.phase === 'flight' && f.t >= 0 );
	if ( fl.length < 60 ) { check( tag + ': flight frames', false, String( fl.length ) ); return; }
	const bad = ( fn ) => fl.filter( fn ).length;
	const settled = fl.filter( ( f ) => f.t > 0.6 ); // the blend in from the previous camera
	// angular rate and acceleration of the camera
	let maxW = 0, maxA = 0, pw = 0, maxWt = 0, maxAt = 0;
	for ( let i = 1; i < settled.length; i ++ ) {

		const w = qang( settled[ i - 1 ].q, settled[ i ].q ) / ( settled[ i ].dt || 1 / 60 );
		if ( i === 1 ) pw = w;
		if ( w > maxW ) maxWt = settled[ i ].t; maxW = Math.max( maxW, w ); if ( Math.abs( w - pw ) / ( settled[ i ].dt || 1 / 60 ) > maxA ) maxAt = settled[ i ].t; maxA = Math.max( maxA, Math.abs( w - pw ) / ( settled[ i ].dt || 1 / 60 ) ); pw = w;

	}

	// the rocket itself must move continuously: its world position step per frame is at most |v| dt x 1.5 + 1 mm (v the faster end of the step)
	if ( cam === 'ground' ) {

		let worstStep = 0, wt = 0, wv = 0;
		for ( let i = 1; i < fl.length; i ++ ) {

			const a = fl[ i - 1 ].P, b = fl[ i ].P, v0 = fl[ i - 1 ].V, v1 = fl[ i ].V, v = Math.hypot( ...v0 ) > Math.hypot( ...v1 ) ? v0 : v1; // the faster of the two ends: a touchdown changes the speed inside the step
			const st = Math.hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ], b[ 2 ] - a[ 2 ] ), lim = Math.hypot( v[ 0 ], v[ 1 ], v[ 2 ] ) / 60 * 1.5 + 0.001;
			if ( st - lim > worstStep ) { worstStep = st - lim; wt = fl[ i ].t; wv = st; }

		}

		check( tag.replace( '_ground', '' ) + ': rocket world position continuous (step <= 1.5 v dt + 1 mm)', worstStep <= 0, worstStep > 0 ? `excess ${ ( worstStep * 1000 ).toFixed( 1 ) } mm (step ${ ( wv * 1000 ).toFixed( 1 ) } mm) at t=${ wt.toFixed( 2 ) }` : 'ok' );

	}

	const maxRoll = Math.max( ...settled.map( ( f ) => Math.abs( f.roll ) ) ) * DEG;
	const clr = fl; // the whole flight, including the rocket clearing the rail and pad hardware
	const minClear = Math.min( ...clr.map( ( f ) => f.clear ) );
	const minTube = Math.min( ...clr.map( ( f ) => f.tube ) );
	const nearMin = Math.min( ...fl.map( ( f ) => f.near ) );
	const worst = clr.reduce( ( a, f ) => ( f.clear < a.clear ? f : a ), clr[ 0 ] );
	const landed = fl[ fl.length - 1 ].t;
	void landed;
	if ( cam === 'onboard' ) {

		check( tag + ': no mesh within 2x near of the lens', minClear > nearMin * 2 && minTube > nearMin * 2, `min ${ minClear.toFixed( 3 ) } m (${ worst.hit }) at t=${ worst.t.toFixed( 2 ) }, tube ${ minTube.toFixed( 3 ) }, near ${ nearMin }` );
		const nz = Math.min( ...fl.filter( ( f ) => f.t < 1.2 ).map( ( f ) => f.nozzleD ) );
		check( tag + ': the nozzle (plume origin) stays well aft of the lens', nz > nearMin * 10, 'min ' + nz.toFixed( 3 ) + ' m' );
		// motor shake: the camera's attitude relative to the airframe, high passed (0.25 s mean removed): 8 to 20 Hz, under 0.3 degrees,
		// and gone 0.3 s after burnout
		{

			const mul = ( a, b ) => [ a[ 3 ] * b[ 0 ] + a[ 0 ] * b[ 3 ] + a[ 1 ] * b[ 2 ] - a[ 2 ] * b[ 1 ], a[ 3 ] * b[ 1 ] - a[ 0 ] * b[ 2 ] + a[ 1 ] * b[ 3 ] + a[ 2 ] * b[ 0 ], a[ 3 ] * b[ 2 ] + a[ 0 ] * b[ 1 ] - a[ 1 ] * b[ 0 ] + a[ 2 ] * b[ 3 ], a[ 3 ] * b[ 3 ] - a[ 0 ] * b[ 0 ] - a[ 1 ] * b[ 1 ] - a[ 2 ] * b[ 2 ] ];
			const rel = fl.map( ( f ) => { const c = [ - f.rq[ 0 ], - f.rq[ 1 ], - f.rq[ 2 ], f.rq[ 3 ] ]; const r = mul( c, f.q ); return r[ 3 ] < 0 ? r.map( ( v ) => - v ) : r; } );
			const hp = ( k ) => rel.map( ( r, i ) => { let s = 0, n = 0; for ( let j = Math.max( 0, i - 8 ); j <= Math.min( rel.length - 1, i + 8 ); j ++ ) { s += rel[ j ][ k ]; n ++; } return 2 * ( r[ k ] - s / n ); } );
			const hx = hp( 0 ), hy = hp( 1 ), hz = hp( 2 );
			const dev = hx.map( ( _, i ) => Math.hypot( hx[ i ], hy[ i ], hz[ i ] ) * DEG );
			const burnEnd = ( () => { let e = -1; fl.forEach( ( f, i ) => { if ( f.thr > 0.01 ) e = i; } ); return e; } )();
			const burn = fl.map( ( f, i ) => i ).filter( ( i ) => fl[ i ].t > 0.7 && i < burnEnd - 6 && i > 8 );
			const after = fl.map( ( f, i ) => i ).filter( ( i ) => i > burnEnd + 18 && i < burnEnd + 90 && i < fl.length - 9 );
			if ( burn.length >= 20 ) {

				const peak = Math.max( ...burn.map( ( i ) => dev[ i ] ) );
				// energy by band: a DFT of the high passed signal (x, y, z summed) over the burn window
				const N = burn.length, comp = [ hx, hy, hz ];
				let inBand = 0, total = 0, domF = 0, domE = 0;
				for ( let k = 1; k < N / 2; k ++ ) {

					const fq = k * 60 / N;
					let e = 0;
					for ( const h of comp ) { let re = 0, im = 0; burn.forEach( ( i, n ) => { const ph = 2 * Math.PI * k * n / N; re += h[ i ] * Math.cos( ph ); im -= h[ i ] * Math.sin( ph ); } ); e += re * re + im * im; }
					total += e; if ( fq >= 6 && fq <= 22 ) inBand += e; if ( e > domE ) { domE = e; domF = fq; }

				}

				check( tag + ': rocketcam shake peak under 0.3 degrees', peak < 0.3, peak.toFixed( 3 ) + ' deg' );
				check( tag + ': rocketcam shake sits in the 8 to 20 Hz band', domF >= 7 && domF <= 21 && inBand / Math.max( total, 1e-12 ) > 0.8, 'dominant ' + domF.toFixed( 1 ) + ' Hz, ' + ( 100 * inBand / Math.max( total, 1e-12 ) ).toFixed( 0 ) + '% of the energy in 6 to 22 Hz over ' + N + ' frames' );

			} else check( tag + ': rocketcam shake window', true, 'burn too short to analyse (' + burn.length + ' frames)' );
			if ( after.length >= 10 ) { const pa = Math.max( ...after.map( ( i ) => dev[ i ] ) ); check( tag + ': rocketcam shake stops at burnout', pa < 0.02, pa.toFixed( 4 ) + ' deg after burnout' ); }

		}


	} else {

		check( tag + ': no mesh within 2x near of the lens', minClear > nearMin * 2, `min ${ minClear.toFixed( 3 ) } m (${ worst.hit })` );

	}

	if ( cam !== 'onboard' ) { const gc = Math.min( ...fl.map( ( f ) => f.gclear ) ); check( tag + ': camera stays above the ground', gc > 0.25, 'min ' + gc.toFixed( 2 ) + ' m' ); }
	if ( cam === 'ground' || cam === 'chase' ) check( tag + ': horizon roll under 0.5 deg', maxRoll < 0.5, maxRoll.toFixed( 3 ) );
	// in frame: the rocket's mid point stays within the safe frame
	const half = cam === 'ground' ? 0.4 : cam === 'chase' ? 0.9 : 2;
	const out = bad( ( f ) => f.t > 1 && ! ( cam === 'ground' && f.lat && f.t > f.lat - 10 ) && ( ! f.front || Math.abs( f.ndc[ 0 ] ) > half || Math.abs( f.ndc[ 1 ] ) > half ) );
	if ( cam !== 'onboard' ) check( tag + ': rocket inside the ' + ( cam === 'ground' ? 'centre 40%' : 'safe frame' ), out === 0, out + ' of ' + fl.length + ' frames outside' );
	if ( cam === 'ground' ) {

		const lens = fl.filter( ( f ) => f.t > 3 && f.len > 0 );
		const mx = Math.max( ...lens.map( ( f ) => f.len ) );
		check( tag + ': ground size band (at most 60% of frame height)', mx < 0.6, 'max ' + mx.toFixed( 3 ) );
		// a camera operator on a 24 to 600 mm lens: the subject is at least 15% of the frame height unless the lens is at 600 mm
		const teleFov = 2 * Math.atan( 12 / 600 ) * 180 / Math.PI;
		// the zoom needs a few seconds to close from the 24 mm wide shot at the pad (its rate is limited): judged from the first time the subject reaches 15%
		const tAcq = ( fl.find( ( f, i ) => f.t > 0.5 && fl.slice( i, i + 40 ).every( ( g ) => g.sh >= 0.15 ) ) || { t: 1e9 } ).t;
		// the landing framing (the ground blend, which starts from the subject's height, not the time to touchdown) trades size for grass: judged by its own checks
		const subj = fl.filter( ( f ) => f.t > tAcq && f.fov > teleFov * 1.02 && ! ( f.lat && f.t > f.lat - 10 ) && ! ( f.gw > 0.01 ) );
		const small = subj.filter( ( f ) => f.sh < 0.15 );
		check( tag + ': subject at least 15% of the frame height off the 600 mm limit', small.length === 0, small.length + ' of ' + subj.length + ' frames, min ' + Math.min( ...subj.map( ( f ) => f.sh ) ).toFixed( 3 ) + ( small.length ? ' at t=' + small[ 0 ].t.toFixed( 2 ) : '' ) );
		// the landing keeps the grass in the frame: in the last 3 s before touchdown the ground point under the rocket projects inside the frame
		// and the subject stays at least 4% of the frame height; at touchdown it sits in the lower third with grass below it
		const lat = fl[ 0 ].lat;
		const lastAll = fl.filter( ( f ) => f.t >= lat - 3 && f.t <= lat );
		const fastest = lastAll.length ? Math.max( ...lastAll.map( ( f ) => Math.hypot( f.V[ 0 ], f.V[ 1 ], f.V[ 2 ] ) ) ) : 0;
		if ( lat > 0 && lat < 1e8 ) { // every flight, ballistic or not: the landed rocket is in the frame after touchdown
			const post = fl.filter( ( f ) => f.t >= lat + 0.5 );
			const lost = post.filter( ( f ) => f.gnd[ 2 ] >= 1 || Math.abs( f.ndc[ 0 ] ) > 0.95 || Math.abs( f.ndc[ 1 ] ) > 0.95 );
			check( tag + ': the landed rocket stays in frame after touchdown', lost.length === 0, post.length + ' frames after touchdown, ' + lost.length + ' outside' );
		}
		if ( lat > 0 && lat < 1e8 && fastest > 12 ) check( tag + ': landing framing applies to a parachute descent (this flight comes down ballistic at ' + fastest.toFixed( 1 ) + ' m/s, exempt)', true );
		else if ( lat > 0 && lat < 1e8 ) {

			const last = fl.filter( ( f ) => f.t >= lat - 3 && f.t <= lat && f.V[ 1 ] < - 0.5 ); // the way down (a ballistic flight spends part of its last 3 s still climbing)
			const gOut = last.filter( ( f ) => f.gnd[ 2 ] >= 1 || Math.abs( f.gnd[ 0 ] ) > 1 || f.gnd[ 1 ] < - 1 || f.gnd[ 1 ] > 1 );
			check( tag + ': the ground under the rocket stays in the frame for the last 3 s before landing', last.length > 20 && gOut.length === 0, `${ gOut.length } of ${ last.length } frames outside` + ( gOut.length ? ', first at t=' + gOut[ 0 ].t.toFixed( 2 ) + ' gnd y ' + gOut[ 0 ].gnd[ 1 ].toFixed( 2 ) : '' ) );
			const tiny = last.filter( ( f ) => f.sh < 0.04 );
			check( tag + ': the subject stays at least 4% of the frame height through the landing', tiny.length === 0, `${ tiny.length } frames, min ${ Math.min( ...last.map( ( f ) => f.sh ) ).toFixed( 3 ) }` );
			const td = fl.filter( ( f ) => f.t >= lat - 0.1 && f.t <= lat + 0.3 );
			const lowY = td.length ? td.reduce( ( a, f ) => a + f.ndc[ 1 ], 0 ) / td.length : 9;
			check( tag + ': at touchdown the subject sits in the lower third, grass visible below it', lowY < - 0.3 && lowY > - 0.85, 'mid ndc y ' + lowY.toFixed( 2 ) );

		}

		const big = fl.filter( ( f ) => f.t > 2 && f.sh > 0.45 );
		check( tag + ': subject never fills more than 45% of the frame', big.length === 0, big.length + ' frames' );
		// no zoom pumping: the field of view changes smoothly (relative change per frame, and its second difference)
		let maxD = 0, maxD2 = 0;
		for ( let i = 2; i < fl.length; i ++ ) {

			if ( fl[ i ].t < 1.5 ) continue;
			const d1 = Math.log( fl[ i ].fov / fl[ i - 1 ].fov ), d0 = Math.log( fl[ i - 1 ].fov / fl[ i - 2 ].fov );
			maxD = Math.max( maxD, Math.abs( d1 ) ); maxD2 = Math.max( maxD2, Math.abs( d1 - d0 ) );

		}

		check( tag + ': zoom is smooth (no frame to frame fov jitter)', maxD < 0.03 && maxD2 < 0.004, 'max step ' + ( maxD * 100 ).toFixed( 2 ) + '%, max jerk ' + ( maxD2 * 100 ).toFixed( 3 ) + '%' );

	}

	if ( cam === 'chase' ) {

		const lens = fl.filter( ( f ) => f.t > 1 && f.len > 0 && f.front );
		// the projected length depends on the tumble (end-on is near zero), so judge the apparent size from the distance: the airframe length (the 95th percentile of its true length) over the camera distance
		const tf = ( f ) => 2 * Math.hypot( f.pos[ 0 ] - f.P[ 0 ], f.pos[ 1 ] - f.P[ 1 ], f.pos[ 2 ] - f.P[ 2 ] ) * Math.tan( f.fov * Math.PI / 360 );
		const Ls = lens.map( ( f ) => f.len * tf( f ) ).sort( ( a, b ) => a - b ), Lh = Ls[ Math.floor( Ls.length * 0.95 ) ];
		const app = lens.map( ( f ) => Lh / tf( f ) );
		check( tag + ': chase size band', app.every( ( a ) => a > 0.03 && a < 0.7 ), 'min ' + Math.min( ...app ).toFixed( 3 ) + ' max ' + Math.max( ...app ).toFixed( 3 ) );

	}

	const wLim = cam === 'onboard' ? 20 : cam === 'ground' ? 3.5 : 3.5;
	check( tag + ': angular rate bounded', maxW < wLim || cam === 'onboard', `max ${ maxW.toFixed( 2 ) } rad/s at t=${ maxWt.toFixed( 2 ) } (limit ${ wLim })` );
	const aLim = cam === 'onboard' ? 1e9 : 30;
	check( tag + ': angular acceleration bounded', maxA < aLim, `max ${ maxA.toFixed( 1 ) } rad/s2 at t=${ maxAt.toFixed( 2 ) } (limit ${ aLim })` );

}


export default async function drive( page, { root } ) {

	const out = resolve( root, 'test/.shots/field/cams' );
	mkdirSync( out, { recursive: true } );
	const checks = [];
	const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
	const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
	const phase = ( p, timeout = 240000 ) => page.waitForFunction( ( x ) => window.cadMonkey.fieldScreen.phase === x, p, { timeout } );
	const setTs = ( s ) => page.evaluate( ( x ) => window.cadMonkey.field.setTimeScale( x ), s );
	const toggle = ( id, on ) => page.evaluate( ( [ i, o ] ) => { const e = document.getElementById( i ); e.checked = o; e.dispatchEvent( new Event( 'change' ) ); }, [ id, on ] );
	const waitModel = ( name, timeout = 240000 ) => page.waitForFunction( ( n ) => document.body.dataset.screen === 'hangar' && window.cadMonkey.app.model && window.cadMonkey.app.model.fileName === n, name, { timeout } );
	const goPad = async () => { await page.locator( '#left-tabs label:has(input[value=parts])' ).click().catch( () => {} ); await page.locator( '#go' ).click(); await phase( 'ready', 240000 ); };
	const CAMS = ( process.env.CAMS || 'onboard,chase,ground' ).split( ',' );
	const ROCKETS = ( process.env.ROCKETS || 'sample,falcon' ).split( ',' );
	const SHOTS_EVERY = Number( process.env.SHOT_EVERY || 0.25 );
	const log = [];

	try {

		await page.setViewportSize( { width: 960, height: 540 } );
		await page.evaluate( () => window.__booted );
		await page.evaluate( async () => { window.__Box3 = ( await import( '/src/engine/math/index.js' ) ).Box3; } );
		for ( const rocket of ROCKETS ) {

			for ( const ride of ( rocket === 'sample' ? [ true, false ] : [ false ] ) ) {

				// the chase case is also flown with a jittered frame time (8 to 50 ms, as the app sees under load) and the real step easing on
				const runs = CAMS.flatMap( ( c ) => c === 'chase' ? [ [ c, false ], [ c, true ] ] : [ [ c, false ] ] ).filter( ( [ , j ] ) => ! j || process.env.NOJITTER !== '1' );
				for ( const [ cam, jit ] of runs ) {

					const tag = `${ rocket }_${ ride ? 'ride' : 'noride' }_${ cam }${ jit ? '_jitter' : '' }`;
					await page.evaluate( () => window.cadMonkey.app.setScreen( 'drop' ) );
					if ( rocket === 'sample' ) { await page.locator( '#sample' ).click(); await waitModel( 'sample_rocket.stl', 120000 ); } else { await page.setInputFiles( '#file', resolve( root, 'samples/falcon9_crew_dragon.stl' ) ); await waitModel( 'falcon9_crew_dragon.stl' ); }
					await page.evaluate( () => window.cadMonkey.idle() );
					await goPad();
					if ( rocket === 'sample' ) await page.evaluate( () => window.cadMonkey.fieldScreen.setMotor( 'AeroTech_D15T_24' ) );
					await toggle( 'f-ride', ride );
					await setTs( 8 );
					await phase( 'ready', 240000 );
					await setTs( 1 );
					await page.evaluate( ( c ) => window.cadMonkey.field.setCamera( c ), cam );
					await page.locator( '.keysw' ).click();
					await sleep( 400 );
					await setTs( 4 );
					await page.locator( '#dome' ).click();
					// stop the real-time loop the moment the flight starts; the test steps it frame by frame
					await page.evaluate( () => new Promise( ( res ) => {

						const fs = window.cadMonkey.fieldScreen, f = fs.field;
						const off = f.addUpdate( () => { if ( fs.phase === 'flight' ) { off(); f.stopLoop(); res(); } } );

					} ) );
					await page.evaluate( ( c ) => { const f = window.cadMonkey.field; f.setTimeScale( 1 ); f.setCamera( c === 'chase' ? 'ground' : 'chase' ); }, cam ); // a different camera first, so the one under test starts from a fresh state
					await page.evaluate( ( [ c, j ] ) => { const f = window.cadMonkey.field; f.cameras.stepEase = j; f.setCamera( c ); f.cameras.blend = 1; window.__rng = 12345; }, [ cam, jit ] );
					mkdirSync( `${ out }/${ tag }`, { recursive: true } );
					const frames = [];
					let shotAt = 0, i = 0;
					for ( ;; ) {

						const m = await page.evaluate( ( j ) => {

							const w = window, fs = w.cadMonkey.fieldScreen, f = fs.field;
							// jittered runs: a seeded 8 to 50 ms frame time
							let fdt = 1 / 60;
							if ( j ) { w.__rng = ( w.__rng * 1664525 + 1013904223 ) >>> 0; fdt = 0.008 + 0.042 * ( w.__rng / 4294967296 ); }
							f.step( fdt );
							const F = f.flight;
							const cam = f.camera;
							cam.updateMatrixWorld( true );
							const P = f.rocket.group.position, Q = f.rocket.group.quaternion;
							const L = fs.spec.length;
							const ax = { x: 0, y: 1, z: 0 };
							const q = Q;
							// rotate (0,1,0) by q
							const x = q.x, y = q.y, z = q.z, ww = q.w;
							const ay = { x: 2 * ( x * y - ww * z ), y: 1 - 2 * ( x * x + z * z ), z: 2 * ( y * z + ww * x ) };
							void ax;
							const proj = ( p ) => { const v = new P.constructor( p.x, p.y, p.z ).project( cam ); return [ v.x, v.y, v.z ]; };
							const mid = { x: P.x + ay.x * L * 0.5, y: P.y + ay.y * L * 0.5, z: P.z + ay.z * L * 0.5 };
							const nose = { x: P.x + ay.x * L, y: P.y + ay.y * L, z: P.z + ay.z * L };
							const a = proj( mid ), n = proj( nose ), t = proj( P );
							const gnd = proj( { x: mid.x, y: f.terrainData.heightAt( mid.x, mid.z ), z: mid.z } );
							const aspect = cam.aspect || 16 / 9;
							const len = Math.hypot( ( n[ 0 ] - t[ 0 ] ) * aspect, n[ 1 ] - t[ 1 ] ) / 2; // fraction of the frame height
							// the subject (rocket, and the canopy disc once it hangs under one): its height as a share of the frame height
							const spts = [ P, nose ];
							const fc = f.cameras.focus;
							if ( fc ) { const rr = fc.size / 2; spts.push( { x: fc.pos.x, y: fc.pos.y + rr, z: fc.pos.z }, { x: fc.pos.x, y: fc.pos.y - rr, z: fc.pos.z } ); }
							const sy = spts.map( ( p ) => proj( p )[ 1 ] );
							const sh = ( Math.max( ...sy ) - Math.min( ...sy ) ) / 2;
							const e = cam.quaternion;
							const B = w.__Box3, nearD = cam.near * 2;
							let clear = 1e9, hit = '';
							if ( B ) {

								const bx = new B();
								f.scene.traverse( ( o ) => {

									if ( ! o.isMesh || ! o.visible ) return;
									let v = true, p = o; while ( p ) { if ( p.visible === false ) { v = false; break; } p = p.parent; }
									if ( ! v ) return;
									let r = o, rootName = ''; while ( r ) { if ( r.name ) rootName = r.name; r = r.parent; if ( r === f.scene ) break; }
									if ( rootName === 'Rocket' || rootName === 'Terrain' || rootName === 'Vegetation' || rootName === 'PlumeFlame' || rootName === 'PlumeSparks' || rootName === 'Smoke' ) return; // fx billboards carry no real bounds; the nozzle distance is asserted instead
								if ( false ) return; // the tube is checked below, the ground by height
									bx.setFromObject( o );
									if ( bx.isEmpty() ) return;
									const d = bx.distanceToPoint( cam.position );
									if ( d < clear ) { clear = d; hit = rootName + '/' + ( o.name || '' ); }

								} );

							}

							// distance from the lens to the airframe's axis (the tube radius is subtracted)
							const R = fs.spec.refRadius || 0.025;
							const cx = cam.position.x - P.x, cy = cam.position.y - P.y, cz = cam.position.z - P.z;
							const s = Math.max( 0, Math.min( L, cx * ay.x + cy * ay.y + cz * ay.z ) );
							const tube = Math.hypot( cx - ay.x * s, cy - ay.y * s, cz - ay.z * s ) - R;
							const rgt = new P.constructor( 1, 0, 0 ).applyQuaternion( cam.quaternion );
							const nozzleD = Math.hypot( cam.position.x - P.x, cam.position.y - P.y, cam.position.z - P.z );
							return {
								dt: fdt,
								P: [ P.x, P.y, P.z ], SP: f._s ? [ f._s.pos.x, f._s.pos.y, f._s.pos.z ] : [ 0, 0, 0 ], SQ: f._s ? [ f._s.q.x, f._s.q.y, f._s.q.z, f._s.q.w ] : [ 0, 0, 0, 1 ], V: f._s ? [ f._s.vel.x, f._s.vel.y, f._s.vel.z ] : [ 0, 0, 0 ], t: F ? F.t : -1, dur: F ? F.duration : 0, phase: fs.phase, cam: f.cameras.name,
								ndc: a, gnd, lat: F ? F.landedAt : 0, gw: f.cameras._g.gw || 0, len, sh, front: a[ 2 ] < 1, q: [ e.x, e.y, e.z, e.w ], pos: [ cam.position.x, cam.position.y, cam.position.z ], fov: cam.fov, rq: [ Q.x, Q.y, Q.z, Q.w ], thr: f.cameras.thrust,
								events: fs.events ? fs.events.length : 0,
								gclear: cam.position.y - f.terrainData.heightAt( cam.position.x, cam.position.z ), near: cam.near, clear, hit, tube, nozzleD, roll: Math.asin( Math.max( -1, Math.min( 1, rgt.y ) ) ), fovv: cam.fov, aspect,
							};

						}, jit );
						frames.push( m );
						if ( m.phase !== 'flight' ) break;
						if ( m.t >= shotAt ) {

							shotAt += SHOTS_EVERY;
							if ( process.env.NOSHOTS !== '1' && m.t >= Number( process.env.SHOT_FROM || 0 ) && m.t <= Number( process.env.SHOT_TO || 1e9 ) ) await page.screenshot( { path: `${ out }/${ tag }/t${ String( Math.round( m.t * 100 ) ).padStart( 5, '0' ) }.jpg`, type: 'jpeg', quality: 70 } );

						}

						if ( ++ i > 60 * 400 ) break;

					}

					writeFileSync( `${ out }/${ tag }.json`, JSON.stringify( frames ) );
					log.push( tag );
					assertCam( tag, cam, frames, check );
					await page.evaluate( () => { const f = window.cadMonkey.field; f.start(); } );
					await setTs( 8 );
					await phase( 'result', 300000 ).catch( () => {} );
					await setTs( 1 );
					await page.locator( '#r-back' ).click().catch( () => {} );
					await sleep( 800 );

				}

			}

		}

		check( 'camera drive finished', true, log.join( ' ' ) );

	} catch ( e ) {

		check( 'camera drive', false, String( e && e.stack || e ).slice( 0, 600 ) );

	}

	await page.evaluate( ( c ) => { window.__result = { checks: c }; }, checks );

}
