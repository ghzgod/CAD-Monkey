// End descriptors of an axisymmetric part from its radial profile, and the mating score between two ends.

const avgRange = ( a, from, to ) => {

	let s = 0, n = 0;
	for ( let b = Math.max( 0, from ); b < Math.min( a.length, to ); b ++ ) { s += a[ b ]; n ++; }
	return n ? s / n : 0;

};

/**
 * Describe one end of a profiled part. which: 'bottom' (y = 0) or 'top' (y = L).
 * @returns {{ rOut:number, rIn:number, open:boolean, spigot:{r:number,len:number}|null, socket:{r:number,depth:number}|null }}
 */
export function endDescriptor( prof, which ) {

	const { dy, rMed: rOut, rIn } = prof;
	let lo = 0, hi = prof.nb - 1; // trim empty bins (a part whose length lands on a bin edge has one at the top)
	while ( hi > lo && ! ( rOut[ hi ] > 0 ) ) hi --;
	while ( lo < hi && ! ( rOut[ lo ] > 0 ) ) lo ++;
	const nb = hi - lo + 1;
	const at = i => which === 'bottom' ? lo + i : hi - i; // i-th bin from the end
	const nEnd = Math.max( 1, Math.round( 1.5e-3 / dy ) );
	const outAt = i => rOut[ at( i ) ], inAt = i => rIn[ at( i ) ];
	let rMax = 0;
	for ( let b = 0; b < nb; b ++ ) rMax = Math.max( rMax, rOut[ b ] );
	const stepMin = Math.max( 0.3e-3, 0.012 * rMax );
	let e = 0, ei = 0;
	for ( let i = 0; i < nEnd; i ++ ) { e += outAt( i ); ei += inAt( i ); }
	const rEnd = e / nEnd, rInEnd = ei / nEnd, open = rInEnd > 0;
	// spigot: the outer radius at this end is stepped down from what follows
	let spigot = null;
	let i = nEnd;
	while ( i < nb && Math.abs( outAt( i ) - rEnd ) < stepMin * 0.8 + 0.1e-3 ) i ++;
	if ( i < nb && outAt( i ) > rEnd + stepMin && i * dy > 1.5e-3 && i < 0.6 * nb ) { // a 'spigot' running most of the part is its body, not a spigot

		let rs = 0;
		for ( let k = 0; k < i; k ++ ) rs = Math.max( rs, outAt( k ) );
		spigot = { r: rs, len: i * dy, shoulder: outAt( i ) };

	}

	let socket = null;
	if ( open ) {

		let j = nEnd;
		while ( j < nb && Math.abs( inAt( j ) - rInEnd ) < stepMin * 0.8 + 0.1e-3 && inAt( j ) > 0 ) j ++;
		if ( j < nb && j * dy > 1.5e-3 && inAt( j ) < rInEnd - stepMin ) socket = { r: rInEnd, depth: j * dy };

	}

	void avgRange;
	return { rOut: rEnd, rIn: rInEnd, open, spigot, socket };

}

const fitScore = c => { // c = bore radius - spigot radius, metres

	const mm = c * 1e3;
	if ( mm < 0.02 || mm > 1.25 ) return 0;
	if ( mm >= 0.1 && mm <= 0.45 ) return 0.95;
	if ( mm < 0.1 ) return 0.7 + 0.25 * ( mm - 0.02 ) / 0.08;
	if ( mm <= 0.6 ) return 0.95 - 0.25 * ( mm - 0.45 ) / 0.15;
	return 0.7 - 0.06 * ( mm - 0.6 ) / 0.65; // loose slip fit: a joint a printer can still make, but not one the numbers confirm

};

/**
 * Score for end `a` (the lower end of the upper part) meeting end `b` (the upper end of the lower part).
 * Returns { score, kind }.
 */
export function mateScore( a, b ) {

	let best = { score: 0, kind: 'none' };
	const take = ( score, kind ) => { if ( score > best.score ) best = { score, kind }; };
	const depthFit = ( sp, so ) => { // a spigot that is much longer than the socket it meets is a poor mate

		if ( ! so ) return 1;
		const ratio = sp.len / so.depth;
		return ratio <= 1.1 && ratio >= 0.5 ? 1 : ratio < 0.5 ? 0.85 : Math.max( 0.3, 1.1 / ratio );

	};

	const seat = ( sp, other ) => ( sp.shoulder && Math.abs( sp.shoulder - other.rOut ) < 0.3e-3 ? 0.15 : 0 ); // the shoulder sits on the other part's rim
	if ( a.spigot && b.open ) take( Math.min( 1, fitScore( b.rIn - a.spigot.r ) * depthFit( a.spigot, b.socket ) + seat( a.spigot, b ) * ( fitScore( b.rIn - a.spigot.r ) > 0 ? 1 : 0 ) ), 'spigot-in-bore' );
	if ( b.spigot && a.open ) take( Math.min( 1, fitScore( a.rIn - b.spigot.r ) * depthFit( b.spigot, a.socket ) + seat( b.spigot, a ) * ( fitScore( a.rIn - b.spigot.r ) > 0 ? 1 : 0 ) ), 'bore-over-spigot' );
	const flat = e => ! e.spigot || e.spigot.r - e.rOut < 0.6e-3 || ( e.spigot.len > 8e-3 && e.spigot.shoulder > e.spigot.r + 1e-3 && ! e.socket ); // no real shoulder, or a long cylinder that meets an equal-radius end
	if ( flat( a ) && flat( b ) && Math.abs( a.rOut - b.rOut ) < 0.4e-3 && a.open === b.open ) take( 0.72 - 0.1 * Math.abs( a.rOut - b.rOut ) / 0.4e-3, 'butt' );
	if ( flat( a ) && flat( b ) && a.open && b.open && Math.abs( a.rIn - b.rIn ) < 0.3e-3 && Math.abs( a.rOut - b.rOut ) < 1.5e-3 ) take( 0.45, 'butt' );
	return best;

}
