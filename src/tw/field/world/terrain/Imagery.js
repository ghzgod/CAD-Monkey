import { GPU } from '../../../engine/gpu/GPU.js';
import { Texture } from '../../../engine/gpu/Texture.js';
import { generateMipmaps } from '../../../engine/gpu/Mipmaps.js';
import { ShaderModule } from '../../../engine/gpu/Shader.js';

// Streamed ground imagery beyond the hand-built yard: USGS National Map orthoimagery (USDA NAIP, public domain,
// CORS open, no key) as Web Mercator XYZ tiles. Two square mosaics centred on the site origin, filled in the
// background after the first frame:
//   NEAR  zoom 16, about +-2.4 km (~1.85 m/px); this service has no zoom 17 tiles here (404)
//   FAR   zoom 13, as much as 2048 px holds (~+-15 km, ~14.8 m/px)
// Texels not yet downloaded (or failed) keep alpha 0, so the shader falls back to the procedural ground there.
// The site origin comes from town.json (lat0, lon0); nothing is hard-coded here.
//
//   imageryModule()                      shader module with the two mosaics and terImagery( xz, near, far )
//   startImagery( { near, far, ready }, { lat0, lon0 } )   uniform handles ( mat.uniforms.* ); resolves a stats object
export const IMAGERY_CREDIT = 'Imagery: USDA, USGS The National Map';
const URL = ( z, x, y ) => `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${ z }/${ y }/${ x }`;
const EARTH_R = 6378137, TILE = 256, CONCURRENCY = 6;

let mod = null, nearTex = null, farTex = null;

function mk( label ) {

	const t = new Texture( { label, width: 1, height: 1, format: 'rgba8unorm-srgb', mips: true, usage: [ 'sample', 'copyDst' ], sampler: 'linearClamp' } );
	t.getGPU();
	return t;

}

export function imageryModule() {

	if ( mod ) return mod;
	nearTex = mk( 'imageryNear' );
	farTex = mk( 'imageryFar' );
	mod = new ShaderModule( {
		name: 'terrainImagery',
		bindings: {
			terrainImageryNearTex: { texture: nearTex },
			terrainImageryFarTex: { texture: farTex },
		},
		code: /* wgsl */`
// near / far = ( u of the origin, v of the origin, uv per metre ); rgb = linear colour, a = coverage.
// +x east, xz.y = -north, so v grows with xz.y.
fn terImagery( xz: vec2f, near: vec3f, far: vec3f ) -> vec4f {
	let un = vec2f( near.x + xz.x * near.z, near.y + xz.y * near.z );
	let uf = vec2f( far.x + xz.x * far.z, far.y + xz.y * far.z );
	let n = textureSample( terrainImageryNearTex, smpLinearClamp, clamp( un, vec2f( 0.001 ), vec2f( 0.999 ) ) );
	let f = textureSample( terrainImageryFarTex, smpLinearClamp, clamp( uf, vec2f( 0.001 ), vec2f( 0.999 ) ) );
	let en = max( abs( un.x - 0.5 ), abs( un.y - 0.5 ) ) * 2.0;
	let ef = max( abs( uf.x - 0.5 ), abs( uf.y - 0.5 ) ) * 2.0;
	let nk = ( 1.0 - smoothstep( 0.85, 1.0, en ) ) * n.a;
	let fa = f.a * ( 1.0 - smoothstep( 0.8, 1.0, ef ) );
	return vec4f( mix( f.rgb, n.rgb, nk ), mix( fa, 1.0, nk ) );
}
`,
	} );
	return mod;

}

// Mosaic plan for one level: tile range around the origin, texture size and the shader parameters.
function plan( lat0, lon0, zoom, halfSpan, maxPx ) {

	const world = TILE * 2 ** zoom;
	const ox = ( lon0 + 180 ) / 360 * world;
	const s = Math.sin( lat0 * Math.PI / 180 );
	const oy = ( 0.5 - Math.log( ( 1 + s ) / ( 1 - s ) ) / ( 4 * Math.PI ) ) * world;
	const mpp = 2 * Math.PI * EARTH_R * Math.cos( lat0 * Math.PI / 180 ) / world; // real metres per pixel at this latitude
	const n = Math.max( 1, Math.min( Math.floor( maxPx / TILE ), Math.ceil( 2 * halfSpan / mpp / TILE ) ) );
	const tx0 = Math.round( ox / TILE - n / 2 ), ty0 = Math.round( oy / TILE - n / 2 );
	const px = n * TILE;
	return { zoom, n, tx0, ty0, px, mpp, u0: ( ox - tx0 * TILE ) / px, v0: ( oy - ty0 * TILE ) / px, k: 1 / ( mpp * px ) };

}

async function fetchTile( z, x, y ) {

	const r = await fetch( URL( z, x, y ), { mode: 'cors', credentials: 'omit' } );
	if ( ! r.ok ) throw new Error( 'tile ' + r.status );
	const blob = await r.blob();
	return { bmp: await createImageBitmap( blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' } ), bytes: blob.size };

}

export async function startImagery( handles, { lat0, lon0 } ) {

	const stats = { tiles: 0, failed: 0, bytes: 0, ms: 0 };
	if ( ! imageryModule() || ! isFinite( lat0 ) || ! isFinite( lon0 ) ) return stats;
	const t0 = performance.now();
	const levels = [
		{ tex: nearTex, uni: handles.near, p: plan( lat0, lon0, 16, 2400, 4096 ) },
		{ tex: farTex, uni: handles.far, p: plan( lat0, lon0, 13, 18000, 2048 ) },
	];
	const jobs = [];
	for ( const L of levels ) {

		L.tex.resize( L.p.px, L.p.px );
		L.tex.getGPU();
		for ( let j = 0; j < L.p.n; j ++ ) for ( let i = 0; i < L.p.n; i ++ ) jobs.push( { L, i, j } );

	}

	// nearest the origin first, so the useful middle fills in before the corners
	jobs.sort( ( a, b ) => Math.hypot( a.i - a.L.p.n / 2 + 0.5, a.j - a.L.p.n / 2 + 0.5 ) / a.L.p.n - Math.hypot( b.i - b.L.p.n / 2 + 0.5, b.j - b.L.p.n / 2 + 0.5 ) / b.L.p.n );
	let next = 0;
	const worker = async () => {

		while ( next < jobs.length ) {

			const { L, i, j } = jobs[ next ++ ];
			try {

				const { bmp, bytes } = await fetchTile( L.p.zoom, L.p.tx0 + i, L.p.ty0 + j );
				GPU.device.queue.copyExternalImageToTexture( { source: bmp }, { texture: L.tex.getGPU(), origin: { x: i * TILE, y: j * TILE } }, { width: Math.min( TILE, bmp.width ), height: Math.min( TILE, bmp.height ) } );
				bmp.close();
				stats.tiles ++;
				stats.bytes += bytes;

			} catch ( e ) {

				stats.failed ++;

			}

		}

	};
	await Promise.all( Array.from( { length: CONCURRENCY }, worker ) );

	if ( stats.tiles === 0 ) {

		console.info( 'imagery: no tiles (offline), procedural ground kept' );
		return stats;

	}
	for ( const L of levels ) {

		generateMipmaps( L.tex );
		L.uni.value.set( L.p.u0, L.p.v0, L.p.k );

	}
	handles.ready.value = 1;
	stats.ms = Math.round( performance.now() - t0 );
	stats.levels = levels.map( ( L ) => ( { zoom: L.p.zoom, px: L.p.px, tiles: L.p.n * L.p.n, mPerPx: +L.p.mpp.toFixed( 3 ) } ) );
	console.info( `imagery: ${ stats.tiles } tiles, ${ ( stats.bytes / 1048576 ).toFixed( 1 ) } MB, ${ stats.failed } failed` );
	window.__imagery = stats;
	return stats;

}
