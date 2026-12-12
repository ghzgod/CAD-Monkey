// Outer profile segmentation for the flight spec: a radius-along-axis profile (stations from the tip, metres) is split
// into a nose (fitted to a standard shape, else kept as a profile), tubes and transitions. fitNose and segmentProfile are
// the validated segmenter from the original importer.

export const ogive = ( u, R, L ) => { const rho = ( R * R + L * L ) / ( 2 * R ); return Math.sqrt( Math.max( 0, rho * rho - ( L - u * L ) ** 2 ) ) + R - rho; };
const NOSE = {
	cone: ( u, R ) => R * u,
	ogive: ( u, R, L ) => ogive( u, R, L ),
	parabolic: ( u, R ) => R * ( 2 * u - u * u ),
	haack: ( u, R ) => { const th = Math.acos( 1 - 2 * u ); return R / Math.sqrt( Math.PI ) * Math.sqrt( Math.max( 0, th - Math.sin( 2 * th ) / 2 ) ); },
	elliptical: ( u, R ) => R * Math.sqrt( Math.max( 0, 1 - ( 1 - u ) * ( 1 - u ) ) )
};

const PRIOR = { ogive: 0.8 };

/** Nose shape fit: pts are [s, r] from the tip. Returns { shape, rms } with 'profile' when nothing fits within 2% of R. */
export function fitNose( pts, R, L ) {

	let best = { shape: 'profile', rms: Infinity };
	for ( const k of Object.keys( NOSE ) ) {

		let e = 0;
		for ( const [ s, r ] of pts ) { const d = NOSE[ k ]( s / L, R, L ) - r; e += d * d; }
		const rms = Math.sqrt( e / pts.length ) * ( PRIOR[ k ] || 1 ); // least squares, with a mild preference for the common tangent ogive where the shapes differ by under 1% of the radius
		if ( rms < best.rms ) best = { shape: k, rms };

	}

	if ( best.rms > 0.02 * R ) return { shape: 'profile', rms: best.rms };
	return best;

}

/** Segment a profile r(s) (s from the tip) into nose, tubes and transitions. */
export function segmentProfile( rOfS, ds ) {

	const n = rOfS.length;
	let rMax = 0;
	for ( let i = 0; i < n; i ++ ) rMax = Math.max( rMax, rOfS[ i ] );
	if ( ! n || rMax <= 0 ) return [];
	const flatTol = 0.004 * rMax + 0.1e-3, win = Math.max( 4, Math.round( 4e-3 / ds ) );
	const flat = new Uint8Array( n );
	for ( let i = 0; i + win <= n; i ++ ) {

		let lo = Infinity, hi = - Infinity;
		for ( let k = i; k < i + win; k ++ ) { lo = Math.min( lo, rOfS[ k ] ); hi = Math.max( hi, rOfS[ k ] ); }
		if ( hi - lo <= flatTol && lo > 0.25 * rMax ) for ( let k = i; k < i + win; k ++ ) flat[ k ] = 1;

	}

	const segs = [];
	// nose: from the tip to the first flat run (or to the maximum radius when there is none)
	let first = flat.indexOf( 1 );
	if ( first < 0 ) first = rOfS.indexOf( rMax );
	let R1 = 0;
	for ( let i = first; i < Math.min( n, first + Math.round( 15e-3 / ds ) ); i ++ ) R1 = Math.max( R1, rOfS[ i ] );
	let ne = first;
	for ( let i = 0; i < n; i ++ ) if ( rOfS[ i ] >= R1 - Math.max( 0.02e-3, 0.001 * R1 ) ) { ne = i; break; } // first station that reaches the radius the nose blends into
	const R = R1;
	let L = ne * ds, bestFit = null;
	if ( ne >= 3 && R > 0 ) {

		// refine the nose length: the profile blends into the tube tangentially, so the threshold crossing falls short
		const maxExtra = Math.min( 12e-3, 0.25 * ne * ds );
		for ( let Lc = ne * ds; Lc <= ne * ds + maxExtra + 1e-9; Lc += ds ) {

			const pts = [];
			const nL = Math.round( Lc / ds ), stride = Math.max( 1, Math.floor( nL / 40 ) );
			for ( let i = 0; i <= nL; i += stride ) pts.push( [ i * ds, rOfS[ Math.min( n - 1, i ) ] ] );
			const fit = fitNose( pts, R, Lc );
			if ( ! bestFit || fit.rms < bestFit.fit.rms ) bestFit = { fit, Lc, pts };

		}

	}

	if ( bestFit && L > 2e-3 ) {

		L = bestFit.Lc;
		const seg = { type: 'nose', s0: 0, length: L, r0: 0, r1: R, shape: bestFit.fit.shape };
		if ( bestFit.fit.shape === 'profile' ) seg.profile = bestFit.pts;
		segs.push( seg );
		ne = Math.round( L / ds );

	}

	// the rest: flat runs are tubes, the gaps between them transitions
	let i = ne;
	while ( i < n ) {

		if ( flat[ i ] ) {

			let j = i;
			while ( j < n && flat[ j ] ) j ++;
			let sum = 0;
			for ( let k = i; k < j; k ++ ) sum += rOfS[ k ];
			segs.push( { type: 'tube', s0: i * ds, length: ( j - i ) * ds, r0: sum / ( j - i ), r1: sum / ( j - i ), shape: 'cone' } );
			i = j;

		} else {

			let j = i;
			while ( j < n && ! flat[ j ] ) j ++;
			if ( rOfS[ i ] > 0 && ( j - i ) * ds > 0.5e-3 ) segs.push( { type: 'transition', s0: i * ds, length: ( j - i ) * ds, r0: rOfS[ i ], r1: rOfS[ j - 1 ], shape: 'cone' } );
			i = j;

		}

	}

	// merge neighbouring tubes of nearly equal radius and make segments contiguous
	const out = [];
	for ( const s of segs ) {

		const p = out[ out.length - 1 ];
		if ( p && p.type === 'tube' && s.type === 'tube' && Math.abs( p.r0 - s.r0 ) < 0.3e-3 ) { p.r1 = p.r0 = ( p.r0 * p.length + s.r0 * s.length ) / ( p.length + s.length ); p.length += s.length; } else out.push( s );

	}

	for ( let k = 0; k < out.length; k ++ ) { // snap: each starts where the previous ends

		if ( k > 0 ) { out[ k ].length += out[ k ].s0 - ( out[ k - 1 ].s0 + out[ k - 1 ].length ); out[ k ].s0 = out[ k - 1 ].s0 + out[ k - 1 ].length; }
		if ( k > 0 && out[ k ].type === 'tube' ) out[ k ].r0 = out[ k ].r1 = out[ k ].r0;

	}

	return out;

}
