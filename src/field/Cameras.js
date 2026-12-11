import { Vector3, Quaternion, Matrix4, MathUtils, Box3 } from '../engine/math/index.js';

// The field's cameras, cycled with C (plain names in the pill: Ground tracking, Rocketcam, Chase):
//   ground   a tripod on the grass at a safe standoff, eye height 1.5 m. By default a camera operator: head and
//            eyes pursuit (critically damped, rate limited, with the target's motion fed forward), a wide shot at
//            liftoff, then the lens zooms (focal length, not dolly) to hold the rocket near a quarter of the frame
//            height down to a 600 mm equivalent limit. Lead room: aimed a little ahead of the rocket. Dragging
//            switches to free look; T (or the pill's Track button) tracks again with a smooth re-acquire.
//   onboard  the rocketcam: a wide action camera on the body tube near the nose, looking aft along the body.
//            Rigid (rolls with the rocket) and shaking with the motor while it burns.
//   chase    behind and above along the flight path, world-up, rocket low in frame, horizon ahead. The heading is
//            smoothed (apogee cannot flip it); dragging orbits and the view eases back behind afterwards.
// Switching blends from the current pose over 0.4 s. The Field calls update( dt ) each frame after the flight
// systems have placed the rocket.

// the ground camera's lens: 24 to 600 mm, full frame equivalent, as a vertical field of view in degrees
const LENS_WIDE = 2 * Math.atan( 12 / 24 ) * 180 / Math.PI, LENS_TELE = 2 * Math.atan( 12 / 600 ) * 180 / Math.PI;
const NAMES = [ 'ground', 'onboard', 'chase' ];
export const CAMERA_LABELS = { ground: 'Ground tracking', onboard: 'Rocketcam', chase: 'Chase' };
const _m = new Matrix4(), _up = new Vector3( 0, 1, 0 );
const _box = new Box3();
const _v1 = new Vector3(), _v2 = new Vector3(), _v3 = new Vector3();
const clamp = MathUtils.clamp;
const smooth = ( t ) => t * t * ( 3 - 2 * t );
const wrap = ( a ) => { a = ( a + Math.PI ) % ( Math.PI * 2 ); if ( a < 0 ) a += Math.PI * 2; return a - Math.PI; };
const DEG = Math.PI / 180;

// critically damped step of a value e (and its rate) toward 0
function damp0( s, k, smoothTime, dt ) {

	const w = 2 / Math.max( smoothTime, 1e-3 ), x = w * dt;
	const ex = 1 / ( 1 + x + 0.48 * x * x + 0.235 * x * x * x );
	const tmp = ( s[ k + 'v' ] + w * s[ k ] ) * dt;
	s[ k + 'v' ] = ( s[ k + 'v' ] - w * tmp ) * ex;
	s[ k ] = ( s[ k ] + tmp ) * ex;

}

export class Cameras {

	constructor( field ) {

		this.field = field;
		this.name = 'chase';
		this.autoTrack = true;
		// manual orbit offsets for the chase camera: chase.yaw / pitch (rad) offset from behind, chase.dist a distance scale
		this.chase = { yaw: 0, pitch: 0, dist: 1, target: new Vector3( 0, 1, 0 ), idle: 0 };
		this.ground = { yaw: 0, pitch: 0.2, fov: 40, pos: new Vector3( 3.4, 1.5, 3.6 ), tripod: false };
		this.onboard = { fov: 115 }; // horizontal degrees
		this.pose = { pos: new Vector3( 0, 1.7, 8 ), quat: new Quaternion(), fov: 55 };
		this.override = null; // { pos: Vector3, target: Vector3, fov } fixed pose for tests and cut scenes
		this.from = null;
		this.debris = false; // set by the field while the crash framing feeds the track
		this.cutPending = false; this._lastPose = null; this._ovSeen = null;
		this.blend = 1;
		this.blendTime = 0.4;
		this.rocketPos = new Vector3( 0, 1, 0 );
		this.rocketPosRaw = new Vector3( 0, 1, 0 );
		this.stepOff = new Vector3();
		this.stepEase = true; // absorb a step in the flight data (tests switch it off to assert the data itself is continuous)
		this._prevMid = new Vector3(); this._prevVel = new Vector3(); this._hasMid = false; this._dt = 1 / 60;
		this.simDt = 0; // flight seconds advanced since the last track() call (the Field sets it; 0 falls back to the last frame)
		this.rocketQuat = new Quaternion();
		this.rocketLength = 0.7;
		this.rocketVel = new Vector3();
		this.thrust = 0; // 0..1 motor thrust (drives the rocketcam vibration)
		this.focus = null; // a second point to keep in frame with the rocket ( the canopy ): { pos: Vector3, size }
		this.followed = new Vector3( 0, 1, 0 );
		this.drag = null;
		this.time = 0;
		this._g = { e: [ 0, 0 ], init: false, tcBoost: 0, yaw: 0, pitch: 0, lfov: Math.log( 40 ), ey: 0, eyv: 0, ep: 0, epv: 0, ez: 0, ezv: 0, ty: 0, tp: 0, ryv: 0, rpv: 0 };
		this._c = { init: false, yaw: 0, pitch: 0.2, off: new Vector3(), aim: new Vector3(), ao: new Vector3(), aimInit: false, hold: 0, ov: new Vector3(), av: new Vector3() };
		this._hidden = [];
		this._shk = 0;
		this._bind();

	}

	_bind() {

		const el = this.field.canvas;
		el.addEventListener( 'pointerdown', ( e ) => { this.drag = { x: e.clientX, y: e.clientY }; el.setPointerCapture && el.setPointerCapture( e.pointerId ); } );
		el.addEventListener( 'pointerup', () => { this.drag = null; this.chase.idle = 0; } );
		el.addEventListener( 'pointermove', ( e ) => {

			if ( ! this.drag ) return;
			this.look( ( e.clientX - this.drag.x ) * 0.005, ( e.clientY - this.drag.y ) * 0.005 );
			this.drag.x = e.clientX; this.drag.y = e.clientY;

		} );
		el.addEventListener( 'wheel', ( e ) => { e.preventDefault(); this.zoom( Math.exp( e.deltaY * 0.001 ) ); }, { passive: false } );
		window.addEventListener( 'keydown', ( e ) => {

			if ( e.target && /input|textarea|select/i.test( e.target.tagName ) ) return;
			if ( e.code === 'KeyC' ) this.field.cycleCamera();
			if ( e.code === 'KeyT' ) this.toggleAutoTrack();

		} );

	}

	setAutoTrack( on ) {

		if ( this.autoTrack === on ) return;
		this.autoTrack = on;
		this.cut();
		if ( on ) { this._g.tcBoost = 1.2; this._g.reacq = true; } // slow re-acquire from where the view is, easing to the operator's response
		this.field.emit( 'autotrack', this.autoTrack );

	}

	toggleAutoTrack() {

		this.setAutoTrack( ! this.autoTrack );

	}

	look( dyaw, dpitch ) {

		if ( this.name === 'chase' ) {

			this.chase.yaw -= dyaw; this.chase.pitch = clamp( this.chase.pitch + dpitch, - 1.2, 1.2 ); this.chase.idle = 0;

		} else if ( this.name === 'ground' ) {

			// free look continues from where the lens points now
			if ( this.autoTrack ) { this.ground.yaw = this._g.yaw; this.ground.pitch = this._g.pitch; this.ground.fov = Math.exp( this._g.lfov ); }
			this.ground.yaw -= dyaw * ( this.ground.fov / 50 ); this.ground.pitch = clamp( this.ground.pitch - dpitch * ( this.ground.fov / 50 ), - 1.2, 1.5 );
			this.setAutoTrack( false );

		}

	}

	zoom( k ) {

		if ( this.name === 'chase' ) this.chase.dist = clamp( this.chase.dist * k, 0.3, 30 );
		else if ( this.name === 'ground' ) {

			if ( this.autoTrack ) { this.ground.yaw = this._g.yaw; this.ground.pitch = this._g.pitch; this.ground.fov = Math.exp( this._g.lfov ); this.setAutoTrack( false ); }
			this.ground.fov = clamp( this.ground.fov * k, LENS_TELE, LENS_WIDE );

		}

	}

	set( name ) {

		if ( ! NAMES.includes( name ) || name === this.name ) return;
		this.from = { pos: this.pose.pos.clone(), quat: this.pose.quat.clone(), fov: this.pose.fov };
		this.blend = 0;
		this.cut();
		this.name = name;
		this._g.init = false; this._c.init = false; this._c.aimInit = false;
		this.field.emit( 'camera', name );

	}

	// a camera cut, teleport or time jump: the field drops the previous view's temporal history before the next render
	cut() {

		this.cutPending = true;

	}

	cycle() {

		this.set( NAMES[ ( NAMES.indexOf( this.name ) + 1 ) % NAMES.length ] );
		return this.name;

	}

	// the rocket's pose in the world (set by the Field every frame); velocity is optional
	track( position, quaternion, length, velocity = null ) {

		this.rocketPosRaw.copy( position );
		this.rocketQuat.copy( quaternion );
		this.rocketLength = length;
		if ( velocity ) this.rocketVel.copy( velocity ); else this.rocketVel.set( 0, 0, 0 );
		// the tracking cameras follow a pose that is continuous: a step in the flight data (the ejection frame, the
		// landing tip-over) is taken up in an offset that eases out, instead of jerking the view
		const mid = _v1.set( 0, 1, 0 ).applyQuaternion( this.rocketQuat ).multiplyScalar( length * 0.5 ).add( this.rocketPosRaw );
		if ( this._hasMid && this.stepEase ) {

			// where the pose should be after the flight time actually advanced this frame, on the mean velocity of the step
			const sdt = this.simDt > 0 ? this.simDt : this._dt;
			const pred = _v2.copy( this._prevMid ).addScaledVector( _v3.copy( this._prevVel ).add( this.rocketVel ), 0.5 * sdt );
			const err = _v3.copy( pred ).sub( mid );
			if ( err.length() > 0.1 + 0.2 * length ) this.stepOff.add( err );

		}

		this._prevMid.copy( mid ); this._prevVel.copy( this.rocketVel ); this._hasMid = true;
		this.rocketPos.copy( position ).add( this.stepOff );

	}

	// the tripod for a flight: a safe standoff (15 to 30 m, scaled with the rocket), eye height 1.5 m, on the controller side
	deployTripod() {

		const f = this.field, L = this.rocketLength;
		const c = f.pad && f.pad.controllerPosition ? f.pad.controllerPosition() : new Vector3( 3, 0, 3 );
		let ax = c.x, az = c.z;
		const n = Math.hypot( ax, az );
		if ( n < 0.5 ) { ax = 0.6; az = 0.8; } else { ax /= n; az /= n; }
		const stand = clamp( 14 + L * 10, 15, 30 );
		const x = ax * stand, z = az * stand;
		const y = f.terrainData ? f.terrainData.heightAt( x, z ) + 1.5 : 1.5;
		this.ground.pos.set( x, y, z );
		this.ground.tripod = true;
		this._g.init = false;
		this.cut();
		this.setAutoTrack( true );
		if ( this.name === 'ground' ) { this.from = { pos: this.pose.pos.clone(), quat: this.pose.quat.clone(), fov: this.pose.fov }; this.blend = 0; }

	}

	_mid( out ) {

		const axis = new Vector3( 0, 1, 0 ).applyQuaternion( this.rocketQuat );
		return out.copy( this.rocketPos ).addScaledVector( axis, this.rocketLength * 0.5 );

	}

	// ---------------------------------------------------------------- ground
	_ground( out, dt ) {

		const g = this.ground, S = this._g, L = this.rocketLength;
		const cam = this.field.camera;
		const aspect = cam.aspect || 16 / 9;
		out.pos.copy( g.pos );
		if ( ! this.autoTrack ) {

			const cp = Math.cos( g.pitch );
			const dir = new Vector3( - Math.sin( g.yaw ) * cp, Math.sin( g.pitch ), - Math.cos( g.yaw ) * cp );
			_m.lookAt( g.pos, g.pos.clone().add( dir ), _up );
			out.quat.setFromRotationMatrix( _m );
			out.fov = g.fov;
			S.init = false;
			return;

		}

		// the thing to frame: the rocket, and its canopy once it hangs under one. Its centre is the middle of the box
		// around the tail, the nose and the canopy disc, and its size the box diagonal.
		const nose = this.rocketPos.clone().addScaledVector( new Vector3( 0, 1, 0 ).applyQuaternion( this.rocketQuat ), L );
		const lo = this.rocketPos.clone().min( nose ), hi = this.rocketPos.clone().max( nose );
		if ( this.focus && ! this.debris ) { // the debris framing holds the debris, not a canopy

			const rr = this.focus.size * 0.5;
			lo.min( _v2.copy( this.focus.pos ).subScalar( rr ) ); hi.max( _v2.copy( this.focus.pos ).addScalar( rr ) );

		}

		const c = lo.clone().add( hi ).multiplyScalar( 0.5 );
		const extent = Math.max( L, lo.distanceTo( hi ) );
		const d = Math.max( 1, c.distanceTo( g.pos ) );
		const alt = Math.max( 0, this.rocketPos.y - ( this.field.pad ? this.field.pad.rodBase().y : 0 ) );
		// the subject fills about a quarter of the frame height (15 to 30% is the band)
		// (a crash: the debris box is held at 24%)
		const FR = this.debris ? 0.24 : 0.26;
		// lead room: aim a little ahead of the motion
		const lead = this.rocketVel.clone().multiplyScalar( 0.3 );
		const ll = lead.length(), cap = 2 * d * Math.tan( Math.exp( S.lfov === undefined ? Math.log( 40 ) : S.lfov ) * DEG / 2 ) * 0.2;
		if ( ll > cap ) lead.multiplyScalar( cap / ll );
		const aim = c.clone().add( lead );
		const dv = aim.clone().sub( g.pos );
		const ty = Math.atan2( - dv.x, - dv.z ), tp = Math.atan2( dv.y, Math.hypot( dv.x, dv.z ) );
		if ( ! S.init ) {

			S.init = true;
			// the very first acquisition after a cut keeps the current heading; the pursuit closes in smoothly
			const cur = new Vector3( 0, 0, - 1 ).applyQuaternion( this.pose.quat );
			const keep = false; // the 0.4 s pose blend carries the cut; the aim starts on the subject
			S.yaw = keep ? Math.atan2( - cur.x, - cur.z ) : S.reacq ? g.yaw : ty;
			S.pitch = keep ? Math.asin( clamp( cur.y, - 1, 1 ) ) : S.reacq ? g.pitch : tp;
			S.ey = wrap( S.yaw - ty ); S.ep = S.pitch - tp; S.eyv = 0; S.epv = 0;
			S.ty = ty; S.tp = tp;
			S.lfov = Math.log( clamp( g.fov, LENS_TELE, LENS_WIDE ) ); S.lfv = 0; S.lext = undefined; S.llag = undefined; S.fresh = true; S.ez = 0; S.ezv = 0;
			if ( this.blend >= 1 && ! S.reacq ) { S.ey = 0; S.ep = 0; }

		}

		// error dynamics around the target angle (target motion fed forward)
		S.ey = wrap( S.ey - wrap( ty - S.ty ) ); S.ep -= tp - S.tp; S.ty = ty; S.tp = tp;
		S.tcBoost = Math.max( 0, S.tcBoost - dt / 3 );
		const tc = 0.17 + S.tcBoost * 0.45; // smooth time 0.7 s on a re-acquire: settles in about 1.4 s
		damp0( S, 'ey', tc, dt ); damp0( S, 'ep', tc, dt );
		S.yaw = wrap( ty + S.ey ); S.pitch = clamp( tp + S.ep, - 1.2, 1.55 );
		// zoom like an operator on a 24 to 600 mm lens (full frame equivalent, vertical field): the subject's size is low passed
		// (0.3 s) so the target is steady, and the log of the field of view follows it on a critically damped spring with its
		// rate limited, so the zoom never pumps. The target is set for where the subject will be about a second from now.
		S.lext = S.lext === undefined ? Math.log( extent ) : S.lext + ( Math.log( extent ) - S.lext ) * ( 1 - Math.exp( - dt / ( this.debris ? 0.12 : 0.3 ) ) );
		const dAhead = Math.max( 1, _v3.copy( c ).addScaledVector( this.rocketVel, 0.8 ).distanceTo( g.pos ) );
		let want = 2 * Math.atan( Math.exp( S.lext ) / ( 2 * dAhead * FR ) ) / DEG;
		// the pursuit error must stay well inside the frame: widen as the subject nears the edge
		const lagDeg = Math.max( Math.abs( S.ep ), Math.abs( S.ey ) * Math.cos( S.pitch ) / Math.max( aspect, 1 ) * aspect ) / DEG;
		const lag5 = 8 * lagDeg;
		S.llag = S.llag === undefined ? lag5 : Math.max( lag5, S.llag + ( lag5 - S.llag ) * ( 1 - Math.exp( - dt / 0.5 ) ) ); // up at once, down slowly
		// at the pad and through the first metres the operator holds a wide shot, tightening as the rocket climbs away
		const padWide = this.rocketVel.y > - 0.5 && ! this.focus ? 30 * ( 1 - smooth( clamp( ( alt - 3 ) / 25, 0, 1 ) ) ) : 0;
		want = clamp( Math.max( want, S.llag, padWide ), LENS_TELE, LENS_WIDE );
		const lw = Math.log( want ), om = this.debris ? 5 : 3.2;
		// coming onto this camera, start from the framing it would have, not from where it was last left
		if ( S.fresh ) { S.fresh = false; if ( S.reacq ) S.lfov = Math.log( clamp( g.fov, LENS_TELE, LENS_WIDE ) ); else if ( this.blend >= 1 || ! this.from ) { S.lfov = lw; S.lfv = 0; } else S.lfov = Math.log( clamp( this.from.fov, LENS_TELE, LENS_WIDE ) ); }
		S.lfv = ( S.lfv || 0 ) + ( om * om * ( lw - S.lfov ) - 2 * om * ( S.lfv || 0 ) ) * dt;
		// the zoom rate is capped at 0.8 log units per second, and at 2.0 only while the crash framing holds the debris
		const lfMax = this.debris ? 2.0 : 0.8;
		S.lfv = clamp( S.lfv, - lfMax, lfMax );
		S.lfov = clamp( S.lfov + S.lfv * dt, Math.log( LENS_TELE ), Math.log( LENS_WIDE ) );
		S.reacq = false;
		out.fov = Math.exp( S.lfov );
		g.yaw = S.yaw; g.pitch = S.pitch; g.fov = out.fov; // a drag continues from the aim
		const cp = Math.cos( S.pitch );
		const dir = new Vector3( - Math.sin( S.yaw ) * cp, Math.sin( S.pitch ), - Math.cos( S.yaw ) * cp );
		_m.lookAt( g.pos, g.pos.clone().add( dir ), _up );
		out.quat.setFromRotationMatrix( _m );

	}

	// ---------------------------------------------------------------- rocketcam
	_onboard( out ) {

		const r = this.rocketRadius || 0.03, L = this.rocketLength;
		// on the body tube near the nose, standing off the tube by a short bracket, looking aft along the body
		const local = new Vector3( r + 0.075, L * 0.82, 0 );
		const t = this.time;
		// motor shake: a few sines between 8 and 20 Hz (rig resonance), under 0.3 degrees of look, only while the motor burns
		const want = this.thrust > 0.01 ? Math.min( 1, this.thrust / 20 ) * 0.9 + 0.1 : 0;
		this._shk = want >= this._shk ? want : this._shk + ( want - this._shk ) * ( 1 - Math.exp( - ( this._dt || 1 / 60 ) / 0.04 ) );
		if ( this._shk < 0.002 ) this._shk = 0;
		const shake = this._shk, W = 2 * Math.PI;
		const sx = shake * ( Math.sin( t * W * 9.1 ) * 0.0007 + Math.sin( t * W * 16.7 + 1.3 ) * 0.0004 );
		const sy = shake * ( Math.sin( t * W * 13.3 + 0.4 ) * 0.0007 + Math.sin( t * W * 11.4 ) * 0.0004 );
		local.x += sx; local.z += sy;
		const p = local.applyQuaternion( this.rocketQuat ).add( this.rocketPosRaw );
		// looking aft, tilted 12 degrees away from the body so the tube runs down one edge of the frame
		const tilt = 12 * DEG;
		const look = new Vector3( Math.sin( tilt ), - Math.cos( tilt ), 0 );
		look.x += shake * ( 0.002 * Math.sin( t * W * 12.2 ) + 0.001 * Math.sin( t * W * 18.3 + 1 ) ); look.z += shake * ( 0.002 * Math.sin( t * W * 8.7 + 2 ) + 0.001 * Math.sin( t * W * 15.1 ) );
		look.normalize().applyQuaternion( this.rocketQuat );
		// camera up: the rocket's +Z, so the airframe runs along the left edge and a fin stands at the bottom
		const upv = new Vector3( 0, 0, 1 ).applyQuaternion( this.rocketQuat );
		_m.lookAt( p, p.clone().add( look ), upv );
		out.pos.copy( p );
		out.quat.setFromRotationMatrix( _m );
		const aspect = this.field.camera.aspect || 16 / 9;
		out.fov = Math.min( 125, 2 * Math.atan( Math.tan( this.onboard.fov * DEG / 2 ) / aspect ) / DEG );

	}

	// ---------------------------------------------------------------- chase
	_chase( out, dt ) {

		const C = this._c, L = this.rocketLength;
		const vel = this.rocketVel;
		const mid = this._mid( new Vector3() );
		// under the canopy the frame holds the rocket and the canopy together (the centroid, and a distance that fits both)
		let spread = 0;
		if ( this.focus ) { spread = mid.distanceTo( this.focus.pos ); mid.lerp( this.focus.pos, 0.5 ); }
		const hs = Math.hypot( vel.x, vel.z ), sp = vel.length();
		const descending = !! this.focus && vel.y < 0;
		if ( ! C.init ) {

			C.init = true;
			if ( sp > 4 ) { C.yaw = Math.atan2( - vel.x, - vel.z ) + ( hs > 2 ? 0 : 0 ); C.pitch = clamp( Math.atan2( vel.y, hs ), - 0.6, 0.9 ); } else {

				// on the pad: look away from the controller, a little above the horizon
				const c = this.field.pad && this.field.pad.controllerPosition ? this.field.pad.controllerPosition() : new Vector3( 0, 0, 3 );
				C.yaw = Math.atan2( c.x, c.z ) + Math.PI + 0.0; C.pitch = 0.12;

			}

			// start the offset from the current camera so the first frames do not jump
			C.off.copy( this.pose.pos ).sub( mid );
			C.ready = false;

		}

		// target heading: the flight path, held where it is undefined (pad, apogee)
		if ( hs > 2.5 ) {

			const th = Math.atan2( - vel.x, - vel.z );
			// trust the heading only as the horizontal speed grows (a near-vertical climb has a noisy one), and cap the turn rate
			const conf = clamp( ( hs - 2.5 ) / 10, 0, 1 );
			const step = wrap( th - C.yaw ) * ( 1 - Math.exp( - dt / 0.8 ) ) * conf, cap = 0.6 * dt;
			C.yaw = wrap( C.yaw + clamp( step, - cap, cap ) );

		}

		let tp = 0.12;
		if ( sp > 4 ) tp = clamp( Math.atan2( vel.y, Math.max( hs, 0.5 ) ), - 0.5, 0.85 );
		if ( descending ) tp = 0.14;
		C.pitch += ( tp - C.pitch ) * ( 1 - Math.exp( - dt / 1.1 ) );
		this.chase.idle += dt;
		if ( ! this.drag && this.chase.idle > 0.6 ) {

			const k = 1 - Math.exp( - dt / 1.4 );
			this.chase.yaw *= 1 - k; this.chase.pitch *= 1 - k;

		}

		const yaw = C.yaw + this.chase.yaw, pitch = clamp( C.pitch + this.chase.pitch, - 0.9, 1.3 );
		const dist = Math.max( Math.max( 2.5, 4 * L ) * ( descending ? 1.5 : 1 ), this.focus ? ( spread + this.focus.size ) * 1.6 : 0 ) * this.chase.dist;
		const look = new Vector3( - Math.sin( yaw ) * Math.cos( pitch ), Math.sin( pitch ), - Math.cos( yaw ) * Math.cos( pitch ) );
		const right = new Vector3().crossVectors( look, _up ).normalize();
		// behind along the path, a touch above and to the side, so the camera stays out of the plume
		const off = look.clone().multiplyScalar( - dist ).addScaledVector( _up, dist * 0.14 ).addScaledVector( right, dist * 0.07 );
		// a first frame far from where the camera should sit (a stale pose from another place) starts there, not a sweep away from it
		if ( ! C.ready ) { C.ready = true; if ( off.distanceTo( C.off ) > 6 * dist ) C.off.copy( off ); }
		// the offset eases toward the wanted one (rigid follow in position, so no lag behind a fast rocket)
		const d = off.clone().sub( C.off );
		C.off.addScaledVector( d, 1 - Math.exp( - dt / 0.35 ) );
		const pos = mid.clone().add( C.off );
		const g = this.field.terrainData;
		if ( g ) {

			// a smooth floor (not a hard max), so the camera does not stop dead against the ground at touchdown
			const lo = g.heightAt( pos.x, pos.z ) + 0.5, dy = pos.y - lo;
			pos.y = lo + 0.5 * ( dy + Math.sqrt( dy * dy + 0.36 ) );

		}
		// aim above the rocket so it sits in the lower middle third (a smoothed offset from the rocket, so there is no lag behind it)
		const aimOff = _v1.copy( _up ).multiplyScalar( dist * 0.18 ).addScaledVector( look, dist * 0.1 );
		if ( C.aimInit ) C.ao.lerp( aimOff, 1 - Math.exp( - dt / 0.3 ) ); else { C.ao.copy( aimOff ); C.aimInit = true; }
		C.aim.copy( mid ).add( C.ao );
		_m.lookAt( pos, C.aim, _up );
		out.pos.copy( pos );
		out.quat.setFromRotationMatrix( _m );
		out.fov = 60;
		this.chase.target.copy( mid );

	}

	// a mesh the lens must never sit inside: the riding monkey and the canopy groups hide while within reach
	_keepClear( p ) {

		for ( const o of this._hidden ) o.visible = true;
		this._hidden.length = 0;
		if ( this.name !== 'onboard' ) return;
		const scene = this.field.scene;
		const near = this.field.camera.near;
		for ( const c of scene.children ) {

			const n = c.name || '';
			if ( ! ( n === 'CAMonkey' || n.startsWith( 'Canopy' ) || n === 'Chute' || n.startsWith( 'Monkey' ) ) || ! c.visible ) continue;
			_box.setFromObject( c );
			if ( _box.isEmpty() ) continue;
			_box.expandByScalar( 0.3 + near * 2 );
			if ( _box.containsPoint( p ) ) { c.visible = false; this._hidden.push( c ); }

		}

		const rig = this.field.monkeyRig;
		if ( rig && rig.group && rig.group.visible ) {

			_box.setFromObject( rig.group ).expandByScalar( 0.3 + near * 2 );
			if ( ! _box.isEmpty() && _box.containsPoint( p ) ) { rig.group.visible = false; this._hidden.push( rig.group ); }

		}

	}

	update( dt ) {

		const cam = this.field.camera;
		this.time += dt;
		this._dt = Math.max( dt, 1e-3 );
		this.stepOff.multiplyScalar( Math.exp( - dt / 0.3 ) );
		const tgt = { pos: new Vector3(), quat: new Quaternion(), fov: 55 };
		if ( this.override ) {

			const o = this.override;
			tgt.pos.copy( o.pos );
			_m.lookAt( o.pos, o.target, _up );
			tgt.quat.setFromRotationMatrix( _m );
			tgt.fov = o.fov || 55;
			this.blend = 1;

		} else if ( this.name === 'onboard' ) this._onboard( tgt );
		else if ( this.name === 'chase' ) this._chase( tgt, dt );
		else this._ground( tgt, dt );
		if ( this.blend < 1 ) this.blend = Math.min( 1, this.blend + dt / this.blendTime );
		if ( this.blend < 1 && this.from ) {

			const k = smooth( this.blend );
			this.pose.pos.lerpVectors( this.from.pos, tgt.pos, k );
			this.pose.quat.copy( this.from.quat ).slerp( tgt.quat, k );
			this.pose.fov = this.from.fov + ( tgt.fov - this.from.fov ) * k;
			const g = this.field.terrainData;
			if ( g && ! this.override ) this.pose.pos.y = Math.max( this.pose.pos.y, g.heightAt( this.pose.pos.x, this.pose.pos.z ) + 0.4 );

		} else {

			this.pose.pos.copy( tgt.pos ); this.pose.quat.copy( tgt.quat ); this.pose.fov = tgt.fov;

		}

		const wantNear = this.name === 'onboard' && ! this.override ? 0.03 : 0.1;
		const nearChanged = Math.abs( cam.near - wantNear ) > 1e-6;
		cam.position.copy( this.pose.pos );
		cam.quaternion.copy( this.pose.quat );
		if ( nearChanged ) cam.near = wantNear;
		if ( nearChanged || Math.abs( cam.fov - this.pose.fov ) > 1e-4 ) { cam.fov = this.pose.fov; cam.updateProjectionMatrix(); }
		this._keepClear( this.pose.pos );
		cam.updateMatrixWorld( true );
		// a jump the frame-to-frame motion vectors cannot describe (a fixed pose swapped, a teleport, a lens jump): a cut
		const lp = this._lastPose;
		if ( lp ) {

			const jump = lp.pos.distanceTo( cam.position ) > 20 + 3 * this.rocketVel.length() * this._dt;
			const turn = 2 * Math.acos( Math.min( 1, Math.abs( lp.quat.dot( cam.quaternion ) ) ) ) > 0.6;
			const lens = Math.max( lp.fov, cam.fov ) / Math.min( lp.fov, cam.fov ) > 1.8;
			if ( jump || turn || lens || ( this.override && this._ovSeen !== this.override ) ) this.cut();

		}
		this._ovSeen = this.override;
		if ( ! this._lastPose ) this._lastPose = { pos: new Vector3(), quat: new Quaternion(), fov: 55 };
		this._lastPose.pos.copy( cam.position ); this._lastPose.quat.copy( cam.quaternion ); this._lastPose.fov = cam.fov;

	}

}
