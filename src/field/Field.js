import { Vector3, Color, Quaternion, Matrix4, MathUtils } from '../engine/math/index.js';
import { GPU } from '../engine/gpu/GPU.js';
import { FrameUniforms, G } from '../engine/render/Frame.js';
import { SunShadows } from '../engine/render/Shadows.js';
import { DEPTH_FORMAT } from '../engine/render/SceneRenderer.js';
import { Engine } from './core/Engine.js';
import { SceneRenderer, LAYERS } from './core/SceneRenderer.js';
import { Atmosphere, SUN_ILLUMINANCE } from './sky/Atmosphere.js';
import { Sky } from './sky/Sky.js';
import { SkyProClouds } from './sky/SkyProClouds.js';
import { Environment } from './sky/Environment.js';
import { solarPosition } from './sky/Solar.js';
import { TerrainData } from './world/TerrainData.js';
import { TerrainGPU } from './world/TerrainGPU.js';
import { prepareAerial } from './world/terrain/Aerial.js';
import { Terrain } from './world/Terrain.js';
import { installGroundBounce } from './materials/GroundBounce.js';
import { Underwater } from './post/Underwater.js';
import { AirHaze } from './post/AirHaze.js';
import { PostFX } from './post/PostFX.js';
import { updateCameraVelocity, resetCameraVelocity } from './post/CameraVelocity.js';
import { Vegetation } from './world/Vegetation.js';
import { Rain } from './Rain.js';
import { Pad } from './Pad.js';
import { RocketActor } from './RocketActor.js';
import { Plume } from './Plume.js';
import { ClusterPlumes } from './ClusterPlumes.js';
import { Smoke } from './Smoke.js';
import { Breakup } from './Breakup.js';
import { Chute, createCanopy } from './Chute.js';
import { Cameras } from './Cameras.js';
import { SAMPLE_STRIDE, S } from '../physics/sample.js';

// The launch field: a temperate meadow under Tidewater's sky, clouds, haze, shadows and post chain.
//
//   const field = new Field( canvas );
//   await field.init( environment );     // contracts.js Environment
//   field.setEnvironment( env );         // sun (NOAA), clouds, haze, rain, wind
//
// The Field owns the frame loop (requestAnimationFrame), the GPU resources and the adaptive
// resolution ladder. Everything else (pad, rocket, plume, smoke, chute, cameras) is a system that
// registers with `addUpdate( fn )` or draws into `field.scene`.

const HAZE_BASE = 0.55; // AirHaze.density 1 = about 20 km visibility; a dry temperate day is clearer

export const DEFAULT_ENVIRONMENT = {
	altitude: 50, temperature: 291, pressure: 101000, humidity: 0.5, windSpeed: 3, windFrom: 0.8, gustiness: 0.25,
	cloud: 0.35, rain: 0, sun: { latitude: 45, dayOfYear: 170, hour: 13 },
};

const _color = new Color();

export class Field {

	constructor( canvas ) {

		this.canvas = canvas;
		this.engine = new Engine( canvas );
		this.env = null;
		this.updates = [];
		this.listeners = new Map();
		this.timeScale = 1;
		this.paused = false;
		this.running = false;
		this.time = 0;
		this.rainLevel = 0;
		this.rainTarget = 0;
		this.wet = 0; // wetness of the ground, follows rain slowly
		this.sunOverride = null;
		this.exposure = 0.55;
		this.quality = { scale: 1, auto: true, target: 1 / 60 };
		this._frameMs = 16;
		this._slow = 0;
		this._fast = 0;
		this._raf = 0;
		this._last = 0;
		this.cpuMs = 0;
		this.flight = null;
		this.launch = null;
		this.pendingModel = null;
		this.rocketLength = 0.7;

	}

	// ------------------------------------------------------------------ boot

	// onStage( name ) is told when each stage starts; this.timings keeps the milliseconds per stage
	async init( env = DEFAULT_ENVIRONMENT, onStage = null ) {

		const timings = this.timings = [];
		let cur = null, t0 = performance.now();
		const stage = ( name ) => {

			const n = performance.now();
			if ( cur ) timings.push( { name: cur, ms: n - t0 } );
			cur = name; t0 = n;
			if ( name && onStage ) { onStage( name ); return new Promise( ( r ) => requestAnimationFrame( () => setTimeout( r, 0 ) ) ); } // let the loader paint before the heavy part

		};

		await stage( 'graphics' );
		const engine = this.engine;
		await engine.init();
		const aerialP = prepareAerial(); // the orthophoto, trees and heights download while the sky builds
		await stage( 'sky' );
		const { scene, camera } = engine;
		this.scene = scene;
		this.camera = camera;
		camera.near = 0.1;
		camera.far = 80000;
		camera.updateProjectionMatrix();
		G.seaLevel.value = - 40; // datum below the lowest ground: haze and bounce measure heights from it
		G.cameraUnderwater.value = 0;

		this.atmosphere = new Atmosphere( engine );
		this.sky = new Sky( this.atmosphere );
		this.clouds = new SkyProClouds( engine, this.atmosphere );
		if ( this.clouds.ready ) await this.clouds.ready;
		this.sky.clouds = this.clouds;
		await stage( 'land' );

		this.shadows = new SunShadows( { size: 2048, splits: [ 10, 60, 400 ], lightMargin: 200, normalBias: [ 0.015, 0.06, 0.3 ], bias: 0.00002 } );
		this.shadows.layerMask = ( 1 << LAYERS.OPAQUE ) | ( 1 << LAYERS.TRANSPARENT );
		this.environment = new Environment( engine, scene, this.sky );

		this.aerial = await aerialP;
		this.terrainData = new TerrainData();
		this.terrainGPU = new TerrainGPU( this.terrainData );
		this.terrain = new Terrain( { scene, terrainData: this.terrainData, terrainGPU: this.terrainGPU, renderer: engine } );
		installGroundBounce( { terrain: this.terrainGPU, clouds: this.clouds } );

		await stage( 'scene' );
		this.sceneRenderer = new SceneRenderer( engine.meshRenderer, scene, camera );
		if ( this.sky.background ) this.sceneRenderer.background = this.sky.background;
		this.terrain.mesh.staticVelocity = true;
		this.vegetation = new Vegetation( { scene, terrain: this.terrainData } );
		this.rain = new Rain( this );
		this.pad = new Pad( this, { motorDiameterMm: 18 } );
		this.rocket = new RocketActor( this );
		this.plume = new Plume( this );
		this.clusterPlumes = new ClusterPlumes( this ); // one flame per lit motor of a cluster mount
		this.smoke = new Smoke( this );
		this.crash = new Breakup( this );
		this.chute = new Chute( this );
		this.monkeyRig = null;
		this.cameras = new Cameras( this );
		this.cameras.set( 'chase' );
		this.cameras.blend = 1;
		this.rocket.setVisible( false );

		this.underwater = new Underwater( { depthTexture: this.sceneRenderer.sceneRT.depthTexture, maskTexture: this.sceneRenderer.waterMaskTexture } );
		this.haze = new AirHaze( {
			depthTexture: this.sceneRenderer.sceneRT.depthTexture, underwater: this.underwater, atmosphere: this.atmosphere,
			sky: this.sky, clouds: this.clouds, terrain: this.terrainGPU, csm: this.shadows,
		} );
		this.post = new PostFX( engine, { sceneRenderer: this.sceneRenderer, camera, underwater: this.underwater, clouds: this.clouds, sunDir: this.atmosphere.sunDir, haze: this.haze } );
		G.exposure.value = this.exposure * ( 1 + ( this.overcastLevel || 0 ) * 1.6 );

		this.setEnvironment( env );
		this.cameras.track( new Vector3( 0, 0.4, 0 ), new Quaternion(), 0.7 );
		engine.onResize.push( () => this.post && this.setRenderScale( this.quality.scale ) );
		await stage( 'shaders' );
		await this.precompile();
		stage( null );
		return this;

	}

	async precompile() {

		const mr = this.engine.meshRenderer;
		if ( ! this.post._built ) {

			this.post._build();
			this.post._outW = 0;

		}

		await GPU.pipelinesReady();
		mr.precompiling = true;
		try {

			this.step( 1 / 60 );

		} catch ( e ) {

			console.warn( 'precompile failed', e );

		}

		mr.precompiling = false;
		await GPU.pipelinesReady();
		await GPU.queue.onSubmittedWorkDone();
		for ( let i = 0; i < 2; i ++ ) {

			this.step( 1 / 60 );
			await GPU.queue.onSubmittedWorkDone();

		}

	}

	// ------------------------------------------------------------------ environment

	// env: contracts.js Environment. Optional extras: env.sun.direction ( Vector3-like, overrides the
	// solar position ), env.sun.elevation / env.sun.azimuth ( degrees, azimuth clockwise from north ).
	setEnvironment( env ) {

		this.env = env = { ...DEFAULT_ENVIRONMENT, ...env, sun: { ...DEFAULT_ENVIRONMENT.sun, ...( env.sun || {} ) } };
		const sun = env.sun;
		if ( sun.direction ) this.sunOverride = new Vector3( sun.direction.x, sun.direction.y, sun.direction.z ).normalize();
		else if ( Number.isFinite( sun.elevation ) ) {

			const el = MathUtils.degToRad( sun.elevation ), az = MathUtils.degToRad( sun.azimuth ?? 180 );
			this.sunOverride = new Vector3( Math.sin( az ) * Math.cos( el ), Math.sin( el ), - Math.cos( az ) * Math.cos( el ) ).normalize();

		} else this.sunOverride = null;
		const dir = this.sunOverride || solarPosition( sun.latitude, sun.dayOfYear, sun.hour );
		this._sunTarget = dir;

		// wind: the direction it blows TOWARD, (x east, z south) as the grass, smoke and clouds read it
		const to = env.windFrom + Math.PI;
		G.windDir.value.set( Math.sin( to ), - Math.cos( to ) );
		G.windSpeed.value = env.windSpeed;
		this.windVector = new Vector3( Math.sin( to ) * env.windSpeed, 0, - Math.cos( to ) * env.windSpeed ); // m/s at 10 m, same as the physics wind

		// clouds: fair-weather cumulus up to a solid deck; the drift is the wind aloft
		const cover = MathUtils.clamp( env.cloud, 0, 1 );
		this.clouds.coverage.value = cover <= 0.02 ? 0 : 0.3 + Math.min( cover, 0.6 ) * 0.5;
		this.overcastLevel = MathUtils.smoothstep( cover, 0.55, 0.95 );
		this.sky.overcast.value = this.overcastLevel;
		this.clouds.driftSpeed = Math.max( 1.5, env.windSpeed * 1.8 + 2 );

		// haze: humidity and rain thicken it; a sunny dry day is clear
		this.rainLevel = MathUtils.clamp( env.rain, 0, 1 );
		this.rainTarget = this.rainLevel;
		this.haze.density.value = HAZE_BASE * ( 0.6 + env.humidity * 1.1 ) * ( 1 + this.rainLevel * 2.2 ) * ( 1 + cover * 0.25 );
		this.haze.enabled.value = 1;

		this.applySun( true );
		this.emit( 'environment', env );

	}

	// the key light, sky colour and night flag from the sun direction (tidewater App.updateSun)
	applySun( immediate = false ) {

		const dir = this._sunTarget;
		this.atmosphere.sunDir.value.copy( dir );
		const night = MathUtils.smoothstep( - dir.y, 0.02, 0.18 );
		G.night.value = night;
		this.sky.starIntensity.value = night;
		const moon = new Vector3( - dir.x, Math.abs( dir.y ) * 0.8 + 0.25, - dir.z ).normalize();
		this.sky.moonDir.value.copy( moon );
		G.sunDir.value.copy( dir.y > - 0.07 ? dir : moon );

	}

	applyAtmosphereReadback() {

		const a = this.atmosphere;
		if ( ! a.sunTransmittance ) return;
		const sunTrue = a.sunDir.value;
		const sunUp = sunTrue.y > - 0.07;
		const T = a.sunTransmittance;
		const horizonFade = MathUtils.smoothstep( sunTrue.y, - 0.03, 0.02 );
		// rain and overcast take the direct beam out (the clouds shadow-feed already handles patches)
		const direct = ( 1 - this.rainLevel * 0.55 ) * ( 1 - ( this.overcastLevel || 0 ) * 0.97 );
		if ( sunUp ) _color.setRGB( T[ 0 ], T[ 1 ], T[ 2 ] ).multiplyScalar( SUN_ILLUMINANCE * horizonFade * direct );
		else _color.setRGB( 0.6, 0.7, 1.0 ).multiplyScalar( 0.12 * G.night.value );
		G.sunColor.value.copy( _color );
		const irr = a.skyIrradiance;
		const nightAmb = 0.012 * G.night.value;
		const oc = this.overcastLevel || 0;
		const lumI = irr[ 0 ] * 0.2126 + irr[ 1 ] * 0.7152 + irr[ 2 ] * 0.0722;
		// low sun: the dome lights the ground far more than the bare irradiance integral says (scattered
		// light from the whole bright horizon band), so lift it as the sun nears and passes the horizon
		const low = 1 + 1.4 * MathUtils.smoothstep( - sunTrue.y, - 0.12, 0.06 ) * ( 1 - oc );
		G.skyIrradiance.value.setRGB( MathUtils.lerp( irr[ 0 ] * low, lumI * 1.5, oc ) + nightAmb * 0.6, MathUtils.lerp( irr[ 1 ] * low, lumI * 1.55, oc ) + nightAmb * 0.7, MathUtils.lerp( irr[ 2 ] * low, lumI * 1.62, oc ) + nightAmb );
		const lumH = ( a.horizon[ 0 ] * 0.2126 + a.horizon[ 1 ] * 0.7152 + a.horizon[ 2 ] * 0.0722 ) * 0.5;
		G.horizonColor.value.setRGB( MathUtils.lerp( a.horizon[ 0 ], lumH, oc ), MathUtils.lerp( a.horizon[ 1 ], lumH, oc ), MathUtils.lerp( a.horizon[ 2 ], lumH * 1.04, oc ) );

	}


	// ------------------------------------------------------------------ rocket and flight

	// model: contracts.js RocketModel
	setRocket( model ) {

		this.model = model;
		this.rocket.setRocket( model );
		this.rocketLength = model.spec ? model.spec.length : this.rocketLength;
		this.noseId = null;
		let best = - Infinity;
		for ( const p of model.parts ) if ( p.role === 'nose' && p.assembled && p.assembled[ 13 ] > best ) { best = p.assembled[ 13 ]; this.noseId = p.id; }
		this.rocketRadius = model.spec ? model.spec.refRadius : 0.025;
		this.cameras.rocketRadius = this.rocketRadius;
		this.rocket.setVisible( true );
		this.placeOnPad();

	}

	setPartPose( id, mat4 ) {

		this.rocket.setPartPose( id, mat4 );

	}

	placeOnPad() {

		const p = this.pad.rodBase();
		this.rocket.setPose( p, new Quaternion() );
		this.cameras.resetTrack();
		this.cameras.track( p, new Quaternion(), this.rocketLength );

	}

	// result: FlightResult. launch (optional): { parachute: { diameter }, monkey: { canopy }, motorDiameterMm }
	play( result, launch = null ) {

		this.stop();
		this.launch = launch;
		const n = Math.floor( result.samples.length / SAMPLE_STRIDE );
		if ( n < 2 ) return;
		const diam = ( launch && launch.parachute && launch.parachute.diameter ) || 0.45;
		this.chute.setup( { chuteDiameter: Math.max( 0.2, diam ), kind: 'parachute', cordLength: Math.max( 0.3, this.rocketLength * 0.8 ) } );
		if ( launch && launch.motorDiameterMm ) this.pad.setMotorDiameter( launch.motorDiameterMm );
		let thrustMax = 1;
		for ( let i = 0; i < n; i ++ ) thrustMax = Math.max( thrustMax, result.samples[ i * SAMPLE_STRIDE + S.thrust ] );
		this.plume.setMotor( { thrustN: thrustMax, diameterMm: ( launch && launch.motorDiameterMm ) || 18 } );
		const ev = ( type ) => result.events.find( ( e ) => e.type === type );
		this.flight = {
			result, n, t: 0, duration: ( n - 1 ) * result.dt, events: [ ...result.events ].sort( ( a, b ) => a.t - b.t ), next: 0,
			ejectedAt: ( ev( 'ejection' ) || ev( 'deploy' ) || { t: Infinity } ).t, landedAt: ( ev( 'landing' ) || { t: Infinity } ).t,
			ended: false, landQuat: null, spark: false, scorch: 0,
		};
		// the physics lands on a flat ground at the pad's height; the meadow rolls. Through the descent the whole flight is lifted by the
		// terrain's rise from the pad to where it comes to rest (a few cm over tens of seconds, never seen), so it touches down on the
		// grass that is drawn there and not above or inside it
		{

			const F = this.flight, d = result.samples, e = ( n - 1 ) * SAMPLE_STRIDE, g = this.terrainData;
			const t0 = ( ev( 'apogee' ) || { t: 0 } ).t, t1 = Number.isFinite( F.landedAt ) ? F.landedAt : F.duration;
			F.liftH = g.heightAt( d[ e + S.x ], d[ e + S.z ] ) - g.heightAt( d[ S.x ], d[ S.z ] );
			F.liftT0 = Math.min( t0, t1 ); F.liftT1 = Math.max( t1, F.liftT0 + 1e-3 );

		}
		this._chuteDiam = diam;
		this.cameras.focus = null;
		// the camera in use stays as it is: its place, and tracking or free look, are hers to change
		this.emit( 'play', result );

	}

	stop() {

		this.crash.clear();
		this.flight = null;
		this.cameras.focus = null;
		this.cameras.resetTrack(); // whatever the rocket is set to next is a new place, not a step in a flight
		this.smoke.clear();
		this.plume.update( 0.016, { burning: false, thrust: 0, position: new Vector3(), direction: new Vector3( 0, - 1, 0 ), speed: 0 } );
		this.clusterPlumes.stop();
		this.chute.update( 0.016, { ejected: false } );
		if ( this.noseId ) this.rocket.setPartPose( this.noseId, null );
		this.pad.setScorch( 0 );
		if ( this.monkeyRig ) { this.scene.remove( this.monkeyRig.group ); this.monkeyRig = null; }
		if ( this.model ) this.placeOnPad();

	}

	_sample( r, t, out ) {

		const f = Math.max( 0, Math.min( ( this.flight.n - 1 ) - 1e-6, t / r.dt ) );
		const i = Math.floor( f ), k = f - i;
		const a = i * SAMPLE_STRIDE, b = a + SAMPLE_STRIDE, d = r.samples;
		const L = ( o ) => d[ a + o ] + ( d[ b + o ] - d[ a + o ] ) * k;
		out.pos.set( L( S.x ), L( S.y ) + this._lift( t ), L( S.z ) );
		out.vel.set( L( S.vx ), L( S.vy ), L( S.vz ) );
		out.q.set( d[ a + S.qx ], d[ a + S.qy ], d[ a + S.qz ], d[ a + S.qw ] ).slerp( new Quaternion( d[ b + S.qx ], d[ b + S.qy ], d[ b + S.qz ], d[ b + S.qw ] ), k );
		out.thrust = L( S.thrust );
		out.chute = L( S.chute );
		out.burning = d[ a + S.burning ] > 0.5;

	}

	// the terrain lift at flight time t (see startFlight): eased in from apogee to the landing
	_lift( t ) {

		const F = this.flight;
		if ( ! F || ! F.liftH ) return 0;
		const u = Math.max( 0, Math.min( 1, ( t - F.liftT0 ) / ( F.liftT1 - F.liftT0 ) ) );
		return F.liftH * u * u * ( 3 - 2 * u );

	}

	// the simulated recovery track (nose cone, knot, cord ends, tensions) at time t: out is filled, false before the track starts
	_recovery( r, t, out ) {

		const rc = r.recovery;
		if ( ! rc ) return false;
		const f = t / r.dt - rc.i0;
		if ( f < -1 ) return false; // one sample of slack: the ejection event is stamped inside the sample before the first track row
		const u = Math.max( 0, Math.min( rc.n - 1 - 1e-6, f ) ), i = Math.floor( u ), k = u - i, S = rc.stride, d = rc.data, a = i * S, b = a + S;
		const L = ( o ) => d[ a + o ] + ( d[ b + o ] - d[ a + o ] ) * k;
		out.origin.set( L( 1 ), L( 2 ), L( 3 ) );
		out.q.set( d[ a + 4 ], d[ a + 5 ], d[ a + 6 ], d[ a + 7 ] ).slerp( new Quaternion( d[ b + 4 ], d[ b + 5 ], d[ b + 6 ], d[ b + 7 ] ), k );
		out.knot.set( L( 8 ), L( 9 ), L( 10 ) );
		out.canopy.set( L( 21 ), L( 22 ), L( 23 ) );
		out.airAttach.set( L( 11 ), L( 12 ), L( 13 ) );
		out.noseAttach.set( L( 14 ), L( 15 ), L( 16 ) );
		out.TA = L( 17 ); out.TB = L( 18 ); out.lA = L( 19 ); out.lB = L( 20 );
		out.l0A = rc.params.cord.l0A; out.l0B = rc.params.cord.l0B;
		const h = this._lift( t );
		for ( const v of [ out.origin, out.knot, out.canopy, out.airAttach, out.noseAttach ] ) v.y += h;
		return true;

	}

	flightStep( dt ) {

		const F = this.flight;
		this.pad.fuse.update( dt );
		if ( ! F ) {

			// idle: the plume and smoke still age out
			this.plume.update( dt, { burning: false, thrust: 0, position: new Vector3(), direction: new Vector3( 0, - 1, 0 ), speed: 0 } );
			this.smoke.update( dt );
			const q = this.rocket.group.quaternion;
			this.cameras.track( this.rocket.group.position, q, this.rocketLength );
			return;

		}

		const sdt = dt * this.timeScale;
		F.t = Math.min( F.duration, F.t + sdt );
		const s = this._s || ( this._s = { pos: new Vector3(), vel: new Vector3(), q: new Quaternion() } );
		this._sample( F.result, F.t, s );
		const pad = this.pad;
		const groundY = this.terrainData.heightAt( s.pos.x, s.pos.z );
		const axis = new Vector3( 0, 1, 0 ).applyQuaternion( s.q );
		let pos = s.pos.clone(), q = s.q.clone();
		// the sim carries the pose through ejection and deploy (the body swings round to hang from the cord): render it as is
		// landing: tip over to lie on the grass
		if ( F.t >= F.landedAt && ! ( F.result.recovery && F.result.recovery.touchdown ) ) { // a simulated touchdown carries its own tip over

			if ( ! F.landQuat ) {

				const h = new Vector3( axis.x, 0, axis.z );
				if ( h.lengthSq() < 1e-3 ) h.set( this.windVector.x, 0, this.windVector.z );
				h.normalize();
				F.landQuat = new Quaternion().setFromUnitVectors( new Vector3( 0, 1, 0 ), h );
				F.landFrom = q.clone();
				F.landPos = pos.clone();

			}

			const k = Math.min( 1, ( F.t - F.landedAt ) / 0.8 );
			const e = k * k * ( 3 - 2 * k );
			q = F.landFrom.clone().slerp( F.landQuat, e );
			pos = F.landPos.clone();
			const ax = new Vector3( 0, 1, 0 ).applyQuaternion( q );
			const nose = pos.clone().addScaledVector( ax, this.rocketLength );
			const gy = this.terrainData.heightAt( pos.x, pos.z ) + this.rocketRadius;
			pos.y += Math.max( 0, gy - Math.min( pos.y, nose.y ) );

		}

		this.crash.drive( F, sdt, pos, q ); // a ballistic landing breaks up: the physics pieces replace the tip over
		this.rocket.setPose( pos, q );
		const ax = new Vector3( 0, 1, 0 ).applyQuaternion( q );
		this.cameras.thrust = s.thrust;
		this.cameras.simDt = sdt;
		const cf = this.crash.framing(); // while a crash plays out the tracking cameras hold the debris, not the frozen pose
		this.cameras.debris = !! cf;
		// a wreck: the cameras frame the middle of an upright pose, so the pose is shifted down and that middle is the wreck itself
		if ( cf ) this.cameras.track( cf.pos.clone().addScaledVector( new Vector3( 0, 1, 0 ), - cf.length * 0.5 ), new Quaternion(), cf.length, cf.vel ); else this.cameras.track( pos, q, this.rocketLength, s.vel ); // cf.vel keeps the operator off the wide pad shot and the chase camera above the debris

		// events
		while ( F.next < F.events.length && F.events[ F.next ].t <= F.t + 1e-6 ) {

			const e = F.events[ F.next ++ ];
			if ( e.type === 'ignition' ) {

				const base = pad.rodBase();
				this.smoke.padBlast( base );
				pad.fuse.ignite();
				this.plume.igniterSpark( base.clone().add( new Vector3( 0, 0.012, 0 ) ) ); // one burst, at the nozzle

			}

			if ( e.type === 'ejection' || e.type === 'deploy' ) this.smoke.puff( pos.clone().addScaledVector( ax, this.rocketLength * 0.85 ), 1 );
			this.emit( e.type, e );

		}

		// motor
		const nozzle = pos.clone().addScaledVector( ax, - 0.005 );
		const dir = ax.clone().multiplyScalar( - 1 );
		const state = { burning: s.thrust > 0.01 || ( this._burn( F, s ) ), thrust: s.thrust, position: nozzle, direction: dir, speed: s.vel.length() };
		const cl = F.result.detail && F.result.detail.cluster;
		if ( cl ) { this.plume.update( sdt, { ...state, burning: false, thrust: 0 } ); this.clusterPlumes.update( sdt, F.t, cl, pos, q, state.speed, this.launch && this.launch.motorDiameterMm ); } else this.plume.update( sdt, state );
		this.smoke.emit( state );
		this.smoke.update( sdt );
		if ( state.burning ) {

			F.scorch = Math.min( 1, F.scorch + sdt * 0.5 );
			if ( s.pos.y - groundY < 3 ) this.pad.setScorch( F.scorch );

		}

		// recovery
		const ejected = F.t >= F.ejectedAt;
		const rs = this._rs || ( this._rs = { origin: new Vector3(), q: new Quaternion(), knot: new Vector3(), canopy: new Vector3(), airAttach: new Vector3(), noseAttach: new Vector3() } );
		if ( ejected && this._recovery( F.result, F.t, rs ) ) {

			// the simulated recovery: the nose cone is its own body on the shock cord, the canopy hangs from the knot
			this.chute.update( sdt, { sim: rs, ejected: true, inflation: s.chute, wind: this.windAt( rs.knot.y - groundY ), velocity: s.vel, landed: F.t >= F.landedAt } );
			const cf = this.cameras.focus || ( this.cameras.focus = { pos: new Vector3(), size: 0 } );
			cf.pos.copy( this.chute.attach ).addScaledVector( this.chute._axis, ( this._chuteDiam || 0.45 ) * 0.7 );
			cf.size = this._chuteDiam || 0.45;
			if ( this.noseId ) {

				this.rocket.group.updateMatrixWorld( true );
				const inv = new Matrix4().copy( this.rocket.group.matrixWorld ).invert();
				const noseAssembled = new Matrix4().fromArray( this.model.parts.find( ( p ) => p.id === this.noseId ).assembled );
				this.rocket.setPartPose( this.noseId, inv.multiply( new Matrix4().compose( rs.origin, rs.q, new Vector3( 1, 1, 1 ) ) ).multiply( noseAssembled ) );

			}

		} else if ( ejected ) {

			// the nose cone leaves the airframe: it hangs on the cord from the chute
			const bodyTop = pos.clone().addScaledVector( ax, this.rocketLength * 0.9 );
			const noseStart = pos.clone().addScaledVector( ax, this.rocketLength );
			this.chute.update( sdt, {
				noseCone: { position: noseStart, quaternion: q }, body: { position: bodyTop, quaternion: q }, ejected: true,
				inflation: s.chute, wind: this.windAt( pos.y - groundY ), velocity: s.vel, landed: F.t >= F.landedAt,
			} );
			const cf = this.cameras.focus || ( this.cameras.focus = { pos: new Vector3(), size: 0 } );
			cf.pos.copy( this.chute.attach ).addScaledVector( this.chute._axis, ( this._chuteDiam || 0.45 ) * 0.7 );
			cf.size = this._chuteDiam || 0.45;
			if ( this.noseId ) {

				const nt = this.chute.noseConeTransform();
				const m = new Matrix4().compose( nt.position, nt.quaternion, new Vector3( 1, 1, 1 ) );
				this.rocket.group.updateMatrixWorld( true );
				const inv = new Matrix4().copy( this.rocket.group.matrixWorld ).invert();
				const noseAssembled = new Matrix4().fromArray( this.model.parts.find( ( p ) => p.id === this.noseId ).assembled );
				// the nose part's own offset along the axis: its base sits at the cord end
				const local = inv.multiply( m );
				this.rocket.setPartPose( this.noseId, local.multiply( new Matrix4().makeTranslation( 0, - ( noseAssembled.elements[ 13 ] ), 0 ).multiply( noseAssembled ).multiply( new Matrix4() ) ) );

			}

		}

		if ( F.result.monkey ) this._monkey( F );
		if ( ! F.ended && F.t >= F.duration ) { F.ended = true; this.emit( 'end', F.result ); }

	}

	_burn( F, s ) {

		return false;

	}

	windAt( h ) {

		return this.windVector.clone().multiplyScalar( Math.pow( Math.max( h, 1 ) / 10, 1 / 7 ) );

	}

	_monkey( F ) {

		const m = F.result.monkey;
		if ( F.t < m.tRelease ) return;
		const k = Math.min( m.samples.length / 7 - 2, Math.max( 0, ( F.t - m.tRelease ) / m.dt ) );
		const i = Math.floor( k ), f = k - i, d = m.samples;
		const L = ( o ) => d[ i * 7 + o ] + ( d[ ( i + 1 ) * 7 + o ] - d[ i * 7 + o ] ) * f;
		if ( ! this.monkeyRig ) {

			const kind = ( this.launch && this.launch.monkey && this.launch.monkey.canopy ) || 'parachute';
			const rig = createCanopy( { kind, diameter: kind === 'umbrella' ? 0.7 : 0.5 } );
			this.scene.add( rig.group );
			this.monkeyRig = rig;

		}

		const pos = new Vector3( L( 0 ), L( 1 ), L( 2 ) ), vel = new Vector3( L( 3 ), L( 4 ), L( 5 ) );
		const gy = this.terrainData.heightAt( pos.x, pos.z );
		this.monkeyRig.update( 1 / 60 * this.timeScale, {
			attach: pos, axis: new Vector3( 0, 1, 0 ), wind: this.windAt( pos.y - gy ), velocity: vel, inflation: L( 6 ),
			ground: ( x, z ) => this.terrainData.heightAt( x, z ), landed: pos.y - gy < 0.3,
		} );

	}

	cycleCamera() {

		return this.cameras.cycle();

	}

	setCamera( name ) {

		this.cameras.set( name );

	}

	// ------------------------------------------------------------------ events and updates

	on( type, fn ) {

		if ( ! this.listeners.has( type ) ) this.listeners.set( type, new Set() );
		this.listeners.get( type ).add( fn );
		return () => this.listeners.get( type ).delete( fn );

	}

	emit( type, data ) {

		const set = this.listeners.get( type );
		if ( set ) for ( const fn of set ) fn( data );

	}

	// fn( dt, field ): run every frame before the scene is drawn. Returns a remover.
	addUpdate( fn ) {

		this.updates.push( fn );
		return () => {

			const i = this.updates.indexOf( fn );
			if ( i >= 0 ) this.updates.splice( i, 1 );

		};

	}

	setTimeScale( s ) {

		if ( s !== this.timeScale ) this.cameras.cut();
		this.timeScale = s;
		this.emit( 'timescale', s );

	}

	// ------------------------------------------------------------------ frame

	start() {

		if ( this.running ) return;
		this.running = true;
		this._last = performance.now();
		const loop = ( now ) => {

			if ( ! this.running ) return;
			this._raf = requestAnimationFrame( loop );
			const dt = Math.min( 0.1, Math.max( 0, ( now - this._last ) / 1000 ) );
			this._last = now;
			this.step( dt );

		};

		this._raf = requestAnimationFrame( loop );

	}

	stopLoop() {

		this.running = false;
		cancelAnimationFrame( this._raf );

	}

	// one frame; dt is real seconds (the systems scale it by timeScale themselves where it matters)
	step( dt ) {

		const t0 = performance.now();
		GPU.beginFrame();
		FrameUniforms.fields.frameIndex.value = GPU.frame;
		G.dt.value = dt;
		G.time.value += dt;
		this.time += dt;
		this.wet += ( this.rainLevel - this.wet ) * ( 1 - Math.exp( - dt / ( this.rainLevel > this.wet ? 25 : 240 ) ) );
		this.terrain.params.wet.value = this.wet;

		for ( const fn of this.updates.slice() ) fn( dt, this );
		this.applySun();
		this.atmosphere.update( dt, this.camera.position.y );
		this.applyAtmosphereReadback();
		this.clouds.update( dt, this.camera );
		this.environment.update( dt );
		this.flightStep( dt );
		this.cameras.update( dt );
		this.camera.updateMatrixWorld( true );
		// after the camera moved: after a cut the tiles and the vegetation belong to the new view this very frame, not the last one
		this.terrain.update( this.camera );
		this.vegetation.update( dt, this.camera );
		this.rain.intensity = this.rain.intensity + ( this.rainTarget - this.rain.intensity ) * ( 1 - Math.exp( - dt / 3 ) );
		this.rain.update( dt, this.camera );
		this.post.lens.update( dt, false, this.rain.intensity );
		G.exposure.value = this.exposure;

		this.camera.updateMatrixWorld();
		if ( this.cameras.cutPending ) { this.cameras.cutPending = false; this.post.resetHistory(); resetCameraVelocity(); this.cuts = ( this.cuts || 0 ) + 1; }
		updateCameraVelocity( this.camera );
		if ( this.post.flare ) {

			this.post.flare.setDepthHeight( this.sceneRenderer.sceneRT.height );
			this.post.flare.update( this.camera, dt, { aboveWater: true } );

		}

		// the temporal upscaler smears transparent effects that carry no motion vectors: FXAA while a smoke trail is alive
		const wantAA = 'taa';
		if ( this.post.aaMode !== wantAA && ! this.forceAA ) this.post.aaMode = wantAA;
		this.post.beginFrame();
		this.underwater.updateCamera( this.camera );
		this.shadows.render( this.scene, this.engine.meshRenderer, this.shadows.update( this.camera, G.sunDir.value ) );
		this.sceneRenderer.render();
		if ( this.post.flare ) this.post.flare.kernel.dispatch( 1 );
		this.post.render();
		this.post.endFrame();
		GPU.submit();
		this.cpuMs = this.cpuMs * 0.95 + ( performance.now() - t0 ) * 0.05;
		this.adapt( dt );

	}

	/** frame cost with the GPU awaited after every frame (not capped by the display): ms per frame, for the loop stopped mid flight */
	async benchmark( frames = 90, dt = 1 / 60 ) {

		await GPU.queue.onSubmittedWorkDone();
		const out = [];
		for ( let i = 0; i < frames; i ++ ) {

			const t0 = performance.now();
			this.step( dt );
			await GPU.queue.onSubmittedWorkDone();
			out.push( performance.now() - t0 );

		}

		return out;

	}

	// Adaptive resolution: the temporal upscaler reconstructs the output, so the internal scale steps down (0.5 at the lowest)
	// when frames run long and back up when they keep the display's pace. A display capped at 60 Hz never shows a frame under
	// 16.7 ms, so "keeping pace" (not "headroom") is what lets it recover. A step up that fails is not tried again for 30 s, so
	// a machine at its limit does not flip between two scales. On the pad nothing moves: it only drops under 30 fps.
	adapt( dt ) {

		const q = this.quality;
		this._frameMs = this._frameMs * 0.92 + dt * 1000 * 0.08;
		if ( ! q.auto || ! this.running ) return;
		const now = performance.now();
		const limit = this.flight ? 19 : 34;
		if ( this._frameMs > limit ) { this._slow ++; this._fast = 0; } else if ( this._frameMs < 17.6 ) { this._fast ++; this._slow = 0; } else { this._slow = 0; this._fast = 0; }
		if ( this._slow > 45 && q.scale > 0.5 ) {

			this._failScale = q.scale; this._failAt = now;
			this.setRenderScale( q.scale - 0.05 ); this._slow = 0;

		} else if ( this._fast > 60 && q.scale < 1 ) {

			this._fast = 0;
			const next = q.scale + 0.05;
			if ( this._failScale && next >= this._failScale - 1e-6 && now - this._failAt < 30000 ) return;
			this.setRenderScale( next );

		}

	}

	setRenderScale( v ) {

		const scale = MathUtils.clamp( Math.round( v * 20 ) / 20, 0.5, 1 );
		this.quality.scale = scale;
		this.post.setScale( scale );
		this.clouds.resolutionScale = scale;

	}

	resize( w = 0, h = 0 ) {

		this.engine.resize( w, h );

	}

	dispose() {

		this.stopLoop();
		this.updates.length = 0;
		this.listeners.clear();

	}

}
