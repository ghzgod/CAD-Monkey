import { Vector3, Quaternion, Matrix4, MathUtils } from '../engine/math/index.js';
import { Monkey, HANG_Y } from './Monkey.js';
import { harness } from './harness.js';

// Adapter between the app's per-frame monkey state (outdoors.js) and the capuchin. The app is z-up and works in
// meters, absolute (pad plus the pad-relative monkey); the engine world is y-up, (x, y, z) -> (x, z, - y). That turn
// happens here and nowhere else: a point goes through `toWorld`, a heading through `yawOf`, a rocket orientation
// through the basis built in `gripFrame`.
//
//   const driver = await createMonkey( twField, { base } );    // twField: { scene, camera, terrainData, windVector }
//   driver.update( state, dt );                                  // once per frame, before the field renders; state null hides him
//
// state (all z-up, absolute meters unless noted; heading and lean in radians):
//   pose      'idle' 'walk' 'amble' 'gallop' 'hop' 'flinch' 'look' 'climb' 'grip' 'steer' 'celebrate'
//   pos       [ x, y, z ]  where he stands, feet on the ground at z 0; z above 0 is a hop or the height under the canopy
//   heading   atan2( dy, dx ) of the way he faces
//   pace      ground speed in m/s (optional: measured from pos when absent)
//   nose      [ x, y, z ]  what he watches (the rocket's nose)
//   rocket    { pos: [ x, y, z ] tail, q: [ x, y, z, w ] orientation, length, radius }, needed for climb and grip
//   climb     0..1 progress of the climb onto the rocket (1 when gripping)
//   t         flight clock, release: f.release ( the instant he lets go ), home: [ x, y, z ] the pad
//
// Clip map:  idle, hop -> idle ( the hop is the app's own z bob )   walk -> walk   amble -> run   gallop -> gallop
//            flinch -> startle   look -> stand-tall + head on the nose   climb -> climb-on   grip -> grip-ride
//            steer -> jump-off, freefall-tumble, then canopy-hang or steer   celebrate -> land-roll then cheer
// walk, amble and gallop are blended by ground speed from one gait phase ( no foot slide ).

const CANOPY_DELAY = 1.5; // s from release to the canopy opening
const RELEASE_TIME = 0.45; // s of jump-off before the tumble
const CLIP = { sit: 'sit-look', groom: 'scratch', forage: 'forage', crouch: 'crouch-work', work: 'crouch-work', stand: 'stand-tall', look: 'sit-look', hang: 'canopy-hang' };
const FAR = 90; // m from the camera: skin and fur are not worth drawing, and the pose is held
const ease = ( u ) => { u = MathUtils.clamp( u, 0, 1 ); return u * u * ( 3 - 2 * u ); };
const toWorld = ( p, out ) => out.set( p[ 0 ], p[ 2 ], - p[ 1 ] );
const yawOf = ( heading ) => Math.PI / 2 + heading;

const _g = new Vector3(), _a = new Vector3(), _b = new Vector3(), _c = new Vector3(), _q = new Quaternion(), _q2 = new Quaternion(), _m = new Matrix4();
const UP = new Vector3( 0, 1, 0 );

class MonkeyDriver {

	constructor( field, monkey ) {

		this.field = field;
		this.monkey = monkey;
		this.mode = 'ground';
		this.pose = null;
		this.last = null; // previous frame's pos ( world ) for the measured ground speed
		this.speed = 0;
		this.yaw = 0;
		this.omega = 0;
		this.gripPos = new Vector3();
		this.gripQ = new Quaternion();
		this.fly = null;
		this.camPos = new Vector3();

	}

	// the grip frame on the rocket in world space: origin on the axis, +Y up the axis, +Z from him toward the axis. He
	// sits on the rocket's -x side, a quarter of the way up its length, so the frame turns with the rocket's own transform.
	gripFrame( rocket, outPos, outQ ) {

		const q = _q.set( rocket.q[ 0 ], rocket.q[ 1 ], rocket.q[ 2 ], rocket.q[ 3 ] ).normalize();
		const axis = _a.set( 0, 0, 1 ).applyQuaternion( q );
		const toward = _b.set( 1, 0, 0 ).applyQuaternion( q );
		const h = rocket.grip ?? Math.min( 0.24 * rocket.length, 0.6 );
		_c.set( rocket.pos[ 0 ] + axis.x * h, rocket.pos[ 1 ] + axis.y * h, rocket.pos[ 2 ] + axis.z * h );
		toWorld( [ _c.x, _c.y, _c.z ], outPos );
		const Y = new Vector3( axis.x, axis.z, - axis.y ), Z = new Vector3( toward.x, toward.z, - toward.y );
		const X = new Vector3().crossVectors( Y, Z ).normalize();
		Z.crossVectors( X, Y ).normalize();
		outQ.setFromRotationMatrix( _m.makeBasis( X, Y, Z ) );

	}

	terrain( x, z ) {

		const td = this.field.terrainData;
		return td && td.heightAt ? td.heightAt( x, z ) : 0;

	}

	update( state, dt ) {

		const mk = this.monkey;
		if ( ! state ) { mk.root.visible = false; if ( mk.helmetObj ) mk.helmetObj.visible = false; if ( mk.pack ) mk.pack.visible = false; harness.worn = harness.valid = false; this.last = null; return; }
		dt = Math.min( dt, 0.1 );
		const cam = this.field.camera;
		const world = toWorld( state.pos, new Vector3() );
		const gy = this.terrain( world.x, world.z );
		this.rig( state );
		const aloft = state.pose === 'grip' || state.pose === 'steer' || state.pose === 'celebrate' || state.pose === 'climb';
		const far = cam && cam.position.distanceTo( world ) > ( aloft ? 4000 : FAR ); // a rider is drawn at any range the rocket is
		if ( far ) { mk.root.visible = false; mk.model.hold(); mk._updateHelmet( 0 ); this.parkHelmet( state ); if ( mk.pack ) mk.pack.visible = false; harness.worn = harness.valid = false; this.last = null; return; }
		mk.root.visible = true;

		const pose = state.pose;
		const riding = pose === 'climb' || pose === 'grip';
		const flying = state.release >= 0 && state.t >= state.release && ( pose === 'steer' || pose === 'celebrate' );
		mk.surfaceY = null;
		mk.surfaceAt = null;
		mk.tailGround = gy;
		if ( riding && state.rocket ) this.ride( state, dt, world, gy );
		else if ( flying ) this.flight( state, dt, world, gy );
		else this.ground( state, dt, world, gy );
		this.solids( state, gy );
		this.ease( state, dt );
		this.wear( state );
		mk.step( dt, { look: this.looking } );
		this.shareHarness( state );
		this.eye( state );

	}

	// out of range he is not drawn and his bones are frozen: a helmet that travels with him (on his head, in his hands, in
	// transit) is hidden with him instead of hanging in the air where he last was; one set down on the ground stays drawn
	parkHelmet( state ) {

		const H = this.monkey.helmetObj, h = state.helmet;
		if ( H && ! ( h && h.from === 'ground' && h.to === 'ground' ) ) H.visible = false;

	}

	// the parachute pack: on his back from the moment he sets out to ride, closed until the canopy opens ( the same 1.5 s after
	// release the canopy is drawn on ), open from then on. The tail is carried in its arc on the ground, on the rocket and
	// under the canopy, and goes slack in the tumble.
	wear( state ) {

		const mk = this.monkey;
		const rel = state.release >= 0 && state.t >= state.release ? state.t - state.release : -1;
		mk.packOn = !! state.ride;
		mk.packOpen = rel >= CANOPY_DELAY ? MathUtils.clamp( ( rel - CANOPY_DELAY ) / 0.45, 0, 1 ) : 0;
		const F = this.fly, ph = this.mode === 'fly' && F ? F.phase : '';
		mk.tailStiff = ph === 'release' || ph === 'tumble' ? 0.15 : ph === 'hang' ? 0.4 : ph === 'land' ? 0.6 : 1;

	}

	// where the riser links and the pack's mouth are, relative to the tracked point ( z-up ), for the draw list
	shareHarness( state ) {

		const mk = this.monkey, P = mk.pack, h = harness;
		h.worn = !! P && P.visible;
		h.valid = h.worn && P.risersOn;
		h.open = mk.packOpen;
		if ( ! h.worn || ! state.pos ) return;
		const o = state.pos;
		const app = ( v, out ) => { out[ 0 ] = v.x - o[ 0 ]; out[ 1 ] = - v.z - o[ 1 ]; out[ 2 ] = v.y - o[ 2 ]; };
		app( P.tops[ 0 ], h.left ); app( P.tops[ 1 ], h.right ); app( P.packTop, h.mouth );
		h.stamp ++;

	}

	// no jump of place: the instant he takes hold of a trunk or an eave, or lets go, the pop closes over about 0.2 s
	ease( state, dt ) {

		const mk = this.monkey, p = mk.root.position;
		const key = this.mode === 'ground' ? ( state.pose === 'cling' || state.pose === 'hang' ? state.pose : 'other' ) : 'x';
		if ( ! this.snap ) { this.snap = new Vector3(); this.seen = new Vector3(); }
		if ( key !== this.snapKey && this.snapKey !== undefined && this.snapKey !== 'x' && key !== 'x' ) {

			const d = _a.copy( this.seen ).sub( p );
			if ( d.length() < 3 ) this.snap.copy( d );

		}

		this.snapKey = key;
		this.snap.multiplyScalar( Math.exp( - dt * 16 ) );
		p.add( this.snap );
		this.seen.copy( p );

	}

	// the eye frame for the first-person camera, z-up: written into the sink the pet gave the state ( one frame late )
	eye( state ) {

		const sink = state.eyeSink, mk = this.monkey;
		if ( ! sink ) return;
		if ( ! this._ev ) this._ev = { head: new Vector3(), forward: new Vector3(), up: new Vector3() };
		const e = this._ev;
		if ( ! mk.eyeView( e ) ) return;
		sink.head = [ e.head.x, - e.head.z, e.head.y ];
		sink.forward = [ e.forward.x, - e.forward.z, e.forward.y ];
		sink.up = [ e.up.x, - e.up.z, e.up.y ];
		sink.stamp = ( sink.stamp || 0 ) + 1;

	}

	// the helmet rig: where the one helmet is, or which way it is traveling
	rig( state ) {

		const h = state.helmet;
		if ( ! h ) return;
		const sp = h.spot || [ 0, 0, 0 ];
		const g = new Vector3( sp[ 0 ], 0, - sp[ 1 ] );
		g.y = this.terrain( g.x, g.z ) + ( sp[ 2 ] || 0 );
		this.monkey.setHelmetRig( { from: h.from, to: h.to, u: h.u, ground: g, yaw: yawOf( h.yaw || 0 ) } );

	}

	// what the tail keeps out of: the pad, the rocket while he rides, a trunk while he clings, and the ground he stands on
	solids( state, gy ) {

		const mk = this.monkey, S = [];
		const P = state.pad;
		if ( P && P.pos ) {

			const s = P.stand || 1, px = P.pos[ 0 ], py = P.pos[ 1 ], z0 = gy;
			const w = ( x, y, z ) => [ x, z0 + z, - y ];
			S.push( { t: 'cyl', x: px, z: - py, y0: z0 + 0.248 * s, y1: z0 + 0.261 * s, R: 0.15 * s } );
			for ( let j = 0; j < 3; j ++ ) {

				const a = Math.PI * 2 * j / 3 + 0.21;
				S.push( { t: 'cap', a: w( px, py, 0.215 * s ), b: w( px + Math.cos( a ) * 0.37 * s, py + Math.sin( a ) * 0.37 * s, 0.03 * s ), r: 0.016 * s } );

			}

			S.push( { t: 'cap', a: w( px, py, 0.07 * s ), b: w( px, py, 0.26 * s ), r: 0.041 * s } );

		}

		const R = state.rocket;
		if ( R && R.length ) {

			const q = _q.set( R.q[ 0 ], R.q[ 1 ], R.q[ 2 ], R.q[ 3 ] ).normalize();
			const ax = _a.set( 0, 0, 1 ).applyQuaternion( q );
			S.push( { t: 'cap', a: [ R.pos[ 0 ], R.pos[ 2 ], - R.pos[ 1 ] ], b: [ R.pos[ 0 ] + ax.x * R.length, R.pos[ 2 ] + ax.z * R.length, - ( R.pos[ 1 ] + ax.y * R.length ) ], r: Math.max( 0.012, R.radius || 0.018 ) } );

		}

		if ( state.cling ) {

			const c = state.cling, y = mk.root.position.y;
			S.push( { t: 'cap', a: [ c.x, y - 1, - c.y ], b: [ c.x, y + 4, - c.y ], r: c.r } );

		}

		// everything solid within reach of the tail ( walls, posts, pillars, trunks ): the tail keeps out of all of it
		if ( state.near ) for ( const n of state.near ) {

			const y0 = gy + n.z0, y1 = gy + n.top;
			if ( n.x0 !== undefined ) S.push( { t: 'box', lo: [ n.x0, y0, - n.y1 ], hi: [ n.x1, y1, - n.y0 ] } );
			else S.push( { t: 'cap', a: [ n.x, y0, - n.y ], b: [ n.x, y1, - n.y ], r: n.r } );

		}

		mk.tailSolids = S;
		if ( state.elev && this.mode === 'ground' ) mk.tailGround = mk.root.position.y;

	}

	// ------------------------------------------------------------------ on the ground

	ground( state, dt, world, gy ) {

		const mk = this.monkey, pose = state.pose;
		if ( this.mode !== 'ground' ) { this.mode = 'ground'; this.fly = null; mk.gripping = false; mk.airborne = false; mk.letGo(); mk.root.quaternion.identity(); this.cl = null; }
		if ( pose === 'cling' && state.cling ) { this.cling( state, dt, world, gy ); return; }
		if ( this.cl ) { this.cl = null; mk.gripping = false; mk.letGo(); mk.root.quaternion.identity(); }
		// ground speed from where he actually moved, so the stride matches the step he takes
		let v = 0;
		if ( state.speed > 0.05 && this.last === null ) this.speed = state.speed;
		if ( this.last && dt > 0 ) {

			const dx = world.x - this.last.x, dz = world.z - this.last.z, d = Math.hypot( dx, dz );
			v = d / dt;
			if ( d > 2.5 ) v = 0; // a jump of place, not a step
			else v = this.speed + ( v - this.speed ) * Math.min( 1, dt * 10 );

		}

		this.speed = v;
		this.last = this.last || new Vector3();
		this.last.set( world.x, 0, world.z );
		const yaw = yawOf( state.heading ?? 0 );
		const dyaw = MathUtils.euclideanModulo( yaw - this.yaw + Math.PI, Math.PI * 2 ) - Math.PI;
		this.omega += ( dyaw / Math.max( dt, 1e-3 ) - this.omega ) * Math.min( 1, dt * 12 );
		this.yaw = yaw;
		mk.heading = yaw;

		const walkPose = pose === 'walk' || pose === 'amble' || pose === 'gallop';
		const moving = walkPose && v > 0.05;
		// z is the height he stands at: on the ground it is a hop above the terrain, on a roof or a crown it is the surface
		mk.root.position.set( world.x, gy + Math.max( 0, state.pos[ 2 ] ), world.z );
		mk.root.quaternion.setFromAxisAngle( UP, yaw );
		if ( this.pitchR ) {

			// the nose-down attitude of the descent eases out over about 0.15 s instead of snapping level at touchdown
			this.pitchR *= Math.exp( - dt * 14 );
			if ( Math.abs( this.pitchR ) < 0.004 ) this.pitchR = 0;
			else mk.root.quaternion.multiply( _q.setFromAxisAngle( _b.set( 1, 0, 0 ), - this.pitchR ) );

		}

		const clampH = ( h ) => MathUtils.clamp( h, mk.root.position.y - 0.3, mk.root.position.y + 0.25 );
		if ( state.floorAt && pose !== 'hang' ) {

			// every paw reads the highest walkable surface under it: treads, slabs, roofs, crowns, else the terrain
			mk.surfaceAt = ( wx, wz ) => { const f = state.floorAt( wx, - wz ); return clampH( f.on === 'ground' ? this.terrain( wx, wz ) : gy + f.z ); };

		} else if ( state.elev ) mk.surfaceY = mk.root.position.y;
		this.looking = false;
		if ( pose === 'leap' ) { this.leap( state, dt ); return; }
		if ( this.leaping ) this.endLeap();
		if ( pose === 'roll' ) {

			mk.airborne = false;
			mk.lean( dt, 0, 0 );
			if ( pose !== this.pose ) { this.pose = pose; mk.playOnce( 'land-roll', { fade: 0.12, speed: Math.max( 1, mk.clipSeconds( 'land-roll' ) / 0.9 ) } ); }
			mk.lookAt( null );
			mk.stance = 0;
			return;

		}

		// crouch-load before a leap, and the absorb after a landing: the root dips and the planted feet stay where they are
		let dip = 0;
		if ( state.load > 0 ) dip = 0.075 * ease( state.load );
		else if ( state.landT !== undefined && state.landT < 0.16 && state.impact > 1.0 ) dip = Math.min( 0.035, 0.007 * state.impact ) * Math.sin( Math.PI * MathUtils.clamp( state.landT / 0.16, 0, 1 ) );
		mk.root.position.y -= dip;
		if ( state.load > 0 ) { _q.setFromAxisAngle( _b.set( 1, 0, 0 ), 0.18 * ease( state.load ) ); mk.root.quaternion.multiply( _q ); }

		mk.airborne = pose === 'hang';
		if ( moving ) {

			mk.locomote( v, dt );
			const sx = Math.sin( yaw ) * 0.15, sz = Math.cos( yaw ) * 0.15;
			const slope = this.slopeOf( state, world, yaw, gy )
				?? MathUtils.clamp( Math.atan2( this.terrain( world.x + sx, world.z + sz ) - this.terrain( world.x - sx, world.z - sz ), 0.3 ), - 0.5, 0.5 );
			mk.lean( dt, MathUtils.clamp( 0.4 * Math.atan( v * this.omega / 9.81 ), - 0.2, 0.2 ), slope, this.rollOf( state, world, yaw ) );

		} else {

			mk.lean( dt, 0, this.slopeOf( state, world, yaw, gy ) ?? 0, this.rollOf( state, world, yaw ) );
			if ( pose !== this.pose || mk._loco.on ) this.enter( pose );
			if ( pose === 'flinch' ) this.keepOnce( 'startle' );
			this.looking = pose === 'look' || pose === 'hop';

		}

		const gz = this.noseW || ( this.noseW = new Vector3() );
		if ( state.gaze && ( state.player || ( ! walkPose && ( pose === 'idle' || pose === 'sit' || pose === 'look' || pose === 'groom' ) ) ) ) { mk.lookAt( toWorld( state.gaze, gz ) ); this.looking = true; }
		else if ( this.looking && state.nose ) mk.lookAt( toWorld( state.nose, gz ) );
		else mk.lookAt( null );
		if ( moving ) this.pose = pose;
		// at rest the front paws go to the ground: on four paws when idle, beside him when he sits or sits up to look
		const seat = pose === 'sit' || pose === 'look';
		mk.stance = ! moving && ( pose === 'idle' || seat ) ? 1 : 0;
		mk.stanceKind = seat ? 'sit' : 'stand';

	}

	// the body rolls with the surface across his flanks: one probe a paw's width either side, so a tilted panel or a cambered
	// roof tips him to match, and the body is lifted until the highest of the four paw probes is under him ( nothing sinks in )
	rollOf( state, world, yaw ) {

		const mk = this.monkey;
		if ( ! mk.surfaceAt ) return 0;
		const lx = Math.cos( yaw ) * 0.09, lz = - Math.sin( yaw ) * 0.09, fx = Math.sin( yaw ) * 0.16, fz = Math.cos( yaw ) * 0.16;
		const hL = mk.surfaceAt( world.x + lx, world.z + lz ), hR = mk.surfaceAt( world.x - lx, world.z - lz );
		const hF = mk.surfaceAt( world.x + fx, world.z + fz ), hB = mk.surfaceAt( world.x - fx, world.z - fz );
		const top = Math.max( hL, hR, hF, hB ), mid = ( hL + hR + hF + hB ) / 4;
		mk.root.position.y += MathUtils.clamp( top - mid, 0, 0.14 ) * 0.9;
		return MathUtils.clamp( Math.atan2( hL - hR, 0.18 ), - 0.5, 0.5 );

	}

	// the body pitches with the surface under his front and back paws ( stairs, roofs ), else null for the terrain's own slope
	slopeOf( state, world, yaw ) {

		const mk = this.monkey;
		if ( state.slope !== undefined && ! state.floorAt ) return MathUtils.clamp( state.slope, - 0.5, 0.5 );
		if ( ! mk.surfaceAt ) return null;
		const sx = Math.sin( yaw ) * 0.16, sz = Math.cos( yaw ) * 0.16;
		return MathUtils.clamp( Math.atan2( mk.surfaceAt( world.x + sx, world.z + sz ) - mk.surfaceAt( world.x - sx, world.z - sz ), 0.32 ), - 0.5, 0.5 );

	}

	// A leap: pitch follows the velocity vector; takeoff stretches the body along the launch, then the legs tuck and the
	// arms reach ahead toward the landing; the tail trails as a counterweight ( it is a hanging chain ).
	leap( state, dt ) {

		const mk = this.monkey;
		mk.airborne = true; mk.stance = 0; mk.lookAt( null );
		mk.lean( dt, 0, 0 );
		if ( ! this.leaping ) {

			this.leaping = true; this.pose = 'leap';
			// a jump out of a walk or a run keeps the gait layers playing straight through the air ( the gait clips already carry
			// a flight phase ): nothing is swapped out, so the landing needs no swap back and the stride resumes where it was.
			// Only a jump from a standstill plays the stand-still take-off clip.
			this.runLeap = mk._loco.on && this.speed > 0.6;
			this.pitchS = MathUtils.clamp( state.pitch || 0, - 1.1, 1.1 ) * 0.5;
			if ( ! this.runLeap ) mk.play( 'jump-off', { fade: 0.14, speed: 1.2 } );

		}

		const pk = this.runLeap ? 0.4 : 1;
		this.pitchS += ( MathUtils.clamp( state.pitch || 0, - 1.2, 1.2 ) * pk - this.pitchS ) * Math.min( 1, dt * 9 );
		this.pitchR = this.pitchS;
		_q.setFromAxisAngle( _b.set( 1, 0, 0 ), - this.pitchS );
		mk.root.quaternion.multiply( _q );
		if ( this.runLeap ) {

			// in the air the stride holds where it left the ground: no running legs mid-air, and the landing picks the stride
			// straight back up from the same foot
			mk.locomote( Math.max( 0.3, this.speed ), 0 );
			return;

		}

		const t = state.airT || 0, down = MathUtils.clamp( - ( state.vz || 0 ) / 3, 0, 1 );
		const takeoff = t < 0.12, rising = ( state.vz || 0 ) > 0.3;
		// limb targets in the root's frame ( x to his left, y up, z forward )
		let hand, foot, w;
		if ( takeoff ) { hand = [ 0.075, 0.16, 0.34 ]; foot = [ 0.06, - 0.01, - 0.2 ]; w = 0.8; } else if ( rising ) { hand = [ 0.07, 0.12, 0.3 ]; foot = [ 0.07, 0.1, 0.0 ]; w = 0.7; } else { hand = [ 0.07, 0.1 - 0.12 * down, 0.4 ]; foot = [ 0.06, 0.04, - 0.1 ]; w = 0.75; }
		// the targets glide from one phase to the next instead of snapping with the vertical speed, so the arms reach down
		// toward the ground in one smooth motion and are already easing out when his paws touch
		const L = this._legS || ( this._legS = { hand: hand.slice(), foot: foot.slice(), w } );
		const k = 1 - Math.exp( - dt * 10 );
		for ( let i = 0; i < 3; i ++ ) { L.hand[ i ] += ( hand[ i ] - L.hand[ i ] ) * k; L.foot[ i ] += ( foot[ i ] - L.foot[ i ] ) * k; }
		L.w += ( w - L.w ) * k;
		mk.root.updateMatrixWorld( true );
		const put = ( key, v ) => mk.reach( key, mk.root.localToWorld( new Vector3( v[ 0 ], v[ 1 ], v[ 2 ] ) ), { goal: L.w, rate: 9 } );
		put( 'handL', L.hand ); put( 'handR', [ - L.hand[ 0 ], L.hand[ 1 ], L.hand[ 2 ] ] );
		put( 'footL', L.foot ); put( 'footR', [ - L.foot[ 0 ], L.foot[ 1 ], L.foot[ 2 ] ] );

	}

	endLeap() {

		const mk = this.monkey;
		this.leaping = false; this.pitchS = undefined; this._legS = null;
		const run = this.runLeap; this.runLeap = false;
		if ( ! run ) {

			for ( const k of [ 'handL', 'handR' ] ) mk.letGo( k, 4 );
			for ( const k of [ 'footL', 'footR' ] ) mk.letGo( k, 6 );

		}
		mk.airborne = false;
		// a run-leap never left the gait layers: nothing to put back. A standing hop returns to the idle clip.
		this.pose = null;
		if ( ! run ) this.last = null;

	}

	// clinging to a trunk: his chest on the bark, hands and feet on it, the pairs reaching in turn as he climbs
	cling( state, dt, world, gy ) {

		const mk = this.monkey, c = state.cling;
		if ( ! this.cl ) {

			this.cl = { phase: 0, q: new Quaternion() };
			mk.gripping = true; mk.airborne = false; mk.stance = 0; mk.lean( 1, 0, 0 );
			mk.play( 'grip-ride', { fade: 0.2 } );

		}

		const K = this.cl;
		this.looking = false;
		mk.lookAt( null );
		K.phase += ( c.v || 0 ) * dt * 1.6;
		const R = Math.max( 0.03, c.r || 0.1 );
		const ax = toWorld( [ c.x, c.y, 0 ], _c );
		const ty = gy + state.pos[ 2 ] + 0.3;
		const dx = ax.x - world.x, dz = ax.z - world.z, d = Math.hypot( dx, dz ) || 1;
		const X = new Vector3(), Y = new Vector3( 0, 1, 0 ), Z = new Vector3( dx / d, 0, dz / d );
		X.crossVectors( Y, Z ).normalize();
		K.q.setFromRotationMatrix( _m.makeBasis( X, Y, Z ) );
		const gp = new Vector3(), gq = new Quaternion();
		mk.gripRoot( { position: _a.set( ax.x, ty, ax.z ), quaternion: K.q }, R, gp, gq );
		mk.root.position.copy( gp );
		mk.root.quaternion.copy( gq );
		this.yaw = Math.atan2( Z.x, Z.z );
		mk.gripLimbs( R, 1, K.phase, Math.min( 0.06, Math.abs( c.v || 0 ) * 0.12 ) );
		this.last = null;
		this.pose = 'cling';

	}

	enter( pose ) {

		const mk = this.monkey;
		this.pose = pose;
		const clip = CLIP[ pose ];
		if ( pose === 'flinch' ) mk.playOnce( 'startle', { fade: 0.08 } );
		else if ( pose === 'celebrate' ) mk.play( 'cheer', { fade: 0.25 } );
		else if ( clip ) mk.play( clip, { fade: pose === 'sit' ? 1.0 : 0.35 } );
		else mk.play( 'idle', { fade: 0.35 } );

	}

	// a one-shot that has run its length holds its last frame; let the idle take over so he does not freeze
	keepOnce( name ) {

		const mk = this.monkey, l = mk.model.layers.find( ( x ) => x.clip.name === name && x.target === 1 );
		if ( l && l.ended ) mk.play( 'idle', { fade: 0.35 } );

	}

	// ------------------------------------------------------------------ on the rocket

	ride( state, dt, world, gy ) {

		const mk = this.monkey;
		if ( this.mode !== 'ride' ) {

			this.mode = 'ride'; this.fly = null; this.pose = null;
			mk.gripping = true; mk.airborne = false; mk.lookAt( null ); mk.stance = 0; this.cl = null;
			mk.lean( 1, 0, 0 );
			this.climbStart = null; this.prevP = null;

		}

		this.looking = false;
		const R = Math.max( 0.012, state.rocket.radius || 0.018 );
		this.gripFrame( state.rocket, this.gripPos, this.gripQ );
		const gp = new Vector3(), gq = new Quaternion();
		mk.gripRoot( { position: this.gripPos, quaternion: this.gripQ }, R, gp, gq );
		const p = MathUtils.clamp( state.climb ?? ( state.pose === 'grip' ? 1 : 0 ), 0, 1 );
		// climbing down when the climb runs backward: the walk off the plate then faces away from the rocket
		const down = this.prevP != null && p < this.prevP - 1e-6;
		if ( this.prevP == null || Math.abs( p - this.prevP ) > 1e-6 ) this.prevP = p;
		if ( ! this.climbStart ) {

			// the foot of the climb is the spot he sets out from on the ground, also when he starts at the top and comes down
			const cf = state.climbFrom ? toWorld( state.climbFrom, new Vector3() ) : null;
			this.climbStart = { pos: cf ? new Vector3( cf.x, gy, cf.z ) : new Vector3( world.x, gy, world.z ), q: new Quaternion().setFromAxisAngle( UP, yawOf( state.heading ?? 0 ) ) };

		}

		if ( p < 1 ) {

			// three beats: walk up and step onto the plate rim (A), stand and reach up the tube (B), then pull up it in four
			// strokes (C). In C the hands hold still on the tube while the body rises and reach up in turn while it holds, the
			// feet stepping up between the pulls; never a leap, never through the plate.
			const P = state.pad, st = P ? P.stand || 1 : 1;
			const rim = P ? toWorld( [ P.pos[ 0 ] + Math.cos( P.az ) * 0.115 * st, P.pos[ 1 ] + Math.sin( P.az ) * 0.115 * st, 0.261 * st ], _a ) : null;
			if ( rim ) rim.y += gy;
			const rimPos = rim ? rim.clone() : gp.clone();
			if ( ! this.rimQ ) this.rimQ = new Quaternion();
			if ( P ) this.rimQ.setFromAxisAngle( UP, yawOf( P.az + Math.PI ) ); else this.rimQ.copy( gq );
			const A = 0.2, B = 0.36, D = Math.max( 0, gp.y - rimPos.y ), N = 4;
			// the body's rise in C as a staircase: each stroke holds for its first half and pulls in its second
			const rise = ( u ) => { u = MathUtils.clamp( u, 0, 1 ) * N; const k = Math.min( N - 1, Math.floor( u ) ); return ( k + ease( ( u - k - 0.5 ) * 2 ) ) / N; };
			if ( p < A ) {

				const u = p / A, w = ease( u );
				mk.root.position.lerpVectors( this.climbStart.pos, rimPos, w );
				// on the ground until the last third, then one step up onto the plate
				mk.root.position.y = this.climbStart.pos.y + ( rimPos.y - this.climbStart.pos.y ) * ease( ( u - 0.62 ) / 0.3 ) + Math.sin( Math.PI * MathUtils.clamp( ( u - 0.62 ) / 0.3, 0, 1 ) ) * 0.04 * st;
				const off = down ? _q.copy( this.rimQ ).multiply( _q2.setFromAxisAngle( UP, Math.PI ) ) : this.climbStart.q;
				mk.root.quaternion.slerpQuaternions( off, this.rimQ, Math.min( 1, u * 1.6 ) );
				mk.play( 'walk', { fade: 0.2, speed: 1 } );
				mk.letGo( null, 6 );

			} else {

				const ub = MathUtils.clamp( ( p - A ) / ( B - A ), 0, 1 ), uc = MathUtils.clamp( ( p - B ) / ( 1 - B ), 0, 1 );
				// in to the tube on the plate, squared up to it, then up it
				_b.set( gp.x, rimPos.y, gp.z );
				mk.root.position.lerpVectors( rimPos, _b, ease( ub ) );
				mk.root.position.y = rimPos.y + D * rise( uc );
				mk.root.quaternion.slerpQuaternions( this.rimQ, gq, ease( ub ) );
				mk.play( p < B + 0.04 ? 'stand-tall' : 'grip-ride', { fade: 0.3 } );
				// where each paw holds, as a fraction of the climb ( 1 = the riding grip ); the hand lifted in stroke k is L, R, L, R
				const hand = ( first ) => { let a = first ? 0.45 : 0.3; for ( let k = first ? 0 : 1; k < N; k += 2 ) a += ( ( first ? [ 0.3, 0, 0.25 ] : [ 0, 0.4, 0, 0.3 ] )[ k ] || 0 ) * ease( uc * N * 2 - 2 * k ); return Math.min( 1, a ); };
				const r = rise( uc ), hL = hand( true ), hR = hand( false );
				const fL = rise( uc + 0.5 / N ), fR = rise( uc + 0.3 / N );
				const ramp = ( x, a, c ) => ease( ( x - a ) / ( c - a ) );
				const lift = ( a ) => MathUtils.clamp( D * ( a - r ), - 0.1, 0.22 );
				mk.gripLimbs( R, 1, 0, 0,
					{ handL: ramp( ub, 0.2, 0.75 ), handR: ramp( ub, 0.45, 1 ), footL: ramp( uc, 0.06, 0.18 ), footR: ramp( uc, 0.12, 0.24 ) },
					{ handL: lift( hL ), handR: lift( hR ), footL: lift( fL ), footR: lift( fR ) } );

			}

		} else {

			mk.root.position.copy( gp );
			mk.root.quaternion.copy( gq );
			mk.play( 'grip-ride', { fade: 0.25 } );
			mk.gripLimbs( R, 1 );

		}

		this.lastRoot = this.lastRoot || { pos: new Vector3(), q: new Quaternion() };
		this.lastRoot.pos.copy( mk.root.position );
		this.lastRoot.q.copy( mk.root.quaternion );
		this.last = null;

	}

	// ------------------------------------------------------------------ release, canopy, landing

	flight( state, dt, world, gy ) {

		const mk = this.monkey;
		let F = this.fly;
		if ( this.mode !== 'fly' ) {

			this.mode = 'fly';
			mk.gripping = false; mk.airborne = true; mk.letGo( null, 6 ); mk.lookAt( null ); mk.stance = 0;
			mk.lean( 1, 0, 0 );
			const from = this.lastRoot || { pos: world.clone(), q: new Quaternion() };
			F = this.fly = {
				q: from.q.clone(), spin: new Vector3( 4.2, 1.6, 2.6 ), phase: 'release', clip: '', yaw: this.yaw,
				// from the grip pose to the simulated body: a pop would show at the release, so the gap closes over 0.3 s
				gap: from.pos.clone().sub( world ), landT: -1, rollFrom: null, rollDur: 1, cheering: false, hangT: 0,
			};
			mk.playOnce( 'jump-off', { fade: 0.08 } );
			F.clip = 'jump-off';

		}

		this.looking = false;
		const rel = state.t - state.release;
		const alt = state.pos[ 2 ];
		F.gap.multiplyScalar( Math.exp( - dt * 6 ) );
		const pos = _a.set( world.x, gy + Math.max( 0, alt ), world.z );
		const home = state.home ? toWorld( state.home, _c ) : null;
		const landing = state.pose === 'celebrate' || alt < 0.32;

		if ( F.phase !== 'land' && landing && ( rel > CANOPY_DELAY || alt < 0.05 ) ) {

			F.phase = 'land';
			F.rollFrom = new Vector3( world.x, gy, world.z );
			mk.root.quaternion.setFromAxisAngle( UP, F.yaw );
			F.q.copy( mk.root.quaternion );
			mk.playOnce( 'land-roll', { fade: 0.08 } );
			F.rollDur = Math.max( 0.8, mk.clipSeconds( 'land-roll' ) );
			F.rollT = 0;

		}

		if ( F.phase === 'release' || F.phase === 'tumble' ) {

			if ( F.phase === 'release' && rel > RELEASE_TIME ) { F.phase = 'tumble'; mk.play( 'freefall-tumble', { fade: 0.2 } ); }
			if ( rel >= CANOPY_DELAY ) { F.phase = 'hang'; F.hangT = 0; F.tumbleQ = F.q.clone(); mk.play( 'canopy-hang', { fade: 0.3 } ); F.clip = 'canopy-hang'; }
			else {

				// ballistic, tumbling about changing axes
				const w = F.spin.length() * Math.min( 1, ( rel + 0.1 ) * 3 + 0.3 );
				_q.setFromAxisAngle( _b.copy( F.spin ).normalize(), w * dt );
				F.q.premultiply( _q );
				mk.root.quaternion.copy( F.q );
				mk.root.position.copy( pos ).add( _b.set( 0, - 0.18, 0 ).applyQuaternion( F.q ) ).add( F.gap );
				F.spin.applyAxisAngle( UP, 0.4 * dt );

			}

		}

		if ( F.phase === 'hang' ) {

			// swing upright under the handle, face where the canopy drifts, lean toward the pad
			F.hangT += dt;
			let far = 0;
			if ( home ) {

				const dx = home.x - pos.x, dz = home.z - pos.z;
				far = Math.hypot( dx, dz );
				if ( far > 0.5 ) F.yaw = Math.atan2( dx, dz );

			}

			const sway = 0.12 * Math.sin( mk.t * 1.7 );
			const upQ = new Quaternion().setFromAxisAngle( UP, F.yaw ).multiply( new Quaternion().setFromAxisAngle( _b.set( 1, 0, 0 ), sway ) );
			F.q.slerp( upQ, 1 - Math.exp( - dt * 4 ) );
			mk.root.quaternion.copy( F.q );
			mk.root.position.copy( pos ).add( F.gap );
			const steering = far > 1.2 && Math.sin( mk.t * 0.9 ) > 0 ? 'steer' : 'canopy-hang';
			if ( F.hangT > 0.6 && F.clip !== steering ) { mk.play( steering, { fade: 0.5 } ); F.clip = steering; }

		}

		if ( F.phase === 'land' ) {

			// touch down: forward roll along the heading, then up and cheering
			F.rollT += dt;
			const u = Math.min( 1, F.rollT / F.rollDur );
			const fwd = _b.set( Math.sin( F.yaw ), 0, Math.cos( F.yaw ) );
			mk.root.position.set( world.x, gy, world.z ).addScaledVector( fwd, 0.35 * ease( u ) );
			// feet on the ground: whatever height is left closes within a quarter second, he never floats
			mk.root.position.y = this.terrain( mk.root.position.x, mk.root.position.z ) + Math.max( 0, alt ) * Math.max( 0, 1 - F.rollT / 0.25 );
			mk.root.quaternion.setFromAxisAngle( UP, F.yaw );
			if ( u >= 1 && ! F.cheering ) { F.cheering = true; mk.play( 'cheer', { fade: 0.25 } ); }
			this.yaw = F.yaw;

		}

		this.last = null;
		this.lastRoot = null;
		this.pose = null;

	}

}

// twField: the field renderer ( surface.js's TwField ): scene, camera, terrainData, windVector. base: URL root of models/.
export async function createMonkey( twField, { base = './', furShells = 32 } = {} ) {

	const field = {
		scene: twField.scene, camera: twField.camera, windVector: twField.windVector, terrainData: twField.terrainData,
		groundAt: ( x, z ) => ( twField.terrainData && twField.terrainData.heightAt ? twField.terrainData.heightAt( x, z ) : 0 ),
	};
	const monkey = new Monkey( field );
	await monkey.load( { base, furShells } );
	const driver = new MonkeyDriver( field, monkey );
	return {
		monkey,
		update: ( state, dt ) => driver.update( state, dt ),
		get root() { return monkey.root; },
		get shells() { return monkey.fur ? monkey.fur.shells : 0; },
		setFur( on ) { monkey.fur.setEnabled( on ); },
		dispose: () => monkey.dispose(),
	};

}

export { HANG_Y };
