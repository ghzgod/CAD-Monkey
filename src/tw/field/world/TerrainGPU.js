import { Vector3 } from '../../engine/math/index.js';
import { Texture } from '../../engine/gpu/Texture.js';
import { generateMipmaps } from '../../engine/gpu/Mipmaps.js';
import { ShaderModule, UniformBlock } from '../../engine/gpu/Shader.js';
import { ComputeKernel } from '../../engine/gpu/Compute.js';
import { commonModule } from '../../engine/render/wgsl/common.js';
import { G } from '../../engine/render/Frame.js';
import { bakeTerrainMaps, buildShadowHeights } from './terrain/TerrainBake.js';
import { getDetailTexture } from './terrain/DetailTextures.js';
import { detailBinding } from './terrain/TerrainShading.js';
import { ditchModule } from './terrain/Ditch.js';

// GPU-side terrain data shared by every shader that needs ground height: the terrain mesh, grass,
// plants, particles, smoke. Reworked for the launch field: no shore field; the height lookup blends the
// near grid (2 m texels, 2 km) into a far grid (64 m texels, 65 km) so the meadow rolls out to the horizon.
//
// Textures (all over the terrain domain unless noted):
//   heightTexture  R32F   exact near heights, bilinear filtering done manually (heightAt)
//   farHeightTexture R32F far heights (the whole 65 km), blended in outside the near grid
//   normalTexture  RGBA8  macro normal xz (encoded), mown-turf weight, baked ambient occlusion (mipmapped)
//   splatTexture   RGBA8  farm track body, track verge, hedge base, reserved (mipmapped)
//   detailTexture  RGBA8  512^2 tileable detail heights (rock, soil, sand, fbm), see DetailTextures
//   shadowHeightTexture R16F 512^2 (4 m) heights with max-mips (input of the sun shadow bake)
//   sunShadowTexture    RGBA16F storage 512^2: 'shadow top' height and occluder distance toward the
//                       key light, re-baked on the GPU when G.sunDir moves (updateSunShadow)
//
// WGSL module (`terrainGPU.module`, prefix `terrain`), usable from any stage unless noted:
//   terrainUvOf( xz: vec2f ) -> vec2f                   domain uv (0..1) of a world xz
//   terrainHeightAt( xz: vec2f ) -> f32                 exact bilinear height (-90 outside the domain)
//   terrainNormalRock( xz: vec2f ) -> vec4f             macro normal xz (-1..1), mown weight, AO , fragment only
//                                                       (implicit derivatives); terrainNormalRockLevel( xz, level )
//   terrainNormalAt( xz: vec2f ) -> vec3f               unit macro normal (mip 0, any stage)
//   terrainSplat( xz: vec2f ) -> vec4f                  sand, paths, gullies / seagrass, rubble , fragment only;
//                                                       terrainSplatLevel( xz, level )
//   terrainSunShadowAt( P: vec3f ) -> f32               heightfield sun shadow: 0 in the hills' shadow .. 1 lit
//   terrainInsideNear( xz: vec2f ) -> f32               1 inside the near grid, easing to 0 at its edge
// Bindings: terrainParams (TerrainParams: origin, size, res, farOrigin, farSize, farRes, sunBake, sunBaked),
// terrainHeightTex, terrainFarHeightTex, terrainNormalTex, terrainSplatTex, terrainDetailTex (tileable: sample
// with smpLinearRepeat / smpAnisoRepeat), terrainSunShadowTex.
const SUN_N = 512;
const SUN_T0 = 24; // m: nearer occluders are left to the shadow map / N.L
const SUN_DT0 = 6;
const SUN_GROWTH = 1.22;
const SUN_STEPS = 24; // reaches ~3 km

function dataTexture( data, width, height, format, label, mips = false ) {

	const tex = new Texture( { label, width, height, format, mips, usage: [ 'sample', 'copyDst' ], data } );
	tex.getGPU();
	if ( mips === true ) generateMipmaps( tex );
	return tex;

}

export class TerrainGPU {

	constructor( terrain ) {

		this.terrain = terrain;
		const res = terrain.res;
		const t0 = performance.now();

		// heights: R32F, loaded with manual bilinear filtering (no sampler / float filtering needed)
		this.heightTexture = dataTexture( terrain.heights, res, res, 'r32float', 'terrainHeights' );
		this.farHeightTexture = dataTexture( terrain.far.heights, terrain.far.res, terrain.far.res, 'r32float', 'terrainFarHeights' );

		const maps = bakeTerrainMaps( terrain );
		// trilinear, clamp to edge (smpLinearClamp), linear data (no color space)
		this.normalTexture = dataTexture( maps.normal, res, res, 'rgba8unorm', 'terrainNormalRockAO', true );
		this.splatTexture = dataTexture( maps.splat, res, res, 'rgba8unorm', 'terrainSplat', true );
		this.detailTexture = getDetailTexture();

		// coarse heights for the sun shadow march (half float is filterable everywhere)
		const sh = buildShadowHeights( terrain, 4 );
		const st = new Texture( { label: 'terrainShadowHeights', width: sh.levels[ 0 ].width, height: sh.levels[ 0 ].height, format: 'r16float', mips: sh.levels.length, usage: [ 'sample', 'copyDst' ] } );
		st.getGPU();
		sh.levels.forEach( ( l, i ) => st.upload( l.data, { mip: i, width: l.width, height: l.height } ) );
		this.shadowHeightTexture = st;
		this.shadowTexel = sh.texel;
		this.maxHeight = sh.maxHeight;

		this.size = terrain.size;
		this.origin = terrain.origin;
		this.res = res;

		this.uniforms = new UniformBlock( 'TerrainParams', {
			origin: [ 'f32', terrain.origin ],
			size: [ 'f32', terrain.size ],
			res: [ 'f32', res ],
			farOrigin: [ 'f32', terrain.far.origin ],
			farSize: [ 'f32', terrain.far.size ],
			farRes: [ 'f32', terrain.far.res ],
			sunBake: [ 'vec3f', new Vector3( 0, 1, 0 ) ],
			sunBaked: [ 'f32', 0 ], // 0 until the first bake: everything lit
		}, { label: 'terrainParams' } );
		// three-style handles (terOrigin / terSize / terSunBake / terSunBaked)
		this.uOrigin = this.uniforms.fields.origin;
		this.uSize = this.uniforms.fields.size;

		this._initSunShadow();

		this.module = new ShaderModule( {
			name: 'terrain',
			deps: [ commonModule, ditchModule() ],
			uniforms: this.uniforms,
			bindings: {
				terrainHeightTex: { texture: this.heightTexture, sampleType: 'unfilterable-float' },
				terrainFarHeightTex: { texture: this.farHeightTexture, sampleType: 'unfilterable-float' },
				terrainNormalTex: { texture: this.normalTexture },
				terrainSplatTex: { texture: this.splatTexture },
				terrainDetailTex: detailBinding(),
				terrainSunShadowTex: { texture: this.sunShadowTexture },
			},
			code: TERRAIN_WGSL,
		} );

		// the former TerrainLightingModel: multiplies the key light by the heightfield sun shadow.
		// Materials add it to `modules` and set the define MATERIAL_SUN_MODULATION: 1.
		this.sunModulationModule = new ShaderModule( {
			name: 'terrainSunModulation',
			deps: [ this.module ],
			code: 'fn materialSunModulation( P: vec3f, N: vec3f ) -> vec3f { return vec3f( terrainSunShadowAt( P ) ); }',
		} );

		this.timings = { ...maps.ms, detail: this.detailTexture.userData.ms, total: performance.now() - t0 };

	}

	// ------------------------------------------------------------ heightfield sun shadow

	// World-space shadow map of the terrain for the key light: for every 4 m cell the lowest height
	// that still sees the light past the terrain (max over the march of h(q) - t * tan(elevation))
	// and the distance to that occluder (penumbra width). One texture fetch gives soft, long hill
	// shadows for any point - terrain, rocks, buildings, plants - far beyond the shadow map range.
	_initSunShadow() {

		// nearest + textureLoad (manual bilinear in terrainSunShadowAt): no sampler needed, every lit
		// material includes this lookup
		this.sunShadowTexture = new Texture( { label: 'terrainSunShadow', width: SUN_N, height: SUN_N, format: 'rgba16float', usage: [ 'sample', 'storage' ] } );
		this.uSunBake = this.uniforms.fields.sunBake;
		this.uSunBaked = this.uniforms.fields.sunBaked;
		this._sunBaked = false;

		const invTexel = 1 / this.shadowTexel;
		this.sunShadowKernel = new ComputeKernel( {
			label: 'Terrain Sun Shadow',
			modules: [ commonModule ],
			bindings: {
				terrainParams: { uniform: this.uniforms },
				terrainShadowHeights: { texture: this.shadowHeightTexture },
				terrainSunShadowOut: { storageTexture: this.sunShadowTexture, access: 'write' },
			},
			workgroupSize: [ 8, 8, 1 ],
			code: /* wgsl */`
@compute @workgroup_size( WG_X, WG_Y, WG_Z )
fn main( @builtin( global_invocation_id ) gid: vec3u ) {
	if ( gid.x >= ${ SUN_N }u || gid.y >= ${ SUN_N }u ) { return; }
	let ij = vec2f( gid.xy );
	let xz = ( ij + 0.5 ) / ${ SUN_N }.0 * terrainParams.size + terrainParams.origin;
	let L = terrainParams.sunBake;
	let lxz = max( length( L.xz ), 1e-4 );
	let dir = L.xz / lxz;
	let tanEl = L.y / lxz;
	var top = -1e4;
	var occ = 0.0;
	var t = f32( ${ SUN_T0 } );
	var dt = f32( ${ SUN_DT0 } );
	for ( var i = 0; i < ${ SUN_STEPS }; i++ ) {
		let q = xz + dir * t;
		let uv = ( q - terrainParams.origin ) / terrainParams.size;
		let hq = textureSampleLevel( terrainShadowHeights, smpLinearClamp, uv, log2( max( dt * ${ invTexel.toFixed( 8 ) }, 1.0 ) ) ).x;
		let v = hq - t * tanEl;
		if ( v > top ) {
			top = v;
			occ = t;
		}
		dt *= ${ SUN_GROWTH };
		t += dt;
	}
	textureStore( terrainSunShadowOut, vec2u( gid.xy ), vec4f( top, occ, 0.0, 1.0 ) );
}
`,
		} );

	}

	// Re-bake the sun shadow map when the key light moved (cheap: ~6 M texture fetches).
	// `renderer` is unused (kept for the call sites); the dispatch records into the frame encoder.
	updateSunShadow( renderer, force = false ) {

		const L = G.sunDir.value;
		if ( ! force && this._sunBaked && L.angleTo( this.uSunBake.value ) < 0.0015 ) return false;
		this.uSunBake.value.copy( L );
		this.sunShadowKernel.dispatch( [ SUN_N / 8, SUN_N / 8, 1 ] );
		this._sunBaked = true;
		this.uSunBaked.value = 1;
		return true;

	}

}

const TERRAIN_WGSL = /* wgsl */`
fn terrainUvOf( xz: vec2f ) -> vec2f {
	return ( xz - terrainParams.origin ) / terrainParams.size;
}

// 1 inside the near grid, easing to 0 over its outer 12 % (square distance from the center)
fn terrainInsideNear( xz: vec2f ) -> f32 {
	let q = abs( ( xz - terrainParams.origin ) / terrainParams.size - 0.5 ) * 2.0;
	return 1.0 - smoothstep( 0.86, 0.985, max( q.x, q.y ) );
}

fn terrainBilinearNear( xz: vec2f ) -> f32 {
	let res = terrainParams.res;
	let f = ( xz - terrainParams.origin ) / terrainParams.size * res - 0.5;
	let fc = clamp( f, vec2f( 0.0 ), vec2f( res - 1.001 ) );
	let i = floor( fc );
	let t = fract( fc );
	let ii = vec2i( i );
	let a = textureLoad( terrainHeightTex, ii, 0 ).x;
	let b = textureLoad( terrainHeightTex, ii + vec2i( 1, 0 ), 0 ).x;
	let c = textureLoad( terrainHeightTex, ii + vec2i( 0, 1 ), 0 ).x;
	let d = textureLoad( terrainHeightTex, ii + vec2i( 1, 1 ), 0 ).x;
	return mix( mix( a, b, t.x ), mix( c, d, t.x ), t.y );
}

fn terrainBilinearFar( xz: vec2f ) -> f32 {
	let res = terrainParams.farRes;
	let f = ( xz - terrainParams.farOrigin ) / terrainParams.farSize * res - 0.5;
	let fc = clamp( f, vec2f( 0.0 ), vec2f( res - 1.001 ) );
	let i = floor( fc );
	let t = fract( fc );
	let ii = vec2i( i );
	let a = textureLoad( terrainFarHeightTex, ii, 0 ).x;
	let b = textureLoad( terrainFarHeightTex, ii + vec2i( 1, 0 ), 0 ).x;
	let c = textureLoad( terrainFarHeightTex, ii + vec2i( 0, 1 ), 0 ).x;
	let d = textureLoad( terrainFarHeightTex, ii + vec2i( 1, 1 ), 0 ).x;
	return mix( mix( a, b, t.x ), mix( c, d, t.x ), t.y );
}

// height at world xz: the exact near grid inside, the far grid outside (matches TerrainData.heightAt)
fn terrainGridAt( xz: vec2f ) -> f32 {
	let w = terrainInsideNear( xz );
	if ( w >= 1.0 ) { return terrainBilinearNear( xz ); }
	if ( w <= 0.0 ) { return terrainBilinearFar( xz ); }
	return mix( terrainBilinearFar( xz ), terrainBilinearNear( xz ), w );
}
// the grid plus the yard lawn's ditch, dug analytically because it is narrower than a 2 m texel (Ditch.js)
fn terrainHeightAt( xz: vec2f ) -> f32 {
	return terrainGridAt( xz ) - terDitchDepth( xz );
}

// macro normal (xz components) from the far grid heights, central differences over one far texel
fn terrainFarNormalXZ( xz: vec2f ) -> vec2f {
	let e = terrainParams.farSize / terrainParams.farRes;
	let hx = terrainBilinearFar( xz + vec2f( e, 0.0 ) ) - terrainBilinearFar( xz - vec2f( e, 0.0 ) );
	let hz = terrainBilinearFar( xz + vec2f( 0.0, e ) ) - terrainBilinearFar( xz - vec2f( 0.0, e ) );
	let n = normalize( vec3f( -hx, 2.0 * e, -hz ) );
	return n.xz;
}

// filtered normal (xz components), rock mask, ambient occlusion
fn terrainNormalRock( xz: vec2f ) -> vec4f {
	let s = textureSample( terrainNormalTex, smpLinearClamp, terrainUvOf( xz ) );
	let w = terrainInsideNear( xz );
	var n = s.xy * 2.0 - 1.0;
	var mown = s.z;
	var ao = s.w;
	if ( w < 1.0 ) {
		n = mix( terrainFarNormalXZ( xz ), n, w );
		mown = mown * w;
		ao = mix( 1.0, ao, w );
	}
	return vec4f( n, mown, ao );
}
// explicit mip (e.g. in the vertex stage)
fn terrainNormalRockLevel( xz: vec2f, level: f32 ) -> vec4f {
	let s = textureSampleLevel( terrainNormalTex, smpLinearClamp, terrainUvOf( xz ), level );
	let w = terrainInsideNear( xz );
	var n = s.xy * 2.0 - 1.0;
	var mown = s.z;
	var ao = s.w;
	if ( w < 1.0 ) {
		n = mix( terrainFarNormalXZ( xz ), n, w );
		mown = mown * w;
		ao = mix( 1.0, ao, w );
	}
	return vec4f( n, mown, ao );
}
fn terrainNormalAt( xz: vec2f ) -> vec3f {
	let nr = terrainNormalRockLevel( xz, 0.0 );
	return normalize( vec3f( nr.x, sqrt( max( 1.0 - nr.x * nr.x - nr.y * nr.y, 0.0025 ) ), nr.y ) );
}

// loose sand, worn ground / paths, gullies (land) or seagrass (seabed), seabed rubble (the
// eroded beach scarp face on land)
fn terrainSplat( xz: vec2f ) -> vec4f {
	return textureSample( terrainSplatTex, smpLinearClamp, terrainUvOf( xz ) ) * terrainInsideNear( xz );
}
fn terrainSplatLevel( xz: vec2f, level: f32 ) -> vec4f {
	return textureSampleLevel( terrainSplatTex, smpLinearClamp, terrainUvOf( xz ), level ) * terrainInsideNear( xz );
}

// 0 (in the terrain's shadow) .. 1 (lit) for a world position, soft penumbra that widens with the
// occluder distance
fn terrainSunShadowAt( P: vec3f ) -> f32 {
	let N = f32( textureDimensions( terrainSunShadowTex ).x );
	let st = clamp( terrainUvOf( P.xz ) * N - 0.5, vec2f( 0.0 ), vec2f( N - 1.001 ) );
	let i = vec2i( floor( st ) );
	let t = fract( st );
	let s = mix(
		mix( textureLoad( terrainSunShadowTex, i, 0 ), textureLoad( terrainSunShadowTex, i + vec2i( 1, 0 ), 0 ), t.x ),
		mix( textureLoad( terrainSunShadowTex, i + vec2i( 0, 1 ), 0 ), textureLoad( terrainSunShadowTex, i + vec2i( 1, 1 ), 0 ), t.x ),
		t.y
	);
	let w = s.y * 0.012 + 0.35;
	return mix( 1.0, smoothstep( -w, w, P.y - s.x ), terrainParams.sunBaked );
}
`;
