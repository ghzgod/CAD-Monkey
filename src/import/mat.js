// 4x4 column-major matrices as Float32Array / plain arrays. Tiny and local to the import module.

export const identity = () => new Float32Array( [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ] );

export function mul( a, b ) { // a * b

	const o = new Float32Array( 16 );
	for ( let c = 0; c < 4; c ++ ) for ( let r = 0; r < 4; r ++ ) {

		let s = 0;
		for ( let k = 0; k < 4; k ++ ) s += a[ k * 4 + r ] * b[ c * 4 + k ];
		o[ c * 4 + r ] = s;

	}

	return o;

}

export function invertRigid( m ) { // rotation plus translation only

	const o = new Float32Array( 16 );
	for ( let r = 0; r < 3; r ++ ) for ( let c = 0; c < 3; c ++ ) o[ c * 4 + r ] = m[ r * 4 + c ];
	for ( let r = 0; r < 3; r ++ ) o[ 12 + r ] = - ( o[ r ] * m[ 12 ] + o[ 4 + r ] * m[ 13 ] + o[ 8 + r ] * m[ 14 ] );
	o[ 15 ] = 1;
	return o;

}

export const translation = ( x, y, z ) => { const m = identity(); m[ 12 ] = x; m[ 13 ] = y; m[ 14 ] = z; return m; };

/** Rotation about a unit axis by angle (Rodrigues), plus optional pivot. */
export function rotationAbout( axis, ang, pivot = [ 0, 0, 0 ] ) {

	const [ x, y, z ] = axis, c = Math.cos( ang ), s = Math.sin( ang ), t = 1 - c;
	const m = new Float32Array( [
		t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0,
		t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
		t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0,
		0, 0, 0, 1 ] );
	const p = pivot;
	m[ 12 ] = p[ 0 ] - ( m[ 0 ] * p[ 0 ] + m[ 4 ] * p[ 1 ] + m[ 8 ] * p[ 2 ] );
	m[ 13 ] = p[ 1 ] - ( m[ 1 ] * p[ 0 ] + m[ 5 ] * p[ 1 ] + m[ 9 ] * p[ 2 ] );
	m[ 14 ] = p[ 2 ] - ( m[ 2 ] * p[ 0 ] + m[ 6 ] * p[ 1 ] + m[ 10 ] * p[ 2 ] );
	return m;

}

export const rotY = ang => rotationAbout( [ 0, 1, 0 ], ang );
export const apply = ( m, p ) => [ m[ 0 ] * p[ 0 ] + m[ 4 ] * p[ 1 ] + m[ 8 ] * p[ 2 ] + m[ 12 ], m[ 1 ] * p[ 0 ] + m[ 5 ] * p[ 1 ] + m[ 9 ] * p[ 2 ] + m[ 13 ], m[ 2 ] * p[ 0 ] + m[ 6 ] * p[ 1 ] + m[ 10 ] * p[ 2 ] + m[ 14 ] ];
export const applyDir = ( m, p ) => [ m[ 0 ] * p[ 0 ] + m[ 4 ] * p[ 1 ] + m[ 8 ] * p[ 2 ], m[ 1 ] * p[ 0 ] + m[ 5 ] * p[ 1 ] + m[ 9 ] * p[ 2 ], m[ 2 ] * p[ 0 ] + m[ 6 ] * p[ 1 ] + m[ 10 ] * p[ 2 ] ];
