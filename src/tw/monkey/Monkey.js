import { Group, Vector3, Quaternion, Matrix4, MathUtils } from '../engine/index.js';
import { SkinnedModel, skinnedMaterial } from '../engine/render/Skinning.js';
import { loadGLB } from '../engine/loaders/GLTF.js';
import { Fur } from './Fur.js';
import { LimbIK } from './IK.js';
import { Helmet, blendMatrices, HELMET_R } from './Helmet.js';
import { Pack } from './Pack.js';

// The tufted capuchin, a real-size (about 3 kg, 40 cm body, 45 cm tail) skinned model with shell fur. This is the
// skeleton and animation layer only: it knows how to blend clips, walk at a ground speed without sliding the feet,
// aim the head, close the limbs on a cylinder and hang under a handle. What he does and where he is comes from
// driver.js, frame by frame.
//
// Conventions of the model: the group origin is on the ground between his feet, +Z forward, +Y up, meters. The
// engine world is y-up and absolute, so everything here is in engine world space; the z-up app is converted once,
// in driver.js, at the root transform.
//
//   const monkey = new Monkey( { scene, camera, groundAt, windVector } );
//   await monkey.load( { base: './' } );
//   monkey.root.position.set( ... ); monkey.heading = yaw;           // by the driver
//   monkey.step( dt );                                             // after the root is placed

export const CLIPS = [ 'idle', 'run', 'walk', 'gallop', 'crouch-work', 'key-turn', 'press-button', 'cheer', 'climb-on', 'grip-ride', 'jump-off', 'freefall-tumble', 'canopy-hang', 'steer', 'land-roll', 'forage', 'sit-look', 'scratch', 'stand-tall', 'startle' ];

export const GRIP = { chestY: 0.63, bodyZ: 0.09, handUp: 0.15, footDown: 0.36 }; // the clinging body relative to the group origin
// where the left wrist sits on the helmet shell ( helmet frame, the right is mirrored ) and how the fingers lie along it: the
// palm on the side of the shell, the fingers curling up and over the curve so the tips touch it too
export const HOLD = { x: 0.1, y: 0.05, z: 0.0, lean: 0.55, fwd: 0.2 };
export const HANG_Y = 0.76; // group origin below the handle in canopy-hang
// Measured in Blender from the keyed clips (the glTF animation extras carry them); the fallback if the file has none.
// speed = stride / cycle: the root-space speed of a planted foot.
const GAIT_FALLBACK = { walk: { stride_m: 0.4153, cycle_s: 0.6 }, run: { stride_m: 0.6002, cycle_s: 0.3333 }, gallop: { stride_m: 0.962, cycle_s: 0.3 } };
const GAIT_NAMES = [ 'walk', 'run', 'gallop' ]; // diagonal-sequence walk, amble, transverse gallop; phase 0 = left hind touchdown
const RAMP = 0.25; // s to fade from the previous pose into the locomotion layers
const D2R = Math.PI / 180;
const LOOK_YAW = 70 * D2R, LOOK_PITCH = 75 * D2R;

// direction of each tail segment above the horizontal, toward his back ( radians ): the base lifts, the rest arcs back and down
const TAIL_REST = [ 0.3, 0.02, - 0.4, - 0.8, - 1.1, - 1.3 ];
const STANCE_DROP = 0.04, STANCE_PELVIS = 0.02; // m the body drops in the rest crouch, extra for the pelvis
const _bq = new Vector3(), _v1 = new Vector3(), _v2 = new Vector3(), _v3 = new Vector3(), _v4 = new Vector3(), _m1 = new Matrix4(), _m2 = new Matrix4(), _m3 = new Matrix4();

export class Monkey {

	// field: { scene, camera?, windVector?, groundAt?( x, z ) -> world y }
	constructor( field ) {

		this.field = field;
		this.root = new Group();
		this.root.name = 'Capuchin';
		this.model = null;
		this.fur = null;
		this.ik = null;
		this.t = 0;
		this.targets = {};
		this.heading = 0;
		this.gaits = {};
		this.gripping = false;
		this._loco = { v: 0, phase: 0, mix: 0, lean: 0, tilt: 0, on: false };
		this._look = { target: null, w: 0, yaw: 0, pitch: 0 };
		this.faceLocal = new Vector3( 0, 0, 1 );
		this.furCost = 0;
		this.stance = 0;
		this._stanceW = 0;
		this.stanceKind = 'stand'; // 'stand' ( on four paws ) or 'sit' ( the clip's seat, front paws down )
		this._stanceOn = false;
		this.helmet = false; // the fur's clearance for a worn helmet
		this.firstPerson = false;
		this.tailSolids = []; // world-space capsules, cylinders and a plane the tail keeps out of
		this.tailGround = null;
		this.surfaceAt = null; // ( worldX, worldZ ) -> world height of the support under that point, when it is not the terrain
		this.surfaceY = null; // world height of the support under him when it is not the terrain ( roof, crown, plate )
		this.helmetObj = null;
		this.pack = null;
		this.packOn = false; // the parachute pack and harness are on his back
		this.packOpen = 0; // 0 closed .. 1 open, set by the driver at the deployment
		this._tailBones = null;
		this._tailBack = { x: 0, z: -1 };
		this.tailStiff = 1; // 1 carries the tail in its arc ( base up, rest back and down ), 0 lets it hang slack
		this._hv = { p0: new Matrix4(), p1: new Matrix4(), m: new Matrix4(), has: false };

	}

	async load( { url, base = ( import.meta.env && import.meta.env.BASE_URL ) || './', furShells = 32 } = {} ) {

		const gltf = await loadGLB( url || base + 'models/monkey/capuchin.glb' );
		const model = this.model = await SkinnedModel.create( gltf );
		for ( const m of model.materials ) m.underwaterLighting = 'lite';
		this._hideOldHelmet( model );
		this._installStance();
		this.ik = new LimbIK( model );
		this.ik.plant = ( x, z ) => {

			if ( this.gripping || this.airborne ) return null;
			if ( this.surfaceAt ) {

				// each paw on the highest walkable surface under it, so on stairs the feet sit on different treads
				const w = _v3.set( x, 0, z ).applyMatrix4( this.root.matrixWorld );
				return this.surfaceAt( w.x, w.z ) - this.root.position.y - z * Math.sin( this._loco.tilt );

			}

			if ( this.surfaceY !== null ) return this.surfaceY - this.root.position.y - z * Math.sin( this._loco.tilt );
			const w = _v3.set( x, 0, z ).applyMatrix4( this.root.matrixWorld );
			// the body pitches with the slope, so the ground in model space is the tilted plane, not the flat one
			return this.groundAt( w.x, w.z ) - this.root.position.y - z * Math.sin( this._loco.tilt );

		};

		this._readGaits( gltf );
		this._installLook();
		this._installTail();
		model.play( 'idle', { fade: 0.01 } );
		model.update( 0 );
		this.root.add( model.group );
		this.fur = await Fur.create( model, { baseUrl: base + 'models/monkey/', shells: furShells } );
		this.field.scene.add( this.root );
		this.root.visible = false;
		this.helmetObj = new Helmet( this.field.scene );
		this.pack = new Pack( this.field.scene, model );
		return this;

	}

	dispose() {

		this.field.scene.remove( this.root );

	}

	groundAt( x, z ) {

		return this.field.groundAt ? this.field.groundAt( x, z ) : 0;

	}

	// the file's own glass dome and collar ring are not used: the helmet is Helmet.js, one object that can be anywhere
	_hideOldHelmet( model ) {

		for ( const mesh of model.meshes ) if ( mesh.name === 'skinned:Visor' || mesh.name === 'skinned:HelmetRing' ) { mesh.visible = false; mesh.castShadow = false; }

	}

	_readGaits( gltf ) {

		for ( const name of GAIT_NAMES ) {

			const an = ( gltf.json.animations || [] ).find( ( x ) => x.name === name );
			const e = ( an && an.extras && an.extras.stride_m ? an.extras : null ) || GAIT_FALLBACK[ name ];
			this.gaits[ name ] = { stride: e.stride_m, cycle: e.cycle_s, speed: e.stride_m / e.cycle_s };

		}

	}

	// the fur keeps out of the shell only while the helmet is on his head
	setHelmet( on ) {

		if ( this.helmet === on ) return;
		this.helmet = on;
		if ( this.fur ) this.fur.setHelmet( on );

	}

	// ------------------------------------------------------------------ rest stance

	// A natural resting crouch for the idle clip: the body drops and the pelvis settles lower than the shoulders, while
	// the hands and feet stay where the clip put them (limb IK), so elbows and knees bend instead of locking straight.
	// The weight eases 0..1 in step(); this runs inside the pose chain, before the limb solve.
	_installStance() {

		const m = this.model, prev = m._pose.bind( m );
		const names = m.gltf.nodes.map( ( n ) => n.name );
		this.stanceBones = { root: names.indexOf( 'root' ), pelvis: names.indexOf( 'pelvis' ) };
		this._tips = {};
		this._shift = {};
		m._pose = () => {

			this._shiftNodes( m, 0, 0 ); // back to the clip's own values before the pose is sampled
			prev();
			if ( this._stanceW > 0.002 && this.ik ) this._applyStance( m );

		};

	}

	// move the root and pelvis nodes down by an absolute amount (not accumulating: the clip's own value is kept as the base
	// whenever the clip rewrote the node this frame)
	_shiftNodes( m, dRoot, dPelvis ) {

		const b = this.stanceBones;
		for ( const [ i, d ] of [ [ b.root, dRoot ], [ b.pelvis, dPelvis ] ] ) {

			if ( i < 0 ) continue;
			const L = m.local[ i ], s = this._shift[ i ];
			if ( s && Math.abs( L.t[ 1 ] - s.applied ) < 1e-7 ) L.t[ 1 ] = s.base; else this._shift[ i ] = { base: L.t[ 1 ], applied: L.t[ 1 ] };
			if ( d === 0 ) { delete this._shift[ i ]; continue; }
			L.t[ 1 ] -= d;
			this._shift[ i ].applied = L.t[ 1 ];

		}

	}

	_applyStance( m ) {

		const w = this._stanceW, W = m.world, ik = this.ik, b = this.stanceBones;
		if ( b.root < 0 ) return;
		for ( const k in ik.limbs ) {

			const i = ik.limbs[ k ].end;
			( this._tips[ k ] || ( this._tips[ k ] = new Vector3() ) ).set( W[ i * 16 + 12 ], W[ i * 16 + 13 ], W[ i * 16 + 14 ] );

		}

		if ( this.stanceKind !== 'sit' ) this._shiftNodes( m, STANCE_DROP * w, STANCE_PELVIS * w );
		ik._recomputeWorld();
		const sit = this.stanceKind === 'sit';
		for ( const k in ik.limbs ) {

			const l = ik.limbs[ k ];
			l.target.copy( this._tips[ k ] ); l.weight = l.goal = w; l.rate = 8; l.active = true; l.flat = 0;
			if ( k[ 0 ] !== 'h' ) continue;
			// front paws rest flat on the ground: on four paws, under the clip's hand; sitting, just ahead of the shoulder
			// and a little out ( the arm hangs as far as it reaches, never held up in the air )
			const u = l.up;
			if ( sit ) l.target.set( W[ u * 16 + 12 ] * 1.25, 0.05, W[ u * 16 + 14 ] + 0.05 );
			else l.target.y = 0.05;
			l.flat = 1;

		}

		this._stanceOn = true;

	}

	// ------------------------------------------------------------------ clips

	// crossfade to a looping clip (no-op if it is the one playing)
	play( name, { fade = 0.25, loop = true, speed = 1, from = 0 } = {} ) {

		this._loco.on = false;
		const layer = this.model.play( name, { fade, loop, speed, from } );
		if ( layer ) layer.speed = speed;
		return layer;

	}

	// play a one-shot from its start (re-armed if it already ran)
	playOnce( name, { fade = 0.15, speed = 1 } = {} ) {

		this._loco.on = false;
		const l = this.model.layers.find( ( x ) => x.clip.name === name && x.target === 1 );
		if ( l ) { l.time = 0; l.ended = false; l.loop = false; l.speed = speed; return l; }
		return this.play( name, { fade, loop: false, speed } );

	}

	clipSeconds( name ) {

		return this.model.clipDuration( name );

	}

	get current() {

		return this._loco.on ? 'loco' : this.model.current;

	}

	// ------------------------------------------------------------------ locomotion

	// walk, amble and gallop weights for a ground speed: walk below 1.1 m/s, amble in the middle, gallop above 2.9 m/s,
	// cross-faded over short speed windows (all three clips share phase 0 = left hind touchdown)
	_gaitWeights( v ) {

		const ss = ( x ) => { x = MathUtils.clamp( x, 0, 1 ); return x * x * ( 3 - 2 * x ); };
		const a = ss( ( v - 1.1 ) / 0.5 ), b = ss( ( v - 2.2 ) / 0.7 );
		return { walk: 1 - a, run: a * ( 1 - b ), gallop: a * b };

	}

	_locoLayer( name ) {

		const m = this.model;
		let l = m.layers.find( ( x ) => x.loco && x.clip.name === name );
		if ( ! l ) {

			l = { clip: m.clips.get( name ), time: 0, weight: 0, target: 1, fade: 1e6, loop: true, speed: 0, ended: false, loco: true };
			m.layers.push( l );

		}

		return l;

	}

	_locoEnter() {

		const loco = this._loco;
		let mix = 0;
		for ( const l of this.model.layers ) {

			if ( l.loco ) { mix += l.weight; l.target = 1; continue; }
			l.target = 0; l.fade = RAMP;

		}

		loco.mix = Math.min( 1, mix );
		loco.on = true;

	}

	// one gait phase drives every locomotion clip at ground speed / blended stride, so each layer's planted foot moves
	// backward in root space at (about) the ground speed: the feet do not slide on the grass
	locomote( v, dt ) {

		const loco = this._loco, m = this.model;
		if ( ! loco.on ) this._locoEnter();
		loco.v = v;
		const w = this._gaitWeights( v );
		let S = 0;
		for ( const n of GAIT_NAMES ) S += w[ n ] * this.gaits[ n ].stride;
		loco.phase = ( loco.phase + dt * v / S ) % 1;
		loco.mix = Math.min( 1, loco.mix + dt / RAMP );
		for ( const n of GAIT_NAMES ) {

			const wt = w[ n ] * loco.mix;
			const l = m.layers.find( ( x ) => x.loco && x.clip.name === n );
			if ( wt < 0.002 ) { if ( l ) { l.target = 0; l.weight = 0; } continue; }
			const ll = l || this._locoLayer( n );
			ll.target = 1; ll.fade = 1e6; ll.speed = 0; ll.loop = true; ll.ended = false;
			ll.weight = wt;
			ll.time = loco.phase * ll.clip.duration;

		}

	}

	// roll into a turn (eased) and pitch with the ground slope under him; 0 settles him upright
	lean( dt, target, slope = 0, roll = 0 ) {

		const loco = this._loco;
		loco.lean += ( target - loco.lean ) * Math.min( 1, 8 * dt );
		if ( Math.abs( loco.lean ) < 1e-4 && target === 0 ) loco.lean = 0;
		// across-slope tilt: the uphill side of him rides higher, so both flanks sit on the surface
		loco.roll = ( loco.roll || 0 ) + ( roll - ( loco.roll || 0 ) ) * Math.min( 1, 6 * dt );
		if ( Math.abs( loco.roll ) < 1e-4 && roll === 0 ) loco.roll = 0;
		this.model.group.rotation.z = - loco.lean + loco.roll;
		loco.tilt += ( slope - loco.tilt ) * Math.min( 1, 6 * dt );
		if ( Math.abs( loco.tilt ) < 1e-4 && slope === 0 ) loco.tilt = 0;
		this.model.group.rotation.x = - loco.tilt;

	}

	// ------------------------------------------------------------------ limbs on a surface

	// palm: { dir, normal } ( in the root's frame: x to his left, y up, z forward ) turns the paw so the fingers point along dir and
	// the palm faces normal; null keeps the clip's paw
	reach( limb, pos, { goal = 1, rate = 5, palm } = {} ) {

		this.targets[ limb ] = { pos, goal, rate, palm };

	}

	letGo( limb, rate = 5 ) {

		if ( limb ) { delete this.targets[ limb ]; this.ik.release( limb, rate ); return; }
		for ( const k of Object.keys( this.targets ) ) delete this.targets[ k ];
		this.ik.releaseAll( rate );

	}

	// group origin and orientation so that the axis point sits at his chest. f: { position, quaternion } the grip frame in
	// world space ( origin on the cylinder axis at chest height, +Y up the axis, +Z from him toward the axis ).
	gripRoot( f, R, outPos, outQ ) {

		_v2.set( 0, GRIP.chestY, R - GRIP.bodyZ ).applyQuaternion( f.quaternion );
		outPos.copy( f.position ).sub( _v2 );
		outQ.copy( f.quaternion );

	}

	// hands and feet ON the cylinder: each paw's wrist sits one palm's width off the surface at the axis plane, the hands with
	// the palm facing the tube and the fingers up and round the front, the feet flat against the sides. The axis in the group's
	// own frame is vertical at z = R - bodyZ. blend 0..1 overall; `plant` ( optional ) is a 0..1 weight per paw so a climb sets
	// the paws one after another; `lift` ( optional ) moves a paw up or down the tube by that many meters.
	gripLimbs( R, blend, phase = 0, amp = 0, plant = null, lift = null ) {

		const zc = R - GRIP.bodyZ;
		const hy = GRIP.chestY + GRIP.handUp, fy = GRIP.chestY - GRIP.footDown;
		const sw = amp * Math.sin( phase * Math.PI * 2 ); // climbing: diagonal hand and foot pairs reach in turn
		const local = {
			handL: [ R + 0.012, hy + sw, zc + 0.004 ], handR: [ - R - 0.012, hy + 0.02 - sw, zc + 0.004 ],
			footL: [ R + 0.016, fy - sw, zc - 0.004 ], footR: [ - R - 0.016, fy - 0.02 + sw, zc - 0.004 ],
		};
		const palm = {
			handL: { dir: new Vector3( - 0.15, 1, 0.45 ), normal: new Vector3( - 1, 0, 0 ) },
			handR: { dir: new Vector3( 0.15, 1, 0.45 ), normal: new Vector3( 1, 0, 0 ) },
		};
		this.root.updateMatrixWorld( true );
		for ( const k in local ) {

			const p = local[ k ];
			const w = plant ? plant[ k ] : 1;
			const dy = lift ? lift[ k ] || 0 : 0;
			this.reach( k, this.root.localToWorld( _v1.set( p[ 0 ], p[ 1 ] + dy, p[ 2 ] ).clone() ), { goal: 0.95 * blend * w, rate: 10, palm: palm[ k ] || null } );

		}

	}

	// ------------------------------------------------------------------ head aim

	// the head bone's own axes are not the face axis (bone roll): the face direction in the bone frame is the model's
	// forward (+Z) through the head's inverse rest rotation, the third column of its inverse bind matrix
	_installLook() {

		const m = this.model, ik = this.ik, prev = m._pose.bind( m );
		const names = m.gltf.nodes.map( ( n ) => n.name );
		this.bones = { neck: names.indexOf( 'neck' ), head: names.indexOf( 'head' ) };
		const j = m.skin.joints.indexOf( this.bones.head );
		if ( j >= 0 ) { const I = m.skin.inverseBindMatrices; this.faceLocal.set( I[ j * 16 + 8 ], I[ j * 16 + 9 ], I[ j * 16 + 10 ] ).normalize(); }
		m._pose = () => { prev(); this._applyLook( m, ik ); };

	}

	// target: a world-space Vector3 (engine y-up), a function returning one, or null to let the head go
	lookAt( target ) {

		this._look.target = target;

	}

	_updateLook( dt, enabled ) {

		const L = this._look, m = this.model;
		const t = L.target;
		const w = t ? ( typeof t === 'function' ? t() : t ) : null;
		if ( ! w || ! enabled ) { L.w += ( 0 - L.w ) * ( 1 - Math.exp( - dt * 6 ) ); if ( L.w < 1e-3 ) L.w = 0; return; }
		const h = this.bones.head * 16, W = m.world;
		this.root.updateMatrixWorld( true );
		const d = this.root.worldToLocal( _v2.copy( w ) ).sub( _v1.set( W[ h + 12 ], W[ h + 13 ], W[ h + 14 ] ) );
		const yaw = Math.atan2( d.x, d.z ), pit = Math.atan2( d.y, Math.hypot( d.x, d.z ) );
		const k = 1 - Math.exp( - dt * 9 );
		L.yaw += ( MathUtils.clamp( yaw, - LOOK_YAW, LOOK_YAW ) - L.yaw ) * k;
		L.pitch += ( MathUtils.clamp( pit, - LOOK_PITCH, LOOK_PITCH ) - L.pitch ) * k;
		L.w += ( 1 - L.w ) * ( 1 - Math.exp( - dt * 6 ) );
		this.lookYaw = yaw;

	}

	_headDir( m, out ) {

		const W = m.world, h = this.bones.head * 16, f = this.faceLocal;
		return out.set( W[ h ] * f.x + W[ h + 4 ] * f.y + W[ h + 8 ] * f.z, W[ h + 1 ] * f.x + W[ h + 5 ] * f.y + W[ h + 9 ] * f.z, W[ h + 2 ] * f.x + W[ h + 6 ] * f.y + W[ h + 10 ] * f.z ).normalize();

	}

	_applyLook( m, ik ) {

		const L = this._look;
		if ( L.w <= 0 || this.bones.head < 0 ) return;
		const cp = Math.cos( L.pitch * L.w );
		const wd = new Vector3( Math.sin( L.yaw * L.w ) * cp, Math.sin( L.pitch * L.w ), Math.cos( L.yaw * L.w ) * cp );
		const cur = new Vector3(), q = new Quaternion(), q2 = new Quaternion(), wq = new Quaternion(), pq = new Quaternion(), M = new Matrix4();
		const worldQ = ( i, out ) => out.setFromRotationMatrix( M.fromArray( m.world, i ) );
		const swing = ( node, k ) => {

			this._headDir( m, cur );
			q.setFromUnitVectors( cur, wd );
			q2.identity().slerp( q, k );
			const par = m.parent[ node ];
			worldQ( node * 16, wq );
			if ( par >= 0 ) worldQ( par * 16, pq ); else pq.identity();
			const loc = pq.invert().multiply( q2.multiply( wq ) );
			m.local[ node ].r[ 0 ] = loc.x; m.local[ node ].r[ 1 ] = loc.y; m.local[ node ].r[ 2 ] = loc.z; m.local[ node ].r[ 3 ] = loc.w;
			ik._recomputeChain();

		};

		swing( this.bones.neck, 0.4 );
		swing( this.bones.head, 1 );
		ik._recomputeWorld();

	}

	// ------------------------------------------------------------------ tail clearance and the first-person head

	_installTail() {

		const m = this.model, ik = this.ik, prev = m._pose.bind( m );
		const names = m.gltf.nodes.map( ( n ) => n.name );
		this._tailBones = [ 'tail1', 'tail2', 'tail3', 'tail4', 'tail5', 'tail6' ].map( ( n ) => names.indexOf( n ) ).filter( ( i ) => i >= 0 );
		this._headNode = names.indexOf( 'head' );
		this._tailLocal = null;
		m._pose = () => { prev(); this._applyTail( m, ik ); this._applyHeadHide( m, ik ); };

	}

	// the world-space solids, and the same in the model's own space, once per frame ( the group may lean )
	_prepareTail() {

		this.model.group.updateMatrixWorld( true );
		const gm = this._gm || ( this._gm = new Matrix4() ), gi = this._gi || ( this._gi = new Matrix4() );
		gm.copy( this.model.group.matrixWorld );
		gi.copy( gm ).invert();
		const S = this.tailSolids, g = this.tailGround;
		this._tailWorld = this._buildSolids( S, g, null );
		this._tailLocal = this._tailWorld ? this._buildSolids( S, g, gi ) : null;

	}

	_buildSolids( S, g, inv ) {

		if ( ( ! S || ! S.length ) && g === null ) return null;
		const L = [], pt = ( a ) => { const v = new Vector3( a[ 0 ], a[ 1 ], a[ 2 ] ); return inv ? v.applyMatrix4( inv ) : v; };
		const up = new Vector3( 0, 1, 0 );
		if ( inv ) up.transformDirection( inv );
		for ( const s of S || [] ) {

			if ( s.t === 'cap' ) L.push( { t: 'cap', a: pt( s.a ), b: pt( s.b ), r: s.r } );
			else if ( s.t === 'box' ) L.push( { t: 'box', lo: new Vector3( ...s.lo ), hi: new Vector3( ...s.hi ), to: inv ? this._gi : null, from: inv ? this._gm : null } );
			else if ( s.t === 'cyl' ) L.push( { t: 'cyl', a: pt( [ s.x, s.y0, s.z ] ), n: up.clone(), h: s.y1 - s.y0, R: s.R } );

		}

		if ( g !== null ) L.push( { t: 'plane', n: up.clone(), d: up.dot( pt( [ 0, g, 0 ] ) ) } );
		return L;

	}

	_push( p, r, list = this._tailLocal ) {

		for ( const s of list ) {

			if ( s.t === 'plane' ) { const d = s.n.dot( p ) - s.d; if ( d < r ) p.addScaledVector( s.n, r - d ); } else if ( s.t === 'box' ) {

				// a sphere of radius r against an axis-aligned world box; when the chain is in model space the point goes there and back
				const q = _bq.copy( p );
				if ( s.from ) q.applyMatrix4( s.from );
				if ( q.x > s.lo.x - r && q.x < s.hi.x + r && q.y > s.lo.y - r && q.y < s.hi.y + r && q.z > s.lo.z - r && q.z < s.hi.z + r ) {

					_v2.set( MathUtils.clamp( q.x, s.lo.x, s.hi.x ), MathUtils.clamp( q.y, s.lo.y, s.hi.y ), MathUtils.clamp( q.z, s.lo.z, s.hi.z ) );
					_v3.copy( q ).sub( _v2 );
					const d = _v3.length();
					if ( d > 1e-6 ) { if ( d < r ) q.copy( _v2 ).addScaledVector( _v3, r / d ); else continue; } else {

						// inside: out through the nearest face
						let bi = 0, bd = 1e9, sg = 1;
						const lo = [ s.lo.x, s.lo.y, s.lo.z ], hi = [ s.hi.x, s.hi.y, s.hi.z ], qa = [ q.x, q.y, q.z ];
						for ( let i = 0; i < 3; i ++ ) { if ( qa[ i ] - lo[ i ] < bd ) { bd = qa[ i ] - lo[ i ]; bi = i; sg = - 1; } if ( hi[ i ] - qa[ i ] < bd ) { bd = hi[ i ] - qa[ i ]; bi = i; sg = 1; } }
						qa[ bi ] = sg < 0 ? lo[ bi ] - r : hi[ bi ] + r;
						q.set( qa[ 0 ], qa[ 1 ], qa[ 2 ] );

					}

					if ( s.to ) q.applyMatrix4( s.to );
					p.copy( q );

				}

			} else if ( s.t === 'cap' ) {

				_v1.copy( s.b ).sub( s.a );
				const l2 = _v1.lengthSq(), u = l2 > 1e-10 ? MathUtils.clamp( _v2.copy( p ).sub( s.a ).dot( _v1 ) / l2, 0, 1 ) : 0;
				_v3.copy( s.a ).addScaledVector( _v1, u );
				_v2.copy( p ).sub( _v3 );
				const d = _v2.length(), m = s.r + r;
				if ( d < m ) { if ( d < 1e-6 ) _v2.set( 0, 1, 0 ); else _v2.divideScalar( d ); p.copy( _v3 ).addScaledVector( _v2, m ); }

			} else {

				_v1.copy( p ).sub( s.a );
				const t = _v1.dot( s.n );
				_v2.copy( _v1 ).addScaledVector( s.n, - t );
				const rd = _v2.length();
				if ( t > - r && t < s.h + r && rd < s.R + r ) {

					const dr = s.R + r - rd, dt = t < s.h * 0.5 ? t + r : s.h + r - t;
					if ( dt < dr ) p.addScaledVector( s.n, t < s.h * 0.5 ? - dt : dt );
					else { if ( rd < 1e-6 ) _v2.set( 1, 0, 0 ); else _v2.divideScalar( rd ); p.addScaledVector( _v2, dr ); }

				}

			}

		}

	}

	// The tail is a verlet chain in world space: pinned at the base, pulled toward the clip's shape only loosely, hung by
	// gravity, swayed by a slow wind-like push, held to its bone lengths and kept out of the pad, the rocket and the ground.
	// The bones are then swung onto the chain, so it is never rigid and never inside a solid.
	_applyTail( m, ik ) {

		const B = this._tailBones, gm = this._gm, gi = this._gi;
		if ( ! B || B.length < 2 || ! gm ) return;
		const W = m.world, n = B.length, N = n + 1;
		const T = this._tc || ( this._tc = {
			P: Array.from( { length: N }, () => new Vector3() ), X: Array.from( { length: N }, () => new Vector3() ), O: Array.from( { length: N }, () => new Vector3() ),
			len: new Array( n ).fill( 0.05 ), ok: false, q: new Quaternion(), wq: new Quaternion(), pq: new Quaternion(), M: new Matrix4(), a: new Vector3(), b: new Vector3(), c: new Vector3(), r: new Vector3(),
		} );
		const { P, X, O, len } = T;
		for ( let i = 0; i < n; i ++ ) P[ i ].set( W[ B[ i ] * 16 + 12 ], W[ B[ i ] * 16 + 13 ], W[ B[ i ] * 16 + 14 ] ).applyMatrix4( gm );
		P[ n ].copy( P[ n - 1 ] ).multiplyScalar( 2 ).sub( P[ n - 2 ] );
		for ( let i = 0; i < n; i ++ ) len[ i ] = Math.max( 0.01, P[ i ].distanceTo( P[ i + 1 ] ) );
		if ( ! T.ok || X[ 0 ].distanceToSquared( P[ 0 ] ) > 2.25 ) { for ( let i = 0; i < N; i ++ ) { X[ i ].copy( P[ i ] ); O[ i ].copy( P[ i ] ); } T.ok = true; }
		const dt = MathUtils.clamp( this._tailDt || 1 / 60, 1 / 240, 1 / 30 ), gdt = 9.81 * 1.0 * dt * dt, t = this.t;
		X[ 0 ].copy( P[ 0 ] ); O[ 0 ].copy( P[ 0 ] );
		// The carried shape of a capuchin's tail: the base lifts a little off the rump, the rest arcs back and down, the tip
		// hangs. It is built from his own back direction ( the horizontal part of the body's -Z, so a clinging body sends it
		// away from the rocket ) and the world's up, and pulled on by `tailStiff` ( slack in a tumble ).
		const grp = this.model.group.matrixWorld.elements, st = this.tailStiff === undefined ? 1 : this.tailStiff;
		let bx = - grp[ 8 ], bz = - grp[ 10 ], bl = Math.hypot( bx, bz );
		if ( bl < 0.2 ) { bx = this._tailBack.x; bz = this._tailBack.z; bl = Math.hypot( bx, bz ) || 1; }
		bx /= bl; bz /= bl; this._tailBack.x = bx; this._tailBack.z = bz;
		T.r.copy( X[ 0 ] );
		for ( let i = 1; i < N; i ++ ) {

			const a = TAIL_REST[ Math.min( i - 1, TAIL_REST.length - 1 ) ], seg = len[ i - 1 ];
			T.r.x += bx * Math.cos( a ) * seg; T.r.z += bz * Math.cos( a ) * seg; T.r.y += Math.sin( a ) * seg;
			const x = X[ i ], v = T.a.copy( x ).sub( O[ i ] ).multiplyScalar( 0.93 );
			O[ i ].copy( x );
			x.add( v );
			x.y -= gdt * ( 1 - 0.7 * st );
			// a slow side to side sway, stronger toward the tip
			x.x += Math.sin( t * 1.3 + i * 0.7 ) * 0.00018 * i; x.z += Math.cos( t * 1.1 + i * 0.9 ) * 0.00018 * i;
			// the carried shape pulls the chain onto its arc; the clip's own tail never decides it ( no curl forward )
			x.addScaledVector( T.b.copy( T.r ).sub( x ), Math.min( 0.9, ( 0.34 + 0.05 * i ) * st ) );

		}

		const world = this._tailWorld;
		for ( let it = 0; it < 4; it ++ ) {

			for ( let i = 0; i < n; i ++ ) {

				const a = X[ i ], b = X[ i + 1 ], d = T.a.copy( b ).sub( a ), l = d.length() || 1e-6, k = ( l - len[ i ] ) / l;
				if ( i === 0 ) b.addScaledVector( d, - k ); else { a.addScaledVector( d, 0.5 * k ); b.addScaledVector( d, - 0.5 * k ); }

			}

			if ( world ) for ( let i = 1; i < N; i ++ ) this._push( X[ i ], 0.011, world );
			X[ 0 ].copy( P[ 0 ] );

		}

		// swing each bone onto the chain, base first
		for ( let i = 0; i < n; i ++ ) {

			const node = B[ i ];
			T.a.set( W[ node * 16 + 12 ], W[ node * 16 + 13 ], W[ node * 16 + 14 ] );
			if ( i + 1 < n ) T.b.set( W[ B[ i + 1 ] * 16 + 12 ], W[ B[ i + 1 ] * 16 + 13 ], W[ B[ i + 1 ] * 16 + 14 ] );
			else T.b.set( W[ node * 16 + 12 ] * 2 - W[ B[ i - 1 ] * 16 + 12 ], W[ node * 16 + 13 ] * 2 - W[ B[ i - 1 ] * 16 + 13 ], W[ node * 16 + 14 ] * 2 - W[ B[ i - 1 ] * 16 + 14 ] );
			const cur = T.b.sub( T.a ).normalize();
			const want = T.c.copy( X[ i + 1 ] ).applyMatrix4( gi ).sub( _v4.copy( X[ i ] ).applyMatrix4( gi ) ).normalize();
			T.q.setFromUnitVectors( cur, want );
			T.wq.setFromRotationMatrix( T.M.fromArray( W, node * 16 ) );
			const par = m.parent[ node ];
			if ( par >= 0 ) T.pq.setFromRotationMatrix( T.M.fromArray( W, par * 16 ) ); else T.pq.identity();
			const loc = T.pq.invert().multiply( T.q.multiply( T.wq ) );
			m.local[ node ].r[ 0 ] = loc.x; m.local[ node ].r[ 1 ] = loc.y; m.local[ node ].r[ 2 ] = loc.z; m.local[ node ].r[ 3 ] = loc.w;
			ik._recomputeChain();

		}

		ik._recomputeWorld();

	}

	setFirstPerson( on ) { this.firstPerson = !! on; }

	// the eye midpoint, the way the head faces and its up, in world space ( y-up ), from the skinned head bone as posed this
	// frame ( animation, look and IK included ). false before the first frame.
	eyeView( out ) {

		if ( ! this._eyeOK ) return false;
		this.model.group.updateMatrixWorld( true );
		const M = _m2.copy( this.model.group.matrixWorld ).multiply( this._eyeM );
		out.head.set( 0, 0.3010, 0.2523 ).applyMatrix4( M );
		out.forward.set( 0, 0, 1 ).transformDirection( M );
		out.up.set( 0, 1, 0 ).transformDirection( M );
		return true;

	}

	// a head camera sits inside the head: the head and neck skin and fur ( they share joints ) shrink to nothing, the
	// helmet is hidden, the arms and hands stay. The eye frame is read from the head bone before it shrinks.
	_applyHeadHide( m, ik ) {

		const h = this._headNode;
		if ( h < 0 ) return;
		const j = this.model.skin.joints.indexOf( h );
		if ( j >= 0 ) {

			this._eyeM = this._eyeM || new Matrix4();
			this._eyeM.fromArray( m.world, h * 16 ).multiply( _m3.fromArray( this.model.skin.inverseBindMatrices, j * 16 ) );
			this._eyeOK = true;

		}

		if ( ! this.firstPerson ) return;
		for ( const i of [ h, this.bones.neck ] ) {

			if ( i === undefined || i < 0 ) continue;
			m.local[ i ].s[ 0 ] = m.local[ i ].s[ 1 ] = m.local[ i ].s[ 2 ] = 1e-3;

		}

		ik._recomputeWorld();

	}

	// ------------------------------------------------------------------ the helmet

	// rig: { from, to, u, ground: Vector3 ( world y-up ), yaw }, where from / to are ground, hands, head or carry
	setHelmetRig( rig ) { this._rig = rig; }

	_helmetFrame( kind, rig, out ) {

		const g = this.model.group;
		if ( kind === 'ground' ) return out.makeRotationY( rig.yaw ).setPosition( rig.ground );
		if ( kind === 'head' || kind === 'over' ) {

			const h = this.bones.head, j = this.model.skin.joints.indexOf( h );
			_m2.fromArray( this.model.world, h * 16 ).multiply( _m3.fromArray( this.model.skin.inverseBindMatrices, j * 16 ) ).multiply( _m3.makeTranslation( 0, 0.216 + ( kind === 'over' ? 0.15 : 0 ), 0.2205 ) );
			return out.copy( g.matrixWorld ).multiply( _m2 );

		}

		const t = kind === 'hands' ? _v3.set( 0, 0.215, 0.38 ) : _v3.set( - 0.05, 0.12, 0.26 );
		return out.copy( this.root.matrixWorld ).multiply( _m2.makeTranslation( t.x, t.y, t.z ) );

	}

	// What the helmet is doing over a transition, as path segments [ u0, u1, from, to ]: the helmet is carried along each
	// segment by his hands ( it is never flown on its own ), and wl / wr are how hard each hand holds it.
	// Reaching down for it, lifting it to his chest, raising it over his head and lowering it on, and the reverse.
	_helmetPlan( r ) {

		const e = ( x ) => { x = MathUtils.clamp( x, 0, 1 ); return x * x * ( 3 - 2 * x ); };
		const u = r.u, k = r.from + '>' + r.to, hv = this._hv;
		hv.lock = 1;
		let seg = null, wl = 1, wr = 1;
		if ( r.from === r.to ) {

			seg = [ 0, 1, r.from, r.from ];
			[ wl, wr ] = r.from === 'carry' ? [ 0, 1 ] : r.from === 'hands' ? [ 1, 1 ] : [ 0, 0 ];

		} else switch ( k ) {

			case 'ground>hands': wl = wr = e( ( u - 0.35 ) / 0.2 ); seg = u < 0.55 ? [ 0, 1, 'ground', 'ground' ] : [ 0.55, 1, 'ground', 'hands' ]; break;
			case 'hands>ground': wl = wr = 1 - e( ( u - 0.8 ) / 0.2 ); seg = u < 0.3 ? [ 0, 1, 'hands', 'hands' ] : u < 0.65 ? [ 0.3, 0.65, 'hands', 'ground' ] : [ 0, 1, 'ground', 'ground' ]; break;
			case 'hands>head': wl = wr = 1 - e( ( u - 0.9 ) / 0.1 ); seg = u < 0.55 ? [ 0, 0.55, 'hands', 'over' ] : u < 0.9 ? [ 0.55, 0.9, 'over', 'head' ] : [ 0, 1, 'head', 'head' ]; break;
			case 'head>hands': wl = wr = e( u / 0.15 ); seg = u < 0.15 ? [ 0, 1, 'head', 'head' ] : u < 0.5 ? [ 0.15, 0.5, 'head', 'over' ] : [ 0.5, 1, 'over', 'hands' ]; break;
			case 'hands>carry': wl = 1 - e( u * 2.5 ); wr = 1; seg = [ 0, 1, 'hands', 'carry' ]; break;
			case 'carry>hands': wl = e( u * 2.5 ); wr = 1; seg = [ 0, 1, 'carry', 'hands' ]; break;
			default: seg = [ 0, 1, r.from, r.to ]; wl = wr = 0;

		}

		const [ u0, u1, A, B ] = seg;
		this._helmetFrame( A, r, hv.p0 );
		if ( A === B ) hv.m.copy( hv.p0 );
		else {

			const s = e( ( u - u0 ) / ( u1 - u0 ) );
			this._helmetFrame( B, r, hv.p1 );
			blendMatrices( hv.p0, hv.p1, s, 0, hv.m );
			// on the way onto the head or down to the ground the placed pose wins, so he never sets it down inside the ground
			if ( B === 'head' || B === 'ground' ) hv.lock = 1 - e( ( s - 0.55 ) / 0.45 );

		}

		if ( ( A === 'ground' && B === 'ground' ) || ( A === 'head' && B === 'head' ) ) hv.lock = 0;
		hv.wl = wl; hv.wr = wr;

	}

	// the hand targets for this frame: the two sides of the helmet where the plan puts it, before the limbs are solved
	_planHelmet() {

		const r = this._rig, hv = this._hv;
		if ( ! r || ! this.helmetObj ) { hv.has = false; return; }
		this.root.updateMatrixWorld( true );
		this.model.group.updateMatrixWorld( true );
		this._helmetPlan( r );
		hv.has = true;
		const { wl, wr } = hv;
		const L = hv.tl || ( hv.tl = new Vector3() ), R = hv.tr || ( hv.tr = new Vector3() );
		L.set( HOLD.x, HOLD.y, HOLD.z ).applyMatrix4( hv.m ); R.set( - HOLD.x, HOLD.y, HOLD.z ).applyMatrix4( hv.m );
		if ( wl > 0.01 ) this.reach( 'handL', L, { goal: wl, rate: 14, palm: { dir: new Vector3( - HOLD.lean, 1, HOLD.fwd ), normal: new Vector3( - 1, 0, 0 ) } } ); else if ( this._helmetL ) this.letGo( 'handL', 6 );
		if ( wr > 0.01 ) this.reach( 'handR', R, { goal: wr, rate: 14, palm: { dir: new Vector3( HOLD.lean, 1, HOLD.fwd ), normal: new Vector3( 1, 0, 0 ) } } ); else if ( this._helmetR ) this.letGo( 'handR', 6 );
		this._helmetL = wl > 0.01; this._helmetR = wr > 0.01;

	}

	// after the pose is solved: the helmet is locked to the hands that hold it ( the real hand bones, this frame ), so it
	// rides them wherever they got to and never floats away from the grip
	_updateHelmet( dt ) {

		const r = this._rig, H = this.helmetObj, hv = this._hv;
		if ( ! r || ! H ) { if ( H ) H.visible = false; return; }
		if ( ! this._planned ) this._planHelmet();
		this._planned = false;
		if ( ! hv.has ) return;
		const W = this.model.world, g = this.model.group.matrixWorld, n = this.ik.limbs;
		const lw = hv.lock * Math.min( hv.wl > 0.01 ? hv.wl : 1, hv.wr > 0.01 ? hv.wr : 1 );
		if ( lw > 0.01 && ( hv.wl > 0.01 || hv.wr > 0.01 ) ) {

			const hp = ( k, o ) => o.set( W[ n[ k ].end * 16 + 12 ], W[ n[ k ].end * 16 + 13 ], W[ n[ k ].end * 16 + 14 ] ).applyMatrix4( g );
			const a = _v1.set( 0, 0, 0 ), b = _v2.set( 0, 0, 0 ), c = _v3.set( 0, 0, 0 );
			let cnt = 0;
			if ( hv.wl > 0.01 ) { hp( 'handL', a ); c.add( a ).sub( hv.tl ); cnt ++; }
			if ( hv.wr > 0.01 ) { hp( 'handR', b ); c.add( b ).sub( hv.tr ); cnt ++; }
			c.multiplyScalar( lw / cnt );
			if ( c.length() > 0.3 ) c.setLength( 0.3 );
			hv.m.elements[ 12 ] += c.x; hv.m.elements[ 13 ] += c.y; hv.m.elements[ 14 ] += c.z;

		}

		H.place( hv.m );
		const worn = r.to === 'head' ? r.u > 0.7 || r.from === 'head' : r.from === 'head' && r.u < 0.3;
		const onHead = r.from === 'head' && r.to === 'head';
		H.visible = ! ( this.firstPerson && ( onHead || worn ) );
		this.setHelmet( worn );

	}

	// the pack and harness ride the bones ( after the pose is solved ); the risers reach for his raised hands
	_updatePack() {

		const P = this.pack;
		if ( ! P ) return;
		P.visible = this.packOn && this.root.visible;
		if ( ! P.visible ) return;
		this.model.group.updateMatrixWorld( true );
		const W = this.model.world, g = this.model.group.matrixWorld, n = this.ik.limbs;
		const hp = ( k ) => _v4.set( W[ n[ k ].end * 16 + 12 ], W[ n[ k ].end * 16 + 13 ], W[ n[ k ].end * 16 + 14 ] ).applyMatrix4( g ).clone();
		P.update( g, this.packOpen, [ hp( 'handL' ), hp( 'handR' ) ] );

	}

	// ------------------------------------------------------------------ frame

	// after the root transform is set for this frame: look, limb IK, animation pose, joint upload, fur LOD and wind
	step( dt, { look = true } = {} ) {

		this.t += dt;
		this._tailDt = dt;
		// ease the rest crouch in and out; when it is gone the limbs it held are let go
		this._stanceW += ( this.stance - this._stanceW ) * Math.min( 1, dt * 4 );
		if ( this._stanceW < 0.002 ) { this._stanceW = 0; if ( this._stanceOn ) { this._stanceOn = false; this.ik.releaseAll( 8 ); } }
		this._updateLook( dt, look && ! this.gripping && ! this.airborne );
		this.root.updateMatrixWorld( true );
		for ( const k in this.targets ) {

			const tg = this.targets[ k ];
			const w = typeof tg.pos === 'function' ? tg.pos() : tg.pos;
			if ( w ) { this.ik.set( k, this.root.worldToLocal( _v1.copy( w ) ), tg.goal, tg.rate ); if ( tg.palm !== undefined ) { const l = this.ik.limbs[ k ]; l.palm = tg.palm; l.flat = tg.palm ? 1 : 0; } }

		}

		this._planHelmet(); this._planned = true;
		this.ik.step( dt );
		this._prepareTail();
		this.model.update( dt );
		this._updateHelmet( dt );
		this._updatePack();
		const cam = this.field.camera;
		if ( cam ) this.fur.setDistance( cam.position.distanceTo( this.root.position ) );
		if ( this.field.windVector ) this.fur.setWind( this.field.windVector );

	}

}
