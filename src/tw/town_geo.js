// Town geometry as plain typed arrays, batched by block and material kind (no GPU, no engine): walls and roofs
// extruded from the footprints, window and storefront glass, road ribbons with lane markings, rail and ballast.
// Everything is built in the yard's z-up metres and turned into the engine's y-up frame ( x, y, z ) -> ( x, z, -y )
// when a buffer is finalised. src/tw/town.js puts the buffers on the GPU.

import { townBuildings, townRoads, townRails, townWater, townRoadEdge, hash2 } from '../town.js';

const { abs, hypot, min, max, floor, ceil, sqrt, cos, sin } = Math;

export const BLOCK = 300;

// material kinds of the item shader ( see items.js )
export const K = { plastic: 0, brick: 6, roof: 7, glass: 8, stucco: 10, wood: 11, stone: 14, trim: 17 };

const lin = ( h ) => { const n = parseInt( h.slice( 1 ), 16 ); return [ Math.pow( ( n >> 16 & 255 ) / 255, 2.2 ), Math.pow( ( n >> 8 & 255 ) / 255, 2.2 ), Math.pow( ( n & 255 ) / 255, 2.2 ) ]; };
const pal = ( list ) => list.map( lin );

const STUCCO = pal( [ '#d9cbb0', '#cdb89e', '#e6dcc6', '#c9b99a', '#d8d0bf', '#bfb39a', '#e2d5b8', '#c7c2b4', '#d4b896', '#b9a88c' ] );
const SIDING = pal( [ '#e8e4d8', '#8a9aa6', '#b7a58a', '#7d8a78', '#a8a39a', '#cfc7b4', '#d9d2c0', '#6f7f8c' ] );
const METAL = pal( [ '#c9c7bd', '#8f9a94', '#a39e8f', '#d8d4c6', '#6f7a7c', '#b3a68a', '#9aa39f' ] );
const SHINGLE = pal( [ '#5a524b', '#6b625a', '#7a6b5c', '#4a4a4c', '#8a7f72', '#5d5048', '#6e4b3c' ] );
const METAL_ROOF = pal( [ '#b8bcbd', '#9ea3a0', '#8c8f8c', '#7a8a85', '#a9a597', '#8a5a40' ] );
const FLAT_ROOF = pal( [ '#9a968c', '#b0aca0', '#d4d1c6', '#8c8a84', '#c4c0b2' ] );
const WHITE = lin( '#ffffff' ), GLASS = lin( '#202830' ), DOOR = lin( '#4a3a30' );
const ASPHALT = pal( [ '#787570', '#6f6c68', '#7d7a74' ] ), ASPHALT_HW = lin( '#6a6864' );
const GRAVEL = lin( '#9a8c74' ), DIRT = lin( '#8c7e68' ), BALLAST = lin( '#7d776c' ), TIE = lin( '#4b3a2e' ), RAIL = lin( '#77736c' );
const LINE_W = lin( '#e8e6dc' ), LINE_Y = lin( '#d9b43a' ), WATER = lin( '#3b4a4e' );

const pick = ( list, h ) => list[ floor( h * list.length ) % list.length ];

// ------------------------------------------------------------------------------------------------ buffers

export class Buf {

	constructor( kind, opts = {} ) {

		this.kind = kind;
		this.p = [];
		this.c = [];
		this.cast = !! opts.cast;
		this.lod = opts.lod || 'main'; // detail | main | simple | always | marks | ties
		this.name = opts.name || '';

	}

	tri( a, b, c, col ) {

		this.p.push( a[ 0 ], a[ 1 ], a[ 2 ], b[ 0 ], b[ 1 ], b[ 2 ], c[ 0 ], c[ 1 ], c[ 2 ] );
		this.c.push( col[ 0 ], col[ 1 ], col[ 2 ], col[ 0 ], col[ 1 ], col[ 2 ], col[ 0 ], col[ 1 ], col[ 2 ] );

	}

	quad( a, b, c, d, col ) { this.tri( a, b, c, col ); this.tri( a, c, d, col ); }

	get tris() { return this.p.length / 9; }

	// y-up arrays with flat normals
	finish() {

		const n = this.p.length / 3, pos = new Float32Array( n * 3 ), nor = new Float32Array( n * 3 );
		const p = this.p;
		for ( let i = 0; i < n; i += 3 ) {

			const o = i * 3;
			const ax = p[ o + 3 ] - p[ o ], ay = p[ o + 4 ] - p[ o + 1 ], az = p[ o + 5 ] - p[ o + 2 ];
			const bx = p[ o + 6 ] - p[ o ], by = p[ o + 7 ] - p[ o + 1 ], bz = p[ o + 8 ] - p[ o + 2 ];
			let x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx;
			const l = hypot( x, y, z );
			if ( l > 1e-20 ) { x /= l; y /= l; z /= l; } else { x = 0; y = 0; z = 1; }
			for ( let k = 0; k < 3; k ++ ) {

				const q = o + k * 3;
				pos[ q ] = p[ q ]; pos[ q + 1 ] = p[ q + 2 ]; pos[ q + 2 ] = - p[ q + 1 ];
				nor[ q ] = x; nor[ q + 1 ] = z; nor[ q + 2 ] = - y;

			}

		}

		return { position: pos, normal: nor, color: new Float32Array( this.c ) };

	}

}

// ------------------------------------------------------------------------------------------------ polygon helpers

// ear clipping of a CCW polygon at height z; falls back to a fan
function capTris( pts, z, buf, col ) {

	const n = pts.length;
	if ( n < 3 ) return;
	const idx = [ ...Array( n ).keys() ];
	const cross = ( a, b, c ) => ( b[ 0 ] - a[ 0 ] ) * ( c[ 1 ] - a[ 1 ] ) - ( b[ 1 ] - a[ 1 ] ) * ( c[ 0 ] - a[ 0 ] );
	const inTri = ( p, a, b, c ) => cross( a, b, p ) >= 0 && cross( b, c, p ) >= 0 && cross( c, a, p ) >= 0;
	let guard = 0;
	while ( idx.length > 3 && guard ++ < 400 ) {

		let clipped = false;
		for ( let i = 0; i < idx.length; i ++ ) {

			const ia = idx[ ( i + idx.length - 1 ) % idx.length ], ib = idx[ i ], ic = idx[ ( i + 1 ) % idx.length ];
			const a = pts[ ia ], b = pts[ ib ], c = pts[ ic ];
			if ( cross( a, b, c ) <= 1e-9 ) continue;
			let ok = true;
			for ( const j of idx ) if ( j !== ia && j !== ib && j !== ic && inTri( pts[ j ], a, b, c ) ) { ok = false; break; }
			if ( ! ok ) continue;
			buf.tri( [ a[ 0 ], a[ 1 ], z ], [ b[ 0 ], b[ 1 ], z ], [ c[ 0 ], c[ 1 ], z ], col );
			idx.splice( i, 1 );
			clipped = true;
			break;

		}

		if ( ! clipped ) break;

	}

	if ( idx.length === 3 ) buf.tri( [ pts[ idx[ 0 ] ][ 0 ], pts[ idx[ 0 ] ][ 1 ], z ], [ pts[ idx[ 1 ] ][ 0 ], pts[ idx[ 1 ] ][ 1 ], z ], [ pts[ idx[ 2 ] ][ 0 ], pts[ idx[ 2 ] ][ 1 ], z ], col );
	else for ( let i = 1; i + 1 < idx.length; i ++ ) buf.tri( [ pts[ idx[ 0 ] ][ 0 ], pts[ idx[ 0 ] ][ 1 ], z ], [ pts[ idx[ i ] ][ 0 ], pts[ idx[ i ] ][ 1 ], z ], [ pts[ idx[ i + 1 ] ][ 0 ], pts[ idx[ i + 1 ] ][ 1 ], z ], col );

}

function wallsOf( pts, z0, z1, buf, col ) {

	for ( let i = 0; i < pts.length; i ++ ) {

		const a = pts[ i ], b = pts[ ( i + 1 ) % pts.length ];
		buf.quad( [ a[ 0 ], a[ 1 ], z0 ], [ b[ 0 ], b[ 1 ], z0 ], [ b[ 0 ], b[ 1 ], z1 ], [ a[ 0 ], a[ 1 ], z1 ], col );

	}

}

// ------------------------------------------------------------------------------------------------ blocks

export class Blocks {

	constructor() { this.map = new Map(); }

	get( x, y ) {

		const i = floor( x / BLOCK ), j = floor( y / BLOCK ), k = i + ',' + j;
		let b = this.map.get( k );
		if ( ! b ) this.map.set( k, b = { i, j, cx: ( i + 0.5 ) * BLOCK, cy: ( j + 0.5 ) * BLOCK, bufs: new Map() } );
		return b;

	}

	buf( blk, name, kind, opts ) {

		let b = blk.bufs.get( name );
		if ( ! b ) blk.bufs.set( name, b = new Buf( kind, { name, ...opts } ) );
		return b;

	}

}

// ------------------------------------------------------------------------------------------------ buildings

function windowsOf( b, blk, B, z0, wallCol ) {

	const pts = b.pts, glass = B.buf( blk, 'glass', K.glass, { lod: 'detail' } ), trim = B.buf( blk, 'door', K.trim, { lod: 'detail' } );
	const commercial = b.type === 1 || b.type === 3;
	if ( b.type === 2 ) return;
	let doorDone = false;
	for ( let i = 0; i < pts.length; i ++ ) {

		const a = pts[ i ], c = pts[ ( i + 1 ) % pts.length ];
		const dx = c[ 0 ] - a[ 0 ], dy = c[ 1 ] - a[ 1 ], L = hypot( dx, dy );
		if ( L < 3 ) continue;
		const ux = dx / L, uy = dy / L, nx = uy, ny = - ux; // outward on a CCW ring
		const at = ( t, z, o = 0.05 ) => [ a[ 0 ] + ux * t + nx * o, a[ 1 ] + uy * t + ny * o, z ];
		const eave = z0 + b.eave;
		if ( commercial && L >= 5 ) {

			const top = min( z0 + 3.1, eave - 0.5 );
			if ( top > z0 + 1.6 ) glass.quad( at( 0.9, z0 + 0.5 ), at( L - 0.9, z0 + 0.5 ), at( L - 0.9, top ), at( 0.9, top ), GLASS );
			for ( let lv = 1; lv < b.levels; lv ++ ) {

				const s0 = z0 + lv * 3.1 + 0.85, s1 = s0 + 1.5;
				if ( s1 < eave - 0.2 ) glass.quad( at( 0.8, s0 ), at( L - 0.8, s0 ), at( L - 0.8, s1 ), at( 0.8, s1 ), GLASS );

			}

			continue;

		}

		const count = max( 0, floor( ( L - 1.2 ) / 3.2 ) );
		const w = 1.0 + 0.5 * hash2( a[ 0 ], a[ 1 ], 5 );
		for ( let lv = 0; lv < b.levels; lv ++ ) {

			const s0 = z0 + lv * 3.1 + 0.95, s1 = s0 + 1.25;
			if ( s1 > eave - 0.15 ) break;
			for ( let k = 0; k < count; k ++ ) {

				const t = ( k + 0.5 ) * L / count;
				if ( lv === 0 && ! doorDone && b.type === 0 && L > 6 && k === 0 && count > 1 ) {

					trim.quad( at( t - 0.5, z0 ), at( t + 0.5, z0 ), at( t + 0.5, z0 + 2.05 ), at( t - 0.5, z0 + 2.05 ), DOOR );
					doorDone = true;
					continue;

				}

				glass.quad( at( t - w / 2, s0 ), at( t + w / 2, s0 ), at( t + w / 2, s1 ), at( t - w / 2, s1 ), GLASS );

			}

		}

	}

}

function roofOf( b, blk, B, z0 ) {

	const h = hash2( b.c[ 0 ], b.c[ 1 ], 9 );
	const eave = z0 + b.eave, top = z0 + b.h;
	let col, kind;
	if ( b.roof === 'flat' ) { kind = K.stone; col = pick( FLAT_ROOF, h ); } else if ( b.type === 2 ) { kind = K.plastic; col = pick( METAL_ROOF, h ); } else if ( h < 0.45 ) { kind = K.roof; col = WHITE; } else { kind = K.stone; col = pick( SHINGLE, h * 3.3 % 1 ); }
	const R = B.buf( blk, 'roof' + kind, kind, { cast: true } );
	const pts = b.pts;
	if ( b.roof === 'flat' ) { capTris( pts, top, R, col ); return; }
	if ( b.roof === 'fan' ) {

		const ap = [ b.c[ 0 ], b.c[ 1 ], top ];
		for ( let i = 0; i < pts.length; i ++ ) {

			const p = pts[ i ], q = pts[ ( i + 1 ) % pts.length ];
			R.tri( [ p[ 0 ], p[ 1 ], eave ], [ q[ 0 ], q[ 1 ], eave ], ap, col );

		}

		return;

	}

	const o = b.box, over = b.type === 2 ? 0.25 : 0.4, pe = b.rise / o.b;
	const w = ( u, v, z ) => [ o.cx + u * o.ux - v * o.uy, o.cy + u * o.uy + v * o.ux, z ];
	const Ao = o.a + over, Bo = o.b + over, ze = eave - pe * over;
	const wall = B.buf( blk, 'wall' + b.wallKind, b.wallKind, { cast: true } );
	if ( b.roof === 'hip' ) {

		const rl = o.a - o.b;
		R.quad( w( - Ao, - Bo, ze ), w( Ao, - Bo, ze ), w( rl, 0, top ), w( - rl, 0, top ), col );
		R.quad( w( Ao, Bo, ze ), w( - Ao, Bo, ze ), w( - rl, 0, top ), w( rl, 0, top ), col );
		R.tri( w( Ao, - Bo, ze ), w( Ao, Bo, ze ), w( rl, 0, top ), col );
		R.tri( w( - Ao, Bo, ze ), w( - Ao, - Bo, ze ), w( - rl, 0, top ), col );

	} else {

		R.quad( w( - Ao, - Bo, ze ), w( Ao, - Bo, ze ), w( Ao, 0, top ), w( - Ao, 0, top ), col );
		R.quad( w( Ao, Bo, ze ), w( - Ao, Bo, ze ), w( - Ao, 0, top ), w( Ao, 0, top ), col );
		wall.tri( w( o.a, - o.b, eave ), w( o.a, o.b, eave ), w( o.a, 0, top ), b.wallCol );
		wall.tri( w( - o.a, o.b, eave ), w( - o.a, - o.b, eave ), w( - o.a, 0, top ), b.wallCol );

	}

}

export function addBuilding( B, b ) {

	const blk = B.get( b.c[ 0 ], b.c[ 1 ] );
	const z0 = b.base; // set by setTownGround(): the highest terrain under the footprint
	const h = hash2( b.c[ 0 ], b.c[ 1 ], 3 );
	let kind, col;
	if ( b.type === 0 || ( b.type === 4 && b.area < 250 ) ) {

		if ( h < 0.55 ) { kind = K.stucco; col = pick( STUCCO, h * 7 % 1 ); } else if ( h < 0.88 ) { kind = K.wood; col = pick( SIDING, h * 11 % 1 ); } else { kind = K.brick; col = WHITE; }

	} else if ( b.type === 1 ) {

		if ( h < 0.4 ) { kind = K.brick; col = WHITE; } else if ( h < 0.85 ) { kind = K.stucco; col = pick( STUCCO, h * 7 % 1 ); } else { kind = K.plastic; col = pick( METAL, h * 5 % 1 ); }

	} else if ( b.type === 3 ) {

		if ( h < 0.5 ) { kind = K.stucco; col = pick( STUCCO, h * 7 % 1 ); } else { kind = K.brick; col = WHITE; }

	} else if ( h < 0.88 ) { kind = K.plastic; col = pick( METAL, h * 9 % 1 ); } else { kind = K.stucco; col = pick( STUCCO, h * 7 % 1 ); }
	b.wallKind = kind; b.wallCol = col;

	const eave = z0 + b.eave;
	const walls = B.buf( blk, 'wall' + kind, kind, { cast: true } );
	wallsOf( b.pts, z0 - 0.6, eave, walls, col );
	roofOf( b, blk, B, z0 );
	windowsOf( b, blk, B, z0, col );

	// far LOD: one extruded prism per building
	const simple = B.buf( blk, 'simple', K.stucco, { lod: 'simple' } );
	const topz = z0 + b.eave + b.rise * 0.5;
	const roofCol = b.roof === 'flat' ? pick( FLAT_ROOF, h ) : pick( SHINGLE, h );
	wallsOf( b.pts, z0 - 0.6, topz, simple, col );
	capTris( b.pts, topz, simple, roofCol );

}

// ------------------------------------------------------------------------------------------------ roads

// a little extra lift with range: the terrain mesh gets coarser, a few centimetres keep the ribbons on top
const liftOf = ( x, y, base ) => { const r = min( hypot( x, y ) / 1100, 1.2 ); return base + 0.12 * r * r; };

// resample a polyline so no segment is longer than step
function densify( pts, step ) {

	const out = [ pts[ 0 ] ];
	for ( let i = 1; i < pts.length; i ++ ) {

		const a = pts[ i - 1 ], b = pts[ i ], L = hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ] ), n = max( 1, ceil( L / step ) );
		for ( let k = 1; k <= n; k ++ ) out.push( [ a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * k / n, a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * k / n ] );

	}

	return out;

}

// A strip along pts, offset sideways by off, hw half width, vertices lifted by base above the ground. dash = [ on, period ]
// keeps only the stretches where ( arc length mod period ) < on. skip( x, y ) drops segments the caller does not want.
function strip( buf, pts0, off, hw, base, ground, col, dash = null, skip = null ) {

	const pts = densify( pts0, dash ? 0.7 : 12 );
	const n = pts.length;
	if ( n < 2 ) return;
	const L = [], R = [], S = [ 0 ];
	for ( let i = 0; i < n; i ++ ) {

		const a = pts[ max( i - 1, 0 ) ], b = pts[ min( i + 1, n - 1 ) ];
		let tx = b[ 0 ] - a[ 0 ], ty = b[ 1 ] - a[ 1 ];
		const l = hypot( tx, ty ) || 1; tx /= l; ty /= l;
		// miter: scale the offset by 1 / cos( half the turn ), capped
		let m = 1;
		if ( i > 0 && i < n - 1 ) {

			const p = pts[ i - 1 ], q = pts[ i + 1 ];
			const ax = pts[ i ][ 0 ] - p[ 0 ], ay = pts[ i ][ 1 ] - p[ 1 ], bx = q[ 0 ] - pts[ i ][ 0 ], by = q[ 1 ] - pts[ i ][ 1 ];
			const la = hypot( ax, ay ) || 1, lb = hypot( bx, by ) || 1;
			const c = ( ax * bx + ay * by ) / ( la * lb );
			m = min( 1.6, 1 / max( 0.6, sqrt( ( 1 + c ) / 2 ) ) );

		}

		const nx = - ty, ny = tx, x = pts[ i ][ 0 ], y = pts[ i ][ 1 ];
		const z = ground( x, y ) + liftOf( x, y, base );
		L.push( [ x + nx * ( off + hw * m ), y + ny * ( off + hw * m ), z ] );
		R.push( [ x + nx * ( off - hw * m ), y + ny * ( off - hw * m ), z ] );
		if ( i ) S.push( S[ i - 1 ] + hypot( x - pts[ i - 1 ][ 0 ], y - pts[ i - 1 ][ 1 ] ) );

	}

	for ( let i = 0; i + 1 < n; i ++ ) {

		if ( dash ) { const s = ( S[ i ] + S[ i + 1 ] ) / 2; if ( s % dash[ 1 ] > dash[ 0 ] ) continue; }
		if ( skip && skip( ( pts[ i ][ 0 ] + pts[ i + 1 ][ 0 ] ) / 2, ( pts[ i ][ 1 ] + pts[ i + 1 ][ 1 ] ) / 2 ) ) continue;
		buf.quad( R[ i ], R[ i + 1 ], L[ i + 1 ], L[ i ], col );

	}

}

// the part of a way a block owns: split a polyline at block borders so every piece sits in one block
function splitByBlock( pts ) {

	const out = [];
	let cur = [ pts[ 0 ] ], key = floor( pts[ 0 ][ 0 ] / BLOCK ) + ',' + floor( pts[ 0 ][ 1 ] / BLOCK );
	for ( let i = 1; i < pts.length; i ++ ) {

		const d = densify( [ pts[ i - 1 ], pts[ i ] ], 30 );
		for ( let k = 1; k < d.length; k ++ ) {

			const kk = floor( d[ k ][ 0 ] / BLOCK ) + ',' + floor( d[ k ][ 1 ] / BLOCK );
			if ( kk !== key ) { cur.push( d[ k ] ); out.push( cur ); cur = [ d[ k ] ]; key = kk; } else cur.push( d[ k ] );

		}

	}

	if ( cur.length > 1 ) out.push( cur );
	return out;

}

// the stretches of a polyline farther than r from the origin along x
function outside( pts, r ) {

	const out = [];
	let cur = null;
	for ( const q of densify( pts, 20 ) ) {

		if ( abs( q[ 0 ] ) >= r ) { if ( ! cur ) out.push( cur = [] ); cur.push( q ); } else cur = null;

	}

	return out.filter( ( l ) => l.length > 1 );

}

const BASE = [ 0.050, 0.046, 0.040, 0.036, 0.030, 0.026, 0.043 ]; // lift by class: bigger roads sit on top

export function addRoad( B, r, ground ) {

	const cls = r.cls, hw = r.w / 2;
	const surf = r.gravel ? ( cls === 5 ? DIRT : GRAVEL ) : cls === 0 ? ASPHALT_HW : pick( ASPHALT, hash2( r.pts[ 0 ][ 0 ], r.pts[ 0 ][ 1 ], 2 ) );
	const base = BASE[ cls ] ?? 0.03;
	const mark = ! r.gravel && ( cls <= 2 || cls === 6 ) && ! ( r.flags & 8 ) && r.w >= 5.5;
	// the yard's own the county road is a painted ground decal out to 330 m; the ribbon takes over beyond it
	const lines = r.flags & 8 ? outside( r.pts, 330 ) : [ r.pts ];
	const pieces = lines.flatMap( ( l ) => splitByBlock( l ) );
	for ( const piece of pieces ) {

		const m = piece[ floor( piece.length / 2 ) ], blk = B.get( m[ 0 ], m[ 1 ] );
		strip( B.buf( blk, 'road', K.stone, { lod: 'always' } ), piece, 0, hw, base, ground, surf );
		if ( ! mark ) continue;
		const mk = B.buf( blk, 'mark', K.trim, { lod: 'marks' } );
		// markings stop where a bigger road lies across them
		const skip = ( x, y ) => { const e = townRoadEdge( x, y, r.rank + 1 ); return !! e && e.d < 0.4; };
		const lift = base + 0.02;
		if ( cls <= 1 ) {

			strip( mk, piece, 0.13, 0.065, lift, ground, LINE_Y, null, skip );
			strip( mk, piece, - 0.13, 0.065, lift, ground, LINE_Y, null, skip );
			strip( mk, piece, hw - 0.5, 0.075, lift, ground, LINE_W, null, skip );
			strip( mk, piece, - hw + 0.5, 0.075, lift, ground, LINE_W, null, skip );

		} else if ( cls === 6 ) {

			strip( mk, piece, 0, 0.07, lift, ground, LINE_Y, [ 3.9, 9 ], skip );
			strip( mk, piece, hw - 0.35, 0.06, lift, ground, LINE_W, null, skip );
			strip( mk, piece, - hw + 0.35, 0.06, lift, ground, LINE_W, null, skip );

		}

	}

}

export function addRail( B, r, ground ) {

	for ( const piece of splitByBlock( r.pts ) ) {

		const m = piece[ floor( piece.length / 2 ) ], blk = B.get( m[ 0 ], m[ 1 ] );
		strip( B.buf( blk, 'road', K.stone, { lod: 'always' } ), piece, 0, 2.2, 0.030, ground, BALLAST );
		const rails = B.buf( blk, 'rails', K.plastic, { lod: 'marks' } );
		strip( rails, piece, 0.72, 0.065, 0.19, ground, RAIL );
		strip( rails, piece, - 0.72, 0.065, 0.19, ground, RAIL );
		// ties: short flat bars every 0.62 m
		const ties = B.buf( blk, 'ties', K.wood, { lod: 'ties' } );
		const pts = densify( piece, 0.62 );
		for ( let i = 0; i + 1 < pts.length; i ++ ) {

			const a = pts[ i ], b = pts[ i + 1 ], l = hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ] ) || 1;
			const tx = ( b[ 0 ] - a[ 0 ] ) / l, ty = ( b[ 1 ] - a[ 1 ] ) / l, nx = - ty, ny = tx;
			const cx = a[ 0 ] + tx * 0.3, cy = a[ 1 ] + ty * 0.3, z = ground( cx, cy ) + liftOf( cx, cy, 0.14 );
			const P = ( s, t ) => [ cx + tx * t + nx * s, cy + ty * t + ny * s, z ];
			ties.quad( P( - 1.3, - 0.12 ), P( 1.3, - 0.12 ), P( 1.3, 0.12 ), P( - 1.3, 0.12 ), TIE );

		}

	}

}

export function addWater( B, w, ground ) {

	for ( const piece of splitByBlock( w.pts ) ) {

		const m = piece[ floor( piece.length / 2 ) ], blk = B.get( m[ 0 ], m[ 1 ] );
		strip( B.buf( blk, 'water', K.glass, { lod: 'always' } ), piece, 0, w.w / 2, 0.02, ground, WATER );

	}

}

// ------------------------------------------------------------------------------------------------ whole town

export function buildTownGeometry( ground = () => 0 ) {

	const B = new Blocks();
	for ( const b of townBuildings ) addBuilding( B, b );
	for ( const r of townRoads ) addRoad( B, r, ground );
	for ( const r of townRails ) addRail( B, r, ground );
	for ( const w of townWater ) addWater( B, w, ground );
	const stats = { blocks: B.map.size, meshes: 0, triangles: 0, byKind: {} };
	for ( const blk of B.map.values() ) for ( const buf of blk.bufs.values() ) { stats.meshes ++; stats.triangles += buf.tris; stats.byKind[ buf.name ] = ( stats.byKind[ buf.name ] || 0 ) + buf.tris; }
	return { blocks: [ ...B.map.values() ], stats };

}
