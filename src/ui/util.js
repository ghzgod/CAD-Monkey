// Small helpers: DOM, formatting, column-major 4x4 matrices.
export const $ = ( sel, root = document ) => root.querySelector( sel );
export const $$ = ( sel, root = document ) => Array.from( root.querySelectorAll( sel ) );
export const esc = ( s ) => String( s ).replace( /[&<>"]/g, ( c ) => ( { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ c ] ) );
export const clamp = ( x, a, b ) => Math.min( b, Math.max( a, x ) );
export const fmtInt = ( n ) => Math.round( n ).toLocaleString( 'en-US' );
export const mm = ( m, d = 0 ) => ( m * 1000 ).toFixed( d ) + ' mm';
export const grams = ( kg ) => Math.round( kg * 1000 ) + ' g';
export const DEG = Math.PI / 180;

export function mul4( a, b ) {

	const o = new Float32Array( 16 );
	for ( let c = 0; c < 4; c ++ ) for ( let r = 0; r < 4; r ++ ) {

		let s = 0;
		for ( let k = 0; k < 4; k ++ ) s += a[ k * 4 + r ] * b[ c * 4 + k ];
		o[ c * 4 + r ] = s;

	}

	return o;

}

/** rotation about the model Y axis ( the rocket axis ) */
export const rotY = ( t ) => { const c = Math.cos( t ), s = Math.sin( t ); return new Float32Array( [ c, 0, - s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1 ] ); };
export const trans = ( x, y, z ) => new Float32Array( [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1 ] );
/** half turn about a horizontal axis through height yc: swaps the ends of the part */
export const flipAt = ( yc ) => new Float32Array( [ 1, 0, 0, 0, 0, - 1, 0, 0, 0, 0, - 1, 0, 0, 2 * yc, 0, 1 ] );
