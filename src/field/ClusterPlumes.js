import { Vector3 } from '../engine/math/index.js';
import { Plume } from './Plume.js';

// One flame per lit motor of a cluster mount, each from its own port. result.detail.cluster = { dt, motors: [{ x, z, lit,
// tIgnite, burnTime, thrust: Float32Array every dt }] } (physics/cluster.js). An unlit motor has lit = false and no flame.

export class ClusterPlumes {

	constructor( field ) {

		this.field = field;
		this.plumes = [];
		this._p = new Vector3();
		this._d = new Vector3();

	}

	_get( i ) {

		while ( this.plumes.length <= i ) this.plumes.push( new Plume( this.field ) );
		return this.plumes[ i ];

	}

	/** thrust of motor k at flight time t, N */
	static thrustAt( cluster, k, t ) {

		const th = k.thrust, f = t / cluster.dt, i = Math.floor( f );
		if ( ! th || i < 0 || i >= th.length - 1 ) return 0;
		return th[ i ] + ( f - i ) * ( th[ i + 1 ] - th[ i ] );

	}

	/** drive the flames for flight time t; pos and q are the rocket's pose, speed in m/s, diameterMm of each motor */
	update( dt, t, cluster, pos, q, speed, diameterMm = 13 ) {

		const ax = this._d.set( 0, 1, 0 ).applyQuaternion( q ).multiplyScalar( - 1 ).clone();
		let lit = 0;
		cluster.motors.forEach( ( k, i ) => {

			const plume = this._get( i );
			const T = k.lit && t >= k.tIgnite && t < k.tIgnite + k.burnTime ? ClusterPlumes.thrustAt( cluster, k, t ) : 0;
			if ( T > 0.01 ) lit ++;
			const p = this._p.set( k.x, - 0.005, k.z ).applyQuaternion( q ).add( pos );
			plume.setMotor( { thrustN: T, diameterMm } );
			plume.update( dt, { burning: T > 0.01, thrust: T, position: p, direction: ax, speed } );

		} );
		return lit;

	}

	/** all flames out */
	stop() {

		for ( const p of this.plumes ) { p.intensity = 0; p.update( 0.016, { burning: false, thrust: 0, position: new Vector3(), direction: new Vector3( 0, - 1, 0 ), speed: 0 } ); }

	}

	dispose() { for ( const p of this.plumes ) p.dispose(); this.plumes = []; }

}
