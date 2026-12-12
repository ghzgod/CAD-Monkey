import { Vector3, Quaternion, Matrix4, MathUtils } from '../engine/math/index.js';
import { WORLD } from './world/WorldLayout.js';

// First person walk mode for the field (the fourth camera, "walk"). A person on the grass: eye height 1.65 m, walks at 1.4 m/s,
// jogs at 5.5 m/s (Shift), jumps (Space), follows the terrain, cannot pass through the pad, the rod, the controller, the rocket,
// the landed fragments or the monkey, and stays inside the playable field. The flight never reads anything from here.
//   keys      W A S D or the arrows move, Shift runs, Space jumps, Esc releases the pointer
//   look      click the canvas for pointer lock; where the browser refuses it, dragging looks (Cameras routes the drag here)
//   touch     a drag on the left half moves (the stick is where the thumb landed), a drag on the right half looks
// After a landing the pill carries the distance and bearing to the rocket (and to the monkey if he flew).

export const EYE = 1.65; // m, eye above the ground
export const WALK = 1.4, RUN = 5.5; // m/s
export const RAMP = 0.25; // s, from standing to the target speed and back
const PERSON_R = 0.25; // m, a person's radius against the obstacles
const PERSON_H = 1.8; // m
const GRAVITY = 9.81, JUMP_V = 2.3; // a hop of about 27 cm
const BOB_WALK = 0.02, BOB_RUN = 0.04; // m, peak to peak of the vertical head bob
const STEP_WALK = 1.8, STEP_RUN = 2.8; // Hz, the step cadence
const HALF = WORLD.terrainSize / 2 - 70; // playable field: the near meadow, short of its edge
const LOOK_MOUSE = 0.0022, STICK_R = 60;
const MOVE_KEYS = { KeyW: 'f', ArrowUp: 'f', KeyS: 'b', ArrowDown: 'b', KeyA: 'l', ArrowLeft: 'l', KeyD: 'r', ArrowRight: 'r' };
const ENTER_KEYS = [ 'KeyW', 'KeyA', 'KeyS', 'KeyD' ];
const clamp = MathUtils.clamp;
const _m = new Matrix4(), _up = new Vector3( 0, 1, 0 ), _a = new Vector3(), _b = new Vector3(), _q = new Quaternion();

export class Walker {

	constructor( field, cameras ) {

		this.field = field;
		this.cams = cameras;
		this.pos = new Vector3(); // the feet
		this.vx = 0; this.vz = 0; this.vy = 0;
		this.grounded = true;
		this.yaw = 0; this.pitch = 0;
		this.keys = new Set();
		this.started = false;
		this.phase = 0; // step phase, cycles
		this.bobY = 0; this.bobX = 0; // the applied head bob (m)
		this.speed = 0; // horizontal speed (m/s)
		this.locked = false;
		this.stick = { id: null, ox: 0, oy: 0, x: 0, y: 0 };
		this.lookTouch = { id: null, x: 0, y: 0 };
		this.reduced = typeof matchMedia === 'function' ? matchMedia( '(prefers-reduced-motion: reduce)' ) : null;
		this.read = { t: 0, key: '' }; // the pill readout
		this.info = { rocket: null, monkey: null }; // { dist, bearing } in metres and radians clockwise from straight ahead
		this._bind();

	}

	get active() {

		return this.cams.name === 'walk';

	}

	_typing( e ) {

		const t = e.target;
		if ( ! t || ! t.tagName ) return false;
		const tag = t.tagName.toLowerCase();
		return tag === 'textarea' || tag === 'select' || t.isContentEditable || ( tag === 'input' && /^(text|number|search|email|password|url|tel)?$/i.test( t.type || '' ) );

	}

	_bind() {

		const el = this.field.canvas;
		window.addEventListener( 'keydown', ( e ) => {

			if ( this._typing( e ) || e.ctrlKey || e.metaKey || e.altKey ) return;
			if ( ! this.active ) {

				const s = document.body.dataset.screen;
				if ( ENTER_KEYS.includes( e.code ) && ( s === 'pad' || s === 'fly' || s === 'result' ) ) { this.cams.set( 'walk' ); this.keys.add( e.code ); }
				return;

			}

			if ( MOVE_KEYS[ e.code ] || e.code === 'ShiftLeft' || e.code === 'ShiftRight' ) { this.keys.add( e.code ); if ( MOVE_KEYS[ e.code ] ) e.preventDefault(); } else if ( e.code === 'Space' && ! ( e.target.closest && e.target.closest( 'button, a, summary, [role=button]' ) ) ) { e.preventDefault(); this.keys.add( 'Space' ); }

		} );
		window.addEventListener( 'keyup', ( e ) => this.keys.delete( e.code ) );
		window.addEventListener( 'blur', () => this.keys.clear() );
		el.addEventListener( 'click', ( e ) => {

			if ( ! this.active || this.locked || e.pointerType === 'touch' ) return;
			try { const r = el.requestPointerLock && el.requestPointerLock(); if ( r && r.catch ) r.catch( () => {} ); } catch ( err ) { /* the drag look carries on */ }

		} );
		document.addEventListener( 'pointerlockchange', () => { this.locked = document.pointerLockElement === el; } );
		document.addEventListener( 'mousemove', ( e ) => { if ( this.locked && this.active ) this.look( e.movementX * LOOK_MOUSE, e.movementY * LOOK_MOUSE ); } );
		// touch: the left half is the thumb stick, the right half looks
		el.addEventListener( 'pointerdown', ( e ) => {

			if ( e.pointerType !== 'touch' || ! this.active ) return;
			const r = el.getBoundingClientRect();
			if ( e.clientX < r.left + r.width / 2 ) { if ( this.stick.id === null ) Object.assign( this.stick, { id: e.pointerId, ox: e.clientX, oy: e.clientY, x: 0, y: 0 } ); } else if ( this.lookTouch.id === null ) Object.assign( this.lookTouch, { id: e.pointerId, x: e.clientX, y: e.clientY } );

		} );
		el.addEventListener( 'pointermove', ( e ) => {

			if ( e.pointerId === this.stick.id ) {

				this.stick.x = clamp( ( e.clientX - this.stick.ox ) / STICK_R, - 1, 1 );
				this.stick.y = clamp( - ( e.clientY - this.stick.oy ) / STICK_R, - 1, 1 );

			} else if ( e.pointerId === this.lookTouch.id && this.active ) {

				this._look( ( e.clientX - this.lookTouch.x ) * 0.005, ( e.clientY - this.lookTouch.y ) * 0.005 );
				this.lookTouch.x = e.clientX; this.lookTouch.y = e.clientY;

			}

		} );
		const end = ( e ) => {

			if ( e.pointerId === this.stick.id ) { this.stick.id = null; this.stick.x = 0; this.stick.y = 0; }
			if ( e.pointerId === this.lookTouch.id ) this.lookTouch.id = null;

		};
		el.addEventListener( 'pointerup', end );
		el.addEventListener( 'pointercancel', end );

	}

	// the walk camera is chosen: from the ground camera (or the first time) the person stands where the ground camera does, looking where it looks
	enter( from ) {

		const c = this.cams, g = this.field.terrainData;
		if ( from === 'ground' || ! this.started ) {

			this.pos.set( c.ground.pos.x, 0, c.ground.pos.z );
			this.pos.y = g ? g.heightAt( this.pos.x, this.pos.z ) : 0;
			this.vx = 0; this.vz = 0; this.vy = 0; this.grounded = true;
			if ( from === 'ground' ) {

				const f = _a.set( 0, 0, - 1 ).applyQuaternion( c.pose.quat );
				this.yaw = Math.atan2( - f.x, - f.z ); this.pitch = clamp( Math.asin( clamp( f.y, - 1, 1 ) ), - 0.6, 0.6 );

			} else {

				const m = c._mid( _b );
				this.yaw = Math.atan2( this.pos.x - m.x, this.pos.z - m.z ); this.pitch = 0;

			}

			this.started = true;

		}

		if ( ! this.keys.size ) this.speed = 0;
		this.field.canvas.style.touchAction = 'none';

	}

	leave() {

		this.keys.clear();
		this.vx = 0; this.vz = 0; this.speed = 0;
		this.stick.id = null; this.stick.x = 0; this.stick.y = 0; this.lookTouch.id = null;
		if ( document.pointerLockElement === this.field.canvas ) document.exitPointerLock();
		this.read.key = '';

	}

	// the drag from the camera (mouse): ignored while a touch drives the look
	look( dyaw, dpitch ) {

		if ( this.lookTouch.id !== null || this.stick.id !== null ) return;
		this._look( dyaw, dpitch );

	}

	_look( dyaw, dpitch ) {

		this.yaw = ( this.yaw - dyaw ) % ( Math.PI * 2 );
		this.pitch = clamp( this.pitch - dpitch, - 1.45, 1.45 );

	}

	// every frame the field is on this camera: moves the person and writes the pose into tgt ( { pos, quat, fov } )
	update( tgt, dt ) {

		dt = clamp( dt, 0, 0.1 );
		const obs = this._obstacles();
		const n = Math.max( 1, Math.ceil( dt / ( 1 / 120 ) )), h = dt / n;
		for ( let i = 0; i < n; i ++ ) this._step( h, obs );
		this._bob( dt );
		const eye = tgt.pos.set( this.pos.x, this.pos.y + EYE + this.bobY, this.pos.z );
		const sy = Math.sin( this.yaw ), cy = Math.cos( this.yaw );
		eye.x += cy * this.bobX; eye.z -= sy * this.bobX;
		const cp = Math.cos( this.pitch );
		_m.lookAt( eye, _a.set( eye.x - sy * cp, eye.y + Math.sin( this.pitch ), eye.z - cy * cp ), _up );
		tgt.quat.setFromRotationMatrix( _m );
		tgt.fov = 68;
		this._readout( dt );

	}

	_step( h, obs ) {

		const k = this.keys, st = this.stick;
		let ix = ( k.has( 'KeyD' ) || k.has( 'ArrowRight' ) ? 1 : 0 ) - ( k.has( 'KeyA' ) || k.has( 'ArrowLeft' ) ? 1 : 0 ) + st.x;
		let iz = ( k.has( 'KeyW' ) || k.has( 'ArrowUp' ) ? 1 : 0 ) - ( k.has( 'KeyS' ) || k.has( 'ArrowDown' ) ? 1 : 0 ) + st.y;
		const mag = Math.hypot( ix, iz );
		if ( mag > 1 ) { ix /= mag; iz /= mag; } else if ( mag > 0.05 ) { ix /= mag; iz /= mag; }
		const run = k.has( 'ShiftLeft' ) || k.has( 'ShiftRight' ) || Math.min( 1, mag ) > 0.85 && st.id !== null;
		const top = run ? RUN : WALK, want = mag > 0.05 ? top : 0;
		const sy = Math.sin( this.yaw ), cy = Math.cos( this.yaw );
		// forward is ( - sin yaw, - cos yaw ), right is ( cos yaw, - sin yaw )
		const wx = ( ix * cy - iz * sy ) * want, wz = ( - ix * sy - iz * cy ) * want;
		// the ramp: from rest to the target speed (or back) takes RAMP seconds
		const dx = wx - this.vx, dz = wz - this.vz, dl = Math.hypot( dx, dz );
		const stepMax = Math.max( Math.hypot( wx, wz ), Math.hypot( this.vx, this.vz ), 0.5 ) / RAMP * h;
		if ( dl <= stepMax ) { this.vx = wx; this.vz = wz; } else { this.vx += dx / dl * stepMax; this.vz += dz / dl * stepMax; }
		this.speed = Math.hypot( this.vx, this.vz );
		this.pos.x += this.vx * h; this.pos.z += this.vz * h;
		this._collide( obs );
		this.pos.x = clamp( this.pos.x, - HALF, HALF ); this.pos.z = clamp( this.pos.z, - HALF, HALF );
		// the ground
		const g = this.field.terrainData, gy = g ? g.heightAt( this.pos.x, this.pos.z ) : 0;
		if ( this.grounded ) {

			this.pos.y = gy;
			if ( k.has( 'Space' ) ) { this.vy = JUMP_V; this.grounded = false; }

		}

		if ( ! this.grounded ) {

			this.vy -= GRAVITY * h;
			this.pos.y += this.vy * h;
			if ( this.pos.y <= gy ) { this.pos.y = gy; this.vy = 0; this.grounded = true; }

		}

	}

	// the head bob: vertical at the step cadence, a little sway at half of it; off for prefers-reduced-motion and in the air
	_bob( dt ) {

		if ( ( this.reduced && this.reduced.matches ) || ! this.grounded ) { this.bobY *= Math.exp( - dt / 0.05 ); this.bobX *= Math.exp( - dt / 0.05 ); if ( Math.abs( this.bobY ) < 1e-5 ) this.bobY = 0; return; }
		const s = this.speed, u = clamp( ( s - WALK ) / ( RUN - WALK ), 0, 1 );
		const freq = STEP_WALK + ( STEP_RUN - STEP_WALK ) * u;
		const amp = 0.5 * ( BOB_WALK + ( BOB_RUN - BOB_WALK ) * u ) * clamp( s / WALK, 0, 1 );
		if ( s > 0.05 ) this.phase = ( this.phase + freq * dt ) % 2;
		this.bobY = amp * Math.sin( Math.PI * 2 * this.phase );
		this.bobX = amp * 0.5 * Math.sin( Math.PI * this.phase );

	}

	// ---------------------------------------------------------------- obstacles
	// circles in the ground plane ( cx, cz, r ) with a height span, and segments ( a to b, radius r ) for the rocket and the fragments
	_obstacles() {

		const f = this.field, out = [];
		const circle = ( x, z, r, y0, y1 ) => out.push( { x, z, r, y0, y1 } );
		const seg = ( ax, ay, az, bx, by, bz, r ) => out.push( { x: ax, z: az, bx, bz, r, y0: Math.min( ay, by ) - r, y1: Math.max( ay, by ) + r, seg: true } );
		const pad = f.pad;
		if ( pad ) {

			const top = pad.launchRodTop(), base = pad.group.position;
			circle( base.x, base.z, 0.2, base.y - 1, top.y ); // the tripod, the deflector and the rod
			const c = pad.controllerPosition();
			circle( c.x, c.z, 0.12, c.y - 0.15, c.y + 0.15 ); // the hand controller

		}

		const crash = f.crash;
		if ( crash && crash.active && crash.res && crash.res.track ) {

			// the landed fragments: each body's capsule, posed by the breakup track
			const X = [ 0, 0, 0 ], Q = [ 0, 0, 0, 1 ], seen = new Set();
			for ( const p of crash.pieces ) {

				if ( seen.has( p.body ) ) continue;
				seen.add( p.body );
				const b = crash.res.bodies[ p.body ];
				if ( ! b || ! b.cap || ! b.com ) continue;
				crash.bodyPose( p.body, crash.t, X, Q );
				_q.set( Q[ 0 ], Q[ 1 ], Q[ 2 ], Q[ 3 ] );
				const pa = _a.set( b.cap.a[ 0 ] - b.com[ 0 ], b.cap.a[ 1 ] - b.com[ 1 ], b.cap.a[ 2 ] - b.com[ 2 ] ).applyQuaternion( _q );
				const pb = _b.set( b.cap.b[ 0 ] - b.com[ 0 ], b.cap.b[ 1 ] - b.com[ 1 ], b.cap.b[ 2 ] - b.com[ 2 ] ).applyQuaternion( _q );
				seg( X[ 0 ] + pa.x, X[ 1 ] + pa.y, X[ 2 ] + pa.z, X[ 0 ] + pb.x, X[ 1 ] + pb.y, X[ 2 ] + pb.z, Math.max( b.cap.r, 0.02 ) );

			}

		} else if ( f.rocket && f.rocket.group.visible !== false ) {

			const g = f.rocket.group, ax = _a.set( 0, 1, 0 ).applyQuaternion( g.quaternion ).multiplyScalar( f.rocketLength || 0.7 );
			seg( g.position.x, g.position.y, g.position.z, g.position.x + ax.x, g.position.y + ax.y, g.position.z + ax.z, Math.max( f.rocketRadius || 0.025, 0.03 ) );

		}

		const mk = f.scene && f.scene.children.find( ( c ) => c.name === 'CAMonkey' && c.visible );
		if ( mk ) circle( mk.position.x, mk.position.z, 0.3, mk.position.y, mk.position.y + 0.9 ); // the monkey as a capsule

		return out;

	}

	_collide( obs ) {

		const p = this.pos;
		for ( let pass = 0; pass < 3; pass ++ ) {

			for ( const o of obs ) {

				if ( o.y1 < p.y || o.y0 > p.y + PERSON_H ) continue;
				let cx = o.x, cz = o.z;
				if ( o.seg ) {

					const abx = o.bx - o.x, abz = o.bz - o.z, l2 = abx * abx + abz * abz;
					const t = l2 > 1e-9 ? clamp( ( ( p.x - o.x ) * abx + ( p.z - o.z ) * abz ) / l2, 0, 1 ) : 0;
					cx = o.x + abx * t; cz = o.z + abz * t;

				}

				const R = o.r + PERSON_R;
				let dx = p.x - cx, dz = p.z - cz, d = Math.hypot( dx, dz );
				if ( d >= R ) continue;
				if ( d < 1e-6 ) { dx = 1; dz = 0; d = 1; }
				p.x = cx + dx / d * R; p.z = cz + dz / d * R;

			}

		}

	}

	// ---------------------------------------------------------------- the pill readout
	_target( kind ) {

		const f = this.field, F = f.flight;
		if ( ! F || ! ( F.t >= F.landedAt - 1e-6 || F.t >= F.duration - 1e-6 ) ) return null;
		if ( kind === 'rocket' ) {

			if ( this.cams.debris ) return this.cams.rocketPosRaw;
			const g = f.rocket.group, ax = _a.set( 0, 1, 0 ).applyQuaternion( g.quaternion ).multiplyScalar( ( f.rocketLength || 0.7 ) * 0.5 );
			return _b.copy( g.position ).add( ax );

		}

		const rides = f.launch && f.launch.monkey && f.launch.monkey.ride;
		const mk = rides && f.scene.children.find( ( c ) => c.name === 'CAMonkey' && c.visible );
		return mk ? mk.position : null;

	}

	_readout( dt ) {

		this.read.t += dt;
		if ( this.read.t < 0.1 ) return;
		this.read.t = 0;
		const sy = Math.sin( this.yaw ), cy = Math.cos( this.yaw ), parts = [];
		this.info.rocket = this.info.monkey = null;
		for ( const [ kind, label ] of [ [ 'rocket', 'Rocket' ], [ 'monkey', 'Monkey' ] ] ) {

			const t = this._target( kind );
			if ( ! t ) continue;
			const dx = t.x - this.pos.x, dz = t.z - this.pos.z;
			const dist = Math.hypot( dx, dz );
			const ang = Math.atan2( dx * cy - dz * sy, - dx * sy - dz * cy ); // clockwise from straight ahead
			this.info[ kind ] = { dist, bearing: ang };
			const deg = Math.round( ang * 180 / Math.PI / 5 ) * 5;
			parts.push( `<span style="display:inline-block;transform:rotate(${ deg }deg)">&#8593;</span> ${ label } ${ Math.round( dist ) } m` );

		}

		const html = parts.length ? ' ' + parts.join( ', ' ) : '';
		const el = document.getElementById( 'f-walk-t' );
		if ( el && el.dataset.h !== html ) { el.innerHTML = html; el.dataset.h = html; }

	}

}
