import { Material } from '../../engine/render/Material.js';
import { Mesh } from '../../engine/scene/Mesh.js';
import { PlaneGeometry } from '../../engine/geometry/index.js';
import { ShaderModule } from '../../engine/gpu/Shader.js';
import { Texture } from '../../engine/gpu/Texture.js';
import { LAYERS } from '../core/SceneRenderer.js';

// Instanced camera-facing quads in the transparent layer: the base of the rain streaks, the flame, the
// sparks and the smoke puffs (the same recipe as Tidewater's AirMotes). `vertex` and `surface` are WGSL
// bodies; the vertex body sees `v.instance`, `v.position.xy` (the quad corner, -1..1) and the uniform
// block under `uniformName`; it must set `v.useWorld`, `v.worldPos` and `v.worldNormal`.
export function fxMesh( { name, count, uniforms, uniformName, code = '', textures = {}, varyings = {}, vertex, surface, output, blending = 'premultiplied', order = 22, depthWrite = false } ) {

	const params = new ShaderModule( { name: name + 'Params', uniforms, uniformName, code } );
	const mat = new Material( {
		name, modules: [ params ], lit: false, transparent: true, depthWrite, depthTest: true, side: 'double',
		blending, defines: { VELOCITY_OPAQUE: 0 }, varyings, textures, vertex, surface, output,
	} );
	const geo = new PlaneGeometry( 2, 2 );
	geo.instanceCount = count;
	const mesh = new Mesh( geo, mat );
	mesh.name = name;
	mesh.frustumCulled = false;
	mesh.castShadow = false;
	mesh.receiveShadow = false;
	mesh.renderOrder = order;
	mesh.layers.set( LAYERS.TRANSPARENT );
	return { mesh, material: mat };

}

// N rgba32float texels, 64 wide, rewritten from the CPU each frame
export function dataTexture( label, n ) {

	const W = 64, H = Math.max( 1, Math.ceil( n / W ) );
	const data = new Float32Array( W * H * 4 );
	const tex = new Texture( { label, width: W, height: H, format: 'rgba32float', data } );
	return { tex, data, W, H };

}

export const FX_COMMON = /* wgsl */`
fn fxHash( n: f32 ) -> f32 { return fract( sin( n * 91.3458 ) * 47453.5453 ); }
fn fxHash2( p: vec2f ) -> f32 { return fract( sin( dot( p, vec2f( 127.1, 311.7 ) ) ) * 43758.5453 ); }
fn fxVNoise( p: vec2f ) -> f32 {
	let i = floor( p ); let f = fract( p );
	let u = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( fxHash2( i ), fxHash2( i + vec2f( 1.0, 0.0 ) ), u.x ), mix( fxHash2( i + vec2f( 0.0, 1.0 ) ), fxHash2( i + vec2f( 1.0, 1.0 ) ), u.x ), u.y );
}
fn fxHG( cosT: f32, g: f32 ) -> f32 { return ( ( 1.0 - g * g ) / ( 12.566 ) ) / pow( max( 1.0 + g * g - cosT * 2.0 * g, 1e-4 ), 1.5 ); }
`;
