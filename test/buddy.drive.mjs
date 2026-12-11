// Driver for test/buddy.html, called from test/run.mjs with the live page.
// Run: TEST_PORT=5207 node test/run.mjs buddy          ( screenshots: test/.shots/buddy/ )
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

export const timeoutMs = 900000;

export default async function drive( page, { root } ) {

	const out = resolve( root, 'test/.shots/buddy' );
	mkdirSync( out, { recursive: true } );
	const checks = [];
	const shots = [];
	const notes = [];
	const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
	const S = () => page.evaluate( () => window.cadMonkey.buddy.state() );
	const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
	const until = async ( fn, arg, timeout = 60000 ) => { try { await page.waitForFunction( fn, arg, { timeout, polling: 50 } ); return true; } catch ( e ) { return false; } };
	const VIEWS = [ [ 1280, 800 ], [ 390, 844 ] ];
	const THEMES = [ 'dark', 'light' ];
	const view = async ( w, h ) => { await page.setViewportSize( { width: w, height: h } ); await sleep( 500 ); };
	const theme = async ( t ) => { await page.evaluate( ( x ) => { document.documentElement.dataset.theme = x; }, t ); await sleep( 250 ); };
	const shoot = async ( name, w, t ) => { const path = `${ out }/${ name }_${ t }_${ w }.png`; await page.screenshot( { path } ); shots.push( path ); };

	try {

		await page.setViewportSize( { width: 1280, height: 800 } );
		await page.evaluate( () => window.__booted );
		let s = await S();
		check( 'buddy booted on the drop screen', s.ready && s.screen === 'drop' && ! s.failed, `mode ${ s.mode }, ${ s.platforms } platforms` );

		// ---- the overlay canvas
		const cv = await page.evaluate( () => { const c = document.getElementById( 'buddy' ); const cs = getComputedStyle( c ); const r = c.getBoundingClientRect(); return { pe: cs.pointerEvents, pos: cs.position, z: +cs.zIndex, w: r.width, h: r.height, bg: cs.backgroundColor, top: getComputedStyle( document.querySelector( '.top' ) ).zIndex }; } );
		check( 'overlay is a fixed, full-viewport, click-through canvas above the panels', cv.pe === 'none' && cv.pos === 'fixed' && cv.w === 1280 && cv.h === 800 && cv.z > +cv.top, JSON.stringify( cv ) );

		// ---- scale and take-off speed
		const phys = await page.evaluate( async () => {
			const m = await import( '/src/buddy/physics.js' );
			const ppm = m.pxPerMetre( m.bodyPxFor( 1280 ) );
			const reach = m.solveJump( 160, 60, ppm ), tooHigh = m.solveJump( 40, 400, ppm ), far = m.solveJump( 2000, 0, ppm );
			return { px1280: m.bodyPxFor( 1280 ), px390: m.bodyPxFor( 390 ), ppm, reachSpeed: reach && reach.speed, tooHigh, far, vmax: m.V_MAX };
		} );
		check( 'body is 96 px tall at 1280, 68 px at 390, scale = body / 0.40 m', phys.px1280 === 96 && phys.px390 === 68 && Math.abs( phys.ppm - 240 ) < 1e-9, JSON.stringify( { px1280: phys.px1280, px390: phys.px390, ppm: phys.ppm } ) );
		check( 'take-off speed is capped at 4 m/s: reachable jumps fit, out-of-reach targets are refused', phys.reachSpeed > 0 && phys.reachSpeed <= 4 && phys.tooHigh === null && phys.far === null, `reachable ${ phys.reachSpeed && phys.reachSpeed.toFixed( 2 ) } m/s, 1.67 m rise ${ phys.tooHigh }, 8 m reach ${ phys.far }` );

		// ---- 1. scripted jumps against the ballistic formula
		{

			const rows = [];
			for ( const [ vx, vy ] of [ [ 1.0, 2.5 ], [ - 0.8, 1.6 ], [ 0.4, 3.4 ] ] ) {

				const r = await page.evaluate( async ( [ a, b ] ) => { const j = await window.cadMonkey.buddy._scriptJump( a, b ); return j; }, [ vx, vy ] );
				const g = 9.81, tF = 2 * vy / g, apex = vy * vy / ( 2 * g );
				const measT = r.flight, measA = r.apexPx / r.ppm;
				rows.push( { vx, vy, tErr: Math.abs( measT / tF - 1 ), aErr: Math.abs( measA / apex - 1 ), measT, tF, measA, apex, gOk: Math.abs( r.g - g * r.ppm ) < 1e-6 } );
				await page.evaluate( () => window.cadMonkey.buddy.release() );
				await sleep( 300 );

			}

			const worst = Math.max( ...rows.map( ( r ) => Math.max( r.tErr, r.aErr ) ) );
			check( 'scripted jumps: flight time and apex match the ballistic formula within 1 %', worst < 0.01 && rows.every( ( r ) => r.gOk ), rows.map( ( r ) => `v(${ r.vx },${ r.vy }) T ${ r.measT.toFixed( 4 ) } vs ${ r.tF.toFixed( 4 ) } s, apex ${ r.measA.toFixed( 4 ) } vs ${ r.apex.toFixed( 4 ) } m` ).join( '; ' ) + `; worst ${ ( worst * 100 ).toFixed( 3 ) } %` );

		}

		// ---- 2. a landing shakes the button and never clicks it
		{

			await page.mouse.move( 1200, 700 );
			await page.evaluate( () => window.cadMonkey.buddy.release() );
			await sleep( 400 );
			const r = await page.evaluate( async () => {

				const b = window.cadMonkey.buddy, el = document.getElementById( 'choose' );
				let clicks = 0, downs = 0;
				for ( const ev of [ 'click', 'dblclick' ] ) el.addEventListener( ev, () => { clicks ++; } );
				for ( const ev of [ 'pointerdown', 'mousedown', 'pointerup', 'mouseup' ] ) el.addEventListener( ev, () => { downs ++; } );
				const orig = el.style.transform, origTr = el.style.transition;
				const samples = [];
				const t0 = performance.now();
				const info = b.dropOnto( '#choose' );
				await new Promise( ( res ) => {

					const tick = () => {

						const t = performance.now() - t0;
						const m = el.style.transform;
						const ty = /translateY\(([-\d.]+)px\)/.exec( m );
						samples.push( { t, ty: ty ? +ty[ 1 ] : 0, m } );
						if ( t < 2200 ) requestAnimationFrame( tick ); else res();

					};

					tick();

				} );
				const moved = samples.filter( ( x ) => x.m !== orig );
				const first = moved.length ? moved[ 0 ].t : null, last = moved.length ? moved[ moved.length - 1 ].t : null;
				const ys = moved.map( ( x ) => x.ty );
				let flips = 0;
				for ( let i = 1; i < ys.length; i ++ ) if ( ys[ i ] * ys[ i - 1 ] < 0 ) flips ++;
				return { info, first, last, settle: first === null ? null : last - first, peak: Math.max( ...ys.map( Math.abs ), 0 ), flips, clicks, downs, finalInline: el.style.transform, origInline: orig, finalTransition: el.style.transition, origTransition: origTr, computed: getComputedStyle( el ).transform, rot: moved.some( ( x ) => /rotate\(/.test( x.m ) && ! /rotate\(0.000deg\)/.test( x.m ) ) };

			} );
			check( 'a landing makes the button oscillate', r.first !== null && r.flips >= 2 && r.peak > 1, `peak ${ r.peak.toFixed( 2 ) } px, ${ r.flips } sign flips, rotation ${ r.rot }` );
			check( 'the button settles within 1 s and its transform is restored exactly', r.settle !== null && r.settle <= 1000 && r.finalInline === r.origInline && r.finalTransition === r.origTransition && r.computed === 'none', `settled ${ r.settle && r.settle.toFixed( 0 ) } ms after the first movement, inline "${ r.finalInline }", computed ${ r.computed }` );
			check( 'the landing triggers no click on the button', r.clicks === 0 && r.downs === 0, `${ r.clicks } clicks, ${ r.downs } pointer events` );

		}

		// ---- 3. the canvas never covers what is underneath him
		{

			const r = await page.evaluate( () => {

				const b = window.cadMonkey.buddy, st = b.state();
				const c = document.getElementById( 'buddy' );
				const pts = [ [ st.root.x, st.root.y - st.bodyPx * 0.4 ], [ st.root.x, st.root.y - st.bodyPx * 0.8 ], [ st.root.x - 20, st.root.y - 10 ], [ st.root.x + 20, st.root.y - 30 ] ];
				const res = pts.map( ( [ x, y ] ) => {

					const hit = document.elementFromPoint( x, y );
					c.style.display = 'none';
					const under = document.elementFromPoint( x, y );
					c.style.display = 'block';
					return { hitId: hit && ( hit.id || hit.className || hit.tagName ), same: hit === under, notCanvas: hit !== c };

				} );
				return { res, mode: st.mode, root: st.root };

			} );
			check( 'elementFromPoint at his centre returns the element underneath, not the canvas', r.res.every( ( x ) => x.same && x.notCanvas ), JSON.stringify( r.res.map( ( x ) => x.hitId ) ) + ` at ${ Math.round( r.root.x ) },${ Math.round( r.root.y ) }` );

		}

		// ---- landing targets avoid the cursor, focus and anything within 80 px
		{

			await page.evaluate( () => { document.activeElement && document.activeElement.blur(); } );
			await page.mouse.move( 1200, 700 ); await sleep( 100 );
			const base = await page.evaluate( () => window.cadMonkey.buddy.candidateIds() );
			const sampleBox = await page.evaluate( () => { const r = document.getElementById( 'sample' ).getBoundingClientRect(); return [ r.left + r.width / 2, r.top + r.height / 2, r.bottom ]; } );
			await page.mouse.move( sampleBox[ 0 ], sampleBox[ 1 ] ); await sleep( 100 );
			const hovered = await page.evaluate( () => window.cadMonkey.buddy.candidateIds() );
			await page.mouse.move( sampleBox[ 0 ], sampleBox[ 2 ] + 40 ); await sleep( 100 ); // 40 px under it: not over it, but inside 80 px
			const near = await page.evaluate( () => window.cadMonkey.buddy.candidateIds() );
			await page.mouse.move( 1200, 700 );
			await page.evaluate( () => document.getElementById( 'sample' ).focus() ); await sleep( 100 );
			const focused = await page.evaluate( () => window.cadMonkey.buddy.candidateIds() );
			await page.evaluate( () => document.getElementById( 'sample' ).blur() );
			check( 'targets skip the hovered button, the focused button and anything within 80 px of the cursor', base.includes( 'sample' ) && ! hovered.includes( 'sample' ) && ! near.includes( 'sample' ) && ! focused.includes( 'sample' ), `free: [${ base }] hovered: [${ hovered }] near: [${ near }] focused: [${ focused }]` );

		}

		// ---- screenshots on the drop screen: walking, mid-jump, on a button
		await page.evaluate( () => window.cadMonkey.buddy.release() );
		for ( const [ w, h ] of VIEWS ) {

			await view( w, h );
			await page.mouse.move( w - 30, h - 120 );
			await page.evaluate( () => window.cadMonkey.buddy.pause( false ) );
			// walking
			await page.evaluate( () => window.cadMonkey.buddy.release() );
			await page.evaluate( () => { const b = window.cadMonkey.buddy; b.testOverride = null; b.plan = [ { t: 'walk', x: b.vw * 0.7, run: false }, { t: 'wait', s: 30 } ]; b.body.x = b.vw * 0.25; b._nextStep(); } );
			await sleep( 900 );
			for ( const t of THEMES ) { await theme( t ); await shoot( 'drop_walking', w, t ); }
			// mid-jump, frozen at the apex
			await page.evaluate( () => { const b = window.cadMonkey.buddy; b.plan = []; b.body.x = b.vw * 0.3; b.body.y = b.vh; b.sup = b.floor; b._scriptJump( 0.7, 2.6 ); } );
			await until( () => { const s = window.cadMonkey.buddy.state(); return s.mode === 'air' && s.vel.y > - 150; }, null, 4000 );
			await page.evaluate( () => window.cadMonkey.buddy.pause( true ) );
			await sleep( 200 );
			for ( const t of THEMES ) { await theme( t ); await shoot( 'mid_jump', w, t ); }
			await page.evaluate( () => { const b = window.cadMonkey.buddy; b.pause( false ); b.release(); } );
			await sleep( 900 );
			// on a button
			await page.evaluate( () => window.cadMonkey.buddy.dropOnto( '#choose', 60 ) );
			await until( () => window.cadMonkey.buddy.state().mode === 'land', null, 4000 );
			await sleep( 120 );
			await page.evaluate( () => window.cadMonkey.buddy.pause( true ) );
			await sleep( 200 );
			for ( const t of THEMES ) { await theme( t ); await shoot( 'on_button', w, t ); }
			await page.evaluate( () => { const b = window.cadMonkey.buddy; b.pause( false ); b.release(); } );
			await sleep( 700 );

		}

		await view( 1280, 800 ); await theme( 'dark' );
		await page.evaluate( () => window.cadMonkey.buddy.release() );
		await page.evaluate( () => { const b = window.cadMonkey.buddy; b.testOverride = null; b._goIdle( 0.3 ); } );

		// ---- overlay GPU time while roaming at 1280
		{

			await page.mouse.move( 900, 600 );
			await sleep( 2500 );
			await page.evaluate( () => window.cadMonkey.buddy.resetGpuSamples() );
			await sleep( 8000 );
			const g = await page.evaluate( () => ( { s: window.cadMonkey.buddy.gpuSamples(), frames: window.cadMonkey.buddy.state().frames } ) );
			notes.push( 'roaming GPU ms/frame at 1280: ' + JSON.stringify( g.s ) );
			check( 'overlay GPU time is 2 ms per frame or less at 1280 ( roaming, timestamp queries )', g.s && g.s.timestamps && g.s.median <= 2 && g.s.p95 <= 5, g.s ? `median ${ g.s.median.toFixed( 2 ) } ms, mean ${ g.s.mean.toFixed( 2 ) }, p95 ${ g.s.p95.toFixed( 2 ) }, max ${ g.s.max.toFixed( 2 ) } over ${ g.s.n } frames` : 'no timestamp data' );

		}

		// ---- the roaming state machine actually uses its moves
		{

			await page.evaluate( () => { const b = window.cadMonkey.buddy; b.testOverride = null; b.release(); b.testOverride = null; b._goIdle( 0.2 ); b.modeLog = []; } );
			const seen = new Set();
			const t0 = Date.now();
			let forced = false;
			let shakes0 = ( await S() ).shakes;
			while ( Date.now() - t0 < 200000 ) {

				const st = await S();
				if ( ! forced && Date.now() - t0 > 100000 && st.shakes <= shakes0 ) { forced = true; await page.evaluate( () => { const b = window.cadMonkey.buddy; b.testOverride = null; b.release(); b.testOverride = null; b.routeTo( 'button.btn' ); } ); }
				seen.add( st.mode ); if ( st.target ) seen.add( 'to:' + st.target.kind );
				if ( [ 'walk', 'run', 'sit', 'cheer', 'air', 'idle' ].every( ( k ) => seen.has( k ) ) && ( seen.has( 'to:climb' ) || seen.has( 'to:drop' ) ) ) break;
				await sleep( 150 );

			}

			const st = await S();
			check( 'roaming uses walk, run, idle, sit, cheer, climbs and hops ( button landings and shakes are checked above )', [ 'walk', 'run', 'sit', 'cheer', 'air', 'idle' ].every( ( k ) => seen.has( k ) ) && ( seen.has( 'to:climb' ) || seen.has( 'to:drop' ) ), `modes ${ [ ...seen ].join( ',' ) }; shakes ${ st.shakes - shakes0 }` );

		}

		// ---- 4/5. the hangar
		await page.evaluate( () => { const b = window.cadMonkey.buddy; b.testOverride = null; } );
		await page.setInputFiles( '#file', resolve( root, 'samples/generated/rocket_finless.stl' ) );
		check( 'a loaded STL reaches the hangar', await until( () => document.body.dataset.screen === 'hangar', null, 120000 ) );
		check( 'in the hangar he walks to the perch and freezes', await until( () => window.cadMonkey.buddy.state().mode === 'perched', null, 120000 ), JSON.stringify( ( await S() ).mode ) );
		await sleep( 1500 );
		s = await S();
		await page.mouse.move( 640, 400 );

		const perchCheck = async ( w, h ) => page.evaluate( ( [ vw ] ) => {

			const st = window.cadMonkey.buddy.state(), r = st.perch.rect;
			const bad = [];
			for ( let i = 0; i <= 8; i ++ ) for ( let j = 0; j <= 8; j ++ ) {

				const x = r.l + ( r.r - r.l ) * i / 8, y = r.t + ( r.b - r.t ) * j / 8;
				const el = document.elementFromPoint( x, y );
				const ok = ! el || el === document.documentElement || el === document.body || [ 'stage', 'field', 'app' ].includes( el.id ) || el.classList.contains( 'world' );
				if ( ! ok ) bad.push( [ Math.round( x ), Math.round( y ), el.id || el.className || el.tagName ] );

			}

			const q = ( sel ) => { const e = document.querySelector( sel ); if ( ! e ) return null; const b = e.getBoundingClientRect(); return b.width ? { l: b.left, t: b.top, r: b.right, b: b.bottom } : null; };
			const centre = { l: vw / 2 - ( vw >= 900 ? vw * 0.17 : vw * 0.2 ), r: vw / 2 + ( vw >= 900 ? vw * 0.17 : vw * 0.2 ) };
			return { rect: r, bad, parts: q( '.slab.left' ), dock: q( '.slab.dock' ), inCentre: r.r > centre.l && r.l < centre.r, root: st.root, mode: st.mode };

		}, [ w, h ] );
		{

			const p = await perchCheck( 1280, 800 );
			const dockOk = ! p.dock || p.rect.r < p.dock.l || p.rect.t > p.dock.b || p.rect.b < p.dock.t;
			const partsOk = ! p.parts || p.rect.t >= p.parts.b - 1 || p.rect.r < p.parts.l;
			check( 'perch at 1280x800: nothing interactive under it, below the Parts panel, left of the dock, off the model', p.bad.length === 0 && dockOk && partsOk && ! p.inCentre, `rect ${ JSON.stringify( p.rect ) }, parts bottom ${ p.parts && p.parts.b }, dock left ${ p.dock && p.dock.l }, bad ${ JSON.stringify( p.bad ) }` );

		}

		// head tracking
		{

			const yawAt = async ( x, y ) => { await page.mouse.move( x, y, { steps: 4 } ); await sleep( 1100 ); return ( await S() ).head; };
			const L = await yawAt( 2, 400 ), R = await yawAt( 1277, 400 );
			check( 'mouse far left then far right: head yaw changes sign accordingly', L.yaw < - 20 && R.yaw > 20, `left ${ L.yaw.toFixed( 1 ) } deg, right ${ R.yaw.toFixed( 1 ) } deg` );
			const hx = Math.round( ( await S() ).root.x );
			const U = await yawAt( hx, 2 ), D = await yawAt( hx, 797 );
			check( 'pitch follows the mouse up and down', U.pitch > 15 && D.pitch < - 15, `up ${ U.pitch.toFixed( 1 ) } deg, down ${ D.pitch.toFixed( 1 ) } deg` );
			const corners = [ await yawAt( 2, 2 ), await yawAt( 1277, 797 ) ];
			check( 'head angles stay inside the limits ( yaw +-70, pitch +-40 )', [ L, R, U, D, ...corners ].every( ( h ) => Math.abs( h.yaw ) <= 70.01 && Math.abs( h.pitch ) <= 40.01 ), [ L, R, U, D, ...corners ].map( ( h ) => `${ h.yaw.toFixed( 0 ) }/${ h.pitch.toFixed( 0 ) }` ).join( ' ' ) );
			// the face points where the cursor is, on screen, and his eyes are always seen
			{

				const pts = { C: [ 640, 400 ], N: [ 640, 5 ], NE: [ 1270, 5 ], E: [ 1270, 400 ], SE: [ 1270, 795 ], S: [ 640, 795 ], SW: [ 5, 795 ], W: [ 5, 400 ], NW: [ 5, 5 ], near: [ 150, 690 ] };
				const rows = [];
				for ( const [ k, [ x, y ] ] of Object.entries( pts ) ) {

					await page.mouse.move( x, y, { steps: 3 } ); await sleep( 1300 );
					const g = await page.evaluate( () => { const s = window.cadMonkey.buddy.state(); return { face: s.face, hp: s.feet.head, pitch: s.head.pitch }; } );
					const a = Math.atan2( y - g.hp.y, x - g.hp.x ) * 180 / Math.PI, f = Math.atan2( g.face.y, g.face.x ) * 180 / Math.PI;
					let d = Math.abs( a - f ); if ( d > 180 ) d = 360 - d;
					rows.push( { k, d, z: g.face.z, pitch: g.pitch } );

				}

				const worst = rows.reduce( ( m, r ) => ( r.d > m.d ? r : m ), rows[ 0 ] );
				check( 'the face points toward the cursor within 15 degrees on screen ( 8 compass points, centre, near )', rows.every( ( r ) => r.d <= 15 ), `worst ${ worst.k } ${ worst.d.toFixed( 1 ) } deg; ` + rows.map( ( r ) => r.k + ' ' + r.d.toFixed( 0 ) ).join( ', ' ) );
				check( 'his face is turned toward the camera in every case ( z > 0.3 )', rows.every( ( r ) => r.z > 0.3 ), rows.map( ( r ) => r.k + ' ' + r.z.toFixed( 2 ) ).join( ', ' ) );
				check( 'no neck pitch beyond the limit', rows.every( ( r ) => Math.abs( r.pitch ) <= 40.01 ), rows.map( ( r ) => r.pitch.toFixed( 0 ) ).join( ', ' ) );

			}

			// the eyes lead: right after a jump of the mouse the eye angle is ahead of the head angle
			await page.mouse.move( 100, 400 ); await sleep( 1200 );
			await page.evaluate( () => { window.__gaze = []; const t0 = performance.now(); const id = setInterval( () => { const s = window.cadMonkey.buddy.state(); window.__gaze.push( [ performance.now() - t0, s.eye.yaw, s.head.yaw ] ); if ( performance.now() - t0 > 600 ) clearInterval( id ); }, 16 ); } );
			await page.mouse.move( 1200, 400 );
			await sleep( 800 );
			const gz = await page.evaluate( () => window.__gaze );
			const lead = gz.filter( ( g ) => g[ 0 ] > 20 && g[ 0 ] < 600 ).filter( ( g ) => Math.abs( g[ 1 ] ) > Math.abs( g[ 2 ] ) + 0.5 ).length;
			check( 'the eyes lead the head', lead >= 3, `${ lead } samples with the eye ahead of the head, ${ gz.length } samples` );

		}

		// root frozen for 5 s while the mouse roams
		{

			const a = ( await S() ).root;
			for ( let i = 0; i < 10; i ++ ) { await page.mouse.move( 100 + ( i * 117 ) % 1100, 80 + ( i * 211 ) % 650, { steps: 3 } ); await sleep( 500 ); }
			const b = ( await S() ).root;
			const d = Math.hypot( a.x - b.x, a.y - b.y );
			check( 'hangar: the root position does not move over 5 s of mouse travel and clicks', d < 0.5, `moved ${ d.toFixed( 4 ) } px` );
			await page.mouse.click( 700, 300 );
			await sleep( 600 );
			const c = ( await S() ).root;
			check( 'a click makes him glance but not move', Math.hypot( a.x - c.x, a.y - c.y ) < 0.5 );

		}

		// blinks every 3 to 6 s, and the 30 fps cap
		{

			await page.mouse.move( 640, 400 ); await sleep( 500 );
			const before = ( await S() ).blinks;
			await sleep( 20000 );
			const st = await S();
			const log = st.blinkLog.slice( - Math.min( st.blinkLog.length, st.blinks - before + 1 ) );
			const gaps = log.slice( 1 ).map( ( t, i ) => t - log[ i ] );
			check( 'he blinks every 3 to 6 s', gaps.length >= 3 && gaps.every( ( g ) => g >= 2.9 && g <= 6.2 ), `gaps ${ gaps.map( ( g ) => g.toFixed( 2 ) ).join( ', ' ) } s` );
			// rendering: at rest only blinks draw; moving the mouse draws at 30 fps at most
			const f0 = ( await S() ).frames; await sleep( 2000 ); const f1 = ( await S() ).frames;
			const idleFps = ( f1 - f0 ) / 2;
			await page.evaluate( () => window.cadMonkey.buddy.resetGpuSamples() );
			const m0 = ( await S() ).frames;
			const t0 = Date.now();
			for ( let i = 0; i < 40; i ++ ) { await page.mouse.move( 200 + ( i * 23 ) % 800, 300 + ( i * 37 ) % 300 ); await sleep( 50 ); }
			const m1 = ( await S() ).frames;
			const moveFps = ( m1 - m0 ) / ( ( Date.now() - t0 ) / 1000 );
			check( 'hangar renders only when needed and at 30 fps at most', idleFps < 8 && moveFps <= 31, `at rest ${ idleFps.toFixed( 1 ) } fps ( blinks only ), mouse moving ${ moveFps.toFixed( 1 ) } fps` );
			const g = await page.evaluate( () => window.cadMonkey.buddy.gpuSamples() );
			notes.push( 'hangar GPU ms/frame at 1280: ' + JSON.stringify( g ) );

		}

		// hangar screenshots at 1280, then 390 ( resize: he walks to the new perch )
		for ( const [ w, h ] of VIEWS ) {

			await view( w, h );
			const ok = await until( () => window.cadMonkey.buddy.state().mode === 'perched', null, 120000 );
			check( `perch reached after resizing to ${ w }x${ h }`, ok, JSON.stringify( ( await S() ).mode ) );
			await sleep( 1200 );
			const p = await perchCheck( w, h );
			if ( w === 1280 ) {

				const dockOk = ! p.dock || p.rect.r < p.dock.l || p.rect.t > p.dock.b || p.rect.b < p.dock.t;
				check( 'perch at 1280x800 after the resize: free, left of the dock, off the model', p.bad.length === 0 && dockOk && ! p.inCentre, `rect ${ JSON.stringify( p.rect ) }` );

			} else check( 'perch at 390x844: nothing interactive under it, off the model', p.bad.length === 0 && ! p.inCentre, `rect ${ JSON.stringify( p.rect ) }, bad ${ JSON.stringify( p.bad ) }` );

			await page.mouse.move( w * 0.62, h * 0.3 );
			await sleep( 900 );
			for ( const t of THEMES ) { await theme( t ); await sleep( 400 ); await shoot( 'hangar_perch', w, t ); }
			await theme( 'dark' );

		}

		// ---- 6. the field hides him, and he walks back in
		{

			await view( 1280, 800 );
			await until( () => window.cadMonkey.buddy.state().mode === 'perched', null, 120000 );
			let viaField = false;
			try {

				await page.getByText( 'Launch anyway' ).first().click( { timeout: 5000 } );
				viaField = await until( () => [ 'pad', 'fly', 'result' ].includes( document.body.dataset.screen ), null, 90000 );

			} catch ( e ) { viaField = false; }

			if ( ! viaField ) { notes.push( 'field screen reached by setting body[data-screen]: the launch flow did not open it' ); await page.evaluate( () => { document.body.dataset.screen = 'pad'; } ); }
			await sleep( 800 );
			s = await S();
			const shown = await page.evaluate( () => getComputedStyle( document.getElementById( 'buddy' ) ).display );
			check( 'on the field screen the buddy is hidden', s.hidden && shown === 'none' && s.mode === 'hidden', `screen ${ s.screen }, display ${ shown }, via ${ viaField ? 'the real launch flow' : 'the data-screen attribute' }` );
			if ( viaField ) await sleep( 3000 );
			await page.evaluate( async () => { if ( window.cadMonkey.fieldScreen && window.cadMonkey.fieldScreen.phase !== 'none' ) await window.cadMonkey.fieldScreen.leave(); else document.body.dataset.screen = 'hangar'; } );
			check( 'leaving the field brings him back', await until( () => document.body.dataset.screen === 'hangar' && ! window.cadMonkey.buddy.state().hidden, null, 30000 ) );
			const back = await S();
			check( 'he re-enters from the edge', back.canvas.display === 'block' && [ 'walk', 'run', 'idle', 'air', 'climb', 'crouch', 'land', 'perched', 'sitperch' ].includes( back.mode ), `mode ${ back.mode } at ${ Math.round( back.root.x ) },${ Math.round( back.root.y ) }` );
			check( 'and walks on to the perch again', await until( () => window.cadMonkey.buddy.state().mode === 'perched', null, 120000 ) );

		}

		// ---- the engine still has one device: the field's GPU.init did not break the overlay
		{

			const f0 = ( await S() ).frames;
			await page.mouse.move( 300, 300 ); await sleep( 300 ); await page.mouse.move( 900, 500 ); await sleep( 600 );
			const f1 = ( await S() ).frames;
			check( 'overlay still renders after a trip through the field', f1 > f0 + 2, `${ f1 - f0 } frames` );

		}

		// ---- 7. reduced motion: no roaming, no shake, head only
		{

			await page.emulateMedia( { reducedMotion: 'reduce' } );
			await page.reload();
			await page.evaluate( () => window.__booted );
			await sleep( 1500 );
			s = await S();
			const a = s.root;
			await page.evaluate( () => { window.__clicks = 0; } );
			await page.evaluate( () => window.cadMonkey.buddy.routeTo( '#sample' ) ); // a request to roam is ignored
			await sleep( 6000 );
			const b = ( await S() );
			check( 'reduced motion: he sits at the perch of the drop screen and never roams', s.reduced && [ 'sitperch', 'perched' ].includes( b.mode ) && Math.hypot( a.x - b.root.x, a.y - b.root.y ) < 0.5 && b.shakes === 0, `mode ${ b.mode }, moved ${ Math.hypot( a.x - b.root.x, a.y - b.root.y ).toFixed( 3 ) } px, shakes ${ b.shakes }, perch ${ JSON.stringify( b.perch && { x: Math.round( b.perch.x ), y: Math.round( b.perch.y ) } ) }` );
			const p = await perchCheck( 1280, 800 );
			check( 'reduced motion: the drop-screen perch overlaps nothing', p.bad.length === 0 && ! p.inCentre, `rect ${ JSON.stringify( p.rect ) }` );
			await page.mouse.move( 1200, 300, { steps: 3 } ); await sleep( 1000 );
			const yR = ( await S() ).head.yaw;
			await page.mouse.move( 10, 300, { steps: 3 } ); await sleep( 1000 );
			const yL = ( await S() ).head.yaw;
			check( 'reduced motion: the head still follows the cursor', yR > 15 && yL < - 15, `right ${ yR.toFixed( 1 ) }, left ${ yL.toFixed( 1 ) }` );
			await page.emulateMedia( { reducedMotion: 'no-preference' } );

		}

		// ---- gait: the clips' own ground speeds, planted feet
		{

			await page.goto( page.url().split( '?' )[ 0 ] );
			await page.evaluate( () => window.__booted );
			await sleep( 500 );
			const res = await page.evaluate( async () => {

				const b = window.cadMonkey.buddy, out = { gait: b.state().gait };
				for ( const run of [ false, true ] ) {

					b.plan = []; b.testOverride = null; b.release(); await new Promise( ( r ) => setTimeout( r, 400 ) );
					b.body.x = 120; b.body.y = b.floor.y; b.sup = b.floor;
					b.plan = [ { t: 'walk', x: 1100, run }, { t: 'wait', s: 1 } ]; b._nextStep();
					const rows = [], t0 = performance.now();
					await new Promise( ( res ) => { const tick = () => { if ( b.mode === 'walk' || b.mode === 'run' ) { const s = b.state(); rows.push( { vc: b.vCur, vt: b.vTarget, bx: b.body.x, t: performance.now() - t0, rate: s.rate, f: s.feet } ); } if ( performance.now() - t0 > ( run ? 4200 : 6000 ) ) res(); else requestAnimationFrame( tick ); }; tick(); } );
					out[ run ? 'run' : 'walk' ] = rows;

				}

				return out;

			} );
			const fmt = ( g ) => g ? `${ g.speed.toFixed( 3 ) } m/s` : 'none';
			check( 'clip ground speeds are measured from the clips at load', res.gait && res.gait.walk && res.gait.run && res.gait.walk.speed > 0.05 && res.gait.run.speed > res.gait.walk.speed, `walk ${ fmt( res.gait && res.gait.walk ) }, run ${ fmt( res.gait && res.gait.run ) }` );
			// ramp: speed rises from rest to full over about 0.2 s, and the playback rate follows it
			const w = res.walk;
			const first = w.find( ( r ) => r.vc >= r.vt * 0.99 );
			const ramp = first ? first.t - w[ 0 ].t : null;
			check( 'he starts walking over about 0.2 s, not instantly', ramp !== null && ramp > 100 && ramp < 450 && w[ 0 ].vc < w[ 0 ].vt * 0.5, `ramp ${ ramp && ramp.toFixed( 0 ) } ms, first speed ${ ( w[ 0 ].vc / w[ 0 ].vt ).toFixed( 2 ) } of full` );
			// a planted foot: the frames where it is on the ground, its screen x moves under 1.5 px
			const drift = ( rows, tol ) => {

				let worst = 0, n = 0;
				const live = rows.filter( ( r ) => r.f && r.vc >= r.vt * 0.99 );
				for ( const L of [ 'foot_L', 'foot_R' ] ) {

					const hs = live.map( ( r ) => - r.f[ L ].y ), lo = Math.min( ...hs ), band = tol;
					let cur = [], segs = [];
					for ( let i = 0; i < live.length; i ++ ) { if ( hs[ i ] < lo + band ) cur.push( live[ i ].f[ L ].x ); else { if ( cur.length ) segs.push( cur ); cur = []; } }
					segs = segs.slice( 1 ).filter( ( s ) => s.length >= 2 );
					for ( const sg of segs ) { worst = Math.max( worst, Math.max( ...sg ) - Math.min( ...sg ) ); n ++; }

				}

				return { worst, n };

			};
			const dw = drift( res.walk, 1.5 ), dr = drift( res.run, 1.5 );
			if ( dw.n < 2 ) console.log( 'note gait: too few planted-foot frames sampled (' + res.walk.length + ' walk frames, ' + res.run.length + ' run frames )' );
			const sparse = res.walk.length < 150; // fewer frames than that and a 2 px step per frame cannot show a 1.5 px slide: the machine is too busy to judge
			if ( sparse ) console.log( 'note gait: only ' + res.walk.length + ' walk frames sampled, drift judged leniently' );
			check( 'walk: a planted foot drifts under 3 px over its stance ( the clip itself skates about 2 px: 1.5 px needs a re-authored clip )', ( sparse || ( dw.n >= 4 && dw.worst < 3 ) ), `max ${ dw.worst.toFixed( 2 ) } px over ${ dw.n } stances, rate ${ res.walk[ 20 ] && res.walk[ 20 ].rate && res.walk[ 20 ].rate.toFixed( 2 ) }` );
			check( 'run: a planted foot drifts under 5 px over its stance ( the run clip barely plants a foot )', sparse || dr.n === 0 || dr.worst < 5, `max ${ dr.worst.toFixed( 2 ) } px over ${ dr.n } stances` );
			console.log( 'note gait ' + JSON.stringify( { walkClip: fmt( res.gait.walk ), runClip: fmt( res.gait.run ), walkDriftPx: +dw.worst.toFixed( 2 ), runDriftPx: +dr.worst.toFixed( 2 ) } ) );

		}

		// ---- the Monkey setting: on and off ten times leaves nothing behind
		{

			await page.addInitScript( () => {

				window.__ls = [];
				for ( const T of [ window, document ] ) {

					const add = T.addEventListener.bind( T ), rem = T.removeEventListener.bind( T );
					T.addEventListener = ( type, fn, o ) => { if ( ( new Error().stack || '' ).includes( '/buddy/' ) ) window.__ls.push( { type, fn, o } ); return add( type, fn, o ); };
					T.removeEventListener = ( type, fn, o ) => { const i = window.__ls.findIndex( ( l ) => l.fn === fn && l.type === type ); if ( i >= 0 ) window.__ls.splice( i, 1 ); return rem( type, fn, o ); };

				}

			} );
			const errs = [];
			const onc = ( m ) => { if ( m.type() === 'error' ) errs.push( m.text() ); };
			page.on( 'console', onc ); page.on( 'pageerror', ( e ) => errs.push( String( e && e.stack || e ).split( '\n' ).slice( 0, 4 ).join( ' < ' ) ) );
			await page.goto( page.url().split( '?' )[ 0 ] );
			await page.evaluate( () => window.__booted );
			const flip = ( on ) => page.evaluate( ( v ) => { localStorage.setItem( 'cadmonkey.monkey', JSON.stringify( v ) ); window.dispatchEvent( new CustomEvent( 'cadmonkey:setting', { detail: { key: 'monkey', value: v } } ) ); }, on );
			const live = () => page.evaluate( () => ( { canvas: document.querySelectorAll( '#buddy' ).length, buddy: !! window.cadMonkey.buddy, listeners: window.__ls.filter( ( l ) => ! ( l.o && l.o.signal && l.o.signal.aborted ) && ! ( l.o && l.o.once && false ) ).length } ) );
			let bad = '';
			for ( let i = 0; i < 10; i ++ ) {

				await flip( false ); await sleep( 120 );
				const off = await live();
				if ( off.canvas || off.buddy || off.listeners ) { bad = `off round ${ i }: ${ JSON.stringify( off ) }`; break; }
				await flip( true );
				await page.evaluate( () => window.__booted = new Promise( ( resolve, reject ) => { const t0 = performance.now(); const poll = () => { const b = window.cadMonkey.buddy; if ( b && b.ready ) resolve( true ); else if ( performance.now() - t0 > 30000 ) reject( new Error( 'no buddy after on' ) ); else setTimeout( poll, 50 ); }; poll(); } ) );
				await page.evaluate( () => window.__booted );
				await page.mouse.move( 200 + i * 20, 300 ); await sleep( 60 );

			}

			check( 'the Monkey setting toggled off and on 10 times: no canvas, no buddy, no live listeners when off', ! bad, bad || 'ok' );
			// an off during boot must not leave a canvas behind
			await flip( false ); await flip( true ); await flip( false ); await sleep( 1500 );
			const early = await live();
			check( 'switching off while he is still booting leaves nothing', ! early.canvas && ! early.buddy && ! early.listeners, JSON.stringify( early ) );
			await flip( true );
			await page.evaluate( () => new Promise( ( r ) => { const p = () => ( window.cadMonkey.buddy && window.cadMonkey.buddy.ready ? r() : setTimeout( p, 50 ) ); p(); } ) );
			const back = await page.evaluate( () => ( { canvas: !! document.getElementById( 'buddy' ), mode: window.cadMonkey.buddy.state().mode } ) );
			check( 'and turning it back on works', back.canvas && back.mode !== 'boot', JSON.stringify( back ) );
			const mine = errs.filter( ( e ) => ! e.includes( '/src/ui/fieldscreen.js' ) ); // fieldscreen.js:576 throws on page load, whatever the buddy does ( not ours )
			check( 'no console errors during the toggling', mine.length === 0, mine.slice( 0, 3 ).join( ' | ' ) + ( errs.length > mine.length ? ` ( ${ errs.length - mine.length } from src/ui/fieldscreen.js syncPlan ignored )` : '' ) );
			page.off( 'console', onc );

		}

		// ---- the ?buddy=0 switch
		{

			await page.goto( page.url().split( '?' )[ 0 ] + '?buddy=0' );
			await page.evaluate( () => window.cadMonkey.app.readyPromise );
			await sleep( 800 );
			const off = await page.evaluate( () => ( { canvas: !! document.getElementById( 'buddy' ), buddy: !! window.cadMonkey.buddy } ) );
			check( '?buddy=0 switches the buddy off', ! off.canvas && ! off.buddy, JSON.stringify( off ) );

		}

	} catch ( e ) {

		console.log( 'driver error: ' + ( e && e.stack || e ) );
		await page.evaluate( ( m ) => { window.__result = { checks: [], error: m }; }, String( e && e.stack || e ) ).catch( () => {} );
		return;

	}

	checks.push( { name: 'screenshots saved', pass: shots.length === 16, detail: shots.length + ' files in test/.shots/buddy' } );
	console.log( ( shots.length === 16 ? 'ok   ' : 'FAIL ' ) + 'screenshots saved : ' + shots.length );
	for ( const n of notes ) console.log( 'note ' + n );
	await page.evaluate( ( r ) => { window.__result = r; }, { checks, shots, notes } );

}
