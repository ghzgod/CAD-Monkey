// Thermal softening, drawn from FlightResult.thermal. Where the motor mount heated past the filament's glass
// transition, the body around it sags: the wall dents inward at the hot angle and the aft end leans toward it,
// and the plastic darkens and glosses there. All of it is a material on the affected parts, so it needs no
// change to the rocket actor. The amount follows the mount temperature through the flight.

import { standard, physical } from '../field/materials/Materials.js';
import { Matrix4, Vector4, Vector3 } from '../engine/math/index.js';

const clamp = ( v, a, b ) => ( v < a ? a : v > b ? b : v );

// model-frame position of this vertex, the hot-spot weight, and the displacement, shared by vertex and surface
const WEIGHT = /* wgsl */`
	let hy = M.y;
	let hang = atan2( M.z, M.x );
	let hda = abs( atan2( sin( hang - mat.hHot.z ), cos( hang - mat.hHot.z ) ) );
	let hwy = smoothstep( mat.hHot.x - 0.035, mat.hHot.x + 0.02, hy ) * ( 1.0 - smoothstep( mat.hHot.y - 0.02, mat.hHot.y + 0.035, hy ) );
	let hwa = 1.0 - smoothstep( mat.hHot.w * 0.55, mat.hHot.w * 1.35, hda );
	let hw = hwy * hwa * mat.hSoft;
`;

const VERTEX = /* wgsl */`
	let M = ( mat.hPart * vec4f( v.position, 1.0 ) ).xyz;
	o.vM = M;
` + WEIGHT + /* wgsl */`
	let hr = vec2f( M.x, M.z );
	let hdir = hr / max( length( hr ), 0.0001 );
	// dent: the wall pulls in at the hot angle; lean: the aft end droops toward it
	var d = vec3f( - hdir.x, 0.0, - hdir.y ) * ( mat.hDepth * hw );
	let lean = mat.hSoft * mat.hDepth * 1.6 * ( 1.0 - smoothstep( 0.0, mat.hHot.y + 0.08, hy ) ) * ( 1.0 - 0.5 * ( 1.0 - hwa ) );
	d += vec3f( cos( mat.hHot.z ), 0.0, sin( mat.hHot.z ) ) * lean;
	let m3 = mat3x3f( mat.hPart[ 0 ].xyz, mat.hPart[ 1 ].xyz, mat.hPart[ 2 ].xyz );
	v.position += transpose( m3 ) * d;
`;

const SURFACE = /* wgsl */`
	let M = in.vs.vM;
` + WEIGHT + /* wgsl */`
	s.albedo = mix( s.albedo, s.albedo * vec3f( 0.42, 0.38, 0.34 ), clamp( hw * 1.4, 0.0, 0.85 ) );
	s.roughness = mix( s.roughness, 0.14, clamp( hw * 1.6, 0.0, 0.9 ) );
`;

export class HeatFX {

	constructor( field ) {

		this.field = field;
		this.swapped = []; // { entry, mat }
		this.curve = null;
		this.k = 0;

	}

	/** thermal: FlightResult.thermal. tg, hdt: the filament's glass transition and heat deflection, K. hot: radians. */
	setup( result, { tg = 333, hdt = 330 } = {} ) {

		this.reset();
		const th = result.thermal;
		this.curve = null;
		if ( ! th || ! th.T || ! th.stations || ! th.stations.length ) return false;
		const K = th.stations.length, B = th.bins, N = Math.floor( th.T.length / ( K * B ) );
		if ( N < 1 ) return false;
		const L = this.field.model.spec.length, ref = this.field.model.spec.refRadius || 0.025;
		const bands = th.softened || [];
		// the hot band: the span of the softened stations, else the stations that came closest
		let s0 = Infinity, s1 = - Infinity, a0 = 0, aw = Math.PI;
		if ( bands.length ) {

			for ( const b of bands ) { s0 = Math.min( s0, b.s0 ); s1 = Math.max( s1, b.s1 ); }
			const b = bands.reduce( ( p, q ) => ( q.peak > p.peak ? q : p ), bands[ 0 ] );
			a0 = ( b.a0 + b.a1 ) / 2; aw = Math.max( 0.35, ( b.a1 - b.a0 ) / 2 );
			if ( b.a1 - b.a0 >= Math.PI * 1.99 ) aw = Math.PI * 1.2;

		} else { s0 = th.stations[ 0 ]; s1 = th.stations[ K - 1 ]; }
		const det = result.detail && result.detail.hotSpot;
		if ( det && Number.isFinite( det.angle ) && ! bands.length ) a0 = det.angle;
		this.hot = { y0: L - s1, y1: L - s0, angle: a0, width: aw };
		// peak excess over Tg through time, over the stations in the band
		const excess = new Float32Array( N );
		let any = 0;
		for ( let i = 0; i < N; i ++ ) {

			let m = 0;
			for ( let k = 0; k < K; k ++ ) {

				const st = th.stations[ k ];
				if ( st < s0 - 1e-6 || st > s1 + 1e-6 ) continue;
				for ( let j = 0; j < B; j ++ ) { const T = th.T[ ( i * K + k ) * B + j ]; if ( T > m ) m = T; }

			}

			excess[ i ] = m - hdt; any = Math.max( any, excess[ i ] );

		}

		this.curve = { excess, dt: th.dt, tg, hdt, peak: any };
		if ( any <= 0 ) return false;
		this._apply( ref );
		return true;

	}

	_apply( ref ) {

		const actor = this.field.rocket;
		const { y0, y1, angle, width } = this.hot;
		for ( const [ id, entry ] of actor.parts ) {

			const part = entry.part;
			if ( part.flight && part.flight.hinge ) continue;
			const p = part.positions, A = part.assembled;
			let lo = Infinity, hi = - Infinity;
			const stride = Math.max( 3, Math.floor( p.length / 3 / 4000 ) * 3 );
			for ( let i = 0; i < p.length; i += stride ) {

				const y = A[ 1 ] * p[ i ] + A[ 5 ] * p[ i + 1 ] + A[ 9 ] * p[ i + 2 ] + A[ 13 ];
				if ( y < lo ) lo = y; if ( y > hi ) hi = y;

			}

			if ( hi < y0 - 0.04 || lo > y1 + 0.04 ) continue;
			const base = entry.mat;
			const phys = !! base.uniforms.clearcoat;
			const uniforms = {
				hPart: [ 'mat4x4f', new Matrix4().fromArray( A ) ], hHot: [ 'vec4f', new Vector4( y0, y1, angle, width ) ],
				hSoft: [ 'f32', 0 ], hDepth: [ 'f32', ref * 0.32 ],
			};
			let surface = ( base._surface || '' );
			if ( base.uniforms.axis ) { uniforms.axis = [ 'vec3f', base.uniforms.axis.value ]; uniforms.origin = [ 'vec3f', base.uniforms.origin.value ]; uniforms.layer = [ 'f32', base.uniforms.layer.value ]; uniforms.depth = [ 'f32', base.uniforms.depth.value ]; }
			const params = {
				color: base.uniforms.color.value.clone(), roughness: base.uniforms.roughness.value, metalness: base.uniforms.metalness.value,
				uniforms, varyings: { vM: 'vec3f' }, vertex: VERTEX, surface: surface + SURFACE,
			};
			if ( phys ) { params.clearcoat = base.uniforms.clearcoat.value; params.clearcoatRoughness = base.uniforms.clearcoatRoughness ? base.uniforms.clearcoatRoughness.value : 0.18; }
			const mat = ( phys ? physical : standard )( params );
			entry.mesh.material = mat;
			this.swapped.push( { entry, mat, base } );

		}

	}

	/** amount at flight time t, 0 to 1: how far over Tg the mount has gone */
	amountAt( t ) {

		const c = this.curve;
		if ( ! c ) return 0;
		const f = clamp( t / c.dt, 0, c.excess.length - 1.001 ), i = Math.floor( f ), u = f - i;
		const e = c.excess[ i ] + ( c.excess[ i + 1 ] - c.excess[ i ] ) * u;
		return clamp( e / Math.max( 20, c.tg - c.hdt + 55 ), 0, 1 );

	}

	update( t ) {

		this.k = this.amountAt( t );
		for ( const s of this.swapped ) s.mat.uniforms.hSoft.value = this.k;

	}

	reset() {

		for ( const s of this.swapped ) { s.entry.mesh.material = s.base; s.mat.dispose && s.mat.dispose(); }
		this.swapped = [];
		this.k = 0;

	}

	get active() {

		return this.swapped.length > 0;

	}

}
