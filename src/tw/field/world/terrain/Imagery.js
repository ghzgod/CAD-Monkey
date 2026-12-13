import { GPU } from '../../../engine/gpu/GPU.js';
import { Texture } from '../../../engine/gpu/Texture.js';
import { generateMipmaps } from '../../../engine/gpu/Mipmaps.js';
import { ShaderModule } from '../../../engine/gpu/Shader.js';

// Ground imagery beyond the hand-built yard: public-domain USDA NAIP orthoimagery, baked offline into two static
// square mosaics (tools/bake_imagery.mjs) beside layout.json, which holds the placement in metres. No network
// service is contacted and no geographic coordinate is needed here.
//   NEAR  about +-2.4 km (~1.85 m/px)
//   FAR   about +-15 km (~14.8 m/px)
// Texels not yet uploaded (or failed) keep alpha 0, so the shader falls back to the procedural ground there.
//
//   imageryModule()                      shader module with the two mosaics and terImagery( xz, near, far )
//   startImagery( { near, far, ready } )   uniform handles ( mat.uniforms.* ); resolves a stats object
export const IMAGERY_CREDIT = 'Imagery: USDA, USGS The National Map';
const ROOT = ( ( import.meta.env && import.meta.env.BASE_URL ) || './' ) + 'field/aerial/tiles/';
const STRIP = 256; // rows uploaded per step, one step per frame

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

async function fetchImage( file ) {

	const r = await fetch( ROOT + file );
	if ( ! r.ok ) throw new Error( file + ' ' + r.status );
	const blob = await r.blob();
	return { bmp: await createImageBitmap( blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' } ), bytes: blob.size };

}

const nextFrame = () => new Promise( ( r ) => requestAnimationFrame( () => r() ) );

export async function startImagery( handles ) {

	const stats = { tiles: 0, failed: 0, bytes: 0, ms: 0 };
	if ( ! imageryModule() ) return stats;
	const t0 = performance.now();
	let layout;
	try {

		const r = await fetch( ROOT + 'layout.json' );
		if ( ! r.ok ) throw new Error( 'layout ' + r.status );
		layout = await r.json();

	} catch ( e ) {

		console.info( 'imagery: not available, procedural ground kept' );
		return stats;

	}
	const levels = [
		{ tex: nearTex, uni: handles.near, p: layout.near },
		{ tex: farTex, uni: handles.far, p: layout.far },
	];
	await Promise.all( levels.map( async ( L ) => {

		try {

			const { bmp, bytes } = await fetchImage( L.p.file );
			L.tex.resize( L.p.px, L.p.px );
			const gpu = L.tex.getGPU();
			for ( let y = 0; y < L.p.px; y += STRIP ) {

				const h = Math.min( STRIP, bmp.height - y );
				GPU.device.queue.copyExternalImageToTexture( { source: bmp, origin: { x: 0, y } }, { texture: gpu, origin: { x: 0, y } }, { width: Math.min( L.p.px, bmp.width ), height: h } );
				await nextFrame();

			}
			bmp.close();
			L.ok = true;
			stats.tiles ++;
			stats.bytes += bytes;

		} catch ( e ) {

			stats.failed ++;

		}

	} ) );

	if ( stats.tiles === 0 ) {

		console.info( 'imagery: no images, procedural ground kept' );
		return stats;

	}
	for ( const L of levels ) {

		if ( ! L.ok ) continue;
		generateMipmaps( L.tex );
		L.uni.value.set( L.p.u0, L.p.v0, L.p.k );

	}
	handles.ready.value = 1;
	stats.ms = Math.round( performance.now() - t0 );
	stats.levels = levels.map( ( L ) => ( { px: L.p.px, ok: !! L.ok } ) );
	console.info( `imagery: ${ stats.tiles } mosaics, ${ ( stats.bytes / 1048576 ).toFixed( 1 ) } MB, ${ stats.failed } failed` );
	window.__imagery = stats;
	return stats;

}
