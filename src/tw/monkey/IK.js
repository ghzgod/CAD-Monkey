import { Vector3, Quaternion, Matrix4, MathUtils } from '../engine/math/index.js';

// Two-bone IK for the capuchin's hands and feet, applied after the animation pose of a SkinnedModel.
// The model's `_pose()` (clip sampling, world matrices, joint upload) is wrapped: once it has run,
// every active limb solves in model space, the local rotations of its two bones are rewritten, the
// node worlds are recomputed and the joint matrices are uploaded again (previous-frame half kept).

const CHAINS = {
	handL: [ 'upperarm_L', 'forearm_L', 'hand_L', 'arm', 1 ],
	handR: [ 'upperarm_R', 'forearm_R', 'hand_R', 'arm', - 1 ],
	footL: [ 'thigh_L', 'shin_L', 'foot_L', 'leg', 1 ],
	footR: [ 'thigh_R', 'shin_R', 'foot_R', 'leg', - 1 ],
};

const _a = new Vector3(), _b = new Vector3(), _c = new Vector3(), _u = new Vector3(), _v = new Vector3(), _t = new Vector3(), _b2 = new Vector3();
const _q1 = new Quaternion();
const _m = new Matrix4(), _p = new Vector3(), _s = new Vector3();

export class LimbIK {

	constructor( model ) {

		this.model = model;
		const names = model.gltf.nodes.map( ( n ) => n.name );
		this.limbs = {};
		for ( const k in CHAINS ) {

			const [ up, lo, end, kind, side ] = CHAINS[ k ];
			this.limbs[ k ] = {
				name: k, up: names.indexOf( up ), lo: names.indexOf( lo ), end: names.indexOf( end ),
				pole: kind === 'arm' ? new Vector3( side * 0.5, - 1, 0.25 ).normalize() : new Vector3( side * 0.35, 1, 0.2 ).normalize(),
				target: new Vector3(), weight: 0, goal: 0, rate: 4, active: false,
				tip: names.indexOf( kind === 'arm' ? 'fingers_' + ( side > 0 ? 'L' : 'R' ) : 'toes_' + ( side > 0 ? 'L' : 'R' ) ),
			};
			// the pole is "which way the joint bends toward" in model space: arms bend elbows back (-Z), knees forward (+Z)
			if ( kind === 'arm' ) this.limbs[ k ].pole.set( side * 0.4, 0.15, - 1 ).normalize();
			else this.limbs[ k ].pole.set( side * 0.3, 0.2, 1 ).normalize();

		}

		// rest-pose model-space rotation of each paw: the rig's bind pose is a quadruped stance with the paws flat on the
		// ground, so a limb with `flat` > 0 turns its end bone toward that orientation ( a planted paw, not a bent wrist )
		const ibm = model.skin.inverseBindMatrices;
		for ( const k in this.limbs ) {

			const l = this.limbs[ k ], j = model.skin.joints.indexOf( l.end );
			l.flat = 0; l.restQ = new Quaternion(); l.palm = null;
			const bindP = new Vector3();
			if ( j >= 0 ) new Matrix4().fromArray( ibm, j * 16 ).invert().decompose( bindP, l.restQ, new Vector3() );
			// the way the paw points in the bind pose ( wrist to the middle of the fingers ), for an oriented grip
			l.bindDir = new Vector3( 0, 0, 1 );
			const jt = l.tip >= 0 ? model.skin.joints.indexOf( l.tip ) : - 1;
			if ( j >= 0 && jt >= 0 ) { new Matrix4().fromArray( ibm, jt * 16 ).invert().decompose( l.bindDir, new Quaternion(), new Vector3() ); l.bindDir.sub( bindP ).normalize(); }

		}

		this.enabled = true;
		// plant: ( modelX, modelZ ) => dy or null. While set, a limb that no caller is driving follows the clip but its stance
		// foot is lifted or lowered by dy (the terrain height under it relative to the root), so planted feet and
		// hands stay on the ground on a slope.
		this.plant = null;
		this._install();

	}

	_install() {

		const model = this.model;
		const orig = model._pose.bind( model );
		model._pose = () => {

			orig();
			if ( this.enabled ) this._solveAll();

		};

	}

	// world position of the end bone in model space (for placing targets relative to the current pose)
	endPosition( limb, out ) {

		const W = this.model.world, i = this.limbs[ limb ].end;
		return out.set( W[ i * 16 + 12 ], W[ i * 16 + 13 ], W[ i * 16 + 14 ] );

	}

	// target in model space; weight 0..1 (eased toward `goal` at `rate` per second by step())
	set( limb, target, goal = 1, rate = 5 ) {

		const l = this.limbs[ limb ];
		if ( target ) l.target.copy( target );
		l.goal = goal;
		l.rate = rate;
		l.active = true;

	}

	release( limb, rate = 5 ) {

		const l = this.limbs[ limb ];
		l.goal = 0; l.flat = 0; l.palm = null;
		l.rate = rate;

	}

	releaseAll( rate = 5 ) {

		for ( const k in this.limbs ) this.release( k, rate );

	}

	snap( limb, w ) {

		const l = this.limbs[ limb ];
		l.weight = l.goal = w;

	}

	step( dt ) {

		for ( const k in this.limbs ) {

			const l = this.limbs[ k ];
			const d = l.goal - l.weight;
			const s = l.rate * dt;
			l.weight = Math.abs( d ) <= s ? l.goal : l.weight + Math.sign( d ) * s;
			if ( l.weight <= 0 && l.goal <= 0 ) l.active = false;

		}

	}

	_nodeWorldQuat( i, out ) {

		_m.fromArray( this.model.world, i * 16 );
		_m.decompose( _p, out, _s );
		return out;

	}

	_recomputeWorld() {

		const m = this.model, W = m.world;
		for ( const i of m.order ) {

			const L = m.local[ i ];
			_p.set( L.t[ 0 ], L.t[ 1 ], L.t[ 2 ] );
			_q1.set( L.r[ 0 ], L.r[ 1 ], L.r[ 2 ], L.r[ 3 ] );
			_s.set( L.s[ 0 ], L.s[ 1 ], L.s[ 2 ] );
			_m.compose( _p, _q1, _s );
			const par = m.parent[ i ];
			if ( par >= 0 ) {

				const pm = new Matrix4().fromArray( W, par * 16 );
				_m.premultiply( pm );

			}

			_m.toArray( W, i * 16 );

		}

		const J = m.joints, D = m.jointData, ibm = m.skin.inverseBindMatrices;
		const a = new Matrix4(), b = new Matrix4();
		for ( let j = 0; j < J; j ++ ) {

			a.fromArray( W, m.skin.joints[ j ] * 16 );
			b.fromArray( ibm, j * 16 );
			a.multiply( b ).toArray( D, j * 16 );

		}

		m.jointBuffer.write( D );

	}

	_solveAll() {

		let any = false;
		for ( const k in this.limbs ) {

			const l = this.limbs[ k ];
			if ( l.up < 0 ) continue;
			if ( l.active && l.weight > 1e-3 ) { this._solve( l ); any = true; continue; }
			if ( this.plant && l.tip >= 0 && this._solvePlant( l ) ) any = true;

		}

		if ( any ) this._recomputeWorld();

	}

	// stance foot or hand: the clip puts the tip bone at the ground (z about 0.012), so shift it by the terrain offset
	_solvePlant( l ) {

		const W = this.model.world, tz = W[ l.tip * 16 + 13 ];
		let dy = this.plant( W[ l.end * 16 + 12 ], W[ l.end * 16 + 14 ] );
		if ( dy === null || Math.abs( dy ) < 2e-4 ) return false;
		dy = MathUtils.clamp( dy, - 0.24, 0.24 ); // reach stays inside what a leg can do: a bad probe cannot splay him
		const s = MathUtils.clamp( ( 0.034 - tz ) / 0.016, 0, 1 );
		if ( s <= 0 ) return false;
		const i = l.end;
		l.target.set( W[ i * 16 + 12 ], W[ i * 16 + 13 ] + dy * s, W[ i * 16 + 14 ] );
		const w = l.weight;
		l.weight = 1;
		this._solve( l );
		l.weight = w;
		return true;

	}

	_solve( l ) {

		const m = this.model, W = m.world;
		const P = ( i, o ) => o.set( W[ i * 16 + 12 ], W[ i * 16 + 13 ], W[ i * 16 + 14 ] );
		P( l.up, _a ); P( l.lo, _b ); P( l.end, _c );
		const l1 = _a.distanceTo( _b ), l2 = _b.distanceTo( _c );
		_t.copy( _c ).lerp( l.target, l.weight );
		_u.subVectors( _t, _a );
		let d = _u.length();
		if ( d < 1e-5 ) return;
		_u.multiplyScalar( 1 / d );
		d = Math.min( l1 + l2 - 1e-4, Math.max( Math.abs( l1 - l2 ) + 1e-4, d ) );
		const cosA = ( l1 * l1 + d * d - l2 * l2 ) / ( 2 * l1 * d );
		const sinA = Math.sqrt( Math.max( 0, 1 - cosA * cosA ) );
		_v.copy( l.pole ).addScaledVector( _u, - l.pole.dot( _u ) );
		if ( _v.lengthSq() < 1e-8 ) _v.set( 0, 0, 1 ).addScaledVector( _u, - _u.z );
		_v.normalize();
		_b2.copy( _a ).addScaledVector( _u, cosA * l1 ).addScaledVector( _v, sinA * l1 );
		// upper bone: swing (b - a) onto (b2 - a)
		const from = _b.clone().sub( _a ).normalize(), to = _b2.clone().sub( _a ).normalize();
		const qa = new Quaternion().setFromUnitVectors( from, to );
		const upW = this._nodeWorldQuat( l.up, new Quaternion() );
		const upNew = qa.clone().multiply( upW );
		const parUp = m.parent[ l.up ];
		const parQ = parUp >= 0 ? this._nodeWorldQuat( parUp, new Quaternion() ) : new Quaternion();
		const upLocal = parQ.clone().invert().multiply( upNew );
		m.local[ l.up ].r.set( [ upLocal.x, upLocal.y, upLocal.z, upLocal.w ] );
		// lower bone: swing the new (c - b2) onto (a + u d - b2)
		const c1 = _c.clone().sub( _a ).applyQuaternion( qa ).add( _a );
		const goal = _a.clone().addScaledVector( _u, d );
		const f2 = c1.sub( _b2 ).normalize(), t2 = goal.sub( _b2 ).normalize();
		const qb = new Quaternion().setFromUnitVectors( f2, t2 );
		const loW = this._nodeWorldQuat( l.lo, new Quaternion() );
		const loNew = qb.clone().multiply( qa ).multiply( loW );
		const loLocal = upNew.clone().invert().multiply( loNew );
		m.local[ l.lo ].r.set( [ loLocal.x, loLocal.y, loLocal.z, loLocal.w ] );
		// a planted paw lies flat the way the rest pose holds it, whatever the clip did to the wrist
		if ( l.flat > 0 ) {

			let want = l.restQ;
			if ( l.palm ) {

				// an oriented paw: the bind pose turned so the fingers point along palm.dir and the palm faces palm.normal
				const basis = ( d, n, out ) => { _t.copy( d ).normalize(); _b2.copy( n ).addScaledVector( _t, - n.dot( _t ) ).normalize(); _c.crossVectors( _t, _b2 ); return out.makeBasis( _b2, _t, _c ); };
				basis( l.bindDir, _a.set( 0, - 1, 0 ), _m );
				const B0 = _m.clone(); basis( l.palm.dir, l.palm.normal, _m );
				const turn = new Quaternion().setFromRotationMatrix( _m.multiply( B0.invert() ) );
				want = turn.multiply( l.restQ );

			}

			const endLocal = loNew.clone().invert().multiply( want );
			const cur = new Quaternion( ...m.local[ l.end ].r );
			cur.slerp( endLocal, Math.min( 1, l.flat * l.weight ) );
			m.local[ l.end ].r.set( [ cur.x, cur.y, cur.z, cur.w ] );

		}

		// the lower bone's translation relative to the upper keeps its length; children follow through the hierarchy
		this._recomputeChain( l );

	}

	// refresh worlds of the two bones right away so a second limb on the same hierarchy reads current data
	_recomputeChain() {

		const m = this.model, W = m.world;
		for ( const i of m.order ) {

			const L = m.local[ i ];
			_p.set( L.t[ 0 ], L.t[ 1 ], L.t[ 2 ] );
			_q1.set( L.r[ 0 ], L.r[ 1 ], L.r[ 2 ], L.r[ 3 ] );
			_s.set( L.s[ 0 ], L.s[ 1 ], L.s[ 2 ] );
			_m.compose( _p, _q1, _s );
			const par = m.parent[ i ];
			if ( par >= 0 ) _m.premultiply( new Matrix4().fromArray( W, par * 16 ) );
			_m.toArray( W, i * 16 );

		}

	}

}
