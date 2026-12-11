// Flight configuration: which parts come off before flight, and which swing on hinges.
import { apply, mul, rotationAbout } from './mat.js';
import { stackRadiusAt } from './assemble.js';

const DEG = Math.PI / 180;

/** Matrix that takes a part from its assembled (stowed) pose to its flight pose. */
export function flightMatrix( part ) {

	const h = part.flight.hinge;
	if ( ! h ) return part.assembled;
	return mul( rotationAbout( h.axis, h.deployed - h.stowed, h.pivot ), part.assembled );

}

/**
 * Twist-off section. Evidence: (a) bayonet lugs on a short end shoulder, (b) a bulkhead across the bore of a short
 * piece at the aft end of the stack while a narrower tube is held back inside. Sets flight.removed and records why.
 */
export function detectRemovable( parts, chain ) {

	const out = [];
	if ( ! chain.length ) return out;
	const last = chain[ chain.length - 1 ].part;
	for ( const c of chain ) {

		const p = c.part, m = p.meta;
		if ( ! m.axisym || ! m.feat ) continue;
		const evidence = [];
		let score = 0;
		if ( m.bulkhead ) { evidence.push( 'bulkhead across the bore' ); score += 0.45; }
		if ( m.bells >= 5 ) { evidence.push( m.bells + ' engine bells' ); score += 0.35; }
		if ( m.bayonet ) { evidence.push( 'bayonet lugs on a short shoulder' ); score += 0.4; }
		const short = m.L < 1.6 * 2 * m.feat.rMax;
		if ( short ) score += 0.1;
		const atAft = p === last;
		if ( atAft ) score += 0.1;
		const inner = parts.some( q => q.role === 'mount' );
		if ( inner && m.bulkhead ) { evidence.push( 'covers the motor mount bore' ); score += 0.1; }
		if ( score >= 0.55 && atAft && short ) {

			p.flight.removed = true;
			p.meta.flightWhy = { removed: evidence.join(', '), confidence: Math.min( 0.95, score ) };
			out.push( p );

		}

	}

	return out;

}

function principal( pts ) { // principal axis of a point cloud, unit vector

	const n = pts.length / 3;
	let cx = 0, cy = 0, cz = 0;
	for ( let i = 0; i < n; i ++ ) { cx += pts[ i * 3 ]; cy += pts[ i * 3 + 1 ]; cz += pts[ i * 3 + 2 ]; }
	cx /= n; cy /= n; cz /= n;
	let v = [ 0.577, 0.577, 0.577 ];
	for ( let it = 0; it < 30; it ++ ) {

		let a = 0, b = 0, c = 0;
		for ( let i = 0; i < n; i ++ ) {

			const x = pts[ i * 3 ] - cx, y = pts[ i * 3 + 1 ] - cy, z = pts[ i * 3 + 2 ] - cz, d = x * v[ 0 ] + y * v[ 1 ] + z * v[ 2 ];
			a += x * d; b += y * d; c += z * d;

		}

		const l = Math.hypot( a, b, c ) || 1;
		v = [ a / l, b / l, c / l ];

	}

	return { axis: v, centre: [ cx, cy, cz ] };

}

function sample( pos, M, maxN ) {

	const n = pos.length / 3, st = Math.max( 1, Math.floor( n / maxN ) ), out = [];
	for ( let i = 0; i < n; i += st ) out.push( ...apply( M, [ pos[ i * 3 ], pos[ i * 3 + 1 ], pos[ i * 3 + 2 ] ] ) );
	return Float32Array.from( out );

}

/**
 * Hinges for parts classed 'leg'. For each leg (in the stowed, assembled pose): the pivot is the centre of the pin
 * cylinders at one end, else the end of the leg nearest the axis; the axis is tangent to the body (or the pin axis
 * when a pin is long enough to define one). The deployed angle is where the leg first runs into the body or the hub;
 * if nothing stops it, 110 degrees at low confidence.
 */
export function detectHinges( parts ) {

	const legs = parts.filter( p => p.role === 'leg' && p.meta.placed );
	const solids = parts.filter( p => ! p.flight.removed && p.meta.placed && p.role !== 'leg' );
	const res = [];
	for ( const leg of legs ) {

		const M = leg.assembled;
		const pts = sample( leg.positions, M, 3000 );
		let { axis: l0, centre } = principal( pts );
		if ( Math.abs( l0[ 1 ] ) > 0.7 ) l0 = [ 0, Math.sign( l0[ 1 ] ), 0 ]; // a stowed leg stands along the body: take its ends along the body axis
		const radial = [ centre[ 0 ], 0, centre[ 2 ] ];
		let rl = Math.hypot( radial[ 0 ], radial[ 2 ] );
		if ( rl < 1e-6 ) { radial[ 0 ] = 1; rl = 1; }
		const rh = [ radial[ 0 ] / rl, 0, radial[ 2 ] / rl ];
		// the ends of the leg along its long axis
		let lo = Infinity, hi = - Infinity;
		const proj = [];
		for ( let i = 0; i < pts.length; i += 3 ) { const d = ( pts[ i ] - centre[ 0 ] ) * l0[ 0 ] + ( pts[ i + 1 ] - centre[ 1 ] ) * l0[ 1 ] + ( pts[ i + 2 ] - centre[ 2 ] ) * l0[ 2 ]; proj.push( d ); lo = Math.min( lo, d ); hi = Math.max( hi, d ); }
		const lenL = hi - lo;
		const endRad = which => { let s = 0, n = 0; const t = which === 'lo' ? lo + 0.12 * lenL : hi - 0.12 * lenL; for ( let i = 0; i < proj.length; i ++ ) if ( which === 'lo' ? proj[ i ] <= t : proj[ i ] >= t ) { s += Math.hypot( pts[ i * 3 ], pts[ i * 3 + 2 ] ); n ++; } return s / Math.max( 1, n ); };
		// pins: small solid cylinders among the leg's components, near an end
		let pivotEnd = endRad( 'lo' ) <= endRad( 'hi' ) ? 'lo' : 'hi';
		// the hinge is at the end that touches the hub ring the leg stands on
		const hub = parts.find( q => q.meta.placed && q.meta.placeKind === 'collar' && q.meta.subassembly !== undefined && q.meta.subassembly === leg.meta.subassembly );
		if ( hub ) {

			const hp = sample( hub.positions, hub.assembled, 800 );
			let hy = 0;
			for ( let i = 0; i < hp.length; i += 3 ) hy += ( hp[ i ] - centre[ 0 ] ) * l0[ 0 ] + ( hp[ i + 1 ] - centre[ 1 ] ) * l0[ 1 ] + ( hp[ i + 2 ] - centre[ 2 ] ) * l0[ 2 ];
			hy /= hp.length / 3;
			pivotEnd = Math.abs( hy - lo ) <= Math.abs( hy - hi ) ? 'lo' : 'hi';

		}

		let pinFound = false, pivot = null;
		const pinPts = ( leg.meta.compInfo || [] ).filter( c => c.pin ).map( c => apply( M, c.local ) );
		if ( pinPts.length ) {

			const endOf = q => ( ( q[ 0 ] - centre[ 0 ] ) * l0[ 0 ] + ( q[ 1 ] - centre[ 1 ] ) * l0[ 1 ] + ( q[ 2 ] - centre[ 2 ] ) * l0[ 2 ] );
			const near = pinPts.filter( q => { const d = endOf( q ); return pivotEnd === 'lo' ? d < lo + 0.25 * lenL : d > hi - 0.25 * lenL; } );
			if ( near.length ) { pinFound = true; pivot = [ 0, 1, 2 ].map( k => near.reduce( ( s, q ) => s + q[ k ], 0 ) / near.length ); }

		}

		if ( ! pivot ) {

			const t = pivotEnd === 'lo' ? lo : hi, sel = [];
			for ( let i = 0; i < proj.length; i ++ ) if ( Math.abs( proj[ i ] - t ) < 0.03 * lenL ) sel.push( i );
			pivot = [ 0, 1, 2 ].map( k => sel.reduce( ( s, i ) => s + pts[ i * 3 + k ], 0 ) / Math.max( 1, sel.length ) );

		}

		const along = pivotEnd === 'lo' ? l0 : l0.map( v => - v ); // from pivot toward the foot
		// tangent axis
		let ax = [ 0, 1, 0 ].map( ( _, k ) => [ 0, 1, 0 ][ ( k + 1 ) % 3 ] * rh[ ( k + 2 ) % 3 ] - [ 0, 1, 0 ][ ( k + 2 ) % 3 ] * rh[ ( k + 1 ) % 3 ] ); // up x radial
		const al = Math.hypot( ...ax ) || 1;
		ax = ax.map( v => v / al );
		// orient so that +angle moves the foot outward
		const foot = [ pivot[ 0 ] + along[ 0 ] * lenL, pivot[ 1 ] + along[ 1 ] * lenL, pivot[ 2 ] + along[ 2 ] * lenL ];
		const probe = apply( rotationAbout( ax, 0.2, pivot ), foot );
		if ( ( probe[ 0 ] - foot[ 0 ] ) * rh[ 0 ] + ( probe[ 2 ] - foot[ 2 ] ) * rh[ 2 ] < 0 ) ax = ax.map( v => - v );
		// stowed angle of the leg (long axis against the body axis), for the record
		const stowedAng = Math.acos( Math.max( - 1, Math.min( 1, along[ 1 ] ) ) );
		// stop search
		const probePts = sample( leg.positions, M, 700 );
		const free = [];
		for ( let i = 0; i < probePts.length; i += 3 ) if ( Math.hypot( probePts[ i ] - pivot[ 0 ], probePts[ i + 1 ] - pivot[ 1 ], probePts[ i + 2 ] - pivot[ 2 ] ) > 0.12 * lenL ) free.push( probePts[ i ], probePts[ i + 1 ], probePts[ i + 2 ] );
		let stop = null;
		for ( let a = 4 * DEG; a <= 175 * DEG && stop === null; a += 1 * DEG ) {

			const R = rotationAbout( ax, a, pivot );
			let hit = 0;
			for ( let i = 0; i < free.length; i += 3 ) {

				const q = apply( R, [ free[ i ], free[ i + 1 ], free[ i + 2 ] ] );
				const r = Math.hypot( q[ 0 ], q[ 2 ] ), ro = stackRadiusAt( solids, q[ 1 ] );
				if ( ro > 0 && r < ro - 0.4e-3 ) hit ++;

			}

			if ( hit >= 3 ) stop = a;

		}

		let deployed, conf, why;
		if ( stop !== null && stop > 20 * DEG ) { deployed = stop - 1 * DEG; conf = 0.7; why = 'rests against the body at ' + ( deployed / DEG ).toFixed( 1 ) + ' deg'; } else {

			// no stop: the legs stand the rocket on the pad, so the feet end at least 15 mm below the aft end of the mount
			const mount = parts.find( q => q.role === 'mount' && q.meta.placed && ! q.flight.removed );
			const stackYs = parts.filter( q => q.meta.stack && q.meta.placed && ! q.flight.removed ).map( q => q.meta.stack.y0 );
			const yAftEnd = mount ? mount.assembled[ 13 ] : ( stackYs.length ? Math.min( ...stackYs ) : 0 );
			const target = yAftEnd - 15e-3;
			let found = null;
			for ( let a = 30 * DEG; a <= 175 * DEG && found === null; a += 0.5 * DEG ) {

				const R = rotationAbout( ax, a, pivot );
				let ymin = Infinity;
				for ( let i = 0; i < probePts.length; i += 3 ) ymin = Math.min( ymin, apply( R, [ probePts[ i ], probePts[ i + 1 ], probePts[ i + 2 ] ] )[ 1 ] );
				if ( ymin <= target ) found = a;

			}

			if ( found !== null ) { deployed = found; conf = 0.6; why = 'no stop; feet 15 mm below the aft end of the mount at ' + ( deployed / DEG ).toFixed( 1 ) + ' deg'; } else {

				// the hinge sits too high for the feet to reach 15 mm below the aft end: open as far as the stance allows,
				// keeping a footprint radius of at least twice the body radius so the rocket does not tip
				const rBody = Math.max( ...parts.filter( q => q.meta.stack && q.meta.placed && ! q.flight.removed ).map( q => q.meta.feat ? q.meta.feat.rMax : 0 ), 1e-6 );
				let pick = 30 * DEG, low = 0;
				for ( let a = 175 * DEG; a >= 30 * DEG; a -= 0.5 * DEG ) {

					const R = rotationAbout( ax, a, pivot );
					let rmax = 0, ymin = Infinity;
					for ( let i = 0; i < probePts.length; i += 3 ) { const q = apply( R, [ probePts[ i ], probePts[ i + 1 ], probePts[ i + 2 ] ] ); rmax = Math.max( rmax, Math.hypot( q[ 0 ], q[ 2 ] ) ); ymin = Math.min( ymin, q[ 1 ] ); }
					if ( rmax >= 2 * rBody ) { pick = a; low = yAftEnd - ymin; break; }

				}

				deployed = pick; conf = 0.4;
				why = 'feet reach only ' + ( low * 1000 ).toFixed( 1 ) + ' mm below the aft end (15 mm wanted): the hinge pin is too high; opened to ' + ( deployed / DEG ).toFixed( 1 ) + ' deg for a stance twice the body radius';

			}
		}

		leg.flight.hinge = { pivot, axis: ax, stowed: 0, deployed };
		leg.meta.hingeInfo = { pinFound, pinCount: pinPts.length, pivotEnd, stowedAxisAngle: stowedAng, confidence: pinFound ? conf : conf * 0.8, why, stop: stop === null ? null : stop / DEG };
		res.push( leg );

	}

	return res;

}
