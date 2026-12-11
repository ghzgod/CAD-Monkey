// Per-part analysis: mass properties by the divergence theorem, principal axis, rotational symmetry, slice-wise
// radial profile (outer radius and inner bore), shoulders, open and closed ends, planarity, fin detection.
// Plain functions over typed arrays, metres. A "geom" is { pos: Float32Array xyz, idx: Uint32Array }.

/** Volume, area, centroids and inertia (unit density, about the centroid) of a closed triangle mesh. */
export function massProps( pos, idx ) {

	const nT = idx.length / 3;
	const ox = pos[ 0 ], oy = pos[ 1 ], oz = pos[ 2 ];
	let V = 0, A = 0, cx = 0, cy = 0, cz = 0, ax = 0, ay = 0, az = 0;
	const C = new Float64Array( 6 ); // xx yy zz xy xz yz second moments about the reference point
	for ( let t = 0; t < nT; t ++ ) {

		const i = idx[ t * 3 ] * 3, j = idx[ t * 3 + 1 ] * 3, k = idx[ t * 3 + 2 ] * 3;
		const a0 = pos[ i ] - ox, a1 = pos[ i + 1 ] - oy, a2 = pos[ i + 2 ] - oz;
		const b0 = pos[ j ] - ox, b1 = pos[ j + 1 ] - oy, b2 = pos[ j + 2 ] - oz;
		const c0 = pos[ k ] - ox, c1 = pos[ k + 1 ] - oy, c2 = pos[ k + 2 ] - oz;
		const v = ( a0 * ( b1 * c2 - b2 * c1 ) - a1 * ( b0 * c2 - b2 * c0 ) + a2 * ( b0 * c1 - b1 * c0 ) ) / 6;
		V += v;
		const sx = a0 + b0 + c0, sy = a1 + b1 + c1, sz = a2 + b2 + c2;
		cx += v * sx / 4; cy += v * sy / 4; cz += v * sz / 4;
		C[ 0 ] += v / 20 * ( a0 * a0 + b0 * b0 + c0 * c0 + sx * sx );
		C[ 1 ] += v / 20 * ( a1 * a1 + b1 * b1 + c1 * c1 + sy * sy );
		C[ 2 ] += v / 20 * ( a2 * a2 + b2 * b2 + c2 * c2 + sz * sz );
		C[ 3 ] += v / 20 * ( a0 * a1 + b0 * b1 + c0 * c1 + sx * sy );
		C[ 4 ] += v / 20 * ( a0 * a2 + b0 * b2 + c0 * c2 + sx * sz );
		C[ 5 ] += v / 20 * ( a1 * a2 + b1 * b2 + c1 * c2 + sy * sz );
		const ux = b0 - a0, uy = b1 - a1, uz = b2 - a2, wx = c0 - a0, wy = c1 - a1, wz = c2 - a2;
		const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
		const ar = 0.5 * Math.sqrt( nx * nx + ny * ny + nz * nz );
		A += ar; ax += ar * sx / 3; ay += ar * sy / 3; az += ar * sz / 3;

	}

	let sign = 1;
	if ( V < 0 ) { // inverted winding: everything flips sign
		sign = - 1;
		V = - V; cx = - cx; cy = - cy; cz = - cz;
		for ( let q = 0; q < 6; q ++ ) C[ q ] = - C[ q ];
	}

	const inv = V > 1e-30 ? 1 / V : 0;
	const mx = cx * inv, my = cy * inv, mz = cz * inv;
	// covariance about the centroid
	const xx = C[ 0 ] - V * mx * mx, yy = C[ 1 ] - V * my * my, zz = C[ 2 ] - V * mz * mz;
	const xy = C[ 3 ] - V * mx * my, xz = C[ 4 ] - V * mx * mz, yz = C[ 5 ] - V * my * mz;
	const tr = xx + yy + zz;
	return {
		volume: V, area: A, flipped: sign < 0,
		centroid: [ ox + mx, oy + my, oz + mz ],
		areaCentroid: A > 0 ? [ ox + ax / A, oy + ay / A, oz + az / A ] : [ ox, oy, oz ],
		inertia: [ tr - xx, tr - yy, tr - zz, - xy, - xz, - yz ] // Ixx Iyy Izz Ixy Ixz Iyz (tensor entries), unit density
	};

}

/** Jacobi eigen-decomposition of a symmetric 3x3 given as [xx, yy, zz, xy, xz, yz]. Returns sorted ascending. */
export function eigenSym3( s ) {

	const a = [ [ s[ 0 ], s[ 3 ], s[ 4 ] ], [ s[ 3 ], s[ 1 ], s[ 5 ] ], [ s[ 4 ], s[ 5 ], s[ 2 ] ] ];
	const v = [ [ 1, 0, 0 ], [ 0, 1, 0 ], [ 0, 0, 1 ] ];
	for ( let sweep = 0; sweep < 50; sweep ++ ) {

		const off = Math.abs( a[ 0 ][ 1 ] ) + Math.abs( a[ 0 ][ 2 ] ) + Math.abs( a[ 1 ][ 2 ] );
		if ( off < 1e-30 || off < 1e-14 * ( Math.abs( a[ 0 ][ 0 ] ) + Math.abs( a[ 1 ][ 1 ] ) + Math.abs( a[ 2 ][ 2 ] ) ) ) break;
		for ( const [ p, q ] of [ [ 0, 1 ], [ 0, 2 ], [ 1, 2 ] ] ) {

			if ( Math.abs( a[ p ][ q ] ) < 1e-300 ) continue;
			const th = ( a[ q ][ q ] - a[ p ][ p ] ) / ( 2 * a[ p ][ q ] );
			const t = Math.sign( th || 1 ) / ( Math.abs( th ) + Math.sqrt( th * th + 1 ) );
			const c = 1 / Math.sqrt( t * t + 1 ), sn = t * c;
			for ( let k = 0; k < 3; k ++ ) {

				const akp = a[ k ][ p ], akq = a[ k ][ q ];
				a[ k ][ p ] = c * akp - sn * akq; a[ k ][ q ] = sn * akp + c * akq;

			}

			for ( let k = 0; k < 3; k ++ ) {

				const apk = a[ p ][ k ], aqk = a[ q ][ k ];
				a[ p ][ k ] = c * apk - sn * aqk; a[ q ][ k ] = sn * apk + c * aqk;

			}

			for ( let k = 0; k < 3; k ++ ) {

				const vkp = v[ k ][ p ], vkq = v[ k ][ q ];
				v[ k ][ p ] = c * vkp - sn * vkq; v[ k ][ q ] = sn * vkp + c * vkq;

			}

		}

	}

	const idx = [ 0, 1, 2 ].sort( ( i, j ) => a[ i ][ i ] - a[ j ][ j ] );
	return { values: idx.map( i => a[ i ][ i ] ), vectors: idx.map( i => [ v[ 0 ][ i ], v[ 1 ][ i ], v[ 2 ][ i ] ] ) };

}

const cross = ( a, b ) => [ a[ 1 ] * b[ 2 ] - a[ 2 ] * b[ 1 ], a[ 2 ] * b[ 0 ] - a[ 0 ] * b[ 2 ], a[ 0 ] * b[ 1 ] - a[ 1 ] * b[ 0 ] ];
const norm = a => { const l = Math.hypot( a[ 0 ], a[ 1 ], a[ 2 ] ) || 1; return [ a[ 0 ] / l, a[ 1 ] / l, a[ 2 ] / l ]; };

/** Area-weighted covariance of triangle centroids (the shape's spread, not its mass). */
function surfaceCovariance( pos, idx, c ) {

	const nT = idx.length / 3, s = new Float64Array( 6 );
	let W = 0;
	for ( let t = 0; t < nT; t ++ ) {

		const i = idx[ t * 3 ] * 3, j = idx[ t * 3 + 1 ] * 3, k = idx[ t * 3 + 2 ] * 3;
		const ux = pos[ j ] - pos[ i ], uy = pos[ j + 1 ] - pos[ i + 1 ], uz = pos[ j + 2 ] - pos[ i + 2 ];
		const wx = pos[ k ] - pos[ i ], wy = pos[ k + 1 ] - pos[ i + 1 ], wz = pos[ k + 2 ] - pos[ i + 2 ];
		const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
		const ar = 0.5 * Math.sqrt( nx * nx + ny * ny + nz * nz );
		const x = ( pos[ i ] + pos[ j ] + pos[ k ] ) / 3 - c[ 0 ], y = ( pos[ i + 1 ] + pos[ j + 1 ] + pos[ k + 1 ] ) / 3 - c[ 1 ], z = ( pos[ i + 2 ] + pos[ j + 2 ] + pos[ k + 2 ] ) / 3 - c[ 2 ];
		W += ar;
		s[ 0 ] += ar * x * x; s[ 1 ] += ar * y * y; s[ 2 ] += ar * z * z; s[ 3 ] += ar * x * y; s[ 4 ] += ar * x * z; s[ 5 ] += ar * y * z;

	}

	return Array.from( s, v => v / ( W || 1 ) );

}

/**
 * Choose the part frame. Axisymmetric parts (two equal principal moments) get the odd axis; others get the
 * direction of largest spread. Returns rows ex, ey (axis), ez of a right-handed rotation and the symmetry error.
 */
export function chooseFrame( mp, pos, idx ) {

	const e = eigenSym3( mp.inertia );
	let best = 0, bestErr = Infinity;
	for ( let i = 0; i < 3; i ++ ) {

		const j = ( i + 1 ) % 3, k = ( i + 2 ) % 3;
		const err = Math.abs( e.values[ j ] - e.values[ k ] ) / ( e.values[ j ] + e.values[ k ] + 1e-300 );
		if ( err < bestErr ) { bestErr = err; best = i; }

	}

	let ey = e.vectors[ best ], ex, ez;
	let spread = null;
	if ( bestErr > 0.08 ) { // not a body of revolution: longest spread of the surface

		spread = eigenSym3( surfaceCovariance( pos, idx, mp.centroid ) );
		ey = spread.vectors[ 2 ];
		ex = spread.vectors[ 1 ];

	} else ex = e.vectors[ ( best + 1 ) % 3 ];
	ey = norm( ey );
	ex = norm( ex.map( ( v, i ) => v - ey[ i ] * ( ex[ 0 ] * ey[ 0 ] + ex[ 1 ] * ey[ 1 ] + ex[ 2 ] * ey[ 2 ] ) ) );
	ez = cross( ex, ey );
	return { ex, ey, ez, symErr: bestErr, eigen: e, spread };

}

/**
 * Slice-wise radial profile about the local Y axis. For each bin along y: outer radius (max over every sample),
 * inner bore radius (max over inward-facing samples), and the max radius per angular sector (for symmetry and fins).
 * pos is already in the part frame (axis = +Y, y >= 0).
 */
export function radialProfile( pos, idx, L, { step = 0.5e-3, nSec = 60, maxBins = 6000 } = {} ) {

	const nb = Math.max( 1, Math.min( maxBins, Math.floor( L / step ) + 1 ) ), dy = nb >= maxBins ? L / nb : step; // bins of exactly `step`; the last one may be partial
	const rOut = new Float32Array( nb ), rIn = new Float32Array( nb ), secIn = new Float32Array( nb * nSec ), sec = new Float32Array( nb * nSec ), area = new Float32Array( nb ), flat = new Float32Array( nb );
	const secScale = nSec / ( 2 * Math.PI );
	const px = new Float64Array( 3 ), py = new Float64Array( 3 ), pz = new Float64Array( 3 );
	const nT = idx.length / 3;
	const put = ( b, x, z, inward, rOver ) => {

		const r = rOver > 0 ? rOver : Math.sqrt( x * x + z * z ); // interpolated edge points take the lerped radius, not the chord's
		if ( r > rOut[ b ] ) rOut[ b ] = r;
		
		let s = Math.floor( ( Math.atan2( z, x ) + Math.PI ) * secScale );
		if ( s >= nSec ) s = nSec - 1;
		const o = b * nSec + s;
		if ( r > sec[ o ] ) sec[ o ] = r;
		if ( inward && r > secIn[ o ] ) secIn[ o ] = r; // the bore per sector is its largest inward-facing radius

	};

	for ( let t = 0; t < nT; t ++ ) {

		for ( let c = 0; c < 3; c ++ ) {

			const i = idx[ t * 3 + c ] * 3;
			px[ c ] = pos[ i ]; py[ c ] = pos[ i + 1 ]; pz[ c ] = pos[ i + 2 ];

		}

		const ux = px[ 1 ] - px[ 0 ], uy = py[ 1 ] - py[ 0 ], uz = pz[ 1 ] - pz[ 0 ];
		const wx = px[ 2 ] - px[ 0 ], wy = py[ 2 ] - py[ 0 ], wz = pz[ 2 ] - pz[ 0 ];
		const nx = uy * wz - uz * wy, nz = ux * wy - uy * wx, nl = Math.hypot( nx, uz * wx - ux * wz, nz ) || 1;
		const cxm = ( px[ 0 ] + px[ 1 ] + px[ 2 ] ) / 3, czm = ( pz[ 0 ] + pz[ 1 ] + pz[ 2 ] ) / 3, rc = Math.hypot( cxm, czm );
		const nr = rc > 1e-9 ? ( nx * cxm + nz * czm ) / ( nl * rc ) : 0;
		const inward = nr < - 0.5;
		if ( Math.abs( uz * wx - ux * wz ) / nl > 0.95 ) { // axial face: a disc or an end rim

			const bf = Math.min( nb - 1, Math.max( 0, Math.floor( ( py[ 0 ] + py[ 1 ] + py[ 2 ] ) / 3 / dy ) ) );
			flat[ bf ] += nl * 0.5;

		}

		if ( rc > 0 ) { // area bookkeeping for the radial-normal wall (used for the body radius of fused rockets)

			const b = Math.min( nb - 1, Math.max( 0, Math.floor( ( py[ 0 ] + py[ 1 ] + py[ 2 ] ) / 3 / dy ) ) );
			area[ b ] += nl * 0.5;

		}

		for ( let e = 0; e < 3; e ++ ) {

			const f = ( e + 1 ) % 3;
			const y0 = py[ e ], y1 = py[ f ];
			let b0 = Math.min( nb - 1, Math.max( 0, Math.floor( y0 / dy ) ) ), b1 = Math.min( nb - 1, Math.max( 0, Math.floor( y1 / dy ) ) );
			put( b0, px[ e ], pz[ e ], inward );
			if ( b0 === b1 ) continue;
			put( b1, px[ f ], pz[ f ], inward );
			if ( b0 > b1 ) { const q = b0; b0 = b1; b1 = q; }
			for ( let b = b0 + 1; b < b1; b ++ ) {

				const u = ( ( b + 0.5 ) * dy - y0 ) / ( y1 - y0 );
				put( b, px[ e ] + ( px[ f ] - px[ e ] ) * u, pz[ e ] + ( pz[ f ] - pz[ e ] ) * u, inward, Math.hypot( px[ e ], pz[ e ] ) * ( 1 - u ) + Math.hypot( px[ f ], pz[ f ] ) * u );

			}

		}

	}

	const iv = [];
	for ( let b = 0; b < nb; b ++ ) { // bore: median over sectors, so fin roots buried in the wall and inner ribs do not move it

		iv.length = 0;
		for ( let q = 0; q < nSec; q ++ ) if ( secIn[ b * nSec + q ] > 0 ) iv.push( secIn[ b * nSec + q ] );
		rIn[ b ] = iv.length >= 3 ? median( iv ) : iv.length ? Math.max( ...iv ) : 0;

	}

	const rMed = new Float32Array( nb );
	const vals = [];
	for ( let b = 0; b < nb; b ++ ) {

		vals.length = 0;
		for ( let q = 0; q < nSec; q ++ ) if ( sec[ b * nSec + q ] > 0 ) vals.push( sec[ b * nSec + q ] );
		rMed[ b ] = vals.length >= nSec * 0.4 ? median( vals ) : rOut[ b ]; // robust to lugs, rails and fins

	}

	return { nb, dy, nSec, rOut, rMed, rIn, sec, area, flat };

}

function median( a ) {

	if ( ! a.length ) return 0;
	const s = Array.from( a ).sort( ( p, q ) => p - q );
	return s[ s.length >> 1 ];

}

/**
 * Offset of the true axis from the frame origin: per bin, fit r(theta) = R + a cos + b sin to the sector maxima with
 * trimming (lugs, fins and pockets are rejected), then take the median over bins.
 */
export function centreOffset( prof ) {

	const { nb, nSec, sec, rOut } = prof;
	let rMax = 0;
	for ( let b = 0; b < nb; b ++ ) rMax = Math.max( rMax, rOut[ b ] );
	const A = [], B = [];
	const cs = new Float64Array( nSec ), sn = new Float64Array( nSec );
	for ( let q = 0; q < nSec; q ++ ) { const th = ( q + 0.5 ) / nSec * 2 * Math.PI - Math.PI; cs[ q ] = Math.cos( th ); sn[ q ] = Math.sin( th ); }
	const step = Math.max( 1, Math.floor( nb / 200 ) );
	for ( let b = 0; b < nb; b += step ) {

		if ( rOut[ b ] < 0.3 * rMax ) continue;
		const use = [];
		for ( let q = 0; q < nSec; q ++ ) if ( sec[ b * nSec + q ] > 0 ) use.push( q );
		if ( use.length < nSec * 0.6 ) continue;
		let keep = use, R = 0, a = 0, c2 = 0;
		for ( let it = 0; it < 6; it ++ ) {

			// normal equations for [R a b]
			const m = [ [ 0, 0, 0 ], [ 0, 0, 0 ], [ 0, 0, 0 ] ], v = [ 0, 0, 0 ];
			for ( const q of keep ) {

				const r = sec[ b * nSec + q ], row = [ 1, cs[ q ], sn[ q ] ];
				for ( let i = 0; i < 3; i ++ ) { v[ i ] += row[ i ] * r; for ( let j = 0; j < 3; j ++ ) m[ i ][ j ] += row[ i ] * row[ j ]; }

			}

			const det = m[ 0 ][ 0 ] * ( m[ 1 ][ 1 ] * m[ 2 ][ 2 ] - m[ 1 ][ 2 ] * m[ 2 ][ 1 ] ) - m[ 0 ][ 1 ] * ( m[ 1 ][ 0 ] * m[ 2 ][ 2 ] - m[ 1 ][ 2 ] * m[ 2 ][ 0 ] ) + m[ 0 ][ 2 ] * ( m[ 1 ][ 0 ] * m[ 2 ][ 1 ] - m[ 1 ][ 1 ] * m[ 2 ][ 0 ] );
			if ( Math.abs( det ) < 1e-30 ) break;
			const inv = ( i, j ) => {

				const r1 = ( i + 1 ) % 3, r2 = ( i + 2 ) % 3, c1 = ( j + 1 ) % 3, c2_ = ( j + 2 ) % 3;
				return ( m[ r1 ][ c1 ] * m[ r2 ][ c2_ ] - m[ r1 ][ c2_ ] * m[ r2 ][ c1 ] ) / det;

			};

			R = inv( 0, 0 ) * v[ 0 ] + inv( 1, 0 ) * v[ 1 ] + inv( 2, 0 ) * v[ 2 ];
			a = inv( 0, 1 ) * v[ 0 ] + inv( 1, 1 ) * v[ 1 ] + inv( 2, 1 ) * v[ 2 ];
			c2 = inv( 0, 2 ) * v[ 0 ] + inv( 1, 2 ) * v[ 1 ] + inv( 2, 2 ) * v[ 2 ];
			const res = use.map( q => Math.abs( sec[ b * nSec + q ] - ( R + a * cs[ q ] + c2 * sn[ q ] ) ) );
			const srt = res.slice().sort( ( p, q ) => p - q );
			const lim = Math.max( 0.15e-3, 2.5 * srt[ srt.length >> 1 ] );
			keep = use.filter( ( q, i ) => res[ i ] <= lim );
			if ( keep.length < 8 ) break;

		}

		A.push( a ); B.push( c2 );

	}

	if ( ! A.length ) return [ 0, 0 ];
	return [ median( A ), median( B ) ];

}

/**
 * Symmetry of the sector map. Returns the worst relative deviation of each bin's sectors from the bin median, and
 * the smallest n in 2..12 such that rotating by 360/n reproduces the map (n-fold), or 0.
 */
export function sectorSymmetry( prof ) {

	const { nb, nSec, sec, rOut } = prof;
	let devSum = 0, cnt = 0;
	for ( let b = 0; b < nb; b ++ ) {

		if ( rOut[ b ] < 1e-4 ) continue;
		let mx = 0;
		const vals = [];
		for ( let s = 0; s < nSec; s ++ ) {

			const v = sec[ b * nSec + s ];
			if ( v > 0 ) vals.push( v );

		}

		if ( vals.length < nSec * 0.5 ) continue; // too sparse to judge
		const m = median( vals );
		for ( const v of vals ) mx = Math.max( mx, Math.abs( v - m ) );
		devSum += mx / rOut[ b ]; cnt ++;

	}

	const dev = cnt ? devSum / cnt : 1;
	let fold = 0;
	for ( const n of [ 2, 3, 4, 5, 6, 10, 12 ] ) {

		if ( nSec % n ) continue;
		const sh = nSec / n;
		let err = 0, c2 = 0;
		for ( let b = 0; b < nb; b ++ ) {

			if ( rOut[ b ] < 1e-4 ) continue;
			for ( let s = 0; s < nSec; s ++ ) {

				const a = sec[ b * nSec + s ], c = sec[ b * nSec + ( s + sh ) % nSec ];
				err += Math.abs( a - c ) / rOut[ b ]; c2 ++;

			}

		}

		if ( c2 && err / c2 < 0.03 ) fold = n; // the largest n that passes is the true order of the symmetry

	}

	return { dev, fold };

}

/**
 * Shoulders and ends from a radial profile. Steps are changes of outer radius above `stepMin` between neighbouring
 * bins; the tip region of a closed taper is not a step.
 */
export function profileFeatures( prof, L ) {

	const { nb, dy, rMed: rOut, rIn } = prof;
	let rMax = 0;
	for ( let b = 0; b < nb; b ++ ) rMax = Math.max( rMax, rOut[ b ] );
	const end = Math.max( 1, Math.min( nb >> 2, Math.round( 1.5e-3 / dy ) ) );
	const avg = ( a, from, to ) => { let s = 0; for ( let b = from; b < to; b ++ ) s += a[ b ]; return s / Math.max( 1, to - from ); };
	const has = ( from, to ) => { let c = 0; for ( let b = from; b < to; b ++ ) if ( rIn[ b ] > 0 ) c ++; return c / ( to - from ); };
	const bottom = { rOut: avg( rOut, 0, end ), rIn: avg( rIn, 0, end ), open: has( 0, end ) > 0.5 };
	const top = { rOut: avg( rOut, nb - end, nb ), rIn: avg( rIn, nb - end, nb ), open: has( nb - end, nb ) > 0.5 };
	const stepMin = Math.max( 0.3e-3, 0.012 * rMax );
	const steps = [];
	for ( let b = 1; b < nb; b ++ ) {

		const d = rOut[ b ] - rOut[ b - 1 ];
		if ( Math.abs( d ) > stepMin && Math.min( rOut[ b ], rOut[ b - 1 ] ) > 0.25 * rMax ) steps.push( { y: b * dy, from: rOut[ b - 1 ], to: rOut[ b ] } );

	}

	// bore: median inner radius over bins that have an inner wall
	const ins = [];
	for ( let b = 0; b < nb; b ++ ) if ( rIn[ b ] > 0 ) ins.push( rIn[ b ] );
	const boreFrac = ins.length / nb;
	const bore = median( ins );
	// body radius: median outer radius over the middle half of occupied bins
	const outs = [];
	for ( let b = 0; b < nb; b ++ ) if ( rOut[ b ] > 0 ) outs.push( rOut[ b ] );
	return { rMax, bottom, top, steps, boreFrac, bore, rMed: median( outs ), nb, dy, L };

}

/**
 * Fused body: body radius per bin is the median over sectors of the per-sector max radius (fins occupy a minority of
 * sectors). Material above body radius + tolerance, grouped by angle, are fins. Returns fin planform per fin.
 */
export function detectFins( prof, pos, idx, L ) {

	const { nb, dy, nSec, sec } = prof;
	const body = new Float32Array( nb );
	for ( let b = 0; b < nb; b ++ ) {

		const vals = [];
		for ( let s = 0; s < nSec; s ++ ) if ( sec[ b * nSec + s ] > 0 ) vals.push( sec[ b * nSec + s ] );
		body[ b ] = median( vals );

	}

	let rMax = 0;
	for ( let b = 0; b < nb; b ++ ) rMax = Math.max( rMax, body[ b ] );
	const tolR = Math.max( 0.6e-3, 0.03 * rMax );
	// angular histogram of excess material by vertex
	const nA = 180, hist = new Float64Array( nA ), nV = pos.length / 3;
	const exVerts = [];
	for ( let v = 0; v < nV; v ++ ) {

		const x = pos[ v * 3 ], y = pos[ v * 3 + 1 ], z = pos[ v * 3 + 2 ];
		const b = Math.min( nb - 1, Math.max( 0, Math.floor( y / dy ) ) );
		const r = Math.hypot( x, z );
		if ( r > body[ b ] + tolR ) {

			const a = Math.atan2( z, x );
			hist[ Math.min( nA - 1, Math.floor( ( a + Math.PI ) / ( 2 * Math.PI ) * nA ) ) ] += 1;
			exVerts.push( v );

		}

	}

	if ( exVerts.length < 6 ) return { fins: [], body, rMax };
	// cluster the histogram into angular peaks (circular), fins are thin: each peak is a few bins wide
	const total = hist.reduce( ( a, b ) => a + b, 0 );
	const thr = total / nA * 0.25;
	const act = Array.from( hist, h => h > thr );
	let startI = act.findIndex( a => ! a );
	if ( startI < 0 ) return { fins: [], body, rMax };
	const clusters = [];
	let cur = null;
	for ( let k = 1; k <= nA; k ++ ) {

		const i = ( startI + k ) % nA;
		if ( act[ i ] ) {

			if ( ! cur ) cur = { bins: [] };
			cur.bins.push( i );

		} else if ( cur ) {

			clusters.push( cur ); cur = null;

		}

	}

	if ( cur ) clusters.push( cur );
	const fins = clusters.map( c => {

		let sx = 0, sw = 0;
		for ( const i of c.bins ) { sx += Math.cos( ( i + 0.5 ) / nA * 2 * Math.PI - Math.PI ) * hist[ i ]; sw += Math.sin( ( i + 0.5 ) / nA * 2 * Math.PI - Math.PI ) * hist[ i ]; }
		return { angle: Math.atan2( sw, sx ), bins: c.bins };

	} );
	// cheap rejection before the per-fin pass: 2 to 8 clusters, evenly spaced
	if ( fins.length < 2 || fins.length > 8 ) return { fins: [], body, rMax, tolR };
	{

		const ang = fins.map( f => f.angle ).sort( ( p, q ) => p - q ), n = ang.length;
		for ( let i = 0; i < n; i ++ ) if ( Math.abs( ( ang[ ( i + 1 ) % n ] - ang[ i ] + 2 * Math.PI ) % ( 2 * Math.PI ) - 2 * Math.PI / n ) > 0.3 * 2 * Math.PI / n ) return { fins: [], body, rMax, tolR };

	}

	// planform of each fin: vertices beyond the body near the fin plane, plus the points where edges cross the body
	// surface (the root of a fin that is fused into the wall has no vertices of its own on the surface)
	const out = [];
	const thrAt = y => body[ Math.min( nb - 1, Math.max( 0, Math.floor( y / dy ) ) ) ] + tolR * 0.2;
	const tIdx = idx.length / 3;
	for ( const f of fins ) {

		const ca = Math.cos( f.angle ), sa = Math.sin( f.angle );
		const lim = Math.max( 6e-3, 0.5 * rMax );
		const pts = []; // [y, radial]
		let tmin = Infinity, tmax = - Infinity;
		const info = v => {

			const x = pos[ v * 3 ], y = pos[ v * 3 + 1 ], z = pos[ v * 3 + 2 ];
			return { x, y, z, rad: x * ca + z * sa, tan: - x * sa + z * ca, h: Math.hypot( x, z ), thr: thrAt( y ) };

		};

		for ( let t = 0; t < tIdx; t ++ ) {

			const q = [ info( idx[ t * 3 ] ), info( idx[ t * 3 + 1 ] ), info( idx[ t * 3 + 2 ] ) ];
			for ( let e = 0; e < 3; e ++ ) {

				const p0 = q[ e ], p1 = q[ ( e + 1 ) % 3 ];
				const in0 = p0.h > p0.thr && p0.rad > 0 && Math.abs( p0.tan ) < lim;
				if ( in0 ) { pts.push( [ p0.y, p0.rad ] ); if ( p0.h > p0.thr + 2e-3 ) { tmin = Math.min( tmin, p0.tan ); tmax = Math.max( tmax, p0.tan ); } }
				const o0 = p0.h > p0.thr, o1 = p1.h > p1.thr;
				if ( o0 !== o1 ) { // crossing of the body surface

					const u = ( ( o0 ? p0.h - p0.thr : p0.thr - p0.h ) ) / Math.abs( ( p0.h - p0.thr ) - ( p1.h - p1.thr ) );
					const cy = p0.y + ( p1.y - p0.y ) * u, cx = p0.x + ( p1.x - p0.x ) * u, cz = p0.z + ( p1.z - p0.z ) * u;
					const rad = cx * ca + cz * sa, tan = - cx * sa + cz * ca;
					if ( rad > 0 && Math.abs( tan ) < lim ) pts.push( [ cy, rad ] );

				}

			}

		}

		if ( pts.length < 3 ) continue;
		out.push( { angle: f.angle, pts, thickness: Math.max( 0, tmax - tmin ) } );

	}

	return { fins: out, body, rMax, tolR };

}

function hull2( pts ) { // monotone chain, counter-clockwise

	const p = pts.slice().sort( ( a, b ) => a[ 0 ] - b[ 0 ] || a[ 1 ] - b[ 1 ] );
	const cr = ( o, a, b ) => ( a[ 0 ] - o[ 0 ] ) * ( b[ 1 ] - o[ 1 ] ) - ( a[ 1 ] - o[ 1 ] ) * ( b[ 0 ] - o[ 0 ] );
	const lo = [];
	for ( const q of p ) { while ( lo.length >= 2 && cr( lo[ lo.length - 2 ], lo[ lo.length - 1 ], q ) <= 0 ) lo.pop(); lo.push( q ); }
	const up = [];
	for ( let i = p.length - 1; i >= 0; i -- ) { const q = p[ i ]; while ( up.length >= 2 && cr( up[ up.length - 2 ], up[ up.length - 1 ], q ) <= 0 ) up.pop(); up.push( q ); }
	lo.pop(); up.pop();
	return lo.concat( up );

}

/** Extent of a convex polygon along coordinate 0 on the line coordinate 1 = c. */
function hullChord( hull, c ) {

	let lo = Infinity, hi = - Infinity;
	for ( let i = 0; i < hull.length; i ++ ) {

		const a = hull[ i ], b = hull[ ( i + 1 ) % hull.length ];
		if ( ( a[ 1 ] - c ) * ( b[ 1 ] - c ) > 0 ) continue;
		const d = b[ 1 ] - a[ 1 ];
		const y = Math.abs( d ) < 1e-15 ? Math.min( a[ 0 ], b[ 0 ] ) : a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * ( c - a[ 1 ] ) / d;
		lo = Math.min( lo, y, Math.abs( d ) < 1e-15 ? Math.max( a[ 0 ], b[ 0 ] ) : y ); hi = Math.max( hi, y, Math.abs( d ) < 1e-15 ? Math.max( a[ 0 ], b[ 0 ] ) : y );

	}

	return [ lo, hi ];

}

/**
 * Fit a trapezoid to fin points [y, radial] on a body of radius rb. The leading and trailing edges are regressed over
 * the free span (the root may be hidden in the wall) and evaluated at the root and at the tip. "Leading" is toward +Y
 * (the nose); sweep is the leading-edge offset of the tip toward the tail.
 */
export function fitTrapezoid( pts, bodyRadius ) {

	if ( pts.length < 3 ) return null;
	let rTip = - Infinity, rLo = Infinity;
	for ( const p of pts ) { rTip = Math.max( rTip, p[ 1 ] ); rLo = Math.min( rLo, p[ 1 ] ); }
	const span = rTip - bodyRadius;
	if ( span <= 0 ) return null;
	const hull = hull2( pts );
	const K = 24, rs = [], le = [], te = [];
	const r0 = Math.max( rLo, bodyRadius ) + 0.04 * span, r1 = rTip - 0.04 * span;
	for ( let k = 0; k < K; k ++ ) {

		const r = r0 + ( r1 - r0 ) * k / ( K - 1 ), [ lo, hi ] = hullChord( hull, r );
		if ( isFinite( lo ) ) { rs.push( r ); te.push( lo ); le.push( hi ); }

	}

	if ( rs.length < 3 ) return null;
	const line = ys => {

		const n = rs.length;
		let sx = 0, sy = 0, sxx = 0, sxy = 0;
		for ( let i = 0; i < n; i ++ ) { sx += rs[ i ]; sy += ys[ i ]; sxx += rs[ i ] * rs[ i ]; sxy += rs[ i ] * ys[ i ]; }
		const den = n * sxx - sx * sx, m = den ? ( n * sxy - sx * sy ) / den : 0;
		return r => ( sy - m * sx ) / n + m * r;

	};

	const L = line( le ), T = line( te );
	const yRootLE = L( bodyRadius ), yRootTE = T( bodyRadius ), yTipLE = L( rTip ), yTipTE = T( rTip );
	return { rootChord: yRootLE - yRootTE, tipChord: yTipLE - yTipTE, span, sweep: yRootLE - yTipLE, yRootLE, yRootTE, yTipLE, yTipTE };

}

/**
 * Re-express a flat plate in a fin frame: x = span away from the root edge, y along the root edge (swept back toward
 * -y), z = thickness, origin at the aft end of the root on the mid-plane. Updates the analysis in place.
 */
export function refitFin( a ) {

	const pos = a.pos, nV = pos.length / 3;
	const stride = Math.max( 1, Math.floor( nV / 4000 ) ), pts = [];
	for ( let v = 0; v < nV; v += stride ) pts.push( [ pos[ v * 3 ], pos[ v * 3 + 1 ] ] );
	const hull = hull2( pts );
	const n = hull.length;
	if ( n < 3 ) return a;
	const edges = hull.map( ( p, i ) => { const q = hull[ ( i + 1 ) % n ]; const dx = q[ 0 ] - p[ 0 ], dy = q[ 1 ] - p[ 1 ]; return { i, len: Math.hypot( dx, dy ), ang: Math.atan2( dy, dx ) }; } );
	let best = null;
	for ( let i = 0; i < n; i ++ ) for ( let j = i + 1; j < n; j ++ ) {

		let d = Math.abs( edges[ i ].ang - edges[ j ].ang ) % Math.PI;
		d = Math.min( d, Math.PI - d );
		if ( d < 0.05 ) {

			const sc = edges[ i ].len + edges[ j ].len;
			if ( ! best || sc > best.sc ) best = { sc, root: edges[ i ].len >= edges[ j ].len ? edges[ i ] : edges[ j ] };

		}

	}

	const root = best ? best.root : edges.reduce( ( p, q ) => q.len > p.len ? q : p );
	let dvec = [ Math.cos( root.ang ), Math.sin( root.ang ) ];
	const o = hull[ root.i ];
	let nvec = [ - dvec[ 1 ], dvec[ 0 ] ];
	// inward normal: toward the polygon centroid
	let cx = 0, cy = 0;
	for ( const p of hull ) { cx += p[ 0 ] / n; cy += p[ 1 ] / n; }
	if ( ( cx - o[ 0 ] ) * nvec[ 0 ] + ( cy - o[ 1 ] ) * nvec[ 1 ] < 0 ) nvec = [ - nvec[ 0 ], - nvec[ 1 ] ];
	// orient d so that the tip is swept toward -y
	const along = p => ( p[ 0 ] - o[ 0 ] ) * dvec[ 0 ] + ( p[ 1 ] - o[ 1 ] ) * dvec[ 1 ], out = p => ( p[ 0 ] - o[ 0 ] ) * nvec[ 0 ] + ( p[ 1 ] - o[ 1 ] ) * nvec[ 1 ];
	let spanMax = 0;
	for ( const p of hull ) spanMax = Math.max( spanMax, out( p ) );
	let tipSum = 0, tipN = 0, rootLo = Infinity, rootHi = - Infinity;
	for ( const p of hull ) { if ( out( p ) > 0.9 * spanMax ) { tipSum += along( p ); tipN ++; } if ( out( p ) < 0.02 * spanMax ) { rootLo = Math.min( rootLo, along( p ) ); rootHi = Math.max( rootHi, along( p ) ); } }
	if ( tipSum / tipN > ( rootLo + rootHi ) / 2 ) dvec = [ - dvec[ 0 ], - dvec[ 1 ] ];
	const aln = p => ( p[ 0 ] - o[ 0 ] ) * dvec[ 0 ] + ( p[ 1 ] - o[ 1 ] ) * dvec[ 1 ];
	let yLo = Infinity, zLo = Infinity, zHi = - Infinity;
	for ( const p of hull ) if ( out( p ) < 0.02 * spanMax ) yLo = Math.min( yLo, aln( p ) );
	for ( let v = 0; v < nV; v ++ ) { zLo = Math.min( zLo, pos[ v * 3 + 2 ] ); zHi = Math.max( zHi, pos[ v * 3 + 2 ] ); }
	const zMid = ( zLo + zHi ) / 2;
	const origin = [ o[ 0 ] + dvec[ 0 ] * yLo, o[ 1 ] + dvec[ 1 ] * yLo ];
	// new coordinates
	const np = new Float32Array( pos.length ), nn = new Float32Array( pos.length );
	const nrm = a.normals;
	for ( let v = 0; v < nV; v ++ ) {

		const px = pos[ v * 3 ] - origin[ 0 ], py = pos[ v * 3 + 1 ] - origin[ 1 ], pz = pos[ v * 3 + 2 ] - zMid;
		np[ v * 3 ] = px * nvec[ 0 ] + py * nvec[ 1 ]; np[ v * 3 + 1 ] = px * dvec[ 0 ] + py * dvec[ 1 ]; np[ v * 3 + 2 ] = pz;
		const qx = nrm[ v * 3 ], qy = nrm[ v * 3 + 1 ];
		nn[ v * 3 ] = qx * nvec[ 0 ] + qy * nvec[ 1 ]; nn[ v * 3 + 1 ] = qx * dvec[ 0 ] + qy * dvec[ 1 ]; nn[ v * 3 + 2 ] = nrm[ v * 3 + 2 ];

	}

	// new -> old frame matrix: columns x = (nvec, 0), y = (dvec, 0), z = (0, 0, 1), origin
	const M = [ nvec[ 0 ], nvec[ 1 ], 0, 0, dvec[ 0 ], dvec[ 1 ], 0, 0, 0, 0, 1, 0, origin[ 0 ], origin[ 1 ], zMid, 1 ];
	const D = a.display, nd = new Float32Array( 16 );
	for ( let c = 0; c < 4; c ++ ) for ( let r = 0; r < 4; r ++ ) { let s = 0; for ( let k = 0; k < 4; k ++ ) s += D[ k * 4 + r ] * M[ c * 4 + k ]; nd[ c * 4 + r ] = s; }
	const mv = p => [ ( p[ 0 ] - origin[ 0 ] ) * nvec[ 0 ] + ( p[ 1 ] - origin[ 1 ] ) * nvec[ 1 ], ( p[ 0 ] - origin[ 0 ] ) * dvec[ 0 ] + ( p[ 1 ] - origin[ 1 ] ) * dvec[ 1 ], p[ 2 ] - zMid ];
	const rotT = m => { // part-frame tensor under the 2D rotation: columns of R are nvec, dvec, z
		const R = [ [ nvec[ 0 ], nvec[ 1 ], 0 ], [ dvec[ 0 ], dvec[ 1 ], 0 ], [ 0, 0, 1 ] ];
		return [ 0, 1, 2 ].map( i => [ 0, 1, 2 ].map( j => { let s = 0; for ( let x = 0; x < 3; x ++ ) for ( let y = 0; y < 3; y ++ ) s += R[ i ][ x ] * m[ x ][ y ] * R[ j ][ y ]; return s; } ) );
	};

	a.pos = np; a.normals = nn; a.display = nd;
	a.centroid = mv( a.centroid ); a.areaCentroid = mv( a.areaCentroid ); a.inertia = rotT( a.inertia );
	let yMax = - Infinity, xMax = 0;
	for ( let v = 0; v < nV; v ++ ) { yMax = Math.max( yMax, np[ v * 3 + 1 ] ); xMax = Math.max( xMax, np[ v * 3 ] ); }
	const tp = [];
	for ( let v = 0; v < nV; v += stride ) tp.push( [ np[ v * 3 + 1 ], np[ v * 3 ] ] );
	const fit = fitTrapezoid( tp, 0 );
	a.L = yMax;
	a.fin = fit ? { rootChord: fit.rootChord, tipChord: fit.tipChord, span: fit.span, sweep: fit.sweep, thickness: zHi - zLo } : null;
	return a;

}

/** Compact a subset of a welded mesh (triangle ids) into its own geometry. */
export function extractGeom( verts, tris, order, from, to ) {

	const remap = new Map();
	const idx = new Uint32Array( ( to - from ) * 3 );
	const list = [];
	for ( let k = from; k < to; k ++ ) {

		const t = order[ k ] * 3;
		for ( let c = 0; c < 3; c ++ ) {

			const v = tris[ t + c ];
			let m = remap.get( v );
			if ( m === undefined ) { m = list.length; list.push( v ); remap.set( v, m ); }
			idx[ ( k - from ) * 3 + c ] = m;

		}

	}

	const pos = new Float32Array( list.length * 3 );
	for ( let i = 0; i < list.length; i ++ ) { pos[ i * 3 ] = verts[ list[ i ] * 3 ]; pos[ i * 3 + 1 ] = verts[ list[ i ] * 3 + 1 ]; pos[ i * 3 + 2 ] = verts[ list[ i ] * 3 + 2 ]; }
	return { pos, idx };

}

export function vertexNormals( pos, idx ) {

	const n = new Float32Array( pos.length );
	for ( let t = 0; t < idx.length; t += 3 ) {

		const i = idx[ t ] * 3, j = idx[ t + 1 ] * 3, k = idx[ t + 2 ] * 3;
		const ux = pos[ j ] - pos[ i ], uy = pos[ j + 1 ] - pos[ i + 1 ], uz = pos[ j + 2 ] - pos[ i + 2 ];
		const wx = pos[ k ] - pos[ i ], wy = pos[ k + 1 ] - pos[ i + 1 ], wz = pos[ k + 2 ] - pos[ i + 2 ];
		const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
		for ( const q of [ i, j, k ] ) { n[ q ] += nx; n[ q + 1 ] += ny; n[ q + 2 ] += nz; }

	}

	for ( let i = 0; i < n.length; i += 3 ) {

		const l = Math.hypot( n[ i ], n[ i + 1 ], n[ i + 2 ] ) || 1;
		n[ i ] /= l; n[ i + 1 ] /= l; n[ i + 2 ] /= l;

	}

	return n;

}

/**
 * Full analysis of one part. Input geometry in file layout (metres). Output geometry in the part frame: axis along
 * +Y, y from 0, x = z = 0 on the axis; `display` maps part frame to the file layout.
 * The nose-end (closed tapered end) is placed at +Y.
 */
export function analyzePart( geom ) {

	const { pos, idx } = geom;
	const mp = massProps( pos, idx );
	if ( mp.flipped ) for ( let t = 0; t < idx.length; t += 3 ) { const q = idx[ t + 1 ]; idx[ t + 1 ] = idx[ t + 2 ]; idx[ t + 2 ] = q; }
	const fr = chooseFrame( mp, pos, idx );
	let { ex, ey, ez } = fr;
	const c = mp.centroid, nV = pos.length / 3;
	const local = new Float32Array( pos.length );
	let ymin = Infinity, ymax = - Infinity;
	for ( let v = 0; v < nV; v ++ ) {

		const dx = pos[ v * 3 ] - c[ 0 ], dy = pos[ v * 3 + 1 ] - c[ 1 ], dz = pos[ v * 3 + 2 ] - c[ 2 ];
		const x = dx * ex[ 0 ] + dy * ex[ 1 ] + dz * ex[ 2 ], y = dx * ey[ 0 ] + dy * ey[ 1 ] + dz * ey[ 2 ], z = dx * ez[ 0 ] + dy * ez[ 1 ] + dz * ez[ 2 ];
		local[ v * 3 ] = x; local[ v * 3 + 1 ] = y; local[ v * 3 + 2 ] = z;
		if ( y < ymin ) ymin = y;
		if ( y > ymax ) ymax = y;

	}

	const L = ymax - ymin;
	for ( let v = 0; v < nV; v ++ ) local[ v * 3 + 1 ] -= ymin;
	// extents in the frame and bounding radius
	let xmin = Infinity, xmax = - Infinity, zmin = Infinity, zmax = - Infinity;
	for ( let v = 0; v < nV; v ++ ) {

		const x = local[ v * 3 ], z = local[ v * 3 + 2 ];
		if ( x < xmin ) xmin = x; if ( x > xmax ) xmax = x; if ( z < zmin ) zmin = z; if ( z > zmax ) zmax = z;

	}

	const extents = [ xmax - xmin, L, zmax - zmin ];
	// plate geometry: extents along the principal axes of the surface spread
	let planar = 0, thickness = 0, widths = [ 0, 0, 0 ], fill = 1;
	{

		const e = fr.spread || eigenSym3( surfaceCovariance( pos, idx, c ) );
		const sd = e.values.map( v => Math.sqrt( Math.max( 0, v ) ) );
		planar = sd[ 1 ] > 0 ? sd[ 0 ] / sd[ 1 ] : 1;
		const lo = [ Infinity, Infinity, Infinity ], hi = [ - Infinity, - Infinity, - Infinity ];
		for ( let v = 0; v < nV; v ++ ) {

			for ( let k = 0; k < 3; k ++ ) {

				const nn = e.vectors[ k ];
				const d = ( pos[ v * 3 ] - c[ 0 ] ) * nn[ 0 ] + ( pos[ v * 3 + 1 ] - c[ 1 ] ) * nn[ 1 ] + ( pos[ v * 3 + 2 ] - c[ 2 ] ) * nn[ 2 ];
				if ( d < lo[ k ] ) lo[ k ] = d; if ( d > hi[ k ] ) hi[ k ] = d;

			}

		}

		widths = [ 0, 1, 2 ].map( k => hi[ k ] - lo[ k ] );
		thickness = widths[ 0 ];
		fill = mp.volume / ( widths[ 0 ] * widths[ 1 ] * widths[ 2 ] || 1 );

	}

	const axisym = fr.symErr < 0.08;
	let prof = null, sym = { dev: 1, fold: 0 }, feat = null, finInfo = null;
	let off = [ 0, 0, 0 ];
	if ( axisym && L > 0 ) {

		prof = radialProfile( local, idx, L );
		const [ oa, ob ] = centreOffset( prof );
		if ( Math.hypot( oa, ob ) > 0.05e-3 ) { // the mass axis is not the geometric axis (pockets, lugs): re-centre, redo the pass

			for ( let v = 0; v < nV; v ++ ) { local[ v * 3 ] -= oa; local[ v * 3 + 2 ] -= ob; }
			off = [ ex[ 0 ] * oa + ez[ 0 ] * ob, ex[ 1 ] * oa + ez[ 1 ] * ob, ex[ 2 ] * oa + ez[ 2 ] * ob ];
			prof = radialProfile( local, idx, L );

		}

		sym = sectorSymmetry( prof );
		feat = profileFeatures( prof, L );
		// nose end up: a closed tapered end goes to +Y
		const tipAt = e => e.rOut < 0.15 * feat.rMax;
		if ( tipAt( feat.bottom ) && ! tipAt( feat.top ) ) {

			for ( let v = 0; v < nV; v ++ ) { local[ v * 3 + 1 ] = L - local[ v * 3 + 1 ]; local[ v * 3 + 2 ] = - local[ v * 3 + 2 ]; }
			ey = ey.map( q => - q ); ez = ez.map( q => - q ); ymin = - ymax;
			const rev = a => a.reverse();
			rev( prof.rOut ); rev( prof.rMed ); rev( prof.rIn ); rev( prof.area ); rev( prof.flat );
			const sec2 = new Float32Array( prof.sec.length );
			for ( let b = 0; b < prof.nb; b ++ ) for ( let s = 0; s < prof.nSec; s ++ ) sec2[ b * prof.nSec + s ] = prof.sec[ ( prof.nb - 1 - b ) * prof.nSec + ( prof.nSec - 1 - s ) ];
			prof.sec = sec2;
			feat = profileFeatures( prof, L );

		}

		if ( sym.dev > 0.03 && L > 0.5 * feat.rMax ) finInfo = detectFins( prof, local, idx, L );

	}

	const T = [ c[ 0 ] + off[ 0 ] + ey[ 0 ] * ymin, c[ 1 ] + off[ 1 ] + ey[ 1 ] * ymin, c[ 2 ] + off[ 2 ] + ey[ 2 ] * ymin ]; // file position of the part-frame origin
	const display = new Float32Array( [ ex[ 0 ], ex[ 1 ], ex[ 2 ], 0, ey[ 0 ], ey[ 1 ], ey[ 2 ], 0, ez[ 0 ], ez[ 1 ], ez[ 2 ], 0, T[ 0 ], T[ 1 ], T[ 2 ], 1 ] );
	const toLocal = p => {

		const dx = p[ 0 ] - T[ 0 ], dy = p[ 1 ] - T[ 1 ], dz = p[ 2 ] - T[ 2 ];
		return [ dx * ex[ 0 ] + dy * ex[ 1 ] + dz * ex[ 2 ], dx * ey[ 0 ] + dy * ey[ 1 ] + dz * ey[ 2 ], dx * ez[ 0 ] + dy * ez[ 1 ] + dz * ez[ 2 ] ];

	};

	const R = [ ex, ey, ez ];
	const I = mp.inertia;
	const Iloc = [ 0, 1, 2 ].map( i => [ 0, 1, 2 ].map( j => {

		let s = 0;
		const m = [ [ I[ 0 ], I[ 3 ], I[ 4 ] ], [ I[ 3 ], I[ 1 ], I[ 5 ] ], [ I[ 4 ], I[ 5 ], I[ 2 ] ] ];
		for ( let a = 0; a < 3; a ++ ) for ( let b = 0; b < 3; b ++ ) s += R[ i ][ a ] * m[ a ][ b ] * R[ j ][ b ];
		return s;

	} ) );
	return {
		pos: local, idx, normals: vertexNormals( local, idx ), display,
		volume: mp.volume, area: mp.area, centroid: toLocal( c ), areaCentroid: toLocal( mp.areaCentroid ),
		inertia: Iloc, // 3x3 in the part frame about the centroid, unit density
		L, extents, symErr: fr.symErr, axisym, planar, thickness, widths, fill, sym, prof, feat, finInfo, triCount: idx.length / 3
	};

}

const ROLES = [ 'nose', 'body', 'transition', 'coupler', 'ring', 'mount', 'fin', 'fincan', 'lug', 'leg', 'gridfin', 'engine', 'cover', 'decor', 'unknown' ];
export { ROLES };

/**
 * Role classification. `info` is one record per part: the analysis result plus group facts
 * ({ a, comps, bells, bulkhead, copies }). Returns [{ role, confidence, why }] in the same order.
 * Context: the rocket's typical body radius is the volume-weighted median outer radius of long open tubes.
 */
export function classifyParts( infos ) {

	const tubes = infos.filter( i => i.a.axisym && i.a.feat && i.a.L > 1.2 * 2 * i.a.feat.rMax && i.a.feat.boreFrac > 0.8 && i.a.feat.rMax > 0.008 );
	const radii = tubes.map( i => i.a.feat.rMax ).sort( ( p, q ) => p - q );
	const rBody = radii.length ? radii[ radii.length >> 1 ] : 0;
	const bores = tubes.map( i => i.a.feat.bore ).filter( b => b > 0 ).sort( ( p, q ) => p - q );
	const out = infos.map( info => {

		const a = info.a, f = a.feat;
		const tiny = a.L < 0.02 * ( rBody * 2 || 1 ) * 2.5 && a.extents[ 0 ] < 0.015;
		if ( ! a.axisym || ! f ) {

			const w = a.widths || [ 0, 0, 0 ];
			const thin = w[ 1 ] > 0 && w[ 0 ] / w[ 1 ] < 0.14;
			if ( thin && w[ 1 ] > 0.012 && a.fill > 0.3 ) return { role: 'fin', confidence: Math.min( 0.95, 0.6 + 0.5 * ( 0.14 - w[ 0 ] / w[ 1 ] ) + 0.2 * ( a.fill > 0.4 ) ), why: 'flat plate' };
			if ( info.copies >= 3 && w[ 1 ] > 0.006 && w[ 0 ] / w[ 1 ] < 0.45 && a.fill < 0.5 ) return { role: 'gridfin', confidence: 0.45, why: 'repeated small lattice or plate' };
			if ( a.extents[ 1 ] > 0.4 * ( rBody * 2 || 1 ) && info.hubLike === false && info.copies >= 3 ) return { role: 'leg', confidence: 0.6, why: 'repeated elongated part' };
			if ( w[ 1 ] < 0.01 ) return { role: 'decor', confidence: 0.4, why: 'small' };
			return { role: 'unknown', confidence: 0.3, why: 'not a body of revolution' };

		}

		const OD = 2 * f.rMax;
		const tip = f.top.rOut < 0.2 * f.rMax && f.top.rOut < f.bottom.rOut;
		const tipLong = tip && a.L > 6 * OD;
		if ( tipLong ) return { role: 'body', confidence: 0.6, why: 'closed taper on a very long body: a whole fused rocket' };
		if ( tip && a.L > 0.9 * OD * 0.5 ) return { role: 'nose', confidence: 0.9, why: 'closed tapered end' };
		if ( info.bells >= 5 || ( info.bulkhead && a.L < 1.5 * OD ) ) return { role: 'engine', confidence: info.bells >= 5 ? 0.85 : 0.6, why: info.bells >= 5 ? info.bells + ' engine bells' : 'bulkhead across the bore' };
		if ( info.fins >= 2 ) return { role: 'fincan', confidence: 0.85, why: info.fins + ' fins on a tube' };
		if ( f.rMax < 0.008 && f.bore > 0 && f.boreFrac > 0.6 && 2 * f.bore >= 3.5e-3 && 2 * f.bore <= 8e-3 && a.L >= 1.5 * OD ) return { role: 'lug', confidence: 0.8, why: 'launch lug: bore ' + ( 2 * f.bore * 1000 ).toFixed( 1 ) + ' mm' };
		if ( a.L > 2.5 * OD && f.steps.length === 0 && f.boreFrac > 0.9 && rBody && f.rMax < 0.92 * rBody ) return { role: 'mount', confidence: 0.8, why: 'long plain tube narrower than the body' };
		if ( f.rMax < 0.007 ) return { role: a.L > 2 * OD ? 'unknown' : 'decor', confidence: 0.35, why: 'small cylinder' };
		if ( a.L < 0.4 * OD && f.boreFrac > 0.8 && f.bore / f.rMax > 0.5 ) return { role: 'ring', confidence: 0.8, why: 'short wide ring' };
		const ends = Math.abs( f.top.rOut - f.bottom.rOut ) / f.rMax;
		if ( f.boreFrac > 0.8 && ends > 0.25 && a.L < 3 * OD ) return { role: 'transition', confidence: 0.6, why: 'ends differ in radius' };
		if ( f.boreFrac > 0.8 && a.L >= 0.8 * OD && ( bores.length && f.rMax < 0.97 * bores[ 0 ] ) ) return { role: 'coupler', confidence: 0.65, why: 'fits inside the body bore' };
		if ( f.boreFrac > 0.6 && a.L >= 0.6 * OD ) return { role: 'body', confidence: 0.8, why: 'open tube' };
		if ( a.L < 0.6 * OD ) return { role: tiny ? 'decor' : 'ring', confidence: 0.5, why: 'short' };
		return { role: 'unknown', confidence: 0.4, why: 'no rule matched' };

	} );
	void tubes;
	return out;

}

/** Internal disc across the bore: an axial face inside the part with at least `frac` of the disc area. */
export function findBulkhead( prof, rMax, frac = 0.45 ) {

	const { nb, dy, flat, rMed } = prof;
	const skip = Math.max( 2, Math.round( 1.2e-3 / dy ) );
	for ( let b = skip; b < nb - skip; b ++ ) {

		const r = Math.max( rMed[ b ], 0.7 * rMax );
		if ( flat[ b ] + flat[ b + 1 ] >= frac * Math.PI * r * r ) return { y: b * dy };

	}

	return null;

}

/** Bayonet lugs: a few angular bumps on the outer radius within 10 mm of an end. */
export function findBayonet( prof ) {

	const { nb, dy, nSec, sec, rMed } = prof;
	const nEnd = Math.min( nb, Math.round( 10e-3 / dy ) );
	for ( const end of [ 0, 1 ] ) {

		const flags = new Uint8Array( nSec );
		for ( let i = 0; i < nEnd; i ++ ) {

			const b = end ? nb - 1 - i : i;
			for ( let q = 0; q < nSec; q ++ ) if ( sec[ b * nSec + q ] > rMed[ b ] + 0.5e-3 ) flags[ q ] = 1;

		}

		let groups = 0;
		for ( let q = 0; q < nSec; q ++ ) if ( flags[ q ] && ! flags[ ( q + nSec - 1 ) % nSec ] ) groups ++;
		if ( groups >= 2 && groups <= 6 ) return true;

	}

	return false;

}

/**
 * Keep only fin candidates that look like fins: 2 to 8 of them, evenly spaced around the axis, each a radial plate
 * that rises well above the body and is thin compared with its span.
 */
export function validateFins( fi, rMax, dy ) {

	if ( ! fi || ! fi.fins.length ) return null;
	const fins = [];
	for ( const f of fi.fins ) {

		const mid = f.pts.reduce( ( s, q ) => s + q[ 0 ], 0 ) / f.pts.length;
		const rb = fi.body[ Math.min( fi.body.length - 1, Math.max( 0, Math.floor( mid / dy ) ) ) ];
		const fit = fitTrapezoid( f.pts, rb );
		if ( fit && fit.span > 0.3 * rMax && f.thickness < 0.35 * fit.span && fit.rootChord > 0 ) fins.push( { angle: f.angle, thickness: f.thickness, rb, fit } );

	}

	const n = fins.length;
	if ( n < 2 || n > 8 ) return null;
	const ang = fins.map( f => f.angle ).sort( ( p, q ) => p - q );
	for ( let i = 0; i < n; i ++ ) {

		let gap = ( ang[ ( i + 1 ) % n ] - ang[ i ] + 2 * Math.PI ) % ( 2 * Math.PI );
		if ( n === 1 ) gap = 2 * Math.PI;
		if ( Math.abs( gap - 2 * Math.PI / n ) > 0.25 * 2 * Math.PI / n ) return null;

	}

	return { body: fi.body, fins };

}
