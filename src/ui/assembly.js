// Manual assembly maths: snap points along the axis, nudges, N-fold rotation, flip. All matrices are column-major,
// part frame to model frame. The part frame has its long axis on Y with y = 0 at the aft end.
import { mul4, rotY, flipAt, DEG } from './util.js';

const lengthOf = ( p ) => ( p.meta && p.meta.L ) || 0;

/** model-frame y of the aft end */
export function aftY( p ) {

	const m = p.assembled;
	return m[ 5 ] < 0 ? m[ 13 ] - lengthOf( p ) : m[ 13 ];

}

export function isStackPart( p ) {

	const m = p.assembled;
	return lengthOf( p ) > 0 && Math.abs( m[ 12 ] ) < 1e-6 && Math.abs( m[ 14 ] ) < 1e-6 && Math.abs( Math.abs( m[ 5 ] ) - 1 ) < 1e-3;

}

/** the part moved by dy along the axis */
export function nudged( p, dy ) { const m = new Float32Array( p.assembled ); m[ 13 ] += dy; return m; }

/** where this part can sit against the others on the stack: its tail meets their nose, or its nose meets their tail */
export function snapPoints( p, parts, ignored ) {

	if ( ! isStackPart( p ) ) return [];
	const L = lengthOf( p ), out = [];
	for ( const q of parts ) {

		if ( q.id === p.id || ignored.includes( q.id ) || ! q.meta || ! q.meta.placed || ! isStackPart( q ) ) continue;
		const qa = aftY( q ), qt = qa + lengthOf( q );
		out.push( { label: 'Above ' + q.name, y: qt, partId: q.id }, { label: 'Below ' + q.name, y: qa - L, partId: q.id } );

	}

	return out;

}

export const snapTo = ( p, y ) => nudged( p, y - aftY( p ) );

/** the rotation step in degrees: the part's N-fold symmetry, else 15 degrees */
export const rotationStep = ( p ) => ( p.symmetry && p.symmetry.n >= 2 ? 360 / p.symmetry.n : 15 );
export const rotated = ( p, deg ) => mul4( rotY( deg * DEG ), p.assembled );

export function flipped( p ) {

	const L = lengthOf( p );
	return mul4( flipAt( aftY( p ) + L / 2 ), p.assembled );

}
