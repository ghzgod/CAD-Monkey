// Generated cluster motor mount: N identical motor tubes in a ring (optionally one in the centre), a centering plate at
// each end of the bundle and a thrust ring (the forward plate has smaller holes than the bores). Sized to the rocket's
// inner body diameter. Units metres. Model frame: y up the rocket, x and z lateral.
import { portSets } from '../physics/cluster.js';

export const STD_MOTORS = [ 13, 18, 24 ]; // mm
export const CLUSTER_WALL = 1.2e-3; // printed tube wall
export const CLUSTER_CLEARANCE = 0.3e-3; // bore over the motor diameter, same as the single mount fix
export const CLUSTER_BODY_GAP = 0.2e-3; // each side, between the bundle and the body bore
export const PLATE_T = 3e-3; // each centering plate
export const THRUST_LIP = 1.0e-3; // the forward plate's holes are this much smaller in radius than the bore

/**
 * The best balanced cluster of one motor size that fits a body bore: tubes touch (the walls fuse), a ring of n tubes
 * with or without one in the centre. Returns null when no cluster of two or more fits.
 * "Best" is the most total motor cross-section (N x diameter squared), then the tighter bundle.
 */
export function layoutCluster( bodyInnerDiameter, { wall = CLUSTER_WALL, clearance = CLUSTER_CLEARANCE, gap = CLUSTER_BODY_GAP, sizes = STD_MOTORS } = {} ) {

	const ri = bodyInnerDiameter / 2 - gap;
	let best = null;
	for ( const d of sizes ) {

		const bore = d / 1000 + clearance, tube = bore + 2 * wall;
		for ( const centre of [ false, true ] ) {

			for ( let n = 2; n <= 12; n ++ ) {

				if ( centre && n < 3 ) continue;
				const R = Math.max( tube / ( 2 * Math.sin( Math.PI / n ) ), centre ? tube : 0 );
				const reach = R + tube / 2;
				if ( reach > ri + 1e-9 ) continue;
				const N = n + ( centre ? 1 : 0 );
				const score = N * d * d;
				if ( ! best || score > best.score + 1e-9 || ( Math.abs( score - best.score ) < 1e-9 && R < best.R ) ) best = { d, bore, tube, n, centre, N, R, reach, score, margin: ri - reach };

			}

		}

	}

	return best;

}

/** Ports of a layout: [{ x, z, r (bore radius), depth }], the centre one first. */
export function layoutPorts( lay, depth ) {

	const out = [];
	if ( lay.centre ) out.push( { x: 0, z: 0, r: lay.bore / 2, depth } );
	for ( let k = 0; k < lay.n; k ++ ) { const a = 2 * Math.PI * k / lay.n; out.push( { x: lay.R * Math.cos( a ), z: lay.R * Math.sin( a ), r: lay.bore / 2, depth } ); }
	return out;

}

/**
 * The cluster fix for a body, or null. libIndex (motor library index) sets the tube length: the longest motor of that
 * diameter on offer. sAft is the station of the aft end of the mount, m from the nose tip.
 */
export function clusterFix( bodyInnerDiameter, sAft, libIndex, opts = {} ) {

	const lay = layoutCluster( bodyInnerDiameter, opts );
	if ( ! lay ) return null;
	let motorLen = 0;
	for ( const m of libIndex || [] ) if ( Math.abs( m.diameter - lay.d / 1000 ) < 5e-5 ) motorLen = Math.max( motorLen, m.length );
	if ( ! motorLen ) motorLen = lay.d === 13 ? 0.07 : lay.d === 18 ? 0.07 : 0.1;
	const depth = motorLen + 1e-3; // room for the motor plus a millimetre
	const length = depth + PLATE_T + PLATE_T; // aft plate, motor space, forward plate (the thrust ring)
	const ports = layoutPorts( lay, depth );
	return {
		kind: 'cluster',
		params: {
			motor: lay.d, count: lay.N, n: lay.n, centre: lay.centre, R: lay.R,
			innerDiameter: lay.bore, outerDiameter: lay.tube, wall: opts.wall || CLUSTER_WALL,
			length, depth, sAft, ports,
			plate: { thickness: PLATE_T, outerDiameter: bodyInnerDiameter - 2 * CLUSTER_BODY_GAP },
			thrustRing: { thickness: PLATE_T, openDiameter: lay.bore - 2 * THRUST_LIP },
			bodyInnerDiameter,
		}
	};

}

/** "Cluster mount, 3 x 13 mm" */
export const clusterLabel = ( p ) => 'Cluster mount, ' + p.count + ' x ' + p.motor + ' mm';

/** mount record for the physics spec: the single-mount fields plus the ports */
export function clusterMount( p ) {

	return { sAft: p.sAft, innerDiameter: p.innerDiameter, length: p.depth, wall: p.wall, ports: p.ports.map( q => ( { ...q } ) ), cluster: true };

}

/** solid mass and the centre of mass (model y of the aft end = 0 upward) of the printed cluster, filament density rho kg/m3 */
export function clusterMass( p, rho ) {

	const N = p.ports.length, ro = p.outerDiameter / 2, ri = p.innerDiameter / 2, t = p.plate.thickness, tr = p.thrustRing.thickness;
	const Rp = p.plate.outerDiameter / 2, rOpen = p.thrustRing.openDiameter / 2;
	const tubeLen = p.length - t - tr; // tubes run between the plates
	const parts = [
		{ v: N * Math.PI * ( ro * ro - ri * ri ) * tubeLen, y: t + tubeLen / 2 },
		{ v: Math.PI * Rp * Rp * t - N * Math.PI * ri * ri * t, y: t / 2 },
		{ v: Math.PI * Rp * Rp * tr - N * Math.PI * rOpen * rOpen * tr, y: p.length - tr / 2 },
	];
	let v = 0, c = 0;
	for ( const q of parts ) { v += q.v; c += q.v * q.y; }
	return { mass: v * rho, volume: v, cy: v > 0 ? c / v : p.length / 2 };

}

// ------------------------------------------------------------------------------------------ meshes

/** hard-creased lathe of a closed ( r, y ) polygon */
function lathe( poly, seg ) {

	const pos = [], nor = [], idx = [];
	for ( let e = 0; e < poly.length; e ++ ) {

		const a = poly[ e ], b = poly[ ( e + 1 ) % poly.length ];
		const dr = b[ 0 ] - a[ 0 ], dy = b[ 1 ] - a[ 1 ], l = Math.hypot( dr, dy );
		if ( l < 1e-12 ) continue;
		const nr = dy / l, ny = - dr / l, base = pos.length / 3;
		for ( let j = 0; j <= seg; j ++ ) {

			const ph = j / seg * Math.PI * 2, c = Math.cos( ph ), s = Math.sin( ph );
			pos.push( a[ 0 ] * c, a[ 1 ], a[ 0 ] * s, b[ 0 ] * c, b[ 1 ], b[ 0 ] * s );
			nor.push( nr * c, ny, nr * s, nr * c, ny, nr * s );

		}

		for ( let j = 0; j < seg; j ++ ) { const i = base + j * 2; idx.push( i, i + 1, i + 2, i + 1, i + 3, i + 2 ); }

	}

	return { positions: pos, normals: nor, indices: idx };

}

const segIntersect = ( a, b, c, d ) => { // proper crossing of segments ab and cd (shared endpoints do not count)

	const o = ( p, q, r ) => ( q[ 0 ] - p[ 0 ] ) * ( r[ 1 ] - p[ 1 ] ) - ( q[ 1 ] - p[ 1 ] ) * ( r[ 0 ] - p[ 0 ] );
	const d1 = o( a, b, c ), d2 = o( a, b, d ), d3 = o( c, d, a ), d4 = o( c, d, b );
	return ( ( d1 > 1e-18 && d2 < - 1e-18 ) || ( d1 < - 1e-18 && d2 > 1e-18 ) ) && ( ( d3 > 1e-18 && d4 < - 1e-18 ) || ( d3 < - 1e-18 && d4 > 1e-18 ) );

};

const area2 = ( p ) => { let s = 0; for ( let i = 0; i < p.length; i ++ ) { const a = p[ i ], b = p[ ( i + 1 ) % p.length ]; s += a[ 0 ] * b[ 1 ] - b[ 0 ] * a[ 1 ]; } return s; };

/**
 * Triangulate a disc with circular holes (all inside, none touching): holes are bridged into the outline by the
 * shortest segment that crosses nothing, then the weakly simple polygon is ear clipped. Returns { pts, tris } (2D).
 */
export function triangulateDisc( outerR, holes, nOuter = 72, nHole = 36 ) {

	let poly = Array.from( { length: nOuter }, ( _, k ) => [ outerR * Math.cos( 2 * Math.PI * k / nOuter ), outerR * Math.sin( 2 * Math.PI * k / nOuter ) ] ); // ccw
	const ring = holes.map( h => Array.from( { length: nHole }, ( _, k ) => [ h.x + h.r * Math.cos( - 2 * Math.PI * k / nHole ), h.z + h.r * Math.sin( - 2 * Math.PI * k / nHole ) ] ) ); // cw
	const left = ring.map( ( r, i ) => i );
	while ( left.length ) {

		let best = null;
		for ( const hi of left ) {

			for ( let i = 0; i < poly.length; i ++ ) for ( let j = 0; j < ring[ hi ].length; j ++ ) {

				const d = Math.hypot( poly[ i ][ 0 ] - ring[ hi ][ j ][ 0 ], poly[ i ][ 1 ] - ring[ hi ][ j ][ 1 ] );
				if ( best && d >= best.d ) continue;
				const A = poly[ i ], B = ring[ hi ][ j ];
				let ok = true;
				for ( let e = 0; e < poly.length && ok; e ++ ) if ( segIntersect( A, B, poly[ e ], poly[ ( e + 1 ) % poly.length ] ) ) ok = false;
				for ( const o of left ) for ( let e = 0; e < ring[ o ].length && ok; e ++ ) if ( segIntersect( A, B, ring[ o ][ e ], ring[ o ][ ( e + 1 ) % ring[ o ].length ] ) ) ok = false;
				if ( ok ) best = { d, hi, i, j };

			}

		}

		const { hi, i, j } = best;
		const h = ring[ hi ], seq = [];
		for ( let k = 0; k <= h.length; k ++ ) seq.push( h[ ( j + k ) % h.length ] );
		poly = [ ...poly.slice( 0, i + 1 ), ...seq, poly[ i ], ...poly.slice( i + 1 ) ];
		left.splice( left.indexOf( hi ), 1 );

	}

	// ear clipping on indices into poly
	const n = poly.length, next = Array.from( { length: n }, ( _, k ) => ( k + 1 ) % n ), prev = Array.from( { length: n }, ( _, k ) => ( k + n - 1 ) % n );
	const cross = ( a, b, c ) => ( b[ 0 ] - a[ 0 ] ) * ( c[ 1 ] - a[ 1 ] ) - ( b[ 1 ] - a[ 1 ] ) * ( c[ 0 ] - a[ 0 ] );
	const same = ( a, b ) => Math.abs( a[ 0 ] - b[ 0 ] ) < 1e-12 && Math.abs( a[ 1 ] - b[ 1 ] ) < 1e-12;
	const tris = [];
	let remaining = n, cur = 0, guard = 0;
	while ( remaining > 3 && guard ++ < n * n * 2 ) {

		const a = prev[ cur ], b = cur, c = next[ cur ];
		const A = poly[ a ], B = poly[ b ], C = poly[ c ];
		let ear = cross( A, B, C ) > 1e-18;
		if ( ear ) {

			for ( let k = next[ c ]; k !== a && ear; k = next[ k ] ) {

				const P = poly[ k ];
				if ( same( P, A ) || same( P, B ) || same( P, C ) ) continue;
				if ( cross( A, B, P ) >= - 1e-18 && cross( B, C, P ) >= - 1e-18 && cross( C, A, P ) >= - 1e-18 ) ear = false;

			}

		}

		if ( ear ) { tris.push( [ a, b, c ] ); next[ a ] = c; prev[ c ] = a; remaining --; cur = c; } else cur = next[ cur ];

	}

	if ( remaining === 3 ) { const a = prev[ cur ], c = next[ cur ]; if ( cross( poly[ a ], poly[ cur ], poly[ c ] ) > 1e-18 ) tris.push( [ a, cur, c ] ); }
	return { pts: poly, tris, area: area2( poly ) / 2 };

}

/** a flat plate with round holes: faces at y0 and y1, edges around the outside and each hole */
function plate( outerR, holes, y0, y1 ) {

	const T = triangulateDisc( outerR, holes );
	const pos = [], nor = [], idx = [];
	const face = ( y, ny, flip ) => {

		const base = pos.length / 3;
		for ( const p of T.pts ) { pos.push( p[ 0 ], y, p[ 1 ] ); nor.push( 0, ny, 0 ); }
		for ( const t of T.tris ) flip ? idx.push( base + t[ 0 ], base + t[ 1 ], base + t[ 2 ] ) : idx.push( base + t[ 0 ], base + t[ 2 ], base + t[ 1 ] );

	};

	face( y1, 1, false ); face( y0, - 1, true );
	const wall = ( pts, outward ) => {

		const m = pts.length, base = pos.length / 3;
		for ( let k = 0; k <= m; k ++ ) {

			const p = pts[ k % m ], c = p[ 0 ], s = p[ 1 ], l = Math.hypot( c, s ) || 1;
			void l;
			pos.push( p[ 0 ], y0, p[ 1 ], p[ 0 ], y1, p[ 1 ] );

		}

		for ( let k = 0; k < m; k ++ ) {

			const a = pts[ k ], b = pts[ ( k + 1 ) % m ], ex = b[ 0 ] - a[ 0 ], ez = b[ 1 ] - a[ 1 ], e = Math.hypot( ex, ez ) || 1;
			const nx = ez / e * outward, nz = - ex / e * outward;
			nor.push( nx, 0, nz, nx, 0, nz );
			const i = base + k * 2;
			idx.push( i, i + 1, i + 2, i + 1, i + 3, i + 2 );

		}

		nor.push( nor[ nor.length - 6 ], 0, nor[ nor.length - 4 ], nor[ nor.length - 6 ], 0, nor[ nor.length - 4 ] );

	};

	// the ccw outline is the outer circle, the holes are the clockwise circles; rebuild them for the side walls
	const outer = Array.from( { length: 72 }, ( _, k ) => [ outerR * Math.cos( 2 * Math.PI * k / 72 ), outerR * Math.sin( 2 * Math.PI * k / 72 ) ] );
	wall( outer, 1 );
	for ( const h of holes ) wall( Array.from( { length: 36 }, ( _, k ) => [ h.x + h.r * Math.cos( - 2 * Math.PI * k / 36 ), h.z + h.r * Math.sin( - 2 * Math.PI * k / 36 ) ] ), 1 );
	return { positions: pos, normals: nor, indices: idx };

}

function shift( g, dx, dy, dz ) {

	const p = g.positions.slice();
	for ( let i = 0; i < p.length; i += 3 ) { p[ i ] += dx; p[ i + 1 ] += dy; p[ i + 2 ] += dz; }
	return { positions: p, normals: g.normals, indices: g.indices };

}

function join( list ) {

	const positions = [], normals = [], indices = [];
	for ( const g of list ) {

		const base = positions.length / 3;
		for ( const v of g.positions ) positions.push( v );
		for ( const v of g.normals ) normals.push( v );
		for ( const i of g.indices ) indices.push( i + base );

	}

	return { positions: Float32Array.from( positions ), normals: Float32Array.from( normals ), indices: Uint32Array.from( indices ) };

}

/** the printed cluster mount in the model frame: tubes, aft centering plate, forward plate (thrust ring). L = rocket length */
export function clusterMesh( p, L ) {

	const y0 = L - p.sAft, ro = p.outerDiameter / 2, ri = p.innerDiameter / 2, t = p.plate.thickness, tr = p.thrustRing.thickness;
	const tubeLen = p.length - t - tr;
	const list = [];
	for ( const q of p.ports ) list.push( shift( lathe( [ [ ri, 0 ], [ ro, 0 ], [ ro, tubeLen ], [ ri, tubeLen ] ], 32 ), q.x, y0 + t, q.z ) );
	list.push( shift( plate( p.plate.outerDiameter / 2, p.ports.map( q => ( { x: q.x, z: q.z, r: ri } ) ), 0, t ), 0, y0, 0 ) );
	list.push( shift( plate( p.plate.outerDiameter / 2, p.ports.map( q => ( { x: q.x, z: q.z, r: p.thrustRing.openDiameter / 2 } ) ), 0, tr ), 0, y0 + p.length - tr, 0 ) );
	return join( list );

}

/** the motor casings seated in the mount's ports, model frame ( len metres long, aft end just proud of the aft plate ) */
export function clusterMotorsMesh( p, L, len = 0.045 ) {

	const y0 = L - p.sAft, r = p.motor / 2000;
	return join( p.ports.map( q => shift( lathe( [ [ 0, 0 ], [ r, 0 ], [ r, len ], [ 0, len ] ], 28 ), q.x, y0 - 0.0005, q.z ) ) );

}

/** binary STL bytes of a mesh ({ positions, indices } in metres), written in millimetres */
export function binaryStl( mesh, name = 'cluster_mount' ) {

	const idx = mesh.indices, n = idx.length / 3;
	const buf = new ArrayBuffer( 84 + 50 * n ), dv = new DataView( buf );
	const head = ( 'CAD Monkey ' + name ).slice( 0, 79 );
	for ( let i = 0; i < head.length; i ++ ) dv.setUint8( i, head.charCodeAt( i ) );
	dv.setUint32( 80, n, true );
	const P = mesh.positions;
	for ( let t = 0; t < n; t ++ ) {

		const a = idx[ t * 3 ] * 3, b = idx[ t * 3 + 1 ] * 3, c = idx[ t * 3 + 2 ] * 3;
		const ux = P[ b ] - P[ a ], uy = P[ b + 1 ] - P[ a + 1 ], uz = P[ b + 2 ] - P[ a + 2 ], vx = P[ c ] - P[ a ], vy = P[ c + 1 ] - P[ a + 1 ], vz = P[ c + 2 ] - P[ a + 2 ];
		let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
		const l = Math.hypot( nx, ny, nz ) || 1; nx /= l; ny /= l; nz /= l;
		const o = 84 + t * 50;
		dv.setFloat32( o, nx, true ); dv.setFloat32( o + 4, ny, true ); dv.setFloat32( o + 8, nz, true );
		[ a, b, c ].forEach( ( v, k ) => { for ( let q = 0; q < 3; q ++ ) dv.setFloat32( o + 12 + k * 12 + q * 4, P[ v + q ] * 1000, true ); } );

	}

	return new Uint8Array( buf );

}

/** balanced motor counts of a cluster fix */
export const clusterCounts = ( p ) => Array.from( portSets( p.ports ).keys() ).sort( ( a, b ) => a - b );
