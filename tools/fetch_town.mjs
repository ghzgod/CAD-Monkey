// Fetch the town around the launch field from OpenStreetMap and write public/town.json.
//
//   node tools/fetch_town.mjs [--raw file.json] [--save file.json] [--imagery dir]
//
// One Overpass query (a bounding box and nothing else, a generic User-Agent). Everything is projected to local meters
// (equirectangular tangent plane at the origin, WGS84 meters per degree, +X east, +Y north), simplified and written as
// decimetre integers. Polylines and rings are delta coded: [x0, y0, dx1, dy1, ...].
//
//   town.json = { v, r (half extent, m),
//     b: [ [ type, heightDm, roof, levels, ring ] ]          type 0 house 1 commercial 2 shed/industrial 3 civic 4 other
//                                                            roof 0 default 1 hip 2 gable 3 flat 4 skillion
//     h: [ [ class, widthDm, lanes, flags, line ] ]          class 0 primary 1 secondary 2 street 3 service 4 farm track 5 path 6 rural road
//                                                            flags 1 oneway 2 gravel 4 bridge 8 yard road (no center line)
//     r: [ line ]                                            railways
//     l: [ [ kind, ring, angleMrad, rowDm, phaseDm, stepDm ] ]   kind 0 orchard 1 residential 2 commercial 3 farmland 4 wood 5 water
//     o: [ [ angleMrad, rowDm, phaseDm, stepDm, x0, y0, x1, y1 ] ]   96 m aerial windows with measured orchard rows (OSM maps few)
//     t: [ x, y, heightDm, ... ]                           individual trees (absolute dm)
//     w: [ [ widthDm, line ] ]                               canals and ditches
//   }
//
// Map data (c) OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = path.dirname( fileURLToPath( import.meta.url ) );
const root = path.resolve( here, '..' );
const arg = ( k ) => { const i = process.argv.indexOf( k ); return i > 0 ? process.argv[ i + 1 ] : null; };

// site origin and bounding box live in tools/site.local.json (untracked, see .gitignore): { "lat0", "lon0", "bbox": [ W, E, S, N ] }
const SITE = JSON.parse( fs.readFileSync( path.join( here, "site.local.json" ), "utf8" ) );
export const LAT0 = SITE.lat0, LON0 = SITE.lon0;
const HALF = 1150; // m: a little more than the 2100 m aerial reaches

const phi = LAT0 * Math.PI / 180;
export const M_LAT = 111132.954 - 559.822 * Math.cos( 2 * phi ) + 1.175 * Math.cos( 4 * phi );
export const M_LON = 111412.84 * Math.cos( phi ) - 93.5 * Math.cos( 3 * phi ) + 0.118 * Math.cos( 5 * phi );
// Registration. OSM's county-road centreline crosses x = 0 at y = -45.0 m, the z19 aerial, the rendered ground and the
// yard's own road all put it at about -43 m (+2.0 north). The z17 aerial's road edges sit about 2 m west of OSM's.
// The whole map is moved by this shift so the town meets the yard's asphalt and the aerial.
export const SHIFT = [ - 2.0, 2.0 ];
const YARD_ROAD_Y = - 43.0; // the yard's painted road runs straight along this line (a ground decal)
const CLIP = HALF + 60;
export const project = ( lat, lon ) => [ ( lon - LON0 ) * M_LON + SHIFT[ 0 ], ( lat - LAT0 ) * M_LAT + SHIFT[ 1 ] ];

const south = LAT0 - HALF / M_LAT, north = LAT0 + HALF / M_LAT, west = LON0 - HALF / M_LON, east = LON0 + HALF / M_LON;
const bbox = `${ south.toFixed( 6 ) },${ west.toFixed( 6 ) },${ north.toFixed( 6 ) },${ east.toFixed( 6 ) }`;
const LANDUSE = 'orchard|residential|commercial|retail|industrial|farmland|meadow|farmyard|vineyard|forest';
const QUERY = `[out:json][timeout:120];
(
 way["building"](${ bbox });
 relation["building"](${ bbox });
 way["highway"](${ bbox });
 way["railway"](${ bbox });
 way["landuse"~"^(${ LANDUSE })$"](${ bbox });
 relation["landuse"~"^(${ LANDUSE })$"](${ bbox });
 node["natural"="tree"](${ bbox });
 way["natural"~"^(wood|water)$"](${ bbox });
 relation["natural"~"^(wood|water)$"](${ bbox });
 way["waterway"~"^(canal|river|stream|ditch|drain)$"](${ bbox });
);
out geom;`;

async function getRaw() {

	const rawIn = arg( '--raw' );
	if ( rawIn && fs.existsSync( rawIn ) ) return JSON.parse( fs.readFileSync( rawIn, 'utf8' ) );
	const res = await fetch( 'https://overpass-api.de/api/interpreter', {
		method: 'POST',
		headers: { 'User-Agent': 'research-bot/1.0 (contact@example.org)', 'Content-Type': 'application/x-www-form-urlencoded' },
		body: 'data=' + encodeURIComponent( QUERY ),
	} );
	if ( ! res.ok ) throw new Error( 'overpass ' + res.status + ' ' + ( await res.text() ).slice( 0, 300 ) );
	const text = await res.text();
	const save = arg( '--save' );
	if ( save ) fs.writeFileSync( save, text );
	return JSON.parse( text );

}

// ---------------------------------------------------------------- geometry helpers

function dp( pts, tol ) {

	if ( pts.length < 3 ) return pts;
	const keep = new Uint8Array( pts.length );
	keep[ 0 ] = keep[ pts.length - 1 ] = 1;
	const stack = [ [ 0, pts.length - 1 ] ];
	while ( stack.length ) {

		const [ a, b ] = stack.pop();
		let worst = - 1, wi = - 1;
		const [ ax, ay ] = pts[ a ], [ bx, by ] = pts[ b ];
		const dx = bx - ax, dy = by - ay, L = Math.hypot( dx, dy ) || 1e-9;
		for ( let i = a + 1; i < b; i ++ ) {

			const d = Math.abs( ( pts[ i ][ 0 ] - ax ) * dy - ( pts[ i ][ 1 ] - ay ) * dx ) / L;
			if ( d > worst ) { worst = d; wi = i; }

		}

		if ( worst > tol ) { keep[ wi ] = 1; stack.push( [ a, wi ], [ wi, b ] ); }

	}

	return pts.filter( ( _, i ) => keep[ i ] );

}

const area = ( r ) => { let a = 0; for ( let i = 0; i < r.length; i ++ ) { const p = r[ i ], q = r[ ( i + 1 ) % r.length ]; a += p[ 0 ] * q[ 1 ] - q[ 0 ] * p[ 1 ]; } return a / 2; };

// Liang-Barsky: a polyline cut to the square |x|, |y| <= B, as a list of pieces
function clipLine( pts, B ) {

	const pieces = [];
	let cur = null;
	for ( let i = 0; i + 1 < pts.length; i ++ ) {

		const [ x0, y0 ] = pts[ i ], dx = pts[ i + 1 ][ 0 ] - x0, dy = pts[ i + 1 ][ 1 ] - y0;
		let t0 = 0, t1 = 1, out = false;
		for ( const [ p, q ] of [ [ - dx, x0 + B ], [ dx, B - x0 ], [ - dy, y0 + B ], [ dy, B - y0 ] ] ) {

			if ( p === 0 ) { if ( q < 0 ) out = true; continue; }
			const r = q / p;
			if ( p < 0 ) { if ( r > t1 ) out = true; else if ( r > t0 ) t0 = r; } else { if ( r < t0 ) out = true; else if ( r < t1 ) t1 = r; }

		}

		if ( out || t0 > t1 ) { cur = null; continue; }
		const a = [ x0 + dx * t0, y0 + dy * t0 ], b = [ x0 + dx * t1, y0 + dy * t1 ];
		if ( ! cur || t0 > 0 ) { cur = [ a ]; pieces.push( cur ); }
		cur.push( b );
		if ( t1 < 1 ) cur = null;

	}

	return pieces;

}

// Sutherland-Hodgman against the same square
function clipRing( ring, B ) {

	let out = ring;
	for ( const [ ax, sgn ] of [ [ 0, 1 ], [ 0, - 1 ], [ 1, 1 ], [ 1, - 1 ] ] ) {

		const inside = ( p ) => sgn * p[ ax ] <= B, input = out;
		out = [];
		for ( let i = 0; i < input.length; i ++ ) {

			const a = input[ i ], b = input[ ( i + 1 ) % input.length ], ia = inside( a ), ib = inside( b );
			if ( ia ) out.push( a );
			if ( ia !== ib ) { const t = ( sgn * B - a[ ax ] ) / ( b[ ax ] - a[ ax ] ), q = [ a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t, a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * t ]; q[ ax ] = sgn * B; out.push( q ); }

		}

		if ( ! out.length ) return null;

	}

	return out;

}

function simplifyRing( r, tol ) {

	if ( r.length > 1 && r[ 0 ][ 0 ] === r[ r.length - 1 ][ 0 ] && r[ 0 ][ 1 ] === r[ r.length - 1 ][ 1 ] ) r = r.slice( 0, - 1 );
	if ( r.length < 3 ) return null;
	// split at the farthest point so the closing corner is simplified too
	let far = 0, fd = 0;
	for ( let i = 1; i < r.length; i ++ ) { const d = Math.hypot( r[ i ][ 0 ] - r[ 0 ][ 0 ], r[ i ][ 1 ] - r[ 0 ][ 1 ] ); if ( d > fd ) { fd = d; far = i; } }
	const a = dp( r.slice( 0, far + 1 ), tol ), b = dp( [ ...r.slice( far ), r[ 0 ] ], tol );
	const out = [ ...a, ...b.slice( 1, - 1 ) ];
	if ( out.length < 3 ) return null;
	if ( area( out ) < 0 ) out.reverse();
	return out;

}

function distToRing( ring, px, py ) {

	let inside = false, best = Infinity;
	for ( let i = 0, j = ring.length - 1; i < ring.length; j = i ++ ) {

		const [ x1, y1 ] = ring[ j ], [ x2, y2 ] = ring[ i ];
		if ( ( y1 > py ) !== ( y2 > py ) && px < ( x2 - x1 ) * ( py - y1 ) / ( y2 - y1 ) + x1 ) inside = ! inside;
		const dx = x2 - x1, dy = y2 - y1, t = Math.max( 0, Math.min( 1, ( ( px - x1 ) * dx + ( py - y1 ) * dy ) / ( dx * dx + dy * dy || 1 ) ) );
		best = Math.min( best, Math.hypot( px - x1 - t * dx, py - y1 - t * dy ) );

	}

	return inside ? 0 : best;

}

// stitch member ways ( arrays of lat/lon points ) into closed rings
function stitch( ways ) {

	const key = ( p ) => p.lat + ',' + p.lon;
	const open = ways.map( ( w ) => w.slice() ).filter( ( w ) => w.length > 1 );
	const rings = [];
	while ( open.length ) {

		let cur = open.pop();
		let guard = 0;
		while ( key( cur[ 0 ] ) !== key( cur[ cur.length - 1 ] ) && guard ++ < 500 ) {

			const end = key( cur[ cur.length - 1 ] );
			let hit = open.findIndex( ( w ) => key( w[ 0 ] ) === end );
			if ( hit >= 0 ) { cur = cur.concat( open.splice( hit, 1 )[ 0 ].slice( 1 ) ); continue; }
			hit = open.findIndex( ( w ) => key( w[ w.length - 1 ] ) === end );
			if ( hit >= 0 ) { cur = cur.concat( open.splice( hit, 1 )[ 0 ].reverse().slice( 1 ) ); continue; }
			break;

		}

		if ( key( cur[ 0 ] ) === key( cur[ cur.length - 1 ] ) && cur.length >= 4 ) rings.push( cur );

	}

	return rings;

}

// the outer rings of an element ( way or multipolygon relation ), projected
function outers( el ) {

	if ( el.type === 'way' ) return el.geometry ? [ el.geometry.map( ( g ) => project( g.lat, g.lon ) ) ] : [];
	if ( el.type !== 'relation' || ! el.members ) return [];
	const ways = el.members.filter( ( m ) => m.type === 'way' && m.role !== 'inner' && m.geometry ).map( ( m ) => m.geometry );
	return stitch( ways ).map( ( r ) => r.map( ( g ) => project( g.lat, g.lon ) ) );

}

const dm = ( v ) => Math.round( v * 10 );
function delta( pts ) {

	const out = [];
	let px = 0, py = 0;
	pts.forEach( ( p, i ) => {

		const x = dm( p[ 0 ] ), y = dm( p[ 1 ] );
		if ( i === 0 ) out.push( x, y ); else out.push( x - px, y - py );
		px = x; py = y;

	} );
	return out;

}

const num = ( s ) => { if ( s == null ) return 0; const m = String( s ).replace( ',', '.' ).match( /-?\d+(\.\d+)?/ ); return m ? parseFloat( m[ 0 ] ) : 0; };

// ---------------------------------------------------------------- classification

const B_HOUSE = new Set( [ 'house', 'residential', 'detached', 'semidetached_house', 'terrace', 'bungalow', 'apartments', 'static_caravan', 'dormitory', 'cabin', 'farm' ] );
const B_COMM = new Set( [ 'commercial', 'retail', 'office', 'supermarket', 'kiosk', 'hotel', 'bank', 'restaurant', 'fuel_station' ] );
const B_SHED = new Set( [ 'shed', 'garage', 'garages', 'carport', 'barn', 'farm_auxiliary', 'warehouse', 'industrial', 'greenhouse', 'storage_tank', 'silo', 'roof', 'hangar', 'stable', 'service', 'cowshed', 'sty', 'container', 'manufacture', 'utility' ] );
const B_CIVIC = new Set( [ 'school', 'church', 'chapel', 'civic', 'public', 'hospital', 'government', 'fire_station', 'kindergarten', 'university', 'college', 'train_station', 'religious', 'community_centre' ] );
const ROOF = { hip: 1, hipped: 1, pyramidal: 1, half_hipped: 1, gable: 2, gabled: 2, gambrel: 2, saltbox: 2, flat: 3, skillion: 4, 'mono-pitched': 4, shed: 4, round: 3, dome: 3 };

function buildingType( tags ) {

	const b = tags.building;
	if ( B_HOUSE.has( b ) ) return 0;
	if ( B_COMM.has( b ) || tags.shop ) return 1;
	if ( B_SHED.has( b ) ) return 2;
	if ( B_CIVIC.has( b ) || tags.amenity ) return 3;
	return b === 'yes' ? 4 : 4;

}

const H_CLASS = { motorway: 0, motorway_link: 0, trunk: 0, trunk_link: 0, primary: 0, primary_link: 0, secondary: 1, secondary_link: 1, tertiary: 6, tertiary_link: 6, residential: 2, unclassified: 6, living_street: 2, service: 3, track: 4, path: 5, cycleway: 5, bridleway: 5 };
const H_WIDTH = [ 12, 9, 7, 4.5, 4, 2, 6.5 ];
const GRAVEL = new Set( [ 'gravel', 'fine_gravel', 'dirt', 'unpaved', 'ground', 'compacted', 'earth', 'sand', 'grass', 'mud', 'dirt/sand' ] );

function landKind( t ) {

	if ( t.landuse === 'orchard' || t.landuse === 'vineyard' ) return 0;
	if ( t.landuse === 'residential' ) return 1;
	if ( [ 'commercial', 'retail', 'industrial' ].includes( t.landuse ) ) return 2;
	if ( [ 'farmland', 'meadow', 'farmyard' ].includes( t.landuse ) ) return 3;
	if ( t.natural === 'wood' || t.landuse === 'forest' ) return 4;
	if ( t.natural === 'water' ) return 5;
	return - 1;

}

// ---------------------------------------------------------------- build

const raw = await getRaw();
const town = { v: 1, r: HALF, b: [], h: [], r2: [], l: [], t: [], w: [] };
const counts = { buildings: 0, droppedYard: 0, highways: 0, rail: 0, landuse: 0, trees: 0, water: 0 };

for ( const el of raw.elements ) {

	const tags = el.tags || {};
	if ( el.type === 'node' ) {

		if ( tags.natural === 'tree' && el.lat !== undefined ) {

			const [ x, y ] = project( el.lat, el.lon );
			town.t.push( dm( x ), dm( y ), dm( num( tags.height ) ) );
			counts.trees ++;

		}

		continue;

	}

	if ( tags.building ) {

		for ( const ring0 of outers( el ) ) {

			const ring = simplifyRing( ring0, 0.25 );
			if ( ! ring || Math.abs( area( ring ) ) < 6 ) continue;
			if ( distToRing( ring, 0, 0 ) < 60 ) { counts.droppedYard ++; continue; }
			const roof = ROOF[ tags[ 'roof:shape' ] ] || 0;
			const hgt = num( tags.height ) || num( tags[ 'building:height' ] );
			town.b.push( [ buildingType( tags ), dm( hgt ), roof, Math.round( num( tags[ 'building:levels' ] ) ), delta( ring ) ] );
			counts.buildings ++;

		}

		continue;

	}

	if ( tags.highway && el.type === 'way' && el.geometry ) {

		let cls = H_CLASS[ tags.highway ];
		if ( cls === undefined ) continue;
		if ( tags.highway === 'footway' || tags.highway === 'steps' || tags.highway === 'pedestrian' ) continue;
		if ( [ 'proposed', 'construction', 'abandoned' ].includes( tags.highway ) ) continue;
		let flags = 0;
		if ( tags.oneway === 'yes' || tags.oneway === '1' ) flags |= 1;
		if ( GRAVEL.has( tags.surface ) || ( cls === 4 && ! [ 'asphalt', 'paved', 'concrete' ].includes( tags.surface ) ) ) flags |= 2;
		if ( tags.bridge && tags.bridge !== 'no' ) flags |= 4;
		const lanes = Math.round( num( tags.lanes ) );
		const w = num( tags.width ) || ( lanes ? Math.max( lanes * 3.4, H_WIDTH[ cls ] * ( cls > 1 ? 1 : 0.9 ) ) : H_WIDTH[ cls ] );
		let line = el.geometry.map( ( g ) => project( g.lat, g.lon ) );
		// the way that carries the road past the yard is laid on the yard's painted road
		const nearYard = line.some( ( p, i ) => i && Math.abs( p[ 1 ] - YARD_ROAD_Y ) < 6 && Math.abs( line[ i - 1 ][ 1 ] - YARD_ROAD_Y ) < 6 && Math.min( Math.abs( p[ 0 ] ), Math.abs( line[ i - 1 ][ 0 ] ) ) < 700 );
		if ( nearYard && cls >= 2 && line.length >= 2 ) {

			// full snap inside 340 m, none past 420 m: the way bends south to meet SR 99 at its west end
			line = line.map( ( p ) => { const k = Math.max( 0, Math.min( 1, ( 420 - Math.abs( p[ 0 ] ) ) / 80 ) ); return [ p[ 0 ], p[ 1 ] + ( YARD_ROAD_Y - p[ 1 ] ) * k ]; } );
			flags |= 8;

		}

		for ( const piece of clipLine( line, CLIP ) ) {

			town.h.push( [ cls, dm( w ), lanes, flags, delta( dp( piece, 0.35 ) ) ] );
			counts.highways ++;

		}

		continue;

	}

	if ( tags.railway && el.type === 'way' && el.geometry ) {

		if ( ! [ 'rail', 'light_rail', 'narrow_gauge' ].includes( tags.railway ) ) continue;
		for ( const piece of clipLine( el.geometry.map( ( g ) => project( g.lat, g.lon ) ), CLIP ) ) { town.r2.push( delta( dp( piece, 0.4 ) ) ); counts.rail ++; }
		continue;

	}

	if ( tags.waterway && el.type === 'way' && el.geometry ) {

		const w = num( tags.width ) || { canal: 6, river: 10, stream: 2.5, ditch: 2, drain: 1.6 }[ tags.waterway ];
		for ( const piece of clipLine( el.geometry.map( ( g ) => project( g.lat, g.lon ) ), CLIP ) ) { town.w.push( [ dm( w ), delta( dp( piece, 0.5 ) ) ] ); counts.water ++; }
		continue;

	}

	const kind = landKind( tags );
	if ( kind >= 0 ) {

		for ( const ring00 of outers( el ) ) {

			const ring0 = clipRing( ring00, CLIP );
			if ( ! ring0 ) continue;
			const ring = simplifyRing( ring0, 1.2 );
			if ( ! ring || Math.abs( area( ring ) ) < 120 ) continue;
			town.l.push( [ kind, delta( ring ), 0, 0, 0, 0 ] );
			counts.landuse ++;

		}

	}

}

// orchard rows: direction, spacing and phase read off the 0.925 m/px aerial, per block
const imagery = arg( '--imagery' ) || path.join( os.homedir(), 'Desktop/Claude_In_Progress/cad_monkey/site_imagery' );
const z17 = path.join( imagery, 'site_z17.jpg' );
const py = path.join( here, 'town_rows.py' );
if ( fs.existsSync( z17 ) && fs.existsSync( py ) ) {

	const rings = town.l.map( ( l ) => {

		if ( l[ 0 ] !== 0 ) return null;
		const d = l[ 1 ]; const pts = []; let x = 0, y = 0;
		for ( let i = 0; i < d.length; i += 2 ) { if ( i === 0 ) { x = d[ 0 ]; y = d[ 1 ]; } else { x += d[ i ]; y += d[ i + 1 ]; } pts.push( [ x / 10, y / 10 ] ); }
		return pts;

	} );
	const r = spawnSync( 'python3', [ '-I', py, z17, String( LAT0 - SHIFT[ 1 ] / M_LAT ), String( LON0 - SHIFT[ 0 ] / M_LON ), String( M_LAT ), String( M_LON ), JSON.stringify( SITE.bbox ) ], { input: JSON.stringify( { rings, scan: true } ), encoding: 'utf8', maxBuffer: 1 << 26 } );
	if ( r.status === 0 ) {

		const res = JSON.parse( r.stdout );
		res.rings.forEach( ( v, i ) => { if ( v ) { town.l[ i ][ 2 ] = v[ 0 ]; town.l[ i ][ 3 ] = v[ 1 ]; town.l[ i ][ 4 ] = v[ 2 ]; town.l[ i ][ 5 ] = v[ 3 ]; } } );
		town.o = res.cells;
		console.log( 'orchard rows measured for', res.rings.filter( Boolean ).length, 'of', rings.filter( Boolean ).length, 'mapped blocks;', res.cells.length, 'aerial windows with orchard rows' );

	} else console.warn( 'row sampling failed:', ( r.stderr || '' ).slice( 0, 300 ) );

} else console.warn( 'no z17 aerial or town_rows.py: orchard blocks keep default rows' );

// a building polygon that holds other buildings is a site outline (an industrial campus), not a building
{
	const dec = ( d ) => { const o = []; let x = 0, y = 0; for ( let i = 0; i < d.length; i += 2 ) { if ( i === 0 ) { x = d[ 0 ]; y = d[ 1 ]; } else { x += d[ i ]; y += d[ i + 1 ]; } o.push( [ x / 10, y / 10 ] ); } return o; };
	const inside = ( r, px, py ) => { let c = false; for ( let i = 0, j = r.length - 1; i < r.length; j = i ++ ) if ( ( r[ i ][ 1 ] > py ) !== ( r[ j ][ 1 ] > py ) && px < ( r[ j ][ 0 ] - r[ i ][ 0 ] ) * ( py - r[ i ][ 1 ] ) / ( r[ j ][ 1 ] - r[ i ][ 1 ] ) + r[ i ][ 0 ] ) c = ! c; return c; };
	const rings = town.b.map( ( b ) => dec( b[ 4 ] ) );
	const cs = rings.map( ( r ) => [ r.reduce( ( a, p ) => a + p[ 0 ], 0 ) / r.length, r.reduce( ( a, p ) => a + p[ 1 ], 0 ) / r.length ] );
	// (and any single footprint over 15000 m2: the campus outline here is one 23000 m2 polygon over the real sheds)
	const keep = town.b.filter( ( _, i ) => Math.abs( area( rings[ i ] ) ) < 15000 && ! rings.some( ( _r, j ) => j !== i && inside( rings[ i ], cs[ j ][ 0 ], cs[ j ][ 1 ] ) && Math.abs( area( rings[ i ] ) ) > Math.abs( area( rings[ j ] ) ) * 3 ) );
	counts.siteOutlines = town.b.length - keep.length;
	town.b = keep;
}

const out = { v: town.v, r: town.r, b: town.b, h: town.h, r2: town.r2, l: town.l, o: town.o || [], t: town.t, w: town.w };
const file = path.join( root, 'public/town.json' );
fs.writeFileSync( file, JSON.stringify( out ) );
console.log( counts, ( fs.statSync( file ).size / 1024 ).toFixed( 0 ) + ' KB', file );
