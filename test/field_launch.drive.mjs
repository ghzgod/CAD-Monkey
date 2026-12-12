// The launch: the 3, 2, 1 count, the camera that stays as chosen, the C key after clicks, and one ignition spark burst.
//  - C cycles the camera on the pad, after clicking the arming key, a toggle, a radio, the Launch button, in flight and on the result screen
//  - no igniter spark or fizz while the key is armed or while counting, only at ignition
//  - 3, 2, 1 appear in order at one second each, ignition lands on the beat (about 3.0 s), Esc or a second Launch aborts
//  - ground camera: dragged 90 degrees off, the view centres on the rocket within 1.8 s with no overshoot; undragged, it never loses the rocket
//  - each camera chosen on the pad (ground, chase, rocketcam) is still that camera at T+0.1 s, T+1 s and at the ejection
// Run: node test/run.mjs field_launch
import { resolve } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';

export const timeoutMs = 900000;

export default async function drive( page, { root } ) {

	const out = resolve( root, 'test/.shots/field/launch' );
	mkdirSync( out, { recursive: true } );
	const checks = [];
	const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
	const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
	const phase = ( p, timeout = 240000 ) => page.waitForFunction( ( x ) => window.cadMonkey.fieldScreen.phase === x, p, { timeout } );
	const setTs = ( s ) => page.evaluate( ( x ) => window.cadMonkey.field.setTimeScale( x ), s );
	const name = () => page.evaluate( () => window.cadMonkey.field.cameras.name );
	const shot = ( n ) => page.screenshot( { path: `${ out }/${ n }.jpg`, type: 'jpeg', quality: 72 } );
	page.on( 'pageerror', ( e ) => console.log( 'PAGEERR', String( e ).slice( 0, 300 ) ) );
	const since = () => page.evaluate( () => performance.now() - window.__t0 );
	const waitSince = async ( ms ) => { for ( ;; ) { const w = await since(); if ( w >= ms ) return w; await sleep( Math.min( 60, ms - w ) ); } };
	const step = ( m ) => console.log( 'STEP ' + m );
	const press = async ( key ) => { await page.keyboard.press( key ); await sleep( 60 ); };

	try {

		page.setDefaultTimeout( 120000 ); // a shared, loaded machine
		await page.setViewportSize( { width: 1280, height: 720 } );
		await page.evaluate( () => window.__booted );
		await page.locator( '#sample' ).click();
		await page.waitForFunction( () => document.body.dataset.screen === 'hangar' && window.cadMonkey.app.model && window.cadMonkey.app.model.fileName === 'sample_rocket.stl', null, { timeout: 120000 } );
		await page.evaluate( () => window.cadMonkey.idle() );
		await page.locator( '#left-tabs label:has(input[value=parts])' ).click().catch( () => {} );
		await page.locator( '#go' ).click();
		await phase( 'ready', 240000 );
		await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen; fs.setMotor( 'AeroTech_D15T_24' ); fs.launch.seed = 1234; fs.app.L.seed = 1234; } );
		const rd = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen; return { on: document.getElementById( 'f-ride' ).checked, riding: !! fs._riding, grip: !! ( fs.monkey && fs.monkey.riding ), y: fs.mOn ? fs.monkey.root.position.y : 0 }; } );
		check( 'ride defaults off: the monkey is on the grass, not on the rocket', ! rd.on && ! rd.riding && ! rd.grip && rd.y < 0.05, JSON.stringify( rd ) );
		await page.evaluate( () => { const e = document.getElementById( 'f-ride' ); e.checked = false; e.dispatchEvent( new Event( 'change' ) ); } );
		await setTs( 8 ); await phase( 'ready', 240000 ); await setTs( 1 );
		await sleep( 500 );

		// spark and fizz counters
		await page.evaluate( () => {

			const fs = window.cadMonkey.fieldScreen, f = fs.field;
			window.__lt = []; try { new PerformanceObserver( ( l ) => { for ( const e of l.getEntries() ) window.__lt.push( [ e.startTime, e.duration, fs.phase ] ); } ).observe( { entryTypes: [ 'longtask' ] } ); } catch ( _ ) { /* no long task entries */ }
			window.__sp = []; window.__ign = []; window.__sr = []; window.__num = []; window.__fz = [];
			const fz = f.pad.fuse, fzu = fz.update.bind( fz ); fz.update = ( dt ) => { fzu( dt ); const bd = fz.beadWorld( 0 ), en = fz.endWorld( 0 ); window.__fz.push( [ performance.now(), fz.state, fz.p, bd && en ? bd.distanceTo( en ) : - 1, f.plume.sparks.filter( ( q ) => q.alive ).length ] ); };
			const sc0 = fs.showCount.bind( fs ); fs.showCount = ( n ) => { window.__num.push( [ String( n ), performance.now() ] ); return sc0( n ); };
			const sf = fs.startFlight.bind( fs ); fs.startFlight = ( ...x ) => { window.__ign.push( performance.now() ); return sf( ...x ); };
			const a = f.plume.igniterSpark.bind( f.plume ); f.plume.igniterSpark = ( ...x ) => { window.__sp.push( [ 'spark', performance.now(), x[ 0 ].x, x[ 0 ].y, x[ 0 ].z ] ); return a( ...x ); };
			const b = fs.audio.fizz.bind( fs.audio ); fs.audio.fizz = ( ...x ) => { window.__sp.push( [ 'fizz', performance.now() ] ); return b( ...x ); };

		} );

		// ---- the C key on the pad: before arming, then after clicking each kind of control
		const cycle = async ( label ) => {

			const a = await name(); await press( 'c' ); const b = await name();
			check( 'C changes the camera ' + label, a !== b, a + ' -> ' + b );

		};

		await cycle( 'on the pad before anything is clicked' );
		await cycle( 'on the pad (second press)' );
		await cycle( 'on the pad (third press)' );
		await cycle( 'on the pad (fourth press, back to the start)' );
		check( 'four C presses return to the ground camera on the pad', ( await name() ) === 'ground', await name() );
		await page.locator( '.keysw' ).click(); // the arming checkbox
		await sleep( 300 );
		await cycle( 'after clicking the arming key' );
		await page.locator( '.toggle:has(#f-ride)' ).click().catch( () => {} );
		await cycle( 'after clicking a side-panel toggle' );
		await page.locator( '#f-deploy label' ).first().click().catch( () => {} );
		await cycle( 'after clicking a radio in the panel' );
		await cycle( 'again (third camera)' );
		await page.evaluate( () => window.cadMonkey.field.setCamera( 'ground' ) );
		await page.evaluate( () => { const e = document.getElementById( 'f-ride' ); e.checked = false; e.dispatchEvent( new Event( 'change' ) ); } ).catch( () => {} );

		// ---- armed: no sparks or fizz for 3 s
		let hopMax = 0;
		for ( let i = 0; i < 30; i ++ ) { await sleep( 100 ); hopMax = Math.max( hopMax, await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen; return fs.mOn ? fs.monkey.root.position.y - fs.monkey.groundAt( fs.monkey.root.position.x, fs.monkey.root.position.z ) : 1; } ) ); }
		check( 'armed with the ride off: the monkey hops on the grass (root leaves the ground)', hopMax > 0.08, hopMax.toFixed( 3 ) + ' m' );
		const armedCalls = await page.evaluate( () => window.__sp.length );
		check( 'no igniter spark or fizz while the key is armed (3 s)', armedCalls === 0, armedCalls + ' calls' );
		const quiet = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen; return { sparks: fs.field.plume.sparks.filter( ( q ) => q.alive ).length, sounds: fs.audio.log.filter( ( e ) => e.type === 'fizz' || e.type === 'fuse' ).length, state: fs.field.pad.fuse.state, lit: window.__fz.filter( ( r ) => r[ 1 ] !== 'unlit' ).length }; } );
		check( 'armed for 3 s: zero sparks alive, no fizz or fuse sound recorded, the lead unlit', quiet.sparks === 0 && quiet.sounds === 0 && quiet.state === 'unlit' && quiet.lit === 0, JSON.stringify( quiet ) );

		// ---- abort by Esc, and by a second Launch, with C pressed during the count
		// one in-page script, so a loaded machine cannot stretch the gaps between the steps: click Launch, read the count, press C on the
		// focused Launch button, then Esc
		const ab = await page.evaluate( async () => {

			const w = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
			const fs = window.cadMonkey.fieldScreen, C = fs.field.cameras, dome = document.getElementById( 'dome' );
			const key = ( code, t ) => t.dispatchEvent( new KeyboardEvent( 'keydown', { code, key: code === 'Escape' ? 'Escape' : 'c', bubbles: true } ) );
			window.__t0 = performance.now();
			const before = { name: C.name, pos: C.ground.pos.toArray(), auto: C.autoTrack };
			dome.click(); dome.focus();
			await w( 400 );
			const during = { ph: fs.phase, txt: document.getElementById( 'f-count' ).textContent, hid: document.getElementById( 'f-count' ).hidden, same: C.name === before.name && C.autoTrack === before.auto && C.ground.pos.toArray().every( ( v, i ) => Math.abs( v - before.pos[ i ] ) < 1e-6 ) };
			const a = C.name; key( 'KeyC', dome ); const b = C.name;
			key( 'KeyC', dome ); key( 'KeyC', dome ); key( 'KeyC', dome );
			key( 'Escape', dome );
			await w( 200 );
			const esc = { ph: fs.phase, hid: document.getElementById( 'f-count' ).hidden, key: document.getElementById( 'key' ).checked };
			return { during, a, b, esc };

		} );
		check( 'the Launch button starts the count and leaves her camera as it was (same view, same place, same tracking)', ab.during.ph === 'countdown' && ! ab.during.hid && /^[123]$/.test( ab.during.txt ) && ab.during.same, JSON.stringify( ab.during ) );
		check( 'C changes the camera during the count with the Launch button focused', ab.a !== ab.b, ab.a + ' -> ' + ab.b );
		check( 'Esc aborts the count: back to armed, the numeral gone, the key still armed', ab.esc.ph === 'armed' && ab.esc.hid && ab.esc.key, JSON.stringify( ab.esc ) );
		await sleep( 3300 );
		check( 'after an abort no flight starts', ( await page.evaluate( () => window.cadMonkey.fieldScreen.phase ) ) === 'armed' );
		const ab2 = await page.evaluate( async () => {

			const w = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
			window.__t0 = performance.now();
			document.getElementById( 'dome' ).click();
			await w( 700 );
			document.getElementById( 'dome' ).click();
			await w( 200 );
			return window.cadMonkey.fieldScreen.phase;

		} );
		check( 'a second Launch press aborts the count', ab2 === 'armed', ab2 );
		await sleep( 3200 );
		check( 'after the second abort no flight starts', ( await page.evaluate( () => window.cadMonkey.fieldScreen.phase ) ) === 'armed' );
		check( 'no spark or fizz through the aborted counts', ( await page.evaluate( () => window.__sp.length ) ) === 0, ( await page.evaluate( () => window.__sp.length ) ) + ' calls' );

		// ---- the fuse: Launch lights it, the bead crawls to the nozzle, an abort puts it out and the lead is fresh again
		await page.evaluate( () => {

			window.__fz.length = 0;
			const fs = window.cadMonkey.fieldScreen, f = fs.field, C = f.cameras, g = C.ground, V = g.pos.constructor;
			// a close view of the pad base, held every frame while the shots are taken (the operator's place is put back after)
			window.__gsave = { pos: g.pos.clone(), yaw: g.yaw, pitch: g.pitch, fov: g.fov };
			window.__hold = true;
			const hold = () => {

				if ( ! window.__hold ) return;
				C.setAutoTrack( false );
				const base = f.pad.rodBase(), p = new V( base.x + 0.05, base.y + 0.03, base.z + 0.09 ), t = new V( base.x + 0.012, base.y + 0.002, base.z + 0.006 ), d = t.clone().sub( p );
				g.pos.copy( p ); g.yaw = Math.atan2( - d.x, - d.z ); g.pitch = Math.atan2( d.y, Math.hypot( d.x, d.z ) ); g.fov = 18;
				requestAnimationFrame( hold );

			};

			window.__t0 = performance.now();
			document.getElementById( 'dome' ).click();
			hold();

		} );
		mkdirSync( resolve( root, 'test/.shots/field' ), { recursive: true } );
		for ( const ms of [ 900, 1800, 2500 ] ) { await sleep( Math.max( 0, ms - ( await since() ) ) ); await page.evaluate( () => { document.getElementById( 'app' ).style.visibility = 'hidden'; } ); await page.screenshot( { path: resolve( root, `test/.shots/field/fuse_${ ms }.png` ) } ); await page.evaluate( () => { document.getElementById( 'app' ).style.visibility = ''; } ); }
		const fzAlive = await page.evaluate( () => window.__fz.filter( ( r ) => r[ 1 ] === 'burning' ) );
		const fzp = fzAlive.map( ( r ) => r[ 2 ] );
		check( 'the bead advances monotonically along the lead through the count', fzp.length > 20 && fzp.every( ( v, i ) => i === 0 || v >= fzp[ i - 1 ] ) && fzp[ fzp.length - 1 ] > 0.5, fzp.length + ' frames, p ' + fzp[ 0 ] + ' to ' + fzp[ fzp.length - 1 ] );
		check( 'the bead never reaches the nozzle before ignition (still burning, 0.5 mm or more short)', fzAlive.every( ( r ) => r[ 2 ] < 1 && r[ 3 ] > 0.0005 ), 'closest ' + Math.min( ...fzAlive.map( ( r ) => r[ 3 ] ) ).toFixed( 4 ) + ' m' );
		check( 'sparks trickle from the bead while it burns, a few at a time', fzAlive.some( ( r ) => r[ 4 ] > 0 ) && Math.max( ...fzAlive.map( ( r ) => r[ 4 ] ) ) < 40, 'peak alive ' + Math.max( ...fzAlive.map( ( r ) => r[ 4 ] ) ) );
		const fuseSound = await page.evaluate( () => window.cadMonkey.fieldScreen.audio.log.filter( ( e ) => e.type === 'fuse' ).length );
		check( 'a fuse hiss is recorded while it burns', fuseSound > 3, fuseSound + ' grains' );
		await page.evaluate( () => document.getElementById( 'dome' ).click() ); // abort
		await sleep( 700 );
		const af = await page.evaluate( () => { window.__hold = false; const fs = window.cadMonkey.fieldScreen, fz = fs.field.pad.fuse; return { ph: fs.phase, state: fz.state, p: fz.p, burn: fz.mat.uniforms.burn.value, sparks: fs.field.plume.sparks.filter( ( q ) => q.alive ).length, beads: fz.beads.filter( ( b ) => b.visible ).length, voices: fs.audio.fuseV ? fs.audio.fuseV.size : 0 }; } );
		check( 'after an abort no sparks are alive, the bead is gone, the hiss is silent and the lead is unburnt', af.ph === 'armed' && af.state === 'unlit' && af.p === 0 && af.burn === 0 && af.sparks === 0 && af.beads === 0, JSON.stringify( af ) );
		await page.evaluate( () => { const C = window.cadMonkey.field.cameras, g = C.ground, s = window.__gsave; g.pos.copy( s.pos ); g.yaw = s.yaw; g.pitch = s.pitch; g.fov = s.fov; C.setAutoTrack( true ); window.__sp.length = 0; window.__fz.length = 0; } );
		await sleep( 3200 );

		// ---- full launches
		let first = true;
		for ( const sc of [ { id: 'ground', cam: 'ground' }, { id: 'drag', cam: 'ground', drag: true }, { id: 'chase', cam: 'chase' }, { id: 'onboard', cam: 'onboard' } ] ) {

			if ( ! first ) {

				await page.locator( '#r-again' ).click(); await phase( 'ready', 120000 );
				await page.evaluate( () => { const e = document.getElementById( 'f-ride' ); if ( e.checked ) { e.checked = false; e.dispatchEvent( new Event( 'change' ) ); } } );
				await setTs( 8 ); await phase( 'ready', 120000 ); await setTs( 1 );
				await page.locator( '.keysw' ).click(); await sleep( 400 );

			}

			first = false;
			step( sc.id + ': start' );
			await page.evaluate( ( c ) => window.cadMonkey.field.setCamera( c ), sc.cam );
			await page.evaluate( () => {

				window.__rec = []; window.__t0 = performance.now(); window.__stop = false; window.__sp.length = 0;
				const tick = () => {

					const fs = window.cadMonkey.fieldScreen, f = fs.field, C = f.cameras, cam = f.camera, V = cam.position.constructor;
					cam.updateMatrixWorld( true );
					const mid = C._mid( new V() ), p = mid.clone().project( cam );
					const l = mid.clone().sub( cam.position ).applyQuaternion( cam.quaternion.clone().invert() );
					window.__rec.push( {
						w: performance.now() - window.__t0, ph: fs.phase, txt: document.getElementById( 'f-count' ).hidden ? '' : document.getElementById( 'f-count' ).textContent, name: C.name,
						ex: Math.atan2( l.x, - l.z ), ey: Math.atan2( l.y, - l.z ), front: l.z < 0, ndc: [ p.x, p.y ], cuts: f.cuts || 0, ct: C.time, ft: f.flight ? f.flight.t : - 1, ej: f.flight ? f.flight.ejectedAt : 0, fov: cam.fov,
					} );
					if ( ! window.__stop ) requestAnimationFrame( tick );

				};

				requestAnimationFrame( tick );

			} );
			await page.evaluate( async () => { await window.cadMonkey.fieldScreen.ensureSim(); } ); // the sim is ready before the press, as it is in use (the worker prewarms)
			await page.evaluate( () => { window.__rec.length = 0; window.__t0 = performance.now(); window.__sp.length = 0; window.__fz.length = 0; window.__ign.length = 0; window.__sr.length = 0; window.__num.length = 0; window.__lt.length = 0; } );
			step( sc.id + ': pressing Launch' );
			const start = await name();
			// the view dragged 90 degrees off the rocket (from the operator's position), then Launch in the same frame
			await page.evaluate( ( drag ) => {

				if ( drag ) {

					const C = window.cadMonkey.field.cameras; C.deployTripod();
					const g = C.ground, V = g.pos.constructor, dv = C._mid( new V() ).sub( g.pos );
					g.yaw = Math.atan2( - dv.x, - dv.z ) + Math.PI / 2; g.pitch = 0; g.fov = 20;
					C.setAutoTrack( false );

				}

				window.__t0 = performance.now();
				document.getElementById( 'dome' ).click();
				const fsx = window.cadMonkey.fieldScreen; if ( fsx.simPromise ) fsx.simPromise.then( () => window.__sr.push( performance.now() ) );

			}, !! sc.drag );
			const shots = sc.id === 'drag' ? [ 150, 600, 1200, 2600 ] : [ 600, 1600, 2600 ];
			for ( const ms of shots ) { await waitSince( ms ); await shot( `${ sc.id }_count_${ String( ms ).padStart( 4, '0' ) }` ); }
			step( sc.id + ': counted' );
			await page.waitForFunction( () => window.cadMonkey.fieldScreen.phase === 'flight', null, { timeout: 20000 } ).catch( async ( e ) => { throw new Error( 'no ignition: ' + JSON.stringify( await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen; return { ph: fs.phase, t: performance.now() - window.__t0, sim: !! fs.simPromise, status: document.getElementById( 'f-status-t' ).textContent }; } ) ) ); } );
			await shot( `${ sc.id }_ignition` );
			step( sc.id + ': ignited' );
			// run to just past the ejection in real time
			await page.waitForFunction( () => { const F = window.cadMonkey.field.flight; return ! F || F.t > F.ejectedAt + 0.3 || window.cadMonkey.fieldScreen.phase !== 'flight'; }, null, { timeout: 90000, polling: 50 } );
			await shot( `${ sc.id }_ejection` );
			step( sc.id + ': ejected' );
			const mid = await page.evaluate( () => ( { ph: window.cadMonkey.fieldScreen.phase, name: window.cadMonkey.field.cameras.name } ) );
			// a real C press in flight
			await press( 'c' );
			const afterC = await name();
			await setTs( 8 );
			await page.waitForFunction( () => window.cadMonkey.fieldScreen.phase === 'result', null, { timeout: 180000, polling: 200 } );
			await setTs( 1 );
			await press( 'c' ); await sleep( 100 );
			const onResult = await name();
			const rec = await page.evaluate( () => { window.__stop = true; return window.__rec; } );
			writeFileSync( `${ out }/${ sc.id }_trace.json`, JSON.stringify( rec ) );
			const sparks = await page.evaluate( () => window.__sp.map( ( x ) => [ x[ 0 ], x[ 1 ] - window.__t0 ] ) );
			const lts = await page.evaluate( () => window.__lt.filter( ( x ) => x[ 1 ] > 400 ).map( ( x ) => [ Math.round( x[ 0 ] - window.__t0 ), Math.round( x[ 1 ] ), x[ 2 ] ] ) );
			console.log( `LONGTASKS ${ sc.id }: ${ JSON.stringify( lts ) }` );
			const mark = await page.evaluate( () => ( { ign: window.__ign.map( ( x ) => x - window.__t0 ), num: window.__num.map( ( x ) => [ x[ 0 ], x[ 1 ] - window.__t0 ] ), sim: window.__sr.map( ( x ) => x - window.__t0 ) } ) );
			check( `${ sc.id }: C in flight changes the camera`, afterC !== mid.name, mid.name + ' -> ' + afterC );
			check( `${ sc.id }: C on the result screen changes the camera`, onResult !== afterC, afterC + ' -> ' + onResult );

			// the count
			const cd = rec.filter( ( r ) => r.ph === 'countdown' );
			const seq = []; for ( const r of cd ) if ( r.txt && seq[ seq.length - 1 ] !== r.txt ) seq.push( r.txt );
			check( `${ sc.id }: the numerals run 3, 2, 1 in order`, seq.join( '' ) === '321', seq.join( ',' ) );
			const at = ( t ) => ( mark.num.find( ( x ) => x[ 0 ] === t ) || [] )[ 1 ]; // stamped where the numeral is shown, not at the next frame
			if ( cd.length < 8 ) check( `${ sc.id }: the page rendered the count (frames recorded)`, false, cd.length + ' frames' );
			const ign = mark.ign[ 0 ]; // stamped where startFlight runs, not at the next recorded frame
			console.log( `TIMING ${ sc.id }: numeral 3 at ${ Math.round( at( '3' ) ) }, 2 at ${ Math.round( at( '2' ) ) }, 1 at ${ Math.round( at( '1' ) ) }, sim ready at ${ Math.round( mark.sim[ 0 ] ) }, ignition at ${ Math.round( ign ) } ms` );
			check( `${ sc.id }: one second per numeral`, Math.abs( at( '2' ) - at( '3' ) - 1000 ) < 160 && Math.abs( at( '1' ) - at( '2' ) - 1000 ) < 160, `3 at ${ Math.round( at( '3' ) ) }, 2 at ${ Math.round( at( '2' ) ) }, 1 at ${ Math.round( at( '1' ) ) } ms` );
			check( `${ sc.id }: ignition lands on the beat (2.95 to 3.45 s after the click)`, ign > 2950 && ign < 3450, Math.round( ign ) + ' ms' );
			check( `${ sc.id }: the numeral is gone at ignition`, rec.filter( ( r ) => r.ph === 'flight' ).every( ( r ) => r.txt === '' ) );
			// sparks: only at ignition
			const bad = sparks.filter( ( s ) => s[ 1 ] < ign - 5 );
			const t1 = sparks.length ? sparks[ 0 ][ 1 ] : 0; // a stalled first flight frame fires the burst late; what matters is that it is one burst
			const late = sparks.filter( ( s ) => s[ 1 ] > t1 + 400 );
			check( `${ sc.id }: no spark or fizz before ignition (key armed, the count)`, bad.length === 0, bad.length + ' calls' );
			check( `${ sc.id }: sparks fire at ignition and then never again`, sparks.some( ( s ) => s[ 0 ] === 'spark' ) && t1 >= ign - 5 && late.length === 0, `${ sparks.length } calls in one burst starting ${ Math.round( t1 - ign ) } ms after ignition, ${ late.length } later` );

			// the fuse over this launch ( times in ms after the click )
			const fzr = await page.evaluate( () => window.__fz.map( ( r ) => [ r[ 0 ] - window.__t0, ...r.slice( 1 ) ] ) );
			const burn = fzr.filter( ( r ) => r[ 1 ] === 'burning' ), bp = burn.map( ( r ) => r[ 2 ] );
			check( `${ sc.id }: the bead is lit at the start of the count and advances monotonically`, burn.length > 20 && burn[ 0 ][ 0 ] < 700 && bp.every( ( v, i ) => i === 0 || v >= bp[ i - 1 ] ), `${ burn.length } frames, first at ${ Math.round( burn.length ? burn[ 0 ][ 0 ] : - 1 ) } ms` );
			check( `${ sc.id }: the bead is within 8 mm of the nozzle at ignition and never arrives before it`, burn.length > 0 && burn.every( ( r ) => r[ 2 ] < 1 && r[ 3 ] > 0.0005 ) && burn[ burn.length - 1 ][ 3 ] < 0.008, burn.length ? 'last gap ' + ( burn[ burn.length - 1 ][ 3 ] * 1000 ).toFixed( 1 ) + ' mm' : 'never burned' );
			const nz = await page.evaluate( () => { const b = window.cadMonkey.field.pad.rodBase(); return [ b.x, b.y, b.z ]; } );
			const raw = await page.evaluate( () => window.__sp.filter( ( x ) => x[ 0 ] === 'spark' ).map( ( x ) => x.slice( 2 ) ) );
			const dn = raw.length ? Math.hypot( raw[ 0 ][ 0 ] - nz[ 0 ], raw[ 0 ][ 1 ] - nz[ 1 ], raw[ 0 ][ 2 ] - nz[ 2 ] ) : 9;
			check( `${ sc.id }: one igniter burst, at the nozzle`, raw.length === 1 && dn < 0.03, `${ raw.length } burst(s), ${ ( dn * 1000 ).toFixed( 1 ) } mm from the nozzle` );
			const spent = await page.evaluate( () => { const fz = window.cadMonkey.field.pad.fuse; return { state: fz.state, burn: fz.mat.uniforms.burn.value }; } );
			check( `${ sc.id }: the burnt lead stays on the pad after the flight`, spent.state === 'spent' && spent.burn === 1, JSON.stringify( spent ) );

			// the camera is the one chosen on the pad
			const run = rec.filter( ( r ) => r.ph === 'flight' && r.ft >= 0 );
			const near = ( t ) => run.reduce( ( a, r ) => ( Math.abs( r.ft - t ) < Math.abs( a.ft - t ) ? r : a ), run[ 0 ] );
			const names = [ 0.1, 1, ( run[ 0 ] ? run[ 0 ].ej : 5 ) ].map( ( t ) => near( t ).name );
			check( `${ sc.id }: the camera chosen on the pad (${ start }) is unchanged at T+0.1 s, T+1 s and at the ejection`, names.every( ( n ) => n === sc.cam ) && start === sc.cam && cd.every( ( r ) => r.name === sc.cam ), `start ${ start }, then ${ names.join( ', ' ) }`);

			if ( sc.cam === 'ground' ) {

				if ( cd.length < 8 ) continue;
				const ex0 = Math.max( ...cd.slice( 0, 6 ).map( ( r ) => Math.abs( r.ex ) ) ), sg = Math.sign( cd[ 2 ].ex || 1 );
				if ( sc.drag ) {

					check( 'drag: the start is far off the rocket (at least 1.2 rad)', ex0 > 1.2, ex0.toFixed( 2 ) + ' rad' );
					const settled = cd.find( ( r, i ) => Math.abs( r.ex ) < ex0 * 0.1 && cd.slice( i ).every( ( q ) => Math.abs( q.ex ) < ex0 * 0.1 ) );
					check( 'drag: the rocket is centred (error under 10%) within 1.8 s of the click', settled && settled.w <= 1800, settled ? Math.round( settled.w ) + ' ms' : 'never' );
					const over = Math.max( 0, ...cd.map( ( r ) => - sg * r.ex ) );
					check( 'drag: no overshoot (the error never changes sign by more than 2% of the start)', over < ex0 * 0.02, 'overshoot ' + ( over / ex0 * 100 ).toFixed( 2 ) + '%' );
					let wmax = 0; for ( let i = 1; i < cd.length; i ++ ) if ( cd[ i ].cuts === cd[ i - 1 ].cuts && cd[ i ].ct > cd[ i - 1 ].ct ) wmax = Math.max( wmax, Math.abs( cd[ i ].ex - cd[ i - 1 ].ex ) / ( cd[ i ].ct - cd[ i - 1 ].ct ) ); // the rate in the camera's own time (frame wall time varies on a loaded machine)
					check( 'drag: the pan is slow (under 3.5 rad/s)', wmax < 3.5, wmax.toFixed( 2 ) + ' rad/s' );

				}

				const live = rec.filter( ( r ) => ( r.ph === 'flight' && r.ft >= 0 && r.ft <= r.ej + 0.2 ) || ( r.ph === 'countdown' && r.w > 1900 ) );
				const outF = live.filter( ( r ) => ! r.front || Math.abs( r.ndc[ 0 ] ) > 0.9 || Math.abs( r.ndc[ 1 ] ) > 0.9 );
				check( `${ sc.id }: the rocket stays in frame the whole climb`, outF.length === 0 && live.length > 30, `${ outF.length } of ${ live.length } frames outside` + ( outF.length ? ', first at ft ' + outF[ 0 ].ft.toFixed( 2 ) + ' ' + JSON.stringify( outF.slice( 0, 3 ).map( ( r ) => [ r.ph, +r.ft.toFixed( 3 ), r.front, r.ndc.map( ( v ) => +v.toFixed( 2 ) ), r.cuts, +r.fov.toFixed( 1 ) ] ) ) : '' ) );

			} else if ( sc.cam === 'chase' ) {

				const live = rec.filter( ( r ) => r.ph === 'flight' && r.ft >= 0.3 && r.ft <= r.ej + 0.2 );
				const outF = live.filter( ( r ) => ! r.front || Math.abs( r.ndc[ 0 ] ) > 1 || Math.abs( r.ndc[ 1 ] ) > 1 );
				check( 'chase: the rocket stays in frame the whole climb', outF.length === 0 && live.length > 30, `${ outF.length } of ${ live.length } frames outside` );

			}

		}

		// ---- Reset: shown through the count and the flight, one click puts the rocket back on the pad with the key safe
		step( 'reset' );
		await page.locator( '#r-again' ).click(); await phase( 'ready', 120000 );
		const rsReady = await page.evaluate( () => getComputedStyle( document.getElementById( 'r-reset' ) ).display );
		await page.locator( '.keysw' ).click(); await sleep( 400 );
		await page.evaluate( () => document.getElementById( 'dome' ).click() );
		await sleep( 400 );
		const rsCount = await page.evaluate( () => ( { ph: window.cadMonkey.fieldScreen.phase, d: getComputedStyle( document.getElementById( 'r-reset' ) ).display } ) );
		await phase( 'flight', 20000 ); await sleep( 800 );
		const rsFly = await page.evaluate( () => getComputedStyle( document.getElementById( 'r-reset' ) ).display );
		await page.locator( '#r-reset' ).click(); await sleep( 600 );
		const rsAfter = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen; return { ph: fs.phase, key: document.getElementById( 'key' ).checked, count: document.getElementById( 'f-count' ).hidden, d: getComputedStyle( document.getElementById( 'r-reset' ) ).display }; } );
		check( 'Reset is hidden on the pad, shown in the count and in flight', rsReady === 'none' && rsCount.ph === 'countdown' && rsCount.d !== 'none' && rsFly !== 'none', JSON.stringify( { rsReady, rsCount, rsFly } ) );
		check( 'Reset mid-flight puts the rocket back on the pad: ready, key safe, no count, Reset hidden', rsAfter.ph === 'ready' && ! rsAfter.key && rsAfter.count && rsAfter.d === 'none', JSON.stringify( rsAfter ) );

	} catch ( e ) {

		check( 'launch drive', false, String( e && e.stack || e ).slice( 0, 700 ) );

	}

	await page.evaluate( ( c ) => { window.__stop = true; window.__result = { checks: c }; }, checks );

}
