// Writes the generated test rockets into samples/generated/. Dimensions are known and exported (SPEC) so the tests can
// compare recovered values. All STL output is binary, millimetres.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname( fileURLToPath( import.meta.url ) );
const outDir = path.resolve( here, '../../samples/generated' );

export const SPEC = {
	// body tube
	bodyRo: 15.0, bodyRi: 14.0, bodyL: 340,
	// nose (tangent ogive) with shoulder
	noseL: 70, noseR: 15.0, shoulderR: 13.8, shoulderL: 20, noseWall: 1.2,
	// fin can: short tube carrying the fins
	canRo: 15.0, canRi: 14.0, canL: 120,
	// mount tube, 24 mm motor
	mountRo: 12.9, mountRi: 12.3, mountL: 90,
	// centering rings
	ringRo: 13.8, ringRi: 13.0, ringT: 4,
	// fins
	nFins: 3, finRoot: 110, finTip: 40, finSpan: 80, finSweep: 70, finT: 2.0,
	// wall of the fin can above the root: fins stand on the can's outer radius
};

// ------------------------------------------------------------------------------------------------ mesh helpers

function polyArea2( pts ) { // signed area of (r, y) polygon, positive counter-clockwise in (r, y)

	let a = 0;
	for ( let i = 0; i < pts.length; i ++ ) { const p = pts[ i ], q = pts[ ( i + 1 ) % pts.length ]; a += p[ 0 ] * q[ 1 ] - q[ 0 ] * p[ 1 ]; }
	return a / 2;

}

/** Revolve a closed (r, y) polygon about the Y axis. Returns triangles as a flat array of 9 floats each. */
export function revolve( poly, nSeg = 72 ) {

	const pts = polyArea2( poly ) < 0 ? poly.slice().reverse() : poly;
	const tris = [];
	const P = ( r, y, k ) => { const a = k / nSeg * Math.PI * 2; return [ r * Math.cos( a ), y, r * Math.sin( a ) ]; };
	for ( let i = 0; i < pts.length; i ++ ) {

		const [ r0, y0 ] = pts[ i ], [ r1, y1 ] = pts[ ( i + 1 ) % pts.length ];
		if ( r0 < 1e-9 && r1 < 1e-9 ) continue;
		for ( let k = 0; k < nSeg; k ++ ) {

			const a = P( r0, y0, k ), b = P( r0, y0, k + 1 ), c = P( r1, y1, k + 1 ), d = P( r1, y1, k );
			if ( r0 < 1e-9 ) tris.push( ...a, ...c, ...d );
			else if ( r1 < 1e-9 ) tris.push( ...a, ...b, ...c );
			else tris.push( ...a, ...b, ...c, ...a, ...c, ...d );

		}

	}

	return orient( tris );

}

function signedVolume( t ) {

	let v = 0;
	for ( let i = 0; i < t.length; i += 9 ) {

		v += t[ i ] * ( t[ i + 4 ] * t[ i + 8 ] - t[ i + 5 ] * t[ i + 7 ] ) - t[ i + 1 ] * ( t[ i + 3 ] * t[ i + 8 ] - t[ i + 5 ] * t[ i + 6 ] ) + t[ i + 2 ] * ( t[ i + 3 ] * t[ i + 7 ] - t[ i + 4 ] * t[ i + 6 ] );

	}

	return v / 6;

}

function orient( t ) {

	if ( signedVolume( t ) >= 0 ) return t;
	const o = t.slice();
	for ( let i = 0; i < o.length; i += 9 ) for ( let k = 0; k < 3; k ++ ) { o[ i + 3 + k ] = t[ i + 6 + k ]; o[ i + 6 + k ] = t[ i + 3 + k ]; }
	return o;

}

function box( x0, x1, y0, y1, z0, z1 ) {

	const v = ( x, y, z ) => [ x, y, z ];
	const c = [ v( x0, y0, z0 ), v( x1, y0, z0 ), v( x1, y1, z0 ), v( x0, y1, z0 ), v( x0, y0, z1 ), v( x1, y0, z1 ), v( x1, y1, z1 ), v( x0, y1, z1 ) ];
	const f = [ [ 0, 3, 2, 1 ], [ 4, 5, 6, 7 ], [ 0, 1, 5, 4 ], [ 2, 3, 7, 6 ], [ 1, 2, 6, 5 ], [ 0, 4, 7, 3 ] ];
	const t = [];
	for ( const q of f ) t.push( ...c[ q[ 0 ] ], ...c[ q[ 1 ] ], ...c[ q[ 2 ] ], ...c[ q[ 0 ] ], ...c[ q[ 2 ] ], ...c[ q[ 3 ] ] );
	return orient( t );

}

/** Extrude a convex polygon in the (u, v) plane by thickness along w, centred on w = 0. */
function prism( poly0, th ) {

	let sa = 0;
	for ( let i = 0; i < poly0.length; i ++ ) { const p = poly0[ i ], q = poly0[ ( i + 1 ) % poly0.length ]; sa += p[ 0 ] * q[ 1 ] - q[ 0 ] * p[ 1 ]; }
	const poly = sa < 0 ? poly0.slice().reverse() : poly0; // counter-clockwise
	const n = poly.length, t = [];
	const A = i => [ poly[ i ][ 0 ], poly[ i ][ 1 ], - th / 2 ], B = i => [ poly[ i ][ 0 ], poly[ i ][ 1 ], th / 2 ];
	for ( let i = 1; i < n - 1; i ++ ) { t.push( ...A( 0 ), ...A( i + 1 ), ...A( i ) ); t.push( ...B( 0 ), ...B( i ), ...B( i + 1 ) ); }
	for ( let i = 0; i < n; i ++ ) { const j = ( i + 1 ) % n; t.push( ...A( i ), ...A( j ), ...B( j ), ...A( i ), ...B( j ), ...B( i ) ); }
	return orient( t );

}

function xform( t, fn ) {

	const o = new Array( t.length );
	for ( let i = 0; i < t.length; i += 3 ) { const p = fn( t[ i ], t[ i + 1 ], t[ i + 2 ] ); o[ i ] = p[ 0 ]; o[ i + 1 ] = p[ 1 ]; o[ i + 2 ] = p[ 2 ]; }
	return o;

}

const translate = ( t, dx, dy, dz ) => xform( t, ( x, y, z ) => [ x + dx, y + dy, z + dz ] );
const rotY = ( t, a ) => xform( t, ( x, y, z ) => [ x * Math.cos( a ) + z * Math.sin( a ), y, - x * Math.sin( a ) + z * Math.cos( a ) ] );

export function writeStl( file, tris ) {

	const n = tris.length / 9, buf = Buffer.alloc( 84 + n * 50 );
	buf.write( 'cad monkey generated rocket', 0 );
	buf.writeUInt32LE( n, 80 );
	for ( let i = 0; i < n; i ++ ) {

		const o = 84 + i * 50;
		const a = tris.slice( i * 9, i * 9 + 9 );
		const ux = a[ 3 ] - a[ 0 ], uy = a[ 4 ] - a[ 1 ], uz = a[ 5 ] - a[ 2 ], vx = a[ 6 ] - a[ 0 ], vy = a[ 7 ] - a[ 1 ], vz = a[ 8 ] - a[ 2 ];
		let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
		const l = Math.hypot( nx, ny, nz ) || 1;
		nx /= l; ny /= l; nz /= l;
		buf.writeFloatLE( nx, o ); buf.writeFloatLE( ny, o + 4 ); buf.writeFloatLE( nz, o + 8 );
		for ( let k = 0; k < 9; k ++ ) buf.writeFloatLE( a[ k ], o + 12 + k * 4 );

	}

	fs.mkdirSync( path.dirname( file ), { recursive: true } );
	fs.writeFileSync( file, buf );

}

// ------------------------------------------------------------------------------------------------ parts (axis +Y, y from 0 at the aft end)

const ogiveR = ( x, L, R ) => { // x from the tip

	const rho = ( R * R + L * L ) / ( 2 * R );
	return Math.sqrt( rho * rho - ( L - x ) * ( L - x ) ) + R - rho;

};

export function partNose( S = SPEC, nSeg = 72 ) {

	const N = 160, total = S.noseL + S.shoulderL;
	const outer = [];
	for ( let i = 0; i <= N; i ++ ) { const x = S.noseL * i / N; outer.push( [ Math.max( 0, ogiveR( x, S.noseL, S.noseR ) ), total - x ] ); } // tip at y = total
	const poly = outer.slice();
	poly.push( [ S.shoulderR, S.shoulderL ], [ S.shoulderR, 0 ], [ S.shoulderR - S.noseWall, 0 ], [ S.shoulderR - S.noseWall, S.shoulderL ] );
	for ( let i = N; i >= 0; i -- ) { const [ r, y ] = outer[ i ]; if ( y >= S.shoulderL ) { const ri = r - S.noseWall; if ( ri > 0.2 ) poly.push( [ ri, y - 0 ] ); } }
	poly.push( [ 0, total - 3 * S.noseWall ] );
	return revolve( poly, nSeg );

}

const tube = ( ro, ri, L, nSeg = 72 ) => revolve( [ [ ri, 0 ], [ ro, 0 ], [ ro, L ], [ ri, L ] ], nSeg );

export function partBody( S = SPEC ) { return tube( S.bodyRo, S.bodyRi, S.bodyL ); }
export function partMount( S = SPEC ) { return tube( S.mountRo, S.mountRi, S.mountL ); }
export function partRing( S = SPEC ) { return tube( S.ringRo, S.ringRi, S.ringT, 72 ); }

function finPolygon( S ) { // in (y along axis, radial u); trailing edge flush with y = 0 on the root, root on the can surface

	const rr = S.canRo;
	return [ [ 0, rr - 0.5 ], [ S.finRoot, rr - 0.5 ], [ S.finRoot, rr ], [ S.finRoot - S.finSweep, rr + S.finSpan ], [ S.finRoot - S.finSweep - S.finTip, rr + S.finSpan ], [ 0, rr ] ];

}

/** One fin as a prism in the XY plane (radial = +X, axial = Y); thickness along Z. Root overlaps the can wall by 0.5 mm. */
export function partFin( S = SPEC ) {

	const poly = finPolygon( S ).map( ( [ y, u ] ) => [ u, y ] );
	// root polygon may be non-convex because of the 0.5 mm overlap strip: build as convex hull of the trapezoid plus strip
	const hull = [ [ S.canRo - 0.5, 0 ], [ S.canRo - 0.5, S.finRoot ], [ S.canRo, S.finRoot ], [ S.canRo + S.finSpan, S.finRoot - S.finSweep ], [ S.canRo + S.finSpan, S.finRoot - S.finSweep - S.finTip ], [ S.canRo, 0 ] ];
	void poly;
	return prism( hull, S.finT );

}

export function partFinCan( S = SPEC ) {

	const t = tube( S.canRo, S.canRi, S.canL );
	let all = t;
	for ( let k = 0; k < S.nFins; k ++ ) all = all.concat( rotY( partFin( S ), k * 2 * Math.PI / S.nFins ) );
	return all;

}

// ------------------------------------------------------------------------------------------------ rocket assemblies

/** Parts as { name, tris } in the assembled layout (mm, axis +Y, y = 0 aft end of the fin can). */
export function assembledParts( S = SPEC, { fins = true } = {} ) {

	const canTop = S.canL, bodyTop = canTop + S.bodyL;
	const parts = [];
	const can = fins ? partFinCan( S ) : tube( S.canRo, S.canRi, S.canL );
	parts.push( { name: 'fincan', tris: can } );
	parts.push( { name: 'body', tris: translate( partBody( S ), 0, canTop, 0 ) } );
	parts.push( { name: 'nose', tris: translate( partNose( S ), 0, bodyTop - S.shoulderL, 0 ) } );
	parts.push( { name: 'mount', tris: translate( partMount( S ), 0, 0, 0 ) } );
	parts.push( { name: 'ring_aft', tris: translate( partRing( S ), 0, 0, 0 ) } );
	parts.push( { name: 'ring_fwd', tris: translate( partRing( S ), 0, S.mountL - S.ringT, 0 ) } );
	return parts;

}

/** The same parts as an exploded layout: columns along +X, each lying along +Y, a 30 mm gap. */
export function explodedParts( S = SPEC, opts ) {

	const ps = assembledParts( S, opts );
	let x = 0;
	return ps.map( p => {

		let mn = [ Infinity, Infinity, Infinity ], mx = [ - Infinity, - Infinity, - Infinity ];
		for ( let i = 0; i < p.tris.length; i += 3 ) for ( let k = 0; k < 3; k ++ ) { mn[ k ] = Math.min( mn[ k ], p.tris[ i + k ] ); mx[ k ] = Math.max( mx[ k ], p.tris[ i + k ] ); }
		const dx = x - mn[ 0 ] - ( mx[ 0 ] - mn[ 0 ] ) / 2 + ( mx[ 0 ] - mn[ 0 ] ) / 2, dy = - mn[ 1 ];
		x += mx[ 0 ] - mn[ 0 ] + 30;
		return { name: p.name, tris: translate( p.tris, dx, dy, 0 ) };

	} );

}

/** Parts plated flat on a bed: each part laid along +X on the z = 0 plane in a row, fins flat. */
export function platedParts( S = SPEC, opts ) {

	const ps = explodedParts( S, opts );
	return ps.map( p => {

		if ( p.name === 'fincan' ) {

			// the can lies on its side with the fins sticking out in the bed plane and one fin pointing up: the bed rotation is about Z
			return { name: p.name, tris: xform( p.tris, ( x, y, z ) => [ y, - x, z ] ) };

		}

		return { name: p.name, tris: xform( p.tris, ( x, y, z ) => [ y, - x, z ] ) };

	} );

}

/** Everything fused into one closed shell: outer envelope revolved with the fins unioned by overlap. */
export function fusedMesh( S = SPEC, { fins = true } = {} ) {

	const canTop = S.canL, bodyTop = canTop + S.bodyL, total = S.noseL;
	const N = 160;
	const outer = [];
	for ( let i = 0; i <= N; i ++ ) { const x = S.noseL * i / N; outer.push( [ Math.max( 0, ogiveR( x, S.noseL, S.noseR ) ), bodyTop + total - x ] ); }
	const poly = [ ...outer, [ S.bodyRo, bodyTop ], [ S.bodyRo, 0 ], [ S.bodyRi, 0 ], [ S.bodyRi, bodyTop ], [ 0, bodyTop ] ];
	// the nose end is capped at the body top; inside is the bore
	let tris = revolve( poly.filter( ( p, i, a ) => ! ( i > 0 && p[ 0 ] === a[ i - 1 ][ 0 ] && p[ 1 ] === a[ i - 1 ][ 1 ] ) ) );
	if ( fins ) for ( let k = 0; k < S.nFins; k ++ ) tris = tris.concat( rotY( partFin( S ), k * 2 * Math.PI / S.nFins ) );
	return tris;

}

export function generate() {

	fs.mkdirSync( outDir, { recursive: true } );
	const files = [];
	const bundle = ( name, parts ) => {

		let all = [];
		for ( const p of parts ) all = all.concat( p.tris );
		const f = path.join( outDir, name );
		writeStl( f, all );
		files.push( f );

	};

	bundle( 'rocket_exploded.stl', explodedParts( SPEC ) );
	bundle( 'rocket_plated.stl', platedParts( SPEC ) );
	writeStl( path.join( outDir, 'rocket_fused.stl' ), fusedMesh( SPEC ) );
	files.push( path.join( outDir, 'rocket_fused.stl' ) );
	bundle( 'rocket_finless.stl', explodedParts( SPEC, { fins: false } ) );
	bundle( 'rocket_nonose.stl', explodedParts( SPEC ).filter( p => p.name !== 'nose' ) );
	bundle( 'rocket_nomount.stl', explodedParts( SPEC ).filter( p => ! [ 'mount', 'ring_aft', 'ring_fwd' ].includes( p.name ) ) );
	return files;

}

if ( process.argv[ 1 ] === fileURLToPath( import.meta.url ) ) console.log( generate().join( '\n' ) );
