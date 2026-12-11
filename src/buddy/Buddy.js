import { Vector3, Quaternion, Matrix4 } from '../engine/math/index.js';
import { BuddyRenderer } from './render.js';
import { Body, Spring, SmoothDamp, STEP, bodyPxFor, solveJump } from './physics.js';
import { collectPlatforms, choosePerch, footprintFree, isBackdrop } from './platforms.js';
import { BuddySounds } from './sounds.js';
import { measureGait } from './gait.js';

// The monkey buddy: a small capuchin who lives on top of the app UI ( src/buddy/README is this header ).
//
//   drop / parse / error : roams the page. Walks and runs along the top edges of the visible elements,
//                          sits, looks at the cursor, jumps onto buttons and shakes them, hops down, cheers.
//   hangar               : walks to a perch that overlaps nothing, freezes there, and only aims neck and
//                          head at the cursor ( eyes lead, head follows ), blinking every 3 to 6 s.
//   field screens        : hidden ( the field has the real 3D monkey ). Walks back in from an edge after.
//
// Physics runs in screen pixels at a real scale ( body plus head = 0.40 m ), 9.81 m/s^2, velocity Verlet at
// a fixed 1/120 s. A landing kicks a damped spring ( 8 Hz, zeta 0.25 ) on the element under his feet.

const ROAM = new Set( [ 'drop', 'parse', 'error' ] );
const WALK_V = 0.5, RUN_V = 1.8; // m/s on the ground ( clip speeds below are scaled to match the stride )
const WALK_CLIP_V = 0.42, RUN_CLIP_V = 1.8; // fallbacks only: the real clip speeds are measured from the clips at load ( gait.js )
const ACCEL_T = 0.2; // seconds to get from rest to full speed, and back
const CLIMB_V = 0.45; // m/s up the side of a panel
const D2R = Math.PI / 180;
const MAX_YAW = 70 * D2R, MAX_PITCH = 40 * D2R;
const clamp = ( v, a, b ) => Math.min( b, Math.max( a, v ) );
const rnd = ( a, b ) => a + Math.random() * ( b - a );
const wrap = ( a ) => a - Math.PI * 2 * Math.floor( ( a + Math.PI ) / ( Math.PI * 2 ) );
const _q = new Quaternion(), _q2 = new Quaternion(), _a = new Vector3(), _b = new Vector3(), _M = new Matrix4();
const worldQuat = ( W, i, out ) => out.setFromRotationMatrix( _M.fromArray( W, i ) );

export class Buddy {

	constructor() {

		window.cadMonkey = window.cadMonkey || {};
		window.cadMonkey.buddy = this;
		this.disabled = new URLSearchParams( location.search ).get( 'buddy' ) === '0';
		this.ready = false;
		this.failed = null;
		this.hidden = false;
		this.screen = document.body.dataset.screen || 'drop';
		this.mode = 'boot';
		this.simT = 0; this.acc = 0; this.modeT = 0;
		this.vw = window.innerWidth; this.vh = window.innerHeight; this.bodyPx = bodyPxFor( this.vw );
		this.dpr = Math.min( 2, window.devicePixelRatio || 1 );
		this.body = new Body();
		this.sup = null; // the platform he stands on
		this.heading = 0; this.faceDir = 1; this.vCur = 0; this.vTarget = 0; this.groundV = 0; this.gaitLayer = null; this.gaitKey = 'walk'; this.gaitLayerSpeed = 1;
		this.platforms = []; this.perch = null; this.plan = []; this.step = null; this.target = null;
		this.cursor = { x: this.vw / 2, y: this.vh / 2, moved: 0, known: false };
		this.eyeYaw = new SmoothDamp( 0.035 ); this.eyePitch = new SmoothDamp( 0.035 );
		this.headYaw = new SmoothDamp( 0.12 ); this.headPitch = new SmoothDamp( 0.12 );
		this.aim = { yaw: 0, pitch: 0, w: 1 };
		this.glanceT = 0; this.nextBlink = rnd( 3, 6 ); this.blinkT = - 1;
		this.settled = false; this.dirty = true; this.lastDraw = 0; this.lastTick = 0;
		this.springs = new Map(); // el -> { y, r, orig }
		this.frozen = new Map();
		this.lastJump = null; this.rec = null;
		this.nextDecision = 0;
		this.reducedMq = window.matchMedia ? window.matchMedia( '(prefers-reduced-motion: reduce)' ) : { matches: false, addEventListener() {} };
		this.reduced = this.reducedMq.matches;
		this.sounds = new BuddySounds();
		this.testOverride = null;
		if ( this.disabled ) { this.mode = 'off'; return; }

		const c = this.canvas = document.createElement( 'canvas' );
		c.id = 'buddy';
		c.setAttribute( 'aria-hidden', 'true' );
		c.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:6;display:block;background:transparent;';
		document.body.appendChild( c );
		this.r = new BuddyRenderer( c );
		this._wire();
		this._boot();

	}

	// ------------------------------------------------------------------ setup

	_wire() {

		// every listener and observer is registered here so dispose() can take them all back
		const sig = ( this.abort = new AbortController() ).signal;
		this.observers = [
			new MutationObserver( () => this._onScreen( document.body.dataset.screen ) ),
			new MutationObserver( () => { this.r.setTheme( document.documentElement.dataset.theme ); this.dirty = true; } ),
		];
		this.observers[ 0 ].observe( document.body, { attributes: true, attributeFilter: [ 'data-screen' ] } );
		this.observers[ 1 ].observe( document.documentElement, { attributes: true, attributeFilter: [ 'data-theme' ] } );
		this.r.setTheme( document.documentElement.dataset.theme );
		// the DOM, throttled: panels open, lists grow, hidden elements appear
		this._mutT = 0;
		this.domObserver = new MutationObserver( () => this._queueRefresh() );
		const app = document.getElementById( 'app' ) || document.body;
		this.domObserver.observe( app, { childList: true, subtree: true, attributes: true, attributeFilter: [ 'class', 'hidden' ] } );
		window.addEventListener( 'resize', () => this._onResize(), { signal: sig } );
		window.addEventListener( 'pointermove', ( e ) => this._onPointer( e, false ), { capture: true, passive: true, signal: sig } );
		window.addEventListener( 'pointerdown', ( e ) => this._onPointer( e, true ), { capture: true, passive: true, signal: sig } );
		document.addEventListener( 'visibilitychange', () => { this.lastTick = 0; this.dirty = true; }, { signal: sig } );
		const rm = () => { this.reduced = this.reducedMq.matches; this._onScreen( this.screen, true ); };
		if ( this.reducedMq.addEventListener ) this.reducedMq.addEventListener( 'change', rm, { signal: sig } );

	}

	/** take the buddy off the page for good: loop, listeners, observers, canvas, sound; the page goes back as it was */
	dispose() {

		if ( this.disposed ) return;
		this.disposed = true; this.dead = true;
		if ( this.abort ) this.abort.abort();
		for ( const o of this.observers || [] ) o.disconnect();
		if ( this.domObserver ) this.domObserver.disconnect();
		if ( this._mutPending ) { clearTimeout( this._mutPending ); this._mutPending = 0; }
		for ( const [ el, sp ] of this.springs ) { el.style.transform = sp.orig; el.style.transition = sp.origTr; }
		this.springs.clear(); this.frozen.clear();
		try { if ( this.r && this.r.ctx ) this.r.ctx.unconfigure(); } catch ( _ ) { /* never configured */ }
		if ( this.canvas ) this.canvas.remove();
		if ( this.sounds ) this.sounds.dispose();
		if ( this.r ) this.r.dispose();
		if ( window.cadMonkey && window.cadMonkey.buddy === this ) window.cadMonkey.buddy = null;

	}

	async _boot() {

		try {

			await new Promise( ( r ) => setTimeout( r, 0 ) ); // main.js sets app.readyPromise right after constructing us
			const app = window.cadMonkey.app;
			if ( app && app.readyPromise ) await app.readyPromise.catch( () => {} );
			await new Promise( ( r ) => ( window.requestIdleCallback ? requestIdleCallback( r, { timeout: 1500 } ) : setTimeout( r, 300 ) ) );
			if ( this.disposed ) return;
			await this.r.init();
			if ( this.disposed ) return;
			this._installAim();
			this._measure();
			this.r.monkey.model.play( 'idle', { fade: 0.01 } );
			this.ready = true;
			this._onScreen( document.body.dataset.screen, true );
			requestAnimationFrame( ( t ) => this._tick( t ) );

		} catch ( e ) {

			this.failed = String( e && e.message || e );
			console.warn( 'buddy: unavailable (' + this.failed + ')' );
			if ( this.canvas ) this.canvas.remove();

		}

	}

	_measure() {

		this.vw = window.innerWidth; this.vh = window.innerHeight; this.dpr = Math.min( 2, window.devicePixelRatio || 1 );
		this.bodyPx = bodyPxFor( this.vw );
		this.ppm = this.bodyPx / 0.4;
		this.body.setScale( this.ppm );
		this.r.resize( this.vw, this.vh, this.bodyPx, this.dpr );

	}

	// ------------------------------------------------------------------ events

	_onPointer( e, down ) {

		this.cursor.x = e.clientX; this.cursor.y = e.clientY; this.cursor.known = true; this.cursor.moved = performance.now();
		if ( down ) this.glanceT = 0.6;
		this.dirty = true; this.settled = false;

	}

	_onResize() {

		if ( ! this.ready ) return;
		this._measure();
		this.body.x = clamp( this.body.x, 20, this.vw - 20 );
		if ( this.body.y > this.vh ) this.body.y = this.vh;
		this._refreshPlatforms( true );
		this._onScreen( this.screen, true );

	}

	_queueRefresh() {

		if ( ! this.ready || this._mutPending ) return;
		const wait = Math.max( 0, 250 - ( performance.now() - this._mutT ) );
		this._mutPending = setTimeout( () => { this._mutPending = 0; this._mutT = performance.now(); this._refreshPlatforms( false ); }, wait );

	}

	_onScreen( screen, force = false ) {

		if ( this.dead ) return;
		try { this._onScreen2( screen, force ); } catch ( e ) { this._die( e ); }

	}

	_onScreen2( screen, force ) {

		if ( ! this.ready ) { this.screen = screen; return; }
		const prev = this.screen;
		if ( screen === prev && ! force && ! this.hidden ) return;
		this.screen = screen;
		const wasHidden = this.hidden;
		this.hidden = ! ( ROAM.has( screen ) || screen === 'hangar' );
		if ( this.hidden ) {

			this.canvas.style.display = 'none';
			this.r.clear();
			this.mode = 'hidden'; this.plan = []; this.step = null;
			return;

		}

		this.canvas.style.display = 'block';
		this._refreshPlatforms( true );
		this.dirty = true;
		if ( wasHidden || this.mode === 'boot' || this.mode === 'hidden' ) { this._enterFromEdge(); return; }
		if ( this.reduced ) { this._seatAtPerch(); return; }
		this.plan = []; this.step = null;
		if ( this.mode === 'climb' || this.mode === 'crouch' ) this._goIdle( 0.3 );
		if ( screen === 'hangar' ) this._planToPerch();
		else if ( this.mode === 'perched' || this.mode === 'sitperch' ) this._goIdle( 1 );

	}

	// ------------------------------------------------------------------ platforms and the perch

	_refreshPlatforms( force ) {

		if ( ! this.ready || this.hidden || this.dead ) return;
		try { this._refresh2( force ); } catch ( e ) { this._die( e ); }

	}

	_refresh2( force ) {


		this.platforms = collectPlatforms( this.vw, this.vh, this.bodyPx, this.frozen );
		this.floor = this.platforms.find( ( p ) => p.floor );
		const stillPerched = this.perch && ( this.mode === 'perched' || this.mode === 'sitperch' ) && ! force;
		if ( ! stillPerched ) this.perch = this._findPerch();
		else {

			// the perch must still be free; if the layout moved under him, find another and walk over
			const f = this.bodyPx;
			if ( ! footprintFree( this.perch.rect.l, this.perch.rect.t, this.perch.rect.r, this.perch.rect.b ) ) { this.perch = this._findPerch(); this._planToPerch(); void f; }

		}

		this._reconcileSupport();

	}

	_findPerch() {

		const p = choosePerch( this.platforms, this.vw, this.vh, this.bodyPx );
		if ( p ) return p;
		const fw = this.bodyPx * 0.85;
		return { x: fw, y: this.vh, plat: this.floor, rect: { l: fw / 2, t: this.vh - this.bodyPx, r: fw * 1.5, b: this.vh } };

	}

	// he stands on an element that may have moved or gone: follow it, or fall
	_reconcileSupport() {

		const s = this.sup;
		if ( ! s || this.mode === 'air' || this.mode === 'climb' ) return;
		const now = s.floor ? this.floor : this.platforms.find( ( p ) => p.el === s.el );
		if ( ! now ) { this._fall( 0 ); return; }
		this.sup = now;
		if ( Math.abs( now.y - this.body.y ) > 0.5 && this.mode !== 'perched' && this.mode !== 'sitperch' ) {

			if ( now.y < this.body.y - 0.5 ) this.body.y = now.y; else this._fall( 0 );

		} else if ( this.mode === 'perched' || this.mode === 'sitperch' ) {

			if ( Math.abs( now.y - this.body.y ) > 0.5 ) this._seatAtPerch();

		}

		this.body.x = clamp( this.body.x, now.x0 + 2, Math.max( now.x0 + 2, now.x1 - 2 ) );

	}

	// ------------------------------------------------------------------ behaviour

	_fall( vx ) {

		this.mode = 'air'; this.sup = null; this.body.vx = vx; this.body.vy = 0; this.plan = []; this.step = null;
		this._play( 'jump-off', { loop: false, fade: 0.1, speed: 0.6 } );

	}

	_enterFromEdge() {

		const left = Math.random() < 0.5;
		this.body.x = left ? - this.bodyPx : this.vw + this.bodyPx;
		this.body.y = this.vh; this.sup = this.floor;
		this.faceDir = left ? 1 : - 1;
		if ( this.reduced ) { this._seatAtPerch(); return; }
		this.mode = 'idle';
		this.plan = [ { t: 'walk', x: left ? 60 : this.vw - 60, run: false } ];
		if ( this.screen === 'hangar' ) this._planToPerch( true ); else this.plan.push( { t: 'wait', s: rnd( 0.6, 1.5 ) } );
		this._nextStep();

	}

	_seatAtPerch() {

		const p = this.perch || ( this.perch = this._findPerch() );
		this.body.x = p.x; this.body.y = p.y; this.body.vx = 0; this.body.vy = 0; this.sup = p.plat;
		this.plan = []; this.step = null;
		this.mode = 'sitperch'; this.modeT = 0; this.settled = false;
		this.perchHeading = p.x < this.vw / 2 ? 0.3 : - 0.3;
		this.faceDir = this.perchHeading > 0 ? 1 : - 1;
		this.heading = this.perchHeading;
		this.perchT = 0; this.settleLeft = 0.6;
		this._play( 'idle', { fade: 0.2 } );
		this.dirty = true;

	}

	_goIdle( s = rnd( 1.2, 3.2 ) ) {

		this.mode = 'idle'; this.modeT = s; this.body.vx = 0;
		this._play( 'idle', { fade: 0.25 } );

	}

	_play( clip, { fade = 0.25, loop = true, speed = 1, from = 0 } = {} ) {

		const l = this.r.monkey.play( clip, { fade, loop, speed, from } );
		if ( l ) l.speed = speed;
		this.clip = clip;
		return l;

	}

	// where the face points, in screen terms ( x right, y down, z toward the camera ), for tests
	_face() {

		const m = this.r && this.r.monkey && this.r.monkey.model;
		if ( ! m || ! this.ready || ! this.faceLocal ) return null;
		const d = this._headDir( m, new Vector3() ).transformDirection( this.r.monkey.root.matrixWorld );
		return { x: d.x, y: - d.y, z: d.z };

	}

	// screen position ( px ) of the four ground limbs and the head joint, for tests
	_feet() {

		const m = this.r && this.r.monkey && this.r.monkey.model;
		if ( ! m || ! this.ready ) return null;
		const out = {}, v = new Vector3();
		for ( const n of [ 'foot_L', 'foot_R', 'hand_L', 'hand_R', 'head' ] ) {

			const i = m.gltf.nodes.findIndex( ( x ) => x.name === n ); if ( i < 0 ) continue;
			v.set( m.world[ i * 16 + 12 ], m.world[ i * 16 + 13 ], m.world[ i * 16 + 14 ] ).applyMatrix4( this.r.monkey.root.matrixWorld );
			out[ n ] = { x: this.vw / 2 + v.x * this.ppm, y: this.vh / 2 - v.y * this.ppm };

		}

		return out;

	}

	// measured ground speed of a locomotion clip ( m/s ) and the phase to enter it at
	_gait( key ) {

		const g = this.gait && this.gait[ key ];
		return g ? { speed: g.speed, start: g.start } : { speed: key === 'run' ? RUN_CLIP_V : WALK_CLIP_V, start: 0 };

	}

	_nextStep() {

		const s = this.step = this.plan.shift() || null;
		if ( ! s ) { this._afterPlan(); return; }
		switch ( s.t ) {

			case 'walk': {

				const was = this.mode;
				this.goalX = s.x; this.mode = s.run ? 'run' : 'walk';
				this.gaitKey = s.run ? 'run' : 'walk';
				const g = this._gait( this.gaitKey );
				// planted feet need rate * clipSpeed = ground speed: the ground speed follows the clip inside a sane rate range
				this.vTarget = clamp( ( s.run ? RUN_V : WALK_V ) / g.speed, 0.6, 1.7 ) * g.speed * this.ppm;
				if ( was !== 'walk' && was !== 'run' ) this.vCur = 0;
				this.gaitLayerSpeed = Math.max( 0.12, this.vCur / this.ppm / g.speed );
				// enter the loop with the feet down, so the fade-in from idle does not pop
				const had = this.r.monkey.model.layers.some( ( l ) => l.clip.name === this.gaitKey && l.target === 1 );
				this.gaitLayer = this._play( this.gaitKey, { fade: 0.2, speed: this.gaitLayerSpeed, from: had ? 0 : g.start } );
				break;

			}

			case 'wait': this._goIdle( s.s ); break;
			case 'sit': this.mode = 'sit'; this.modeT = s.s; this._play( 'crouch-work', { fade: 0.25 } ); break;
			case 'cheer': this.mode = 'cheer'; this.modeT = 1.5; this._play( 'cheer', { fade: 0.2 } ); break;
			case 'jump': this.mode = 'crouch'; this.modeT = 0.2; this._play( 'crouch-work', { fade: 0.08 } ); break;
			case 'drop': this._startDrop( s ); break;
			case 'climb': this.mode = 'climb'; this.faceDir = s.e.side < 0 ? 1 : s.e.side > 0 ? - 1 : ( s.e.sx < this.vw / 2 ? 1 : - 1 ); this.body.x = s.e.sx; this._play( 'climb-on', { fade: 0.15, speed: 0.9 } ); break;
			case 'perch': this._seatAtPerch(); break;
			default: this._nextStep();

		}

	}

	_afterPlan() {

		if ( this.screen === 'hangar' ) { this._seatAtPerch(); return; }
		this._goIdle();
		this.nextDecision = this.simT + rnd( 1.5, 3.5 );

	}

	// who is under the cursor / focused: not a place to land
	_blocked( p ) {

		if ( ! p.el ) return false;
		const c = this.cursor;
		const hit = c.known ? document.elementFromPoint( c.x, c.y ) : null;
		if ( hit && ( p.el === hit || p.el.contains( hit ) ) ) return true;
		const a = document.activeElement;
		if ( a && ( a === p.el || p.el.contains( a ) ) && a !== document.body ) return true;
		return false;

	}

	_nearCursor( x, y ) {

		return this.cursor.known && Math.hypot( x - this.cursor.x, y - this.cursor.y ) < 80;

	}

	_decide() {

		const s = this.sup;
		if ( ! s || this.reduced ) return;
		const opts = [];
		const span = s.x1 - s.x0;
		if ( span > 90 ) {

			opts.push( [ 3, () => { this.plan = [ { t: 'walk', x: this._randX( s, 70 ), run: false }, { t: 'wait', s: rnd( 1, 2.5 ) } ]; } ] );
			if ( span > 300 ) opts.push( [ 1.6, () => { this.plan = [ { t: 'walk', x: this._randX( s, 220 ), run: true }, { t: 'wait', s: rnd( 0.8, 2 ) } ]; } ] );

		}

		opts.push( [ 1.4, () => { this.plan = [ { t: 'sit', s: rnd( 2.5, 5 ) } ]; } ] );
		opts.push( [ 0.7, () => { this.plan = [ { t: 'cheer' } ]; } ] );
		opts.push( [ 1.5, () => { this.plan = [ { t: 'wait', s: rnd( 2, 4 ) } ]; } ] );
		const jumps = this._jumpTargets( s, true );
		if ( jumps.length ) opts.push( [ 4.2, () => { this._planEdge( jumps[ Math.floor( Math.random() * jumps.length ) ] ); } ] );
		const climbs = this._climbEdges( s );
		if ( climbs.length ) opts.push( [ 2.4, () => { this._planEdge( climbs[ Math.floor( Math.random() * climbs.length ) ] ); } ] );
		const drops = this._dropEdges( s );
		if ( drops.length ) opts.push( [ 1.6, () => { this._planEdge( drops[ Math.floor( Math.random() * drops.length ) ] ); } ] );
		const total = opts.reduce( ( a, o ) => a + o[ 0 ], 0 );
		let pick = Math.random() * total;
		for ( const o of opts ) { pick -= o[ 0 ]; if ( pick <= 0 ) { o[ 1 ](); break; } }
		this._nextStep();

	}

	_randX( s, minDist ) {

		for ( let i = 0; i < 8; i ++ ) {

			const x = rnd( s.x0 + 14, s.x1 - 14 );
			if ( Math.abs( x - this.body.x ) >= minDist ) return x;

		}

		return this.body.x < ( s.x0 + s.x1 ) / 2 ? s.x1 - 14 : s.x0 + 14;

	}

	// a jump from A to B: the launch point on A and the landing point on B with the shortest reachable hop
	_jumpEdge( A, B, landX = null ) {

		if ( A === B ) return null;
		const m = 8;
		const xs = ( p ) => [ p.x0 + m, p.x1 - m, ( p.x0 + p.x1 ) / 2, p.x0 + ( p.x1 - p.x0 ) * 0.3, p.x0 + ( p.x1 - p.x0 ) * 0.7 ].filter( ( x ) => x >= p.x0 && x <= p.x1 );
		const near = ( p, x ) => clamp( x, p.x0 + m, Math.max( p.x0 + m, p.x1 - m ) );
		const lxs = xs( A ).concat( near( A, ( B.x0 + B.x1 ) / 2 ), near( A, this.body.x ) );
		const txs = landX != null ? [ landX ] : xs( B ).concat( near( B, ( A.x0 + A.x1 ) / 2 ) );
		let best = null;
		for ( const lx of lxs ) {

			for ( const tx of txs ) {

				if ( B.y > A.y + 1 && tx > A.x0 - 8 && tx < A.x1 + 8 ) continue; // a landing below, straight through A, would land on A again: that is a drop, not a jump
				const sol = solveJump( tx - lx, A.y - B.y, this.ppm );
				if ( ! sol ) continue;
				const cost = Math.abs( tx - lx ) + Math.abs( lx - this.body.x ) * 0.25;
				if ( ! best || cost < best.cost ) best = { t: 'edge', kind: 'jump', from: A, to: B, lx, tx, sol, cost };

			}

		}

		return best;

	}

	_jumpTargets( A, shakeOnly ) {

		const out = [];
		for ( const B of this.platforms ) {

			if ( B === A || ( shakeOnly && ! B.shake ) || ( ! shakeOnly && B.y >= this.vh - 1 ) ) continue;
			if ( this._blocked( B ) ) continue;
			const cx = ( B.x0 + B.x1 ) / 2;
			const tx = clamp( cx + rnd( - 0.2, 0.2 ) * ( B.x1 - B.x0 ), B.x0 + 8, B.x1 - 8 );
			if ( this._nearCursor( tx, B.y ) ) continue;
			const e = this._jumpEdge( A, B, tx );
			if ( e ) out.push( e );

		}

		return out;

	}

	// up the face of a panel too tall to jump. Roaming only climbs clear walls ( strict ); the way to the perch
	// may go up in front of a button row, since he is drawn above the page anyway.
	_climbEdges( A, strict = true ) {

		const out = [];
		for ( const B of this.platforms ) {

			if ( B === A || B.floor || B.y > A.y - 4 || B.y < this.bodyPx + 10 || ( strict && this._blocked( B ) ) ) continue;
			if ( this._jumpEdge( A, B ) ) continue;
			const sides = strict ? [ - 1, 1 ] : [ - 1, 1, 0 ];
			for ( const side of sides ) {

				let sx = side < 0 ? B.x0 - 12 : B.x1 + 12;
				if ( side === 0 ) sx = ( B.x0 + B.x1 ) / 2 < this.vw / 2 ? B.x0 + 14 : B.x1 - 14;
				if ( sx < 8 || sx > this.vw - 8 || sx < A.x0 || sx > A.x1 ) continue;
				if ( strict && ! this._columnFree( sx, B.y, A.y ) ) continue;
				out.push( { t: 'edge', kind: 'climb', from: A, to: B, lx: sx, sx, side, arrive: side === 0 ? sx : ( side < 0 ? B.x0 + 14 : B.x1 - 14 ), cost: Math.abs( sx - this.body.x ) + ( A.y - B.y ) * 0.5 } );

			}

		}

		return out;

	}

	// nothing but backdrop along a vertical line: a clear wall to climb
	_columnFree( x, y0, y1 ) {

		for ( let y = y0; y <= y1 - 2; y += Math.max( 12, ( y1 - y0 ) / 12 ) ) if ( ! isBackdrop( document.elementFromPoint( x, y ) ) ) return false;
		return true;

	}

	// walking off an edge of A, where does he land? ( simulated with the same integrator )
	_dropEdges( A ) {

		const out = [];
		for ( const dir of [ - 1, 1 ] ) {

			const edgeX = dir < 0 ? A.x0 : A.x1;
			if ( edgeX < 6 || edgeX > this.vw - 6 ) continue;
			const b = new Body(); b.setScale( this.ppm );
			b.x = edgeX + dir * 1.5; b.y = A.y; b.vx = dir * WALK_V * this.ppm; b.vy = 0;
			const surf = this.platforms.filter( ( p ) => p !== A && p.y > A.y + 1 );
			let hit = null;
			for ( let i = 0; i < 600 && ! hit; i ++ ) { const r = b.step( STEP, surf ); if ( r ) hit = r.hit; if ( b.x < - 20 || b.x > this.vw + 20 ) break; }
			if ( hit && ! this._blocked( hit ) ) out.push( { t: 'edge', kind: 'drop', from: A, to: hit, lx: edgeX - dir * 2, dir, cost: Math.abs( edgeX - this.body.x ) } );

		}

		return out;

	}

	_planEdge( e ) {

		this.plan = [ { t: 'walk', x: e.lx, run: Math.abs( e.lx - this.body.x ) > 260 }, { t: e.kind, e } ];
		this.target = { x: e.tx ?? e.lx, y: e.to.y, kind: e.kind, el: e.to.el };

	}

	_startDrop( s ) {

		const e = s.e;
		this.body.vx = e.dir * WALK_V * this.ppm;
		this.body.x = e.dir < 0 ? e.from.x0 - 1.5 : e.from.x1 + 1.5;
		this.faceDir = e.dir;
		this.mode = 'air'; this.sup = null; this.body.vy = 0;
		this._play( 'jump-off', { fade: 0.15, loop: false, speed: 0.5 } );

	}

	_launch( e ) {

		const b = this.body;
		const sol = e.sol;
		b.vx = sol.vx; b.vy = - sol.vy;
		this.faceDir = sol.vx >= 0 ? 1 : - 1;
		this.mode = 'air'; this.sup = null;
		this._play( 'jump-off', { fade: 0.06, loop: false, speed: 1 } );
		this.rec = { t0: this.simT, y0: b.y, minY: b.y, vx: b.vx, vy: b.vy };
		this.sounds.play( 'idle' );

	}

	// a script for tests: launch from the floor with a velocity in m/s ( vy up )
	_scriptJump( vxm, vym ) {

		const f = this.floor;
		this.plan = []; this.step = null; this.testOverride = 'jump';
		this.body.x = vxm >= 0 ? this.vw * 0.35 : this.vw * 0.65; this.body.y = f.y; this.sup = f; // room to fly in either direction
		const e = { kind: 'jump', from: f, to: f, sol: { vx: vxm * this.ppm, vy: vym * this.ppm } };
		this._launch( e );
		return new Promise( ( resolve ) => { this._jumpResolve = resolve; setTimeout( () => { if ( this._jumpResolve === resolve ) { this._jumpResolve = null; resolve( { timeout: true, mode: this.mode, hidden: document.hidden, frames: this.frames } ); } }, 8000 ); } );

	}

	_land( hit, vImpact ) {

		const b = this.body;
		this.sup = hit;
		b.vx = 0; b.vy = 0;
		if ( this.rec ) {

			this.lastJump = { flight: this.rec.flight, apexPx: this.rec.y0 - this.rec.minY, ppm: this.ppm, vx: this.rec.vx, vy: this.rec.vy, g: b.g, landed: hit.el ? 'el' : 'floor' };
			this.rec = null;

		}

		this.mode = 'land'; this.modeT = 0.32;
		const v = Math.abs( vImpact ) / this.ppm; // m/s
		this._play( 'crouch-work', { fade: 0.05 } );
		if ( hit.el && hit.shake ) this._shake( hit, v );
		if ( v > 1.2 && Math.random() < 0.3 ) this.sounds.play( 'land' );
		if ( this._jumpResolve ) { const r = this._jumpResolve; this._jumpResolve = null; setTimeout( () => r( this.lastJump ), 0 ); }
		this.target = null;

	}

	// ------------------------------------------------------------------ button springs

	_shake( p, v ) {

		const el = p.el;
		let s = this.springs.get( el );
		if ( ! s ) {

			s = { y: new Spring( 8, 0.25 ), r: new Spring( 8, 0.25 ), orig: el.style.transform, origTr: el.style.transition, rect: el.getBoundingClientRect(), pre: '' };
			// keep a transform the page itself puts on the element
			const cs = getComputedStyle( el ).transform;
			s.pre = cs && cs !== 'none' ? cs + ' ' : '';
			this.springs.set( el, s ); this.frozen.set( el, s.rect );
			el.style.transition = 'none';

		}

		// his 3 kg lands on a button of about 0.05 kg equivalent mass: only a sliver of the impulse shows, v0 = 0.12 v ( m/s ) in px/s
		const v0 = clamp( 0.2 * v * this.ppm, 30, 220 );
		const off = clamp( ( this.body.x - ( p.x0 + p.x1 ) / 2 ) / Math.max( 1, ( p.x1 - p.x0 ) / 2 ), - 1, 1 );
		s.y.kick( v0 ); s.r.kick( off * v0 * 0.4 ); // rotation in degrees per second
		s.active = true; this.dirty = true;
		this.shakes = ( this.shakes || 0 ) + 1;

	}

	_stepSprings( dt ) {

		for ( const [ el, s ] of this.springs ) {

			s.y.step( dt ); s.r.step( dt );
			const done = s.y.still && s.r.still;
			if ( done ) {

				el.style.transform = s.orig; el.style.transition = s.origTr;
				this.springs.delete( el ); this.frozen.delete( el );
				this._shakeLog( el, 0, 0, true );
				continue;

			}

			el.style.transform = `${ s.pre }translateY(${ s.y.x.toFixed( 3 ) }px) rotate(${ clamp( s.r.x, - 6, 6 ).toFixed( 3 ) }deg)`;
			this._shakeLog( el, s.y.x, s.r.x, false );

		}

	}

	_shakeLog( el, y, r, done ) {

		if ( ! this.shakeLogOn ) return;
		( this.shakeLog = this.shakeLog || [] ).push( { t: this.simT, y, r, done, el: el.id || el.className } );

	}

	// ------------------------------------------------------------------ the fixed step

	_step( dt ) {

		this.simT += dt;
		if ( this.springs.size ) this._stepSprings( dt );
		const b = this.body;
		if ( this.mode === 'air' ) {

			if ( this.rec ) { this.rec.minY = Math.min( this.rec.minY, b.y ); this.rec.flight = this.simT - this.rec.t0; }
			const r = b.step( dt, this.testOverride === 'jump' ? [ this.floor ] : this.platforms );
			if ( this.rec ) { this.rec.minY = Math.min( this.rec.minY, b.y ); }
			if ( r ) {

				if ( this.rec ) this.rec.flight = this.simT - dt + r.tau - this.rec.t0;
				this._land( r.hit, r.speed );

			} else if ( b.y > this.vh + 400 ) { this._enterFromEdge(); }
			return;

		}

		this.modeT -= dt;
		switch ( this.mode ) {

			case 'walk': case 'run': this._walk( dt ); break;
			case 'climb': this._climb( dt ); break;
			case 'idle': if ( this.modeT <= 0 ) { this.testOverride ? this._goIdle( 99 ) : this._afterIdle(); } break;
			case 'sit': case 'cheer': if ( this.modeT <= 0 ) this._nextStep(); break;
			case 'crouch': if ( this.modeT <= 0 ) { if ( this.step && this.step.t === 'jump' ) this._launch( this.step.e ); else this._nextStep(); } break;
			case 'land': if ( this.modeT <= 0 ) { this.step = null; if ( this.screen === 'hangar' && ! this.testOverride ) this._planToPerch( false, true ); else if ( this.plan.length ) this._nextStep(); else this._goIdle( rnd( 0.8, 1.6 ) ); } break;
			case 'sitperch': case 'perched': this._perchStep( dt ); break;
			default:

		}

	}

	_climb( dt ) {

		const b = this.body, e = this.step && this.step.e;
		if ( ! e ) { this._goIdle( 0.5 ); return; } // the plan was cleared mid-climb ( a screen change ): stand where he is
		b.y -= CLIMB_V * this.ppm * dt;
		if ( b.y <= e.to.y ) {

			b.y = e.to.y; b.x = clamp( e.arrive, e.to.x0 + 2, e.to.x1 - 2 ); this.sup = e.to;
			this._nextStep();

		}

	}

	_afterIdle() {

		if ( this.reduced ) { this.modeT = 5; return; }
		if ( this.plan.length ) { this._nextStep(); return; }
		if ( this.screen === 'hangar' ) { this._planToPerch(); return; }
		this._decide();

	}

	_walk( dt ) {

		const b = this.body, s = this.sup;
		if ( ! s ) { this._fall( 0 ); return; }
		const dx = this.goalX - b.x;
		// start and stop over ACCEL_T, the playback rate following the ground speed so the feet stay planted
		const a = this.vTarget / ACCEL_T, nxt = this.plan[ 0 ];
		const stopping = ( ! nxt || nxt.t !== 'walk' ) && Math.abs( dx ) <= this.vCur * this.vCur / ( 2 * a ) + 1;
		this.vCur += clamp( ( stopping ? 0 : this.vTarget ) - this.vCur, - a * dt, a * dt );
		if ( stopping ) this.vCur = Math.max( this.vCur, this.vTarget * 0.08 );
		const step = this.vCur * dt;
		if ( this.gaitLayer ) this.gaitLayer.speed = Math.max( 0.12, this.vCur / this.ppm / this._gait( this.gaitKey ).speed );
		this.faceDir = dx >= 0 ? 1 : - 1;
		if ( Math.abs( dx ) <= step ) { b.x = this.goalX; b.y = s.y; if ( ! nxt || nxt.t !== 'walk' ) this.vCur = 0; this._nextStep(); return; }
		b.x += Math.sign( dx ) * step;
		b.x = clamp( b.x, s.x0 + 1, s.x1 - 1 );
		b.y = s.y;
		if ( b.x <= s.x0 + 1 || b.x >= s.x1 - 1 ) { if ( Math.abs( this.goalX - b.x ) > 3 ) this._nextStep(); }

	}

	_perchStep( dt ) {

		if ( this.mode === 'sitperch' ) { this.perchT += dt; if ( this.perchT > this.settleLeft ) { this.perchT = 0; this.mode = 'perched'; this.settled = true; } }

	}

	// ------------------------------------------------------------------ routing to the perch

	_planToPerch( append = false, start = false ) {

		if ( this.reduced ) { this._seatAtPerch(); return; }
		const p = this.perch || ( this.perch = this._findPerch() );
		const route = this._route( this.sup, this.body.x, p.plat, p.x );
		const steps = route ? route : [ { t: 'walk', x: p.x, run: true } ];
		const pre = append ? this.plan : [];
		this.plan = pre.concat( steps, [ { t: 'perch' } ] );
		// a flight, a landing crouch, a climb or a take-off crouch finishes first; the plan starts after it
		if ( ! append && ( start || [ 'idle', 'walk', 'run', 'sit', 'cheer', 'sitperch', 'perched', 'boot', 'x' ].includes( this.mode ) ) ) this._nextStep();

	}

	// breadth first over platforms: walk, jump and drop edges
	_route( from, fromX, to, toX ) {

		if ( ! from ) return null;
		if ( from === to || ( from.el === to.el && from.floor === to.floor ) ) return [ { t: 'walk', x: toX, run: Math.abs( toX - fromX ) > 200 } ];
		const queue = [ { p: from, path: [] } ], seen = new Set( [ from ] );
		while ( queue.length ) {

			const { p, path } = queue.shift();
			const edges = [];
			for ( const B of this.platforms ) { if ( B === p || seen.has( B ) ) continue; const e = this._jumpEdge( p, B ); if ( e ) edges.push( e ); }
			for ( const e of this._dropEdges( p ) ) if ( ! seen.has( e.to ) ) edges.push( e );
			for ( const e of this._climbEdges( p, false ) ) if ( ! seen.has( e.to ) ) edges.push( e );
			for ( const e of edges ) {

				if ( seen.has( e.to ) ) continue;
				seen.add( e.to );
				const np = path.concat( [ e ] );
				if ( e.to === to || ( e.to.el === to.el && e.to.floor === to.floor ) ) return this._edgesToSteps( np, fromX, toX );
				queue.push( { p: e.to, path: np } );

			}

		}

		return null;

	}

	_edgesToSteps( edges, fromX, toX ) {

		const out = [];
		let x = fromX;
		for ( const e of edges ) {

			out.push( { t: 'walk', x: e.lx, run: Math.abs( e.lx - x ) > 200 } );
			out.push( { t: e.kind, e } );
			x = e.kind === 'jump' ? e.tx : e.kind === 'climb' ? e.arrive : e.lx;

		}

		out.push( { t: 'walk', x: toX, run: Math.abs( toX - x ) > 200 } );
		return out;

	}

	// ------------------------------------------------------------------ head aim ( after the pose and the IK )

	_installAim() {

		const m = this.r.monkey.model, ik = this.r.monkey.ik, prev = m._pose.bind( m );
		const names = m.gltf.nodes.map( ( n ) => n.name );
		this.bones = { neck: names.indexOf( 'neck' ), head: names.indexOf( 'head' ) };
		// the head bone's own axes are not the face axis ( Blender bone roll ): the face direction in the bone's
		// frame is the model's forward ( +Z ) taken through the inverse of the head's rest world rotation, which
		// is the third column of its inverse bind matrix
		this.faceLocal = new Vector3( 0, 0, 1 );
		const j = m.skin.joints.indexOf( this.bones.head );
		if ( j >= 0 ) { const I = m.skin.inverseBindMatrices; this.faceLocal.set( I[ j * 16 + 8 ], I[ j * 16 + 9 ], I[ j * 16 + 10 ] ).normalize(); }
		this.gait = measureGait( m );
		m._pose = () => { prev(); this._applyAim( m, ik ); };

	}

	_headDir( m, out ) {

		const W = m.world, h = this.bones.head * 16, f = this.faceLocal;
		return out.set( W[ h ] * f.x + W[ h + 4 ] * f.y + W[ h + 8 ] * f.z, W[ h + 1 ] * f.x + W[ h + 5 ] * f.y + W[ h + 9 ] * f.z, W[ h + 2 ] * f.x + W[ h + 6 ] * f.y + W[ h + 10 ] * f.z ).normalize();

	}

	_applyAim( m, ik ) {

		const A = this.aim;
		if ( ! A || A.w <= 0 || this.bones.head < 0 ) return;
		const yaw = clamp( A.yaw, - MAX_YAW, MAX_YAW ) * A.w, pit = clamp( A.pitch, - MAX_PITCH, MAX_PITCH ) * A.w;
		const cp = Math.cos( pit );
		const want = _b.set( Math.sin( yaw ) * cp, Math.sin( pit ), Math.cos( yaw ) * cp );
		const wd = want.clone();
		// neck takes 40 %, then the head finishes the turn
		const swing = ( node, k ) => {

			this._headDir( m, _a );
			_q.setFromUnitVectors( _a, wd );
			_q2.identity().slerp( _q, k );
			const W = m.world, i = node * 16;
			const par = m.parent[ node ];
			const wq = worldQuat( W, i, new Quaternion() );
			const pq = par >= 0 ? worldQuat( W, par * 16, new Quaternion() ) : new Quaternion();
			const nq = _q2.clone().multiply( wq );
			const loc = pq.invert().multiply( nq );
			m.local[ node ].r[ 0 ] = loc.x; m.local[ node ].r[ 1 ] = loc.y; m.local[ node ].r[ 2 ] = loc.z; m.local[ node ].r[ 3 ] = loc.w;
			ik._recomputeChain();

		};

		swing( this.bones.neck, 0.4 );
		swing( this.bones.head, 1 );
		ik._recomputeWorld();

	}

	// gaze in model space relative to the body's heading: eyes first, head follows
	_updateGaze( dt ) {

		const c = this.cursor, r = this.r;
		const head = this._headScreen();
		const D = this.bodyPx * 1.0;
		let dx = c.x - head.x, dy = c.y - head.y;
		if ( ! c.known ) { dx = this.vw / 2 - head.x; dy = this.vh / 2 - head.y; }
		// the aim keeps the direction of the cursor on screen: the total angle off straight ahead grows with its
		// distance, and a limit scales both parts together. The face stays within 58 degrees of the camera, so his eyes are always seen.
		const roaming = this.mode !== 'perched' && this.mode !== 'sitperch';
		const dist = Math.hypot( dx, dy ), th = Math.atan2( dist, D );
		const ux = dist > 1e-3 ? dx / dist : 0, uy = dist > 1e-3 ? - dy / dist : 0;
		const yawCap = ( roaming ? 55 : 58 ) * D2R;
		// ( yaw, pitch ) whose face direction projects onto the screen along ( ux, uy ); shrink the angle until the limits hold
		let wy = 0, wp = 0, k = th;
		for ( let i = 0; i < 40; i ++ ) {

			const sy = Math.sin( k ) * uy, sx = Math.sin( k ) * ux;
			wp = Math.asin( clamp( sy, - 1, 1 ) );
			wy = Math.asin( clamp( sx / Math.max( Math.cos( wp ), 1e-3 ), - 1, 1 ) );
			if ( Math.abs( wp ) <= MAX_PITCH && Math.abs( wy ) <= yawCap ) break;
			k *= 0.93;

		}

		const rel = wrap( wy - this.heading );
		const lim = roaming ? 55 * D2R : MAX_YAW;
		const ty = clamp( rel, - lim, lim ), tp = clamp( wp, - MAX_PITCH, MAX_PITCH );
		const ey = this.eyeYaw.step( ty, dt ), ep = this.eyePitch.step( tp, dt );
		const fast = this.glanceT > 0;
		this.headYaw.t = fast ? 0.07 : 0.12; this.headPitch.t = fast ? 0.07 : 0.12;
		if ( this.glanceT > 0 ) this.glanceT -= dt;
		this.aim.yaw = this.headYaw.step( ey, dt );
		this.aim.pitch = this.headPitch.step( ep, dt );
		this.aim.w = roaming ? 0.7 : 1;
		void r;
		return Math.abs( this.headYaw.v ) + Math.abs( this.headPitch.v ) + Math.abs( this.aim.yaw - ey ) + Math.abs( this.aim.pitch - ep );

	}

	_headScreen() {

		const b = this.body;
		return { x: b.x, y: b.y - this.bodyPx * 0.78 };

	}

	// ------------------------------------------------------------------ frame loop

	// any error in the frame loop turns the buddy off for the session, once, and puts the page back as it was
	_die( e ) {

		if ( this.dead ) return;
		this.dead = true; this.failed = String( e && e.message || e );
		console.warn( 'buddy: disabled for this session (' + this.failed + ')' );
		for ( const [ el, sp ] of this.springs ) { el.style.transform = sp.orig; el.style.transition = sp.origTr; }
		this.springs.clear(); this.frozen.clear();
		if ( this.canvas ) this.canvas.remove();
		try { this.domObserver.disconnect(); } catch ( _ ) { /* gone */ }

	}

	_tick( now ) {

		if ( this.dead ) return;
		requestAnimationFrame( ( t ) => this._tick( t ) );
		try { this._frame( now ); } catch ( e ) { this._die( e ); }

	}

	_frame( now ) {

		if ( ! this.ready || this.hidden || document.hidden ) { this.lastTick = 0; return; }
		const hangar = this.mode === 'perched';
		if ( ! this.lastTick ) this.lastTick = now;
		const rawDt = Math.max( 0, ( now - this.lastTick ) / 1000 );
		let dt = Math.min( 0.1, rawDt );
		if ( hangar && now - this.lastDraw < 32 ) return; // the hangar view draws at 30 fps at most
		this.lastTick = now;
		if ( hangar || this.mode === 'sitperch' ) dt = Math.min( dt, 0.05 );
		if ( this.paused ) { this.r.blink = 0; this._draw( 0 ); this.lastDraw = now; return; }
		this.acc += dt;
		let n = 0;
		while ( this.acc >= STEP && n ++ < 24 ) { this._step( STEP ); this.acc -= STEP; }
		if ( n >= 24 ) this.acc = 0;
		// blink
		this.nextBlink -= rawDt;
		if ( this.nextBlink <= 0 && this.blinkT < 0 ) { this.blinkT = 0; this.nextBlink = rnd( 3, 6 ); this.blinks = ( this.blinks || 0 ) + 1; ( this.blinkLog = this.blinkLog || [] ).push( performance.now() / 1000 ); }
		if ( this.blinkT >= 0 ) { this.blinkT += rawDt; if ( this.blinkT > 0.18 ) this.blinkT = - 1; }
		this.r.blink = this.blinkT >= 0 ? Math.sin( Math.PI * this.blinkT / 0.18 ) : 0;
		const gazeMotion = this._updateGaze( dt );
		this._facing( dt );
		// render policy: roaming draws every frame; the perched hangar view only while something moves
		const moving = this.mode !== 'perched';
		const active = moving || this.dirty || gazeMotion > 0.004 || this.blinkT >= 0 || this.springs.size > 0 || this.glanceT > 0;
		if ( ! active ) { this.idleFrames = ( this.idleFrames || 0 ) + 1; return; }
		this._draw( moving ? dt : ( this.settled ? 0 : dt ) );
		this.dirty = false;
		this.lastDraw = now;

	}

	_facing( dt ) {

		let want;
		const roaming = this.mode === 'walk' || this.mode === 'run' || this.mode === 'air' || this.mode === 'crouch' || this.mode === 'climb';
		if ( roaming ) want = this.faceDir * ( this.mode === 'climb' ? 1.5 : 1.2 );
		else if ( this.mode === 'perched' || this.mode === 'sitperch' ) want = this.perchHeading || 0;
		else {

			const d = this.cursor.known ? clamp( ( this.cursor.x - this.body.x ) / ( this.bodyPx * 4 ), - 1, 1 ) : 0;
			want = d * 0.7;

		}

		const diff = wrap( want - this.heading );
		this.heading += Math.sign( diff ) * Math.min( Math.abs( diff ), 7 * dt );

	}

	_draw( dtAnim ) {

		const r = this.r, b = this.body;
		let yo = 0;
		if ( this.sup && this.sup.el && this.mode !== 'air' ) { const sp = this.springs.get( this.sup.el ); if ( sp ) yo = sp.y.x; }
		r.place( b.x, b.y + yo );
		r.monkey.root.rotation.y = this.heading;
		r.monkey.root.updateMatrixWorld( true );
		// the contact shadow lies on the surface under his feet
		let sy = null;
		if ( this.sup && this.mode !== 'air' ) sy = this.sup.y;
		else for ( const p of this.platforms ) if ( p.y >= b.y - 0.5 && b.x >= p.x0 && b.x <= p.x1 && ( sy === null || p.y < sy ) ) sy = p.y;
		r.shadow.sx = b.x; r.shadow.sy = sy ?? b.y; r.shadow.spread = sy === null ? 1 : clamp( ( sy - b.y ) / ( this.bodyPx * 1.4 ), 0, 1 );
		// walk speed follows the ground, an idle monkey plays his idle
		r.frame( dtAnim );
		this.frames = ( this.frames || 0 ) + 1;

	}

	// ------------------------------------------------------------------ tests

	pause( on ) {

		this.paused = !! on; this.dirty = true;

	}

	release() {

		this.testOverride = null; this.plan = []; this._goIdle( 0.5 );

	}

	// drop him from just above an element so he lands on it for real ( the landing shakes it )
	dropOnto( selector, dy = 70 ) {

		const p = this.platforms.find( ( q ) => q.el && q.el.matches( selector ) );
		if ( ! p ) return null;
		this.testOverride = 'jump'; this.plan = []; this.step = null;
		this.body.x = ( p.x0 + p.x1 ) / 2; this.body.y = p.y - dy; this.body.vx = 0; this.body.vy = 0; this.sup = null;
		this.mode = 'air'; this.floor2 = p; this.testOverride = 'drop';
		this.rec = null;
		return { x: this.body.x, y: p.y, id: p.el.id || p.el.className };

	}

	candidateIds() {

		if ( ! this.sup ) return [];
		return this._jumpTargets( this.sup, true ).map( ( e ) => e.to.el.id || e.to.el.className );

	}

	// walk, climb and jump to the platform of the first element matching selector ( test hook ); returns the step kinds
	routeTo( selector, x = null ) {

		const p = this.platforms.find( ( q ) => q.el && q.el.matches( selector ) );
		if ( this.reduced || ! p || ! this.sup ) return null;
		const steps = this._route( this.sup, this.body.x, p, x ?? ( p.x0 + p.x1 ) / 2 );
		if ( ! steps ) return null;
		this.testOverride = 'route';
		this.plan = steps.concat( [ { t: 'wait', s: 99 } ] );
		this._nextStep();
		return steps.map( ( q ) => q.t );

	}

	gpuSamples() {

		const a = ( this.r.stats.samples || [] ).slice().sort( ( x, y ) => x - y );
		if ( ! a.length ) return null;
		return { n: a.length, mean: a.reduce( ( p, q ) => p + q, 0 ) / a.length, median: a[ a.length >> 1 ], p95: a[ Math.floor( a.length * 0.95 ) ], max: a[ a.length - 1 ], timestamps: this.r.stats.timestamps };

	}

	resetGpuSamples() {

		this.r.stats.samples = [];

	}

	state() {

		const b = this.body;
		return {
			screen: this.screen, mode: this.mode, hidden: this.hidden, reduced: this.reduced, ready: this.ready, failed: this.failed,
			root: { x: b.x, y: b.y }, vel: { x: b.vx, y: b.vy }, paused: !! this.paused, head: { yaw: this.aim.yaw / D2R, pitch: this.aim.pitch / D2R },
			eye: { yaw: this.eyeYaw.x / D2R, pitch: this.eyePitch.x / D2R },
			target: this.target ? { ...this.target, el: this.target.el ? ( this.target.el.id || this.target.el.className || this.target.el.tagName ) : null } : null,
			perch: this.perch ? { x: this.perch.x, y: this.perch.y, rect: this.perch.rect } : null,
			ppm: this.ppm, bodyPx: this.bodyPx, vw: this.vw, vh: this.vh, canvas: this.canvas ? { w: this.canvas.width, h: this.canvas.height, display: this.canvas.style.display } : null,
			feet: this._feet(), face: this._face(), vCur: this.vCur, gait: this.gait ? Object.fromEntries( Object.entries( this.gait ).map( ( [ k, g ] ) => [ k, { speed: g.speed, start: g.start, slip: g.slip, limbs: g.limbs } ] ) ) : null, rate: this.gaitLayer ? this.gaitLayer.speed : null, gaitLive: this.gaitKey,
			blinks: this.blinks || 0, blinkLog: ( this.blinkLog || [] ).slice( - 12 ), platforms: this.platforms.length, lastJump: this.lastJump, shakes: this.shakes || 0, springs: this.springs.size,
			clip: this.clip, frames: this.frames || 0, heading: this.heading,
			gpu: this.ready ? { ...this.r.stats, samples: undefined } : null, sounds: this.sounds.log.length,
		};

	}

}
