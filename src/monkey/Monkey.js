import { Group, Mesh, Vector3, Quaternion, Matrix4, MathUtils } from '../engine/index.js';
import { CylinderGeometry } from '../engine/geometry/index.js';
import { Material } from '../engine/render/Material.js';
import { SkinnedModel } from '../engine/render/Skinning.js';
import { loadGLB } from '../engine/loaders/GLTF.js';
import { Fur } from './Fur.js';
import { LimbIK } from './IK.js';

// C.A. Monkey: a real-size tufted capuchin (about 3 kg, 40 cm body, 45 cm tail) who works the pad, rides the
// rocket and comes down under a canopy. Purely visual: nothing here feeds back into the physics.
//
//   const monkey = new Monkey( field );        // field: scene, addUpdate( fn ), terrainData?.heightAt, createCanopy?
//   await monkey.load();
//   await monkey.wander();
//   await monkey.prepPad( { legs, engineSection, motorSlot, igniter, rocketActor } );
//   await monkey.goToController( controller );   // Object3D, or { position }
//   await monkey.launch();                       // resolves at the button press
//   await monkey.ride( attachFn );               // resolves once he is on and gripping
//   await monkey.fly( monkeyFlight );            // release, tumble, canopy, steer, land, roll, cheer
//   await monkey.celebrate();
//
// Conventions. The monkey group's origin is on the ground between his feet, +Z forward, +Y up.
// attachFn( t ) -> { position: Vector3, quaternion: Quaternion, radius?: m }: the grip frame in world space at
// time t seconds since ride() began (or opts.clock()). The frame's origin is on the cylinder axis at the height
// of his chest, its +Y runs up the axis and its +Z points from him toward the axis (the quaternion is his own
// orientation). radius defaults to opts.radius (0.018 m); 18 to 150 mm is supported.
// Timing runs on the field's update loop times field.timeScale, so every step honours fast time.

export const CLIPS = [ 'idle', 'run', 'walk', 'crouch-work', 'key-turn', 'press-button', 'cheer', 'climb-on', 'grip-ride', 'jump-off', 'freefall-tumble', 'canopy-hang', 'steer', 'land-roll' ];

const GRIP = { chestY: 0.63, bodyZ: 0.09, handUp: 0.15, footDown: 0.36 }; // where the clinging body sits relative to the group origin
const HANG_Y = 0.76; // group origin below the canopy handle in canopy-hang
const WALK_V = 0.42, RUN_V = 1.8;

const _v1 = new Vector3(), _v2 = new Vector3(), _v3 = new Vector3(), _q1 = new Quaternion();
const ease = ( u ) => u * u * ( 3 - 2 * u );
const lerpV = ( a, b, u ) => new Vector3().lerpVectors( a, b, u );

export class Monkey {

	constructor( field ) {

		this.field = field;
		this.root = new Group();
		this.root.name = 'CAMonkey';
		this.model = null;
		this.fur = null;
		this.ik = null;
		this.t = 0;
		this.timers = [];
		this.tweens = [];
		this.mover = null;
		this.targets = {};
		this.riding = null;
		this.canopy = null;
		this.canopyState = null;
		this.heading = 0;
		this.clipWaiters = [];
		this.hands = { L: new Vector3(), R: new Vector3() };
		this.motorProp = null;
		this.controller = null;
		this.events = {};
		this._flying = null;

	}

	// ------------------------------------------------------------------ setup

	async load( url = import.meta.env.BASE_URL + 'models/monkey/capuchin.glb', { baseUrl = import.meta.env.BASE_URL + 'models/monkey/', furShells = 32 } = {} ) {

		const gltf = await loadGLB( url );
		const model = this.model = await SkinnedModel.create( gltf );
		for ( const m of model.materials ) m.underwaterLighting = 'lite';
		this.ik = new LimbIK( model );
		model.play( 'idle', { fade: 0.01 } );
		model.onClipEnd = ( name ) => {

			const w = this.clipWaiters.filter( ( c ) => c.name === name );
			this.clipWaiters = this.clipWaiters.filter( ( c ) => c.name !== name );
			for ( const c of w ) c.resolve();

		};

		model.update( 0 );
		this.root.add( model.group );
		this.fur = await Fur.create( model, { baseUrl, shells: furShells } );
		this.field.scene.add( this.root );
		this.removeUpdate = this.field.addUpdate( ( dt ) => this.update( dt ) );
		this.placeAt( 1.0, 1.0 );
		return this;

	}

	dispose() {

		if ( this.removeUpdate ) this.removeUpdate();
		this.field.scene.remove( this.root );
		this.clearCanopy();

	}

	on( name, fn ) {

		this.events[ name ] = fn;
		return this;

	}

	emit( name, data ) {

		if ( this.events[ name ] ) this.events[ name ]( data );

	}

	// ------------------------------------------------------------------ frame loop

	update( dtReal ) {

		const dt = dtReal * ( this.field.timeScale ?? 1 );
		this.t += dt;
		// timers, tweens
		for ( const w of this.timers.slice() ) if ( w.test() ) { this.timers.splice( this.timers.indexOf( w ), 1 ); w.resolve(); }
		for ( const tw of this.tweens.slice() ) {

			tw.e += dt;
			const u = Math.min( 1, tw.e / tw.dur );
			tw.fn( u, dt );
			if ( u >= 1 ) { this.tweens.splice( this.tweens.indexOf( tw ), 1 ); tw.resolve(); }

		}

		if ( this.mover ) this.mover( dt );
		if ( this.riding ) this._rideFrame( dt );
		if ( this._flying ) this._flyFrame( dt );
		this.root.updateMatrixWorld( true );
		// IK targets: world -> model space
		for ( const k in this.targets ) {

			const tg = this.targets[ k ];
			const w = typeof tg.pos === 'function' ? tg.pos() : tg.pos;
			if ( w ) this.ik.set( k, this.root.worldToLocal( _v1.copy( w ) ), tg.goal, tg.rate );

		}

		this.ik.step( dt );
		this.model.update( dt );
		// fur: shell count by distance, wind
		const cam = this.field.camera;
		if ( cam ) this.fur.setDistance( cam.position.distanceTo( this.root.position ) );
		if ( this.field.windVector ) this.fur.setWind( this.field.windVector );

	}

	// ------------------------------------------------------------------ small async helpers

	wait( sec ) {

		return new Promise( ( resolve ) => { const end = this.t + sec; this.timers.push( { test: () => this.t >= end, resolve } ); } );

	}

	until( fn ) {

		return new Promise( ( resolve ) => this.timers.push( { test: fn, resolve } ) );

	}

	anim( dur, fn ) {

		return new Promise( ( resolve ) => { fn( 0, 0 ); this.tweens.push( { e: 0, dur: Math.max( 1e-3, dur ), fn, resolve } ); } );

	}

	play( name, { fade = 0.25, loop = true, speed = 1, from = 0 } = {} ) {

		const layer = this.model.play( name, { fade, loop, speed, from } );
		if ( layer ) layer.speed = speed;
		return layer;

	}

	playOnce( name, opts = {} ) {

		return new Promise( ( resolve ) => {

			// a clip that already ended is re-armed by forcing it from the start
			const l = this.model.layers.find( ( x ) => x.clip.name === name && x.target === 1 );
			if ( l ) { l.time = 0; l.ended = false; l.loop = false; }
			else this.play( name, { ...opts, loop: false } );
			this.clipWaiters.push( { name, resolve } );

		} );

	}

	clipSeconds( name ) {

		return this.model.clipDuration( name );

	}

	reach( limb, pos, { goal = 1, rate = 5 } = {} ) {

		this.targets[ limb ] = { pos, goal, rate };

	}

	letGo( limb, rate = 5 ) {

		if ( limb ) { delete this.targets[ limb ]; this.ik.release( limb, rate ); return; }
		for ( const k of Object.keys( this.targets ) ) delete this.targets[ k ];
		this.ik.releaseAll( rate );

	}

	groundAt( x, z ) {

		const td = this.field.terrainData;
		return td && td.heightAt ? td.heightAt( x, z ) : ( this.field.groundY ? this.field.groundY( x, z ) : 0 );

	}

	placeAt( x, z, yaw = this.heading ) {

		this.root.position.set( x, this.groundAt( x, z ), z );
		this.heading = yaw;
		this.root.quaternion.setFromAxisAngle( _v1.set( 0, 1, 0 ), yaw );

	}

	face( x, z ) {

		return Math.atan2( x - this.root.position.x, z - this.root.position.z );

	}

	// walk or run to a world point on the ground; resolves on arrival
	moveTo( p, { run = false, stop = 0.03, turnRate = 7 } = {} ) {

		return new Promise( ( resolve ) => {

			const v = run ? RUN_V : WALK_V;
			this.play( run ? 'run' : 'walk', { fade: 0.2, speed: run ? 1.15 : 1.1 } );
			this.mover = ( dt ) => {

				const r = this.root.position;
				const dx = p.x - r.x, dz = p.z - r.z, d = Math.hypot( dx, dz );
				if ( d <= stop ) { this.mover = null; this.play( 'idle', { fade: 0.3 } ); resolve(); return; }
				const want = Math.atan2( dx, dz );
				let dy = MathUtils.euclideanModulo( want - this.heading + Math.PI, Math.PI * 2 ) - Math.PI;
				this.heading += Math.sign( dy ) * Math.min( Math.abs( dy ), turnRate * dt );
				const align = Math.max( 0.15, Math.cos( dy ) );
				const step = Math.min( d, v * dt * align );
				r.x += Math.sin( this.heading ) * step; r.z += Math.cos( this.heading ) * step;
				r.y = this.groundAt( r.x, r.z );
				this.root.quaternion.setFromAxisAngle( _v1.set( 0, 1, 0 ), this.heading );

			};

		} );

	}

	turnTo( x, z, dur = 0.5 ) {

		const from = this.heading, to = this.face( x, z );
		const dy = MathUtils.euclideanModulo( to - from + Math.PI, Math.PI * 2 ) - Math.PI;
		return this.anim( dur, ( u ) => { this.heading = from + dy * ease( u ); this.root.quaternion.setFromAxisAngle( _v1.set( 0, 1, 0 ), this.heading ); } );

	}

	// ------------------------------------------------------------------ steps

	// amble between a few spots on the grass around the pad, stopping to look about
	async wander( { points = 3, radius = 1.6, center = new Vector3(), minRadius = 0.5, run = false } = {} ) {

		for ( let i = 0; i < points; i ++ ) {

			const a = Math.random() * Math.PI * 2, r = minRadius + Math.random() * ( radius - minRadius );
			await this.moveTo( new Vector3( center.x + Math.cos( a ) * r, 0, center.z + Math.sin( a ) * r ), { run: run || Math.random() < 0.3 } );
			this.play( 'idle' );
			await this.wait( 1.2 + Math.random() * 1.4 );

		}

	}

	// legs: parts with { id, assembled, flight: { hinge: { pivot, axis, stowed, deployed } } } (RocketModel parts)
	// engineSection: part { id, assembled, centroid? } twisted counter-clockwise (seen from below) and set on the grass
	// motorSlot: { position: [ x, y, z ] model frame of the mount's aft face, length?, diameter? }
	// igniter: { position: [ x, y, z ] model frame of the clip point }
	// rocketActor: the field's RocketActor ( group, setPartPose, partWorldMatrix )
	async prepPad( { legs = [], engineSection = null, motorSlot = null, igniter = null, rocketActor = null, onStep = null } = {} ) {

		const actor = rocketActor || this.field.rocket;
		const say = ( s ) => { this.emit( 'step', s ); if ( onStep ) onStep( s ); };
		const toWorld = ( p ) => actor.group.localToWorld( new Vector3().fromArray( p ) );
		const partMatrix = ( part, extra ) => new Matrix4().fromArray( part.assembled ).premultiply( extra );
		const stand = async ( worldPt, dist = 0.15 ) => {

			const c = actor.group.position;
			const out = new Vector3( worldPt.x - c.x, 0, worldPt.z - c.z );
			if ( out.lengthSq() < 1e-6 ) out.set( 0, 0, 1 );
			out.normalize();
			const spot = new Vector3( worldPt.x + out.x * dist, 0, worldPt.z + out.z * dist );
			await this.moveTo( spot, { run: this.root.position.distanceTo( spot ) > 1.2, stop: 0.04 } );
			await this.turnTo( worldPt.x, worldPt.z, 0.4 );

		};

		// 1. unfold each leg along its hinge
		for ( const leg of legs ) {

			const h = ( leg.flight && leg.flight.hinge ) || leg.hinge;
			if ( ! h ) continue;
			say( 'leg:' + leg.id );
			const pivotW = toWorld( h.pivot );
			await stand( pivotW );
			this.play( 'crouch-work' );
			const axis = new Vector3().fromArray( h.axis ).normalize();
			const pose = ( ang ) => {

				const R = new Matrix4().makeRotationAxis( axis, ang - h.stowed );
				const Tp = new Matrix4().makeTranslation( h.pivot[ 0 ], h.pivot[ 1 ], h.pivot[ 2 ] ), Tn = new Matrix4().makeTranslation( - h.pivot[ 0 ], - h.pivot[ 1 ], - h.pivot[ 2 ] );
				return partMatrix( leg, new Matrix4().copy( Tp ).multiply( R ).multiply( Tn ) );

			};

			const tip = () => { const m = actor.partWorldMatrix( leg.id ); const c = leg.centroid || [ 0, 0, 0 ]; return m ? new Vector3().fromArray( c ).applyMatrix4( m ) : pivotW; };
			this.reach( 'handL', () => pivotW.clone().add( new Vector3( 0, 0.012, 0 ) ), { rate: 4 } );
			this.reach( 'handR', tip, { rate: 4 } );
			await this.wait( 0.5 );
			await this.anim( 1.4, ( u ) => actor.setPartPose( leg.id, pose( lerpScalar( h.stowed, h.deployed, ease( u ) ) ) ) );
			actor.setPartPose( leg.id, null );
			this.letGo();
			await this.wait( 0.3 );

		}

		// 2. engine section: twist off, carry to the grass
		if ( engineSection ) {

			say( 'engineSection' );
			const part = engineSection;
			const cen = part.centroid || [ 0, 0, 0 ];
			const aft = toWorld( [ 0, cen[ 1 ], 0 ] );
			await stand( aft, 0.17 );
			this.play( 'crouch-work' );
			const grip = () => { const m = actor.partWorldMatrix( part.id ); return m ? new Vector3().fromArray( cen ).applyMatrix4( m ) : aft; };
			this.reach( 'handL', () => grip().add( new Vector3( 0.0, 0, 0 ) ), { rate: 4 } );
			this.reach( 'handR', () => grip().add( new Vector3( 0, 0.02, 0 ) ), { rate: 4 } );
			await this.wait( 0.5 );
			const spin = ( ang, drop ) => new Matrix4().makeTranslation( 0, - drop, 0 ).multiply( new Matrix4().makeRotationY( ang ) );
			await this.anim( 1.8, ( u ) => actor.setPartPose( part.id, partMatrix( part, spin( - Math.PI * 3 * ease( u ), 0.035 * ease( Math.max( 0, ( u - 0.4 ) / 0.6 ) ) ) ) ) );
			// carry to the grass beside the pad and lay it down
			const start = actor.partWorldMatrix( part.id );
			const p0 = new Vector3(), q0 = new Quaternion(), s0 = new Vector3();
			start.decompose( p0, q0, s0 );
			const side = new Vector3( Math.sin( this.heading + Math.PI / 2 ), 0, Math.cos( this.heading + Math.PI / 2 ) );
			const r = actor.rocketRadius || this.field.rocketRadius || 0.03;
			const p1 = new Vector3( aft.x + side.x * 0.2, 0, aft.z + side.z * 0.2 );
			p1.y = this.groundAt( p1.x, p1.z ) + r * 0.9;
			const axisW = new Vector3( 0, 1, 0 ).applyQuaternion( q0 );
			const q1 = new Quaternion().setFromUnitVectors( axisW, new Vector3( side.z, 0, - side.x ) ).multiply( q0 );
			const inv = new Matrix4();
			await this.anim( 1.1, ( u ) => {

				const e = ease( u );
				const p = lerpV( p0, p1, e ); p.y += Math.sin( Math.PI * e ) * 0.05;
				const q = new Quaternion().slerpQuaternions( q0, q1, e );
				inv.copy( actor.group.matrixWorld ).invert();
				actor.setPartPose( part.id, inv.multiply( new Matrix4().compose( p, q, s0 ) ) );

			} );
			this.letGo();
			say( 'engineSectionDown' );

		}

		// 3. motor into the mount
		if ( motorSlot ) {

			say( 'motor' );
			const slot = new Vector3().fromArray( motorSlot.position );
			const len = motorSlot.length || 0.07, dia = motorSlot.diameter || 0.018;
			await stand( toWorld( slot.toArray() ), 0.16 );
			this.play( 'crouch-work' );
			if ( this.motorProp && this.motorProp.parent ) this.motorProp.parent.remove( this.motorProp );
			const prop = this.motorProp = new Mesh( new CylinderGeometry( dia / 2, dia / 2, len, 20 ), new Material( { name: 'motor', color: 0x2c2c30, roughness: 0.45, metalness: 0.3 } ) );
			prop.castShadow = true;
			actor.group.add( prop );
			const below = slot.clone().add( new Vector3( 0, - 0.12 - len / 2, 0 ) ), beside = slot.clone().add( new Vector3( 0.09, - 0.1 - len / 2, 0.07 ) );
			const seated = slot.clone().add( new Vector3( 0, len / 2 - 0.004, 0 ) );
			prop.position.copy( beside );
			const grabP = () => prop.getWorldPosition( new Vector3() );
			this.reach( 'handL', grabP, { rate: 4 } );
			this.reach( 'handR', () => grabP().add( new Vector3( 0, 0.03, 0 ) ), { rate: 4 } );
			await this.wait( 0.5 );
			await this.anim( 0.7, ( u ) => prop.position.lerpVectors( beside, below, ease( u ) ) );
			await this.anim( 0.9, ( u ) => { prop.position.lerpVectors( below, seated, ease( u ) ); } );
			this.letGo();
			await this.wait( 0.2 );

		}

		// 4. clip the igniter
		if ( igniter ) {

			say( 'igniter' );
			const at = toWorld( igniter.position );
			await stand( at, 0.15 );
			this.play( 'crouch-work' );
			this.reach( 'handR', () => at.clone(), { rate: 4 } );
			this.reach( 'handL', () => at.clone().add( new Vector3( 0.012, - 0.02, 0 ) ), { rate: 4 } );
			await this.wait( 1.4 );
			say( 'igniterClipped' );
			this.letGo();

		}

		this.play( 'idle' );
		say( 'done' );

	}

	// controller: an Object3D (the Pad's controller group) or { position, key?, cover?, button? } in world space
	async goToController( controller ) {

		this.controller = controller;
		const pt = this._ctrlPoint( controller, 'base' );
		const cur = this.root.position;
		const away = new Vector3( cur.x - pt.x, 0, cur.z - pt.z );
		if ( away.lengthSq() < 1e-6 ) away.set( 0, 0, 1 );
		away.normalize();
		const spot = new Vector3( pt.x + away.x * 0.2, 0, pt.z + away.z * 0.2 );
		await this.moveTo( spot, { run: cur.distanceTo( spot ) > 1.0, stop: 0.04 } );
		await this.turnTo( pt.x, pt.z, 0.4 );

	}

	// the controller's parts in world space; local offsets are the Pad's (key, cover hinge, button)
	_ctrlPoint( c, what ) {

		const local = { base: [ 0, 0.03, 0 ], key: [ - 0.045, 0.058, 0.012 ], cover: [ 0.04, 0.078, - 0.02 ], button: [ 0.04, 0.052, 0.012 ] }[ what ];
		if ( c && c.isObject3D ) return c.localToWorld( new Vector3().fromArray( local ) );
		const p = c[ what ] || c.position;
		return new Vector3().copy( p ).add( c[ what ] ? new Vector3() : new Vector3().fromArray( local ).multiplyScalar( 0.0 ) );

	}

	// key, cover, button. Resolves the moment the button is pressed; the arm finishes its follow-through after.
	async launch( controller = this.controller ) {

		if ( ! controller ) throw new Error( 'Monkey.launch: no controller (call goToController first)' );
		const key = () => this._ctrlPoint( controller, 'key' ), cover = () => this._ctrlPoint( controller, 'cover' ), button = () => this._ctrlPoint( controller, 'button' );
		// key: hand to the key, quarter turn
		const keyDone = this.playOnce( 'key-turn', { fade: 0.3 } );
		await this.wait( 0.3 );
		this.reach( 'handR', key, { rate: 6 } );
		await this.wait( 1.0 );
		this.emit( 'key' );
		this.letGo( 'handR', 6 );
		await keyDone;
		// cover: left hand flips it up (it rests raised on the Pad's model; the hand lifts off it)
		this.play( 'crouch-work', { fade: 0.3 } );
		this.reach( 'handL', () => cover().add( new Vector3( 0, 0.0, 0 ) ), { rate: 6 } );
		await this.wait( 0.5 );
		this.reach( 'handL', () => cover().add( new Vector3( 0, 0.02, - 0.025 ) ), { rate: 6 } );
		await this.wait( 0.4 );
		this.emit( 'cover' );
		this.letGo( 'handL', 4 );
		// button: slap with a hop
		const tail = this.playOnce( 'press-button', { fade: 0.2 } );
		this.reach( 'handR', button, { rate: 14 } );
		await this.wait( 0.6 );
		this.emit( 'press' );
		tail.then( () => { this.letGo( 'handR', 5 ); this.play( 'idle' ); } );
		this._pressTail = tail;

	}

	// ------------------------------------------------------------------ riding

	// climbs onto the rocket, then grips and follows attachFn every frame until fly() or letGoOfRocket().
	async ride( attachFn, { radius = 0.018, clock = null } = {} ) {

		const t0 = this.t;
		const now = () => clock ? clock() : this.t - t0;
		const f0 = attachFn( now() );
		const R = f0.radius || radius;
		// foot of the rocket: ground below the grip frame, on his side
		const back = new Vector3( 0, 0, - 1 ).applyQuaternion( f0.quaternion ); back.y = 0;
		if ( back.lengthSq() < 1e-6 ) back.set( 0, 0, - 1 );
		back.normalize();
		const spot = new Vector3( f0.position.x + back.x * 0.2, 0, f0.position.z + back.z * 0.2 );
		await this.moveTo( spot, { run: this.root.position.distanceTo( spot ) > 1.0, stop: 0.04 } );
		await this.turnTo( f0.position.x, f0.position.z, 0.35 );
		// climb: the root rides an arc from the ground to the grip pose while the clip closes the limbs on the cylinder
		const dur = Math.max( 0.8, this.clipSeconds( 'climb-on' ) );
		this.play( 'climb-on', { fade: 0.15, loop: false } );
		const startPos = this.root.position.clone(), startQ = this.root.quaternion.clone();
		const grip = { radius: R, blend: 0 };
		this.riding = { attachFn, now, grip, R, climb: { startPos, startQ } };
		await this.anim( dur, ( u ) => { grip.blend = ease( u ); } );
		grip.blend = 1;
		this.riding.climb = null;
		this.play( 'grip-ride', { fade: 0.2 } );

	}

	letGoOfRocket() {

		this.riding = null;
		this.letGo();

	}

	_gripRoot( f, R, out ) {

		// group origin so that the axis point sits at his chest
		_v2.set( 0, GRIP.chestY, R - GRIP.bodyZ ).applyQuaternion( f.quaternion );
		out.pos.copy( f.position ).sub( _v2 );
		out.q.copy( f.quaternion );

	}

	_rideFrame() {

		const r = this.riding;
		const f = r.attachFn( r.now() );
		const R = f.radius || r.R;
		const tmp = { pos: new Vector3(), q: new Quaternion() };
		this._gripRoot( f, R, tmp );
		if ( r.climb ) {

			const b = r.grip.blend;
			const p = lerpV( r.climb.startPos, tmp.pos, b ); p.y += Math.sin( Math.PI * b ) * 0.09;
			this.root.position.copy( p );
			this.root.quaternion.slerpQuaternions( r.climb.startQ, tmp.q, Math.min( 1, b * 1.6 ) );

		} else {

			this.root.position.copy( tmp.pos );
			this.root.quaternion.copy( tmp.q );

		}

		// limbs on the cylinder surface (cylinder axis in the group's own frame is vertical at z = R - bodyZ)
		const g = r.grip.blend;
		const zc = R - GRIP.bodyZ;
		const phi = MathUtils.clamp( 0.05 / R, 0.3, 1.25 );
		const on = ( side, y, ph, out ) => {

			const a = ph * side;
			out.set( Math.sin( a ) * R, y, zc - Math.cos( a ) * R );
			return out;

		};

		const hy = GRIP.chestY + GRIP.handUp, fy = GRIP.chestY - GRIP.footDown;
		const local = {
			handL: on( 1, hy, phi, new Vector3() ), handR: on( - 1, hy + 0.02, phi, new Vector3() ),
			footL: on( 1, fy, phi * 0.9, new Vector3() ), footR: on( - 1, fy - 0.02, phi * 0.9, new Vector3() ),
		};
		// wrists and ankles sit just off the surface, toward him
		const off = { handL: 0.012, handR: 0.012, footL: 0.02, footR: 0.02 };
		this.root.updateMatrixWorld( true );
		for ( const k in local ) {

			const p = local[ k ];
			p.z -= off[ k ];
			this.reach( k, this.root.localToWorld( p.clone() ), { goal: 0.85 * g, rate: 8 } );

		}

	}

	// ------------------------------------------------------------------ flight

	_makeCanopy( kind, diameter ) {

		if ( this.field.createCanopy ) return this.field.createCanopy( { kind, diameter } );
		return this._canopyFactory ? this._canopyFactory( { kind, diameter } ) : null;

	}

	setCanopyFactory( fn ) {

		this._canopyFactory = fn;

	}

	clearCanopy() {

		if ( this.canopy ) { this.field.scene.remove( this.canopy.group ); this.canopy = null; }

	}

	// monkeyFlight: contracts.js MonkeyFlight. opts: { canopy: 'umbrella' | 'parachute', clock: () => absolute flight time, home: Vector3 }
	// Resolves when he has landed, rolled and finished the cheer.
	async fly( flight, { canopy = 'parachute', clock = null, home = new Vector3( 0, 0, 0 ), keepCanopy = true } = {} ) {

		this.riding = null;
		this.letGo();
		const n = Math.floor( flight.samples.length / 7 );
		const kind = canopy;
		return new Promise( ( resolve ) => {

			const t0 = this.t;
			this._flying = {
				flight, n, kind, home, resolve, clock: clock || ( () => flight.tRelease + ( this.t - t0 ) ),
				phase: 'release', phaseT: 0, spin: new Vector3( 4.2, 1.6, 2.6 ), q: this.root.quaternion.clone(), yaw: this.heading, rig: null, keepCanopy,
				landed: false, rollStart: null,
			};
			this.play( 'jump-off', { fade: 0.08, loop: false } );

		} );

	}

	_sampleFlight( F, t, out ) {

		const m = F.flight, k = MathUtils.clamp( ( t - m.tRelease ) / m.dt, 0, F.n - 1.001 );
		const i = Math.floor( k ), f = k - i, d = m.samples;
		const L = ( o ) => d[ i * 7 + o ] + ( d[ ( i + 1 ) * 7 + o ] - d[ i * 7 + o ] ) * f;
		out.pos.set( L( 0 ), L( 1 ), L( 2 ) ); out.vel.set( L( 3 ), L( 4 ), L( 5 ) ); out.open = L( 6 );
		return out;

	}

	_flyFrame( dt ) {

		const F = this._flying, m = F.flight;
		const s = F.s || ( F.s = { pos: new Vector3(), vel: new Vector3(), open: 0 } );
		const t = F.clock();
		this._sampleFlight( F, Math.min( t, m.tLanding ), s );
		F.phaseT += dt;
		const gy = this.groundAt( s.pos.x, s.pos.z );
		const tCan = m.tCanopy;
		if ( F.phase === 'release' && F.phaseT > 0.45 ) { F.phase = 'tumble'; F.phaseT = 0; this.play( 'freefall-tumble', { fade: 0.2 } ); }
		if ( ( F.phase === 'release' || F.phase === 'tumble' ) && t >= tCan ) {

			F.phase = 'hang'; F.phaseT = 0;
			this.play( 'canopy-hang', { fade: 0.3 } );
			F.rig = this.canopy = this._makeCanopy( F.kind, F.kind === 'umbrella' ? 0.7 : 0.5 );
			if ( F.rig ) this.field.scene.add( F.rig.group );
			F.tumbleQ = this.root.quaternion.clone();

		}

		const wind = this.field.windAt ? this.field.windAt( s.pos.y - gy ) : new Vector3();
		if ( F.phase === 'release' || F.phase === 'tumble' ) {

			// ballistic with a tumble about changing axes
			const w = F.spin.length() * Math.min( 1, F.phaseT * 3 + 0.3 );
			const axis = _v1.copy( F.spin ).normalize();
			_q1.setFromAxisAngle( axis, w * dt );
			F.q.premultiply( _q1 );
			this.root.quaternion.copy( F.q );
			this.root.position.copy( s.pos ).addScaledVector( _v2.set( 0, - 0.18, 0 ).applyQuaternion( F.q ), 1 );
			F.spin.applyAxisAngle( _v3.set( 0, 1, 0 ), 0.4 * dt );

		} else if ( F.phase === 'hang' ) {

			// swing upright under the handle, face where the canopy drifts, lean toward the pad
			const toHome = _v2.set( F.home.x - s.pos.x, 0, F.home.z - s.pos.z );
			const dist = toHome.length();
			if ( dist > 0.5 ) F.yaw = Math.atan2( toHome.x, toHome.z );
			const sway = 0.12 * Math.sin( this.t * 1.7 );
			const up = new Quaternion().setFromAxisAngle( new Vector3( 0, 1, 0 ), F.yaw );
			const lean = new Quaternion().setFromAxisAngle( new Vector3( 1, 0, 0 ), sway );
			up.multiply( lean );
			F.q.slerp( up, 1 - Math.exp( - dt * 4 ) );
			this.root.quaternion.copy( F.q );
			this.root.position.set( s.pos.x, s.pos.y - HANG_Y, s.pos.z );
			const steering = dist > 1.2 && Math.sin( this.t * 0.9 ) > 0 ? 'steer' : 'canopy-hang';
			if ( F.phaseT > 0.6 && this.model.current !== steering ) this.play( steering, { fade: 0.5 } );
			// both hands on the handle
			this.root.updateMatrixWorld( true );
			const handle = new Vector3( s.pos.x, s.pos.y, s.pos.z );
			this.reach( 'handL', handle.clone().add( _v1.set( 0.0, 0, 0 ).applyQuaternion( F.q ) ), { goal: 0.0, rate: 4 } );
			if ( F.rig ) F.rig.update( dt, { attach: s.pos.clone(), axis: new Vector3( 0, 1, 0 ), wind, velocity: s.vel.clone(), inflation: s.open, ground: ( x, z ) => this.groundAt( x, z ), landed: false } );
			if ( t >= m.tLanding - 0.45 ) { F.phase = 'land'; F.phaseT = 0; this._landAt = new Vector3( m.landing[ 0 ], 0, m.landing[ 2 ] !== undefined ? m.landing[ 2 ] : m.landing[ 1 ] ); }

		}

		if ( F.phase === 'land' ) {

			// touch down: ground height under the sample, forward roll along the heading, then up
			if ( ! F.landed ) {

				F.landed = true;
				const p = this.root.position;
				F.rollFrom = new Vector3( p.x, this.groundAt( p.x, p.z ), p.z );
				const fwd = new Vector3( Math.sin( F.yaw ), 0, Math.cos( F.yaw ) );
				F.rollTo = F.rollFrom.clone().addScaledVector( fwd, 0.35 );
				this.heading = F.yaw;
				this.root.quaternion.setFromAxisAngle( new Vector3( 0, 1, 0 ), F.yaw );
				F.q.copy( this.root.quaternion );
				this.play( 'land-roll', { fade: 0.08, loop: false } );
				F.rollDur = Math.max( 0.8, this.clipSeconds( 'land-roll' ) );
				F.rollT = 0;

			}

			F.rollT += dt;
			const u = Math.min( 1, F.rollT / F.rollDur );
			this.root.position.lerpVectors( F.rollFrom, F.rollTo, ease( u ) );
			this.root.position.y = this.groundAt( this.root.position.x, this.root.position.z );
			if ( F.rig ) {

				const gp = this.root.position;
				F.rig.update( dt, { attach: new Vector3( gp.x - 0.1 * Math.sin( F.yaw ), gp.y + 0.05, gp.z - 0.1 * Math.cos( F.yaw ) ), axis: new Vector3( 0, 1, 0 ), wind, velocity: new Vector3(), inflation: Math.max( 0, 1 - F.rollT ), ground: ( x, z ) => this.groundAt( x, z ), landed: true } );

			}

			if ( u >= 1 ) {

				this._flying = null;
				this.heading = F.yaw;
				this.play( 'cheer', { fade: 0.25 } );
				this.wait( 2.2 ).then( () => { this.play( 'idle', { fade: 0.4 } ); if ( ! F.keepCanopy ) this.clearCanopy(); F.resolve(); } );

			}

		}

	}

	async celebrate( seconds = 2.5 ) {

		this.play( 'cheer', { fade: 0.2 } );
		await this.wait( seconds );
		this.play( 'idle', { fade: 0.4 } );

	}

}

function lerpScalar( a, b, u ) {

	return a + ( b - a ) * u;

}
