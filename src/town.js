// The town around the launch field as plain data (no GPU, no DOM): buildings with footprints and roof shapes, roads,
// railways, water and trees, all in the yard's frame ( z-up metres, +X east, +Y north, origin at the doorway ),
// loaded from public/town.json (see tools/fetch_town.mjs).
//
//   await loadTown( base + 'town.json' )          or  parseTown( jsonObject ) in tests
//   townSolids        [ { id, name: 'house', poly, x0, y0, x1, y1, h, top, eave, rise, roof } ]   one per building
//   townRoofAt( x, y )                    roof surface height ( world z ), or -1 outside every building
//   townSolidsNear( x, y, r, out )        buildings whose box lies within r of ( x, y ), O(1) on a 32 m grid
//   townSolidAt( x, y )                   the building containing ( x, y ), or null
//   townBlocked( x, y, z )                true inside a building's walls or roof volume
//   setTownGround( fn )                   fn( x, y ) -> terrain height; the renderer calls it once
//   townTrees         [ { x, y, kind, h, crown } ]   OSM trees, woods, and orchard rows read off the aerial
//
// The arrays are filled in place, so a reference taken before the load stays valid. Heights are above the flat ground
// (the field is exactly flat to 380 m; beyond it the terrain rolls a few metres and the renderer follows it).

const { abs, sqrt, hypot, min, max, floor, ceil, atan2, cos, sin, PI } = Math;

export const townBuildings = [];
export const townSolids = [];
export const townRoads = [];
export const townRails = [];
export const townWater = [];
export const townTrees = [];
export const townOrchards = [];
export const townInfo = { loaded: false, radius: 1150, yardClear: 60, counts: {} };

const YARD_CLEAR = 60; // m: OSM buildings this close to the doorway are dropped, the yard has its own hand-built house
const CELL = 32;
let R = 1150, N = 72;
let gStart = new Uint32Array( 1 ), gItems = new Uint32Array( 0 );
let sStart = new Uint32Array( 1 ), sItems = new Uint32Array( 0 ), segs = [];
const SEG_CELL = 64;
let SN = 38;

// ---------------------------------------------------------------------------------------------- small helpers

export function hash2( x, y, s = 0 ) {

	let h = Math.imul( ( x * 73 ) | 0, 0x85ebca6b ) ^ Math.imul( ( y * 131 ) | 0, 0xc2b2ae35 ) ^ Math.imul( s + 1, 0x27d4eb2f );
	h = Math.imul( h ^ ( h >>> 15 ), 0x2c1b3c6d ); h = Math.imul( h ^ ( h >>> 12 ), 0x297a2d39 ); h ^= h >>> 15;
	return ( h >>> 0 ) / 4294967296;

}

function decode( d ) {

	const out = [];
	let x = 0, y = 0;
	for ( let i = 0; i < d.length; i += 2 ) {

		if ( i === 0 ) { x = d[ 0 ]; y = d[ 1 ]; } else { x += d[ i ]; y += d[ i + 1 ]; }
		out.push( [ x / 10, y / 10 ] );

	}

	return out;

}

export function polyArea( p ) {

	let a = 0;
	for ( let i = 0, j = p.length - 1; i < p.length; j = i ++ ) a += p[ j ][ 0 ] * p[ i ][ 1 ] - p[ i ][ 0 ] * p[ j ][ 1 ];
	return a / 2;

}

export function inPoly( p, x, y ) {

	let c = false;
	for ( let i = 0, j = p.length - 1; i < p.length; j = i ++ ) {

		const a = p[ i ], b = p[ j ];
		if ( ( a[ 1 ] > y ) !== ( b[ 1 ] > y ) && x < ( b[ 0 ] - a[ 0 ] ) * ( y - a[ 1 ] ) / ( b[ 1 ] - a[ 1 ] ) + a[ 0 ] ) c = ! c;

	}

	return c;

}

function distSeg( px, py, ax, ay, bx, by ) {

	const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
	const t = l2 > 0 ? max( 0, min( 1, ( ( px - ax ) * dx + ( py - ay ) * dy ) / l2 ) ) : 0;
	return hypot( px - ax - t * dx, py - ay - t * dy );

}

function distPoly( p, x, y ) {

	if ( inPoly( p, x, y ) ) return 0;
	let best = Infinity;
	for ( let i = 0, j = p.length - 1; i < p.length; j = i ++ ) best = min( best, distSeg( x, y, p[ j ][ 0 ], p[ j ][ 1 ], p[ i ][ 0 ], p[ i ][ 1 ] ) );
	return best;

}

// minimum-area bounding rectangle, long axis first: { cx, cy, ux, uy, a, b } ( half sizes, a >= b )
function obb( p ) {

	let best = null;
	for ( let i = 0, j = p.length - 1; i < p.length; j = i ++ ) {

		const dx = p[ i ][ 0 ] - p[ j ][ 0 ], dy = p[ i ][ 1 ] - p[ j ][ 1 ], l = hypot( dx, dy );
		if ( l < 0.2 ) continue;
		const ux = dx / l, uy = dy / l;
		let u0 = Infinity, u1 = - Infinity, v0 = Infinity, v1 = - Infinity;
		for ( const q of p ) { const u = q[ 0 ] * ux + q[ 1 ] * uy, v = - q[ 0 ] * uy + q[ 1 ] * ux; u0 = min( u0, u ); u1 = max( u1, u ); v0 = min( v0, v ); v1 = max( v1, v ); }
		const area = ( u1 - u0 ) * ( v1 - v0 );
		if ( ! best || area < best.area ) best = { area, ux, uy, u0, u1, v0, v1 };

	}

	if ( ! best ) return { cx: p[ 0 ][ 0 ], cy: p[ 0 ][ 1 ], ux: 1, uy: 0, a: 0.5, b: 0.5 };
	let { ux, uy, u0, u1, v0, v1 } = best;
	let a = ( u1 - u0 ) / 2, b = ( v1 - v0 ) / 2;
	const mu = ( u0 + u1 ) / 2, mv = ( v0 + v1 ) / 2;
	const cx = mu * ux - mv * uy, cy = mu * uy + mv * ux;
	if ( b > a ) { [ a, b ] = [ b, a ]; const t = ux; ux = - uy; uy = t; }
	return { cx, cy, ux, uy, a, b };

}

function centroid( p ) {

	let a = 0, cx = 0, cy = 0;
	for ( let i = 0, j = p.length - 1; i < p.length; j = i ++ ) {

		const f = p[ j ][ 0 ] * p[ i ][ 1 ] - p[ i ][ 0 ] * p[ j ][ 1 ];
		a += f; cx += ( p[ j ][ 0 ] + p[ i ][ 0 ] ) * f; cy += ( p[ j ][ 1 ] + p[ i ][ 1 ] ) * f;

	}

	return a ? [ cx / ( 3 * a ), cy / ( 3 * a ) ] : [ p[ 0 ][ 0 ], p[ 0 ][ 1 ] ];

}

// every vertex visible from c ( CCW polygon ): a roof fan from c has no inverted triangles
function starShaped( p, c ) {

	if ( ! inPoly( p, c[ 0 ], c[ 1 ] ) ) return false;
	for ( let i = 0, j = p.length - 1; i < p.length; j = i ++ ) {

		const ax = p[ j ][ 0 ] - c[ 0 ], ay = p[ j ][ 1 ] - c[ 1 ], bx = p[ i ][ 0 ] - c[ 0 ], by = p[ i ][ 1 ] - c[ 1 ];
		if ( ax * by - ay * bx < 0.05 ) return false;

	}

	return true;

}

// ---------------------------------------------------------------------------------------------- buildings

const DEFAULT_H = [ 4.2, 6, 4.5, 6, 4.2 ];

function describe( raw, id ) {

	const [ type, hDm, roofTag, levels, ring ] = raw;
	const pts = decode( ring );
	if ( polyArea( pts ) < 0 ) pts.reverse();
	let x0 = Infinity, y0 = Infinity, x1 = - Infinity, y1 = - Infinity;
	for ( const q of pts ) { x0 = min( x0, q[ 0 ] ); y0 = min( y0, q[ 1 ] ); x1 = max( x1, q[ 0 ] ); y1 = max( y1, q[ 1 ] ); }
	let area = polyArea( pts );
	const box = obb( pts );
	const rect = area / max( 4 * box.a * box.b, 1e-6 );
	// near-rectangles become exact rectangles: walls, roof and collision agree and the roof ridge follows the long axis
	if ( rect >= 0.9 && box.b > 0.8 ) {

		const { cx, cy, ux, uy, a, b } = box, vx = - uy, vy = ux;
		pts.length = 0;
		for ( const [ s, t ] of [ [ - 1, - 1 ], [ 1, - 1 ], [ 1, 1 ], [ - 1, 1 ] ] ) pts.push( [ cx + ux * a * s + vx * b * t, cy + uy * a * s + vy * b * t ] );
		area = 4 * a * b;
		x0 = min( ...pts.map( ( q ) => q[ 0 ] ) ); x1 = max( ...pts.map( ( q ) => q[ 0 ] ) ); y0 = min( ...pts.map( ( q ) => q[ 1 ] ) ); y1 = max( ...pts.map( ( q ) => q[ 1 ] ) );

	}

	const total = hDm > 0 ? hDm / 10 : levels > 0 ? levels * 3.1 : type === 4 ? ( area < 250 ? 4.2 : 5 ) : DEFAULT_H[ type ];

	// roof shape: the tag, else hip on houses, gable on sheds, flat on commercial and civic
	let roof = roofTag === 1 ? 'hip' : roofTag === 2 ? 'gable' : roofTag === 3 ? 'flat' : roofTag === 4 ? 'gable' : null;
	if ( ! roof ) roof = type === 0 ? 'hip' : type === 2 ? ( area > 1200 ? 'flat' : 'gable' ) : type === 4 && area < 250 ? 'hip' : 'flat';
	const c = centroid( pts );
	if ( roof !== 'flat' && rect < 0.9 ) roof = starShaped( pts, c ) ? 'fan' : 'flat';

	const pitch = roof === 'gable' ? ( type === 2 ? 0.22 : type === 0 ? 0.42 : 0.3 ) : 0.42;
	let rise = 0;
	if ( roof === 'fan' ) rise = min( pitch * sqrt( area / PI ), total - 2.4 );
	else if ( roof !== 'flat' ) rise = min( pitch * box.b, total - 2.4, 4 );
	if ( rise < 0.35 ) { rise = 0; if ( roof !== 'flat' ) roof = 'flat'; }
	const eave = total - rise;
	return { id, type, pts, x0, y0, x1, y1, area, box, rect, roof, base: 0, h: total, eave, rise, levels: levels || max( 1, Math.round( eave / 3.1 ) ), c, fan: roof === 'fan' };

}

// roof surface height at ( x, y ), assumed inside the footprint
export function roofHeight( b, x, y ) {

	if ( b.roof === 'flat' ) return b.base + b.h;
	if ( b.roof === 'fan' ) {

		const p = b.pts, cx = b.c[ 0 ], cy = b.c[ 1 ], dx = x - cx, dy = y - cy;
		for ( let i = 0, j = p.length - 1; i < p.length; j = i ++ ) {

			const ax = p[ j ][ 0 ] - cx, ay = p[ j ][ 1 ] - cy, bx = p[ i ][ 0 ] - cx, by = p[ i ][ 1 ] - cy;
			const det = ax * by - ay * bx;
			if ( det === 0 ) continue;
			const al = ( dx * by - dy * bx ) / det, be = ( ax * dy - ay * dx ) / det;
			if ( al >= - 1e-6 && be >= - 1e-6 ) return b.base + b.eave + b.rise * max( 0, 1 - al - be );

		}

		return b.base + b.eave;

	}

	const o = b.box, rx = x - o.cx, ry = y - o.cy;
	const u = rx * o.ux + ry * o.uy, v = - rx * o.uy + ry * o.ux;
	const du = o.a - abs( u ), dv = o.b - abs( v ), pe = b.rise / o.b;
	const d = b.roof === 'hip' ? min( du, dv ) : dv;
	return b.base + b.eave + pe * max( 0, min( d, o.b ) );

}

// ---------------------------------------------------------------------------------------------- spatial index

function cellOf( v, size, n ) { return max( 0, min( n - 1, floor( ( v + R ) / size ) ) ); }

function buildGrid() {

	N = ceil( 2 * R / CELL );
	const counts = new Uint32Array( N * N + 1 );
	const each = ( b, fn ) => {

		const i0 = cellOf( b.x0, CELL, N ), i1 = cellOf( b.x1, CELL, N ), j0 = cellOf( b.y0, CELL, N ), j1 = cellOf( b.y1, CELL, N );
		for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) fn( j * N + i );

	};

	for ( const b of townBuildings ) each( b, ( k ) => counts[ k + 1 ] ++ );
	for ( let k = 0; k < N * N; k ++ ) counts[ k + 1 ] += counts[ k ];
	gStart = counts.slice();
	gItems = new Uint32Array( counts[ N * N ] );
	const fill = counts.slice( 0, N * N );
	for ( const b of townBuildings ) each( b, ( k ) => { gItems[ fill[ k ] ++ ] = b.id; } );

}

// road and rail segments: [ ax, ay, bx, by, halfWidth, rank ] on a 64 m grid
function buildSegGrid() {

	SN = ceil( 2 * R / SEG_CELL );
	const lists = new Array( SN * SN );
	for ( const s of segs ) {

		const i0 = cellOf( min( s[ 0 ], s[ 2 ] ) - s[ 4 ], SEG_CELL, SN ), i1 = cellOf( max( s[ 0 ], s[ 2 ] ) + s[ 4 ], SEG_CELL, SN );
		const j0 = cellOf( min( s[ 1 ], s[ 3 ] ) - s[ 4 ], SEG_CELL, SN ), j1 = cellOf( max( s[ 1 ], s[ 3 ] ) + s[ 4 ], SEG_CELL, SN );
		for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) ( lists[ j * SN + i ] ||= [] ).push( s );

	}

	const start = new Uint32Array( SN * SN + 1 );
	for ( let k = 0; k < SN * SN; k ++ ) start[ k + 1 ] = start[ k ] + ( lists[ k ] ? lists[ k ].length : 0 );
	sStart = start;
	const items = [];
	for ( let k = 0; k < SN * SN; k ++ ) if ( lists[ k ] ) for ( const s of lists[ k ] ) items.push( s );
	sItems = items;

}

// the nearest road or rail to ( x, y ) as { d: distance to its edge ( negative on it ), rank }, or null beyond r
export function townRoadEdge( x, y, minRank = 0, exceptWay = - 1 ) {

	if ( abs( x ) > R || abs( y ) > R ) return null;
	const ci = cellOf( x, SEG_CELL, SN ), cj = cellOf( y, SEG_CELL, SN );
	let best = null;
	for ( let k = sStart[ cj * SN + ci ]; k < sStart[ cj * SN + ci + 1 ]; k ++ ) {

		const s = sItems[ k ];
		if ( s[ 5 ] < minRank || s[ 6 ] === exceptWay ) continue;
		const d = distSeg( x, y, s[ 0 ], s[ 1 ], s[ 2 ], s[ 3 ] ) - s[ 4 ];
		if ( ! best || d < best.d ) best = { d, rank: s[ 5 ], way: s[ 6 ] };

	}

	return best;

}

// the renderer hands over the terrain: each building then stands on the highest ground under its footprint, and
// roof heights, tops and townRoofAt() become absolute ( world z ) instead of relative to a flat datum
export function setTownGround( fn ) {

	for ( const b of townBuildings ) {

		let g = fn( b.c[ 0 ], b.c[ 1 ] );
		for ( const q of b.pts ) g = max( g, fn( q[ 0 ], q[ 1 ] ) );
		b.base = Math.round( g * 100 ) / 100;
		const s = townSolids[ b.id ];
		s.base = b.base;
		s.top = b.base + b.h;

	}

}

// ---------------------------------------------------------------------------------------------- queries

export function townSolidsNear( x, y, r, out = [] ) {

	out.length = 0;
	if ( ! townBuildings.length ) return out;
	const i0 = cellOf( x - r, CELL, N ), i1 = cellOf( x + r, CELL, N ), j0 = cellOf( y - r, CELL, N ), j1 = cellOf( y + r, CELL, N );
	for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

		const k = j * N + i;
		for ( let m = gStart[ k ]; m < gStart[ k + 1 ]; m ++ ) {

			const s = townSolids[ gItems[ m ] ];
			if ( s.x1 >= x - r && s.x0 <= x + r && s.y1 >= y - r && s.y0 <= y + r && ! out.includes( s ) ) out.push( s );

		}

	}

	return out;

}

export function townSolidAt( x, y ) {

	if ( ! townBuildings.length || abs( x ) > R || abs( y ) > R ) return null;
	const k = cellOf( y, CELL, N ) * N + cellOf( x, CELL, N );
	let hit = null, top = - 1;
	for ( let m = gStart[ k ]; m < gStart[ k + 1 ]; m ++ ) {

		const b = townBuildings[ gItems[ m ] ];
		if ( x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1 || ! inPoly( b.pts, x, y ) ) continue;
		const h = roofHeight( b, x, y );
		if ( h > top ) { top = h; hit = townSolids[ b.id ]; }

	}

	return hit;

}

export function townRoofAt( x, y ) {

	if ( ! townBuildings.length || abs( x ) > R || abs( y ) > R ) return - 1;
	const k = cellOf( y, CELL, N ) * N + cellOf( x, CELL, N );
	let top = - 1;
	for ( let m = gStart[ k ]; m < gStart[ k + 1 ]; m ++ ) {

		const b = townBuildings[ gItems[ m ] ];
		if ( x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1 || ! inPoly( b.pts, x, y ) ) continue;
		const h = roofHeight( b, x, y );
		if ( h > top ) top = h;

	}

	return top;

}

export function townBlocked( x, y, z ) {

	const h = townRoofAt( x, y );
	return h >= 0 && z < h + 0.05;

}

// What the monkey's world needs of the town around ( cx, cy ): roof heights, the trees within r, and lane points ( every
// 12 m along the roads and tracks ) to walk out along.
export function townForMonkey( cx, cy, r ) {

	const lanes = [];
	for ( const rd of townRoads ) {

		if ( rd.cls > 6 ) continue;
		let carry = 0;
		for ( let i = 0; i + 1 < rd.pts.length; i ++ ) {

			const [ x0, y0 ] = rd.pts[ i ], [ x1, y1 ] = rd.pts[ i + 1 ], len = hypot( x1 - x0, y1 - y0 );
			for ( let d = carry; d < len; d += 12 ) {

				const k = d / len, x = x0 + ( x1 - x0 ) * k, y = y0 + ( y1 - y0 ) * k;
				if ( hypot( x - cx, y - cy ) <= r ) lanes.push( [ x, y ] );

			}

			carry = ( ( carry - len ) % 12 + 12 ) % 12;

		}

	}

	return { roofAt: townRoofAt, yardHalf: 125, trees: townTrees.filter( ( t ) => hypot( t.x - cx, t.y - cy ) <= r ), lanes };

}

// ---------------------------------------------------------------------------------------------- trees

const TREE = { walnut: { h: 9, crown: 2.8 }, stone: { h: 4.6, crown: 1.9 } };

function addTrees( raw ) {

	townTrees.length = 0;
	const seen = new Map();
	const key = ( x, y ) => floor( x / 2.2 ) + ',' + floor( y / 2.2 );
	const near = ( x, y ) => {

		const cx = floor( x / 2.2 ), cy = floor( y / 2.2 );
		for ( let j = - 1; j <= 1; j ++ ) for ( let i = - 1; i <= 1; i ++ ) { const l = seen.get( ( cx + i ) + ',' + ( cy + j ) ); if ( l ) for ( const t of l ) if ( hypot( t.x - x, t.y - y ) < 2.2 ) return true; }
		return false;

	};

	const push = ( t ) => { townTrees.push( t ); const k = key( t.x, t.y ); ( seen.get( k ) || seen.set( k, [] ).get( k ) ).push( t ); };
	const clear = ( x, y, margin ) => {

		if ( hypot( x, y ) < 150 ) return false;
		const r = townRoadEdge( x, y );
		if ( r && r.d < margin ) return false;
		const s = townSolidAt( x, y );
		if ( s ) return false;
		return true;

	};

	// individual mapped trees
	for ( let i = 0; i + 2 < raw.t.length; i += 3 ) {

		const x = raw.t[ i ] / 10, y = raw.t[ i + 1 ] / 10, h = raw.t[ i + 2 ] / 10 || 7.5;
		if ( hypot( x, y ) < 20 ) continue;
		push( { x, y, kind: 'shade', h, crown: max( 1.8, h * 0.32 ) } );

	}

	// woods: jittered 6 m grid
	for ( const l of raw.l ) {

		if ( l[ 0 ] !== 4 ) continue;
		const ring = decode( l[ 1 ] );
		let x0 = Infinity, y0 = Infinity, x1 = - Infinity, y1 = - Infinity;
		for ( const q of ring ) { x0 = min( x0, q[ 0 ] ); y0 = min( y0, q[ 1 ] ); x1 = max( x1, q[ 0 ] ); y1 = max( y1, q[ 1 ] ); }
		for ( let y = floor( y0 / 6 ) * 6; y < y1; y += 6 ) for ( let x = floor( x0 / 6 ) * 6; x < x1; x += 6 ) {

			const px = x + hash2( x, y, 1 ) * 6, py = y + hash2( x, y, 2 ) * 6;
			if ( ! inPoly( ring, px, py ) || ! clear( px, py, 3 ) ) continue;
			const h = 8 + hash2( x, y, 3 ) * 7;
			push( { x: px, y: py, kind: hash2( x, y, 4 ) < 0.25 ? 'conifer' : 'shade', h, crown: h * 0.3 } );

		}

	}

	// orchard lattice inside ( ring | box ): rows along angle a at normal offset phase, trees every step along each row
	const lattice = ( inside, x0, y0, x1, y1, a, row, phase, step, seed ) => {

		const dx = cos( a ), dy = sin( a );
		// rows run along ( cos a, sin a ); the aerial's phase is measured on u = x sin a - y cos a, the row crests at u = -phase
		const sx = sin( a ), sy = - cos( a );
		let u0 = Infinity, u1 = - Infinity, t0 = Infinity, t1 = - Infinity;
		for ( const [ px, py ] of [ [ x0, y0 ], [ x1, y0 ], [ x1, y1 ], [ x0, y1 ] ] ) {

			const u = px * sx + py * sy, t = px * dx + py * dy;
			u0 = min( u0, u ); u1 = max( u1, u ); t0 = min( t0, t ); t1 = max( t1, t );

		}

		const kind = row >= 7 ? 'walnut' : 'stone', d = TREE[ kind ];
		const crest = ( ( - phase % row ) + row ) % row;
		for ( let k = floor( ( u0 - crest ) / row ); ; k ++ ) {

			const u = crest + k * row;
			if ( u > u1 ) break;
			if ( u < u0 ) continue;
			const off = hash2( k, seed, 7 ) * step;
			for ( let j = floor( ( t0 - off ) / step ); ; j ++ ) {

				const t = off + j * step;
				if ( t > t1 ) break;
				if ( t < t0 ) continue;
				// back to x, y: p = u * ( sx, sy ) + t * ( dx, dy ) because both pairs are orthonormal
				const x = u * sx + t * dx + ( hash2( j, k, 11 ) - 0.5 ) * 0.5, y = u * sy + t * dy + ( hash2( j, k, 12 ) - 0.5 ) * 0.5;
				if ( ! inside( x, y ) || ! clear( x, y, 2.5 ) || near( x, y ) ) continue;
				const s = 0.9 + hash2( j, k, 13 ) * 0.2;
				push( { x, y, kind, h: d.h * s, crown: d.crown * s } );

			}

		}

	};

	for ( const l of raw.l ) {

		if ( l[ 0 ] !== 0 ) continue;
		const ring = decode( l[ 1 ] );
		let x0 = Infinity, y0 = Infinity, x1 = - Infinity, y1 = - Infinity;
		for ( const q of ring ) { x0 = min( x0, q[ 0 ] ); y0 = min( y0, q[ 1 ] ); x1 = max( x1, q[ 0 ] ); y1 = max( y1, q[ 1 ] ); }
		const measured = l[ 3 ] > 0;
		const row = measured ? l[ 3 ] / 10 : 6.5, step = measured && l[ 5 ] > 0 ? l[ 5 ] / 10 : row * 0.85;
		townOrchards.push( { ring, row, step, measured } );
		lattice( ( x, y ) => inPoly( ring, x, y ), x0, y0, x1, y1, measured ? l[ 2 ] / 1000 : PI / 2, row, measured ? l[ 4 ] / 10 : 0, step, townOrchards.length );

	}

	for ( const c of raw.o || [] ) {

		const row = c[ 1 ] / 10, step = c[ 3 ] > 0 ? c[ 3 ] / 10 : row;
		const x0 = c[ 4 ] / 10, y0 = c[ 5 ] / 10, x1 = c[ 6 ] / 10, y1 = c[ 7 ] / 10;
		townOrchards.push( { box: [ x0, y0, x1, y1 ], row, step, measured: true } );
		lattice( ( x, y ) => x >= x0 && x < x1 && y >= y0 && y < y1, x0, y0, x1, y1, c[ 0 ] / 1000, row, c[ 2 ] / 10, min( max( step, 3.5 ), 9 ), townOrchards.length );

	}

}

// ---------------------------------------------------------------------------------------------- load

export function parseTown( raw ) {

	townBuildings.length = townSolids.length = townRoads.length = townRails.length = townWater.length = townOrchards.length = 0;
	R = raw.r + 60;
	townInfo.radius = raw.r;
	townInfo.lat0 = raw.lat0;
	townInfo.lon0 = raw.lon0;
	let dropped = 0;
	for ( const b of raw.b ) {

		const d = describe( b, townBuildings.length );
		if ( distPoly( d.pts, 0, 0 ) < YARD_CLEAR ) { dropped ++; continue; }
		townBuildings.push( d );
		townSolids.push( {
			id: d.id, name: 'house', kind: 'poly', poly: d.pts, x0: d.x0, y0: d.y0, x1: d.x1, y1: d.y1,
			h: d.h, base: 0, top: d.h, eave: d.eave, rise: d.rise, roof: d.roof, type: d.type,
		} );

	}

	segs = [];
	// rank orders who is on top where roads cross: SR 99 over secondary over rural over street over the rest
	const RANK = [ 6, 5, 3, 2, 1, 0, 4 ];
	for ( const h of raw.h ) {

		const pts = decode( h[ 4 ] ), hw = h[ 1 ] / 20, rank = RANK[ h[ 0 ] ] ?? 1;
		townRoads.push( { cls: h[ 0 ], w: h[ 1 ] / 10, lanes: h[ 2 ], flags: h[ 3 ], rank, gravel: ( h[ 3 ] & 2 ) !== 0 || h[ 0 ] === 4 || h[ 0 ] === 5, pts } );
		for ( let i = 0; i + 1 < pts.length; i ++ ) segs.push( [ pts[ i ][ 0 ], pts[ i ][ 1 ], pts[ i + 1 ][ 0 ], pts[ i + 1 ][ 1 ], hw, rank, townRoads.length - 1 ] );

	}

	for ( const r of raw.r2 || [] ) {

		const pts = decode( r );
		townRails.push( { pts } );
		for ( let i = 0; i + 1 < pts.length; i ++ ) segs.push( [ pts[ i ][ 0 ], pts[ i ][ 1 ], pts[ i + 1 ][ 0 ], pts[ i + 1 ][ 1 ], 2.2, 7, - 2 ] );

	}

	for ( const w of raw.w || [] ) townWater.push( { w: w[ 0 ] / 10, pts: decode( w[ 1 ] ) } );
	buildGrid();
	buildSegGrid();
	addTrees( raw );
	townInfo.loaded = true;
	townInfo.counts = { buildings: townBuildings.length, droppedNearYard: dropped, roads: townRoads.length, rails: townRails.length, water: townWater.length, trees: townTrees.length };
	return townInfo;

}

let loading = null;
export function loadTown( url = './town.json' ) {

	if ( ! loading ) loading = fetch( url ).then( ( r ) => { if ( ! r.ok ) throw new Error( 'town.json ' + r.status ); return r.json(); } ).then( parseTown );
	return loading;

}
