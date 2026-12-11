// Welding, connected components, outlier rejection and sub-assembly grouping. Plain functions over typed arrays.
// All coordinates are metres.

const QUANT = 1e6; // weld grid: 1 micrometre

function nextPow2( n ) {

	let p = 1;
	while ( p < n ) p <<= 1;
	return p;

}

/**
 * Weld a triangle soup on a 1 um hash grid. Degenerate triangles (two corners welded together) are dropped.
 * @param {Float32Array} soup 9 floats per triangle
 * @returns {{ verts: Float32Array, tris: Uint32Array, nVerts: number, nTris: number, dropped: number }}
 */
export function weld( soup ) {

	const nT = soup.length / 9, nC = nT * 3;
	const size = nextPow2( Math.ceil( nC * 1.5 ) ), mask = size - 1;
	const table = new Int32Array( size ); // 0 = empty, else vertex index + 1
	const vpos = new Float32Array( nC * 3 );
	const tris = new Uint32Array( nC );
	let nV = 0, nOut = 0, dropped = 0;
	const idx = new Uint32Array( 3 );
	for ( let t = 0; t < nT; t ++ ) {

		for ( let c = 0; c < 3; c ++ ) {

			const o = t * 9 + c * 3, x = soup[ o ], y = soup[ o + 1 ], z = soup[ o + 2 ];
			const qx = Math.round( x * QUANT ), qy = Math.round( y * QUANT ), qz = Math.round( z * QUANT );
			let h = Math.imul( qx, 0x9E3779B1 ) ^ Math.imul( qy, 0x85EBCA6B ) ^ Math.imul( qz, 0xC2B2AE35 );
			h ^= h >>> 15; h = Math.imul( h, 0x2C1B3C6D ); h ^= h >>> 12;
			h &= mask;
			let found = - 1;
			for ( ;; ) {

				const e = table[ h ];
				if ( e === 0 ) break;
				const v = ( e - 1 ) * 3;
				if ( Math.round( vpos[ v ] * QUANT ) === qx && Math.round( vpos[ v + 1 ] * QUANT ) === qy && Math.round( vpos[ v + 2 ] * QUANT ) === qz ) {

					found = e - 1;
					break;

				}

				h = ( h + 1 ) & mask;

			}

			if ( found < 0 ) {

				found = nV ++;
				vpos[ found * 3 ] = x; vpos[ found * 3 + 1 ] = y; vpos[ found * 3 + 2 ] = z;
				table[ h ] = nV;

			}

			idx[ c ] = found;

		}

		if ( idx[ 0 ] === idx[ 1 ] || idx[ 1 ] === idx[ 2 ] || idx[ 0 ] === idx[ 2 ] ) {

			dropped ++;
			continue;

		}

		tris[ nOut * 3 ] = idx[ 0 ]; tris[ nOut * 3 + 1 ] = idx[ 1 ]; tris[ nOut * 3 + 2 ] = idx[ 2 ];
		nOut ++;

	}

	return { verts: vpos.slice( 0, nV * 3 ), tris: tris.slice( 0, nOut * 3 ), nVerts: nV, nTris: nOut, dropped };

}

function find( p, i ) {

	while ( p[ i ] !== i ) {

		p[ i ] = p[ p[ i ] ];
		i = p[ i ];

	}

	return i;

}

/**
 * Connected components over shared vertices.
 * @returns {{ nComp: number, vertComp: Int32Array, triComp: Int32Array, order: Uint32Array, start: Uint32Array }}
 *   order lists triangle indices grouped by component; component c owns order[start[c] .. start[c+1])
 */
export function components( verts, tris, nVerts, nTris ) {

	const p = new Int32Array( nVerts );
	for ( let i = 0; i < nVerts; i ++ ) p[ i ] = i;
	for ( let t = 0; t < nTris; t ++ ) {

		const a = find( p, tris[ t * 3 ] ), b = find( p, tris[ t * 3 + 1 ] ), c = find( p, tris[ t * 3 + 2 ] );
		if ( a !== b ) p[ b ] = a;
		const a2 = find( p, a );
		if ( a2 !== c ) p[ c ] = a2;

	}

	const vertComp = new Int32Array( nVerts ).fill( - 1 ), rootId = new Int32Array( nVerts ).fill( - 1 );
	let nComp = 0;
	for ( let v = 0; v < nVerts; v ++ ) {

		const r = find( p, v );
		if ( rootId[ r ] < 0 ) rootId[ r ] = nComp ++;
		vertComp[ v ] = rootId[ r ];

	}

	const triComp = new Int32Array( nTris ), counts = new Uint32Array( nComp + 1 );
	for ( let t = 0; t < nTris; t ++ ) {

		const c = vertComp[ tris[ t * 3 ] ];
		triComp[ t ] = c;
		counts[ c + 1 ] ++;

	}

	for ( let c = 0; c < nComp; c ++ ) counts[ c + 1 ] += counts[ c ];
	const start = counts.slice(), fill = counts.slice( 0, nComp ), order = new Uint32Array( nTris );
	for ( let t = 0; t < nTris; t ++ ) order[ fill[ triComp[ t ] ] ++ ] = t;
	return { nComp, vertComp, triComp, order, start };

}

/** Per-component bbox, area, triangle count, area-weighted centroid. */
export function componentStats( verts, tris, comp ) {

	const n = comp.nComp;
	const bb = new Float64Array( n * 6 );
	for ( let c = 0; c < n; c ++ ) {

		bb[ c * 6 ] = bb[ c * 6 + 1 ] = bb[ c * 6 + 2 ] = Infinity;
		bb[ c * 6 + 3 ] = bb[ c * 6 + 4 ] = bb[ c * 6 + 5 ] = - Infinity;

	}

	const area = new Float64Array( n ), cen = new Float64Array( n * 3 ), triCount = new Uint32Array( n );
	for ( let c = 0; c < n; c ++ ) {

		triCount[ c ] = comp.start[ c + 1 ] - comp.start[ c ];
		for ( let k = comp.start[ c ]; k < comp.start[ c + 1 ]; k ++ ) {

			const t = comp.order[ k ] * 3;
			const a = tris[ t ] * 3, b = tris[ t + 1 ] * 3, d = tris[ t + 2 ] * 3;
			const ux = verts[ b ] - verts[ a ], uy = verts[ b + 1 ] - verts[ a + 1 ], uz = verts[ b + 2 ] - verts[ a + 2 ];
			const vx = verts[ d ] - verts[ a ], vy = verts[ d + 1 ] - verts[ a + 1 ], vz = verts[ d + 2 ] - verts[ a + 2 ];
			const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
			const ar = 0.5 * Math.sqrt( cx * cx + cy * cy + cz * cz );
			area[ c ] += ar;
			for ( let j = 0; j < 3; j ++ ) {

				const i = ( j === 0 ? a : j === 1 ? b : d );
				const x = verts[ i ], y = verts[ i + 1 ], z = verts[ i + 2 ];
				const o = c * 6;
				if ( x < bb[ o ] ) bb[ o ] = x; if ( y < bb[ o + 1 ] ) bb[ o + 1 ] = y; if ( z < bb[ o + 2 ] ) bb[ o + 2 ] = z;
				if ( x > bb[ o + 3 ] ) bb[ o + 3 ] = x; if ( y > bb[ o + 4 ] ) bb[ o + 4 ] = y; if ( z > bb[ o + 5 ] ) bb[ o + 5 ] = z;
				cen[ c * 3 ] += ar * x / 3; cen[ c * 3 + 1 ] += ar * y / 3; cen[ c * 3 + 2 ] += ar * z / 3;

			}

		}

		if ( area[ c ] > 0 ) for ( let k = 0; k < 3; k ++ ) cen[ c * 3 + k ] /= area[ c ];

	}

	return { bb, area, cen, triCount };

}

function weightedMedian( vals, weights ) {

	const idx = vals.map( ( _, i ) => i ).sort( ( a, b ) => vals[ a ] - vals[ b ] );
	let tot = 0;
	for ( const w of weights ) tot += w;
	let acc = 0;
	for ( const i of idx ) {

		acc += weights[ i ];
		if ( acc >= tot / 2 ) return vals[ i ];

	}

	return vals[ idx[ idx.length - 1 ] ];

}

/**
 * Outlier rejection. The reference scale is the triangle-count-weighted median component extent (so crumbs and screws
 * do not shrink it and a huge hollow stray shell does not inflate it), the reference position the weighted median centroid. A component is an outlier when its extent or
 * its distance from the reference position exceeds 10x the reference scale.
 * @returns {{ outlier: Uint8Array, scale: number, centre: number[] }}
 */
export function rejectOutliers( stats, factor = 10 ) {

	const n = stats.area.length, out = new Uint8Array( n );
	if ( n < 3 ) return { outlier: out, scale: 0, centre: [ 0, 0, 0 ] };
	const ext = [], w = [];
	for ( let c = 0; c < n; c ++ ) {

		const o = c * 6;
		ext.push( Math.max( stats.bb[ o + 3 ] - stats.bb[ o ], stats.bb[ o + 4 ] - stats.bb[ o + 1 ], stats.bb[ o + 5 ] - stats.bb[ o + 2 ] ) );
		w.push( stats.triCount[ c ] );

	}

	const scale = weightedMedian( ext, w );
	const centre = [ 0, 1, 2 ].map( k => weightedMedian( Array.from( { length: n }, ( _, c ) => stats.cen[ c * 3 + k ] ), w ) );
	const dist = Array.from( { length: n }, ( _, c ) => Math.hypot( stats.cen[ c * 3 ] - centre[ 0 ], stats.cen[ c * 3 + 1 ] - centre[ 1 ], stats.cen[ c * 3 + 2 ] - centre[ 2 ] ) );
	const cloud = dist.slice().sort( ( a, b ) => a - b )[ Math.floor( ( n - 1 ) * 0.9 ) ]; // spread of the part cloud itself
	for ( let c = 0; c < n; c ++ ) {

		const d = Math.hypot( stats.cen[ c * 3 ] - centre[ 0 ], stats.cen[ c * 3 + 1 ] - centre[ 1 ], stats.cen[ c * 3 + 2 ] - centre[ 2 ] );
		if ( ext[ c ] > factor * scale || d > factor * Math.max( scale, cloud ) ) out[ c ] = 1;

	}

	return { outlier: out, scale, centre };

}

/**
 * Group touching or interpenetrating components. Candidate pairs come from bounding-box overlap (expanded by tol);
 * only points inside such an overlap enter a spatial hash (cell = tol) in which vertices, plus centroids and edge
 * midpoints of long triangles, are tested for proximity.
 * @returns {{ gid: Int32Array, edges: number[][] }} group id per component (consecutive from 0; skipped components keep
 *   their own group) and the component contact pairs
 */
export function groupComponents( verts, tris, comp, stats, skip, tol = 0.2e-3 ) {

	const n = comp.nComp, bb = stats.bb;
	const gp = new Int32Array( n );
	for ( let i = 0; i < n; i ++ ) gp[ i ] = i;
	// overlap lists, sorted sweep on x
	const ord = Array.from( { length: n }, ( _, i ) => i ).filter( i => ! skip[ i ] ).sort( ( a, b ) => bb[ a * 6 ] - bb[ b * 6 ] );
	const ov = Array.from( { length: n }, () => [] );
	for ( let ii = 0; ii < ord.length; ii ++ ) {

		const a = ord[ ii ];
		for ( let jj = ii + 1; jj < ord.length; jj ++ ) {

			const b = ord[ jj ];
			if ( bb[ b * 6 ] > bb[ a * 6 + 3 ] + tol ) break;
			if ( bb[ b * 6 + 1 ] > bb[ a * 6 + 4 ] + tol || bb[ a * 6 + 1 ] > bb[ b * 6 + 4 ] + tol ) continue;
			if ( bb[ b * 6 + 2 ] > bb[ a * 6 + 5 ] + tol || bb[ a * 6 + 2 ] > bb[ b * 6 + 5 ] + tol ) continue;
			ov[ a ].push( b ); ov[ b ].push( a );

		}

	}

	const inOverlap = ( c, x, y, z ) => {

		const l = ov[ c ];
		for ( let i = 0; i < l.length; i ++ ) {

			const o = l[ i ] * 6;
			if ( x >= bb[ o ] - tol && x <= bb[ o + 3 ] + tol && y >= bb[ o + 1 ] - tol && y <= bb[ o + 4 ] + tol && z >= bb[ o + 2 ] - tol && z <= bb[ o + 5 ] + tol ) return true;

		}

		return false;

	};

	
	// Candidate points, thinned to one per component per 0.5 tol cell so dense meshes stay cheap.
	const px = [], pc = [];
	const sInv = 2 / tol, sSize = 1 << 22, sMask = sSize - 1, seen = new Int32Array( sSize ).fill( - 1 );
	const addPt = ( c, x, y, z ) => {

		if ( ! inOverlap( c, x, y, z ) ) return;
		const i = Math.floor( x * sInv ), j = Math.floor( y * sInv ), k = Math.floor( z * sInv );
		let h = Math.imul( i, 0x9E3779B1 ) ^ Math.imul( j, 0x85EBCA6B ) ^ Math.imul( k, 0xC2B2AE35 ) ^ Math.imul( c, 0x27D4EB2F );
		h ^= h >>> 15; h = Math.imul( h, 0x2C1B3C6D ); h ^= h >>> 12; h &= sMask;
		for ( ;; ) {

			const e = seen[ h ];
			if ( e < 0 ) break;
			if ( pc[ e ] === c && Math.floor( px[ e * 3 ] * sInv ) === i && Math.floor( px[ e * 3 + 1 ] * sInv ) === j && Math.floor( px[ e * 3 + 2 ] * sInv ) === k ) return;
			h = ( h + 1 ) & sMask;

		}

		seen[ h ] = pc.length;
		px.push( x, y, z );
		pc.push( c );

	};

	const triNear = ( c, x0, y0, z0, x1, y1, z1 ) => {

		const l = ov[ c ];
		for ( let i = 0; i < l.length; i ++ ) {

			const o = l[ i ] * 6;
			if ( x1 >= bb[ o ] - tol && x0 <= bb[ o + 3 ] + tol && y1 >= bb[ o + 1 ] - tol && y0 <= bb[ o + 4 ] + tol && z1 >= bb[ o + 2 ] - tol && z0 <= bb[ o + 5 ] + tol ) return true;

		}

		return false;

	};

	for ( let c = 0; c < n; c ++ ) {

		if ( ! ov[ c ].length ) continue;
		for ( let k = comp.start[ c ]; k < comp.start[ c + 1 ]; k ++ ) {

			const t = comp.order[ k ] * 3;
			const ia = tris[ t ] * 3, ib = tris[ t + 1 ] * 3, ic = tris[ t + 2 ] * 3;
			const x0 = Math.min( verts[ ia ], verts[ ib ], verts[ ic ] ), x1 = Math.max( verts[ ia ], verts[ ib ], verts[ ic ] );
			const y0 = Math.min( verts[ ia + 1 ], verts[ ib + 1 ], verts[ ic + 1 ] ), y1 = Math.max( verts[ ia + 1 ], verts[ ib + 1 ], verts[ ic + 1 ] );
			const z0 = Math.min( verts[ ia + 2 ], verts[ ib + 2 ], verts[ ic + 2 ] ), z1 = Math.max( verts[ ia + 2 ], verts[ ib + 2 ], verts[ ic + 2 ] );
			if ( ! triNear( c, x0, y0, z0, x1, y1, z1 ) ) continue;
			addPt( c, verts[ ia ], verts[ ia + 1 ], verts[ ia + 2 ] );
			addPt( c, verts[ ib ], verts[ ib + 1 ], verts[ ib + 2 ] );
			addPt( c, verts[ ic ], verts[ ic + 1 ], verts[ ic + 2 ] );
			const e = [ [ ia, ib ], [ ib, ic ], [ ic, ia ] ];
			let big = false;
			for ( const [ p, q ] of e ) {

				const l = Math.hypot( verts[ p ] - verts[ q ], verts[ p + 1 ] - verts[ q + 1 ], verts[ p + 2 ] - verts[ q + 2 ] );
				if ( l > 2 * tol ) {

					big = true;
					const m = Math.min( 40, Math.ceil( l / tol ) );
					for ( let s = 1; s < m; s ++ ) {

						const f = s / m;
						addPt( c, verts[ p ] + ( verts[ q ] - verts[ p ] ) * f, verts[ p + 1 ] + ( verts[ q + 1 ] - verts[ p + 1 ] ) * f, verts[ p + 2 ] + ( verts[ q + 2 ] - verts[ p + 2 ] ) * f );

					}

				}

			}

			if ( big && ( x1 - x0 + y1 - y0 + z1 - z0 ) < 40 * tol ) { // interior samples of a long triangle: centroid and edge-midpoint fan

				const cx = ( verts[ ia ] + verts[ ib ] + verts[ ic ] ) / 3, cy = ( verts[ ia + 1 ] + verts[ ib + 1 ] + verts[ ic + 1 ] ) / 3, cz = ( verts[ ia + 2 ] + verts[ ib + 2 ] + verts[ ic + 2 ] ) / 3;
				addPt( c, cx, cy, cz );

			}

		}

	}

	const nP = pc.length, size = nextPow2( Math.max( 16, nP * 2 ) ), mask = size - 1;
	const head = new Int32Array( size ).fill( - 1 ), next = new Int32Array( nP );
	const inv = 1 / tol;
	const hash = ( i, j, k ) => {

		let h = Math.imul( i, 0x9E3779B1 ) ^ Math.imul( j, 0x85EBCA6B ) ^ Math.imul( k, 0xC2B2AE35 );
		h ^= h >>> 15; h = Math.imul( h, 0x2C1B3C6D ); h ^= h >>> 12;
		return h & mask;

	};

	for ( let i = 0; i < nP; i ++ ) {

		const h = hash( Math.floor( px[ i * 3 ] * inv ), Math.floor( px[ i * 3 + 1 ] * inv ), Math.floor( px[ i * 3 + 2 ] * inv ) );
		next[ i ] = head[ h ];
		head[ h ] = i;

	}

	const tol2 = tol * tol, edgeSet = new Set();
	for ( let i = 0; i < nP; i ++ ) {

		const x = px[ i * 3 ], y = px[ i * 3 + 1 ], z = px[ i * 3 + 2 ], ci = pc[ i ];
		const ix = Math.floor( x * inv ), iy = Math.floor( y * inv ), iz = Math.floor( z * inv );
		for ( let dx = - 1; dx <= 1; dx ++ ) for ( let dy = - 1; dy <= 1; dy ++ ) for ( let dz = - 1; dz <= 1; dz ++ ) {

			for ( let j = head[ hash( ix + dx, iy + dy, iz + dz ) ]; j >= 0; j = next[ j ] ) {

				if ( pc[ j ] === ci || j <= i ) continue;
				const ex = px[ j * 3 ] - x, ey = px[ j * 3 + 1 ] - y, ez = px[ j * 3 + 2 ] - z;
				if ( ex * ex + ey * ey + ez * ez <= tol2 ) {

					const cj = pc[ j ];
					edgeSet.add( ci < cj ? ci * n + cj : cj * n + ci );
					const a = find( gp, ci ), b = find( gp, cj );
					if ( a !== b ) gp[ b ] = a;

				}

			}

		}

	}

	// Second pass: vertex samples can miss a fin root lying on the middle of a big face. For pairs of components in
	// different groups whose boxes overlap, test the vertices of each against the triangles of the other.
	const touching = ( a, b ) => {

		const lo = [ 0, 1, 2 ].map( k => Math.max( bb[ a * 6 + k ], bb[ b * 6 + k ] ) - tol ), hi = [ 0, 1, 2 ].map( k => Math.min( bb[ a * 6 + 3 + k ], bb[ b * 6 + 3 + k ] ) + tol );
		return vertsTouchTris( verts, tris, comp, a, b, lo, hi, tol ) || vertsTouchTris( verts, tris, comp, b, a, lo, hi, tol );

	};

	let budget = 4e7;
	for ( let a = 0; a < n; a ++ ) {

		for ( const b of ov[ a ] ) {

			if ( b < a || find( gp, a ) === find( gp, b ) ) continue;
			const work = ( comp.start[ a + 1 ] - comp.start[ a ] ) + ( comp.start[ b + 1 ] - comp.start[ b ] );
			if ( work > budget ) continue;
			budget -= Math.min( work, 2e6 );
			if ( touching( a, b ) ) {

				edgeSet.add( a * n + b );
				gp[ find( gp, b ) ] = find( gp, a );

			}

		}

	}

	const gid = new Int32Array( n ).fill( - 1 ), out = new Int32Array( n );
	let ng = 0;
	for ( let c = 0; c < n; c ++ ) {

		const r = find( gp, c );
		if ( gid[ r ] < 0 ) gid[ r ] = ng ++;
		out[ c ] = gid[ r ];

	}

	const edges = [ ...edgeSet ].map( k => [ Math.floor( k / n ), k % n ] );
	return { gid: out, edges };

}

function ptTriDist2( px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz ) { // squared distance, point to triangle (Ericson)

	const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
	const apx = px - ax, apy = py - ay, apz = pz - az;
	const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
	let qx, qy, qz;
	if ( d1 <= 0 && d2 <= 0 ) { qx = ax; qy = ay; qz = az; } else {

		const bpx = px - bx, bpy = py - by, bpz = pz - bz;
		const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
		if ( d3 >= 0 && d4 <= d3 ) { qx = bx; qy = by; qz = bz; } else {

			const vc = d1 * d4 - d3 * d2;
			if ( vc <= 0 && d1 >= 0 && d3 <= 0 ) { const v = d1 / ( d1 - d3 ); qx = ax + v * abx; qy = ay + v * aby; qz = az + v * abz; } else {

				const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
				const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
				if ( d6 >= 0 && d5 <= d6 ) { qx = cx; qy = cy; qz = cz; } else {

					const vb = d5 * d2 - d1 * d6;
					if ( vb <= 0 && d2 >= 0 && d6 <= 0 ) { const w = d2 / ( d2 - d6 ); qx = ax + w * acx; qy = ay + w * acy; qz = az + w * acz; } else {

						const va = d3 * d6 - d5 * d4;
						if ( va <= 0 && ( d4 - d3 ) >= 0 && ( d5 - d6 ) >= 0 ) {

							const w = ( d4 - d3 ) / ( ( d4 - d3 ) + ( d5 - d6 ) );
							qx = bx + w * ( cx - bx ); qy = by + w * ( cy - by ); qz = bz + w * ( cz - bz );

						} else {

							const den = 1 / ( va + vb + vc ), v = vb * den, w = vc * den;
							qx = ax + abx * v + acx * w; qy = ay + aby * v + acy * w; qz = az + abz * v + acz * w;

						}

					}

				}

			}

		}

	}

	const dx = px - qx, dy = py - qy, dz = pz - qz;
	return dx * dx + dy * dy + dz * dz;

}

/** Do any vertices of component a, inside the box lo..hi, lie within tol of a triangle of component b? */
function vertsTouchTris( verts, tris, comp, a, b, lo, hi, tol ) {

	const cell = Math.max( 1e-3, tol * 5 );
	const grid = new Map();
	const key = ( i, j, k ) => ( i * 73856093 ) ^ ( j * 19349663 ) ^ ( k * 83492791 );
	let placed = 0;
	for ( let k = comp.start[ b ]; k < comp.start[ b + 1 ]; k ++ ) {

		const t = comp.order[ k ] * 3;
		const i0 = tris[ t ] * 3, i1 = tris[ t + 1 ] * 3, i2 = tris[ t + 2 ] * 3;
		const mn = [ 0, 1, 2 ].map( q => Math.min( verts[ i0 + q ], verts[ i1 + q ], verts[ i2 + q ] ) - tol );
		const mx = [ 0, 1, 2 ].map( q => Math.max( verts[ i0 + q ], verts[ i1 + q ], verts[ i2 + q ] ) + tol );
		if ( mx[ 0 ] < lo[ 0 ] || mn[ 0 ] > hi[ 0 ] || mx[ 1 ] < lo[ 1 ] || mn[ 1 ] > hi[ 1 ] || mx[ 2 ] < lo[ 2 ] || mn[ 2 ] > hi[ 2 ] ) continue;
		const a0 = Math.floor( Math.max( mn[ 0 ], lo[ 0 ] ) / cell ), a1 = Math.floor( Math.min( mx[ 0 ], hi[ 0 ] ) / cell );
		const b0 = Math.floor( Math.max( mn[ 1 ], lo[ 1 ] ) / cell ), b1 = Math.floor( Math.min( mx[ 1 ], hi[ 1 ] ) / cell );
		const c0 = Math.floor( Math.max( mn[ 2 ], lo[ 2 ] ) / cell ), c1 = Math.floor( Math.min( mx[ 2 ], hi[ 2 ] ) / cell );
		if ( ( a1 - a0 + 1 ) * ( b1 - b0 + 1 ) * ( c1 - c0 + 1 ) > 4000 ) continue; // a huge flat face spanning the overlap: its edges are covered by the vertex pass
		for ( let i = a0; i <= a1; i ++ ) for ( let j = b0; j <= b1; j ++ ) for ( let q = c0; q <= c1; q ++ ) {

			const h = key( i, j, q );
			let l = grid.get( h );
			if ( ! l ) grid.set( h, l = [] );
			l.push( t ); placed ++;

		}

		if ( placed > 3e6 ) break;

	}

	if ( ! placed ) return false;
	const tol2 = tol * tol, seenV = new Set();
	for ( let k = comp.start[ a ]; k < comp.start[ a + 1 ]; k ++ ) {

		const t = comp.order[ k ] * 3;
		for ( let c = 0; c < 3; c ++ ) {

			const v = tris[ t + c ];
			if ( seenV.has( v ) ) continue;
			seenV.add( v );
			const x = verts[ v * 3 ], y = verts[ v * 3 + 1 ], z = verts[ v * 3 + 2 ];
			if ( x < lo[ 0 ] || x > hi[ 0 ] || y < lo[ 1 ] || y > hi[ 1 ] || z < lo[ 2 ] || z > hi[ 2 ] ) continue;
			const l = grid.get( key( Math.floor( x / cell ), Math.floor( y / cell ), Math.floor( z / cell ) ) );
			if ( ! l ) continue;
			for ( const tb of l ) {

				const i0 = tris[ tb ] * 3, i1 = tris[ tb + 1 ] * 3, i2 = tris[ tb + 2 ] * 3;
				if ( ptTriDist2( x, y, z, verts[ i0 ], verts[ i0 + 1 ], verts[ i0 + 2 ], verts[ i1 ], verts[ i1 + 1 ], verts[ i1 + 2 ], verts[ i2 ], verts[ i2 + 1 ], verts[ i2 + 2 ] ) <= tol2 ) return true;

			}

		}

	}

	return false;

}
