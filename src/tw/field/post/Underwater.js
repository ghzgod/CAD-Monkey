import { ShaderModule, UniformBlock } from '../../engine/gpu/Shader.js';
import { commonModule } from '../../engine/render/wgsl/common.js';
import { Matrix4, Vector3, Vector4 } from '../../engine/math/index.js';

// Tidewater's post/Underwater.js reduced to the part the air-only meadow needs. The original also
// owns the water medium at the lens, Beer-Lambert absorption, caustic shafts and the meniscus band;
// none of that exists here (no sea), so the medium is always air and the composite is a pass-through
// of the lit scene. What the rest of the post chain consumes is kept with the same names:
//
// WGSL (this.module, prefix `underwater`), used by PostFX and AirHaze:
//   fn underwaterViewZ( d: f32 ) -> f32            reversed-Z depth -> view Z (negative)
//   fn underwaterViewRay( uv: vec2f ) -> vec3f     view-space ray (z = -1)
//   fn underwaterWorldDir( uv: vec2f ) -> vec3f
//   fn underwaterMedium( uv: vec2f ) -> f32        always 0 (air)
//   fn underwaterComposite( uv: vec2f, pixel: vec2f ) -> vec4f
//                                                  calls `postSceneSample( uv ) -> vec3f`, which the shader
//                                                  using it defines (lit scene colour with AO and haze)
// Uniforms `underwaterParams`: camWorld, camPos, lensDistance, proj ( p00, p11, near, far ).
export const LENS_REACH = 0.35;

export class Underwater {

	constructor( { depthTexture, maskTexture } = {} ) {

		this.depthTexture = depthTexture;
		this.maskTexture = maskTexture;
		this.mediumTexture = null; // render target of the medium pass, set by the post chain

		this.uniforms = new UniformBlock( 'UnderwaterParams', {
			camWorld: [ 'mat4x4f', new Matrix4() ],
			camPos: [ 'vec3f', new Vector3() ],
			lensDistance: [ 'f32', 0.1 ], // = camera.near
			proj: [ 'vec4f', new Vector4( 1, 1, 0.1, 1000 ) ], // p00, p11, near, far
			band: [ 'f32', 0 ],
			enabled: [ 'f32', 0 ],
			shafts: [ 'f32', 0 ],
			torchBeam: [ 'f32', 0 ],
			hasShafts: [ 'f32', 0 ],
		}, { label: 'underwater' } );
		const U = this.uniforms.fields;
		this.lensDistance = U.lensDistance;
		this.shafts = U.shafts;
		this.band = U.band;
		this.enabled = U.enabled;
		this.torchBeam = U.torchBeam;
		this.camPos = U.camPos;
		this.camWorld = U.camWorld;
		this.proj = U.proj;
		this._module = null;
		this._compositeModule = null;

	}

	setSize() {}

	updateCamera( camera ) {

		camera.updateMatrixWorld();
		this.camPos.value.setFromMatrixPosition( camera.matrixWorld );
		this.camWorld.value.copy( camera.matrixWorld );
		const e = camera.projectionMatrix.elements;
		this.proj.value.set( e[ 0 ], e[ 5 ], camera.near, camera.far );
		this.lensDistance.value = camera.near;

	}

	get module() {

		if ( this._module ) return this._module;
		this._module = new ShaderModule( {
			name: 'underwater',
			deps: [ commonModule ],
			uniforms: this.uniforms,
			uniformName: 'underwaterParams',
			code: /* wgsl */`
// reversed-Z depth -> view Z (negative)
fn underwaterViewZ( d: f32 ) -> f32 {
	let n = underwaterParams.proj.z; let f = underwaterParams.proj.w;
	return n * f / ( ( n - f ) * d - n );
}

// view-space ray for screen uv (unnormalized, z = -1)
fn underwaterViewRay( uv: vec2f ) -> vec3f {
	let ndc = vec2f( uv.x * 2.0 - 1.0, ( 1.0 - uv.y ) * 2.0 - 1.0 );
	return vec3f( ndc.x / underwaterParams.proj.x, ndc.y / underwaterParams.proj.y, -1.0 );
}

fn underwaterWorldDir( uv: vec2f ) -> vec3f {
	return normalize( ( underwaterParams.camWorld * vec4f( underwaterViewRay( uv ), 0.0 ) ).xyz );
}

// no water in this world: every lens pixel is air
fn underwaterMedium( uv: vec2f ) -> f32 {
	return 0.0;
}
`,
		} );
		return this._module;

	}

	get compositeModule() {

		if ( this._compositeModule ) return this._compositeModule;
		this._compositeModule = new ShaderModule( {
			name: 'underwater-composite',
			deps: [ this.module ],
			code: /* wgsl */`
fn underwaterComposite( uv: vec2f, pixel: vec2f ) -> vec4f {
	return vec4f( postSceneSample( uv ), 1.0 );
}
`,
		} );
		return this._compositeModule;

	}

}
