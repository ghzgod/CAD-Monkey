// One-off: bake the ground orthoimagery (USDA NAIP via the USGS National Map, public domain) into static files,
// so the game makes no map-server requests and ships no coordinates.
//   node tools/bake_imagery.mjs [--lat <deg> --lon <deg>]      (default: tools/site.local.json = { "lat0": .., "lon0": .. })
// Writes public/field/aerial/tiles/g0.jpg (near), g1.jpg (far) and layout.json (placement in meters, no coordinates).
// The site file is untracked (.gitignore); the output holds no lat/lon.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '..' );
const outDir = path.join( root, 'public/field/aerial/tiles' );
const URL = ( z, x, y ) => `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${ z }/${ y }/${ x }`;
const EARTH_R = 6378137, TILE = 256, QUALITY = 88;

const arg = ( k ) => { const i = process.argv.indexOf( '--' + k ); return i > 0 ? parseFloat( process.argv[ i + 1 ] ) : undefined; };
let lat0 = arg( 'lat' ), lon0 = arg( 'lon' );
if ( ! isFinite( lat0 ) || ! isFinite( lon0 ) ) {

	const f = path.join( root, 'tools/site.local.json' );
	if ( ! fs.existsSync( f ) ) throw new Error( 'give --lat and --lon, or create tools/site.local.json' );
	( { lat0, lon0 } = JSON.parse( fs.readFileSync( f, 'utf8' ) ) );

}
if ( ! isFinite( lat0 ) || ! isFinite( lon0 ) ) throw new Error( 'bad site coordinates' );

// same plan as the old runtime streamer
function plan( zoom, halfSpan, maxPx ) {

	const world = TILE * 2 ** zoom;
	const ox = ( lon0 + 180 ) / 360 * world;
	const s = Math.sin( lat0 * Math.PI / 180 );
	const oy = ( 0.5 - Math.log( ( 1 + s ) / ( 1 - s ) ) / ( 4 * Math.PI ) ) * world;
	const mpp = 2 * Math.PI * EARTH_R * Math.cos( lat0 * Math.PI / 180 ) / world;
	const n = Math.max( 1, Math.min( Math.floor( maxPx / TILE ), Math.ceil( 2 * halfSpan / mpp / TILE ) ) );
	const tx0 = Math.round( ox / TILE - n / 2 ), ty0 = Math.round( oy / TILE - n / 2 );
	const px = n * TILE;
	return { zoom, n, tx0, ty0, px, mpp, u0: ( ox - tx0 * TILE ) / px, v0: ( oy - ty0 * TILE ) / px, k: 1 / ( mpp * px ) };

}

const levels = [ plan( 16, 2400, 4096 ), plan( 13, 18000, 2048 ) ];
const tmp = fs.mkdtempSync( path.join( os.tmpdir(), 'bake_' ) );
fs.mkdirSync( outDir, { recursive: true } );

async function get( z, x, y ) {

	for ( let a = 0; a < 4; a ++ ) {

		try {

			const r = await fetch( URL( z, x, y ) );
			if ( r.ok ) return Buffer.from( await r.arrayBuffer() );

		} catch ( e ) { /* retry */ }
		await new Promise( ( r ) => setTimeout( r, 500 * ( a + 1 ) ) );

	}
	throw new Error( `tile ${ z }/${ x }/${ y } failed` );

}

const STITCH = `
import sys
from PIL import Image
d, out, n, t, q = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])
im = Image.new('RGB', (n*t, n*t))
for j in range(n):
    for i in range(n):
        im.paste(Image.open(f'{d}/{i}_{j}.jpg').convert('RGB'), (i*t, j*t))
im.save(out, 'JPEG', quality=q, subsampling=0, optimize=True)
`;

const layout = {};
for ( let li = 0; li < levels.length; li ++ ) {

	const p = levels[ li ];
	const dir = path.join( tmp, 'l' + li );
	fs.mkdirSync( dir );
	const jobs = [];
	for ( let j = 0; j < p.n; j ++ ) for ( let i = 0; i < p.n; i ++ ) jobs.push( { i, j } );
	let next = 0, bytes = 0;
	await Promise.all( Array.from( { length: 6 }, async () => {

		while ( next < jobs.length ) {

			const { i, j } = jobs[ next ++ ];
			const b = await get( p.zoom, p.tx0 + i, p.ty0 + j );
			bytes += b.length;
			fs.writeFileSync( path.join( dir, `${ i }_${ j }.jpg` ), b );

		}

	} ) );
	const r = spawnSync( 'python3', [ '-I', '-c', STITCH, dir, path.join( outDir, `g${ li }.jpg` ), String( p.n ), String( TILE ), String( QUALITY ) ], { stdio: 'inherit' } );
	if ( r.status !== 0 ) throw new Error( 'stitch failed' );
	console.log( `level ${ li }: ${ p.n * p.n } tiles, ${ ( bytes / 1048576 ).toFixed( 1 ) } MB fetched, ${ p.px } px` );
	layout[ li === 0 ? 'near' : 'far' ] = { file: `g${ li }.jpg`, px: p.px, u0: +p.u0.toFixed( 6 ), v0: +p.v0.toFixed( 6 ), k: +p.k.toExponential( 9 ) };

}
fs.writeFileSync( path.join( outDir, 'layout.json' ), JSON.stringify( layout ) + '\n' );
fs.rmSync( tmp, { recursive: true, force: true } );
console.log( 'wrote', outDir );
