import { Group, Mesh, Vector3, Quaternion, Matrix4, MathUtils } from '../engine/index.js';
import { CylinderGeometry } from '../engine/geometry/index.js';
import { Material } from '../engine/render/Material.js';
import { SkinnedModel, skinnedMaterial } from '../engine/render/Skinning.js';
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

export const CLIPS = [ 'idle', 'run', 'walk', 'crouch-work', 'key-turn', 'press-button', 'cheer', 'climb-on', 'grip-ride', 'jump-off', 'freefall-tumble', 'canopy-hang', 'steer', 'land-roll', 'forage', 'sit-look', 'scratch', 'stand-tall', 'startle' ];

const GRIP = { chestY: 0.63, bodyZ: 0.09, handUp: 0.15, footDown: 0.36 }; // where the clinging body sits relative to the group origin
const HANG_Y = 0.76; // group origin below the canopy handle in canopy-hang
// Measured in Blender from the keyed clips (tools/monkey/author_actions.py writes them into the glTF animation extras);
// these are the fallback if the file carries none. speed = stride / cycle: the root-space speed of a planted foot.
const GAIT_FALLBACK = { walk: { stride_m: 0.2769, cycle_s: 0.6667 }, run: { stride_m: 0.4577, cycle_s: 0.4 } };
const KMAX = { walk: 1.3, run: 1.0 }; // playback-rate ceiling per gait (walk cadence may rise, the stance stays foot-locked)
const RAMP = 0.2; // s to reach full playback rate and ground speed
const D2R = Math.PI / 180;
const VISOR_SURFACE = /* wgsl */`
	let vN = normalize( s.normal );
	let vV = normalize( in.V );
	let vf = pow( 1.0 - clamp( abs( dot( vN, vV ) ), 0.0, 1.0 ), 3.5 );
	let vH = normalize( normalize( frame.sunDir ) + vV );
	let vs = pow( max( dot( vN, vH ), 0.0 ), 140.0 );
	s.albedo = vec3f( 0.82, 0.92, 1.0 );
	s.alpha = clamp( 0.03 + 0.55 * vf + 0.7 * vs, 0.0, 0.85 );
	s.roughness = 0.05;
	s.metalness = 0.0;
	s.emissive += vec3f( 0.55, 0.75, 1.0 ) * vf * 0.35 + frame.sunColor * vs * 0.12;
`;
const LOOK_YAW = 70 * D2R, LOOK_PITCH = 75 * D2R;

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
		this.gaits = {};
		this._loco = { k: 0, clip: null };
		this._moveResolve = null;
		this._look = { target: null, w: 0, yaw: 0, pitch: 0, turn: false, turnRate: 3.5 };
		this._life = null;
		this._scene = 0;
		this._watching = false;
		this.faceLocal = new Vector3( 0, 0, 1 );

	}

	// ------------------------------------------------------------------ setup

	async load( url = import.meta.env.BASE_URL + 'models/monkey/capuchin.glb', { baseUrl = import.meta.env.BASE_URL + 'models/monkey/', furShells = 32 } = {} ) {

		const gltf = await loadGLB( url );
		const model = this.model = await SkinnedModel.create( gltf );
		for ( const m of model.materials ) m.underwaterLighting = 'lite';
		this._makeVisor( model );
		this._tintHelmet( model );
		this.ik = new LimbIK( model );
		this.ik.plant = ( x, z ) => {

			if ( this.riding || this._flying ) return null;
			const w = _v3.set( x, 0, z ).applyMatrix4( this.root.matrixWorld );
			return this.groundAt( w.x, w.z ) - this.root.position.y;

		};

		this._readGaits( gltf );
		this._installLook();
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
		this._updateLook( dt );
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

	// the helmet visor: clear polycarbonate, no refraction, a thin Fresnel rim and a soft sun glint
	_makeVisor( model ) {

		for ( const mesh of model.meshes ) {

			if ( mesh.name !== 'skinned:Visor' ) continue;
			const mat = skinnedMaterial( { name: 'visor', joints: model.joints, jointBuffer: model.jointBuffer, surface: VISOR_SURFACE, roughness: 0.05, metalness: 0 } );
			mat.transparent = true; mat.blending = 'normal'; mat.depthWrite = false; mat.underwaterLighting = 'lite'; mat.needsUpdate = true;
			mesh.material = mat;
			mesh.castShadow = false;
			mesh.renderOrder = 5;
			this.visor = mesh;

		}

	}

	// the loader does not pass glTF base colour factors on: the ring is brushed silver
	_tintHelmet( model ) {

		for ( const mesh of model.meshes ) {

			if ( mesh.name === 'skinned:HelmetRing' ) mesh.material.color = [ 0.78, 0.80, 0.84 ];

		}

	}

	// stride, cycle and ground speed of a locomotion clip, from its glTF animation extras
	_readGaits( gltf ) {

		for ( const name of [ 'walk', 'run' ] ) {

			const an = ( gltf.json.animations || [] ).find( ( x ) => x.name === name );
			const e = ( an && an.extras ) || GAIT_FALLBACK[ name ];
			this.gaits[ name ] = { stride: e.stride_m, cycle: e.cycle_s, speed: e.stride_m / e.cycle_s };

		}

	}

	// walk or run to a world point on the ground; resolves on arrival. Ground speed is the clip's own stance speed
	// (stride / cycle) times the playback rate, so planted feet do not slide. Both ramp over RAMP seconds, the
	// heading turns at turnRate rad/s, and he slows into the last few centimetres.
	moveTo( p, { run = false, stop = 0.03, turnRate = 5 } = {} ) {

		this.cancelMove( true );
		return new Promise( ( resolve ) => {

			const clip = run ? 'run' : 'walk', g = this.gaits[ clip ], kmax = KMAX[ clip ], top = g.speed * kmax;
			const loco = this._loco;
			if ( loco.clip !== clip ) loco.k = loco.clip ? Math.min( loco.k, kmax ) : 0;
			loco.clip = clip;
			const layer = this.play( clip, { fade: 0.2, speed: Math.max( 0.05, loco.k ) } );
			this._moveResolve = resolve;
			this.mover = ( dt ) => {

				const r = this.root.position;
				const dx = p.x - r.x, dz = p.z - r.z, d = Math.hypot( dx, dz );
				if ( d <= stop ) { this.cancelMove(); this.play( 'idle', { fade: 0.3 } ); return; }
				const want = Math.atan2( dx, dz );
				const dy = MathUtils.euclideanModulo( want - this.heading + Math.PI, Math.PI * 2 ) - Math.PI;
				this.heading += Math.sign( dy ) * Math.min( Math.abs( dy ), turnRate * dt );
				// target rate: full, less in a sharp turn, easing out over the last 0.12 s of travel
				let kt = kmax;
				if ( Math.abs( dy ) > 1.0 ) kt = Math.min( kt, 0.3 * kmax );
				if ( d < top * 0.12 ) kt = Math.min( kt, Math.max( 0.15, d / ( top * 0.12 ) ) * kmax );
				loco.k += MathUtils.clamp( kt - loco.k, - dt / RAMP * kmax, dt / RAMP * kmax );
				const l = layer.target === 1 ? layer : this.model.layers.find( ( x ) => x.clip.name === clip && x.target === 1 );
				if ( l ) l.speed = Math.max( 0.05, loco.k );
				const step = Math.min( d, loco.k * g.speed * dt );
				r.x += Math.sin( this.heading ) * step; r.z += Math.cos( this.heading ) * step;
				r.y = this.groundAt( r.x, r.z );
				this.root.quaternion.setFromAxisAngle( _v1.set( 0, 1, 0 ), this.heading );

			};

		} );

	}

	// abandon the walk in progress (its promise resolves so callers do not hang)
	cancelMove( keepSpeed = false ) {

		this.mover = null;
		if ( ! keepSpeed ) this._loco.k = 0;
		const r = this._moveResolve;
		this._moveResolve = null;
		if ( r ) r();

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
	async ride( attachFn, { radius = 0.018, clock = null, instant = false } = {} ) {

		this.stopLife();
		const t0 = this.t;
		const now = () => clock ? clock() : this.t - t0;
		const f0 = attachFn( now() );
		const R = f0.radius || radius;
		if ( instant ) {

			// already clinging when the field opens: no walk up, no climb
			this.cancelMove();
			this.riding = { attachFn, now, grip: { radius: R, blend: 1 }, R, climb: null };
			this.play( 'grip-ride', { fade: 0.01 } );
			this._rideFrame();
			this.root.updateMatrixWorld( true );
			return;

		}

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
		if ( ! this.riding || this.riding.grip !== grip ) return; // let go ( or reset ) during the climb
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
		const off = { handL: 0.016, handR: 0.016, footL: 0.02, footR: 0.02 };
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

	// target: a world-space Vector3, a function returning one, an Object3D, or null to let the head go.
	// turn: also swing the body round toward it once the head is past about 20 degrees
	lookAt( target, { turn = false, turnRate = 3.5 } = {} ) {

		const L = this._look;
		L.target = target && target.isObject3D ? () => target.getWorldPosition( new Vector3() ) : target;
		L.turn = turn && !! target;
		L.turnRate = turnRate;

	}

	_lookPoint( out ) {

		const t = this._look.target;
		const v = typeof t === 'function' ? t() : t;
		return v ? out.copy( v ) : null;

	}

	_updateLook( dt ) {

		const L = this._look, m = this.model;
		const w = this._lookPoint( _v2 );
		if ( ! w || this.riding || this._flying ) { L.w += ( 0 - L.w ) * ( 1 - Math.exp( - dt * 6 ) ); if ( L.w < 1e-3 ) L.w = 0; return; }
		const h = this.bones.head * 16, W = m.world;
		this.root.updateMatrixWorld( true );
		const d = this.root.worldToLocal( w ).sub( _v1.set( W[ h + 12 ], W[ h + 13 ], W[ h + 14 ] ) );
		const yaw = Math.atan2( d.x, d.z ), pit = Math.atan2( d.y, Math.hypot( d.x, d.z ) );
		const k = 1 - Math.exp( - dt * 9 );
		L.yaw += ( MathUtils.clamp( yaw, - LOOK_YAW, LOOK_YAW ) - L.yaw ) * k;
		L.pitch += ( MathUtils.clamp( pit, - LOOK_PITCH, LOOK_PITCH ) - L.pitch ) * k;
		L.w += ( 1 - L.w ) * ( 1 - Math.exp( - dt * 6 ) );
		if ( L.turn && ! this.mover && Math.abs( yaw ) > 0.35 ) {

			this.heading += Math.sign( yaw ) * Math.min( Math.abs( yaw ) - 0.2, L.turnRate * dt );
			this.root.quaternion.setFromAxisAngle( _v1.set( 0, 1, 0 ), this.heading );

		}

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

	// ------------------------------------------------------------------ capuchin life on the field
	//
	// A capuchin on open ground does not work: he wanders and forages, sits and watches, scratches, stands tall on
	// his hind legs with the tail up to look about, and glances at what moves. startLife() runs that loop;
	// notify( event, data ) interrupts it with the rocket's events:
	//   'ignition'  data.position: the noise. Flinch, crouch, turn to it, scurry a few metres off, watch.
	//   'liftoff'   data.target: Vector3 or () => Vector3, the rocket. Stands up and tracks it with head and body.
	//   'apogee'    keeps tracking (starts it if liftoff was missed).
	//   'landing'   data.position: where it came down. Looks, turns, walks toward it, then resumes his day.
	// He stays out of minDist of every avoid point (the pad and the controller).

	startLife( { center = new Vector3(), minDist = 2.1, maxDist = 5.0, avoid = null } = {} ) {

		this.stopLife();
		const L = this._life = { center, minDist, maxDist, avoid, hold: false, last: '' };
		this._lifeLoop( L );

	}

	stopLife() {

		if ( ! this._life ) return;
		this._life = null;
		this._scene ++;
		this.cancelMove();
		this.lookAt( null );

	}

	_avoid( L ) {

		const a = L.avoid ? ( typeof L.avoid === 'function' ? L.avoid() : L.avoid ) : [ L.center ];
		const out = a.map( ( p ) => ( p.isObject3D ? p.getWorldPosition( new Vector3() ) : p ) );
		if ( this.controller ) out.push( this._ctrlPoint( this.controller, 'base' ) );
		return out;

	}

	// is the straight path a -> b at least `r` from every avoid point?
	_clear( L, a, b, r ) {

		for ( const c of this._avoid( L ) ) {

			const abx = b.x - a.x, abz = b.z - a.z, l2 = abx * abx + abz * abz || 1e-9;
			const t = MathUtils.clamp( ( ( c.x - a.x ) * abx + ( c.z - a.z ) * abz ) / l2, 0, 1 );
			if ( Math.hypot( a.x + abx * t - c.x, a.z + abz * t - c.z ) < r ) return false;

		}

		return true;

	}

	// a nearby spot on the grass, outside the keep-out circles and with a clear path to it
	_pickSpot( L, near, lo = 0.6, hi = 1.8 ) {

		const cur = this.root.position;
		const startOutside = this._clear( L, cur, cur, L.minDist - 0.05 );
		for ( let i = 0; i < 40; i ++ ) {

			const a = Math.random() * Math.PI * 2, d = lo + Math.random() * ( hi - lo );
			const p = new Vector3( ( near || cur ).x + Math.cos( a ) * d, 0, ( near || cur ).z + Math.sin( a ) * d );
			const rc = Math.hypot( p.x - L.center.x, p.z - L.center.z );
			if ( rc > L.maxDist || rc < L.minDist ) continue;
			if ( ! this._clear( L, p, p, L.minDist ) ) continue;
			if ( startOutside && ! this._clear( L, cur, p, L.minDist - 0.05 ) ) continue;
			return p;

		}

		// nowhere sensible nearby (or he starts inside a circle): head for a point on the ring
		const a = Math.atan2( cur.z - L.center.z, cur.x - L.center.x );
		return new Vector3( L.center.x + Math.cos( a ) * ( L.minDist + 0.4 ), 0, L.center.z + Math.sin( a ) * ( L.minDist + 0.4 ) );

	}

	_lwait( L, sec ) {

		const end = this.t + sec;
		return this.until( () => this.t >= end || this._life !== L || L.hold );

	}

	_rocketPoint() {

		const r = this.field.rocket;
		if ( r && r.group ) return r.group.getWorldPosition( new Vector3() ).add( new Vector3( 0, 0.5, 0 ) );
		return new Vector3( 0, 0.5, 0 );

	}

	_glanceTarget() {

		const c = this.field.camera;
		return c && Math.random() < 0.4 ? c.position.clone() : this._rocketPoint();

	}

	async _lifeLoop( L ) {

		const acts = { wander: 3, forage: 3, sit: 2, scratch: 1, tall: 1, glance: 2 };
		while ( this._life === L ) {

			if ( L.hold ) { await this.until( () => ! L.hold || this._life !== L ); continue; }
			// opened inside a keep-out circle: walk out of it first
			if ( ! this._clear( L, this.root.position, this.root.position, L.minDist - 0.1 ) ) { L.last = 'exit'; await this._walkTo( L, this._pickSpot( L, null, 0.8, 2.2 ) ); continue; }
			const names = Object.keys( acts ).filter( ( k ) => k !== L.last );
			let r = Math.random() * names.reduce( ( a, k ) => a + acts[ k ], 0 ), pick = names[ 0 ];
			for ( const k of names ) { r -= acts[ k ]; if ( r <= 0 ) { pick = k; break; } }
			L.last = pick;
			try { await this[ '_b_' + pick ]( L ); } catch ( e ) { console.warn( 'monkey life', e ); await this.wait( 0.5 ); }

		}

	}

	async _walkTo( L, p ) {

		await this.moveTo( p, { run: false, stop: 0.04 } );

	}

	async _b_wander( L ) {

		this.lookAt( null );
		const p = this._pickSpot( L, null, 0.8, 2.2 );
		if ( this._life !== L || L.hold ) return;
		await this._walkTo( L, p );
		if ( this._life !== L || L.hold ) return;
		this.play( 'idle', { fade: 0.3 } );
		await this._lwait( L, 0.8 + Math.random() * 1.6 );

	}

	async _b_forage( L ) {

		this.lookAt( null );
		const p = this._pickSpot( L, null, 0.3, 1.0 );
		if ( this._life !== L || L.hold ) return;
		await this._walkTo( L, p );
		if ( this._life !== L || L.hold ) return;
		this.play( 'forage', { fade: 0.4 } );
		await this._lwait( L, 4 + Math.random() * 5 );

	}

	async _b_sit( L ) {

		this.lookAt( null );
		this.cancelMove();
		this.play( 'sit-look', { fade: 0.6 } );
		await this._lwait( L, 7 + Math.random() * 6 );

	}

	async _b_scratch( L ) {

		this.lookAt( null );
		this.play( 'scratch', { fade: 0.5 } );
		await this._lwait( L, 3 + Math.random() * 2.5 );

	}

	async _b_tall( L ) {

		this.lookAt( null );
		this.play( 'stand-tall', { fade: 0.5 } );
		await this._lwait( L, 4 + Math.random() * 3 );

	}

	async _b_glance( L ) {

		this.play( 'idle', { fade: 0.4 } );
		await this._lwait( L, 0.4 );
		this.lookAt( this._glanceTarget() );
		await this._lwait( L, 1.6 + Math.random() * 1.6 );
		this.lookAt( null );
		await this._lwait( L, 0.6 );

	}

	// run one scripted scene with the daily loop held; a newer scene or stopLife() cancels it
	async _runScene( fn, { resume = true } = {} ) {

		const id = ++ this._scene, L = this._life;
		this.cancelMove();
		if ( L ) L.hold = true;
		const live = () => this._scene === id;
		try { await fn( live ); } finally {

			if ( live() ) {

				this.lookAt( null );
				if ( L && this._life === L && resume ) { this.play( 'idle', { fade: 0.4 } ); L.hold = false; }

			}

		}

	}

	notify( event, data = {} ) {

		if ( this.riding || this._flying ) return;
		const pos = ( v ) => ( typeof v === 'function' ? v() : v );
		if ( event === 'ignition' ) this._runScene( ( live ) => this._startle( live, pos( data.position ) || this._rocketPoint() ) );
		else if ( event === 'liftoff' || event === 'apogee' ) {

			if ( event === 'apogee' && this._watching ) return;
			this._watching = true;
			this._runScene( async ( live ) => {

				const tgt = data.target || data.position || ( () => this._rocketPoint() );
				this.cancelMove();
				this.play( 'stand-tall', { fade: 0.35 } );
				this.lookAt( tgt, { turn: true } );
				await this.until( () => ! live() );

			}, { resume: false } );
			this.wait( 28 ).then( () => { if ( this._watching ) { this._watching = false; this._resumeLife(); } } );

		} else if ( event === 'landing' ) {

			this._watching = false;
			this._runScene( ( live ) => this._landing( live, pos( data.position ) ) );

		}

	}

	_resumeLife() {

		const L = this._life;
		if ( ! L ) return;
		this._scene ++;
		this.lookAt( null );
		this.play( 'idle', { fade: 0.4 } );
		L.hold = false;

	}

	async _startle( live, noise ) {

		const L = this._life;
		this.lookAt( noise );
		this.play( 'startle', { fade: 0.05, loop: false } );
		await this.wait( 0.1 );
		if ( ! live() ) return;
		this.turnTo( noise.x, noise.z, 0.5 );
		await this.wait( 0.9 );
		if ( ! live() ) return;
		// a few metres off, away from the noise (never into a keep-out circle)
		const cur = this.root.position, away = new Vector3( cur.x - noise.x, 0, cur.z - noise.z );
		if ( away.lengthSq() < 1e-4 ) away.set( 0, 0, 1 );
		away.normalize();
		const reach = 2.0 + Math.random() * 1.2;
		let dest = new Vector3( cur.x + away.x * reach, 0, cur.z + away.z * reach );
		if ( L && ( ! this._clear( L, dest, dest, L.minDist ) || Math.hypot( dest.x - L.center.x, dest.z - L.center.z ) > L.maxDist + 1.5 ) ) dest = this._pickSpot( L, null, 0.5, 1.5 );
		this.lookAt( null );
		await this.moveTo( dest, { run: true, stop: 0.05 } );
		if ( ! live() ) return;
		this.turnTo( noise.x, noise.z, 0.4 );
		this.play( 'crouch-work', { fade: 0.3 } );
		this.lookAt( noise );
		await this.wait( 1.8 );

	}

	async _landing( live, point ) {

		const L = this._life;
		if ( ! point ) return;
		this.play( 'stand-tall', { fade: 0.4 } );
		this.lookAt( point, { turn: true } );
		await this.wait( 2.2 );
		if ( ! live() ) return;
		const cur = this.root.position, to = new Vector3( point.x - cur.x, 0, point.z - cur.z ), dist = to.length();
		if ( dist > 1.0 && dist < 14 ) {

			to.normalize();
			let dest = new Vector3( point.x - to.x * 0.7, 0, point.z - to.z * 0.7 );
			if ( L && ! this._clear( L, dest, dest, L.minDist ) ) dest = null;
			if ( dest ) await this.moveTo( dest, { run: dist > 4, stop: 0.05 } );
			if ( ! live() ) return;

		}

		this.play( 'sit-look', { fade: 0.5 } );
		await this.wait( 2.5 );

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
