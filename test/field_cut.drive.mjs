// Camera cuts: a real C press at T+0.5 s and at the ejection (frames saved), and a frame-stepped check that the frame after a cut
// carries nothing of the previous view: it is compared with a render whose temporal history was cleared (under 1% of the
// pixels may differ by more than 10%), with a control run in which the reset is suppressed to prove the check can fail.
// Run: node test/run.mjs field_cut   (and RIDE=1 node test/run.mjs field_cut for the monkey riding)
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';

export const timeoutMs = 900000;

export default async function drive( page, { root } ) {

	const out = resolve( root, 'test/.shots/field/cut' );
	mkdirSync( out, { recursive: true } );
	const checks = [];
	const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
	const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
	const phase = ( p, timeout = 240000 ) => page.waitForFunction( ( x ) => window.cadMonkey.fieldScreen.phase === x, p, { timeout } );
	const setTs = ( s ) => page.evaluate( ( x ) => window.cadMonkey.field.setTimeScale( x ), s );
	const toggle = ( id, on ) => page.evaluate( ( [ i, o ] ) => { const e = document.getElementById( i ); e.checked = o; e.dispatchEvent( new Event( 'change' ) ); }, [ id, on ] );
	page.on( 'pageerror', ( e ) => console.log( 'PAGEERR', String( e ).slice( 0, 300 ) ) );
	// two frames with the smoke, two without: the difference is the smoke's own alpha; returns the two shots and the measures

	// boots the app to a launched flight (the loop stopped at the first flight frame), with the monkey ride on or off
	const boot = async ( ride ) => {

		await page.setViewportSize( { width: 1280, height: 720 } );
		await page.evaluate( () => window.__booted );
		await page.locator( '#sample' ).click();
		await page.waitForFunction( () => document.body.dataset.screen === 'hangar' && window.cadMonkey.app.model && window.cadMonkey.app.model.fileName === 'sample_rocket.stl', null, { timeout: 120000 } );
		await page.evaluate( () => window.cadMonkey.idle() );
		await page.locator( '#left-tabs label:has(input[value=parts])' ).click().catch( () => {} );
		await page.locator( '#go' ).click();
		await phase( 'ready', 240000 );
		await page.evaluate( () => window.cadMonkey.fieldScreen.setMotor( 'AeroTech_D15T_24' ) );
		await page.evaluate( ( s ) => { const fs = window.cadMonkey.fieldScreen; fs.launch.seed = s; fs.app.L.seed = s; }, Number( process.env.SEED || 1234 ) );
		await toggle( 'f-ride', ride );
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
		await page.evaluate( () => { window.cadMonkey.field.setTimeScale( 1 ); } );

	};

	const fsm = await import( 'node:fs' );
	const cuts = () => page.evaluate( () => window.cadMonkey.field.cuts || 0 );

	// the frames after a real C press (a key event; the loop is stopped and stepped at 1/60 so every frame is measured): the rocket
	// is projected inside the frame and no flight body (rocket, monkey, canopy) is within the near plane plus 0.25 m of the lens
	const probe = async ( tag, ride ) => {

		const press = async ( n ) => { for ( let i = 0; i < n; i ++ ) await page.keyboard.press( 'c' ); };
		const toTime = ( when ) => page.evaluate( ( when ) => {

			const f = window.cadMonkey.field, F = f.flight;
			const e = F.events.find( ( x ) => x.type === 'ejection' || x.type === 'deploy' );
			const t = when === 'liftoff' ? 0.5 : e.t + Number( when ) ; // 'liftoff', or seconds relative to the ejection
			let n = 0; while ( F.t < t && n ++ < 9000 ) f.step( 1 / 60 );
			return { t: F.t, name: f.cameras.name };

		}, when );
		const run = ( n ) => page.evaluate( async ( n ) => {

			const f = window.cadMonkey.field, cam = f.camera, C = f.cameras, w = window;
			if ( ! w.__Box3 ) w.__Box3 = ( await import( '/src/engine/math/index.js' ) ).Box3;
			const B = w.__Box3, bx = new B(), V = cam.position.constructor;
			const rows = [];
			for ( let i = 0; i < n; i ++ ) {

				f.step( 1 / 60 );
				cam.updateMatrixWorld( true ); cam.matrixWorldInverse.copy( cam.matrixWorld ).invert();
				const m = C._mid( new V() ).clone();
				const a = m.clone().project( cam );
				let clear = 1e9, hit = '';
				f.scene.traverse( ( o ) => {

					if ( ! o.isMesh ) return;
					let p = o; while ( p ) { if ( p.visible === false ) return; p = p.parent; }
					let r = o, root = ''; while ( r ) { if ( r.name ) root = r.name; r = r.parent; if ( r === f.scene ) break; }
					if ( /^(Terrain|Vegetation|PlumeFlame|PlumeSparks|Smoke|Rain|Sky|Cloud|Water)/.test( root ) ) return;
					bx.setFromObject( o ); if ( bx.isEmpty() ) return;
					const d = bx.distanceToPoint( cam.position );
					if ( d < clear ) { clear = d; hit = root + '/' + ( o.name || '' ); }

				} );
				rows.push( { name: C.name, ndc: [ a.x, a.y, a.z ], inFrame: Math.abs( a.x ) < 1 && Math.abs( a.y ) < 1 && a.z < 1, clear, hit, near: cam.near, t: f.flight.t } );

			}

			return rows;

		}, n );
		const frameOf = async ( file ) => { fsm.writeFileSync( `${ out }/${ file }.png`, await page.screenshot( { type: 'png' } ) ); };
		const report = ( when, rows ) => {

			rows.forEach( ( r, i ) => { r.i = i; } );
			const bad = rows.filter( ( r ) => ! r.inFrame ), close = rows.filter( ( r ) => r.clear < r.near + 0.25 );
			const wc = rows.reduce( ( a, r ) => ( r.clear < a.clear ? r : a ), rows[ 0 ] );
			check( `${ tag } ride ${ ride }, C at ${ when === 'liftoff' ? 'T+0.5 s' : 'ejection ' + when + ' s' }: the rocket is inside the frame on every frame after the press`, bad.length === 0, bad.length ? `${ bad.length } of ${ rows.length } frames outside, first at frame ${ bad[ 0 ].i } ndc ${ bad[ 0 ].ndc.map( ( v ) => v.toFixed( 2 ) ).join( ',' ) } cam ${ bad[ 0 ].name } [cams ${ rows.map( ( r ) => r.name[ 0 ] ).join( '' ).replace( /(.)\1+/g, ( m, c ) => c + m.length ) }]` : `${ rows.length } frames [cams ${ rows.map( ( r ) => r.name[ 0 ] ).join( '' ).replace( /(.)\1+/g, ( m, c ) => c + m.length ) }]` );
			check( `${ tag } ride ${ ride }, C at ${ when === 'liftoff' ? 'T+0.5 s' : 'ejection ' + when + ' s' }: no flight body within the near plane plus 0.25 m`, close.length === 0, `closest ${ wc.clear.toFixed( 3 ) } m (${ wc.hit }) at frame ${ wc.i }, near ${ wc.near }; ${ close.length } frames too close` );

		};
		await page.evaluate( () => window.cadMonkey.field.stopLoop() );
		for ( const when of [ 'liftoff', '-0.05', '0.15', '0.4', '0.8', '1.5' ] ) {

			const st = await toTime( when );
			// the cycle is ground, onboard, chase (a flight starts on the rocketcam): get to the rocketcam, then press once for the chase
			await press( ( 5 - [ 'ground', 'onboard', 'chase', 'walk' ].indexOf( st.name ) ) % 4 );
			await toTime( when );
			const c0 = await cuts();
			await press( 1 );
			const rows = [];
			for ( const n of ( when === 'liftoff' || when === '-0.05' ? [ 1, 1, 3, 15, 40, 60 ] : [ 1, 1, 3, 15 ] ) ) { rows.push( ...( await run( n ) ) ); await frameOf( `${ tag }_${ when }_r${ ride }_f${ rows.length }` ); }
			check( `${ tag } ride ${ ride }, C at ${ when === 'liftoff' ? 'T+0.5 s' : 'ejection ' + when + ' s' }: counts as a camera cut`, ( await cuts() ) > c0, `cuts ${ c0 } -> ${ await cuts() }` );
			report( when, rows );
			if ( when === '-0.05' ) {

				// the lens forced onto the bodies (a chase distance of 0.02, far inside the wheel limit): the standoff still holds the lens off the bodies
				await page.evaluate( () => { window.cadMonkey.field.cameras.chase.dist = 0.02; } );
				const zr = await run( 60 );
				await frameOf( `${ tag }_zoomin_r${ ride }` );
				await page.evaluate( () => { window.cadMonkey.field.cameras.chase.dist = 1; } );
				const zc = zr.reduce( ( q, r ) => ( r.clear < q.clear ? r : q ), zr[ 0 ] );
				check( `${ tag } ride ${ ride }, lens forced onto the bodies at the ejection: no flight body within the near plane plus 0.25 m`, zc.clear >= zc.near + 0.25, `closest ${ zc.clear.toFixed( 3 ) } m (${ zc.hit })` );

			}


		}

	};

	try {

		// RIDE=1 runs the chase checks with the monkey riding the rocket and nothing else (the app boots once per run)
		if ( process.env.RIDE === '1' ) { await boot( true ); await probe( 'chase', true ); await page.evaluate( ( c ) => { window.__result = { checks: c }; }, checks ); return checks; }
		await boot( false );
		await probe( 'chase', false );

		// frame-stepped: the canopy is open, the camera cuts from close on it to the far side with another lens
		await page.evaluate( () => window.cadMonkey.field.stopLoop() );
		await page.addStyleTag( { content: '#app { visibility: hidden !important; }' } );
		await page.evaluate( () => {

			const f = window.cadMonkey.field, F = f.flight, e = F.events.find( ( x ) => x.type === 'ejection' || x.type === 'deploy' );
			let n = 0; while ( F.t < e.t + 1.2 && n ++ < 6000 ) f.step( 1 / 60 );

		} );
		const ghost = async ( label, suppress ) => {

			await page.evaluate( () => {

				const f = window.cadMonkey.field, V = f.camera.position.constructor, r = f.cameras.rocketPos.clone();
				// both views are visited first so the terrain is resident for each: the cut itself is then the only change between them
				f.cameras.override = { pos: new V( r.x - 25, r.y + 4, r.z - 14 ), target: r, fov: 12 };
				for ( let i = 0; i < 60; i ++ ) f.step( 1 / 60 );
				f.cameras.override = { pos: new V( r.x + 5, r.y + 1, r.z + 5 ), target: r, fov: 30 };
				for ( let i = 0; i < 20; i ++ ) f.step( 1 / 60 );

			} );
			await page.evaluate( ( suppress ) => {

				const f = window.cadMonkey.field, V = f.camera.position.constructor, r = f.cameras.rocketPos.clone();
				if ( suppress ) f.post.resetHistory = () => {};
				f.cameras.override = { pos: new V( r.x - 25, r.y + 4, r.z - 14 ), target: r, fov: 12 };
				f.step( 1 / 600 );

			}, suppress );
			const A = await page.screenshot( { type: 'png' } );
			await page.evaluate( () => { const f = window.cadMonkey.field; delete f.post.resetHistory; f.post.resetHistory(); f.step( 1 / 600 ); } );
			const B = await page.screenshot( { type: 'png' } );
			fsm.writeFileSync( `${ out }/ghost_${ label }_a.png`, A ); fsm.writeFileSync( `${ out }/ghost_${ label }_b.png`, B );
			return page.evaluate( async ( [ a, b ] ) => {

				const load = ( s ) => new Promise( ( res ) => { const i = new Image(); i.onload = () => res( i ); i.src = 'data:image/png;base64,' + s; } );
				const [ ia, ib ] = await Promise.all( [ load( a ), load( b ) ] );
				const W = ia.width, H = ia.height;
				const rd = ( im ) => { const c = document.createElement( 'canvas' ); c.width = W; c.height = H; const x = c.getContext( '2d' ); x.drawImage( im, 0, 0 ); return x.getImageData( 0, 0, W, H ).data; };
				const da = rd( ia ), db = rd( ib );
				let bad = 0;
				for ( let i = 0; i < W * H; i ++ ) if ( Math.max( Math.abs( da[ i * 4 ] - db[ i * 4 ] ), Math.abs( da[ i * 4 + 1 ] - db[ i * 4 + 1 ] ), Math.abs( da[ i * 4 + 2 ] - db[ i * 4 + 2 ] ) ) > 25.5 ) bad ++;
				return bad / ( W * H );

			}, [ A.toString( 'base64' ), B.toString( 'base64' ) ] );

		};
		const fixed = await ghost( 'fixed', false );
		check( 'the frame after a camera cut has no ghost of the previous view', fixed < 0.01, `${ ( fixed * 100 ).toFixed( 3 ) }% of the pixels differ by more than 10% from a render with the history cleared (limit 1%)` );
		const ctl = await ghost( 'control', true );
		check( 'control: with the history reset suppressed the same cut does ghost', ctl >= 0.01, `${ ( ctl * 100 ).toFixed( 3 ) }% differ` );
		const kinds = await page.evaluate( () => {

			const f = window.cadMonkey.field, C = f.cameras, out = {};
			const n = () => f.cuts || 0;
			C.override = null; f.step( 1 / 60 ); f.step( 1 / 60 );
			let a = n(); C.cycle(); f.step( 1 / 60 ); out.cycle = n() - a;
			f.step( 1 / 60 ); a = n(); C.setAutoTrack( ! C.autoTrack ); f.step( 1 / 60 ); out.track = n() - a;
			f.step( 1 / 60 ); a = n(); f.setTimeScale( 0.25 ); f.step( 1 / 60 ); out.timescale = n() - a; f.setTimeScale( 1 );
			return out;

		} );
		check( 'C, T and a time-scale change each cut the history', kinds.cycle >= 1 && kinds.track >= 1 && kinds.timescale >= 1, JSON.stringify( probe ) );

		// the ground camera on the crash framing: a 1 m debris box 25 m away, held at 24% of the frame height, zoomed in at
		// up to 2.0 log units per second, with the pointing rate inside the ground limit
		const deb = await page.evaluate( () => {

			const f = window.cadMonkey.field, C = f.cameras, cam = f.camera, V = cam.position.constructor;
			const lens = C.set && C.name !== 'ground' ? C.set( 'ground' ) : 0;
			C.override = null; C.focus = null; C.setAutoTrack( true ); C.debris = true;
			const g = C.ground.pos, tgt = new V( g.x + 6, g.y + 0.5, g.z - 24 );
			C.ground.fov = 40; C._g.init = false;
			const Q = cam.quaternion.constructor, q = new Q();
			const dt = 1 / 60, rows = [];
			let prevF = null, prevD = null, wMax = 0, rate = 0;
			// the rocket is tracked on its way down first (2 s, the normal lens), then it breaks up and the debris framing takes over
			C.debris = false;
			for ( let i = 0; i < 120; i ++ ) { C.simDt = dt; C.track( tgt, q, 1.6, new V( 0.4, - 12, 0.4 ) ); C.update( dt ); cam.updateMatrixWorld( true ); }
			C.debris = true;
			for ( let i = 0; i < 180; i ++ ) {

				C.simDt = dt; C.track( tgt, q, 1.0, new V( 0.4, - 4.2, 0.4 ) );
				C.update( dt ); cam.updateMatrixWorld( true );
				const d = new V( 0, 0, - 1 ).applyQuaternion( cam.quaternion );
				if ( prevD ) wMax = Math.max( wMax, Math.acos( Math.min( 1, d.dot( prevD ) ) ) / dt );
				if ( prevF ) rate = Math.max( rate, Math.abs( Math.log( cam.fov / prevF ) ) / dt );
				prevD = d; prevF = cam.fov;
				if ( i === 179 ) { // 3 s after the framing starts

					cam.matrixWorldInverse.copy( cam.matrixWorld ).invert(); const lo = tgt.clone(), hi = tgt.clone(); hi.y += 1.0;
					const a = lo.clone().project( cam ), b = hi.clone().project( cam );
					rows.push( { h: Math.abs( b.y - a.y ) / 2, inFrame: Math.abs( a.x ) < 1 && Math.abs( a.y ) < 1 && Math.abs( b.y ) < 1, fov: cam.fov } );

				}

			}

			C.debris = false;
			return { ...rows[ 0 ], wMax, rate };

		} );
		check( 'debris framing: the box is held at 24% of the frame height 3 s in', Math.abs( deb.h - 0.24 ) < 0.06 && deb.inFrame, JSON.stringify( deb ) );
		check( 'debris framing: the zoom rate stays at or under 2.0 log units per second', deb.rate <= 2.02, deb.rate.toFixed( 2 ) );
		check( 'debris framing: pointing rate inside the ground limit (3.5 rad/s)', deb.wMax < 3.5, deb.wMax.toFixed( 2 ) + ' rad/s' );

	} catch ( e ) {

		check( 'cut drive', false, String( e && e.stack || e ).slice( 0, 600 ) );

	}

	await page.evaluate( ( c ) => { window.__result = { checks: c }; }, checks );

}
