// Binned SAH BVH over one part's triangles. Pure function, used by bvh.worker.js and (for tests and
// small parts) on the main thread.
//
// Node layout, 8 u32 per node (32 bytes), read on the GPU as two vec4u:
//   [ minx miny minz a | maxx maxy maxz b ]   floats stored as bits
//   interior: a = left child index, right child = a + 1 (siblings are adjacent), b = split axis 0..2
//   leaf:     a = first triangle (index into the leaf-ordered triangle list), b = 0x80000000 | count
// Triangle record, 12 u32 per triangle = three vec4: ( x y z, packedNormal ) per vertex. The normal is
// octahedral, two snorm16 packed in one u32 ( WGSL unpack2x16snorm ).
// The tree is built in leaf order: triangle k of the output is the k-th triangle reached by a left-first walk.

export const LEAF_FLAG = 0x80000000;
const BINS = 16;
const MAX_LEAF = 4;
const MAX_DEPTH = 56;
const TRAV_COST = 1.0;

function octPack( x, y, z ) {

	const l = Math.abs( x ) + Math.abs( y ) + Math.abs( z );
	if ( ! ( l > 0 ) ) return 0x00007fff; // up
	let u = x / l, v = y / l;
	if ( z < 0 ) {

		const ou = ( 1 - Math.abs( v ) ) * ( u >= 0 ? 1 : - 1 );
		const ov = ( 1 - Math.abs( u ) ) * ( v >= 0 ? 1 : - 1 );
		u = ou; v = ov;

	}

	const iu = Math.round( Math.max( - 1, Math.min( 1, u ) ) * 32767 ) & 0xffff;
	const iv = Math.round( Math.max( - 1, Math.min( 1, v ) ) * 32767 ) & 0xffff;
	return ( iu | ( iv << 16 ) ) >>> 0;

}

/**
 * @param {Float32Array} positions xyz per vertex
 * @param {Float32Array|null} normals xyz per vertex (flat normals are used when absent)
 * @param {Uint32Array|null} indices three per triangle (sequential vertices when absent)
 * @returns {{ nodes: Uint32Array, nodeCount: number, tris: Uint32Array, triCount: number, bounds: number[], depth: number, leafCount: number, buildMs: number }}
 */
export function buildBVH( positions, normals, indices ) {

	const t0 = ( typeof performance !== 'undefined' ? performance : Date ).now();
	const nIn = indices ? Math.floor( indices.length / 3 ) : Math.floor( positions.length / 9 );
	const tri = ( k, c ) => ( indices ? indices[ 3 * k + c ] : 3 * k + c );

	// per triangle bounds and centroids, dropping triangles with non-finite coordinates
	const keep = new Uint32Array( nIn );
	let n = 0;
	const pb = new Float32Array( 6 * nIn );
	const cen = new Float32Array( 3 * nIn );
	for ( let k = 0; k < nIn; k ++ ) {

		const a = tri( k, 0 ) * 3, b = tri( k, 1 ) * 3, c = tri( k, 2 ) * 3;
		const ax = positions[ a ], ay = positions[ a + 1 ], az = positions[ a + 2 ];
		const bx = positions[ b ], by = positions[ b + 1 ], bz = positions[ b + 2 ];
		const cx = positions[ c ], cy = positions[ c + 1 ], cz = positions[ c + 2 ];
		const s = ax + ay + az + bx + by + bz + cx + cy + cz;
		if ( ! Number.isFinite( s ) ) continue;
		const o = n * 6;
		pb[ o ] = Math.min( ax, bx, cx ); pb[ o + 1 ] = Math.min( ay, by, cy ); pb[ o + 2 ] = Math.min( az, bz, cz );
		pb[ o + 3 ] = Math.max( ax, bx, cx ); pb[ o + 4 ] = Math.max( ay, by, cy ); pb[ o + 5 ] = Math.max( az, bz, cz );
		cen[ n * 3 ] = ( ax + bx + cx ) / 3; cen[ n * 3 + 1 ] = ( ay + by + cy ) / 3; cen[ n * 3 + 2 ] = ( az + bz + cz ) / 3;
		keep[ n ++ ] = k;

	}

	if ( n === 0 ) {

		const nodes = new Uint32Array( 8 );
		const nf = new Float32Array( nodes.buffer );
		nf[ 0 ] = nf[ 1 ] = nf[ 2 ] = 0; nf[ 4 ] = nf[ 5 ] = nf[ 6 ] = 0;
		nodes[ 3 ] = 0; nodes[ 7 ] = LEAF_FLAG;
		return { nodes, nodeCount: 1, tris: new Uint32Array( 0 ), triCount: 0, bounds: [ 0, 0, 0, 0, 0, 0 ], depth: 0, leafCount: 1, buildMs: 0 };

	}

	const idx = new Uint32Array( n );
	for ( let i = 0; i < n; i ++ ) idx[ i ] = i;

	const cap = Math.max( 2, 2 * n );
	const nodeBuf = new ArrayBuffer( cap * 32 );
	const nu = new Uint32Array( nodeBuf );
	const nf = new Float32Array( nodeBuf );
	let nodeCount = 1;
	let leafCount = 0;
	let maxDepth = 0;

	// explicit stack: node, start, end, depth, prim bounds (6), centroid bounds (6)
	const SMAX = 160;
	const sNode = new Int32Array( SMAX ), sStart = new Int32Array( SMAX ), sEnd = new Int32Array( SMAX ), sDepth = new Int32Array( SMAX );
	const sB = new Float32Array( SMAX * 12 );
	let sp = 0;

	// root bounds
	{

		let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = - Infinity, y1 = - Infinity, z1 = - Infinity;
		let cx0 = Infinity, cy0 = Infinity, cz0 = Infinity, cx1 = - Infinity, cy1 = - Infinity, cz1 = - Infinity;
		for ( let i = 0; i < n; i ++ ) {

			const o = i * 6;
			if ( pb[ o ] < x0 ) x0 = pb[ o ]; if ( pb[ o + 1 ] < y0 ) y0 = pb[ o + 1 ]; if ( pb[ o + 2 ] < z0 ) z0 = pb[ o + 2 ];
			if ( pb[ o + 3 ] > x1 ) x1 = pb[ o + 3 ]; if ( pb[ o + 4 ] > y1 ) y1 = pb[ o + 4 ]; if ( pb[ o + 5 ] > z1 ) z1 = pb[ o + 5 ];
			const cx = cen[ i * 3 ], cy = cen[ i * 3 + 1 ], cz = cen[ i * 3 + 2 ];
			if ( cx < cx0 ) cx0 = cx; if ( cy < cy0 ) cy0 = cy; if ( cz < cz0 ) cz0 = cz;
			if ( cx > cx1 ) cx1 = cx; if ( cy > cy1 ) cy1 = cy; if ( cz > cz1 ) cz1 = cz;

		}

		sNode[ 0 ] = 0; sStart[ 0 ] = 0; sEnd[ 0 ] = n; sDepth[ 0 ] = 0;
		sB.set( [ x0, y0, z0, x1, y1, z1, cx0, cy0, cz0, cx1, cy1, cz1 ], 0 );
		sp = 1;

	}

	const binCount = new Int32Array( BINS );
	const binB = new Float32Array( BINS * 6 );
	const bestCount = new Int32Array( BINS );
	const bestB = new Float32Array( BINS * 6 );
	const rightA = new Float64Array( BINS ), rightN = new Int32Array( BINS );
	const lb = new Float32Array( 6 ), rb = new Float32Array( 6 );
	const lc = new Float32Array( 6 ), rc = new Float32Array( 6 );

	const area = ( x0, y0, z0, x1, y1, z1 ) => {

		const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
		return dx * dy + dy * dz + dz * dx; // half area

	};

	while ( sp > 0 ) {

		sp --;
		const node = sNode[ sp ], start = sStart[ sp ], end = sEnd[ sp ], depth = sDepth[ sp ];
		const bo = sp * 12;
		const nx0 = sB[ bo ], ny0 = sB[ bo + 1 ], nz0 = sB[ bo + 2 ], nx1 = sB[ bo + 3 ], ny1 = sB[ bo + 4 ], nz1 = sB[ bo + 5 ];
		const cx0 = sB[ bo + 6 ], cy0 = sB[ bo + 7 ], cz0 = sB[ bo + 8 ], cx1 = sB[ bo + 9 ], cy1 = sB[ bo + 10 ], cz1 = sB[ bo + 11 ];
		const count = end - start;
		if ( depth > maxDepth ) maxDepth = depth;

		const pad = 1e-6 * Math.max( nx1 - nx0, ny1 - ny0, nz1 - nz0 ) + 1e-9;
		const o8 = node * 8;
		nf[ o8 ] = nx0 - pad; nf[ o8 + 1 ] = ny0 - pad; nf[ o8 + 2 ] = nz0 - pad;
		nf[ o8 + 4 ] = nx1 + pad; nf[ o8 + 5 ] = ny1 + pad; nf[ o8 + 6 ] = nz1 + pad;

		const leaf = () => {

			nu[ o8 + 3 ] = start; nu[ o8 + 7 ] = ( LEAF_FLAG | count ) >>> 0; leafCount ++;

		};

		if ( count <= 1 ) { leaf(); continue; }

		const ex = [ cx1 - cx0, cy1 - cy0, cz1 - cz0 ];
		const cmin = [ cx0, cy0, cz0 ];
		let mid = - 1;
		let bestAxis = - 1, bestBin = - 1, bestCost = Infinity;

		if ( depth < MAX_DEPTH && ( ex[ 0 ] > 0 || ex[ 1 ] > 0 || ex[ 2 ] > 0 ) ) {

			// large nodes only look at the widest centroid axis, small ones at all three
			let lo = 0, hi = 2;
			if ( count > 2048 ) {

				const w = ex[ 0 ] >= ex[ 1 ] && ex[ 0 ] >= ex[ 2 ] ? 0 : ( ex[ 1 ] >= ex[ 2 ] ? 1 : 2 );
				lo = hi = w;

			}

			for ( let axis = lo; axis <= hi; axis ++ ) {

				const e = ex[ axis ];
				if ( ! ( e > 0 ) ) continue;
				const k = BINS * ( 1 - 1e-6 ) / e;
				const c0 = cmin[ axis ];
				binCount.fill( 0 );
				for ( let b = 0; b < BINS; b ++ ) {

					const q = b * 6;
					binB[ q ] = binB[ q + 1 ] = binB[ q + 2 ] = Infinity;
					binB[ q + 3 ] = binB[ q + 4 ] = binB[ q + 5 ] = - Infinity;

				}

				for ( let i = start; i < end; i ++ ) {

					const p = idx[ i ];
					let b = ( ( cen[ p * 3 + axis ] - c0 ) * k ) | 0;
					if ( b >= BINS ) b = BINS - 1;
					binCount[ b ] ++;
					const q = b * 6, o = p * 6;
					if ( pb[ o ] < binB[ q ] ) binB[ q ] = pb[ o ];
					if ( pb[ o + 1 ] < binB[ q + 1 ] ) binB[ q + 1 ] = pb[ o + 1 ];
					if ( pb[ o + 2 ] < binB[ q + 2 ] ) binB[ q + 2 ] = pb[ o + 2 ];
					if ( pb[ o + 3 ] > binB[ q + 3 ] ) binB[ q + 3 ] = pb[ o + 3 ];
					if ( pb[ o + 4 ] > binB[ q + 4 ] ) binB[ q + 4 ] = pb[ o + 4 ];
					if ( pb[ o + 5 ] > binB[ q + 5 ] ) binB[ q + 5 ] = pb[ o + 5 ];

				}

				// right sweep
				let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = - Infinity, y1 = - Infinity, z1 = - Infinity, cnt = 0;
				for ( let b = BINS - 1; b >= 1; b -- ) {

					const q = b * 6;
					if ( binCount[ b ] > 0 ) {

						if ( binB[ q ] < x0 ) x0 = binB[ q ]; if ( binB[ q + 1 ] < y0 ) y0 = binB[ q + 1 ]; if ( binB[ q + 2 ] < z0 ) z0 = binB[ q + 2 ];
						if ( binB[ q + 3 ] > x1 ) x1 = binB[ q + 3 ]; if ( binB[ q + 4 ] > y1 ) y1 = binB[ q + 4 ]; if ( binB[ q + 5 ] > z1 ) z1 = binB[ q + 5 ];

					}

					cnt += binCount[ b ];
					rightN[ b ] = cnt;
					rightA[ b ] = cnt > 0 ? area( x0, y0, z0, x1, y1, z1 ) : 0;

				}

				// left sweep
				x0 = y0 = z0 = Infinity; x1 = y1 = z1 = - Infinity; cnt = 0;
				for ( let b = 0; b < BINS - 1; b ++ ) {

					const q = b * 6;
					if ( binCount[ b ] > 0 ) {

						if ( binB[ q ] < x0 ) x0 = binB[ q ]; if ( binB[ q + 1 ] < y0 ) y0 = binB[ q + 1 ]; if ( binB[ q + 2 ] < z0 ) z0 = binB[ q + 2 ];
						if ( binB[ q + 3 ] > x1 ) x1 = binB[ q + 3 ]; if ( binB[ q + 4 ] > y1 ) y1 = binB[ q + 4 ]; if ( binB[ q + 5 ] > z1 ) z1 = binB[ q + 5 ];

					}

					cnt += binCount[ b ];
					const rn = rightN[ b + 1 ];
					if ( cnt === 0 || rn === 0 ) continue;
					const cost = area( x0, y0, z0, x1, y1, z1 ) * cnt + rightA[ b + 1 ] * rn;
					if ( cost < bestCost ) {

						bestCost = cost; bestAxis = axis; bestBin = b;
						bestCount.set( binCount ); bestB.set( binB );

					}

				}

			}

		}

		const nodeArea = area( nx0, ny0, nz0, nx1, ny1, nz1 );
		if ( bestAxis >= 0 ) {

			const splitCost = TRAV_COST + bestCost / Math.max( nodeArea, 1e-30 );
			if ( count <= MAX_LEAF && count <= splitCost ) { leaf(); continue; }

		} else if ( count <= MAX_LEAF ) { leaf(); continue; }

		// partition
		lc[ 0 ] = lc[ 1 ] = lc[ 2 ] = rc[ 0 ] = rc[ 1 ] = rc[ 2 ] = Infinity;
		lc[ 3 ] = lc[ 4 ] = lc[ 5 ] = rc[ 3 ] = rc[ 4 ] = rc[ 5 ] = - Infinity;
		let usedBins = false;
		if ( bestAxis >= 0 ) {

			const k = BINS * ( 1 - 1e-6 ) / ex[ bestAxis ];
			const c0 = cmin[ bestAxis ];
			let i = start, j = end - 1;
			while ( i <= j ) {

				const p = idx[ i ];
				const cx = cen[ p * 3 ], cy = cen[ p * 3 + 1 ], cz = cen[ p * 3 + 2 ];
				let b = ( ( cen[ p * 3 + bestAxis ] - c0 ) * k ) | 0;
				if ( b >= BINS ) b = BINS - 1;
				if ( b <= bestBin ) {

					if ( cx < lc[ 0 ] ) lc[ 0 ] = cx; if ( cy < lc[ 1 ] ) lc[ 1 ] = cy; if ( cz < lc[ 2 ] ) lc[ 2 ] = cz;
					if ( cx > lc[ 3 ] ) lc[ 3 ] = cx; if ( cy > lc[ 4 ] ) lc[ 4 ] = cy; if ( cz > lc[ 5 ] ) lc[ 5 ] = cz;
					i ++;

				} else {

					idx[ i ] = idx[ j ]; idx[ j ] = p; j --;
					if ( cx < rc[ 0 ] ) rc[ 0 ] = cx; if ( cy < rc[ 1 ] ) rc[ 1 ] = cy; if ( cz < rc[ 2 ] ) rc[ 2 ] = cz;
					if ( cx > rc[ 3 ] ) rc[ 3 ] = cx; if ( cy > rc[ 4 ] ) rc[ 4 ] = cy; if ( cz > rc[ 5 ] ) rc[ 5 ] = cz;

				}

			}

			mid = i;
			if ( mid > start && mid < end ) usedBins = true;

		}

		if ( ! usedBins ) {

			// degenerate: split the list in half and measure both sides
			mid = ( start + end ) >> 1;
			lb.fill( 0 ); rb.fill( 0 );
			for ( const side of [ 0, 1 ] ) {

				const b = side ? rb : lb, c = side ? rc : lc;
				b[ 0 ] = b[ 1 ] = b[ 2 ] = c[ 0 ] = c[ 1 ] = c[ 2 ] = Infinity;
				b[ 3 ] = b[ 4 ] = b[ 5 ] = c[ 3 ] = c[ 4 ] = c[ 5 ] = - Infinity;
				const a0 = side ? mid : start, a1 = side ? end : mid;
				for ( let i = a0; i < a1; i ++ ) {

					const p = idx[ i ], o = p * 6;
					for ( let q = 0; q < 3; q ++ ) {

						if ( pb[ o + q ] < b[ q ] ) b[ q ] = pb[ o + q ];
						if ( pb[ o + 3 + q ] > b[ 3 + q ] ) b[ 3 + q ] = pb[ o + 3 + q ];
						const cv = cen[ p * 3 + q ];
						if ( cv < c[ q ] ) c[ q ] = cv;
						if ( cv > c[ 3 + q ] ) c[ 3 + q ] = cv;

					}

				}

			}

		} else {

			// child prim bounds from the winning bins
			lb[ 0 ] = lb[ 1 ] = lb[ 2 ] = rb[ 0 ] = rb[ 1 ] = rb[ 2 ] = Infinity;
			lb[ 3 ] = lb[ 4 ] = lb[ 5 ] = rb[ 3 ] = rb[ 4 ] = rb[ 5 ] = - Infinity;
			for ( let b = 0; b < BINS; b ++ ) {

				if ( bestCount[ b ] === 0 ) continue;
				const t = b <= bestBin ? lb : rb;
				const q = b * 6;
				for ( let m = 0; m < 3; m ++ ) {

					if ( bestB[ q + m ] < t[ m ] ) t[ m ] = bestB[ q + m ];
					if ( bestB[ q + 3 + m ] > t[ 3 + m ] ) t[ 3 + m ] = bestB[ q + 3 + m ];

				}

			}

		}

		const left = nodeCount; nodeCount += 2;
		nu[ o8 + 3 ] = left; nu[ o8 + 7 ] = bestAxis >= 0 ? bestAxis : 0;

		if ( sp + 2 > SMAX ) throw new Error( 'bvh: stack overflow' );
		// push right first so the left subtree is built first
		let s = sp ++;
		sNode[ s ] = left + 1; sStart[ s ] = mid; sEnd[ s ] = end; sDepth[ s ] = depth + 1;
		sB.set( rb, s * 12 ); sB.set( rc, s * 12 + 6 );
		s = sp ++;
		sNode[ s ] = left; sStart[ s ] = start; sEnd[ s ] = mid; sDepth[ s ] = depth + 1;
		sB.set( lb, s * 12 ); sB.set( lc, s * 12 + 6 );

	}

	// triangle records in leaf order
	const tris = new Uint32Array( n * 12 );
	const tf = new Float32Array( tris.buffer );
	for ( let k = 0; k < n; k ++ ) {

		const src = keep[ idx[ k ] ];
		const i0 = tri( src, 0 ), i1 = tri( src, 1 ), i2 = tri( src, 2 );
		const o = k * 12;
		const ids = [ i0, i1, i2 ];
		let fnx = 0, fny = 0, fnz = 0, haveFace = false;
		for ( let c = 0; c < 3; c ++ ) {

			const vi = ids[ c ] * 3;
			tf[ o + c * 4 ] = positions[ vi ]; tf[ o + c * 4 + 1 ] = positions[ vi + 1 ]; tf[ o + c * 4 + 2 ] = positions[ vi + 2 ];
			let nx = 0, ny = 0, nz = 0;
			if ( normals ) { nx = normals[ vi ]; ny = normals[ vi + 1 ]; nz = normals[ vi + 2 ]; }
			if ( ! ( nx * nx + ny * ny + nz * nz > 1e-12 ) ) {

				if ( ! haveFace ) {

					const a = i0 * 3, b = i1 * 3, cc = i2 * 3;
					const e1x = positions[ b ] - positions[ a ], e1y = positions[ b + 1 ] - positions[ a + 1 ], e1z = positions[ b + 2 ] - positions[ a + 2 ];
					const e2x = positions[ cc ] - positions[ a ], e2y = positions[ cc + 1 ] - positions[ a + 1 ], e2z = positions[ cc + 2 ] - positions[ a + 2 ];
					fnx = e1y * e2z - e1z * e2y; fny = e1z * e2x - e1x * e2z; fnz = e1x * e2y - e1y * e2x;
					haveFace = true;

				}

				nx = fnx; ny = fny; nz = fnz;

			}

			tris[ o + c * 4 + 3 ] = octPack( nx, ny, nz );

		}

	}

	// bounds of the root
	const bounds = [ nf[ 0 ], nf[ 1 ], nf[ 2 ], nf[ 4 ], nf[ 5 ], nf[ 6 ] ];
	const nodes = new Uint32Array( nodeBuf.slice( 0, nodeCount * 32 ) );
	const t1 = ( typeof performance !== 'undefined' ? performance : Date ).now();
	return { nodes, nodeCount, tris, triCount: n, bounds, depth: maxDepth, leafCount, buildMs: t1 - t0 };

}
