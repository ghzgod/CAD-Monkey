// CPU picking without a BVH: ray against the part boxes, then Moller-Trumbore over the triangles of the few candidates
// in the part's own space. Fast enough for a click ( the 2.66M triangle Falcon is a few tens of ms ); hover uses the GPU id buffer.

function rayBox( o, d, b ) {

	let t0 = 0, t1 = Infinity;
	for ( let k = 0; k < 3; k ++ ) {

		if ( Math.abs( d[ k ] ) < 1e-12 ) { if ( o[ k ] < b[ k ] || o[ k ] > b[ 3 + k ] ) return null; continue; }
		const inv = 1 / d[ k ];
		let a = ( b[ k ] - o[ k ] ) * inv, c = ( b[ 3 + k ] - o[ k ] ) * inv;
		if ( a > c ) { const t = a; a = c; c = t; }
		if ( a > t0 ) t0 = a;
		if ( c < t1 ) t1 = c;
		if ( t0 > t1 ) return null;

	}

	return t0;

}

/** nearest triangle hit along a local space ray ( both faces ), optionally filtered by a predicate on the local hit point */
function rayMesh( part, o, d, tMax, accept ) {

	const P = part.positions, I = part.indices;
	const n = I ? I.length : P.length / 3;
	let best = tMax, hit = false;
	for ( let f = 0; f < n; f += 3 ) {

		const ia = ( I ? I[ f ] : f ) * 3, ib = ( I ? I[ f + 1 ] : f + 1 ) * 3, ic = ( I ? I[ f + 2 ] : f + 2 ) * 3;
		const ax = P[ ia ], ay = P[ ia + 1 ], az = P[ ia + 2 ];
		const e1x = P[ ib ] - ax, e1y = P[ ib + 1 ] - ay, e1z = P[ ib + 2 ] - az;
		const e2x = P[ ic ] - ax, e2y = P[ ic + 1 ] - ay, e2z = P[ ic + 2 ] - az;
		const px = d[ 1 ] * e2z - d[ 2 ] * e2y, py = d[ 2 ] * e2x - d[ 0 ] * e2z, pz = d[ 0 ] * e2y - d[ 1 ] * e2x;
		const det = e1x * px + e1y * py + e1z * pz;
		if ( det > - 1e-18 && det < 1e-18 ) continue;
		const inv = 1 / det;
		const tx = o[ 0 ] - ax, ty = o[ 1 ] - ay, tz = o[ 2 ] - az;
		const u = ( tx * px + ty * py + tz * pz ) * inv;
		if ( u < 0 || u > 1 ) continue;
		const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
		const v = ( d[ 0 ] * qx + d[ 1 ] * qy + d[ 2 ] * qz ) * inv;
		if ( v < 0 || u + v > 1 ) continue;
		const t = ( e2x * qx + e2y * qy + e2z * qz ) * inv;
		if ( t <= 0 || t >= best ) continue;
		if ( accept && ! accept( t ) ) continue;
		best = t; hit = true;

	}

	return hit ? best : null;

}

/**
 * @param {{ index: number, part: Object, inv: Float32Array, box: number[] }[]} entries  the visible parts
 * @param {number[]} o  world ray origin
 * @param {number[]} d  world ray direction ( unit )
 * @param {number[]|null} plane  [ nx, ny, nz, dist ] keep n.p <= dist
 * @returns {{ index: number, t: number }|null}
 */
export function castRay( entries, o, d, plane = null ) {

	const cand = [];
	for ( const e of entries ) { const t = rayBox( o, d, e.box ); if ( t !== null ) cand.push( { e, t } ); }
	cand.sort( ( a, b ) => a.t - b.t );
	let best = null;
	for ( const c of cand ) {

		if ( best && c.t > best.t ) break;
		const m = c.e.inv;
		const lo = [ m[ 0 ] * o[ 0 ] + m[ 4 ] * o[ 1 ] + m[ 8 ] * o[ 2 ] + m[ 12 ], m[ 1 ] * o[ 0 ] + m[ 5 ] * o[ 1 ] + m[ 9 ] * o[ 2 ] + m[ 13 ], m[ 2 ] * o[ 0 ] + m[ 6 ] * o[ 1 ] + m[ 10 ] * o[ 2 ] + m[ 14 ] ];
		// a direction through an affine matrix keeps t unchanged, so t is the same in both spaces
		const ld = [ m[ 0 ] * d[ 0 ] + m[ 4 ] * d[ 1 ] + m[ 8 ] * d[ 2 ], m[ 1 ] * d[ 0 ] + m[ 5 ] * d[ 1 ] + m[ 9 ] * d[ 2 ], m[ 2 ] * d[ 0 ] + m[ 6 ] * d[ 1 ] + m[ 10 ] * d[ 2 ] ];
		const accept = plane ? ( t ) => ( o[ 0 ] + d[ 0 ] * t ) * plane[ 0 ] + ( o[ 1 ] + d[ 1 ] * t ) * plane[ 1 ] + ( o[ 2 ] + d[ 2 ] * t ) * plane[ 2 ] <= plane[ 3 ] : null;
		const t = rayMesh( c.e.part, lo, ld, best ? best.t : Infinity, accept );
		if ( t !== null ) best = { index: c.e.index, t };

	}

	return best;

}
