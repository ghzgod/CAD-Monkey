import { Vector3, Quaternion, Matrix4, MathUtils, Box3 } from '../engine/math/index.js';
import { Walker } from './Walker.js';

// The field's cameras, cycled with C (plain names in the pill: Ground, Rocketcam, Chase):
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
const NAMES = [ 'ground', 'onboard', 'chase', 'walk' ];
export const CAMERA_LABELS = { ground: 'Ground', onboard: 'Rocketcam', chase: 'Chase', walk: 'Walking' };
const _m = new Matrix4(), _up = new Vector3( 0, 1, 0 );
const _box = new Box3();
const _v1 = new Vector3(), _v2 = new Vector3(), _v3 = new Vector3();
const _q1 = new Quaternion(), _q2 = new Quaternion();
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
		this.walker = new Walker( field, this ); // the fourth camera: a person on foot ( Walker.js )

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

			const t = e.target;
			if ( t && t.tagName ) {

				const tag = t.tagName.toLowerCase();
				const typing = tag === 'textarea' || tag === 'select' || t.isContentEditable || ( tag === 'input' && /^(text|number|search|email|password|url|tel)?$/i.test( t.type || '' ) );
				if ( typing ) return;

			}
			if ( e.ctrlKey || e.metaKey || e.altKey ) return;
			if ( e.code === 'KeyC' ) this.field.cycleCamera();
			if ( e.code === 'KeyT' ) this.toggleAutoTrack();

		} );

	}

	setAutoTrack( on ) {

		if ( this.autoTrack === on ) return;
		this.autoTrack = on; this._glance = null;
		this.cut();
		if ( on ) { this._g.tcBoost = 1.2; this._g.reacq = true; } // slow re-acquire from where the view is, easing to the operator's response
		this.field.emit( 'autotrack', this.autoTrack );

	}

	toggleAutoTrack() {

		this.setAutoTrack( ! this.autoTrack );

	}

	// Launch pressed while she looks elsewhere in free look: the lens pans slowly onto the rocket from where it stands,
	// then follows it from that same spot so she can watch it go (any mouse move during the pan takes the view back at once)
	glanceAtRocket( dur = 1.6 ) {

		if ( this.name !== 'ground' || this.autoTrack ) return false;
		const g = this.ground, d = this._mid( new Vector3() ).sub( g.pos ); // the same aim point auto-track frames
		const y1 = Math.atan2( - d.x, - d.z ), p1 = Math.atan2( d.y, Math.hypot( d.x, d.z ) );
		const vf = g.fov * DEG, hf = 2 * Math.atan( Math.tan( vf / 2 ) * ( this.field.camera.aspect || 16 / 9 ) );
		if ( Math.abs( wrap( y1 - g.yaw ) ) * Math.cos( p1 ) < 0.3 * hf && Math.abs( p1 - g.pitch ) < 0.3 * vf ) return false; // already in view
		this._glance = { t: 0, dur, y0: g.yaw, p0: g.pitch, dy: wrap( y1 - g.yaw ), dp: p1 - g.pitch, f0: g.fov, df: Math.max( 0, 45 - g.fov ) }; // a long lens eases out while it pans, so the climb fits the frame
		return true;

	}

	look( dyaw, dpitch ) {

		if ( this.name === 'chase' ) {

			this.chase.yaw -= dyaw; this.chase.pitch = clamp( this.chase.pitch + dpitch, - 1.2, 1.2 ); this.chase.idle = 0;

		} else if ( this.name === 'walk' ) {

			this.walker.look( dyaw, dpitch );

		} else if ( this.name === 'ground' ) {

			this._userAt = this.time; this._glance = null;
			// free look continues from where the lens points now
			if ( this.autoTrack ) { this.ground.yaw = this._g.yaw; this.ground.pitch = this._g.pitch; this.ground.fov = Math.exp( this._g.lfov ); }
			this.ground.yaw -= dyaw * ( this.ground.fov / 50 ); this.ground.pitch = clamp( this.ground.pitch - dpitch * ( this.ground.fov / 50 ), - 1.2, 1.5 );
			this.setAutoTrack( false );

		}

	}

	zoom( k ) {

		if ( this.name === 'chase' ) this.chase.dist = clamp( this.chase.dist * k, 0.3, 30 );
		else if ( this.name === 'ground' ) {

			this._userAt = this.time; this._glance = null;
			if ( this.autoTrack ) { this.ground.yaw = this._g.yaw; this.ground.pitch = this._g.pitch; this.ground.fov = Math.exp( this._g.lfov ); this.setAutoTrack( false ); }
			this.ground.fov = clamp( this.ground.fov * k, LENS_TELE, LENS_WIDE );

		}

	}

	set( name ) {

		if ( ! NAMES.includes( name ) || name === this.name ) return;
		this.from = { pos: this.pose.pos.clone(), quat: this.pose.quat.clone(), fov: this.pose.fov };
		this.blend = 0;
		// the rocket-in-frame guard of the blend applies in full only when the pose being left already has the rocket in view; from a view
		// looking elsewhere (the walker) it comes in with the blend, so the first frame is the old pose and never a pop
		this._fromIn = true;
		if ( this.rocketPos ) {
			const dv = this._mid( _v1 ).sub( this.from.pos ), dl = dv.length();
			if ( dl > 0.5 ) { const fw = _v2.set( 0, 0, - 1 ).applyQuaternion( this.from.quat ); this._fromIn = Math.acos( clamp( fw.dot( dv.multiplyScalar( 1 / dl ) ), - 1, 1 ) ) <= 0.42 * this.from.fov * DEG; }
		}
		this.cut();
		if ( this._push ) this._push.set( 0, 0, 0 );
		const prev = this.name;
		this.name = name;
		if ( name === 'walk' ) { this.blend = 1; this.from = null; this.walker.enter( prev ); } else if ( prev === 'walk' ) this.walker.leave();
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

	// the rocket was put somewhere new on purpose ( back on the pad ): no step to ease out, the pose is where it is
	resetTrack() {

		this._hasMid = false;
		this.stepOff.set( 0, 0, 0 );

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
		this._down = false;
		this._g.init = false;
		this.cut();
		this.setAutoTrack( true ); // a hard cut to the operator's position (the pose, and the history, restart there)
		this.blend = 1; this.from = null;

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

			if ( this._glance ) {

				const G = this._glance; G.t += dt; const k = Math.min( 1, G.t / G.dur ), e = k * k * ( 3 - 2 * k );
				g.yaw = G.y0 + G.dy * e; g.pitch = G.p0 + G.dp * e; g.fov = G.f0 + G.df * e;
				if ( k >= 1 ) { this._glance = null; this.setAutoTrack( true ); this._g.tcBoost = 0; } // she was not watching: once on it, the lens follows it up from the same spot

			}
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

		// the rocket stays the subject: a canopy and cord that would make the frame much taller than the rocket crowd in about it (the box is
		// scaled toward the rocket's middle), so the rocket never shrinks below about 15% of the frame height for the canopy's sake
		const fullExtent = Math.max( L, lo.distanceTo( hi ) ); // the ground fit below is judged on the whole box
		if ( this.focus && ! this.debris && lo.distanceTo( hi ) > 1.6 * L ) {

			const rm = this.rocketPos.clone().add( nose ).multiplyScalar( 0.5 ), sc = 1.6 * L / lo.distanceTo( hi );
			lo.sub( rm ).multiplyScalar( sc ).add( rm ); hi.sub( rm ).multiplyScalar( sc ).add( rm );

		}

		const c = lo.clone().add( hi ).multiplyScalar( 0.5 );
		let extent = Math.max( L, lo.distanceTo( hi ) );
		const d = Math.max( 1, c.distanceTo( g.pos ) );
		// what the viewer sees is the height the subject spans across the frame, not its box: looking steeply up at a rocket under
		// its canopy foreshortens the pair. The framing holds that on-screen height between 16% and 40% of the frame
		if ( this.focus && ! this.debris ) {

			const u = _v1.copy( c ).sub( g.pos ).normalize(), up = _v2.copy( _up ).addScaledVector( u, - u.y );
			if ( up.lengthSq() > 1e-6 ) {

				up.normalize();
				const rr = this.focus.size * 0.5, fy = this.focus.pos.dot( up );
				const ys = [ this.rocketPos.dot( up ), nose.dot( up ), fy + rr * up.y, fy - rr * up.y ];
				const span = Math.max( ...ys ) - Math.min( ...ys );
				extent = clamp( extent, span * 0.26 / 0.40, Math.max( span * 0.26 / 0.16, span * 0.26 / 0.40 ) );

			}

		}
		// the way down: once the rocket is low enough for the ground to matter (about 8 frame heights, or 40 m) the frame takes in the
		// ground under it, so the landing reads against the grass. The framing box grows through the same low pass and the same
		// capped spring, so the lens does not pump; the subject ends in the lower third with grass below it.
		let lift = 0, w0 = 0, floor = 0, hg = 0, Hnow = 1, Hcap = 1;
		const gt = this.field.terrainData;
		// the latch holds through the bounce at touchdown: only a real climb (well above the grass) clears it
		if ( this.rocketVel.y < - 0.5 ) this._down = true; else if ( this.rocketVel.y > 1 && this.rocketPos.y - ( gt ? gt.heightAt( this.rocketPos.x, this.rocketPos.z ) : 0 ) > 3 ) this._down = false;
		if ( this._down && ! this.debris && gt ) {

			floor = gt.heightAt( this.rocketPos.x, this.rocketPos.z );
			hg = Math.max( 0, c.y - floor );
			Hnow = 2 * d * Math.tan( Math.exp( S.lfov === undefined ? Math.log( g.fov ) : S.lfov ) * DEG / 2 );
			// the subject never gets smaller than 5% of the frame height for the ground's sake, so the blend starts where the grass fits
			Hcap = Math.min( fullExtent / 0.05, 2 * d * Math.tan( LENS_WIDE * DEG / 2 ) * 0.92 );
			const thr = Math.min( Math.max( 40, 8 * Hnow ), Hcap * 1.15 );
			w0 = smooth( clamp( ( thr - hg ) / ( thr * 0.4 ), 0, 1 ) );

		}

		S.gw = ( S.gw || 0 ) + ( w0 - ( S.gw || 0 ) ) * ( 1 - Math.exp( - dt / 0.7 ) ); // the blend eases in and out, so neither the aim nor the lens steps
		if ( S.gw > 0.002 ) {

			const w = S.gw;
			const Hwant = extent / 0.26;
			const gf = 0.25 - 0.15 * smooth( clamp( hg / Math.max( 1.6 * Hwant, 5 ), 0, 1 ) ); // where the grass sits from the bottom edge: 25% at touchdown, near the bottom edge from high above, near the bottom edge above
			const Hneed = Math.min( ( hg + extent * 0.5 ) / ( 0.93 - gf ), Hcap );
			extent = ( Hwant + ( Math.max( Hwant, Hneed ) - Hwant ) * w ) * 0.26;
			lift = clamp( ( floor + ( 0.5 - gf ) * Hnow ) - c.y, - 0.32 * Hnow, 0.3 * Hnow ) * w; // the pan follows the lens as it opens, so the subject never leaves the frame

		}

		const alt = Math.max( 0, this.rocketPos.y - ( this.field.pad ? this.field.pad.rodBase().y : 0 ) );
		// the subject fills about a quarter of the frame height (15 to 30% is the band)
		// (a crash: the debris box is held at 24%)
		const FR = this.debris ? 0.24 : 0.26;
		// lead room: aim a little ahead of the motion
		const lead = this.rocketVel.clone().multiplyScalar( 0.3 );
		lead.y *= 1 - clamp( S.gw || 0, 0, 1 ); // the ground reference sets the vertical placement on the way down
		if ( this.debris ) lead.set( 0, 0, 0 ); // the debris velocity is a stand-in that only keeps the lens tight: no lead, the wreck stays centred
		const ll = lead.length(), cap = 2 * d * Math.tan( Math.exp( S.lfov === undefined ? Math.log( 40 ) : S.lfov ) * DEG / 2 ) * 0.1; // 10% of the frame: well inside the margin the zoom widens at
		if ( ll > cap ) lead.multiplyScalar( cap / ll );
		const aim = c.clone().add( lead );
		aim.y += lift;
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
			S.ty = ty; S.tp = tp; S.ryv = 0; S.rpv = 0; S.fy = 0; S.fp = 0; S.efyv = 0; S.efpv = 0;
			S.lfov = Math.log( clamp( g.fov, LENS_TELE, LENS_WIDE ) ); S.lfv = 0; S.lext = undefined; S.llag = undefined; S.fresh = true; S.ez = 0; S.ezv = 0;
			if ( this.blend >= 1 && ! S.reacq ) { S.ey = 0; S.ep = 0; }

		}

		// the subject's angular rate, low passed (60 ms): an operator swings with a moving subject, so the pursuit leads by the lag a
		// steady swing would leave (rate x smooth time). Without it a rocket leaving the pad from a close camera climbs out of the top
		// of the frame before the view catches up. The lead is capped, and it is output only: the pursuit itself is unchanged.
		const idt = 1 / Math.max( dt, 1e-3 ), kr = 1 - Math.exp( - dt / 0.06 );
		S.ryv += ( wrap( ty - S.ty ) * idt - S.ryv ) * kr; S.rpv += ( ( tp - S.tp ) * idt - S.rpv ) * kr;
		// error dynamics around the target angle (target motion fed forward)
		S.ey = wrap( S.ey - wrap( ty - S.ty ) ); S.ep -= tp - S.tp; S.ty = ty; S.tp = tp;
		S.tcBoost = Math.max( 0, S.tcBoost - dt / 3 );
		const tc = 0.17 + S.tcBoost * 0.45; // smooth time 0.7 s on a re-acquire: settles in about 1.4 s
		damp0( S, 'ey', tc, dt ); damp0( S, 'ep', tc, dt );
		// the lead itself rides a short critically damped spring (60 ms), so frame to frame noise in the rate never shakes the view
		const fy0 = clamp( S.ryv * tc, - 0.35, 0.35 ), fp0 = clamp( S.rpv * tc, - 0.35, 0.35 );
		S.efy = ( S.fy || 0 ) - fy0; S.efp = ( S.fp || 0 ) - fp0; S.efyv = S.efyv || 0; S.efpv = S.efpv || 0;
		damp0( S, 'efy', 0.06, dt ); damp0( S, 'efp', 0.06, dt );
		S.fy = fy0 + S.efy; S.fp = fp0 + S.efp;
		// only a camera close to the pad needs it (the pad camera, 2.2 m off), and only through the first tens of metres: from a tripod
		// at a safe standoff, or once the rocket is high, the climb is slow in angle and the plain pursuit holds it. So the lead fades
		// out between 4 and 8 m from the pad and between 15 and 40 m of altitude (an ejection up high never kicks the view)
		const rb = this.field.pad ? this.field.pad.rodBase() : _v3.set( 0, 0, 0 );
		const wFF = ( 1 - smooth( clamp( ( Math.hypot( g.pos.x - rb.x, g.pos.z - rb.z ) - 4 ) / 4, 0, 1 ) ) ) * ( 1 - smooth( clamp( ( alt - 15 ) / 25, 0, 1 ) ) );
		S.yaw = wrap( ty + S.ey + S.fy * wFF ); S.pitch = clamp( tp + S.ep + S.fp * wFF, - 1.2, 1.55 );
		// zoom like an operator on a 24 to 600 mm lens (full frame equivalent, vertical field): the subject's size is low passed
		// (0.3 s) so the target is steady, and the log of the field of view follows it on a critically damped spring with its
		// rate limited, so the zoom never pumps. The target is set for where the subject will be about a second from now.
		S.lext = S.lext === undefined ? Math.log( extent ) : S.lext + ( Math.log( extent ) - S.lext ) * ( 1 - Math.exp( - dt / ( this.debris ? 0.12 : 0.3 ) ) );
		const dAhead = Math.max( 1, _v3.copy( c ).addScaledVector( this.rocketVel, 0.8 ).distanceTo( g.pos ) );
		let want = 2 * Math.atan( Math.exp( S.lext ) / ( 2 * dAhead * FR ) ) / DEG;
		// the pursuit error must stay well inside the frame: widen as the subject nears the edge. The lens trails the lead point by about
		// as much as the lead runs ahead of the subject (a drift under the canopy), which leaves the subject centred: so the error that
		// counts is where the subject itself sits (the lead alone, capped at 10% of the frame, stays under the 12.5% the zoom widens at)
		const ds = _v3.copy( c ).sub( g.pos ); ds.y += lift;
		const ey = wrap( S.yaw - Math.atan2( - ds.x, - ds.z ) ), ep = S.pitch - Math.atan2( ds.y, Math.hypot( ds.x, ds.z ) );
		const lagDeg = Math.max( Math.abs( ep ), Math.abs( ey ) * Math.cos( S.pitch ) / Math.max( aspect, 1 ) * aspect ) / DEG;
		const lag5 = 8 * lagDeg;
		S.llag = S.llag === undefined ? lag5 : Math.max( lag5, S.llag + ( lag5 - S.llag ) * ( 1 - Math.exp( - dt / 0.5 ) ) ); // up at once, down slowly
		// at the pad and through the first metres the operator holds a wide shot, tightening as the rocket climbs away
		const padWide = this.rocketVel.y > - 0.5 && ! this.focus ? 45 * ( 1 - smooth( clamp( ( alt - 3 ) / 25, 0, 1 ) ) ) : 0;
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
		if ( ! this.debris ) this._standoff( pos ); // a wreck lies still on the grass: the crash framing sets the distance to it
		// aim above the rocket so it sits in the lower middle third (a smoothed offset from the rocket, so there is no lag behind it)
		// (a wreck on the grass is held at the frame centre: the camera stands close and above it, so an aim that sits high puts it at the bottom edge)
		const aimOff = this.debris ? _v1.set( 0, 0, 0 ) : _v1.copy( _up ).multiplyScalar( dist * 0.18 ).addScaledVector( look, dist * 0.1 );
		if ( C.aimInit ) C.ao.lerp( aimOff, 1 - Math.exp( - dt / 0.3 ) ); else { C.ao.copy( aimOff ); C.aimInit = true; }
		C.aim.copy( mid ).add( C.ao );
		_m.lookAt( pos, C.aim, _up );
		out.pos.copy( pos );
		out.quat.setFromRotationMatrix( _m );
		out.fov = 60;
		this.chase.target.copy( mid );

	}

	// the chase lens keeps a standoff from every flight body (the rocket, the riding monkey, the canopy): each is a sphere around
	// its bounds and the camera is pushed out of it. The ejection throws the bodies apart, so this runs every frame.
	_standoff( pos ) {

		const scene = this.field.scene, near = this.field.camera.near, boxes = this._boxes || ( this._boxes = [] );
		let k = 0;
		const add = ( o ) => {

			if ( ! o || ! o.visible ) return;
			const b = boxes[ k ] || ( boxes[ k ] = new Box3() );
			b.setFromObject( o );
			if ( ! b.isEmpty() ) k ++;

		};
		add( this.field.rocket && this.field.rocket.group );
		const rig = this.field.monkeyRig;
		if ( rig && rig.group ) add( rig.group );
		for ( const c of scene.children ) { const n = c.name || ''; if ( n === 'CAMonkey' || n.startsWith( 'Canopy' ) || n === 'Chute' || n.startsWith( 'Monkey' ) ) add( c ); }
		const out = ( p, margin, outsideOnly ) => { for ( let pass = 0; pass < 3; pass ++ ) for ( let i = 0; i < k; i ++ ) {

			const b = boxes[ i ], cp = _v1.copy( p ).clamp( b.min, b.max ), d = p.distanceTo( cp );
			if ( d >= margin || ( outsideOnly && d < 1e-4 ) ) continue; // (the floor never snaps a lens that sits inside a box: that case is the eased push's)
			if ( d < 1e-4 ) { b.getCenter( cp ); p.addScaledVector( cp.sub( p ).negate().normalize(), margin + 0.5 * b.min.distanceTo( b.max ) ); } else p.addScaledVector( cp.negate().add( p ).multiplyScalar( 1 / d ), margin - d );

		} };
		const want = _v3.set( 0, 0, 0 ), p = _v2.copy( pos );
		out( p, near + 0.3 );
		want.copy( p ).sub( pos );
		// eased: quick to move the lens out (0.08 s), slow to let it back (0.5 s), so a body drifting past never twitches the view
		const P = this._push || ( this._push = new Vector3() ), dt = this._dt;
		const tc = want.lengthSq() > P.lengthSq() ? 0.08 : 0.5;
		P.addScaledVector( want.sub( P ), 1 - Math.exp( - dt / tc ) );
		pos.add( P );
		// the floor under the easing: a body the cord throws at the lens faster than the ease follows still stays out of near + 0.27 m
		_v2.copy( pos ); out( _v2, near + 0.27, true ); P.add( _v2.sub( pos ) ); pos.add( _v2 );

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
		// touchdown: a ground view left in free look goes back to the rocket (unless the operator is steering right now)
		const Fl = this.field.flight;
		if ( Fl && Fl.t >= Fl.landedAt ) {

			if ( ! this._landed ) { this._landed = true; if ( this.name === 'ground' && ! this.autoTrack && this.time - ( this._userAt || - 99 ) > 2 ) this.setAutoTrack( true ); }

		} else this._landed = false;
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
		else if ( this.name === 'walk' ) this.walker.update( tgt, dt );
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
			// the blend never swings the view off the rocket (the rocketcam looks down at the grass): the aim is turned back toward it
			// until it sits inside the middle 84% of the frame height
			if ( ! this.override && this.name !== 'onboard' ) {

				const dv = this._mid( _v1 ).sub( this.pose.pos ), dl = dv.length();
				if ( dl > 0.5 ) {

					dv.multiplyScalar( 1 / dl );
					const fwd = _v2.set( 0, 0, - 1 ).applyQuaternion( this.pose.quat );
					const ang = Math.acos( clamp( fwd.dot( dv ), - 1, 1 ) ), lim = 0.42 * this.pose.fov * DEG;
					if ( ang > lim ) this.pose.quat.premultiply( _q1.identity().slerp( _q2.setFromUnitVectors( fwd, dv ), ( ang - lim ) / ang * ( this._fromIn ? 1 : k ) ) );

				}

			}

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
