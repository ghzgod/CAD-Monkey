// Auto-assembly. Stage 1: stack order of the body parts by dynamic programming over the mating scores.
// Stage 2: inner and outer parts (mount, rings, fins, collars, legs) placed against the stack.
// Every placement carries a confidence; below CONF_MIN the part stays in the file's own layout (unplaced).
import { endDescriptor, mateScore } from './ends.js';
import { identity, mul, translation, rotationAbout, invertRigid, apply } from './mat.js';

export const CONF_MIN = 0.6;
const STACK_ROLES = new Set( [ 'nose', 'body', 'transition', 'engine', 'cover', 'fincan' ] );

const flipM = L => new Float32Array( [ 1, 0, 0, 0, 0, - 1, 0, 0, 0, 0, - 1, 0, 0, L, 0, 1 ] ); // y -> L - y, z -> -z

export function endsOf( part ) {

	const m = part.meta;
	if ( ! m.prof ) return null;
	if ( ! m.ends ) m.ends = { top: endDescriptor( m.prof, 'top' ), bottom: endDescriptor( m.prof, 'bottom' ) };
	return m.ends;

}

/** Group parts that are copies of each other (same role, triangle count within 1%, length within 2%). */
export function copyGroups( parts ) {

	const groups = [];
	for ( const p of parts ) {

		let g = groups.find( q => q.role === p.role && Math.abs( q.tri - p.triCount ) <= 0.01 * q.tri + 1 && Math.abs( q.L - p.meta.L ) <= 0.02 * q.L + 1e-5 && Math.abs( q.v - p.volume ) <= 0.03 * q.v + 1e-12 );
		if ( ! g ) groups.push( g = { role: p.role, tri: p.triCount, L: p.meta.L, v: p.volume, members: [] } );
		g.members.push( p );

	}

	return groups;

}

/**
 * The exploded layout of a file keeps the rocket's up direction and lines the pieces of one column up on one axis.
 * Returns bonus(i, j) for "i above j" and the orientation prior of each node, or null when the layout is not a stack.
 */
function layoutPrior( nodes ) {

	const dirs = nodes.map( p => [ p.display[ 4 ], p.display[ 5 ], p.display[ 6 ] ] );
	const nose = nodes.findIndex( p => p.role === 'nose' );
	let U = null, bestN = 0;
	for ( const d of ( nose >= 0 ? [ dirs[ nose ] ] : dirs ) ) {

		let n = 0;
		for ( const e of dirs ) if ( Math.abs( e[ 0 ] * d[ 0 ] + e[ 1 ] * d[ 1 ] + e[ 2 ] * d[ 2 ] ) > 0.97 ) n ++;
		if ( n > bestN ) { bestN = n; U = d; }

	}

	if ( ! U || bestN < Math.max( 2, 0.6 * nodes.length ) ) return null;
	const base = nodes.map( p => [ p.display[ 12 ], p.display[ 13 ], p.display[ 14 ] ] );
	const t = base.map( ( b, i ) => b[ 0 ] * U[ 0 ] + b[ 1 ] * U[ 1 ] + b[ 2 ] * U[ 2 ] + 0.5 * nodes[ i ].meta.L * ( dirs[ i ][ 0 ] * U[ 0 ] + dirs[ i ][ 1 ] * U[ 1 ] + dirs[ i ][ 2 ] * U[ 2 ] ) );
	const lateral = ( i, j ) => {

		const d = [ 0, 1, 2 ].map( k => base[ i ][ k ] - base[ j ][ k ] ), a = d[ 0 ] * U[ 0 ] + d[ 1 ] * U[ 1 ] + d[ 2 ] * U[ 2 ];
		return Math.hypot( d[ 0 ] - a * U[ 0 ], d[ 1 ] - a * U[ 1 ], d[ 2 ] - a * U[ 2 ] );

	};

	return {
		U,
		bonus: ( i, j ) => lateral( i, j ) < 0.0015 ? ( t[ i ] > t[ j ] ? 0.05 : - 0.05 ) : 0,
		upright: i => dirs[ i ][ 0 ] * U[ 0 ] + dirs[ i ][ 1 ] * U[ 1 ] + dirs[ i ][ 2 ] * U[ 2 ] > 0 // true: local +Y is file up
	};

}

/** Best chain by DP. nodes: parts with ends. Returns [{ part, flip, link, layout }] top to bottom. */
export function stackOrder( nodes ) {

	const n = nodes.length;
	if ( ! n ) return [];
	const E = nodes.map( p => endsOf( p ) );
	const lay = layoutPrior( nodes );
	const endOf = ( i, o, which ) => ( ( which === 'bottom' ) === ( o === 0 ) ) ? E[ i ].bottom : E[ i ].top; // o = 1: flipped
	const noseIdx = nodes.findIndex( p => p.role === 'nose' );
	const link = [];
	for ( let i = 0; i < n; i ++ ) { link[ i ] = []; for ( let j = 0; j < n; j ++ ) { link[ i ][ j ] = []; if ( i === j ) continue; for ( let oi = 0; oi < 2; oi ++ ) for ( let oj = 0; oj < 2; oj ++ ) link[ i ][ j ][ oi * 2 + oj ] = mateScore( endOf( i, oi, 'bottom' ), endOf( j, oj, 'top' ) ); } }
	// a plain short sleeve (same bare rim at both ends, no spigot or socket) is an interstage when it sits right under the second element (the one below the nose) and that element's shoulder seats on its rim.
	// Lower down the same sleeve would only be a coupler between two spigots, which is an equally good geometric mate, so the prior applies at depth two only.
	const sleeve = nodes.map( ( p, i ) => { const e = E[ i ]; return e.top.open && e.bottom.open && ! e.top.spigot && ! e.bottom.spigot && ! e.top.socket && ! e.bottom.socket && Math.abs( e.top.rOut - e.bottom.rOut ) < 0.3e-3 && p.meta.L < 6 * e.top.rOut; } );
	const seated = ( m, i, o, j, oj ) => { if ( popcount( m ) !== 2 ) return 0; const a = endOf( i, o, 'bottom' ), b = endOf( j, oj, 'top' ); return sleeve[ j ] && a.spigot && a.spigot.shoulder && Math.abs( a.spigot.shoulder - b.rOut ) < 0.3e-3 ? 0.6 : 0; };
	const S = 1 << n, NEG = - 1;
	const f = new Float32Array( S * n * 2 ).fill( NEG ), from = new Int32Array( S * n * 2 ).fill( - 1 );
	const at = ( m, i, o ) => ( m * n + i ) * 2 + o;
	const orient = ( i, o ) => lay ? ( ( o === 0 ) === lay.upright( i ) ? 0.03 : - 0.03 ) : 0;
	for ( let i = 0; i < n; i ++ ) {

		if ( noseIdx >= 0 && i !== noseIdx ) continue;
		for ( let o = 0; o < 2; o ++ ) { if ( i === noseIdx && o === 1 ) continue; f[ at( 1 << i, i, o ) ] = 0; }

	}

	let best = { s: - 1, key: - 1 };
	for ( let m = 1; m < S; m ++ ) {

		for ( let i = 0; i < n; i ++ ) for ( let o = 0; o < 2; o ++ ) {

			const cur = f[ at( m, i, o ) ];
			if ( cur < 0 ) continue;
			const sc = cur + 0.001 * popcount( m ); // prefer longer chains on ties
			if ( sc > best.s ) best = { s: sc, key: at( m, i, o ) };
			if ( nodes[ i ].role === 'engine' || nodes[ i ].role === 'fincan' ) continue; // the motor end is the bottom
			for ( let j = 0; j < n; j ++ ) {

				if ( m & ( 1 << j ) || j === noseIdx ) continue;
				for ( let oj = 0; oj < 2; oj ++ ) {

					const l = link[ i ][ j ][ o * 2 + oj ];
					if ( l.score < 0.3 ) continue;
					const k = at( m | ( 1 << j ), j, oj ), v = cur + Math.max( l.score, 0.05 ) + seated( m, i, o, j, oj ) + ( nodes[ j ].meta.L >= nodes[ i ].meta.L ? 0.02 : 0 ) + ( lay ? lay.bonus( i, j ) + orient( j, oj ) : 0 );
					if ( v > f[ k ] ) { f[ k ] = v; from[ k ] = at( m, i, o ); }

				}

			}

		}

	}

	const chain = [];
	let key = best.key;
	while ( key >= 0 ) {

		const o = key % 2, i = Math.floor( key / 2 ) % n;
		const c = { part: nodes[ i ], idx: i, flip: o === 1 };
		const prev = from[ key ];
		if ( prev >= 0 ) {

			const pi = Math.floor( prev / 2 ) % n, po = prev % 2;
			const l = link[ pi ][ i ][ po * 2 + o ];
			c.link = { score: Math.max( 0, Math.min( 1, l.score + ( lay && lay.bonus( pi, i ) > 0 ? 0.15 : 0 ) ) ), kind: l.kind === 'none' ? 'butt' : l.kind, mate: l.score, layout: lay ? lay.bonus( pi, i ) : 0 };

		}

		chain.push( c );
		key = prev;

	}

	chain.reverse();
	return chain.map( c => ( { part: c.part, flip: c.flip, link: c.link || null } ) );

}

function popcount( x ) { let c = 0; while ( x ) { c += x & 1; x >>= 1; } return c; }

/** Place a chain bottom-up; y = 0 at the bottom of the last part. Returns the y of each oriented bottom. */
function placeChain( chain ) {

	const ys = new Array( chain.length );
	const oriented = ( c, which ) => { const e = endsOf( c.part ); return ( ( which === 'bottom' ) === ! c.flip ) ? e.bottom : e.top; };
	ys[ chain.length - 1 ] = 0;
	for ( let k = chain.length - 2; k >= 0; k -- ) {

		const A = chain[ k ], B = chain[ k + 1 ];
		const yBTop = ys[ k + 1 ] + B.part.meta.L;
		const kind = B.link ? B.link.kind : 'butt';
		const a = oriented( A, 'bottom' ), b = oriented( B, 'top' );
		let y = yBTop;
		if ( kind === 'spigot-in-bore' ) y = yBTop - Math.min( a.spigot.len, b.socket ? b.socket.depth : a.spigot.len );
		else if ( kind === 'bore-over-spigot' ) y = yBTop - b.spigot.len;
		ys[ k ] = y;

	}

	return ys;

}

/**
 * Outer radius of the stack at height y of the model frame: max over placed body parts.
 */
export function stackRadiusAt( parts, y ) {

	let r = 0;
	for ( const p of parts ) {

		if ( ! p.meta.stack ) continue;
		const { y0, flip } = p.meta.stack;
		const m = p.meta;
		const yl = flip ? m.L - ( y - y0 ) : y - y0;
		if ( yl < 0 || yl > m.L ) continue;
		const b = Math.min( m.prof.nb - 1, Math.max( 0, Math.floor( yl / m.prof.dy ) ) );
		r = Math.max( r, m.prof.rMed[ b ] );

	}

	return r;

}

function setStackMatrix( p, y0, flip, conf, link ) {

	const m = flip ? mul( translation( 0, y0, 0 ), flipM( p.meta.L ) ) : translation( 0, y0, 0 );
	p.assembled = m;
	p.confidence = conf;
	p.meta.placed = conf >= CONF_MIN;
	p.meta.stack = { y0, flip };
	p.meta.link = link;

}

function unplace( p, conf, why ) {

	p.assembled = new Float32Array( p.display );
	p.confidence = conf;
	p.meta.placed = false;
	p.meta.stack = null;
	p.meta.unplacedWhy = why;

}

/**
 * Stage 1: the stack. Fills assembled/confidence on the chain parts, returns the chain.
 */
export function assembleStack( parts ) {

	const cand = parts.filter( p => p.meta.axisym && p.meta.prof && ( STACK_ROLES.has( p.role ) ) );
	cand.sort( ( a, b ) => b.volume - a.volume );
	const use = cand.slice( 0, 14 );
	const chain = stackOrder( use );
	const ys = placeChain( chain );
	chain.forEach( ( c, k ) => {

		const above = k > 0 ? chain[ k ].link : null, below = k < chain.length - 1 ? chain[ k + 1 ].link : null;
		const ls = [ above, below ].filter( Boolean ).map( l => l.score );
		const conf = ls.length ? Math.min( ...ls ) : 0.7;
		setStackMatrix( c.part, ys[ k ], c.flip, c.part.role === 'nose' && chain.length === 1 ? 0.7 : conf, { above: above && above.kind, below: below && below.kind } );

	} );
	for ( const p of use ) if ( ! chain.find( c => c.part === p ) ) unplace( p, 0.2, 'no mating end found' );
	return chain;

}

/** Shift every placed matrix in y so that the aft-most flight part (not removed) sits at y = 0. */
export function normalizeFrame( parts ) {

	let yMin = Infinity;
	for ( const p of parts ) {

		if ( p.flight.removed || ! p.meta.placed || ! p.meta.stack ) continue;
		yMin = Math.min( yMin, p.meta.stack.y0 );

	}

	if ( ! isFinite( yMin ) || Math.abs( yMin ) < 1e-12 ) return 0;
	for ( const p of parts ) {

		if ( ! p.meta.placed ) continue;
		p.assembled = mul( translation( 0, - yMin, 0 ), p.assembled );
		if ( p.meta.stack ) p.meta.stack.y0 -= yMin;
		if ( p.flight.hinge ) p.flight.hinge.pivot = [ p.flight.hinge.pivot[ 0 ], p.flight.hinge.pivot[ 1 ] - yMin, p.flight.hinge.pivot[ 2 ] ];

	}

	return yMin;

}

const bin = ( m, yl ) => Math.min( m.prof.nb - 1, Math.max( 0, Math.floor( yl / m.prof.dy ) ) );

/** Median inner (bore) radius over a part's length. */
export const boreOf = p => p.meta.feat ? p.meta.feat.bore : 0;

/**
 * Stage 2: everything that is not on the stack. flightAft is the lowest non-removed stack part.
 */
export function assembleRest( parts, chain ) {

	const stack = chain.map( c => c.part );
	const flightStack = chain.filter( c => ! c.part.flight.removed && c.part.meta.placed );
	const aft = flightStack.length ? flightStack[ flightStack.length - 1 ] : null;
	const yAft = aft ? aft.part.meta.stack.y0 : 0;
	const rest = parts.filter( p => ! stack.includes( p ) && ! ( p.meta.stack ) );
	const aftBore = aft ? boreOf( aft.part ) : 0;
	const aftR = aft ? aft.part.meta.feat.rMax : 0;
	const aftEnd = aft ? ( aft.flip ? aft.part.meta.ends.top : aft.part.meta.ends.bottom ) : null;
	const aftOuter = aft ? Math.max( aftEnd.rOut, 1e-6 ) : 0;
	const aftInner = aft ? ( aftEnd.rIn || aftBore ) : 0;

	// mount tube: the plain tube whose OD fits inside the aft bore
	const mounts = rest.filter( p => p.role === 'mount' ).sort( ( a, b ) => b.volume - a.volume );
	let mount = null;
	for ( const p of mounts ) {

		if ( ! aft ) break;
		const ro = p.meta.feat.rMax;
		const gap = aftInner - ro;
		if ( gap >= 0 && gap < 0.4 * aftInner ) {

			if ( ! mount ) {

				mount = p;
				setSimple( p, translation( 0, yAft, 0 ), 0.75 + ( gap < 0.2 * aftInner ? 0.1 : 0 ), { kind: 'mount' } );

			}

		}

	}

	for ( const p of mounts ) if ( p !== mount && ! p.meta.stack && ! p.meta.manual ) unplace( p, 0.2, 'second tube that fits the bore' );
	// rings: a ring whose bore matches the mount OD and whose OD fits the aft bore
	const rings = rest.filter( p => p.role === 'ring' ).sort( ( a, b ) => a.meta.L - b.meta.L );
	const ringsMount = [];
	for ( const p of rings ) {

		if ( ! mount || ! aft ) break;
		const clearIn = p.meta.feat.bore - mount.meta.feat.rMax, clearOut = Math.max( aftInner, aftBore ) - p.meta.feat.rMax;
		if ( clearIn >= - 0.05e-3 && clearIn < 0.6e-3 && clearOut >= - 0.15e-3 && clearOut < 1.4e-3 ) ringsMount.push( p );

	}

	if ( mount ) {

		const mt = mount.meta, ym = mount.meta.stack ? mount.meta.stack.y0 : yAft;
		const top = ym + mt.L;
		ringsMount.forEach( ( p, i ) => {

			const n = ringsMount.length;
			const y = n === 1 ? ym : ym + ( top - ym - p.meta.L ) * ( n === 1 ? 0 : i / ( n - 1 ) );
			setSimple( p, translation( 0, y, 0 ), 0.8, { kind: 'mount-ring' } );

		} );

	}

	// fins
	const finParts = rest.filter( p => p.role === 'fin' && p.meta.fin );
	for ( const g of copyGroups( finParts ) ) {

		const n = g.members.length;
		g.members.forEach( ( p, i ) => {

			if ( ! aft ) return unplace( p, 0.2, 'no body to attach to' );
			const th = 2 * Math.PI * i / n;
			const M = mul( rotationAbout( [ 0, 1, 0 ], th ), translation( aftOuter, yAft, 0 ) );
			setSimple( p, M, n >= 2 ? 0.7 : 0.5, { kind: 'fin', n, index: i } );
			p.symmetry = { n, index: i };

		} );

	}

	// collars (hub rings that slide over a tube) and legs on them
	const collars = rest.filter( p => ( p.role === 'ring' || p.role === 'coupler' ) && ! p.meta.stack && ! p.meta.placed && p.meta.axisym && p.meta.feat.bore > 0 );
	for ( const p of collars ) {

		const rb = p.meta.feat.bore, Lc = p.meta.L;
		let found = null;
		const live = parts.filter( q => ! q.flight.removed );
		const yTop = flightStack.length ? Math.max( ...flightStack.map( c => c.part.meta.stack.y0 + c.part.meta.L ) ) : 0;
		for ( let y = yAft; aft && y + Lc <= yTop + 1e-9 && found === null; y += 1e-3 ) {

			let ok = true;
			for ( let t = 0; t <= 4; t ++ ) {

				const ro = stackRadiusAt( live, y + Lc * t / 4 + 1e-6 );
				const cl = rb - ro;
				if ( cl < - 0.1e-3 || cl > 0.7e-3 ) { ok = false; break; }

			}

			if ( ok ) found = y;

		}

		if ( found !== null ) setSimple( p, translation( 0, found, 0 ), 0.65, { kind: 'collar' } );

	}

	// elongated copies (legs) ride with the collar they touched in the file
	const legs = rest.filter( p => p.role === 'leg' );
	for ( const p of legs ) {

		const hub = parts.find( q => q.meta.placed && q.meta.placeKind === 'collar' && q.meta.subassembly !== undefined && q.meta.subassembly === p.meta.subassembly );
		if ( hub ) {

			const rel = mul( invertRigid( hub.display ), p.display );
			setSimple( p, mul( hub.assembled, rel ), Math.min( 0.7, hub.confidence ), { kind: 'on-hub', hub: hub.id } );

		}

	}

	// the interstage sleeve (if any) and the stage below it: grid fins sit on top of that stage, just under the sleeve
	const livePlaced = () => parts.filter( q => ! q.flight.removed && q.meta.placed );
	const sleeveAt = chain.findIndex( ( c, i ) => i > 0 && c.part.meta.placed && isSleeve( c.part ) );
	const hostStage = sleeveAt >= 0 ? chain[ sleeveAt + 1 ] : null;
	const gridfins = rest.filter( p => p.role === 'gridfin' && ! p.meta.manual );
	if ( hostStage && hostStage.part.meta.placed && gridfins.length ) {

		const hs = hostStage.part.meta.stack, yTop = hs.y0 + hostStage.part.meta.L;
		const n = gridfins.length;
		gridfins.forEach( ( p, i ) => {

			const b = localBox( p ), len = Math.max( ...b.ext );
			const yc = yTop - 0.5 * len - 2e-3;
			const rBody = stackRadiusAt( livePlaced(), yc );
			const M = placeOnBody( p, b, 2 * Math.PI * ( i + 0.5 ) / n, yc, rBody + 0.5 * Math.min( ...b.ext ) + 0.2e-3, 'plate' );
			setSimple( p, M, 0.7, { kind: 'grid-fin', n, index: i, host: hostStage.part.id } );
			p.symmetry = { n, index: i };

		} );

	}

	// launch lugs: on the aft body, 180 degrees apart, clear of the leg azimuths
	const lugs = rest.filter( p => p.role === 'lug' && ! p.meta.manual );
	if ( aft && lugs.length ) {

		const as = aft.part.meta.stack, yMid = as.y0 + 0.5 * aft.part.meta.L;
		lugs.forEach( ( p, i ) => {

			const b = localBox( p );
			const rBody = stackRadiusAt( livePlaced(), yMid );
			const M = placeOnBody( p, b, Math.PI * i, yMid, rBody + 0.5 * Math.min( ...b.ext ), 'tube' );
			setSimple( p, M, 0.75, { kind: 'lug', index: i, spacing: lugs.length > 1 ? 180 : 0 } );

		} );

	}

	// small parts that touched a placed part in the file ride with it
	for ( const p of rest.filter( q => q.role === 'decor' && q.triCount > 0 && ! q.meta.manual && ! q.meta.placed ) ) {

		const hit = hostByContact( p, parts.filter( q => q !== p && q.meta.placed && ! q.flight.removed && q.role !== 'decor' ) );
		if ( hit ) {

			const rel = mul( invertRigid( hit.host.display ), p.display );
			setSimple( p, mul( hit.host.assembled, rel ), 0.6 + 0.1 * ( 1 - hit.gap / 0.5e-3 ), { kind: 'on-host', host: hit.host.id, gap: hit.gap } );

		}

	}

	for ( const p of parts ) if ( ! p.meta.placed && ! p.meta.stack && p.meta.placeKind === undefined ) unplace( p, p.role === 'decor' ? 0.1 : 0.3, 'no mating rule found' );
	return { aft, yAft };

}

/** A short plain tube with the same bare rim at both ends: an interstage or coupler sleeve. */
export function isSleeve( p ) {

	const e = endsOf( p );
	return !! e && e.top.open && e.bottom.open && ! e.top.spigot && ! e.bottom.spigot && ! e.top.socket && ! e.bottom.socket && Math.abs( e.top.rOut - e.bottom.rOut ) < 0.3e-3 && p.meta.L < 6 * e.top.rOut;

}

function localBox( p ) {

	const pos = p.positions, lo = [ Infinity, Infinity, Infinity ], hi = [ - Infinity, - Infinity, - Infinity ];
	for ( let i = 0; i < pos.length; i += 3 ) for ( let k = 0; k < 3; k ++ ) { const v = pos[ i + k ]; if ( v < lo[ k ] ) lo[ k ] = v; if ( v > hi[ k ] ) hi[ k ] = v; }
	return { lo, hi, ext: [ 0, 1, 2 ].map( k => hi[ k ] - lo[ k ] ), c: [ 0, 1, 2 ].map( k => ( lo[ k ] + hi[ k ] ) / 2 ) };

}

/**
 * Matrix that lays a small part against the body at azimuth theta: the part's longest axis runs along the body axis,
 * and for a plate its thinnest axis points radially out. `rho` is the radial distance of the part's box centre.
 */
function placeOnBody( p, box, theta, yc, rho, kind ) {

	const e = box.ext;
	const order = [ 0, 1, 2 ].sort( ( a, b ) => e[ b ] - e[ a ] );
	const Lx = order[ 0 ], Tx = kind === 'plate' ? order[ 2 ] : order[ 1 ], Wx = [ 0, 1, 2 ].find( k => k !== Lx && k !== Tx );
	const rh = [ Math.cos( theta ), 0, - Math.sin( theta ) ], up = [ 0, 1, 0 ];
	const cross = ( a, b ) => [ a[ 1 ] * b[ 2 ] - a[ 2 ] * b[ 1 ], a[ 2 ] * b[ 0 ] - a[ 0 ] * b[ 2 ], a[ 0 ] * b[ 1 ] - a[ 1 ] * b[ 0 ] ];
	const img = [ null, null, null ];
	img[ Lx ] = up; img[ Tx ] = rh;
	const even = ( Lx + 1 ) % 3 === Tx; // (L, T, W) is a cyclic order of (x, y, z)
	img[ Wx ] = even ? cross( up, rh ) : cross( rh, up );
	const m = new Float32Array( 16 );
	for ( let c = 0; c < 3; c ++ ) { m[ c * 4 ] = img[ c ][ 0 ]; m[ c * 4 + 1 ] = img[ c ][ 1 ]; m[ c * 4 + 2 ] = img[ c ][ 2 ]; }
	m[ 15 ] = 1;
	const rc = apply( m, box.c );
	m[ 12 ] = rh[ 0 ] * rho - rc[ 0 ]; m[ 13 ] = yc - rc[ 1 ]; m[ 14 ] = rh[ 2 ] * rho - rc[ 2 ];
	void p;
	return m;

}

/** Nearest placed part in the file layout (point to point on samples), within 0.5 mm. */
function hostByContact( p, hosts ) {

	const sample = ( q, M, maxN ) => { const n = q.positions.length / 3, st = Math.max( 1, Math.floor( n / maxN ) ), out = []; for ( let i = 0; i < n; i += st ) out.push( apply( M, [ q.positions[ i * 3 ], q.positions[ i * 3 + 1 ], q.positions[ i * 3 + 2 ] ] ) ); return out; };
	const mine = sample( p, p.display, 200 );
	let best = null;
	for ( const h of hosts ) {

		const pts = sample( h, h.display, 4000 );
		let d2 = Infinity;
		for ( const a of mine ) for ( const b of pts ) { const d = ( a[ 0 ] - b[ 0 ] ) ** 2 + ( a[ 1 ] - b[ 1 ] ) ** 2 + ( a[ 2 ] - b[ 2 ] ) ** 2; if ( d < d2 ) d2 = d; }
		const gap = Math.sqrt( d2 );
		if ( gap < 0.5e-3 && ( ! best || gap < best.gap ) ) best = { host: h, gap };

	}

	return best;

}

function setSimple( p, M, conf, info ) {

	p.assembled = M;
	p.confidence = conf;
	p.meta.placed = conf >= CONF_MIN;
	p.meta.placeKind = info.kind;
	p.meta.placeInfo = info;
	if ( ! p.meta.placed ) p.assembled = new Float32Array( p.display );

}

export { apply, identity };
