import { Vector3 } from '../engine/math/index.js';
import { UniformBlock } from '../engine/gpu/Shader.js';
import { G } from '../engine/render/Frame.js';
import { mulberry32 } from './util/Noise.js';
import { fxMesh, dataTexture, FX_COMMON } from './fx/FxMesh.js';

// A lit volumetric smoke trail. Every puff is a soft noise-eroded sphere drawn as a camera-facing
// quad: the fragment shader integrates a sphere's thickness (eroded by moving noise), lights it from
// the sun with a wrapped diffuse term, a forward-scattering lobe for the thin edges and the sky's
// irradiance, and fades it by age. The puffs drift with the wind (the same vector the physics uses,
// raised with height by the 1/7 power law), start with the exhaust's velocity, rise a little while hot,
// expand and thin out over ten seconds or more. The ring buffer lives on the CPU and is uploaded as a
// small float texture each frame.

const MAX = 4096;

const SMOKE_FN = /* wgsl */`
fn smokeH3( p: vec3f ) -> f32 {
	var q = fract( p * 0.3183099 + vec3f( 0.71, 0.113, 0.419 ) );
	q *= 17.0;
	return fract( q.x * q.y * q.z * ( q.x + q.y + q.z ) );
}
fn smokeN3( x: vec3f ) -> f32 {
	let i = floor( x ); let f = fract( x ); let u = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( mix( smokeH3( i ), smokeH3( i + vec3f( 1.0, 0.0, 0.0 ) ), u.x ), mix( smokeH3( i + vec3f( 0.0, 1.0, 0.0 ) ), smokeH3( i + vec3f( 1.0, 1.0, 0.0 ) ), u.x ), u.y ),
		mix( mix( smokeH3( i + vec3f( 0.0, 0.0, 1.0 ) ), smokeH3( i + vec3f( 1.0, 0.0, 1.0 ) ), u.x ), mix( smokeH3( i + vec3f( 0.0, 1.0, 1.0 ) ), smokeH3( i + vec3f( 1.0, 1.0, 1.0 ) ), u.x ), u.y ), u.z );
}
fn smokeFbm( p: vec3f ) -> f32 {
	// one level of curl-like domain warp, then two octaves
	let w = vec3f( smokeN3( p * 0.9 + 3.1 ), smokeN3( p * 0.9 + 7.7 ), smokeN3( p * 0.9 + 1.3 ) ) - 0.5;
	let q = p + w * 1.2;
	return smokeN3( q ) * 0.58 + smokeN3( q * 2.3 + 5.0 ) * 0.28 + smokeN3( q * 5.1 + 9.0 ) * 0.14;
}
fn smokeFbmLite( p: vec3f ) -> f32 {
	return smokeN3( p ) * 0.7 + smokeN3( p * 2.3 + 5.0 ) * 0.3;
}
`;


export class Smoke {

	constructor( field ) {

		this.field = field;
		this.rand = mulberry32( 77 );
		this.puffs = new Array( MAX ).fill( null ).map( () => ( { alive: false, p: new Vector3(), v: new Vector3(), age: 0, life: 1, r0: 0.03, r1: 0.5, seed: 0, dens: 1, hot: 0, shear: 0, y0: 0 } ) );
		this.head = 0;
		this.lastEmit = null;
		this.carry = 0;
		this.tex = { a: dataTexture( 'smokeA', MAX ), b: dataTexture( 'smokeB', MAX ) };
		this.uniforms = new UniformBlock( 'SmokeParams', { opacity: [ 'f32', 1 ] }, { label: 'smoke' } );
		const { mesh, material } = fxMesh( {
			name: 'Smoke', count: MAX, uniforms: this.uniforms, uniformName: 'smoke', code: FX_COMMON + SMOKE_FN,
			textures: { smokeA: this.tex.a.tex, smokeB: this.tex.b.tex },
			varyings: { vT: 'f32', vUV: 'vec2f', vP: 'vec4f', vRight: 'vec3f', vUp: 'vec3f', vVd: 'vec3f', vC: 'vec4f' },
			order: 23,
			vertex: /* wgsl */`
	let id = i32( v.instance );
	let A = textureLoad( smokeA, vec2i( id % 64, id / 64 ), 0 );
	let B = textureLoad( smokeB, vec2i( id % 64, id / 64 ), 0 );
	let toCam = frame.cameraPos - A.xyz;
	let dist = max( length( toCam ), 0.05 );
	let Vd = toCam / dist;
	let right = normalize( cross( vec3f( 0.0, 1.0, 0.0 ), Vd ) + vec3f( 1e-5, 0.0, 0.0 ) );
	let up = cross( Vd, right );
	let R = A.w * 1.18;
	let corner = v.position.xy;
	let world = A.xyz + right * ( corner.x * R ) + up * ( corner.y * R );
	o.vUV = corner;
	o.vT = select( 0.0, 1.0, B.y > 1.5 ); // 2 marks soil dust (tinted), 1 plain smoke
	o.vP = vec4f( B.x, B.z, B.w, dist );
	o.vC = vec4f( A.xyz, A.w );
	o.vRight = right; o.vUp = up; o.vVd = Vd;
	v.useWorld = true;
	v.worldPos = select( vec3f( 0.0, -1e5, 0.0 ), world, B.y > 0.5 );
	v.worldNormal = Vd;
`,
			surface: /* wgsl */`
	let q = in.vs.vUV * 1.18;
	let age = in.vs.vP.x; let seed = in.vs.vP.y; let dens = in.vs.vP.z; let dist = in.vs.vP.w;
	let r2 = dot( q, q );
	if ( r2 > 1.0 ) { discard; }
	let z0 = sqrt( 1.0 - r2 );
	// local frame: x right, y up, z toward the camera. The ray runs from the near to the far side of
	// the puff's bounding sphere through a noise-carved density.
	let L = frame.sunDir;
	let Ll = vec3f( dot( L, in.vs.vRight ), dot( L, in.vs.vUp ), dot( L, in.vs.vVd ) );
	let cosT = - dot( in.vs.vVd, L );
	let phase = mix( 0.35, fxHG( cosT, 0.62 ) * 1.6, 0.55 );
	let t = frame.time * 0.07;
	let sd = vec3f( seed * 23.0, seed * 7.0, seed * 3.1 );
	let young = 1.0 - smoothstep( 0.0, 0.18, age );
	let erode = 0.62 + age * 1.1;
	var T = 1.0;
	var acc = vec3f( 0.0 );
	let C = in.vs.vC; let rgt = in.vs.vRight; let upv = in.vs.vUp; let vdv = in.vs.vVd;
	let N = 3;
	let stepL = 2.0 * z0 / f32( N );
	let jitter = fract( sin( dot( q * 173.0 + seed * 91.0, vec2f( 12.9898, 78.233 ) ) ) * 43758.5453 );
	for ( var i = 0; i < N; i++ ) {
		let zz = z0 - ( f32( i ) + jitter ) * stepL;
		let p = vec3f( q, zz );
		let rr = dot( p, p );
		let wp = C.xyz + ( rgt * p.x + upv * p.y + vdv * p.z ) * C.w;
		let n = smokeFbm( p * 2.6 + sd + vec3f( t, -t * 0.7, t * 0.4 ) ) * 0.65 + smokeFbmLite( wp * 0.9 + sd ) * 0.35; // billows scale with the puff, a slower field of the world makes neighbours differ
		// the outline is carved by the noise (a ragged, uneven edge, never a circle) and its edge is a long soft ramp
		let rw = rr * ( 0.3 + 1.8 * n );
		let core = sat( ( exp( - rw * 2.6 ) - 0.03 ) * 1.04 );
		let d = core * sat( 0.25 + ( n - 0.3 ) * ( 2.0 + age * 3.0 ) ) * dens * ( 1.0 + young * 0.3 );
		if ( d > 0.002 ) {
			// two taps toward the sun: self shadowing
			let pa = p + Ll * 0.45; let pb = p + Ll * 0.95;
			let da = exp( - dot( pa, pa ) * 3.2 );
			let db = exp( - dot( pb, pb ) * 3.2 );
			let shade = mix( 1.0, exp( - ( da + db ) * dens * 0.8 ), 0.6 );
			var albedo = mix( vec3f( 0.97, 0.97, 0.96 ), vec3f( 0.84, 0.85, 0.86 ), sat( age * 1.1 ) );
			albedo = mix( albedo, vec3f( 0.42, 0.35, 0.28 ), in.vs.vT * 0.85 ); // soil dust: brown grey
			let amb = frame.skyIrradiance * ( 0.8 + 0.3 * smoothstep( -0.6, 0.8, p.x * Ll.x * 0.0 + dot( p, vec3f( 0.0, 1.0, 0.0 ) ) ) ) * 0.5;
			let light = frame.sunColor * shade * phase * 0.42 + amb;
			let ext = d * stepL * 3.0;
			let tr = exp( - ext );
			acc += T * ( 1.0 - tr ) * albedo * light;
			T *= tr;
		}
	}
	let fade = smoothstep( 1.0, 0.8, age ) * min( age * 40.0 + 0.2, 1.0 ) * smoke.opacity * smoothstep( 0.8, 4.5, dist );
	let a = ( 1.0 - T ) * fade;
	s.albedo = acc * fade;
	s.emissive = vec3f( 0.0 );
	s.alpha = a;
`,
			output: 'r.color = vec4f( s.albedo, s.alpha ); r.mask = vec4f( s.alpha, 0.0, 0.0, s.alpha );',
		} );
		this.mesh = mesh;
		this.material = material;
		field.scene.add( mesh );

	}

	_spawn( p, v, { life = 12, r0 = 0.03, r1 = 0.5, dens = 1, hot = 1, shear = 0, dust = false } = {} ) {

		const s = this.puffs[ this.head ];
		this.head = ( this.head + 1 ) % MAX;
		s.alive = true;
		s.p.copy( p );
		s.v.copy( v );
		s.age = 0;
		s.life = life * ( 0.85 + this.rand() * 0.3 );
		s.r0 = r0;
		s.r1 = r1 * ( 0.8 + this.rand() * 0.4 );
		s.seed = this.rand();
		s.dens = dens * ( 0.8 + this.rand() * 0.4 );
		s.hot = hot;
		s.shear = shear; s.y0 = p.y; s.dust = dust;

	}

	// state: { position (nozzle), direction (unit, exhaust direction), thrust, burning }
	emit( state ) {

		if ( ! state.burning ) { this.lastEmit = null; return; }
		const p = state.position;
		if ( ! this.lastEmit ) { this.lastEmit = p.clone(); return; }
		const d = p.distanceTo( this.lastEmit );
		const step = Math.min( 0.02 + 0.002 * ( state.speed || 0 ), 0.1 );
		this.carry += d;
		const dir = state.direction;
		const r = Math.max( 0.03 + 0.004 * Math.sqrt( Math.max( state.thrust, 1 ) ), step * 2.2 );
		const tmp = new Vector3(), vel = new Vector3();
		while ( this.carry >= step ) {

			this.carry -= step;
			const k = 1 - this.carry / Math.max( d, 1e-6 );
			tmp.lerpVectors( this.lastEmit, p, Math.min( 1, Math.max( 0, k ) ) );
			// tail of the flame: a little behind the nozzle, with the exhaust's velocity along the way
			tmp.addScaledVector( dir, 0.08 );
			tmp.x += ( this.rand() - 0.5 ) * r * 1.1; tmp.z += ( this.rand() - 0.5 ) * r * 1.1;
			vel.copy( dir ).multiplyScalar( 1.2 + this.rand() * 1.6 );
			vel.x += ( this.rand() - 0.5 ) * 0.5; vel.z += ( this.rand() - 0.5 ) * 0.5;
			this._spawn( tmp, vel, { life: 13, r0: r * ( 0.6 + this.rand() * 0.9 ), r1: 0.55, dens: 0.9, hot: 1 } );

		}

		this.lastEmit.copy( p );

	}

	// the ejection charge: a model rocket's black powder charge is a fraction of a gram, so its smoke is a small grey-white puff
	// about a metre across that thins out in a second or two (not a cloud that hides the deployment). Overlapping soft puffs
	// start in a tight, uneven knot, are thrown out and slow at once, and are sheared by the wind.
	puff( position, amount = 1, spread = 0.9 ) {

		const v = new Vector3(), p = new Vector3();
		for ( let i = 0; i < 36 * amount; i ++ ) {

			v.set( this.rand() - 0.5, this.rand() - 0.5, this.rand() - 0.5 ).normalize().multiplyScalar( spread * ( 0.2 + Math.pow( this.rand(), 0.7 ) ) );
			v.y *= 0.7;
			const big = this.rand() < 0.25;
			p.copy( position ).addScaledVector( v, 0.05 * this.rand() );
			this._spawn( p, v, { life: 1.3 + this.rand() * 0.9, r0: 0.05 + this.rand() * 0.05, r1: big ? 0.45 + this.rand() * 0.25 : 0.2 + this.rand() * 0.2, dens: 0.6 + this.rand() * 0.4, hot: 0.2, shear: 0.1 + this.rand() * 0.1 } );

		}

	}

	// ignition at the pad: dust and smoke thrown out radially at the deflector
	padBlast( position ) {

		const v = new Vector3(), p = new Vector3();
		// a rolling ring: many small puffs thrown out along the ground with swirl, rising where they slow
		for ( let i = 0; i < 260; i ++ ) {

			const a = this.rand() * Math.PI * 2;
			const sp = 0.5 + Math.pow( this.rand(), 1.6 ) * 4.2;
			const sw = ( this.rand() - 0.5 ) * 1.6;
			v.set( Math.cos( a ) * sp - Math.sin( a ) * sw, 0.05 + this.rand() * 0.55 * ( 1 - sp / 5 ), Math.sin( a ) * sp + Math.cos( a ) * sw );
			p.copy( position ).add( new Vector3( Math.cos( a ) * 0.1 * this.rand(), 0.03 + this.rand() * 0.3, Math.sin( a ) * 0.1 * this.rand() ) );
			this._spawn( p, v, { life: 5 + this.rand() * 4, r0: 0.08, r1: 0.22 + this.rand() * 0.45, dens: 0.5 + this.rand() * 0.3, hot: 0.4 } );

		}

		// a low, wide skirt of larger soft puffs that rolls out along the grass and thins as it spreads
		for ( let i = 0; i < 70; i ++ ) {

			const a = this.rand() * Math.PI * 2;
			const sp = 2 + this.rand() * 6.5;
			v.set( Math.cos( a ) * sp, 0.03 + this.rand() * 0.2, Math.sin( a ) * sp );
			p.copy( position ).add( new Vector3( Math.cos( a ) * 0.3, 0.1 + this.rand() * 0.2, Math.sin( a ) * 0.3 ) );
			this._spawn( p, v, { life: 6 + this.rand() * 4, r0: 0.2, r1: 0.9 + this.rand() * 0.9, dens: 0.28 + this.rand() * 0.2, hot: 0.2 } );

		}

	}

	clear() {

		for ( const p of this.puffs ) p.alive = false;
		this.lastEmit = null;

	}

	update( dt ) {

		const wind = this.field.windVector || new Vector3();
		const A = this.tex.a.data, B = this.tex.b.data;
		const ground = this.field.terrainData;
		let live = 0;
		for ( let i = 0; i < MAX; i ++ ) {

			const s = this.puffs[ i ];
			if ( s.alive ) {

				s.age += dt;
				if ( s.age >= s.life ) s.alive = false;
				else {

					const k = s.age / s.life;
					// air drag pulls the puff to the wind at its height; the exhaust velocity dies out fast
					const h = Math.max( s.p.y - ground.heightAt( s.p.x, s.p.z ), 0.5 );
					const wk = Math.pow( Math.min( h, 300 ) / 10, 1 / 7 );
					const rate = 1 - Math.exp( - dt / 0.9 );
					s.v.x += ( wind.x * wk - s.v.x ) * rate;
					s.v.z += ( wind.z * wk - s.v.z ) * rate;
					s.v.y += ( ( s.hot * 0.35 * Math.exp( - s.age / 3.5 ) ) - s.v.y ) * rate * 0.5;
					s.p.addScaledVector( s.v, dt );
					if ( s.shear ) { const sh = s.shear * ( s.p.y - s.y0 ) * dt; const wl = Math.max( Math.hypot( wind.x, wind.z ), 1 ); s.p.x += wind.x / wl * sh * wl; s.p.z += wind.z / wl * sh * wl; }
					const gy = ground.heightAt( s.p.x, s.p.z ) + 0.03;
					if ( s.p.y < gy ) { s.p.y = gy; s.v.y = Math.max( s.v.y, 0 ); }

				}

			}

			const j = i * 4;
			if ( s.alive ) {

				live ++;
				const k = s.age / s.life;
				const r = s.r0 + ( s.r1 - s.r0 ) * ( 1 - Math.exp( - s.age / 1.8 ) );
				A[ j ] = s.p.x; A[ j + 1 ] = s.p.y; A[ j + 2 ] = s.p.z; A[ j + 3 ] = r;
				B[ j ] = k; B[ j + 1 ] = s.dust ? 2 : 1; B[ j + 2 ] = s.seed; B[ j + 3 ] = s.dens * ( 1 - k ) * ( 1 - k ) * 0.9 + ( 1 - k ) * 0.1;

			} else { B[ j + 1 ] = 0; A[ j + 3 ] = 0; }

		}

		this.live = live;
		this.tex.a.tex.upload( A );
		this.tex.b.tex.upload( B );

	}

	dispose() {

		this.field.scene.remove( this.mesh );

	}

}
