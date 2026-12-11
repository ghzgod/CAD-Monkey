import { Texture } from '../../../engine/gpu/Texture.js';
import { generateMipmaps } from '../../../engine/gpu/Mipmaps.js';
import { ShaderModule } from '../../../engine/gpu/Shader.js';
import { commonModule } from '../../../engine/render/wgsl/common.js';

// Real captured ground data (all public domain or CC0, see public/field/SOURCE.md):
//   aerial/near.jpg  USDA NAIP orthophoto via the USGS National Map, 4096 m square at 0.67 m / pixel
//   aerial/mid.jpg   the same service, 16384 m square      (packed left of the ring atlas)
//   aerial/far.jpg   the same service, 61440 m square      (packed right of the ring atlas)
//   ground/*         ambientCG Grass004 (albedo, normal, roughness) and Poly Haven grass_path_2 (soil)
// The three aerial images are centred on the launch pad; image row 0 is north (-z).
export const AERIAL = { near: 4096, mid: 16384, far: 61440 };

let loaded = null;

async function decode( url ) {

	const r = await fetch( url );
	if ( ! r.ok ) throw new Error( `${ url }: ${ r.status }` );
	return createImageBitmap( await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' } );

}

function pixels( bmp, w = bmp.width, h = bmp.height ) {

	const c = new OffscreenCanvas( w, h );
	const g = c.getContext( '2d', { willReadFrequently: true } );
	g.imageSmoothingQuality = 'high';
	g.drawImage( bmp, 0, 0, w, h );
	return g.getImageData( 0, 0, w, h ).data;

}

function makeTexture( label, w, h, data, sampler ) {

	const t = new Texture( { label, width: w, height: h, format: 'rgba8unorm', mips: true, usage: [ 'sample', 'copyDst' ], ...( sampler ? { sampler } : {} ), data: new Uint8Array( data.buffer, data.byteOffset, data.byteLength ) } );
	t.getGPU();
	generateMipmaps( t );
	return t;

}

// Tree and shrub sites read off the orthophoto: dark green canopy cells (not water, not shadow on
// bare soil) on a 10 m grid, so the ground view and the altitude view show trees in the same places.
function canopySites( px, W ) {

	const cell = 15; // px, 10 m
	const n = Math.floor( W / cell );
	const trees = [], shrubs = [];
	let seed = 1234567;
	const rnd = () => ( ( seed = ( seed * 1664525 + 1013904223 ) >>> 0 ) / 4294967296 );
	const m = AERIAL.near / W;
	for ( let j = 0; j < n; j ++ ) {

		for ( let i = 0; i < n; i ++ ) {

			let c = 0, tot = 0;
			for ( let y = 0; y < cell; y += 3 ) {

				let o = ( ( j * cell + y ) * W + i * cell ) * 4;
				for ( let x = 0; x < cell; x += 3, o += 12 ) {

					const r = px[ o ], g = px[ o + 1 ], b = px[ o + 2 ];
					const lum = 0.3 * r + 0.59 * g + 0.11 * b;
					tot ++;
					if ( lum < 78 && g > r + 3 && g > b + 10 ) c ++;

				}

			}

			const f = c / tot;
			if ( f < 0.18 ) continue;
			const wx = ( ( i + 0.5 ) * cell - W / 2 ) * m + ( rnd() - 0.5 ) * 7;
			const wz = ( ( j + 0.5 ) * cell - W / 2 ) * m + ( rnd() - 0.5 ) * 7;
			if ( f > 0.55 ) { if ( rnd() < 0.62 ) trees.push( [ wx, wz, 0.85 + rnd() * 0.5 ] ); else shrubs.push( [ wx, wz, 1.0 + rnd() * 0.8 ] ); } else if ( rnd() < 0.7 ) shrubs.push( [ wx, wz, 0.9 + rnd() * 0.9 ] );

		}

	}

	return { trees, shrubs };

}

// Fetch and decode every captured asset once. Resolves { near, ring, grass, norms, soil, canopy }.
export function loadAerial( base = ( ( import.meta.env && import.meta.env.BASE_URL ) || '/' ) + 'field' ) {

	if ( loaded ) return loaded;
	loaded = ( async () => {

		const [ nb, mb, fb, gc, gr, gn, sc, sn, tA, tH, tMeta ] = await Promise.all( [
			decode( `${ base }/aerial/near.jpg` ), decode( `${ base }/aerial/mid.jpg` ), decode( `${ base }/aerial/far.jpg` ),
			decode( `${ base }/ground/grass_color.jpg` ), decode( `${ base }/ground/grass_rough.jpg` ), decode( `${ base }/ground/grass_normal.jpg` ),
			decode( `${ base }/ground/soil_color.jpg` ), decode( `${ base }/ground/soil_normal.jpg` ),
			decode( `${ base }/trees/trees_albedo.jpg` ), decode( `${ base }/trees/trees_hint.png` ), fetch( `${ base }/trees/trees.json` ).then( ( r ) => r.json() ),
		] );

		const nearPx = pixels( nb );
		const canopy = canopySites( nearPx, nb.width );
		const near = makeTexture( 'aerialNear', nb.width, nb.height, nearPx, 'linearClamp' );

		// ring atlas: mid left, far right, 1024 px each
		const ring = new OffscreenCanvas( 2048, 1024 );
		const rg = ring.getContext( '2d', { willReadFrequently: true } );
		rg.imageSmoothingQuality = 'high';
		rg.drawImage( mb, 0, 0, 1024, 1024 );
		rg.drawImage( fb, 1024, 0, 1024, 1024 );
		const ringTex = makeTexture( 'aerialRing', 2048, 1024, rg.getImageData( 0, 0, 2048, 1024 ).data );

		// grass albedo (rgb) + roughness (a)
		const S = gc.width;
		const col = pixels( gc ), rou = pixels( gr, S, S ), gnor = pixels( gn, S, S ), snor = pixels( sn, S, S );
		const ga = new Uint8Array( S * S * 4 );
		for ( let i = 0; i < S * S; i ++ ) { ga[ i * 4 ] = col[ i * 4 ]; ga[ i * 4 + 1 ] = col[ i * 4 + 1 ]; ga[ i * 4 + 2 ] = col[ i * 4 + 2 ]; ga[ i * 4 + 3 ] = rou[ i * 4 ]; }
		// grass normal xy (rg) and soil normal xy (ba)
		const nn = new Uint8Array( S * S * 4 );
		for ( let i = 0; i < S * S; i ++ ) { nn[ i * 4 ] = gnor[ i * 4 ]; nn[ i * 4 + 1 ] = gnor[ i * 4 + 1 ]; nn[ i * 4 + 2 ] = snor[ i * 4 ]; nn[ i * 4 + 3 ] = snor[ i * 4 + 1 ]; }
		const grass = makeTexture( 'groundGrass', S, S, ga, 'aniso4Repeat' );
		const norms = makeTexture( 'groundNormals', S, S, nn, 'aniso4Repeat' );
		const soil = makeTexture( 'groundSoil', S, S, pixels( sc, S, S ), 'aniso4Repeat' );

		// generated tree impostor atlas: albedo (rgb), hint (r,g = normal xy, b = coverage)
		const trees = { albedo: makeTexture( 'treeAlbedo', tA.width, tA.height, pixels( tA ), 'linearClamp' ), hint: makeTexture( 'treeHint', tH.width, tH.height, pixels( tH ), 'linearClamp' ), meta: tMeta };

		return { near, ring: ringTex, grass, norms, soil, canopy, trees };

	} )();
	return loaded;

}

const AERIAL_WGSL = /* wgsl */`
// ground colour of the orthophoto at a world position (linear), blended near > mid > far. The three
// images are all centred on the pad; weights fall off toward each image's edge.
fn terAerial( xz: vec2f ) -> vec3f {
	let un = xz / ${ AERIAL.near.toFixed( 1 ) } + 0.5;
	let um = xz / ${ AERIAL.mid.toFixed( 1 ) } + 0.5;
	let uf = xz / ${ AERIAL.far.toFixed( 1 ) } + 0.5;
	let cn = clamp( un, vec2f( 0.001 ), vec2f( 0.999 ) );
	let cm = clamp( um, vec2f( 0.002 ), vec2f( 0.998 ) ) * vec2f( 0.5, 1.0 );
	let cf = clamp( uf, vec2f( 0.002 ), vec2f( 0.998 ) ) * vec2f( 0.5, 1.0 ) + vec2f( 0.5, 0.0 );
	let n = textureSample( terrainAerialNearTex, smpLinearClamp, cn ).rgb;
	let m = textureSample( terrainAerialRingTex, smpLinearClamp, cm ).rgb;
	let f = textureSample( terrainAerialRingTex, smpLinearClamp, cf ).rgb;
	let wn = 1.0 - smoothstep( 0.4, 0.5, max( abs( un.x - 0.5 ), abs( un.y - 0.5 ) ) );
	let wm = 1.0 - smoothstep( 0.4, 0.5, max( abs( um.x - 0.5 ), abs( um.y - 0.5 ) ) );
	let c = mix( mix( f, m, wm ), n, wn );
	return pow( c, vec3f( 2.2 ) );
}

// same colour with an explicit mip level (vertex shaders: grass clump tint)
fn terAerialLod( xz: vec2f, lod: f32 ) -> vec3f {
	let un = xz / ${ AERIAL.near.toFixed( 1 ) } + 0.5;
	let cn = clamp( un, vec2f( 0.001 ), vec2f( 0.999 ) );
	let n = textureSampleLevel( terrainAerialNearTex, smpLinearClamp, cn, lod ).rgb;
	let m = textureSampleLevel( terrainAerialRingTex, smpLinearClamp, clamp( xz / ${ AERIAL.mid.toFixed( 1 ) } + 0.5, vec2f( 0.002 ), vec2f( 0.998 ) ) * vec2f( 0.5, 1.0 ), lod ).rgb;
	let wn = 1.0 - smoothstep( 0.4, 0.5, max( abs( un.x - 0.5 ), abs( un.y - 0.5 ) ) );
	return pow( mix( m, n, wn ), vec3f( 2.2 ) );
}

// the photoscanned ground sets: returns albedo (linear) and roughness in a; normals via terGroundNormal
fn terGrassTex( uv: vec2f ) -> vec4f {
	let t = textureSample( terrainGrassTex, smpAniso4Repeat, uv );
	return vec4f( pow( t.rgb, vec3f( 2.2 ) ), t.a );
}
fn terSoilTex( uv: vec2f ) -> vec3f {
	return pow( textureSample( terrainSoilTex, smpAniso4Repeat, uv ).rgb, vec3f( 2.2 ) );
}
// tangent-space xy of the grass (xy) and soil (zw) normal maps, in [-1, 1]
fn terGroundNormals( uvGrass: vec2f, uvSoil: vec2f ) -> vec4f {
	let a = textureSample( terrainGroundNormTex, smpAniso4Repeat, uvGrass ).rg;
	let b = textureSample( terrainGroundNormTex, smpAniso4Repeat, uvSoil ).ba;
	return vec4f( a * 2.0 - 1.0, b * 2.0 - 1.0 );
}
`;

let mod = null;
export function aerialModule() {

	if ( mod ) return mod;
	if ( ! loaded ) throw new Error( 'loadAerial() must resolve before the terrain is built' );
	const d = loaded.__value;
	mod = new ShaderModule( {
		name: 'terrainAerial',
		deps: [ commonModule ],
		bindings: {
			terrainAerialNearTex: { texture: d.near },
			terrainAerialRingTex: { texture: d.ring },
			terrainGrassTex: { texture: d.grass },
			terrainGroundNormTex: { texture: d.norms },
			terrainSoilTex: { texture: d.soil },
		},
		code: AERIAL_WGSL,
	} );
	return mod;

}

export async function prepareAerial() {

	const d = await loadAerial();
	loaded.__value = d;
	return d;

}

// tree and shrub sites read off the near orthophoto (valid after prepareAerial())
export function getAerialSites() {

	return loaded && loaded.__value ? loaded.__value.canopy : { trees: [], shrubs: [] };

}

// the generated tree impostor atlas ( { albedo, hint, meta } ), once loadAerial() has resolved
export function getAerialTrees() {

	return loaded && loaded.__value ? loaded.__value.trees : null;

}
