import { clusterMesh } from '../import/cluster.js';

// Small generated meshes for the virtual parts a fix would add ( fins, mount tube with rings, lug, nose weight ).
// Model frame: y up along the rocket, y = length - station.

const cat = ( list ) => {

	let n = 0;
	for ( const g of list ) n += g.positions.length;
	const positions = new Float32Array( n ), normals = new Float32Array( n );
	const idx = [];
	let o = 0, base = 0;
	for ( const g of list ) {

		positions.set( g.positions, o ); normals.set( g.normals, o );
		for ( const i of g.indices ) idx.push( i + base );
		o += g.positions.length; base += g.positions.length / 3;

	}

	return { positions, normals, indices: Uint32Array.from( idx ) };

};

/** closed ( r, y ) polygon, counter-clockwise, revolved about y with a hard crease at every corner */
function latheHard( poly, seg = 48 ) {

	const pos = [], nor = [], idx = [];
	for ( let e = 0; e < poly.length; e ++ ) {

		const a = poly[ e ], b = poly[ ( e + 1 ) % poly.length ];
		const dr = b[ 0 ] - a[ 0 ], dy = b[ 1 ] - a[ 1 ], l = Math.hypot( dr, dy ) || 1;
		const nr = dy / l, ny = - dr / l;
		if ( l < 1e-12 ) continue;
		const base = pos.length / 3;
		for ( let j = 0; j <= seg; j ++ ) {

			const ph = j / seg * Math.PI * 2, c = Math.cos( ph ), s = Math.sin( ph );
			pos.push( a[ 0 ] * c, a[ 1 ], a[ 0 ] * s, b[ 0 ] * c, b[ 1 ], b[ 0 ] * s * 1 );
			nor.push( nr * c, ny, nr * s, nr * c, ny, nr * s );

		}

		for ( let j = 0; j < seg; j ++ ) { const i = base + j * 2; idx.push( i, i + 1, i + 2, i + 1, i + 3, i + 2 ); }

	}

	return { positions: new Float32Array( pos ), normals: new Float32Array( nor ), indices: Uint32Array.from( idx ) };

}

/** smooth ( y, r ) profile revolved about y */
function latheSmooth( profile, seg = 32 ) {

	const pos = [], nor = [], idx = [];
	for ( let i = 0; i < profile.length; i ++ ) {

		const a = profile[ Math.max( 0, i - 1 ) ], b = profile[ Math.min( profile.length - 1, i + 1 ) ];
		const dy = b[ 0 ] - a[ 0 ], dr = b[ 1 ] - a[ 1 ], l = Math.hypot( dy, dr ) || 1;
		const ny = - dr / l, nr = dy / l;
		for ( let j = 0; j <= seg; j ++ ) { const ph = j / seg * Math.PI * 2, c = Math.cos( ph ), s = Math.sin( ph ); pos.push( profile[ i ][ 1 ] * c, profile[ i ][ 0 ], profile[ i ][ 1 ] * s ); nor.push( nr * c, ny, nr * s ); }

	}

	for ( let i = 0; i < profile.length - 1; i ++ ) for ( let j = 0; j < seg; j ++ ) { const a = i * ( seg + 1 ) + j, b = a + 1, c = a + seg + 1, d = c + 1; idx.push( a, c, b, b, c, d ); }
	return { positions: new Float32Array( pos ), normals: new Float32Array( nor ), indices: Uint32Array.from( idx ) };

}

/** convex polygon in the xy plane extruded +-thick / 2 along z, flat normals */
function prism( poly, thick ) {

	const pos = [], nor = [], idx = [];
	const add = ( vs, n ) => { const b = pos.length / 3; for ( const v of vs ) { pos.push( ...v ); nor.push( ...n ); } for ( let k = 1; k < vs.length - 1; k ++ ) idx.push( b, b + k, b + k + 1 ); };
	const h = thick / 2;
	add( poly.map( ( p ) => [ p[ 0 ], p[ 1 ], h ] ), [ 0, 0, 1 ] );
	add( poly.map( ( p ) => [ p[ 0 ], p[ 1 ], - h ] ).reverse(), [ 0, 0, - 1 ] );
	for ( let i = 0; i < poly.length; i ++ ) {

		const a = poly[ i ], b = poly[ ( i + 1 ) % poly.length ];
		const e = [ b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ] ], l = Math.hypot( ...e ) || 1;
		add( [ [ a[ 0 ], a[ 1 ], - h ], [ b[ 0 ], b[ 1 ], - h ], [ b[ 0 ], b[ 1 ], h ], [ a[ 0 ], a[ 1 ], h ] ], [ e[ 1 ] / l, - e[ 0 ] / l, 0 ] );

	}

	return { positions: new Float32Array( pos ), normals: new Float32Array( nor ), indices: Uint32Array.from( idx ) };

}

function spinY( g, a ) {

	const c = Math.cos( a ), s = Math.sin( a ), p = new Float32Array( g.positions ), n = new Float32Array( g.normals );
	for ( let i = 0; i < p.length; i += 3 ) {

		const x = p[ i ], z = p[ i + 2 ]; p[ i ] = x * c + z * s; p[ i + 2 ] = - x * s + z * c;
		const nx = n[ i ], nz = n[ i + 2 ]; n[ i ] = nx * c + nz * s; n[ i + 2 ] = - nx * s + nz * c;

	}

	return { positions: p, normals: n, indices: g.indices };

}

function moveBy( g, dx, dy, dz ) {

	const p = new Float32Array( g.positions );
	for ( let i = 0; i < p.length; i += 3 ) { p[ i ] += dx; p[ i + 1 ] += dy; p[ i + 2 ] += dz; }
	return { positions: p, normals: g.normals, indices: g.indices };

}

/**
 * The mesh of what a fix would add, in the model frame, or null.
 * @param {{ kind: string, params: Object }} fix   the same object the app hands to applyFix
 * @param {{ length: number, refRadius: number }} spec
 */
export function fixMesh( fix, spec ) {

	if ( ! fix || ! spec ) return null;
	const L = spec.length, R = spec.refRadius, d = 2 * R, p = fix.params || {};
	if ( fix.kind === 'fins' ) {

		const n = p.n || 3, root = p.rootChord, tip = p.tipChord, span = p.span, sweep = p.sweep, th = Math.max( p.thickness || 0.002, 0.0015 );
		const yL = L - p.s0, yT = L - ( p.s0 + root ), tL = L - ( p.s0 + sweep ), tT = L - ( p.s0 + sweep + tip );
		const poly = [ [ R * 0.96, yL ], [ R + span, tL ], [ R + span, tT ], [ R * 0.96, yT ] ];
		const one = prism( poly, th );
		return cat( Array.from( { length: n }, ( _, k ) => spinY( one, k * 2 * Math.PI / n ) ) );

	}

	if ( fix.kind === 'mount' ) {

		const ri = p.innerDiameter / 2, ro = p.outerDiameter / 2, y0 = L - p.sAft, y1 = y0 + p.length;
		const parts = [ latheHard( [ [ ri, y0 ], [ ro, y0 ], [ ro, y1 ], [ ri, y1 ] ] ) ];
		const rg = p.rings;
		if ( rg && rg.n ) {

			const rr = ( rg.outerDiameter || 1.9 * R ) / 2, t = rg.thickness || 0.004;
			const ys = rg.n === 1 ? [ y0 ] : [ y0, y1 - t ];
			for ( const y of ys ) parts.push( latheHard( [ [ ro, y ], [ rr, y ], [ rr, y + t ], [ ro, y + t ] ] ) );

		}

		return cat( parts );

	}

	if ( fix.kind === 'cluster' ) return clusterMesh( p, L );

	if ( fix.kind === 'lug' ) {

		const r = Math.max( p.innerDiameter * 1.1, 0.03 * d ), len = Math.max( p.length, 0.1 * d ), yc = L - p.s;
		return moveBy( latheHard( [ [ r * 0.45, yc - len / 2 ], [ r, yc - len / 2 ], [ r, yc + len / 2 ], [ r * 0.45, yc + len / 2 ] ], 24 ), R + r * 0.8, 0, 0 );

	}

	if ( fix.kind === 'noseWeight' ) {

		const r = Math.min( 0.75 * R, Math.max( 0.14 * R, Math.cbrt( 3 * p.mass / ( 4 * Math.PI * 11000 ) ) * 2.2 ) ), yc = L - p.s;
		return latheSmooth( Array.from( { length: 17 }, ( _, i ) => { const a = Math.PI * i / 16; return [ yc - r * Math.cos( a ), r * Math.sin( a ) ]; } ), 28 );

	}

	return null;

}
