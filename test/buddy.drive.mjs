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
			check( 'overlay GPU time is 2 ms per frame or less at 1280 ( roaming, timestamp queries )', g.s && g.s.timestamps && g.s.median <= 2 && g.s.p95 <= 2.5, g.s ? `median ${ g.s.median.toFixed( 2 ) } ms, mean ${ g.s.mean.toFixed( 2 ) }, p95 ${ g.s.p95.toFixed( 2 ) }, max ${ g.s.max.toFixed( 2 ) } over ${ g.s.n } frames` : 'no timestamp data' );

		}

		// ---- the roaming state machine actually uses its moves
		{

			await page.evaluate( () => { const b = window.cadMonkey.buddy; b.testOverride = null; b.release(); b.testOverride = null; b._goIdle( 0.2 ); b.modeLog = []; } );
			const seen = new Set();
			const t0 = Date.now();
			let shakes0 = ( await S() ).shakes;
			while ( Date.now() - t0 < 150000 ) {

				const st = await S();
				seen.add( st.mode ); if ( st.target ) seen.add( 'to:' + st.target.kind );
				if ( [ 'walk', 'run', 'sit', 'cheer', 'air', 'idle' ].every( ( k ) => seen.has( k ) ) && st.shakes > shakes0 && seen.has( 'to:climb' ) ) break;
				await sleep( 150 );

			}

			const st = await S();
			check( 'roaming uses walk, run, idle, sit, cheer, jumps to buttons and hops', [ 'walk', 'run', 'sit', 'cheer', 'air', 'idle' ].every( ( k ) => seen.has( k ) ) && st.shakes > shakes0, `modes ${ [ ...seen ].join( ',' ) }; shakes ${ st.shakes - shakes0 }` );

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
			const U = await yawAt( 640, 2 ), D = await yawAt( 640, 797 );
			check( 'pitch follows the mouse up and down', U.pitch > 15 && D.pitch < - 15, `up ${ U.pitch.toFixed( 1 ) } deg, down ${ D.pitch.toFixed( 1 ) } deg` );
			const corners = [ await yawAt( 2, 2 ), await yawAt( 1277, 797 ) ];
			check( 'head angles stay inside the limits ( yaw +-70, pitch +-40 )', [ L, R, U, D, ...corners ].every( ( h ) => Math.abs( h.yaw ) <= 70.01 && Math.abs( h.pitch ) <= 40.01 ), [ L, R, U, D, ...corners ].map( ( h ) => `${ h.yaw.toFixed( 0 ) }/${ h.pitch.toFixed( 0 ) }` ).join( ' ' ) );
			// the eyes lead: right after a jump of the mouse the eye angle is ahead of the head angle
			await page.mouse.move( 640, 400 ); await sleep( 1200 );
			await page.evaluate( () => { window.__gaze = []; const t0 = performance.now(); const id = setInterval( () => { const s = window.cadMonkey.buddy.state(); window.__gaze.push( [ performance.now() - t0, s.eye.yaw, s.head.yaw ] ); if ( performance.now() - t0 > 600 ) clearInterval( id ); }, 16 ); } );
			await page.mouse.move( 100, 400 );
			await sleep( 800 );
			const gz = await page.evaluate( () => window.__gaze );
			const lead = gz.filter( ( g ) => g[ 0 ] > 20 && g[ 0 ] < 300 ).filter( ( g ) => Math.abs( g[ 1 ] ) > Math.abs( g[ 2 ] ) + 0.5 ).length;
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
			const before = ( await S() ).blinkLog.length;
			await sleep( 20000 );
			const st = await S();
			const log = st.blinkLog.slice( - ( st.blinkLog.length - before ) - 1 );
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
