// Walk mode: the fourth camera (C: ground, onboard, chase, walk; W A S D from any camera). Flies the sample rocket twice with the same seed.
//  - C cycles into and out of walk; a WASD key on the ground camera enters walk at the ground camera's spot
//  - eye height stays within 1 cm of terrain + 1.65 m over a 30 m walk (reduced motion on), walk and run speeds within 5% of 1.4 and 5.5 m/s
//  - the head bob: about 2 cm walking at 1.8 Hz, 4 cm running at 2.8 Hz, none with prefers-reduced-motion
//  - the pad (and its rod), the controller and the landed rocket cannot be walked through
//  - no camera jump over 0.5 m between frames at a jittered frame time
//  - the flight result for a fixed seed is identical whether or not you walk during the flight
//  - after landing the pill's distance matches the real one within 1 m, the audio listener follows the walker
// Run: node test/run.mjs field_walk
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';

export const timeoutMs = 1200000;

export default async function drive( page, { root } ) {

	const out = resolve( root, 'test/.shots/walk' );
	mkdirSync( out, { recursive: true } );
	const checks = [];
	const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
	const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
	const phase = ( p, timeout = 240000 ) => page.waitForFunction( ( x ) => window.cadMonkey.fieldScreen.phase === x, p, { timeout } );
	const setTs = ( s ) => page.evaluate( ( x ) => window.cadMonkey.field.setTimeScale( x ), s );
	const name = () => page.evaluate( () => window.cadMonkey.field.cameras.name );
	const press = async ( key ) => { await page.keyboard.press( key ); await sleep( 80 ); };
	const shot = ( n ) => page.screenshot( { path: `${ out }/${ n }.png`, type: 'png' } );
	const waitModel = ( n, timeout = 240000 ) => page.waitForFunction( ( x ) => document.body.dataset.screen === 'hangar' && window.cadMonkey.app.model && window.cadMonkey.app.model.fileName === x, n, { timeout } );
	page.on( 'pageerror', ( e ) => console.log( 'PAGEERR', String( e ).slice( 0, 300 ) ) );

	// page helpers: step the field by hand with the loop stopped, hold keys by dispatching real keyboard events on the window
	const install = () => page.evaluate( () => {

		const w = window, fs = w.cadMonkey.fieldScreen, f = fs.field, W = f.cameras.walker;
		w.__W = W;
		w.__key = ( code, down ) => window.dispatchEvent( new KeyboardEvent( down ? 'keydown' : 'keyup', { code, bubbles: true, cancelable: true } ) );
		w.__terr = ( x, z ) => f.terrainData.heightAt( x, z );
		w.__tele = ( x, z, yaw, pitch = 0 ) => { W.pos.set( x, w.__terr( x, z ), z ); W.vx = W.vz = W.vy = 0; W.speed = 0; W.grounded = true; W.yaw = yaw; W.pitch = pitch; W.keys.clear(); f.step( 1 / 60 ); }; // one frame after a teleport, so the camera is already there
		w.__toward = ( x, z, tx, tz ) => Math.atan2( - ( tx - x ), - ( tz - z ) );
		w.__rng = 777;
		// run n frames of dt seconds ( or jittered 8 to 50 ms ): returns per frame records
		w.__run = ( secs, dt, jit ) => {

			const rec = [];
			let t = 0;
			const cam = f.camera;
			while ( t < secs ) {

				let d = dt;
				if ( jit ) { w.__rng = ( w.__rng * 1664525 + 1013904223 ) >>> 0; d = 0.008 + 0.042 * ( w.__rng / 4294967296 ); }
				const px = W.pos.x, pz = W.pos.z, cx = cam.position.x, cy = cam.position.y, cz = cam.position.z;
				f.step( d );
				t += d;
				rec.push( { t, d, x: W.pos.x, z: W.pos.z, sp: W.speed, dist: Math.hypot( W.pos.x - px, W.pos.z - pz ), ex: cam.position.x, ey: cam.position.y, ez: cam.position.z, jump: Math.hypot( cam.position.x - cx, cam.position.y - cy, cam.position.z - cz ), bob: W.bobY, gh: w.__terr( cam.position.x, cam.position.z ) } );

			}

			return rec;

		};

	} );
	const run = ( secs, dt = 1 / 60, jit = false ) => page.evaluate( ( [ s, d, j ] ) => window.__run( s, d, j ), [ secs, dt, jit ] );
	const keys = ( list, down ) => page.evaluate( ( [ l, d ] ) => l.forEach( ( k ) => window.__key( k, d ) ), [ list, down ] );
	const tele = ( x, z, yaw, pitch = 0 ) => page.evaluate( ( a ) => window.__tele( ...a ), [ x, z, yaw, pitch ] );
	const facing = ( x, z, tx, tz ) => page.evaluate( ( a ) => window.__toward( ...a ), [ x, z, tx, tz ] );
	const seedFlight = ( ) => page.evaluate( () => {

		const r = window.cadMonkey.fieldScreen.result, u = new Uint32Array( new Float64Array( Array.from( r.samples ) ).buffer );
		let h = 2166136261;
		for ( let i = 0; i < u.length; i ++ ) { h ^= u[ i ]; h = Math.imul( h, 16777619 ) >>> 0; }
		for ( const ch of JSON.stringify( r.events ) ) { h ^= ch.charCodeAt( 0 ); h = Math.imul( h, 16777619 ) >>> 0; }
		return { hash: h, n: r.samples.length, events: r.events.length };

	} );
	const rocketGeo = () => page.evaluate( () => {

		const f = window.cadMonkey.field, g = f.rocket.group, L = f.rocketLength;
		const ax = { x: 0, y: 1, z: 0 }; const q = g.quaternion;
		const x = q.x, y = q.y, z = q.z, w = q.w;
		const dx = 2 * ( x * y - w * z ) * 1, dy = 1 - 2 * ( x * x + z * z ), dz = 2 * ( y * z + w * x ); void ax;
		return { ax: g.position.x, az: g.position.z, bx: g.position.x + dx * L, bz: g.position.z + dz * L, ay: g.position.y, by: g.position.y + dy * L, r: Math.max( f.rocketRadius || 0.025, 0.03 ), crash: f.crash.active };

	} );
	const segDist = ( g, x, z ) => {

		const abx = g.bx - g.ax, abz = g.bz - g.az, l2 = abx * abx + abz * abz;
		const t = l2 > 1e-9 ? Math.max( 0, Math.min( 1, ( ( x - g.ax ) * abx + ( z - g.az ) * abz ) / l2 ) ) : 0;
		return Math.hypot( x - ( g.ax + abx * t ), z - ( g.az + abz * t ) );

	};

	try {

		await page.setViewportSize( { width: 1280, height: 720 } );
		await page.evaluate( () => window.__booted );
		await page.locator( '#sample' ).click();
		await waitModel( 'sample_rocket.stl', 120000 );
		await page.evaluate( () => window.cadMonkey.idle() );
		await page.locator( '#left-tabs label:has(input[value=parts])' ).click().catch( () => {} );
		await page.locator( '#go' ).click();
		await phase( 'ready', 240000 );
		await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen; fs.setMotor( 'AeroTech_D15T_24' ); fs.launch.seed = 4242; fs.app.L.seed = 4242; const e = document.getElementById( 'f-ride' ); e.checked = false; e.dispatchEvent( new Event( 'change' ) ); } );
		await setTs( 8 ); await phase( 'ready', 240000 ); await setTs( 1 );
		await sleep( 400 );
		await install();
		await page.emulateMedia( { reducedMotion: 'reduce' } );

		// ---- entry and exit
		await page.evaluate( () => window.cadMonkey.field.setCamera( 'ground' ) );
		await page.mouse.click( 640, 360 ); // focus the page, not a control
		const seq = [ await name() ];
		for ( let i = 0; i < 4; i ++ ) { await press( 'c' ); seq.push( await name() ); }
		check( 'C cycles ground, onboard, chase, walk, ground', seq.join( ' ' ) === 'ground onboard chase walk ground', seq.join( ' ' ) );
		await page.evaluate( () => window.cadMonkey.field.setCamera( 'ground' ) );
		const g0 = await page.evaluate( () => { const g = window.cadMonkey.field.cameras.ground.pos; return [ g.x, g.z ]; } );
		await page.keyboard.down( 'w' );
		await sleep( 60 );
		await page.keyboard.up( 'w' );
		const ent = await page.evaluate( () => { const W = window.__W; return { n: window.cadMonkey.field.cameras.name, x: W.pos.x, z: W.pos.z }; } );
		check( 'a W key on the ground camera enters walk at the ground camera spot', ent.n === 'walk' && Math.hypot( ent.x - g0[ 0 ], ent.z - g0[ 1 ] ) < 0.5, `${ ent.n } at ${ ent.x.toFixed( 2 ) }, ${ ent.z.toFixed( 2 ) } vs ground ${ g0.map( ( v ) => v.toFixed( 2 ) ).join( ', ' ) }` );
		for ( const k of [ 'a', 's', 'd' ] ) {

			await page.evaluate( () => window.cadMonkey.field.setCamera( 'chase' ) );
			await page.keyboard.down( k ); await sleep( 40 ); await page.keyboard.up( k );
			check( `a ${ k.toUpperCase() } key on the chase camera enters walk`, ( await name() ) === 'walk' );

		}

		await page.evaluate( () => window.cadMonkey.field.stopLoop() );
		await page.evaluate( () => { const f = window.cadMonkey.field; f.cameras.walker.keys.clear(); f.step( 1 / 60 ); } );
		const pill = await page.evaluate( () => document.getElementById( 'f-cam' ).textContent );
		check( 'the pill reads Walking, WASD to move, Shift to run, C to switch', /^Walking, WASD to move, Shift to run, C to switch/.test( pill ), pill );

		// ---- eye height and speeds (reduced motion: no bob, so the height is exact)
		const start = await page.evaluate( () => { const W = window.__W; return { x: W.pos.x, z: W.pos.z }; } );
		const out0 = Math.hypot( start.x, start.z ) || 1;
		const yawAway = await facing( 0, 0, start.x / out0, start.z / out0 );
		await tele( start.x, start.z, yawAway );
		await keys( [ 'KeyW' ], true );
		let walked = [];
		for ( let k = 0; k < 40; k ++ ) { walked = walked.concat( await run( 1, 1 / 30 ) ); const d = Math.hypot( walked[ walked.length - 1 ].x - start.x, walked[ walked.length - 1 ].z - start.z ); if ( d >= 30 ) break; }
		await keys( [ 'KeyW' ], false );
		const dist30 = Math.hypot( walked[ walked.length - 1 ].x - start.x, walked[ walked.length - 1 ].z - start.z );
		const eyeErr = Math.max( ...walked.map( ( r ) => Math.abs( r.ey - ( r.gh + 1.65 ) ) ) );
		check( 'eye height within 1 cm of terrain + 1.65 m over a 30 m walk', dist30 >= 30 && eyeErr <= 0.01, `${ dist30.toFixed( 1 ) } m walked, worst error ${ ( eyeErr * 1000 ).toFixed( 2 ) } mm` );
		const afterRamp = walked.filter( ( r ) => r.t > 0.5 );
		const vWalk = afterRamp.reduce( ( a, r ) => a + r.dist, 0 ) / afterRamp.reduce( ( a, r ) => a + r.d, 0 );
		const spMin = Math.min( ...afterRamp.map( ( r ) => r.sp ) ), spMax = Math.max( ...afterRamp.map( ( r ) => r.sp ) );
		check( 'walk speed within 5% of 1.4 m/s after the ramp', Math.abs( vWalk / 1.4 - 1 ) < 0.05 && spMin > 1.33 && spMax < 1.47, `mean ${ vWalk.toFixed( 3 ) }, range ${ spMin.toFixed( 3 ) } to ${ spMax.toFixed( 3 ) }` );
		const ramp = walked.find( ( r ) => r.sp >= 1.4 * 0.999 );
		check( 'the ramp to walking speed takes about 0.25 s', ramp && ramp.t > 0.1 && ramp.t < 0.4, ramp ? ramp.t.toFixed( 3 ) + ' s' : 'never' );
		await tele( start.x, start.z, yawAway );
		await keys( [ 'KeyW', 'ShiftLeft' ], true );
		let ran = [];
		for ( let k = 0; k < 8; k ++ ) ran = ran.concat( await run( 1, 1 / 30 ) );
		await keys( [ 'KeyW', 'ShiftLeft' ], false );
		const ar = ran.filter( ( r ) => r.t > 0.5 );
		const vRun = ar.reduce( ( a, r ) => a + r.dist, 0 ) / ar.reduce( ( a, r ) => a + r.d, 0 );
		const rMin = Math.min( ...ar.map( ( r ) => r.sp ) ), rMax = Math.max( ...ar.map( ( r ) => r.sp ) );
		check( 'run speed within 5% of 5.5 m/s after the ramp', Math.abs( vRun / 5.5 - 1 ) < 0.05 && rMin > 5.2 && rMax < 5.8, `mean ${ vRun.toFixed( 3 ) }, range ${ rMin.toFixed( 3 ) } to ${ rMax.toFixed( 3 ) }` );
		check( 'a 250 m jog takes under a minute', 250 / vRun < 60, ( 250 / vRun ).toFixed( 1 ) + ' s' );
		const runEyeErr = Math.max( ...ran.map( ( r ) => Math.abs( r.ey - ( r.gh + 1.65 ) ) ) );
		check( 'eye height within 1 cm of terrain + 1.65 m while running', runEyeErr <= 0.01, ( runEyeErr * 1000 ).toFixed( 2 ) + ' mm' );
		// a jump comes back down to the terrain
		await tele( start.x, start.z, yawAway );
		await keys( [ 'Space' ], true ); const hop = await run( 0.1, 1 / 60 ); await keys( [ 'Space' ], false );
		const hop2 = hop.concat( await run( 1, 1 / 60 ) );
		const apex = Math.max( ...hop2.map( ( r ) => r.ey - ( r.gh + 1.65 ) ) ), last = hop2[ hop2.length - 1 ];
		check( 'Space jumps a small hop and lands back at eye height', apex > 0.15 && apex < 0.45 && Math.abs( last.ey - ( last.gh + 1.65 ) ) < 0.005, `apex ${ ( apex * 100 ).toFixed( 0 ) } cm` );

		// ---- head bob
		await page.emulateMedia( { reducedMotion: 'no-preference' } );
		const bobOf = async ( shift ) => {

			await tele( start.x, start.z, yawAway );
			await keys( shift ? [ 'KeyW', 'ShiftLeft' ] : [ 'KeyW' ], true );
			const r = await run( 4, 1 / 120 );
			await keys( [ 'KeyW', 'ShiftLeft' ], false );
			const a = r.filter( ( x ) => x.t > 1 );
			const off = a.map( ( x ) => x.ey - ( x.gh + 1.65 ) );
			const pp = Math.max( ...off ) - Math.min( ...off );
			const ups = []; for ( let i = 1; i < off.length; i ++ ) if ( off[ i - 1 ] < 0 && off[ i ] >= 0 ) ups.push( a[ i ].t );
			return { pp, hz: ( ups.length - 1 ) / ( ups[ ups.length - 1 ] - ups[ 0 ] ) };

		};

		const bw = await bobOf( false ), br = await bobOf( true );
		check( 'walking head bob is about 2 cm at about 1.8 Hz', bw.pp > 0.015 && bw.pp < 0.025 && Math.abs( bw.hz - 1.8 ) < 0.2, `${ ( bw.pp * 100 ).toFixed( 2 ) } cm peak to peak, ${ bw.hz.toFixed( 2 ) } Hz` );
		check( 'running head bob is about 4 cm at about 2.8 Hz', br.pp > 0.03 && br.pp < 0.05 && Math.abs( br.hz - 2.8 ) < 0.3, `${ ( br.pp * 100 ).toFixed( 2 ) } cm peak to peak, ${ br.hz.toFixed( 2 ) } Hz` );
		await page.emulateMedia( { reducedMotion: 'reduce' } );
		const bn = await bobOf( true );
		check( 'prefers-reduced-motion turns the bob off', bn.pp < 0.0005, ( bn.pp * 1000 ).toFixed( 3 ) + ' mm' );

		// ---- no camera jump at a jittered frame time, with the view turning while it runs
		await tele( start.x, start.z, yawAway );
		await keys( [ 'KeyW', 'ShiftLeft' ], true );
		let jr = [];
		for ( let k = 0; k < 8; k ++ ) { await page.evaluate( ( d ) => { window.__W.yaw += d; }, 0.35 ); jr = jr.concat( await run( 1, 0, true ) ); }
		await keys( [ 'KeyW', 'ShiftLeft' ], false );
		const mj = Math.max( ...jr.map( ( r ) => r.jump ) );
		check( 'no camera jump over 0.5 m between consecutive frames (jittered 8 to 50 ms)', mj < 0.5 && jr.length > 150, `max ${ mj.toFixed( 3 ) } m over ${ jr.length } frames` );

		// ---- collisions on the pad
		const pad = await page.evaluate( () => { const p = window.cadMonkey.field.pad, c = p.controllerPosition(); return { x: p.group.position.x, z: p.group.position.z, cx: c.x, cz: c.z }; } );
		const charge = async ( x0, z0, tx, tz, secs, shift = true ) => {

			await tele( x0, z0, await facing( x0, z0, tx, tz ) );
			await keys( shift ? [ 'KeyW', 'ShiftLeft' ] : [ 'KeyW' ], true );
			const r = await run( secs, 1 / 60 );
			await keys( [ 'KeyW', 'ShiftLeft' ], false );
			return r;

		};

		const cn = Math.hypot( pad.cx - pad.x, pad.cz - pad.z ) || 1, ux = - ( pad.cx - pad.x ) / cn, uz = - ( pad.cz - pad.z ) / cn; // the side away from the controller
		const ra = await charge( pad.x + ux * 5, pad.z + uz * 5, pad.x, pad.z, 4 );
		const minPad = Math.min( ...ra.map( ( r ) => Math.hypot( r.x - pad.x, r.z - pad.z ) ) );
				check( 'cannot walk through the pad, rod or rocket on the rod (run straight at it)', minPad >= 0.43 && ra.every( ( r ) => r.dist < 0.1 ), `closest ${ minPad.toFixed( 3 ) } m (cylinder 0.2 + body 0.25)` );
		const rb = await charge( pad.cx + 3, pad.cz + 2, pad.cx, pad.cz, 3 );
		const minCtl = Math.min( ...rb.map( ( r ) => Math.hypot( r.x - pad.cx, r.z - pad.cz ) ) );
		check( 'cannot walk through the controller', minCtl >= 0.36, `closest ${ minCtl.toFixed( 3 ) } m` );
		const rr = await charge( pad.x - 5, pad.z, pad.x, pad.z, 3, false );
		check( 'walking at the pad slows to a stop at its edge (no pass through, no tunnelling)', Math.hypot( rr[ rr.length - 1 ].x - pad.x, rr[ rr.length - 1 ].z - pad.z ) >= 0.43 && rr[ rr.length - 1 ].x < pad.x, '' );

		// ---- shot 1: walking at the pad, looking at the rocket
		const rk = await rocketGeo();
		await page.evaluate( () => { const f = window.cadMonkey.field; f.cameras.walker.keys.clear(); } );
		await page.evaluate( () => window.cadMonkey.field.cameras.cut() );
		const sx = pad.x + 3.2, sz = pad.z + 3.0;
		await tele( sx, sz, await facing( sx, sz, rk.ax, rk.az ), - 0.33 );
		await keys( [ 'KeyW' ], true );
		await run( 0.8, 1 / 60 );
		await page.evaluate( () => { window.__W.pitch = - 0.36; } );
		await page.evaluate( () => window.cadMonkey.field.start() );
		await sleep( 300 );
		await page.evaluate( () => { window.__W.keys.clear(); } );
		await sleep( 700 );
		await shot( 'walk_pad' );
		await page.evaluate( () => window.cadMonkey.field.stopLoop() );
		await keys( [ 'KeyW' ], false );

		// ---- shot 2: mid run across the field
		await tele( 120, 90, await facing( 120, 90, 300, 40 ) , 0.02 );
		await keys( [ 'KeyW', 'ShiftLeft' ], true );
		await page.evaluate( () => window.cadMonkey.field.start() );
		await sleep( 1500 );
		await shot( 'walk_run' );
		await page.evaluate( () => window.cadMonkey.field.stopLoop() );
		await keys( [ 'KeyW', 'ShiftLeft' ], false );

		// ---- flight A: no walking. Camera chase, seed fixed
		const fly = async ( walkDuring ) => {

			await page.evaluate( () => window.cadMonkey.field.start() );
			await page.evaluate( () => { const f = window.cadMonkey.field; f.setCamera( 'walk' ); window.__W.keys.clear(); } );
			await page.locator( '.keysw' ).click();
			await sleep( 400 );
			await setTs( 4 );
			await page.evaluate( () => { window.__w0 = { x: window.__W.pos.x, z: window.__W.pos.z }; } );
			await page.locator( '#dome' ).click();
			if ( walkDuring ) {

				await page.evaluate( () => { const W = window.__W; W.yaw = Math.atan2( - 1, - 0.3 ); } );
				await page.keyboard.down( 'Shift' ); await page.keyboard.down( 'w' );

			}

			await phase( 'result', 300000 );
			if ( walkDuring ) { await page.keyboard.up( 'w' ); await page.keyboard.up( 'Shift' ); }
			await setTs( 1 );

		};

		await page.emulateMedia( { reducedMotion: 'no-preference' } );
		await tele( 0, 0, 0 ); // overwritten below by the arming state
		await fly( false );
		const hashA = await seedFlight();
		const landed = await page.evaluate( () => ( { cam: window.cadMonkey.field.cameras.name, t: window.cadMonkey.field.flight.t, la: window.cadMonkey.field.flight.landedAt, d: window.cadMonkey.field.flight.duration } ) );
		check( 'flight A ends with a landing', landed.t >= landed.la - 1e-6 || landed.t >= landed.d - 1e-6, JSON.stringify( landed ) );

		// ---- after landing: readout, bearing, listener, collision with the landed rocket, shot 3
		await page.evaluate( () => window.cadMonkey.field.setCamera( 'walk' ) );
		await page.evaluate( () => window.cadMonkey.field.stopLoop() );
		const lg = await rocketGeo();
		const mx = ( lg.ax + lg.bx ) / 2, mz = ( lg.az + lg.bz ) / 2;
		// a spot 250 m out, then jog to it
		const ang = 0.7, fx = mx + Math.cos( ang ) * 120, fz = mz + Math.sin( ang ) * 120;
		await tele( fx, fz, await facing( fx, fz, mx, mz ) );
		await run( 0.5, 1 / 60 );
		const rd1 = await page.evaluate( () => ( { txt: document.getElementById( 'f-walk-t' ) ? document.getElementById( 'f-walk-t' ).textContent : null, info: window.__W.info.rocket, cam: window.cadMonkey.field.camera.position.toArray(), aud: Object.assign( {}, window.cadMonkey.fieldScreen.audio.listener ) } ) );
		const act1 = Math.hypot( rd1.cam[ 0 ] - mx, rd1.cam[ 2 ] - mz );
		const m1 = rd1.txt && /Rocket (\d+) m/.exec( rd1.txt );
		check( 'after landing the pill shows Rocket distance within 1 m of the real one (far)', m1 && Math.abs( Number( m1[ 1 ] ) - act1 ) <= 1, `pill "${ rd1.txt }" actual ${ act1.toFixed( 1 ) } m` );
		check( 'the bearing arrow points at the rocket (straight ahead is 0)', rd1.info && Math.abs( rd1.info.bearing ) < 0.05, rd1.info ? rd1.info.bearing.toFixed( 3 ) + ' rad' : 'none' );
		check( 'the audio listener follows the walker', Math.hypot( rd1.aud.x - rd1.cam[ 0 ], rd1.aud.y - rd1.cam[ 1 ], rd1.aud.z - rd1.cam[ 2 ] ) < 0.3, JSON.stringify( rd1.aud ) );
		// turn 90 degrees right: the arrow swings to the left
		await page.evaluate( () => { window.__W.yaw -= Math.PI / 2; } );
		await run( 0.3, 1 / 60 );
		const rd2 = await page.evaluate( () => window.__W.info.rocket );
		check( 'turning right 90 degrees puts the rocket 90 degrees to the left', rd2 && Math.abs( rd2.bearing + Math.PI / 2 ) < 0.08, rd2 ? rd2.bearing.toFixed( 3 ) : 'none' );
		await page.evaluate( ( [ x, z ] ) => { const W = window.__W; W.yaw = Math.atan2( - ( x - W.pos.x ), - ( z - W.pos.z ) ); }, [ mx, mz ] );
		await keys( [ 'KeyW', 'ShiftLeft' ], true );
		let jog = [];
		for ( let k = 0; k < 60; k ++ ) { jog = jog.concat( await run( 1, 1 / 30 ) ); const l = jog[ jog.length - 1 ]; if ( segDist( lg, l.x, l.z ) < 1.5 ) break; }
		await keys( [ 'KeyW', 'ShiftLeft' ], false );
		const tJog = jog.reduce( ( q, r ) => q + r.d, 0 );
		check( 'a 120 m jog to the landed rocket takes under a minute', tJog < 60 && segDist( lg, jog[ jog.length - 1 ].x, jog[ jog.length - 1 ].z ) < 1.5, tJog.toFixed( 1 ) + ' s' );
		// straight through the rocket
		const minSeg = [];
		for ( const side of [ 1, - 1 ] ) {

			const dx = - ( lg.bz - lg.az ), dz = lg.bx - lg.ax, dl = Math.hypot( dx, dz ) || 1;
			const x0 = mx + side * dx / dl * 6, z0 = mz + side * dz / dl * 6;
			const r = await charge( x0, z0, mx, mz, 3 );
			minSeg.push( Math.min( ...r.map( ( q ) => segDist( lg, q.x, q.z ) ) ) );

		}

		check( 'cannot walk through the landed rocket (run at its middle from both sides)', ! lg.crash && Math.min( ...minSeg ) >= lg.r + 0.25 - 0.01, `closest ${ minSeg.map( ( v ) => v.toFixed( 3 ) ).join( ', ' ) } m (limit ${ ( lg.r + 0.24 ).toFixed( 3 ) })` );
		// standing over it
		const ox = mx + Math.cos( 2.2 ) * 1.4, oz = mz + Math.sin( 2.2 ) * 1.4;
		await tele( ox, oz, await facing( ox, oz, mx, mz ), - 0.75 );
		await run( 0.8, 1 / 60 );
		const rd3 = await page.evaluate( () => ( { txt: document.getElementById( 'f-walk-t' ).textContent, cam: window.cadMonkey.field.camera.position.toArray() } ) );
		const act3 = Math.hypot( rd3.cam[ 0 ] - mx, rd3.cam[ 2 ] - mz ), m3 = /Rocket (\d+) m/.exec( rd3.txt );
		check( 'standing by the landed rocket the readout matches within 1 m', m3 && Math.abs( Number( m3[ 1 ] ) - act3 ) <= 1, `pill "${ rd3.txt }" actual ${ act3.toFixed( 2 ) } m` );
		await page.evaluate( () => window.cadMonkey.field.start() );
		await sleep( 900 );
		await shot( 'walk_landed' );
		await page.evaluate( () => window.cadMonkey.field.stopLoop() );

		// ---- flight B: the same seed, walking the whole flight
		await page.evaluate( () => window.cadMonkey.fieldScreen.again( false ) );
		await phase( 'ready', 120000 ).catch( async () => { await setTs( 8 ); await phase( 'ready', 240000 ); await setTs( 1 ); } );
		await sleep( 600 );
		await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen; if ( fs.launch.seed !== 4242 ) { fs.launch.seed = 4242; fs.app.L.seed = 4242; } } );
		await tele( 0, 0, 0 );
		await page.evaluate( () => window.cadMonkey.field.start() );
		await sleep( 300 );
		await fly( true );
		const hashB = await seedFlight();
		const walkedB = await page.evaluate( () => ( { cam: window.cadMonkey.field.cameras.name, d: Math.hypot( window.__W.pos.x - window.__w0.x, window.__W.pos.z - window.__w0.z ) } ) );
		check( 'the person really walked during flight B (camera stayed walk, moved 10 m or more)', walkedB.cam === 'walk' && walkedB.d >= 10, JSON.stringify( walkedB ) );
		check( 'the flight result for the same seed is identical with and without walking', hashA.hash === hashB.hash && hashA.n === hashB.n && hashA.events === hashB.events, `A ${ JSON.stringify( hashA ) } B ${ JSON.stringify( hashB ) }` );

	} catch ( e ) {

		check( 'walk drive', false, String( e && e.stack || e ).slice( 0, 700 ) );

	}

	await page.evaluate( ( c ) => { window.__result = { checks: c }; }, checks );

}
