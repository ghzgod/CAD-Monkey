import { Mesh, Group, Vector3, CatmullRomCurve3 } from '../engine/index.js';
import { TubeGeometry, SphereGeometry } from '../engine/geometry/index.js';
import { standard } from './materials/Materials.js';

// The igniter lead on the pad: a thin dark paper-and-wire lead from the clips into the motor nozzle (one per fired motor).
// Launch lights it at the clip end; a glowing bead crawls along it so it reaches the nozzle at the moment of ignition.
// The part behind the bead turns to ash, the bead throws a few tiny sparks and a faint wisp of smoke. If the flight is
// still being computed the bead holds its last few millimetres, sputtering, until ignite() runs. The burnt lead stays.
// Real dimensions in metres, in the pad group's frame.

const R = 0.0006; // 1.2 mm lead
const COUNT = 8; // most motors in a cluster
const RUN = 2.7; // s: the bead is nine tenths of the way here
const SPARK_RATE = 6; // per second at the bead
const reduced = () => { try { return !! window.matchMedia( '(prefers-reduced-motion: reduce)' ).matches; } catch ( _ ) { return false; } };

export class Fuse {

	constructor( field, pad ) {

		this.field = field;
		this.pad = pad;
		this.group = new Group();
		this.group.name = 'Fuse';
		pad.group.add( this.group );
		this.state = 'unlit'; // unlit | burning | spent
		this.t0 = 0;
		this.p = 0; // how far the bead is, 0 to 1 of each lead
		this.calm = false;
		this.leads = [];
		this.key = '';
		this.sparkAcc = 0;
		this.smokeAcc = 0;
		this.flick = 1;
		// dark brown paper, charred behind the front, a hot orange rim at the front itself
		this.mat = standard( { color: 0x2a1a0c, roughness: 0.85, metalness: 0, uniforms: { burn: [ 'f32', 0 ] },
			surface: /* wgsl */`
	let u = in.uv.x;
	let b = mat.burn;
	let ash = select( 0.0, 1.0, u < b );
	let rim = exp( - abs( u - b ) * 55.0 ) * select( 0.0, 1.0, b > 0.001 ) * select( 0.0, 1.0, b < 0.999 );
	s.albedo = mix( vec3f( 0.20, 0.125, 0.06 ), vec3f( 0.045, 0.042, 0.04 ), ash );
	s.roughness = mix( 0.85, 0.95, ash );
	s.emissive = vec3f( 3.2, 0.9, 0.12 ) * rim * 0.6;
` } );
		this.beadMat = standard( { color: 0x000000, roughness: 1, metalness: 0, emissiveIntensity: 1,
			surface: /* wgsl */`
	s.albedo = vec3f( 0.0 );
	s.emissive = vec3f( 5.0, 2.0, 0.4 ) * mat.emissiveIntensity;
` } );
		this.beads = [];
		for ( let i = 0; i < COUNT; i ++ ) {

			const m = new Mesh( new SphereGeometry( 0.0012, 10, 8 ), this.beadMat );
			m.castShadow = false;
			m.visible = false;
			this.group.add( m );
			this.beads.push( m );

		}

	}

	// the motors' aft centres in the pad frame: the rocket's own cluster ports, else the single centre motor
	_targets() {

		const r = this.field.rocket;
		const c = r && r.cluster && r.cluster.motors;
		const out = [];
		if ( c && c.length ) for ( const e of c ) out.push( [ e.mesh.position.x, e.mesh.position.z ] );
		else out.push( [ 0, 0 ] );
		return out.slice( 0, COUNT );

	}

	_build( targets ) {

		for ( const l of this.leads ) { this.group.remove( l.mesh ); l.mesh.geometry.dispose(); }
		this.leads = [];
		const y0 = this.pad.plateY + 0.0022; // resting on the plate
		const clips = this.pad.clips;
		const S = new Vector3( ( clips[ 0 ].x + clips[ 1 ].x ) / 2, clips[ 0 ].y - 0.002, clips[ 0 ].z - 0.006 ); // the jaws
		targets.forEach( ( [ tx, tz ], i ) => {

			const E = new Vector3( tx + ( i % 2 ? - 0.0012 : 0.0012 ), this.pad.plateY + 0.0046, tz + 0.0012 ); // up inside the nozzle
			const d = E.clone().sub( S );
			const len = Math.hypot( d.x, d.z ) || 0.02;
			const side = new Vector3( - d.z, 0, d.x ).divideScalar( len ).multiplyScalar( i % 2 ? - 1 : 1 );
			const wig = 0.1 * len + 0.0015;
			const pts = [
				S.clone(),
				S.clone().lerp( E, 0.22 ).add( new Vector3( 0, - 0.0045, 0 ) ).addScaledVector( side, wig * 0.6 ),
				S.clone().lerp( E, 0.5 ).setY( y0 + 0.0006 ).addScaledVector( side, wig ),
				S.clone().lerp( E, 0.8 ).setY( y0 ).addScaledVector( side, - wig * 0.35 ),
				E,
			];
			// even steps along the length, so the curve's parameter is the distance burnt
			const rough = new CatmullRomCurve3( pts );
			const even = [];
			for ( let k = 0; k <= 24; k ++ ) even.push( rough.getPointAt( k / 24 ) );
			const curve = new CatmullRomCurve3( even );
			const mesh = new Mesh( new TubeGeometry( curve, 48, R, 6, false ), this.mat );
			mesh.castShadow = true;
			mesh.receiveShadow = true;
			this.group.add( mesh );
			this.leads.push( { curve, mesh, length: curve.getLength() } );

		} );
		this.group.updateMatrixWorld( true );

	}

	// rebuild when the cluster ports change; never while it burns or after it has
	sync() {

		if ( this.state !== 'unlit' || this.field.flight ) return;
		const t = this._targets();
		const key = t.map( ( q ) => q[ 0 ].toFixed( 4 ) + ',' + q[ 1 ].toFixed( 4 ) ).join( '|' );
		if ( key === this.key ) return;
		this.key = key;
		this._build( t );

	}

	/** Launch pressed: light the clip end. t0 is the click time ( performance.now ). */
	light( t0 = performance.now() ) {

		this.sync();
		this.state = 'burning';
		this.t0 = t0;
		this.calm = reduced();
		this.sparkAcc = this.smokeAcc = 0;
		this.p = 0;
		this.mat.uniforms.burn.value = 0.0005;

	}

	/** the bead reaches the nozzle: it goes out, the lead stays burnt */
	ignite() {

		if ( this.state !== 'burning' ) return;
		this.state = 'spent';
		this.p = 1;
		this.mat.uniforms.burn.value = 1;
		for ( const b of this.beads ) b.visible = false;

	}

	/** back to a fresh, unburnt lead ( abort, Fly again ) */
	reset() {

		this.state = 'unlit';
		this.p = 0;
		this.mat.uniforms.burn.value = 0;
		for ( const b of this.beads ) b.visible = false;

	}

	/** the first bead in world space, or null when nothing burns */
	beadWorld( i = 0 ) {

		if ( this.state !== 'burning' || ! this.leads[ i ] ) return null;
		return this.leads[ i ].curve.getPointAt( this.p ).clone().add( this.pad.group.position );

	}

	/** where the nozzle end of lead i is in world space */
	endWorld( i = 0 ) {

		const l = this.leads[ i ];
		return l ? l.curve.getPointAt( 1 ).clone().add( this.pad.group.position ) : null;

	}

	// where the bead is t seconds after the click: a steady crawl, then a slow last stretch that never arrives by itself
	static progress( t ) {

		if ( t <= RUN ) return 0.9 * Math.max( t, 0 ) / RUN;
		return 0.9 + 0.075 * ( 1 - Math.exp( - ( t - RUN ) / 0.8 ) );

	}

	update( dt ) {

		this.sync();
		if ( this.state !== 'burning' ) return;
		const t = ( performance.now() - this.t0 ) / 1000;
		this.p = Math.max( this.p, Fuse.progress( t ) ); // never backwards
		this.mat.uniforms.burn.value = this.p;
		const holding = t > RUN;
		this.flick = ( 0.75 + 0.5 * Math.random() ) * ( holding ? 0.6 + 0.8 * Math.random() : 1 );
		this.beadMat.uniforms.emissiveIntensity.value = this.flick;
		const plume = this.field.plume, smoke = this.field.smoke;
		const rate = SPARK_RATE * ( holding ? 2.2 : 1 ) * ( this.calm ? 0.3 : 1 );
		const base = this.pad.group.position;
		this.sparkAcc += dt * rate;
		this.smokeAcc += dt * 1.5;
		const v = new Vector3(), w = new Vector3();
		this.leads.forEach( ( l, i ) => {

			const bead = this.beads[ i ];
			if ( ! bead ) return;
			l.curve.getPointAt( this.p, w );
			bead.position.copy( w );
			bead.scale.setScalar( 0.85 + 0.3 * this.flick );
			bead.visible = true;
			const wp = w.clone().add( base );
			if ( i === 0 || this.leads.length < 3 ) {

				for ( let n = Math.floor( this.sparkAcc ); n > 0; n -- ) {

					v.set( ( Math.random() - 0.5 ) * 0.9, 0.25 + Math.random() * 0.8, ( Math.random() - 0.5 ) * 0.9 );
					plume._spark( wp, v, 0.12 + Math.random() * 0.28 );

				}

				if ( smoke && smoke._spawn ) for ( let n = Math.floor( this.smokeAcc ); n > 0; n -- ) smoke._spawn( wp, v.set( 0, 0.05, 0 ), { life: 2.2, r0: 0.003, r1: 0.014, dens: 0.12, hot: 0.2 } );

			}

		} );
		this.sparkAcc %= 1;
		this.smokeAcc %= 1;

	}

	dispose() {

		this.pad.group.remove( this.group );

	}

}
