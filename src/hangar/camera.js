// Damped orbit / pan / zoom camera. y up, looks at `target` from `dist` away. Units follow the scene ( metres ).

const clamp = ( v, a, b ) => Math.max( a, Math.min( b, v ) );
const norm = ( v ) => { const l = Math.hypot( v[ 0 ], v[ 1 ], v[ 2 ] ) || 1; return [ v[ 0 ] / l, v[ 1 ] / l, v[ 2 ] / l ]; };
const cross = ( a, b ) => [ a[ 1 ] * b[ 2 ] - a[ 2 ] * b[ 1 ], a[ 2 ] * b[ 0 ] - a[ 0 ] * b[ 2 ], a[ 0 ] * b[ 1 ] - a[ 1 ] * b[ 0 ] ];

export class OrbitCamera {

	constructor() {

		this.target = [ 0, 0, 0 ];
		this.yaw = 0.62;
		this.pitch = 0.2;
		this.dist = 3;
		this.fov = 32; // vertical, degrees: a short tele, as a product photographer would use
		this.minDist = 0.02;
		this.maxDist = 500;
		this.vel = { yaw: 0, pitch: 0, zoom: 0, px: 0, py: 0 };
		this.dragging = false;
		this.damping = 6; // 1 / s
		this.dirty = true;

	}

	basis() {

		const cp = Math.cos( this.pitch );
		const off = [ cp * Math.sin( this.yaw ), Math.sin( this.pitch ), cp * Math.cos( this.yaw ) ];
		const pos = [ this.target[ 0 ] + off[ 0 ] * this.dist, this.target[ 1 ] + off[ 1 ] * this.dist, this.target[ 2 ] + off[ 2 ] * this.dist ];
		const fwd = [ - off[ 0 ], - off[ 1 ], - off[ 2 ] ];
		const right = norm( cross( fwd, [ 0, 1, 0 ] ) );
		const up = cross( right, fwd );
		return { pos, right, up, fwd, tanHalf: Math.tan( this.fov * Math.PI / 360 ) };

	}

	orbit( dyaw, dpitch ) {

		this.yaw += dyaw;
		this.pitch = clamp( this.pitch + dpitch, - 1.5, 1.5 );
		this.dirty = true;

	}

	/** dx, dy in fractions of the view height */
	pan( dx, dy ) {

		const b = this.basis();
		const s = 2 * b.tanHalf * this.dist;
		for ( let i = 0; i < 3; i ++ ) this.target[ i ] += ( - b.right[ i ] * dx + b.up[ i ] * dy ) * s;
		this.dirty = true;

	}

	zoom( factor ) {

		this.dist = clamp( this.dist * factor, this.minDist, this.maxDist );
		this.dirty = true;

	}

	/** inertia; returns true when the view changed this tick */
	update( dt ) {

		let moved = this.dirty;
		this.dirty = false;
		if ( ! this.dragging ) {

			const v = this.vel;
			if ( Math.abs( v.yaw ) + Math.abs( v.pitch ) > 1e-4 ) { this.orbit( v.yaw * dt, v.pitch * dt ); this.dirty = false; moved = true; }
			if ( Math.abs( v.px ) + Math.abs( v.py ) > 1e-4 ) { this.pan( v.px * dt, v.py * dt ); this.dirty = false; moved = true; }
			if ( Math.abs( v.zoom ) > 1e-4 ) { this.zoom( Math.exp( v.zoom * dt ) ); this.dirty = false; moved = true; }
			const k = Math.exp( - this.damping * dt );
			v.yaw *= k; v.pitch *= k; v.px *= k; v.py *= k; v.zoom *= k;
			for ( const key in v ) if ( Math.abs( v[ key ] ) < 1e-4 ) v[ key ] = 0;

		}

		return moved;

	}

	/** world point to [ ndcX, ndcY, viewDepth ], or null when behind the camera */
	project( p, aspect ) {

		const b = this.basis();
		const d = [ p[ 0 ] - b.pos[ 0 ], p[ 1 ] - b.pos[ 1 ], p[ 2 ] - b.pos[ 2 ] ];
		const z = d[ 0 ] * b.fwd[ 0 ] + d[ 1 ] * b.fwd[ 1 ] + d[ 2 ] * b.fwd[ 2 ];
		if ( z <= 1e-6 ) return null;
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
			b.fwd[ 2 ] + b.right[ 2 ] * nx * b.tanHalf * aspect + b.up[ 2 ] * ny * b.tanHalf,
		] );
		return { o: b.pos, d };

	}

	/** Fit an axis aligned box in the view from the current yaw / pitch. */
	frameBox( min, max, aspect, margin = 1.12 ) {

		const c = [ ( min[ 0 ] + max[ 0 ] ) / 2, ( min[ 1 ] + max[ 1 ] ) / 2, ( min[ 2 ] + max[ 2 ] ) / 2 ];
		this.target = c;
		const saved = this.dist; this.dist = 1;
		const b = this.basis();
		this.dist = saved;
		const th = b.tanHalf;
		let D = 0;
		for ( let i = 0; i < 8; i ++ ) {

			const r = [ ( i & 1 ? max[ 0 ] : min[ 0 ] ) - c[ 0 ], ( i & 2 ? max[ 1 ] : min[ 1 ] ) - c[ 1 ], ( i & 4 ? max[ 2 ] : min[ 2 ] ) - c[ 2 ] ];
			const x = Math.abs( r[ 0 ] * b.right[ 0 ] + r[ 1 ] * b.right[ 1 ] + r[ 2 ] * b.right[ 2 ] );
			const y = Math.abs( r[ 0 ] * b.up[ 0 ] + r[ 1 ] * b.up[ 1 ] + r[ 2 ] * b.up[ 2 ] );
			const f = r[ 0 ] * b.fwd[ 0 ] + r[ 1 ] * b.fwd[ 1 ] + r[ 2 ] * b.fwd[ 2 ];
			D = Math.max( D, x * margin / ( th * aspect ) - f, y * margin / th - f );

		}

		const R = 0.5 * Math.hypot( max[ 0 ] - min[ 0 ], max[ 1 ] - min[ 1 ], max[ 2 ] - min[ 2 ] );
		this.dist = D;
		this.minDist = Math.max( R * 0.01, 1e-3 );
		this.maxDist = R * 60;
		this.vel = { yaw: 0, pitch: 0, zoom: 0, px: 0, py: 0 };
		this.dirty = true;

	}

	/** Fit a bounding sphere. */
	frame( centre, radius, margin = 1.15 ) {

		this.target = [ ...centre ];
		this.dist = clamp( radius * margin / Math.sin( this.fov * Math.PI / 360 ), this.minDist, this.maxDist );
		this.minDist = Math.max( radius * 0.01, 1e-3 );
		this.maxDist = radius * 60;
		this.vel = { yaw: 0, pitch: 0, zoom: 0, px: 0, py: 0 };
		this.dirty = true;

	}

}

/** Mouse, touch and wheel input for an OrbitCamera on a canvas. Returns a detach function. */
export function attachCameraInput( canvas, cam, { onChange = () => {} } = {} ) {

	const pointers = new Map();
	let last = 0;
	canvas.style.touchAction = 'none';
	const sizeOf = () => Math.max( 1, canvas.clientHeight || canvas.height );

	const down = ( e ) => {

		canvas.setPointerCapture( e.pointerId );
		pointers.set( e.pointerId, { x: e.clientX, y: e.clientY, button: e.button, shift: e.shiftKey || e.ctrlKey || e.metaKey } );
		cam.dragging = true;
		cam.vel = { yaw: 0, pitch: 0, zoom: 0, px: 0, py: 0 };
		last = performance.now();

	};

	const move = ( e ) => {

		const p = pointers.get( e.pointerId );
		if ( ! p ) return;
		const dx = e.clientX - p.x, dy = e.clientY - p.y;
		const now = performance.now();
		const dt = Math.max( ( now - last ) / 1000, 1e-3 );
		last = now;
		const h = sizeOf();
		if ( pointers.size === 1 ) {

			if ( p.button === 0 && ! p.shift ) {

				const k = 2.6 / h;
				cam.orbit( - dx * k, dy * k );
				cam.vel.yaw = - dx * k / dt * 0.5; cam.vel.pitch = dy * k / dt * 0.5;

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

		pointers.delete( e.pointerId );
		if ( pointers.size === 0 ) cam.dragging = false;
		try { canvas.releasePointerCapture( e.pointerId ); } catch ( _ ) { /* already released */ }
		onChange();

	};

	const wheel = ( e ) => {

		e.preventDefault();
		const unit = e.deltaMode === 1 ? 16 : ( e.deltaMode === 2 ? 400 : 1 );
		cam.zoom( Math.exp( e.deltaY * unit * 0.0012 ) );
		onChange();

	};

	const ctx = ( e ) => e.preventDefault();
	canvas.addEventListener( 'pointerdown', down );
	canvas.addEventListener( 'pointermove', move );
	canvas.addEventListener( 'pointerup', up );
	canvas.addEventListener( 'pointercancel', up );
	canvas.addEventListener( 'wheel', wheel, { passive: false } );
	canvas.addEventListener( 'contextmenu', ctx );
	return () => {

		canvas.removeEventListener( 'pointerdown', down );
		canvas.removeEventListener( 'pointermove', move );
		canvas.removeEventListener( 'pointerup', up );
		canvas.removeEventListener( 'pointercancel', up );
		canvas.removeEventListener( 'wheel', wheel );
		canvas.removeEventListener( 'contextmenu', ctx );

	};

}
