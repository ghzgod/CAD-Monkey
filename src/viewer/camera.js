// Slicer camera: left drag orbits the target, right or middle drag pans, the wheel dollies toward the cursor.
// y up. Damped but immediate: a drag moves the view by exactly the pointer delta, the damping only carries a release.

const clamp = ( v, a, b ) => Math.max( a, Math.min( b, v ) );
const norm = ( v ) => { const l = Math.hypot( v[ 0 ], v[ 1 ], v[ 2 ] ) || 1; return [ v[ 0 ] / l, v[ 1 ] / l, v[ 2 ] / l ]; };
const cross = ( a, b ) => [ a[ 1 ] * b[ 2 ] - a[ 2 ] * b[ 1 ], a[ 2 ] * b[ 0 ] - a[ 0 ] * b[ 2 ], a[ 0 ] * b[ 1 ] - a[ 1 ] * b[ 0 ] ];
const easeOut = ( t ) => 1 - Math.pow( 1 - t, 3 );

/** Front, Side, Top and Iso as ( yaw, pitch ) */
export const VIEWS = [ [ 0, 0 ], [ Math.PI / 2, 0 ], [ 0, Math.PI / 2 ], [ Math.PI / 4, 0.62 ] ];

export class SlicerCamera {

	constructor() {

		this.target = [ 0, 0, 0 ];
		this.yaw = Math.PI / 4;
		this.pitch = 0.62;
		this.dist = 1;
		this.fov = 35; // vertical, degrees
		this.minDist = 1e-3;
		this.maxDist = 1e4;
		this.vel = { yaw: 0, pitch: 0, px: 0, py: 0 };
		this.dragging = false;
		this.damping = 9; // 1 / s
		this.dirty = true;
		this.anim = null;
		this.reducedMotion = false;

	}

	get tanHalf() { return Math.tan( this.fov * Math.PI / 360 ); }

	basis() {

		const cp = Math.cos( this.pitch ), sp = Math.sin( this.pitch );
		const off = [ cp * Math.sin( this.yaw ), sp, cp * Math.cos( this.yaw ) ];
		const pos = [ this.target[ 0 ] + off[ 0 ] * this.dist, this.target[ 1 ] + off[ 1 ] * this.dist, this.target[ 2 ] + off[ 2 ] * this.dist ];
		const fwd = [ - off[ 0 ], - off[ 1 ], - off[ 2 ] ];
		const right = [ Math.cos( this.yaw ), 0, - Math.sin( this.yaw ) ]; // valid straight down too
		const up = cross( right, fwd );
		return { pos, right, up, fwd, tanHalf: this.tanHalf };

	}

	/** reverse-Z projection with an infinite far plane, column-major, WebGPU clip space */
	projection( aspect ) {

		const f = 1 / this.tanHalf, near = Math.max( this.dist * 0.002, 1e-6 );
		return new Float32Array( [ f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, 0, - 1, 0, 0, near, 0 ] );

	}

	view() {

		const b = this.basis();
		const d = ( a, v ) => a[ 0 ] * v[ 0 ] + a[ 1 ] * v[ 1 ] + a[ 2 ] * v[ 2 ];
		const back = [ - b.fwd[ 0 ], - b.fwd[ 1 ], - b.fwd[ 2 ] ];
		return new Float32Array( [
			b.right[ 0 ], b.up[ 0 ], back[ 0 ], 0,
			b.right[ 1 ], b.up[ 1 ], back[ 1 ], 0,
			b.right[ 2 ], b.up[ 2 ], back[ 2 ], 0,
			- d( b.right, b.pos ), - d( b.up, b.pos ), - d( back, b.pos ), 1 ] );

	}

	orbit( dyaw, dpitch ) {

		this.yaw += dyaw;
		this.pitch = clamp( this.pitch + dpitch, - Math.PI / 2, Math.PI / 2 );
		this.dirty = true;

	}

	/** dx, dy in fractions of the view height */
	pan( dx, dy ) {

		const b = this.basis();
		const s = 2 * b.tanHalf * this.dist;
		for ( let i = 0; i < 3; i ++ ) this.target[ i ] += ( - b.right[ i ] * dx + b.up[ i ] * dy ) * s;
		this.dirty = true;

	}

	/** factor < 1 moves in. ( nx, ny ) is the cursor in ndc: the point under it stays under it. */
	zoom( factor, nx = 0, ny = 0, aspect = 1 ) {

		const k = clamp( this.dist * factor, this.minDist, this.maxDist ) / this.dist;
		if ( k === 1 ) return;
		const b = this.basis(), th = b.tanHalf;
		// the point on the target plane under the cursor, before and after the dolly
		const ox = nx * th * aspect * this.dist, oy = ny * th * this.dist;
		for ( let i = 0; i < 3; i ++ ) this.target[ i ] += ( b.right[ i ] * ox + b.up[ i ] * oy ) * ( 1 - k );
		this.dist *= k;
		this.dirty = true;

	}

	/** world point to [ ndcX, ndcY, viewDepth ], or null when behind the camera */
	project( p, aspect ) {

		const b = this.basis();
		const d = [ p[ 0 ] - b.pos[ 0 ], p[ 1 ] - b.pos[ 1 ], p[ 2 ] - b.pos[ 2 ] ];
		const z = d[ 0 ] * b.fwd[ 0 ] + d[ 1 ] * b.fwd[ 1 ] + d[ 2 ] * b.fwd[ 2 ];
		if ( z <= 1e-9 ) return null;
		const x = d[ 0 ] * b.right[ 0 ] + d[ 1 ] * b.right[ 1 ] + d[ 2 ] * b.right[ 2 ];
		const y = d[ 0 ] * b.up[ 0 ] + d[ 1 ] * b.up[ 1 ] + d[ 2 ] * b.up[ 2 ];
		return [ x / ( z * b.tanHalf * aspect ), y / ( z * b.tanHalf ), z ];

	}

	/** ray through ndc ( x right, y up ) */
	ray( nx, ny, aspect ) {

		const b = this.basis();
		const d = norm( [
			b.fwd[ 0 ] + b.right[ 0 ] * nx * b.tanHalf * aspect + b.up[ 0 ] * ny * b.tanHalf,
			b.fwd[ 1 ] + b.right[ 1 ] * nx * b.tanHalf * aspect + b.up[ 1 ] * ny * b.tanHalf,
			b.fwd[ 2 ] + b.right[ 2 ] * nx * b.tanHalf * aspect + b.up[ 2 ] * ny * b.tanHalf ] );
		return { o: b.pos, d };

	}

	_limits( R ) { this.minDist = Math.max( R * 0.004, 1e-4 ); this.maxDist = Math.max( R * 80, 1 ); }

	/** Fit a bounding sphere ( the Hangar's frame(), kept for the app's frameView ). */
	frame( centre, radius, margin = 1.15 ) {

		this._limits( radius );
		this.target = [ ...centre ];
		this.dist = clamp( radius * margin / Math.sin( this.fov * Math.PI / 360 ), this.minDist, this.maxDist );
		this.vel = { yaw: 0, pitch: 0, px: 0, py: 0 };
		this.anim = null;
		this.dirty = true;

	}

	/** Fit an axis aligned box in the view from the current yaw and pitch. */
	frameBox( min, max, aspect, margin = 1.12, fx = 1, fy = 1 ) {

		// fx, fy: the share of the view width and height the box may use ( the part of the screen the panels leave free )

		const c = [ ( min[ 0 ] + max[ 0 ] ) / 2, ( min[ 1 ] + max[ 1 ] ) / 2, ( min[ 2 ] + max[ 2 ] ) / 2 ];
		const b = this.basis(), th = b.tanHalf;
		let D = 0;
		for ( let i = 0; i < 8; i ++ ) {

			const r = [ ( i & 1 ? max[ 0 ] : min[ 0 ] ) - c[ 0 ], ( i & 2 ? max[ 1 ] : min[ 1 ] ) - c[ 1 ], ( i & 4 ? max[ 2 ] : min[ 2 ] ) - c[ 2 ] ];
			const x = Math.abs( r[ 0 ] * b.right[ 0 ] + r[ 1 ] * b.right[ 1 ] + r[ 2 ] * b.right[ 2 ] );
			const y = Math.abs( r[ 0 ] * b.up[ 0 ] + r[ 1 ] * b.up[ 1 ] + r[ 2 ] * b.up[ 2 ] );
			const f = r[ 0 ] * b.fwd[ 0 ] + r[ 1 ] * b.fwd[ 1 ] + r[ 2 ] * b.fwd[ 2 ];
			D = Math.max( D, x * margin / ( th * aspect * fx ) - f, y * margin / ( th * fy ) - f );

		}

		const R = 0.5 * Math.hypot( max[ 0 ] - min[ 0 ], max[ 1 ] - min[ 1 ], max[ 2 ] - min[ 2 ] );
		this._limits( R );
		this.target = c;
		this.dist = clamp( D, this.minDist, this.maxDist );
		this.vel = { yaw: 0, pitch: 0, px: 0, py: 0 };
		this.anim = null;
		this.dirty = true;

	}

	/** Front, Side, Top, Iso ( 0 to 3 ): turn about the current target, keeping the distance */
	setView( i ) {

		const v = VIEWS[ clamp( i | 0, 0, 3 ) ];
		this.animateTo( { yaw: v[ 0 ], pitch: v[ 1 ] }, 220 );

	}

	/** ease the camera to a pose ( target, dist, yaw, pitch ); instant under prefers-reduced-motion */
	animateTo( pose, ms = 450 ) {

		const from = { target: [ ...this.target ], dist: this.dist, yaw: this.yaw, pitch: this.pitch };
		const to = { target: pose.target ? [ ...pose.target ] : from.target, dist: pose.dist ?? from.dist, yaw: pose.yaw ?? from.yaw, pitch: pose.pitch ?? from.pitch };
		// turn the short way round
		let dy = ( to.yaw - from.yaw ) % ( 2 * Math.PI );
		if ( dy > Math.PI ) dy -= 2 * Math.PI; else if ( dy < - Math.PI ) dy += 2 * Math.PI;
		to.yaw = from.yaw + dy;
		this.vel = { yaw: 0, pitch: 0, px: 0, py: 0 };
		if ( this.reducedMotion || ms <= 0 ) { this._apply( to ); this.anim = null; return; }
		this.anim = { from, to, t: 0, ms };

	}

	_apply( p ) {

		this.target = [ ...p.target ]; this.dist = clamp( p.dist, this.minDist, this.maxDist ); this.yaw = p.yaw; this.pitch = clamp( p.pitch, - Math.PI / 2, Math.PI / 2 );
		this.dirty = true;

	}

	cancelAnimation() { this.anim = null; }

	/** advance damping and animation; returns true when the view changed this tick */
	update( dt ) {

		let moved = this.dirty;
		this.dirty = false;
		if ( this.anim ) {

			const a = this.anim;
			a.t = Math.min( 1, a.t + dt * 1000 / a.ms );
			const e = easeOut( a.t ), mix = ( x, y ) => x + ( y - x ) * e;
			this._apply( { target: [ mix( a.from.target[ 0 ], a.to.target[ 0 ] ), mix( a.from.target[ 1 ], a.to.target[ 1 ] ), mix( a.from.target[ 2 ], a.to.target[ 2 ] ) ], dist: mix( a.from.dist, a.to.dist ), yaw: mix( a.from.yaw, a.to.yaw ), pitch: mix( a.from.pitch, a.to.pitch ) } );
			this.dirty = false;
			moved = true;
			if ( a.t >= 1 ) this.anim = null;

		}

		if ( ! this.dragging && ! this.anim ) {

			const v = this.vel;
			if ( Math.abs( v.yaw ) + Math.abs( v.pitch ) > 1e-3 ) { this.orbit( v.yaw * dt, v.pitch * dt ); this.dirty = false; moved = true; }
			if ( Math.abs( v.px ) + Math.abs( v.py ) > 1e-3 ) { this.pan( v.px * dt, v.py * dt ); this.dirty = false; moved = true; }
			const k = Math.exp( - this.damping * dt );
			v.yaw *= k; v.pitch *= k; v.px *= k; v.py *= k;
			for ( const key in v ) if ( Math.abs( v[ key ] ) < 1e-3 ) v[ key ] = 0;

		}

		return moved;

	}

	/** true while something is still moving */
	get busy() { return !! this.anim || this.dirty || Math.abs( this.vel.yaw ) + Math.abs( this.vel.pitch ) + Math.abs( this.vel.px ) + Math.abs( this.vel.py ) > 0; }

}

/** Mouse, touch, wheel and keys for a SlicerCamera on a canvas. Returns a detach function. */
export function attachCameraInput( canvas, cam, { onChange = () => {}, aspect = () => 1, onClick = null, onDouble = null, onMove = null } = {} ) {

	const pointers = new Map();
	let last = 0, downAt = null;
	canvas.style.touchAction = 'none';
	const sizeOf = () => Math.max( 1, canvas.clientHeight || canvas.height );
	const ndc = ( e ) => { const r = canvas.getBoundingClientRect(); return [ ( ( e.clientX - r.left ) / ( r.width || 1 ) ) * 2 - 1, 1 - ( ( e.clientY - r.top ) / ( r.height || 1 ) ) * 2 ]; };

	const down = ( e ) => {

		canvas.setPointerCapture( e.pointerId );
		pointers.set( e.pointerId, { x: e.clientX, y: e.clientY, button: e.button, shift: e.shiftKey || e.ctrlKey || e.metaKey } );
		cam.dragging = true;
		cam.anim = null;
		cam.vel = { yaw: 0, pitch: 0, px: 0, py: 0 };
		last = performance.now();
		downAt = pointers.size === 1 ? { x: e.clientX, y: e.clientY, t: last, moved: false } : null;

	};

	const move = ( e ) => {

		const p = pointers.get( e.pointerId );
		if ( ! p ) { if ( onMove ) onMove( e ); return; }
		const dx = e.clientX - p.x, dy = e.clientY - p.y;
		const now = performance.now();
		const dt = Math.max( ( now - last ) / 1000, 1e-3 );
		last = now;
		const h = sizeOf();
		if ( downAt && Math.hypot( e.clientX - downAt.x, e.clientY - downAt.y ) > 4 ) downAt.moved = true;
		if ( pointers.size === 1 ) {

			if ( p.button === 0 && ! p.shift ) {

				const k = 2.6 / h;
				cam.orbit( - dx * k, dy * k );
				cam.vel.yaw = - dx * k / dt * 0.35; cam.vel.pitch = dy * k / dt * 0.35;

			} else {

				cam.pan( dx / h, dy / h );

			}

		} else if ( pointers.size === 2 ) {

			const other = [ ...pointers.entries() ].find( ( [ id ] ) => id !== e.pointerId )[ 1 ];
			const before = Math.hypot( p.x - other.x, p.y - other.y );
			const after = Math.hypot( e.clientX - other.x, e.clientY - other.y );
			if ( before > 1 && after > 1 ) cam.zoom( before / after );
			cam.pan( dx / h * 0.5, dy / h * 0.5 );

		}

		p.x = e.clientX; p.y = e.clientY;
		onChange();

	};

	const up = ( e ) => {

		const wasClick = downAt && ! downAt.moved && pointers.size === 1 && e.type === 'pointerup' && e.button === 0;
		pointers.delete( e.pointerId );
		if ( pointers.size === 0 ) cam.dragging = false;
		try { canvas.releasePointerCapture( e.pointerId ); } catch ( _ ) { /* already released */ }
		if ( wasClick ) { cam.vel = { yaw: 0, pitch: 0, px: 0, py: 0 }; if ( onClick ) onClick( e ); }
		downAt = null;
		onChange();

	};

	const wheel = ( e ) => {

		e.preventDefault();
		cam.anim = null;
		const unit = e.deltaMode === 1 ? 16 : ( e.deltaMode === 2 ? 400 : 1 );
		const [ nx, ny ] = ndc( e );
		cam.zoom( Math.exp( clamp( e.deltaY * unit, - 240, 240 ) * 0.0012 ), nx, ny, aspect() );
		onChange();

	};

	const dbl = ( e ) => { if ( onDouble ) onDouble( e ); };
	const ctx = ( e ) => e.preventDefault();
	canvas.addEventListener( 'pointerdown', down );
	canvas.addEventListener( 'pointermove', move );
	canvas.addEventListener( 'pointerup', up );
	canvas.addEventListener( 'pointercancel', up );
	canvas.addEventListener( 'wheel', wheel, { passive: false } );
	canvas.addEventListener( 'dblclick', dbl );
	canvas.addEventListener( 'contextmenu', ctx );
	return () => {

		canvas.removeEventListener( 'pointerdown', down );
		canvas.removeEventListener( 'pointermove', move );
		canvas.removeEventListener( 'pointerup', up );
		canvas.removeEventListener( 'pointercancel', up );
		canvas.removeEventListener( 'wheel', wheel );
		canvas.removeEventListener( 'dblclick', dbl );
		canvas.removeEventListener( 'contextmenu', ctx );

	};

}
