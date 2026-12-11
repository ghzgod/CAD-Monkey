import { Vector3, Quaternion, Matrix4, MathUtils } from '../engine/math/index.js';

// The field's cameras, cycled with C:
//   onboard  a camera on the airframe looking down the body toward the tail and the ground (default
//            while the rocket flies)
//   chase    a free orbit around the rocket: drag to look, wheel to zoom
//   ground   at the launch controller about 5 m from the pad, eye height 1.0 m: drag to look; T turns
//            auto-track on, which keeps the rocket in frame and tightens the field of view with range
// Switching blends from the current pose over 0.8 s. The Field calls update( dt ) each frame after
// the flight systems have placed the rocket.

const NAMES = [ 'onboard', 'chase', 'ground' ];
const _q = new Quaternion(), _m = new Matrix4(), _up = new Vector3( 0, 1, 0 );

const smooth = ( t ) => t * t * ( 3 - 2 * t );

export class Cameras {

	constructor( field ) {

		this.field = field;
		this.name = 'chase';
		this.autoTrack = true;
		this.chase = { yaw: 0.6, pitch: 0.18, dist: 3.2, target: new Vector3( 0, 1, 0 ) };
		this.ground = { yaw: 0, pitch: 0.2, fov: 50, pos: new Vector3( 3.4, 1.0, 3.6 ) };
		this.onboard = { fov: 78 };
		this.pose = { pos: new Vector3( 0, 1.7, 8 ), quat: new Quaternion(), fov: 55 };
		this.override = null; // { pos: Vector3, target: Vector3, fov } fixed pose for tests and cut scenes
		this.from = null;
		this.blend = 1;
		this.rocketPos = new Vector3( 0, 1, 0 );
		this.rocketQuat = new Quaternion();
		this.rocketLength = 0.7;
		this.followed = new Vector3( 0, 1, 0 );
		this.drag = null;
		this._bind();

	}

	_bind() {

		const el = this.field.canvas;
		el.addEventListener( 'pointerdown', ( e ) => { this.drag = { x: e.clientX, y: e.clientY }; el.setPointerCapture && el.setPointerCapture( e.pointerId ); } );
		el.addEventListener( 'pointerup', () => { this.drag = null; } );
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

	toggleAutoTrack() {

		this.autoTrack = ! this.autoTrack;
		this.field.emit( 'autotrack', this.autoTrack );

	}

	look( dyaw, dpitch ) {

		if ( this.name === 'chase' ) { this.chase.yaw -= dyaw; this.chase.pitch = MathUtils.clamp( this.chase.pitch + dpitch, - 1.4, 1.4 ); } else if ( this.name === 'ground' ) {

			this.ground.yaw -= dyaw; this.ground.pitch = MathUtils.clamp( this.ground.pitch - dpitch, - 1.2, 1.5 );
			this.autoTrack = false;

		}

	}

	zoom( k ) {

		if ( this.name === 'chase' ) this.chase.dist = MathUtils.clamp( this.chase.dist * k, 0.4, 400 );
		else if ( this.name === 'ground' ) this.ground.fov = MathUtils.clamp( this.ground.fov * k, 4, 90 );

	}

	set( name ) {

		if ( ! NAMES.includes( name ) || name === this.name ) return;
		this.from = { pos: this.pose.pos.clone(), quat: this.pose.quat.clone(), fov: this.pose.fov };
		this.blend = 0;
		this.name = name;
		if ( name === 'ground' ) { const p = this.field.pad ? this.field.pad.controllerPosition() : this.ground.pos; this.ground.pos.set( p.x, p.y + 1.0, p.z ); }
		this.field.emit( 'camera', name );

	}

	cycle() {

		this.set( NAMES[ ( NAMES.indexOf( this.name ) + 1 ) % NAMES.length ] );
		return this.name;

	}

	// the rocket's pose in the world (set by the Field every frame)
	track( position, quaternion, length ) {

		this.rocketPos.copy( position );
		this.rocketQuat.copy( quaternion );
		this.rocketLength = length;

	}

	_target( out ) {

		const axis = new Vector3( 0, 1, 0 ).applyQuaternion( this.rocketQuat );
		const mid = this.rocketPos.clone().addScaledVector( axis, this.rocketLength * 0.5 );
		if ( this.name === 'onboard' ) {

			// on the airframe, near the nose, on the side, looking down the body past the fins
			const local = new Vector3( ( this.rocketRadius || 0.03 ) + 0.11, this.rocketLength * 0.8, 0 );
			const p = local.applyQuaternion( this.rocketQuat ).add( this.rocketPos );
			const lookDir = new Vector3( 0.55, - 1, 0.0 ).normalize().applyQuaternion( this.rocketQuat );
			_m.lookAt( p, p.clone().add( lookDir ), new Vector3( 0, 1, 0 ).applyQuaternion( this.rocketQuat ).lerp( _up, 0.0 ) );
			out.pos.copy( p );
			out.quat.setFromRotationMatrix( _m );
			out.fov = this.onboard.fov;

		} else if ( this.name === 'chase' ) {

			const c = this.chase;
			this.followed.lerp( mid, 1 - Math.exp( - 0.016 * 9 ) );
			const cp = Math.cos( c.pitch );
			const off = new Vector3( Math.sin( c.yaw ) * cp, Math.sin( c.pitch ), Math.cos( c.yaw ) * cp ).multiplyScalar( c.dist );
			out.pos.copy( this.followed ).add( off );
			const tg = this.followed;
			_m.lookAt( out.pos, tg, _up );
			out.quat.setFromRotationMatrix( _m );
			out.fov = 55;

		} else {

			const g = this.ground;
			out.pos.copy( g.pos );
			let fov = g.fov;
			if ( this.autoTrack ) {

				const d = new Vector3().subVectors( mid, g.pos );
				const dist = d.length();
				_m.lookAt( g.pos, mid, _up );
				out.quat.setFromRotationMatrix( _m );
				// keep a ~6 m wide window around the rocket
				fov = MathUtils.clamp( MathUtils.radToDeg( 2 * Math.atan( Math.max( 1.8, this.rocketLength * 3 ) / Math.max( dist, 1 ) ) ), 7, 60 );
				// remember the aim so a drag continues from it
				const e = new Vector3( d.x, 0, d.z );
				g.yaw = Math.atan2( - d.x, - d.z );
				g.pitch = Math.atan2( d.y, Math.hypot( d.x, d.z ) );

			} else {

				const cp = Math.cos( g.pitch );
				const dir = new Vector3( - Math.sin( g.yaw ) * cp, Math.sin( g.pitch ), - Math.cos( g.yaw ) * cp );
				_m.lookAt( g.pos, g.pos.clone().add( dir ), _up );
				out.quat.setFromRotationMatrix( _m );

			}

			out.fov = fov;

		}

	}

	update( dt ) {

		const cam = this.field.camera;
		const tgt = { pos: new Vector3(), quat: new Quaternion(), fov: 55 };
		if ( this.override ) {

			const o = this.override;
			tgt.pos.copy( o.pos );
			_m.lookAt( o.pos, o.target, _up );
			tgt.quat.setFromRotationMatrix( _m );
			tgt.fov = o.fov || 55;
			this.blend = 1;

		} else this._target( tgt );
		if ( this.blend < 1 ) this.blend = Math.min( 1, this.blend + dt / 0.8 );
		if ( this.blend < 1 && this.from ) {

			const k = smooth( this.blend );
			this.pose.pos.lerpVectors( this.from.pos, tgt.pos, k );
			this.pose.quat.copy( this.from.quat ).slerp( tgt.quat, k );
			this.pose.fov = this.from.fov + ( tgt.fov - this.from.fov ) * k;

		} else {

			this.pose.pos.copy( tgt.pos ); this.pose.quat.copy( tgt.quat ); this.pose.fov = tgt.fov;

		}

		cam.position.copy( this.pose.pos );
		cam.quaternion.copy( this.pose.quat );
		if ( Math.abs( cam.fov - this.pose.fov ) > 1e-4 ) { cam.fov = this.pose.fov; cam.updateProjectionMatrix(); }
		cam.updateMatrixWorld( true );

	}

}
