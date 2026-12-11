import { Vector3 } from '../engine/math/index.js';
import { UniformBlock } from '../engine/gpu/Shader.js';
import { mulberry32 } from './util/Noise.js';
import { fxMesh, dataTexture, FX_COMMON } from './fx/FxMesh.js';

// A small solid-motor flame. Two layers:
//   the flame: a camera-facing quad stretched along the exhaust, shaded as a teardrop with a white-yellow
//   core, an orange sheath, flicker moving down its length and faint shock diamonds; HDR emissive so the
//   post chain's bloom picks it up. Length and width follow the thrust (about 0.06 sqrt(N) m long).
//   igniter sparks and ejected embers: a small ring buffer of ballistic points, hot at birth.
// update( dt, state ), state = { burning, thrust (N), position (nozzle exit, world), direction (exhaust
// direction, unit), speed (m/s) }.

const SPARKS = 192;

export class Plume {

	constructor( field ) {

		this.field = field;
		this.rand = mulberry32( 321 );
		this.motor = { thrustN: 10, burnTime: 1.5, diameterMm: 18 };
		this.intensity = 0;
		this.lightIntensity = 0;
		this.lightPosition = new Vector3();
		this.uniforms = new UniformBlock( 'PlumeParams', {
			nozzle: [ 'vec3f', new Vector3() ],
			axis: [ 'vec3f', new Vector3( 0, - 1, 0 ) ],
			length: [ 'f32', 0.2 ],
			width: [ 'f32', 0.03 ],
			intensity: [ 'f32', 0 ],
			sparks: [ 'f32', 0 ],
		}, { label: 'plume' } );
		this.u = this.uniforms.fields;
		const { mesh } = fxMesh( {
			name: 'PlumeFlame', count: 2, uniforms: this.uniforms, uniformName: 'plume', code: FX_COMMON,
			varyings: { vUV: 'vec2f', vL: 'f32' },
			blending: 'add', order: 24,
			vertex: /* wgsl */`
	let layer = f32( v.instance );
	let Vd = normalize( frame.cameraPos - plume.nozzle );
	let ax = normalize( plume.axis );
	var right = cross( ax, Vd );
	let facing = length( right );
	// looking straight down the flame: spread the quad perpendicular to the axis instead
	if ( facing < 0.08 ) { right = cross( ax, vec3f( 1.0, 0.0, 0.0 ) ); }
	right = normalize( right + vec3f( 1e-6 ) );
	let c = v.position.xy;
	let y = ( c.y * 0.5 + 0.5 );
	let along = y * plume.length * ( 1.0 + layer * 0.02 );
	let w = plume.width * mix( 1.0, 1.35, layer );
	let world = plume.nozzle + ax * along + right * ( c.x * w * 0.5 );
	o.vUV = vec2f( c.x, y );
	o.vL = layer;
	v.useWorld = true;
	v.worldPos = select( vec3f( 0.0, -1e5, 0.0 ), world, plume.intensity > 0.01 );
	v.worldNormal = Vd;
`,
			surface: /* wgsl */`
	let x = in.vs.vUV.x; let y = in.vs.vUV.y; let layer = in.vs.vL;
	let t = frame.time;
	// teardrop width profile: wide near the nozzle then tapering
	let prof = sqrt( max( sin( 3.14159 * pow( y, 0.55 ) ), 0.0 ) ) * ( 1.0 - 0.35 * y );
	let fl = fxVNoise( vec2f( y * 6.0 - t * 38.0, layer * 9.0 + t * 3.0 ) ) * 0.5 + fxVNoise( vec2f( y * 13.0 - t * 61.0, x * 3.0 + layer * 5.0 ) ) * 0.5;
	let wob = ( fl - 0.5 ) * 0.5 * y;
	let ax = abs( x - wob * 0.6 );
	let width = prof * mix( 0.62, 1.0, layer ) * ( 0.85 + 0.3 * fl );
	let d = ax / max( width, 1e-3 );
	let inside = 1.0 - smoothstep( 0.55, 1.0, d );
	let core = ( 1.0 - smoothstep( 0.0, 0.7, d ) ) * ( 1.0 - smoothstep( 0.0, 0.8, y ) );
	let diamond = 0.82 + 0.18 * cos( y * 26.0 );
	let fade = ( 1.0 - smoothstep( 0.45, 1.0, y ) ) * smoothstep( 0.0, 0.03, y );
	let hot = vec3f( 12.0, 9.0, 4.2 ) * core * diamond;
	let sheath = mix( vec3f( 7.0, 2.8, 0.55 ), vec3f( 3.2, 0.7, 0.12 ), y ) * inside;
	var col = select( ( hot + sheath ) * 0.55, ( hot * 0.4 + sheath ) * 0.5, layer > 0.5 );
	col = col * fade * plume.intensity * ( 0.9 + 0.2 * fl );
	let a = inside * fade * plume.intensity;
	if ( a < 0.004 ) { discard; }
	s.albedo = col;
	s.emissive = vec3f( 0.0 );
	s.alpha = 1.0;
`,
			output: 'r.color = vec4f( s.albedo, 1.0 );',
		} );
		this.flame = mesh;
		field.scene.add( mesh );

		// sparks
		this.sparks = new Array( SPARKS ).fill( null ).map( () => ( { alive: false, p: new Vector3(), v: new Vector3(), age: 0, life: 0.5 } ) );
		this.head = 0;
		this.tex = { a: dataTexture( 'sparkA', SPARKS ), b: dataTexture( 'sparkB', SPARKS ) };
		const sp = fxMesh( {
			name: 'PlumeSparks', count: SPARKS, uniforms: this.uniforms, uniformName: 'plume', code: FX_COMMON,
			textures: { sparkA: this.tex.a.tex, sparkB: this.tex.b.tex },
			varyings: { vUV: 'vec2f', vK: 'vec2f' },
			blending: 'add', order: 25,
			vertex: /* wgsl */`
	let id = i32( v.instance );
	let A = textureLoad( sparkA, vec2i( id % 64, id / 64 ), 0 );
	let B = textureLoad( sparkB, vec2i( id % 64, id / 64 ), 0 );
	let toCam = frame.cameraPos - A.xyz;
	let dist = max( length( toCam ), 0.05 );
	let Vd = toCam / dist;
	let right = normalize( cross( vec3f( 0.0, 1.0, 0.0 ), Vd ) + vec3f( 1e-5, 0.0, 0.0 ) );
	let up = cross( Vd, right );
	let pixel = dist * 2.0 / ( frame.proj[ 1 ][ 1 ] * frame.resolution.y );
	let size = max( A.w, pixel * 1.4 );
	let cover = clamp( ( A.w / size ) * ( A.w / size ) * 6.0, 0.0, 1.0 );
	let c = v.position.xy;
	o.vUV = c;
	o.vK = vec2f( B.x, cover * B.y );
	v.useWorld = true;
	v.worldPos = select( vec3f( 0.0, -1e5, 0.0 ), A.xyz + right * ( c.x * size ) + up * ( c.y * size ), B.y > 0.0 );
	v.worldNormal = Vd;
`,
			surface: /* wgsl */`
	let g = exp( - dot( in.vs.vUV, in.vs.vUV ) * 3.5 );
	let k = in.vs.vK.x;
	let col = mix( vec3f( 26.0, 12.0, 3.0 ), vec3f( 9.0, 2.2, 0.4 ), k ) * g * in.vs.vK.y;
	if ( g < 0.05 ) { discard; }
	s.albedo = col;
	s.emissive = vec3f( 0.0 );
	s.alpha = 1.0;
`,
			output: 'r.color = vec4f( s.albedo, 1.0 );',
		} );
		this.sparkMesh = sp.mesh;
		field.scene.add( sp.mesh );

	}

	setMotor( { thrustN = 10, burnTime = 1.5, diameterMm = 18 } = {} ) {

		this.motor = { thrustN, burnTime, diameterMm };

	}

	_spark( p, v, life ) {

		const s = this.sparks[ this.head ];
		this.head = ( this.head + 1 ) % SPARKS;
		s.alive = true; s.p.copy( p ); s.v.copy( v ); s.age = 0; s.life = life;

	}

	// ~40 igniter sparks thrown from the clips / nozzle
	igniterSpark( position ) {

		const v = new Vector3();
		for ( let i = 0; i < 44; i ++ ) {

			v.set( this.rand() - 0.5, this.rand() * 0.9 + 0.1, this.rand() - 0.5 ).normalize().multiplyScalar( 1.2 + this.rand() * 2.8 );
			this._spark( position, v, 0.25 + this.rand() * 0.55 );

		}

	}

	update( dt, state ) {

		const T = state.burning ? Math.max( state.thrust, 0 ) : 0;
		const target = state.burning ? Math.min( 1, 0.25 + T / 6 ) : 0;
		this.intensity += ( target - this.intensity ) * ( 1 - Math.exp( - dt / ( state.burning ? 0.04 : 0.06 ) ) );
		const L = 0.06 * Math.sqrt( Math.max( T, 0.5 ) ) * ( 1 + 0.004 * Math.min( state.speed || 0, 100 ) );
		const W = Math.max( this.motor.diameterMm * 0.001 * 1.3, 0.012 ) * ( 0.9 + 0.1 * Math.sqrt( T / 10 + 0.1 ) );
		const u = this.u;
		u.nozzle.value.copy( state.position );
		u.axis.value.copy( state.direction );
		u.length.value = L;
		u.width.value = W;
		u.intensity.value = this.intensity;
		this.lightIntensity = this.intensity * ( 20 + T );
		this.lightPosition.copy( state.position ).addScaledVector( state.direction, L * 0.3 );

		if ( state.burning ) {

			const n = 70 * dt;
			const p = new Vector3(), v = new Vector3();
			for ( let i = 0; i < n + ( this.rand() < n % 1 ? 1 : 0 ); i ++ ) {

				p.copy( state.position ).addScaledVector( state.direction, L * ( 0.35 + this.rand() * 0.6 ) );
				v.copy( state.direction ).multiplyScalar( 3 + this.rand() * 6 );
				v.x += ( this.rand() - 0.5 ) * 2.4; v.y += ( this.rand() - 0.5 ) * 2.4; v.z += ( this.rand() - 0.5 ) * 2.4;
				this._spark( p, v, 0.2 + this.rand() * 0.45 );

			}

		}

		const A = this.tex.a.data, B = this.tex.b.data;
		for ( let i = 0; i < SPARKS; i ++ ) {

			const s = this.sparks[ i ];
			if ( s.alive ) {

				s.age += dt;
				if ( s.age > s.life ) s.alive = false;
				else {

					s.v.y -= 9.81 * dt;
					s.v.multiplyScalar( Math.exp( - dt * 1.2 ) );
					s.p.addScaledVector( s.v, dt );
					const gy = this.field.terrainData.heightAt( s.p.x, s.p.z );
					if ( s.p.y < gy ) { s.p.y = gy; s.v.y = Math.abs( s.v.y ) * 0.3; s.v.x *= 0.5; s.v.z *= 0.5; }

				}

			}

			const j = i * 4;
			if ( s.alive ) {

				const k = s.age / s.life;
				A[ j ] = s.p.x; A[ j + 1 ] = s.p.y; A[ j + 2 ] = s.p.z; A[ j + 3 ] = 0.0035;
				B[ j ] = k; B[ j + 1 ] = 1 - k * k;

			} else { B[ j + 1 ] = 0; }

		}

		this.tex.a.tex.upload( A );
		this.tex.b.tex.upload( B );

	}

	dispose() {

		this.field.scene.remove( this.flame );
		this.field.scene.remove( this.sparkMesh );

	}

}
