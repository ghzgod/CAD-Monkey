import { Vector3, Vector2 } from '../engine/math/index.js';
import { UniformBlock } from '../engine/gpu/Shader.js';
import { fxMesh, FX_COMMON } from './fx/FxMesh.js';

// Rain streaks around the camera: a box of falling lines wrapped around the view, slanted by the
// wind, each drawn at least a pixel wide with opacity set by its real coverage so it holds still
// under the temporal filter. Faint and lit by the sky; brighter when backlit by the sun.
const COUNT = 9000;
const BOX = 16;

export class Rain {

	constructor( field ) {

		this.field = field;
		this.intensity = 0;
		this.uniforms = new UniformBlock( 'RainParams', {
			camPos: [ 'vec3f', new Vector3() ],
			drift: [ 'vec2f', new Vector2() ],
			intensity: [ 'f32', 0 ],
			slant: [ 'vec2f', new Vector2() ],
		}, { label: 'rain' } );
		this.u = this.uniforms.fields;
		const B = BOX.toFixed( 1 );
		const { mesh } = fxMesh( {
			name: 'Rain', count: COUNT, uniforms: this.uniforms, uniformName: 'rain', code: FX_COMMON,
			varyings: { vK: 'vec4f', vUV: 'vec2f' },
			order: 26,
			vertex: /* wgsl */`
	let id = f32( v.instance );
	let h = vec3f( fxHash( id * 0.713 + 0.37 ), fxHash( id * 1.391 + 5.1 ), fxHash( id * 2.173 + 11.7 ) );
	let Bx = ${ B };
	let fall = 7.5 + h.z * 1.8;
	let t = frame.time;
	// the column is wrapped around the camera; each streak falls and wraps in height
	let local = ( fract( h.xz + ( rain.drift - rain.camPos.xz ) / Bx ) - 0.5 ) * Bx;
	let yy = fract( h.y - t * fall / ( Bx * 0.9 ) );
	let p = vec3f( rain.camPos.x + local.x, rain.camPos.y + ( yy - 0.5 ) * Bx * 0.9 , rain.camPos.z + local.y );
	let vel = vec3f( rain.slant.x, - fall, rain.slant.y );
	let dir = normalize( vel );
	let toCam = frame.cameraPos - p;
	let dist = max( length( toCam ), 0.05 );
	let Vd = toCam / dist;
	let right = normalize( cross( dir, Vd ) + vec3f( 1e-6 ) );
	let len = 0.22 + h.x * 0.1;
	let pixel = dist * 2.0 / ( frame.proj[ 1 ][ 1 ] * frame.resolution.y );
	let wd = max( 0.0016, pixel * 1.0 );
	let cover = clamp( 0.0016 / wd, 0.0, 1.0 );
	let c = v.position.xy;
	let world = p + dir * ( c.y * len * 0.5 ) + right * ( c.x * wd );
	let keep = select( 0.0, 1.0, h.x * 0.999 + 0.0005 < rain.intensity );
	let nearFade = smoothstep( 0.3, 1.2, dist ) * smoothstep( Bx * 0.5, Bx * 0.28, dist );
	let cosT = - dot( Vd, frame.sunDir );
	let lightC = frame.skyIrradiance * 0.9 + frame.sunColor * fxHG( cosT, 0.7 ) * 1.6 * 0.2;
	o.vK = vec4f( lightC, cover * keep * nearFade * 0.2 );
	o.vUV = c;
	v.useWorld = true;
	v.worldPos = select( vec3f( 0.0, -1e5, 0.0 ), world, keep * nearFade > 0.0 );
	v.worldNormal = Vd;
	v.prevWorldPos = v.worldPos - vel * frame.dt;
`,
			surface: /* wgsl */`
	let a = in.vs.vK.w * ( 1.0 - abs( in.vs.vUV.y ) * 0.35 ) * ( 1.0 - abs( in.vs.vUV.x ) * 0.5 );
	if ( a < 0.003 ) { discard; }
	s.albedo = in.vs.vK.rgb * a;
	s.emissive = vec3f( 0.0 );
	s.alpha = a;
`,
			output: 'r.color = vec4f( s.albedo, s.alpha );',
		} );
		this.mesh = mesh;
		field.scene.add( mesh );

	}

	update( dt, camera ) {

		this.mesh.visible = this.intensity > 0.01;
		if ( ! this.mesh.visible ) return;
		const u = this.u;
		u.camPos.value.copy( camera.position );
		u.intensity.value = this.intensity;
		const w = this.field.windVector;
		u.slant.value.set( w.x * 0.55, w.z * 0.55 );
		u.drift.value.x = ( u.drift.value.x + w.x * 0.3 * dt ) % BOX;
		u.drift.value.y = ( u.drift.value.y + w.z * 0.3 * dt ) % BOX;

	}

}
