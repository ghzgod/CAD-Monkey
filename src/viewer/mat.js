// Column-major 4x4 helpers ( the layout the part matrices and the GPU use ). Affine only unless said otherwise.

export const I4 = () => new Float32Array( [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ] );

export function mul4( a, b ) {

	const o = new Float32Array( 16 );
	for ( let c = 0; c < 4; c ++ ) for ( let r = 0; r < 4; r ++ ) {

		let s = 0;
		for ( let k = 0; k < 4; k ++ ) s += a[ k * 4 + r ] * b[ c * 4 + k ];
		o[ c * 4 + r ] = s;

	}

	return o;

}

export function translate4( x, y, z ) { const m = I4(); m[ 12 ] = x; m[ 13 ] = y; m[ 14 ] = z; return m; }

export function rotateAbout4( pivot, axis, angle ) {

	const l = Math.hypot( ...axis ) || 1;
	const [ x, y, z ] = [ axis[ 0 ] / l, axis[ 1 ] / l, axis[ 2 ] / l ];
	const c = Math.cos( angle ), s = Math.sin( angle ), t = 1 - c;
	const R = new Float32Array( [
		t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0,
		t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
		t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0,
		0, 0, 0, 1 ] );
	return mul4( translate4( ...pivot ), mul4( R, translate4( - pivot[ 0 ], - pivot[ 1 ], - pivot[ 2 ] ) ) );

}

/** inverse of an affine column-major matrix ( last row 0 0 0 1 ) */
export function invertAffine( m ) {

	const a = m[ 0 ], b = m[ 4 ], c = m[ 8 ], d = m[ 1 ], e = m[ 5 ], f = m[ 9 ], g = m[ 2 ], h = m[ 6 ], i = m[ 10 ];
	const A = e * i - f * h, B = - ( d * i - f * g ), C = d * h - e * g;
	let det = a * A + b * B + c * C;
	det = Math.abs( det ) < 1e-30 ? 1e-30 : det;
	const r = 1 / det;
	const o = new Float32Array( 16 );
	o[ 0 ] = A * r; o[ 4 ] = - ( b * i - c * h ) * r; o[ 8 ] = ( b * f - c * e ) * r;
	o[ 1 ] = B * r; o[ 5 ] = ( a * i - c * g ) * r; o[ 9 ] = - ( a * f - c * d ) * r;
	o[ 2 ] = C * r; o[ 6 ] = - ( a * h - b * g ) * r; o[ 10 ] = ( a * e - b * d ) * r;
	o[ 12 ] = - ( o[ 0 ] * m[ 12 ] + o[ 4 ] * m[ 13 ] + o[ 8 ] * m[ 14 ] );
	o[ 13 ] = - ( o[ 1 ] * m[ 12 ] + o[ 5 ] * m[ 13 ] + o[ 9 ] * m[ 14 ] );
	o[ 14 ] = - ( o[ 2 ] * m[ 12 ] + o[ 6 ] * m[ 13 ] + o[ 10 ] * m[ 14 ] );
	o[ 15 ] = 1;
	return o;

}

/** AABB ( [ minx, miny, minz, maxx, maxy, maxz ] ) of a local box under an affine matrix */
export function transformBox( m, b ) {

	const o = [ Infinity, Infinity, Infinity, - Infinity, - Infinity, - Infinity ];
	for ( let c = 0; c < 8; c ++ ) {

		const x = b[ c & 1 ? 3 : 0 ], y = b[ c & 2 ? 4 : 1 ], z = b[ c & 4 ? 5 : 2 ];
		for ( let k = 0; k < 3; k ++ ) {

			const w = m[ k ] * x + m[ 4 + k ] * y + m[ 8 + k ] * z + m[ 12 + k ];
			if ( w < o[ k ] ) o[ k ] = w;
			if ( w > o[ 3 + k ] ) o[ 3 + k ] = w;

		}

	}

	return o;

}

export const EMPTY_BOX = () => [ Infinity, Infinity, Infinity, - Infinity, - Infinity, - Infinity ];

export function unionBox( a, b ) {

	for ( let k = 0; k < 3; k ++ ) { if ( b[ k ] < a[ k ] ) a[ k ] = b[ k ]; if ( b[ 3 + k ] > a[ 3 + k ] ) a[ 3 + k ] = b[ 3 + k ]; }
	return a;

}

const _bbox = new WeakMap();

/** local bounding box of a part's positions, cached */
export function localBounds( part ) {

	let b = _bbox.get( part.positions );
	if ( b ) return b;
	const p = part.positions;
	b = EMPTY_BOX();
	for ( let i = 0; i < p.length; i += 3 ) {

		const x = p[ i ], y = p[ i + 1 ], z = p[ i + 2 ];
		if ( x < b[ 0 ] ) b[ 0 ] = x; if ( y < b[ 1 ] ) b[ 1 ] = y; if ( z < b[ 2 ] ) b[ 2 ] = z;
		if ( x > b[ 3 ] ) b[ 3 ] = x; if ( y > b[ 4 ] ) b[ 4 ] = y; if ( z > b[ 5 ] ) b[ 5 ] = z;

	}

	_bbox.set( p, b );
	return b;

}

/** '#rrggbb' or [ r, g, b ] sRGB to linear */
const lin = ( c ) => ( c <= 0.04045 ? c / 12.92 : Math.pow( ( c + 0.055 ) / 1.055, 2.4 ) );
export function hexToLinear( hex ) {

	const h = hex.replace( '#', '' );
	return [ lin( parseInt( h.slice( 0, 2 ), 16 ) / 255 ), lin( parseInt( h.slice( 2, 4 ), 16 ) / 255 ), lin( parseInt( h.slice( 4, 6 ), 16 ) / 255 ) ];

}
