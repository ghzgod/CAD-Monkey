import { Vector3, Color, MathUtils } from './engine/math/index.js';
import { GPU } from './engine/gpu/GPU.js';
import { FrameUniforms, G } from './engine/render/Frame.js';
import { SunShadows } from './engine/render/Shadows.js';
import { Engine } from './field/core/Engine.js';
import { SceneRenderer, LAYERS } from './field/core/SceneRenderer.js';
import { Atmosphere, SUN_ILLUMINANCE } from './field/sky/Atmosphere.js';
import { Sky } from './field/sky/Sky.js';
import { SkyProClouds } from './field/sky/SkyProClouds.js';
import { Environment } from './field/sky/Environment.js';
import { TerrainData } from './field/world/TerrainData.js';
import { TerrainGPU } from './field/world/TerrainGPU.js';
import { prepareAerial } from './field/world/terrain/Aerial.js';
import { Terrain } from './field/world/Terrain.js';
import { installGroundBounce } from './field/materials/GroundBounce.js';
import { Underwater } from './field/post/Underwater.js';
import { AirHaze } from './field/post/AirHaze.js';
import { PostFX } from './field/post/PostFX.js';
import { updateCameraVelocity, resetCameraVelocity } from './field/post/CameraVelocity.js';
import { Vegetation } from './field/world/Vegetation.js';
import { Rain } from './field/Rain.js';
import { sun } from '../physics.js';
import { Items, loadFacade } from './items.js';
import { createMonkey } from './monkey/driver.js';
import { createTown, townTrees, townInfo } from './town.js';

// The launch field drawn by the Tidewater realism pipeline: Atmosphere, Sky, volumetric clouds, CDLOD terrain with
// the meadow grass, photographic trees, cascaded sun shadows, GTAO, aerial haze, temporal upscale and ACES. The
// app's own mesh list is drawn lit inside the same frame (items.js). Same surface contract as renderer.js:
//   const surface = attachField( gpu, canvas );  await surface.meadow();
//   const project = surface.render( { eye, target, origin, s, list, fov, time, wind, up, moving } );
// Coordinates in are z-up meters relative to the floating origin; the world is y-up, absolute.

const HAZE_BASE = 0.55;
const _color = new Color();
const up = ( p, o ) => [ p[ 0 ] + o[ 0 ], p[ 2 ] + o[ 2 ], - ( p[ 1 ] + o[ 1 ] ) ];

class TwField {

	constructor( canvas ) {

		this.canvas = canvas;
		this.engine = new Engine( canvas );
		this.ready = false;
		this.rainLevel = 0;
		this.wet = 0;
		this.time = 0;
		this.quality = { scale: 1, auto: true };
		this._frameMs = 16;
		this._slow = 0;
		this._fast = 0;
		this.running = true;
		this.flight = true;
		this.exposure = 0.55;
		this.overcastLevel = 0;
		this.windVector = new Vector3( 2, 0, 0 );
		this._sun = new Vector3( 0, 1, 0 );
		this._env = '';
		this._last = 0;
		this._eye = new Vector3();
		this.trees = null;
		this.frames = 0;

	}

	async init() {

		const engine = this.engine;
		await engine.init();
		const aerialP = prepareAerial();
		const facadeP = loadFacade( ( import.meta.env && import.meta.env.BASE_URL ) || './' );
		const { scene, camera } = engine;
		this.scene = scene;
		this.camera = camera;
		camera.near = 0.03;
		camera.far = 80000;
		camera.updateProjectionMatrix();
		G.seaLevel.value = - 40;
		G.cameraUnderwater.value = 0;
		G.windDir.value.set( 1, 0 );

		this.atmosphere = new Atmosphere( engine );
		this.sky = new Sky( this.atmosphere );
		this.clouds = new SkyProClouds( engine, this.atmosphere );
		if ( this.clouds.ready ) await this.clouds.ready;
		this.sky.clouds = this.clouds;

		this.shadows = new SunShadows( { size: 2048, splits: [ 10, 60, 400 ], lightMargin: 200, normalBias: [ 0.015, 0.06, 0.3 ], bias: 0.00002 } );
		this.shadows.layerMask = ( 1 << LAYERS.OPAQUE ) | ( 1 << LAYERS.TRANSPARENT );
		this.environment = new Environment( engine, scene, this.sky );

		this.aerial = await aerialP;
		this.terrainData = new TerrainData();
		this.terrainGPU = new TerrainGPU( this.terrainData );
		this.terrain = new Terrain( { scene, terrainData: this.terrainData, terrainGPU: this.terrainGPU, renderer: engine } );
		installGroundBounce( { terrain: this.terrainGPU, clouds: this.clouds } );

		this.sceneRenderer = new SceneRenderer( engine.meshRenderer, scene, camera );
		if ( this.sky.background ) this.sceneRenderer.background = this.sky.background;
		this.terrain.mesh.staticVelocity = true;
		this.vegetation = new Vegetation( { scene, terrain: this.terrainData, trees: this.treeRecords( this.trees ) } );
		this.rain = new Rain( this );
		this.items = new Items( scene, await facadeP );
		this.town = await createTown( this );
		if ( townInfo.loaded ) this.terrain.startImagery();
		this.monkey = await createMonkey( this, { base: ( import.meta.env && import.meta.env.BASE_URL ) || './' } );

		this.underwater = new Underwater( { depthTexture: this.sceneRenderer.sceneRT.depthTexture, maskTexture: this.sceneRenderer.waterMaskTexture } );
		this.haze = new AirHaze( {
			depthTexture: this.sceneRenderer.sceneRT.depthTexture, underwater: this.underwater, atmosphere: this.atmosphere,
			sky: this.sky, clouds: this.clouds, terrain: this.terrainGPU, csm: this.shadows,
		} );
		this.post = new PostFX( engine, { sceneRenderer: this.sceneRenderer, camera, underwater: this.underwater, clouds: this.clouds, sunDir: this.atmosphere.sunDir, haze: this.haze } );
		engine.onResize.push( () => this.post && this.setRenderScale( this.quality.scale ) );
		this.haze.enabled.value = 1;
		await this.precompile();
		this.ready = true;

	}

	// app tree positions ( z-up x, y ) to world records ( y-up )
	treeRecords( t ) {

		const out = [];
		if ( ! t ) return out;
		const kinds = {
			conifer: { conifer: true, species: [ 'cedar_a', 'cedar_b' ] },
			shade: { conifer: false, species: [ 'bur_oak', 'bur_oak_b', 'hackberry' ] },
			walnut: { conifer: false, species: [ 'hackberry', 'hackberry_b', 'bur_oak' ] },
			stone: { conifer: false, species: [ 'hackberry_b', 'osage_orange' ] },
		};
		// yard trees by species; cut drops the photo's own trunk below the crown, where the climbable mesh trunk stands
		const species = { spruce: [ 'cedar_b' ], cypress: [ 'cedar_b' ], oak: [ 'bur_oak', 'bur_oak_b' ], elm: [ 'siberian_elm', 'hackberry' ], magnolia: [ 'osage_orange' ], birch: [ 'cottonwood' ] };
		if ( t.trees ) for ( const k of t.trees ) out.push( { x: k.x, y: 0, z: - k.y, h: k.h, w: k.crown * 2, ...( kinds[ k.kind ] || kinds.shade ), ...( species[ k.sp ] ? { species: species[ k.sp ], cut: k.crownBase * 0.85 } : {} ) } );
		else for ( const [ x, y ] of t.firs || [] ) out.push( { x, y: 0, z: - y, h: 9, w: 5.5, conifer: true } );
		const dims = { walnut: [ 9, 5.6 ], stone: [ 4.6, 3.8 ] };
		for ( const [ x, y, r, kind ] of t.orchard || [] ) {

			const d = dims[ kind ] || [ 6, 5.5 ], k = 1 + ( ( r ?? 0.5 ) - 0.5 ) * 0.16;
			out.push( { x, y: 0, z: - y, h: d[ 0 ] * k, w: d[ 1 ] * k, ...( kinds[ kind ] || kinds.walnut ) } );

		}
		for ( const [ x, y ] of t.birches || [] ) out.push( { x, y: 0, z: - y, h: 6.5, w: 3.4, conifer: false } );
		if ( this.townTreesOn !== false ) for ( const k of townTrees ) out.push( { x: k.x, y: 0, z: - k.y, h: k.h, w: k.crown * 2, ...( kinds[ k.kind ] || kinds.shade ) } );
		return out;

	}

	place( trees ) {

		this.trees = trees;
		if ( this.vegetation ) {

			this.vegetation.setTrees( this.aerial.trees, this.treeRecords( trees ) );

		}

	}

	async precompile() {

		const mr = this.engine.meshRenderer;
		if ( ! this.post._built ) {

			this.post._build();
			this.post._outW = 0;

		}

		await GPU.pipelinesReady();
		const tri = new Float32Array( [ 0, 0, 0, 1, 0, 0, 0, 1, 0 ] );
		const m = { elements: [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ] };
		const dummy = [ 0, 5, 10, 15 ].map( ( k ) => ( { p: tri, matrix: m, color: '#ffffff', alpha: k === 5 ? 0.5 : 1, kind: k } ) );
		this.items.update( dummy, [ 0, 0, 0 ] );
		this._warm = { pose: 'idle', pos: [ 1, 0, 0 ], heading: 0, release: - 1, t: 0, warm: true, helmet: { from: 'head', to: 'head', u: 1, spot: [ 1.5, 0, 0 ], yaw: 0 }, pad: { pos: [ 3, 0, 0 ], stand: 1, az: 3.35 } };
		mr.precompiling = true;
		try {

			this.step( 1 / 60, { eye: [ 0, 0, 1.6 ], target: [ 1, 0, 1.6 ], origin: [ 0, 0, 0 ], up: [ 0, 0, 1 ], fov: 0.9, s: { cloud: 28, haze: 22, rain: 0, wind: 2, lat: 39, day: 168, hour: 15 }, wind: 2 } );

		} catch ( e ) {

			console.warn( 'precompile failed', e );

		}

		mr.precompiling = false;
		await GPU.pipelinesReady();
		await GPU.queue.onSubmittedWorkDone();
		for ( let i = 0; i < 2; i ++ ) {

			this.step( 1 / 60, { eye: [ 0, 0, 1.6 ], target: [ 1, 0, 1.6 ], origin: [ 0, 0, 0 ], up: [ 0, 0, 1 ], fov: 0.9, s: { cloud: 28, haze: 22, rain: 0, wind: 2, lat: 39, day: 168, hour: 15 }, wind: 2 } );
			await GPU.queue.onSubmittedWorkDone();

		}

		this.items.update( [], [ 0, 0, 0 ] );
		this._warm = null;

	}

	// sun, clouds, haze, rain and wind from the app's state
	setWeather( s, wind ) {

		const key = `${ s.cloud }|${ s.haze }|${ s.rain }|${ wind }`;
		const sd = sun( s );
		this._sun.set( sd[ 0 ], sd[ 2 ], - sd[ 1 ] ).normalize();
		if ( key === this._env ) return;
		this._env = key;
		const cover = MathUtils.clamp( ( s.cloud ?? 0 ) / 100, 0, 1 );
		this.rainLevel = MathUtils.clamp( ( s.rain ?? 0 ) / 100, 0, 1 );
		G.windDir.value.set( 1, 0 );
		G.windSpeed.value = wind;
		this.windVector.set( wind, 0, 0 );
		this.clouds.coverage.value = cover <= 0.02 ? 0 : 0.3 + Math.min( cover, 0.6 ) * 0.5;
		this.overcastLevel = MathUtils.smoothstep( cover, 0.55, 0.95 );
		this.sky.overcast.value = this.overcastLevel;
		this.clouds.driftSpeed = Math.max( 1.5, wind * 1.8 + 2 );
		this.haze.density.value = HAZE_BASE * ( 0.6 + ( ( s.haze ?? 22 ) / 100 ) * 2.5 ) * ( 1 + this.rainLevel * 2.2 ) * ( 1 + cover * 0.25 );

	}

	applySun() {

		const dir = this._sun;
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
		const direct = ( 1 - this.rainLevel * 0.55 ) * ( 1 - ( this.overcastLevel || 0 ) * 0.97 );
		if ( sunUp ) _color.setRGB( T[ 0 ], T[ 1 ], T[ 2 ] ).multiplyScalar( SUN_ILLUMINANCE * horizonFade * direct );
		else _color.setRGB( 0.6, 0.7, 1.0 ).multiplyScalar( 0.12 * G.night.value );
		G.sunColor.value.copy( _color );
		const irr = a.skyIrradiance;
		const nightAmb = 0.012 * G.night.value;
		const oc = this.overcastLevel || 0;
		const lumI = irr[ 0 ] * 0.2126 + irr[ 1 ] * 0.7152 + irr[ 2 ] * 0.0722;
		const low = 1 + 1.4 * MathUtils.smoothstep( - sunTrue.y, - 0.12, 0.06 ) * ( 1 - oc );
		G.skyIrradiance.value.setRGB( MathUtils.lerp( irr[ 0 ] * low, lumI * 1.5, oc ) + nightAmb * 0.6, MathUtils.lerp( irr[ 1 ] * low, lumI * 1.55, oc ) + nightAmb * 0.7, MathUtils.lerp( irr[ 2 ] * low, lumI * 1.62, oc ) + nightAmb );
		const lumH = ( a.horizon[ 0 ] * 0.2126 + a.horizon[ 1 ] * 0.7152 + a.horizon[ 2 ] * 0.0722 ) * 0.5;
		G.horizonColor.value.setRGB( MathUtils.lerp( a.horizon[ 0 ], lumH, oc ), MathUtils.lerp( a.horizon[ 1 ], lumH, oc ), MathUtils.lerp( a.horizon[ 2 ], lumH * 1.04, oc ) );

	}

	// one frame; v: the render() arguments
	step( dt, v ) {

		const cam = this.camera;
		const o = v.origin || [ 0, 0, 0 ];
		this.setWeather( v.s, v.wind ?? 2 );
		const e = up( v.eye, o ), t = up( v.target, o );
		const u = v.up ? ( Array.isArray( v.up ) ? v.up : [ v.up.x, v.up.y, v.up.z ] ) : [ 0, 0, 1 ];
		const cut = this._eye.distanceToSquared( _c.set( e[ 0 ], e[ 1 ], e[ 2 ] ) ) > 400;
		this._eye.set( e[ 0 ], e[ 1 ], e[ 2 ] );
		cam.position.set( e[ 0 ], e[ 1 ], e[ 2 ] );
		cam.up.set( u[ 0 ], u[ 2 ], - u[ 1 ] );
		cam.lookAt( t[ 0 ], t[ 1 ], t[ 2 ] );
		const fov = MathUtils.radToDeg( v.fov || 0.55 );
		const near = v.near || 0.03;
		if ( Math.abs( cam.fov - fov ) > 1e-6 || cam.near !== near ) { cam.fov = fov; cam.near = near; cam.updateProjectionMatrix(); }

		GPU.beginFrame();
		FrameUniforms.fields.frameIndex.value = GPU.frame;
		G.dt.value = dt;
		G.time.value += dt;
		this.time += dt;
		this.wet += ( this.rainLevel - this.wet ) * ( 1 - Math.exp( - dt / ( this.rainLevel > this.wet ? 25 : 240 ) ) );
		this.terrain.params.wet.value = this.wet;

		this.applySun();
		this.atmosphere.update( dt, cam.position.y );
		this.applyAtmosphereReadback();
		this.clouds.update( dt, cam );
		this.environment.update( dt );
		cam.updateMatrixWorld( true );
		this.items.update( v.list || [], o );
		this.monkey.update( v.monkey || this._warm || null, dt );
		this.terrain.update( cam );
		this.vegetation.update( dt, cam );
		this.rain.intensity = this.rain.intensity + ( this.rainLevel - this.rain.intensity ) * ( 1 - Math.exp( - dt / 3 ) );
		this.rain.update( dt, cam );
		this.post.lens.update( dt, false, this.rain.intensity );
		G.exposure.value = this.exposure;

		cam.updateMatrixWorld();
		if ( cut ) { this.post.resetHistory(); resetCameraVelocity(); }
		updateCameraVelocity( cam );
		if ( this.post.flare ) {

			this.post.flare.setDepthHeight( this.sceneRenderer.sceneRT.height );
			this.post.flare.update( cam, dt, { aboveWater: true } );

		}

		if ( this.post.aaMode !== 'taa' ) this.post.aaMode = 'taa';
		this.post.beginFrame();
		this.underwater.updateCamera( cam );
		this.shadows.render( this.scene, this.engine.meshRenderer, this.shadows.update( cam, G.sunDir.value ) );
		this.sceneRenderer.render();
		if ( this.post.flare ) this.post.flare.kernel.dispatch( 1 );
		this.post.render();
		this.post.endFrame();
		GPU.submit();
		this.adapt( dt );

	}

	adapt( dt ) {

		const q = this.quality;
		this._frameMs = this._frameMs * 0.92 + dt * 1000 * 0.08;
		if ( ! q.auto ) return;
		const now = performance.now();
		if ( this._frameMs > 19 ) { this._slow ++; this._fast = 0; } else if ( this._frameMs < 17.6 ) { this._fast ++; this._slow = 0; } else { this._slow = 0; this._fast = 0; }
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

	render( v ) {

		const c = this.canvas;
		const now = performance.now();
		const dt = this._last ? Math.min( 0.1, ( now - this._last ) / 1000 ) : 1 / 60;
		this._last = now;
		if ( c.clientWidth !== this.engine.cssWidth || c.clientHeight !== this.engine.cssHeight ) this.engine.resize();
		this.step( dt, v );
		if ( ++ this.frames === 2 ) c.dataset.ready = 'true';
		const cam = this.camera, o = v.origin || [ 0, 0, 0 ];
		const f = 1 / Math.tan( ( v.fov || 0.55 ) / 2 ), aspect = c.clientWidth / Math.max( 1, c.clientHeight );
		const inv = cam.matrixWorldInverse.elements;
		const w = c.clientWidth, h = c.clientHeight;
		return ( p ) => {

			const a = up( p, o );
			const x = inv[ 0 ] * a[ 0 ] + inv[ 4 ] * a[ 1 ] + inv[ 8 ] * a[ 2 ] + inv[ 12 ];
			const y = inv[ 1 ] * a[ 0 ] + inv[ 5 ] * a[ 1 ] + inv[ 9 ] * a[ 2 ] + inv[ 13 ];
			const z = inv[ 2 ] * a[ 0 ] + inv[ 6 ] * a[ 1 ] + inv[ 10 ] * a[ 2 ] + inv[ 14 ];
			const k = - z || 1e-6;
			return [ ( x * f / aspect / k + 1 ) * w / 2, ( 1 - y * f / k ) * h / 2 ];

		};

	}

}

const _c = new Vector3();

export function attachField( gpu, canvas ) {

	let tw = ! gpu.software && ! gpu.cpu && navigator.gpu ? new TwField( canvas ) : null;
	let base = tw ? null : gpu.attach( canvas );
	window.__tw = tw;
	const fallback = ( why ) => {


		console.warn( 'tidewater field unavailable, using the plain renderer', why );
		tw = null;
		base = gpu.attach( canvas );

	};

	return {
		get busy() { return base ? base.busy : false; },
		get all() { return !! tw && tw.ready; },
		get field() { return tw; },
		place( trees ) {

			if ( tw ) tw.place( trees );

		},
		async meadow() {

			if ( tw ) {

				try {

					await tw.init();
					return;

				} catch ( e ) {

					fallback( e );

				}

			}

			return gpu.meadow();

		},
		render( v ) {

			if ( base ) return base.render( v );
			if ( ! tw.ready ) return () => [ 0, 0 ];
			try {

				return tw.render( v );

			} catch ( e ) {

				fallback( e );
				return base.render( v );

			}

		},
		close() {

			if ( base ) base.close();
			if ( tw ) tw.running = false;

		},
	};

}
