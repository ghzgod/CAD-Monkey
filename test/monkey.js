import { GPU } from '../src/engine/gpu/GPU.js';
import { Vector3, Color, Quaternion } from '../src/engine/math/index.js';
import { Scene, PerspectiveCamera, OrthographicCamera, Mesh, Group } from '../src/engine/scene/index.js';
import { PlaneGeometry, CylinderGeometry } from '../src/engine/geometry/index.js';
import { Material } from '../src/engine/render/Material.js';
import { MeshRenderer } from '../src/engine/render/MeshRenderer.js';
import { SceneRenderer } from '../src/engine/render/SceneRenderer.js';
import { SunShadows } from '../src/engine/render/Shadows.js';
import { FullscreenPass } from '../src/engine/render/FullscreenPass.js';
import { FrameUniforms, G, setFrameCamera } from '../src/engine/render/Frame.js';
import { Monkey, CLIPS } from '../src/monkey/Monkey.js';

// Monkey test page, independent of the field: a ground plane, a sun, a sky colour. Without ?manual it runs the
// checks (window.__result); with ?manual=1 it exposes window.__shot( name ) for test/monkey_shots.js.
const checks = [];
const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.error( 'CHECK ' + ( pass ? 'ok ' : 'FAIL ' ) + name + ' ' + detail ); };
const params = new URLSearchParams( location.search );
const GPUdone = () => GPU.queue.onSubmittedWorkDone();
const V = ( x, y, z ) => new Vector3( x, y, z );

async function main() {

	const canvas = document.getElementById( 'c' );
	canvas.width = Math.floor( window.innerWidth ); canvas.height = Math.floor( window.innerHeight );
	await GPU.init( { canvas } );
	const meshRenderer = new MeshRenderer();
	const scene = new Scene();
	let bgCamera = null;
	const camera = new PerspectiveCamera( 40, canvas.width / canvas.height, 0.02, 400 );
	const sr = new SceneRenderer( meshRenderer, scene, camera );
	sr.setSize( canvas.width, canvas.height );
	sr.clearColor = [ 0.42, 0.62, 0.95, 1 ];
	const shadows = new SunShadows( { size: 2048, splits: [ 1.5, 8, 40 ], lightMargin: 40, normalBias: [ 0.004, 0.02, 0.1 ], bias: 0.00002 } );
	const sun = V( 0.45, 0.7, 0.35 ).normalize();
	G.sunDir.value.copy( sun ); G.sunColor.value.setRGB( 4.6, 4.2, 3.6 ); G.skyIrradiance.value.setRGB( 0.45, 0.6, 0.85 );
	G.horizonColor.value.setRGB( 0.6, 0.7, 0.85 ); G.exposure.value = 0.55;
	FrameUniforms.fields.outputResolution.value.set( canvas.width, canvas.height );

	const ground = new Mesh( new PlaneGeometry( 60, 60, 1, 1 ), new Material( { name: 'grass', color: new Color( 0.12, 0.22, 0.06 ), roughness: 0.95, metalness: 0 } ) );
	ground.rotation.x = - Math.PI / 2; ground.receiveShadow = true; scene.add( ground );

	// a tall cylinder rides a circle: the moving rocket body
	const cyl = new Mesh( new CylinderGeometry( 1, 1, 1, 48 ), new Material( { name: 'tube', color: new Color( 0.7, 0.1, 0.08 ), roughness: 0.4, metalness: 0.1 } ) );
	cyl.castShadow = true; scene.add( cyl ); cyl.visible = false;
	const setCyl = ( p, r, h = 1.2 ) => { cyl.position.set( p.x, p.y, p.z ); cyl.scale.set( r, h, r ); cyl.visible = true; };

	const field = {
		scene, camera, timeScale: 1, updates: [], windVector: V( 1.5, 0, 0.6 ), terrainData: { heightAt: () => 0 },
		addUpdate( fn ) { this.updates.push( fn ); return () => { this.updates.splice( this.updates.indexOf( fn ), 1 ); }; },
		windAt() { return this.windVector.clone(); },
	};
	// the real canopy when it loads on its own, else a plain dome so the descent still reads
	try {

		const { createCanopy } = await import( '../src/field/Chute.js' );
		field.createCanopy = createCanopy;

	} catch {

		field.createCanopy = ( { diameter = 0.5 } ) => {

			const g = new Group(); const m = new Mesh( new CylinderGeometry( diameter / 2, diameter / 2, 0.01, 24 ), new Material( { color: new Color( 0.8, 0.1, 0.1 ) } ) ); g.add( m );
			return { group: g, update( dt, s ) { g.position.set( s.attach.x, s.attach.y + 0.45, s.attach.z ); } };

		};

	}

	const tonemap = new FullscreenPass( {
		label: 'tm', colorFormats: [ GPU.format ], bindings: { src: { texture: () => sr.sceneRT.textures[ 0 ] } },
		code: `fn fragment( in: FSIn ) -> vec4f {
			let c = textureSampleLevel( src, smpLinearClamp, in.uv, 0.0 ).rgb * frame.exposure;
			let m = clamp( ( c * ( 2.51 * c + 0.03 ) ) / ( c * ( 2.43 * c + 0.59 ) + 0.14 ), vec3f( 0.0 ), vec3f( 1.0 ) );
			return vec4f( pow( m, vec3f( 1.0 / 2.2 ) ), 1.0 );
		}`,
	} );

	function frame( dt ) {

		GPU.beginFrame();
		FrameUniforms.fields.frameIndex.value = GPU.frame;
		G.dt.value = dt; G.time.value += dt;
		for ( const fn of field.updates.slice() ) fn( dt, field );
		const cm = bgCamera || camera;
		cm.updateMatrixWorld( true );
		setFrameCamera( cm, canvas.width, canvas.height );
		shadows.render( scene, meshRenderer, shadows.update( cm, G.sunDir.value ) );
		sr.render();
		tonemap.render( { colorViews: [ GPU.context.getCurrentTexture().createView() ] } );
		GPU.submit();

	}

	async function run( seconds, dt = 1 / 60 ) {

		const n = Math.round( seconds / dt );
		for ( let i = 0; i < n; i ++ ) { frame( dt ); if ( i % 8 === 7 ) await GPUdone(); }
		await GPUdone();

	}

	// frames run until a promise settles (the monkey's steps advance on the frame loop)
	async function pump( p, limit = 3000 ) { let done = false; p.then( () => { done = true; } ); for ( let i = 0; ! done && i < limit; i ++ ) { frame( 1 / 60 ); if ( i % 8 === 7 ) await GPUdone(); } return done; }

	// hand vertices (rest-pose zone of one hand) skinned on the CPU with the live joint matrices; distance to the cylinder surface
	function handSurface( side, axis, R ) {

		const D = model.jointData, out = new Vector3();
		let gap = Infinity, pen = 0, n = 0;
		for ( const m of model.meshes ) {

			const P = m.geometry.attributes.position.array, SI = m.geometry.attributes.skinIndex.array, SW = m.geometry.attributes.skinWeight.array;
			for ( let i = 0; i < P.length / 3; i ++ ) {

				const x = P[ i * 3 ], y = P[ i * 3 + 1 ], z = P[ i * 3 + 2 ];
				// glTF space (x, up, forward): hand zone from the build (palm and digits, below 3 cm, beyond 12.8 cm ahead)
				if ( x * side < 0.035 || y > 0.030 || z < 0.128 ) continue;
				out.set( 0, 0, 0 );
				for ( let k = 0; k < 4; k ++ ) {

					const w = SW[ i * 4 + k ]; if ( w === 0 ) continue;
					const o = SI[ i * 4 + k ] * 16;
					out.x += w * ( D[ o ] * x + D[ o + 4 ] * y + D[ o + 8 ] * z + D[ o + 12 ] );
					out.y += w * ( D[ o + 1 ] * x + D[ o + 5 ] * y + D[ o + 9 ] * z + D[ o + 13 ] );
					out.z += w * ( D[ o + 2 ] * x + D[ o + 6 ] * y + D[ o + 10 ] * z + D[ o + 14 ] );

				}

				const w = monkey.root.localToWorld( out );
				const d = Math.hypot( w.x - axis.x, w.z - axis.z ) - R;
				gap = Math.min( gap, Math.abs( d ) ); pen = Math.max( pen, - d ); n ++;

			}

		}

		return { gap, pen, n };

	}

	const cam = ( pos, target, fov = 40 ) => { camera.fov = fov; camera.updateProjectionMatrix(); camera.position.copy( pos ); camera.lookAt( target.x, target.y, target.z ); camera.updateMatrixWorld( true ); };

	const t0 = performance.now();
	const monkey = window.__monkey = new Monkey( field );
	await monkey.load();
	check( 'load', true, `${ ( performance.now() - t0 ).toFixed( 0 ) } ms` );
	const model = monkey.model;
	const names = model.clipNames();
	check( 'all 14 clips present', CLIPS.every( ( c ) => names.includes( c ) ), names.length + ' clips' );
	let tris = 0;
	for ( const m of model.meshes ) tris += ( m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count ) / 3;
	check( 'under 30k triangles', tris < 30000, tris + ' tris' );
	check( 'fur shells built', monkey.fur && monkey.fur.mesh && monkey.fur.mesh.count >= 16, monkey.fur && monkey.fur.mesh.count );
	// ---- every eye vertex lies inside the head bounds (no floating eyeballs)
	{

		const hc = await ( await fetch( import.meta.env.BASE_URL + 'models/monkey/head_check.json' ) ).json();
		const lo = hc.headBox[ 0 ], hi = hc.headBox[ 1 ];
		let eyeVerts = 0, outside = 0, worst = 0;
		for ( const m of model.meshes ) {

			const P = m.geometry.attributes.position.array;
			for ( let i = 0; i < P.length; i += 3 ) {

				for ( const e of hc.eyes ) {

					const d = Math.hypot( P[ i ] - e.center[ 0 ], P[ i + 1 ] - e.center[ 1 ], P[ i + 2 ] - e.center[ 2 ] );
					if ( d > e.radius * 1.08 ) continue;
					eyeVerts ++;
					let o = 0;
					for ( let k = 0; k < 3; k ++ ) o = Math.max( o, lo[ k ] - P[ i + k ], P[ i + k ] - hi[ k ] );
					if ( o > 1e-4 ) outside ++;
					worst = Math.max( worst, o );

				}

			}

		}

		check( 'eye vertices all inside the head bounds', eyeVerts > 100 && outside === 0, `${ eyeVerts } eye vertices, ${ outside } outside, worst overshoot ${ ( worst * 1000 ).toFixed( 2 ) } mm` );

	}

	cam( V( 0.9, 0.45, 1.4 ), V( 0, 0.2, 0 ) );
	monkey.placeAt( 0, 0, 0.5 );

	const finite = () => { const d = model.jointData; for ( let i = 0; i < d.length; i ++ ) if ( ! Number.isFinite( d[ i ] ) || Math.abs( d[ i ] ) > 50 ) return false; return true; };
	window.__frame = frame; window.__run = run; window.__cam = cam; window.__field = field; window.__setCyl = setCyl; window.__V = V;

	window.__eyeUV = async () => {

		const hc = await ( await fetch( import.meta.env.BASE_URL + 'models/monkey/head_check.json' ) ).json();
		const e = hc.eyes[ 0 ].center, out = [];
		for ( const m of model.meshes ) {

			const P = m.geometry.attributes.position.array, U = m.geometry.attributes.uv.array;
			for ( let i = 0; i < P.length / 3; i ++ ) { const d = Math.hypot( P[ i * 3 ] - e[ 0 ], P[ i * 3 + 1 ] - e[ 1 ], P[ i * 3 + 2 ] - e[ 2 ] ); if ( d > 0.0066 && d < 0.011 ) out.push( [ +( U[ i * 2 ] ).toFixed( 3 ), +( U[ i * 2 + 1 ] ).toFixed( 3 ), +( d * 1000 ).toFixed( 1 ) ] ); }

		}

		return out;

	};

	window.__shot = async ( name ) => {

		const S = SHOTS[ name ];
		monkey.fur.setEnabled( true ); for ( const m of model.meshes ) { m.visible = true; m.receiveShadow = true; m.castShadow = true; }
		await S();
		await run( 0.5 );
		return { ok: true };

	};

	const clipShot = ( clip, at, camPos, tgt ) => async () => {

		monkey.letGo(); monkey.mover = null; monkey.riding = null; monkey._flying = null;
		monkey.placeAt( 0, 0, 0.5 ); monkey.root.updateMatrixWorld( true );
		monkey.play( clip, { fade: 0.01, from: at } ); model.update( 0 );
		cam( camPos, tgt );

	};

	const SHOTS = {
		closeup: async () => { monkey.letGo(); monkey.placeAt( 0, 0, 0.5 ); monkey.play( 'idle', { fade: 0.01 } ); cam( V( 0.18, 0.3, - 0.48 ), V( 0, 0.285, - 0.2 ), 30 ); monkey.root.rotation.y = Math.PI; },
		face: async () => { monkey.letGo(); monkey.placeAt( 0, 0, 0 ); monkey.play( 'idle', { fade: 0.01 } ); monkey.root.updateMatrixWorld( true ); const c = monkey.root.localToWorld( V( 0.0, 0.31, 0.62 ) ), t = monkey.root.localToWorld( V( 0, 0.292, 0.22 ) ); cam( c, t, 18 ); },
		face_nofur: async () => { await SHOTS.face(); monkey.fur.setEnabled( false ); },
		face_noshadow: async () => { await SHOTS.face(); monkey.fur.setEnabled( false ); for ( const m of model.meshes ) { m.receiveShadow = false; m.castShadow = false; } },
		face_furonly: async () => { await SHOTS.face(); for ( const m of model.meshes ) m.visible = false; monkey.fur.mesh.visible = true; },
		furside: async () => { monkey.letGo(); monkey.placeAt( 0, 0, 0 ); monkey.play( 'idle', { fade: 0.01 } ); cam( V( 0.55, 0.28, 0.12 ), V( 0, 0.2, 0.0 ), 28 ); },
		fullbody: async () => { monkey.letGo(); monkey.placeAt( 0, 0, 0 ); monkey.play( 'idle', { fade: 0.01 } ); cam( V( 1.0, 0.45, 1.1 ), V( 0, 0.2, 0.1 ), 35 ); },
		run: clipShot( 'run', 0.1, V( 1.0, 0.4, 0.8 ), V( 0, 0.15, 0 ) ),
		walk: clipShot( 'walk', 0.1, V( 1.0, 0.4, 0.8 ), V( 0, 0.15, 0 ) ),
		crouch: clipShot( 'crouch-work', 0.2, V( 0.9, 0.5, 0.9 ), V( 0, 0.25, 0 ) ),
		cheer: clipShot( 'cheer', 0.2, V( 1.1, 0.6, 1.2 ), V( 0, 0.3, 0 ) ),
		tumble: clipShot( 'freefall-tumble', 0.2, V( 1.1, 0.6, 1.2 ), V( 0, 0.3, 0 ) ),
		hang: clipShot( 'canopy-hang', 0.2, V( 1.2, 0.5, 1.4 ), V( 0, 0.4, 0 ) ),
	};
	for ( const k of [ 'key-turn', 'press-button', 'climb-on', 'grip-ride', 'jump-off', 'steer', 'land-roll', 'idle' ] ) SHOTS[ 'clip_' + k ] = clipShot( k, 0.4, V( 1.0, 0.5, 1.0 ), V( 0, 0.3, 0 ) );


	// ---- strip scenes: a low ground camera, one behaviour, frames pulled by __tick( seconds ) from the node runner
	let follow = null; // a side camera that keeps pace with the monkey: { off, aim, fov }
	field.addUpdate( () => { if ( follow ) { const p = monkey.root.position; cam( V( p.x + follow.off.x, p.y + follow.off.y, p.z + follow.off.z ), V( p.x + follow.aim.x, p.y + follow.aim.y, p.z + follow.aim.z ), follow.fov ); } } );
	const reset = () => { follow = null; monkey.model.group.rotation.z = 0; monkey._loco.lean = 0; monkey.stopLife(); monkey.letGo(); monkey.riding = null; monkey._flying = null; monkey.cancelMove(); monkey.lookAt( null ); monkey._watching = false; monkey._scene ++; monkey._look.w = 0; field.timeScale = 1; bgCamera = null; sr.camera = camera; field.camera = camera; ground.visible = true; sr.clearColor = [ 0.42, 0.62, 0.95, 1 ]; };
	const rocketAt = ( t ) => V( 0, 0.5 + 0.5 * 9 * t * t, 0 );
	let sceneT = 0;
	const SCENES = {
		walk: { n: 10, step: 0.06, warm: 1.6, go: () => { monkey.placeAt( 0, - 0.3, 0 ); monkey.moveTo( V( 0, 0, 40 ), { speed: 0.7 } ); follow = { off: V( 1.3, 0.2, 0 ), aim: V( 0, 0.15, 0 ), fov: 30 }; } },
		run: { n: 10, step: 0.04, warm: 1.6, go: () => { monkey.placeAt( 0, - 0.3, 0 ); monkey.moveTo( V( 0, 0, 40 ), { speed: 1.8 } ); follow = { off: V( 1.3, 0.2, 0 ), aim: V( 0, 0.15, 0 ), fov: 30 }; } },
		gallop: { n: 10, step: 0.03, warm: 1.6, go: () => { monkey.placeAt( 0, - 0.3, 0 ); monkey.moveTo( V( 0, 0, 40 ), { speed: 3.2 } ); follow = { off: V( 1.3, 0.2, 0 ), aim: V( 0, 0.15, 0 ), fov: 30 }; } },
		ramp: { n: 10, step: 0.16, warm: 0.0, go: () => { monkey.placeAt( 0, - 0.3, 0 ); monkey.moveTo( V( 0, 0, 40 ), { speed: 3.2 } ); follow = { off: V( 1.6, 0.25, 0 ), aim: V( 0, 0.15, 0 ), fov: 34 }; } },
		turn: { n: 10, step: 0.1, warm: 1.6, go: () => { monkey.placeAt( 0, - 0.3, 0 ); monkey.moveTo( V( 0, 0, 40 ), { speed: 3.2 } ); const u = field.addUpdate( () => { if ( sceneT > 1.5 ) { u(); monkey.moveTo( V( 12, 0, 6 ), { speed: 3.2 } ); } } ); follow = { off: V( - 0.2, 0.7, - 1.5 ), aim: V( 0, 0.1, 0.3 ), fov: 40 }; } },
		forage: { n: 10, step: 0.45, warm: 0.2, go: () => { monkey.placeAt( 0, 0, Math.PI / 2 ); monkey.play( 'forage', { fade: 0.01 } ); cam( V( 0, 0.24, 1.6 ), V( 0, 0.22, 0 ), 30 ); } },
		sit: { n: 10, step: 0.6, warm: 0.2, go: () => { monkey.placeAt( 0, 0, Math.PI / 2 ); monkey.play( 'sit-look', { fade: 0.01 } ); cam( V( 0, 0.24, 1.6 ), V( 0, 0.22, 0 ), 30 ); } },
		scratch: { n: 10, step: 0.1, warm: 0.2, go: () => { monkey.placeAt( 0, 0, Math.PI / 2 ); monkey.play( 'scratch', { fade: 0.01 } ); cam( V( 0, 0.24, 1.6 ), V( 0, 0.22, 0 ), 30 ); } },
		tall: { n: 10, step: 0.4, warm: 0.2, go: () => { monkey.placeAt( 0, 0, Math.PI / 2 ); monkey.play( 'stand-tall', { fade: 0.01 } ); cam( V( 0, 0.3, 1.9 ), V( 0, 0.28, 0 ), 30 ); } },
		glance: { n: 10, step: 0.25, warm: 0.2, go: () => { monkey.placeAt( 0, 0, Math.PI / 2 ); monkey.play( 'idle', { fade: 0.01 } ); monkey.lookAt( V( 1.2, 0.3, - 1.0 ) ); cam( V( 0.3, 0.24, 1.6 ), V( 0, 0.22, 0 ), 30 ); } },
		startle: { n: 10, step: 0.2, warm: 0.2, go: () => { monkey.placeAt( 0, 2.6, Math.PI ); monkey.play( 'idle', { fade: 0.01 } ); monkey.notify( 'ignition', { position: V( 0, 0.3, 0 ) } ); cam( V( 2.6, 0.45, 3.4 ), V( 0, 0.2, 3.4 ), 40 ); } },
		liftoff: { n: 10, step: 0.35, warm: 0.2, go: () => { monkey.placeAt( 0, 2.6, Math.PI ); monkey.notify( 'liftoff', { target: () => rocketAt( sceneT ) } ); cam( V( 3.0, 0.4, 3.6 ), V( 0, 1.6, 0.8 ), 50 ); } },
		landing: { n: 10, step: 0.45, warm: 0.2, go: () => { monkey.placeAt( 0, 2.6, Math.PI ); monkey.notify( 'landing', { position: V( 2.6, 0, 5.0 ) } ); cam( V( 4.2, 0.6, 3.0 ), V( 1.2, 0.2, 3.6 ), 45 ); } },
		armed: { n: 10, step: 0.3, warm: 0.2, go: () => { monkey.placeAt( 0, 3.2, Math.PI ); monkey.notify( 'armed', { target: () => V( 0, 1.2, 0 ), pad: V( 0, 0, 0 ), avoid: [ V( 0, 0, 0 ) ] } ); cam( V( 3.2, 0.35, 3.2 ), V( 0, 0.5, 2.2 ), 55 ); } },
		chase: { n: 10, step: 0.7, warm: 0.2, go: () => { monkey.placeAt( 0, 2.0, 0 ); const R = ( t ) => V( 2 * Math.min( 1, t / 6 ), Math.max( 0.3, 14 * ( 1 - Math.min( 1, t / 6 ) ) ), 10 * Math.min( 1, t / 6 ) + 0.5 ); monkey.notify( 'apogee', { target: () => R( sceneT ), descent: { landing: V( 2, 0, 10.5 ), tLand: 6, now: () => sceneT, broke: false } } ); cam( V( 4.2, 0.6, 5.2 ), V( 0.3, 0.7, 5.2 ), 85 ); } },
	};
	window.__scene = async ( name ) => {

		reset();
		const S = SCENES[ name ];
		monkey.fur.setEnabled( true ); for ( const m of model.meshes ) { m.visible = true; m.receiveShadow = true; m.castShadow = true; }
		sceneT = 0;
		S.go();
		const upd = field.addUpdate( ( dt ) => { sceneT += dt; } );
		window.__sceneUpd = upd;
		await run( S.warm );
		return { n: S.n, step: S.step };

	};

	window.__tick = async ( sec ) => { await run( sec ); const p = monkey.root.position; return { x: p.x, z: p.z, clip: model.current }; };

	// ---- buddy-size renders: an orthographic camera like the on-page buddy's, the monkey px pixels tall, flat theme colour behind
	const smallShot = ( px, theme, clip, yaw = Math.PI / 2 ) => async () => {

		reset();
		const ppm = px / 0.3, hw = canvas.width / 2 / ppm, hh = canvas.height / 2 / ppm;
		const oc = new OrthographicCamera( - hw, hw, hh, - hh, 0.1, 50 );
		oc.position.set( 4, 0.15, 0 ); oc.lookAt( 0, 0.15, 0 ); oc.updateMatrixWorld( true );
		sr.camera = oc; field.camera = null;
		ground.visible = false;
		sr.clearColor = theme === 'dark' ? [ 0.02, 0.022, 0.027, 1 ] : [ 0.62, 0.61, 0.58, 1 ];
		monkey.placeAt( 0, 0, yaw ); monkey.play( clip, { fade: 0.01 } ); monkey.fur.setDistance( 8 );
		bgCamera = oc;

	};
	for ( const px of [ 96, 192 ] ) for ( const th of [ 'dark', 'light' ] ) {

		SHOTS[ `small_${ px }_${ th }` ] = smallShot( px, th, 'idle' );
		SHOTS[ `smallwalk_${ px }_${ th }` ] = smallShot( px, th, 'walk' );

	}

	// helmet close-ups at the extreme head poses: front, side and three-quarter views, 0.5 m from the head
	const helmShot = ( clip, at, view ) => async () => {

		reset();
		monkey.placeAt( 0, 0, 0.5 ); monkey.root.updateMatrixWorld( true );
		monkey.play( clip, { fade: 0.01, from: at } ); await run( 0.12 );
		const h = model.nodeWorld( 'head', V( 0, 0, 0 ) ); h.y += 0.02;
		const off = { front: V( 0, 0.02, 0.55 ), side: V( 0.55, 0.02, 0.04 ), q34: V( 0.4, 0.1, 0.4 ) }[ view ];
		const c = monkey.root.localToWorld( h.clone().add( off ) ), t = monkey.root.localToWorld( h.clone() );
		cam( c, t, 24 );

	};
	for ( const [ k, clip, at ] of [ [ 'tall', 'stand-tall', 0.6 ], [ 'forage', 'forage', 1.0 ], [ 'startle', 'startle', 0.5 ], [ 'sit', 'sit-look', 1.2 ] ] ) for ( const v of [ 'front', 'side', 'q34' ] ) SHOTS[ `helm_${ k }_${ v }` ] = helmShot( clip, at, v );

	if ( params.has( 'manual' ) ) { window.__ready = true; return; }

	// ---- every clip plays: finite joints and the body stays inside a metre
	for ( const c of CLIPS ) {

		monkey.root.updateMatrixWorld( true );
		monkey.play( c, { fade: 0.01 } );
		let ok = true;
		for ( let i = 0; i < 40; i ++ ) { frame( 1 / 30 ); if ( ! finite() ) { ok = false; break; } }
		check( 'clip ' + c, ok && model.current === c, `${ model.clipDuration( c ).toFixed( 2 ) } s` );

	}

	await GPUdone();

	// ---- anatomy, tail carriage and helmet fit, measured on every sampled frame of every clip (joint matrices on the CPU)
	{

		const nodes = model.gltf.nodes, nix = ( n ) => nodes.findIndex( ( x ) => x.name === n );
		const Wd = model.world, jointOf = ( n ) => model.skin.joints.indexOf( nix( n ) );
		const bp = ( n ) => { const i = nix( n ); return [ Wd[ i * 16 + 12 ], Wd[ i * 16 + 13 ], Wd[ i * 16 + 14 ] ]; };
		const dist3 = ( a, b ) => Math.hypot( a[ 0 ] - b[ 0 ], a[ 1 ] - b[ 1 ], a[ 2 ] - b[ 2 ] );
		const D = model.jointData;
		const xf = ( o, x, y, z ) => [ D[ o ] * x + D[ o + 4 ] * y + D[ o + 8 ] * z + D[ o + 12 ], D[ o + 1 ] * x + D[ o + 5 ] * y + D[ o + 9 ] * z + D[ o + 13 ], D[ o + 2 ] * x + D[ o + 6 ] * y + D[ o + 10 ] * z + D[ o + 14 ] ];
		const inv = ( o, p ) => { const q = [ p[ 0 ] - D[ o + 12 ], p[ 1 ] - D[ o + 13 ], p[ 2 ] - D[ o + 14 ] ]; return [ D[ o ] * q[ 0 ] + D[ o + 1 ] * q[ 1 ] + D[ o + 2 ] * q[ 2 ], D[ o + 4 ] * q[ 0 ] + D[ o + 5 ] * q[ 1 ] + D[ o + 6 ] * q[ 2 ], D[ o + 8 ] * q[ 0 ] + D[ o + 9 ] * q[ 1 ] + D[ o + 10 ] * q[ 2 ] ]; };
		const jh = jointOf( 'head' );
		// head vertices (rest positions weighted mostly to the head bone) and the ring vertices
		const headV = [], ringV = [], visV = [];
		for ( const m of model.meshes ) {

			const P = m.geometry.attributes.position.array, SI = m.geometry.attributes.skinIndex.array, SW = m.geometry.attributes.skinWeight.array;
			const isRing = m.name.includes( 'HelmetRing' ), isVisor = m.name.includes( 'Visor' );
			for ( let i = 0; i < P.length / 3; i ++ ) {

				let wh = 0; for ( let k = 0; k < 4; k ++ ) if ( SI[ i * 4 + k ] === jh ) wh += SW[ i * 4 + k ];
				const rec = { p: [ P[ i * 3 ], P[ i * 3 + 1 ], P[ i * 3 + 2 ] ], si: [ SI[ i * 4 ], SI[ i * 4 + 1 ], SI[ i * 4 + 2 ], SI[ i * 4 + 3 ] ], sw: [ SW[ i * 4 ], SW[ i * 4 + 1 ], SW[ i * 4 + 2 ], SW[ i * 4 + 3 ] ] };
				if ( isVisor ) visV.push( rec ); else if ( isRing ) ringV.push( rec ); else if ( wh > 0.5 && P[ i * 3 + 2 ] > 0.17 && P[ i * 3 + 1 ] > 0.24 ) headV.push( rec );

			}

		}

		const skin = ( r ) => { const o = [ 0, 0, 0 ]; for ( let k = 0; k < 4; k ++ ) { if ( r.sw[ k ] === 0 ) continue; const q = xf( r.si[ k ] * 16, r.p[ 0 ], r.p[ 1 ], r.p[ 2 ] ); o[ 0 ] += r.sw[ k ] * q[ 0 ]; o[ 1 ] += r.sw[ k ] * q[ 1 ]; o[ 2 ] += r.sw[ k ] * q[ 2 ]; } return o; };
		// the dome: one rigid piece on the head bone, in head rest space (x, up, forward): a sphere over the skull with a straight
		// skirt down to the ring; constants mirror the HELM_FIT line printed by tools/monkey/build_monkey.py
		const DC = [ 0, 0.298, 0.2205 ], DN = [ 0, 1, 0 ], DH = 0.059, DR = 0.060, TUBE_R = 0.0075;
		const dot3 = ( a, b ) => a[ 0 ] * b[ 0 ] + a[ 1 ] * b[ 1 ] + a[ 2 ] * b[ 2 ];
		const sub3 = ( a, b ) => [ a[ 0 ] - b[ 0 ], a[ 1 ] - b[ 1 ], a[ 2 ] - b[ 2 ] ];
		const axial = ( p ) => dot3( sub3( p, DC ), DN );
		const wallD = ( p ) => { const t = Math.max( - DH, Math.min( 0, axial( p ) ) ); return dist3( p, DC.map( ( v, k ) => v + DN[ k ] * t ) ); };
		const toRest = ( p ) => inv( jh * 16, p );
		const restOf = ( r ) => r.p;
		// body skin near the ring: its distance to the ring's tube surface bounds how far fur may reach (Fur.js clamps to it)
		const ringNear = [];
		// limb skin (hands and arms can reach the ring in the cheer and climb clips) is not neck-band skin
		const limbJ = new Set( nodes.map( ( n, i ) => ( /^(clavicle|upperarm|forearm|hand|fingers|thumb)/.test( n.name ) ? model.skin.joints.indexOf( i ) : - 1 ) ).filter( ( j ) => j >= 0 ) );
		for ( const m of model.meshes ) {

			if ( ! m.name.includes( 'Capuchin' ) ) continue;
			const P = m.geometry.attributes.position.array, SI = m.geometry.attributes.skinIndex.array, SW = m.geometry.attributes.skinWeight.array;
			for ( let i = 0; i < P.length / 3; i ++ ) {

				const q = [ P[ i * 3 ], P[ i * 3 + 1 ], P[ i * 3 + 2 ] ];
				let wl = 0; for ( let k = 0; k < 4; k ++ ) if ( limbJ.has( SI[ i * 4 + k ] ) ) wl += SW[ i * 4 + k ];
				if ( wl < 0.3 && dist3( q, [ 0, DC[ 1 ] - DH, DC[ 2 ] ] ) < 0.16 ) ringNear.push( { p: q, si: [ SI[ i * 4 ], SI[ i * 4 + 1 ], SI[ i * 4 + 2 ], SI[ i * 4 + 3 ] ], sw: [ SW[ i * 4 ], SW[ i * 4 + 1 ], SW[ i * 4 + 2 ], SW[ i * 4 + 3 ] ] } );

			}

		}

		const lowHead = Math.min( ...headV.map( ( r ) => axial( restOf( r ) ) ) );
		let visR = 0; for ( const r of visV ) visR = Math.max( visR, wallD( restOf( r ) ) );
		let ringTop = - Infinity; for ( const r of ringV ) ringTop = Math.max( ringTop, axial( restOf( r ) ) );
		const helmetFrame = ( r ) => {

			for ( let i = 0; i < headV.length; i += 2 ) {

				const q = toRest( skin( headV[ i ] ) ), d = wallD( q );
				r.clear = Math.min( r.clear, DR - d );
				r.fur = Math.min( r.fur, DR - ( d + Math.min( 0.034, Math.max( 0, DR - 0.004 - d ) ) ) );

			}

			const hs = headV.filter( ( _, i ) => i % 3 === 0 ).map( skin );
			for ( let i = 0; i < ringV.length; i += 2 ) { const wp = skin( ringV[ i ] ); for ( const h of hs ) r.ringHead = Math.min( r.ringHead, dist3( wp, h ) ); }
			r.ringBox = ringTop > lowHead - 0.002 ? 1 : 0;
			for ( const rec of ringNear ) {

				const q = toRest( skin( rec ) ), w = sub3( q, DC ), ax = dot3( w, DN ) + DH, rad = Math.hypot( ...w.map( ( v, k ) => v - DN[ k ] * dot3( w, DN ) ) );
				r.ringGap = Math.min( r.ringGap ?? Infinity, Math.hypot( rad - DR, ax ) - TUBE_R );

			}

		};

		const pitch = ( a, b ) => Math.atan2( b[ 1 ] - a[ 1 ], - ( b[ 2 ] - a[ 2 ] ) ) * 180 / Math.PI; // tail rises backward: positive = up
		const QUAD = [ 'idle', 'walk', 'run', 'forage' ];
		const TAILC = [ 'idle', 'walk', 'run', 'forage', 'sit-look', 'scratch', 'startle' ];
		const res = {};
		let imDone = false;
		for ( const c of CLIPS ) {

			monkey.stopLife(); monkey.letGo(); monkey.riding = null; monkey._flying = null; monkey.cancelMove(); monkey.lookAt( null ); monkey._look.w = 0;
			monkey.placeAt( 0, 0, 0 ); monkey.play( c, { fade: 0.01 } ); model.update( 0.03 );
			const dur = model.clipDuration( c ), n = Math.max( 24, Math.min( 90, Math.ceil( dur * 30 ) ) );
			const r = res[ c ] = { clear: Infinity, fur: Infinity, ringBox: 0, ringHead: Infinity, sh: 0, hp: 0, bow: 0, prox: [], dist: [], gap: [], tilt: [] };
			for ( let f = 0; f < n; f ++ ) {

				model.update( dur / n );
				if ( ! imDone ) {

					const arm = dist3( bp( 'upperarm_L' ), bp( 'forearm_L' ) ) + dist3( bp( 'forearm_L' ), bp( 'hand_L' ) );
					const leg = dist3( bp( 'thigh_L' ), bp( 'shin_L' ) ) + dist3( bp( 'shin_L' ), bp( 'foot_L' ) );
					res.im = { arm, leg, index: 100 * arm / leg }; imDone = true;

				}

				const sh = ( bp( 'upperarm_L' )[ 1 ] + bp( 'upperarm_R' )[ 1 ] ) / 2, hp = ( bp( 'thigh_L' )[ 1 ] + bp( 'thigh_R' )[ 1 ] ) / 2;
				r.sh += sh / n; r.hp += hp / n;
				for ( const s of [ 'L', 'R' ] ) {

					// outward angle of each segment from the trunk's sagittal plane (the shoulder line is the lateral axis, so trunk yaw does not count)
					const sg = s === 'L' ? 1 : - 1, a = bp( 'upperarm_' + s ), e = bp( 'forearm_' + s ), w = bp( 'hand_' + s );
					const sl = bp( 'upperarm_L' ), sr = bp( 'upperarm_R' ), ll = Math.hypot( sl[ 0 ] - sr[ 0 ], sl[ 2 ] - sr[ 2 ] ), lx = ( sl[ 0 ] - sr[ 0 ] ) / ll, lz = ( sl[ 2 ] - sr[ 2 ] ) / ll;
					const lat = ( p, q ) => ( ( q[ 0 ] - p[ 0 ] ) * lx + ( q[ 2 ] - p[ 2 ] ) * lz ) * sg;
					const out1 = Math.asin( lat( a, e ) / dist3( a, e ) ) * 180 / Math.PI, out2 = Math.asin( lat( e, w ) / dist3( e, w ) ) * 180 / Math.PI;
					r.bow = Math.max( r.bow, out1, out2 );

				}

				const T = [ 1, 2, 3, 4, 5, 6 ].map( ( i ) => bp( 'tail' + i ) );
				const pr = pitch( T[ 0 ], T[ 2 ] ), ds = pitch( T[ 3 ], T[ 5 ] );
				r.prox.push( pr ); r.dist.push( ds ); r.gap.push( pr - ds );
				helmetFrame( r );

			}

		}

		const mm = ( v ) => ( v * 1000 ).toFixed( 1 );
		check( 'proportions: intermembral index 80 to 84', res.im.index >= 80 && res.im.index <= 84, `arm ${ mm( res.im.arm ) } mm, leg ${ mm( res.im.leg ) } mm, index ${ res.im.index.toFixed( 1 ) }` );
		for ( const c of QUAD ) check( `proportions: ${ c } shoulders not above hips by more than 5 percent`, res[ c ].sh <= res[ c ].hp * 1.05, `mean shoulder ${ mm( res[ c ].sh ) } mm, hip ${ mm( res[ c ].hp ) } mm (${ ( 100 * res[ c ].sh / res[ c ].hp ).toFixed( 1 ) } percent)` );
		for ( const c of [ 'idle', 'walk', 'run' ] ) check( `proportions: ${ c } forelimbs near vertical in front view`, res[ c ].bow <= 10, `worst outward lean ${ res[ c ].bow.toFixed( 1 ) } deg` );
		for ( const c of TAILC ) {

			const r = res[ c ], gmin = Math.min( ...r.gap ), jump = ( a ) => Math.max( ...a.map( ( v, i ) => Math.abs( v - a[ ( i + 1 ) % a.length ] ) ) );
			check( `tail: ${ c } distal third at least 30 deg below proximal third`, gmin >= 30, `min gap ${ gmin.toFixed( 1 ) } deg, proximal ${ Math.min( ...r.prox ).toFixed( 0 ) }..${ Math.max( ...r.prox ).toFixed( 0 ) }, distal ${ Math.min( ...r.dist ).toFixed( 0 ) }..${ Math.max( ...r.dist ).toFixed( 0 ) }` );
			const stepMax = Math.max( jump( r.prox ), jump( r.dist ) );
			check( `tail: ${ c } no frame-to-frame snap (loop seam included)`, stepMax < 12, `largest step ${ stepMax.toFixed( 1 ) } deg between samples` );

		}

		for ( const c of CLIPS ) check( `helmet: ${ c } skin and fur inside the dome, ring clear of the head`, res[ c ].clear >= 0.005 && res[ c ].fur >= 0.003 && res[ c ].ringBox === 0 && res[ c ].ringHead > 0.004, `skin clearance ${ mm( res[ c ].clear ) } mm, fur tip margin ${ mm( res[ c ].fur ) } mm, ring above the chin ${ res[ c ].ringBox }, ring to head skin ${ mm( res[ c ].ringHead ) } mm` );
		// head pose extremes through the look system: the head turns inside the rigid dome
		{

			const ext = { clear: Infinity, fur: Infinity, ringBox: 0, ringHead: Infinity };
			monkey.placeAt( 0, 0, 0 ); monkey.play( 'idle', { fade: 0.01 } );
			const T = [ V( 0, 1.5, 0.1 ), V( 0, 0.0, 0.6 ), V( 1.5, 0.3, 0 ), V( - 1.5, 0.3, 0 ), V( 1.0, 1.2, 1.0 ), V( - 1.0, 1.2, - 1.0 ), V( 0.6, - 0.1, 1.0 ), V( - 0.6, - 0.1, 1.0 ), V( 0, 0.3, - 1.5 ) ];
			for ( const t of T ) {

				monkey.lookAt( monkey.root.localToWorld( t.clone() ), { turn: false } ); await run( 1.2 );
				model.update( 0 ); helmetFrame( ext );

			}

			monkey.lookAt( null ); monkey._look.w = 0;
			check( 'helmet: head at look extremes (up, down, left, right, diagonals) stays inside the dome', ext.clear >= 0.005 && ext.fur >= 0.003 && ext.ringBox === 0 && ext.ringHead > 0.004, `skin clearance ${ mm( ext.clear ) } mm, fur tip margin ${ mm( ext.fur ) } mm, ring above the chin ${ ext.ringBox }, ring to head skin ${ mm( ext.ringHead ) } mm` );

		}

		for ( const c of CLIPS ) check( `helmet: ${ c } neck and body skin stays clear of the ring tube (fur is clamped to the gap, so no fur tip lands in the ring)`, res[ c ].ringGap >= 0.001, `skin to ring tube surface ${ mm( res[ c ].ringGap ) } mm over ${ ringNear.length } vertices` );
		check( 'helmet: dome radius 65 mm or less', visR <= 0.065 && Math.abs( visR - DR ) < 0.0008, `radius ${ mm( visR ) } mm, ${ visV.length } glass vertices` );
		check( 'helmet: no ring vertex in front of the mouth (ring wholly below the lowest head point)', ringTop <= lowHead - 0.002, `ring top ${ mm( ringTop ) } mm, lowest head vertex ${ mm( lowHead ) } mm along the dome axis` );
		window.__anat = res;

	}


	// ---- IK: a hand reaches a target
	monkey.placeAt( 0, 0, 0 ); monkey.play( 'crouch-work', { fade: 0.01 } ); await run( 0.4 );
	const h0 = new Vector3(); monkey.ik.endPosition( 'handL', h0 );
	const tgt = monkey.root.localToWorld( h0.clone() ).add( V( 0.01, - 0.015, 0.02 ) ); // a reachable point near the current hand
	monkey.reach( 'handL', () => tgt, { rate: 30 } ); await run( 0.8 );
	const hp = new Vector3(); monkey.ik.endPosition( 'handL', hp ); const wp = monkey.root.localToWorld( hp.clone() );
	check( 'IK hand reaches a reachable target', wp.distanceTo( tgt ) < 0.02, wp.distanceTo( tgt ).toFixed( 4 ) + ' m' );
	monkey.letGo(); await run( 0.5 );

	// ---- ride a moving cylinder (r = 18 mm and 150 mm)
	field.timeScale = 3;
	for ( const R of [ 0.018, 0.15 ] ) {

		monkey.placeAt( 1.0, 0.0, 0 );
		const path = ( t ) => { const a = t * 0.6; return V( Math.sin( a ) * 0.3, 0, - 0.3 + Math.cos( a ) * 0.3 ); };
		const attach = ( t ) => {

			const p = path( t ), q = path( t + 0.05 ), tg = V( q.x - p.x, 0, q.z - p.z ).normalize();
			const side = V( - tg.z, 0, tg.x );
			// monkey faces the cylinder from "side": local +Z points from him to the axis
			const yaw = Math.atan2( - side.x, - side.z );
			return { position: V( p.x, 0.63 + 0.0, p.z ), quaternion: new Quaternion().setFromAxisAngle( V( 0, 1, 0 ), yaw ), radius: R };

		};

		const upd = field.addUpdate( () => { const p = attach( monkey.riding ? monkey.riding.now() : 0 ).position; setCyl( V( p.x, 0.6, p.z ), R, 1.2 ); } );
		const rode = await pump( monkey.ride( attach, { radius: R } ) );
		check( `ride r=${ R * 1000 } mm: climb-on completes`, rode );
		await run( 2.5 );
		// measure: wrist to axis distance
		const f = attach( monkey.riding.now() );
		// palm and finger skin: CPU-skin every hand vertex (rest zone of each hand) and compare with the cylinder surface
		for ( const side of [ 1, - 1 ] ) {

			const st = handSurface( side, f.position, R );
			check( `ride cylinder r=${ R * 1000 } mm: ${ side > 0 ? 'left' : 'right' } palm/fingers touch the surface`, st.gap < 0.008 && st.pen < 0.012, `nearest vertex ${ ( st.gap * 1000 ).toFixed( 1 ) } mm off the surface, deepest ${ ( st.pen * 1000 ).toFixed( 1 ) } mm in, ${ st.n } vertices` );

		}

		const rootAxis = Math.hypot( monkey.root.position.x - f.position.x, monkey.root.position.z - f.position.z );
		check( `ride r=${ R * 1000 } mm: body follows the frame`, Number.isFinite( rootAxis ) && rootAxis < 0.5, rootAxis.toFixed( 3 ) );
		if ( R === 0.018 ) await GPUdoneShot();
		monkey.letGoOfRocket(); upd();

	}


	// ---- field locomotion: foot-locked walk and run (planted tip drift) on flat ground and on a slope, turn rate
	const tipIdx = { footL: model.gltf.nodes.findIndex( ( n ) => n.name === 'toes_L' ), footR: model.gltf.nodes.findIndex( ( n ) => n.name === 'toes_R' ), handL: model.gltf.nodes.findIndex( ( n ) => n.name === 'fingers_L' ), handR: model.gltf.nodes.findIndex( ( n ) => n.name === 'fingers_R' ) };
	const tipWorld = ( k ) => { const W = model.world, i = tipIdx[ k ] * 16; monkey.root.updateMatrixWorld( true ); return model.group.localToWorld( V( W[ i + 12 ], W[ i + 13 ], W[ i + 14 ] ) ); };
	field.timeScale = 1;
	const gaitDrift = async ( run_, target, label, speed = 0, duty = null ) => {

		monkey.placeAt( 0, 0, 0, Math.atan2( target.x, target.z ) ); monkey.play( 'idle', { fade: 0.01 } ); await run( 0.2 );
		const done = { v: false }; monkey.moveTo( target, speed ? { speed } : { run: run_ } ).then( () => { done.v = true; } );
		const rec = { footL: [], footR: [], handL: [], handR: [] };
		const t0 = monkey.t, dist = Math.hypot( target.x, target.z ), want = speed || ( run_ ? 3.0 : 0.7 );
		let sT = 0, sD0 = - 1, sD1 = 0, sN = 0;
		for ( let i = 0; i < 2400 && ! done.v; i ++ ) {

			frame( 1 / 60 );
			const trav = Math.hypot( monkey.root.position.x, monkey.root.position.z );
			// steady part: after the ramp, before the braking
			const steady = monkey.t - t0 > 1.6 && dist - trav > want * 0.6;
			if ( steady ) { if ( sD0 < 0 ) sD0 = trav; sD1 = trav; sT += 1 / 60; sN ++; }
			for ( const k in rec ) { const p = tipWorld( k ), gy = monkey.groundAt( p.x, p.z ); rec[ k ].push( { p, h: p.y - gy, steady } ); }
			if ( i % 8 === 7 ) await GPUdone();

		}

		let worst = 0, stances = 0, down = 0, wH = 0, wV = 0;
		for ( const k in rec ) {

			let seg = [];
			const flush = () => { if ( seg.length >= 4 ) { stances ++; const m = seg.slice( 1, - 1 ); let d = 0; for ( const a of m ) for ( const b of m ) d = Math.max( d, a.distanceTo( b ) ); worst = Math.max( worst, d ); for ( const a of m ) for ( const b of m ) { wH = Math.max( wH, Math.hypot( a.x - b.x, a.z - b.z ) ); wV = Math.max( wV, Math.abs( a.y - b.y ) ); } } seg = []; };
			for ( const r of rec[ k ] ) { if ( r.steady && r.h < 0.0165 ) { seg.push( r.p ); down ++; } else flush(); }
			flush();

		}

		const v = sT > 0 ? ( sD1 - sD0 ) / sT : 0, df = sN ? down / ( 4 * sN ) : 0;
		check( `${ label }: planted foot or hand drift under 1 cm`, done.v && stances >= 4 && worst < 0.01, `${ stances } stances, worst drift ${ ( worst * 1000 ).toFixed( 1 ) } mm (horizontal ${ ( wH * 1000 ).toFixed( 1 ) }, vertical ${ ( wV * 1000 ).toFixed( 1 ) })` );
		if ( speed ) {

			check( `${ label }: ground speed within 10% of ${ speed } m/s`, Math.abs( v - speed ) < 0.1 * speed, `${ v.toFixed( 2 ) } m/s` );
			check( `${ label }: duty factor ${ duty[ 0 ] } to ${ duty[ 1 ] }`, df >= duty[ 0 ] && df <= duty[ 1 ], `${ df.toFixed( 3 ) }` );

		}

	};

	await gaitDrift( false, V( 0, 0, 6 ), 'field walk, flat', 0.7, [ 0.55, 0.78 ] );
	await gaitDrift( true, V( 0, 0, 12 ), 'field amble, flat', 1.8, [ 0.3, 0.5 ] );
	await gaitDrift( true, V( 0, 0, 22 ), 'field gallop, flat', 3.2, [ 0.15, 0.42 ] );
	field.terrainData.heightAt = ( x, z ) => 0.04 * z;
	await gaitDrift( false, V( 0, 0, 6 ), 'field walk, slope' );
	await gaitDrift( true, V( 0, 0, 12 ), 'field amble, slope', 1.8, [ 0.3, 0.5 ] );
	await gaitDrift( true, V( 0, 0, 22 ), 'field gallop, slope', 3.2, [ 0.15, 0.45 ] );
	field.terrainData.heightAt = () => 0;
	{

		monkey.placeAt( 0, 0, 0, 0 ); monkey.play( 'idle', { fade: 0.01 } ); await run( 0.2 );
		const h0 = monkey.heading; let maxStep = 0, last = h0;
		const pr = monkey.moveTo( V( 2, 0, - 2 ), { run: false } ); let fin = false; pr.then( () => { fin = true; } );
		for ( let i = 0; i < 1200 && ! fin; i ++ ) { frame( 1 / 60 ); maxStep = Math.max( maxStep, Math.abs( monkey.heading - last ) ); last = monkey.heading; if ( i % 8 === 7 ) await GPUdone(); }
		check( 'field turn: heading changes at a bounded angular rate, no snap', fin && maxStep <= 5.2 / 60 + 1e-6, `${ ( maxStep * 60 ).toFixed( 2 ) } rad/s max` );
		const G = monkey.gaits;
		check( 'field gait: clip speeds measured from the glTF extras (walk 0.7, amble 1.8, gallop 3.2 m/s)', Math.abs( G.walk.speed - 0.7 ) < 0.05 && Math.abs( G.run.speed - 1.8 ) < 0.1 && Math.abs( G.gallop.speed - 3.2 ) < 0.15, `walk ${ G.walk.speed.toFixed( 3 ) } amble ${ G.run.speed.toFixed( 3 ) } gallop ${ G.gallop.speed.toFixed( 3 ) } m/s` );
		// a gallop turns at a bounded rate, leans into the turn and does not snap
		monkey.placeAt( 0, 0, 0, 0 ); monkey.play( 'idle', { fade: 0.01 } ); await run( 0.2 );
		fin = false; monkey.moveTo( V( 0, 0, 30 ), { speed: 3.2 } ); await run( 2.5 );
		const lq = monkey.moveTo( V( 20, 0, 6 ), { speed: 3.2 } ); lq.then( () => { fin = true; } ); last = monkey.heading; maxStep = 0; let maxLean = 0, leanSign = 0;
		for ( let i = 0; i < 90; i ++ ) { frame( 1 / 60 ); maxStep = Math.max( maxStep, Math.abs( monkey.heading - last ) ); last = monkey.heading; if ( Math.abs( monkey.model.group.rotation.z ) > maxLean ) { maxLean = Math.abs( monkey.model.group.rotation.z ); leanSign = Math.sign( - monkey.model.group.rotation.z ); } if ( i % 8 === 7 ) await GPUdone(); }
		check( 'field gallop turn: rate under the limit, no instant turn', maxStep <= 5.0 / 60 + 1e-6 && maxStep > 0.2 / 60, `${ ( maxStep * 60 ).toFixed( 2 ) } rad/s max` );
		check( 'field gallop turn: leans into the turn (toward +x here)', maxLean > 0.03 && maxLean <= 0.2001 && leanSign > 0, `${ maxLean.toFixed( 3 ) } rad` );
		monkey.cancelMove();

	}

	// ---- field life: stays 2 m off the pad, startles on ignition, tracks the rocket, looks at the landing
	{

		monkey.placeAt( 1.1, 1.4, 0 ); monkey.play( 'idle', { fade: 0.01 } ); field.timeScale = 4;
		monkey.startLife( { center: V( 0, 0, 0 ) } );
		let minD = 99, seen = new Set();
		for ( let i = 0; i < 4800; i ++ ) {

			frame( 1 / 60 ); const p = monkey.root.position; if ( i > 600 ) minD = Math.min( minD, Math.hypot( p.x, p.z ) ); seen.add( model.current );
			if ( i % 8 === 7 ) await GPUdone();

		}

		check( 'life: keeps out of 2 m of the pad', minD > 2.0, `closest ${ minD.toFixed( 2 ) } m after walking out from 1.8 m` );
		check( 'life: shows a repertoire of behaviours', [ 'forage', 'sit-look', 'scratch', 'stand-tall', 'walk' ].filter( ( c ) => seen.has( c ) ).length >= 3, [ ...seen ].join( ',' ) );
		monkey.placeAt( 0, 3.0, Math.PI ); field.timeScale = 1;
		monkey.notify( 'ignition', { position: V( 0, 0.3, 0 ) } );
		let sawStartle = false, farther = 0; const d0 = 3.0;
		for ( let i = 0; i < 360; i ++ ) { frame( 1 / 60 ); sawStartle ||= model.current === 'startle'; if ( i % 8 === 7 ) await GPUdone(); }
		farther = Math.hypot( monkey.root.position.x, monkey.root.position.z ) - d0;
		check( 'ignition: startle clip then scurry away', sawStartle && farther > 0.8, `moved ${ farther.toFixed( 2 ) } m farther` );
		await run( 4 );
		// liftoff: the head follows the rocket (face axis within 20 degrees of the line to it)
		monkey.placeAt( 0, 3.0, Math.PI ); monkey.stopLife(); monkey._scene ++;
		let rt = 0; const upd2 = field.addUpdate( ( dt ) => { rt += dt; } );
		monkey.notify( 'liftoff', { target: () => V( 0, 0.5 + 2 * rt * rt, 0 ) } );
		let worstAng = 0, worstAt = 0;
		for ( let i = 0; i < 150; i ++ ) {

			frame( 1 / 60 ); if ( i % 8 === 7 ) await GPUdone();
			if ( i > 60 ) {

				const dirM = monkey._headDir( model, V( 0, 0, 0 ) ); const dirW = dirM.transformDirection( monkey.root.matrixWorld );
				const W = model.world, h = monkey.bones.head * 16, hp = monkey.root.localToWorld( V( W[ h + 12 ], W[ h + 13 ], W[ h + 14 ] ) );
				const want = V( 0, 0.5 + 2 * rt * rt, 0 ).sub( hp ).normalize();
				const ang = Math.acos( Math.min( 1, dirW.dot( want ) ) ) * 180 / Math.PI; if ( ang > worstAng ) { worstAng = ang; worstAt = i; }

			}

		}

		upd2();
		check( 'liftoff: head tracks the climbing rocket', worstAng < 18 && model.current === 'stand-tall', `worst angle ${ worstAng.toFixed( 1 ) } deg at frame ${ worstAt }, clip ${ model.current }, yaw ${ monkey._look.yaw.toFixed( 2 ) } pitch ${ monkey._look.pitch.toFixed( 2 ) } w ${ monkey._look.w.toFixed( 2 ) }` );
		monkey._resumeLife(); monkey.stopLife();

	}
	// ---- armed hops and the descent chase
	{

		field.timeScale = 1; monkey.stopLife(); monkey.cancelMove(); monkey._scene ++;
		monkey.placeAt( 0, 3.2, Math.PI ); monkey.play( 'idle', { fade: 0.01 } );
		monkey.notify( 'armed', { target: () => V( 0, 1.2, 0 ), pad: V( 0, 0, 0 ) } );
		let hop = 0;
		for ( let i = 0; i < 420; i ++ ) { frame( 1 / 60 ); hop = Math.max( hop, monkey.root.position.y ); if ( i % 8 === 7 ) await GPUdone(); }
		check( 'armed: he hops (root rises 8 to 30 cm)', hop > 0.08 && hop < 0.3, hop.toFixed( 3 ) + ' m' );
		monkey.notify( 'disarmed' ); for ( let i = 0; i < 20; i ++ ) frame( 1 / 60 );
		check( 'disarmed: back on the ground', monkey.root.position.y < 0.01, monkey.root.position.y.toFixed( 3 ) );
		monkey.stopLife(); monkey.cancelMove(); monkey._scene ++;
		monkey.placeAt( 0, 2.0, 0 ); monkey.play( 'idle', { fade: 0.01 } ); field.timeScale = 4;
		let ct = 0; const updc = field.addUpdate( ( dt ) => { ct += dt * field.timeScale; } );
		const land = V( 2, 0, 10.5 );
		monkey.notify( 'apogee', { target: () => V( 2, 3, 10.5 ), descent: { landing: land, tLand: 6, now: () => ct, broke: false } } );
		const d0 = Math.hypot( monkey.root.position.x - land.x, monkey.root.position.z - land.z ); let dmin = 99, dEnd = 0;
		for ( let i = 0; i < 480 && ct < 6.2; i ++ ) { frame( 1 / 60 ); const p = monkey.root.position; dEnd = Math.hypot( p.x - land.x, p.z - land.z ); dmin = Math.min( dmin, dEnd ); if ( i % 8 === 7 ) await GPUdone(); }
		updc();
		check( 'chase: he closes on the landing point and stops at least 1.5 m short', dEnd < d0 - 3 && dmin >= 1.5, `start ${ d0.toFixed( 2 ) } m, end ${ dEnd.toFixed( 2 ) } m, closest ${ dmin.toFixed( 2 ) } m` );
		monkey.calm(); field.timeScale = 1;

	}
	cyl.visible = false;
	// ---- fake MonkeyFlight with a canopy descent
	const dt = 0.05, N = 220, samples = new Float32Array( N * 7 );
	const tRelease = 4, tCanopy = 5.5, tLanding = tRelease + ( N - 1 ) * dt;
	let y = 60, vy = 0;
	for ( let i = 0; i < N; i ++ ) {

		const t = tRelease + i * dt;
		const open = Math.min( 1, Math.max( 0, ( t - tCanopy ) / 0.8 ) );
		const target = open > 0.5 ? - 4 : vy - 9.81 * dt;
		vy = open > 0 ? vy + ( target - vy ) * Math.min( 1, dt * 4 ) : vy - 9.81 * dt;
		y = Math.max( 0, y + vy * dt );
		samples.set( [ 1.0 + Math.sin( t * 0.3 ) * 0.4 + ( t - tRelease ) * 0.5, y, - 0.2 + ( t - tRelease ) * 0.2, 0.5, vy, 0.2, open ], i * 7 );

	}

	// scale the descent to a small field: height / 20
	for ( let i = 0; i < N; i ++ ) { samples[ i * 7 + 1 ] /= 20; samples[ i * 7 + 4 ] /= 20; }
	const flight = { dt, samples, tRelease, reason: 'apogee', tCanopy, tLanding, landing: [ samples[ ( N - 1 ) * 7 ], 0, samples[ ( N - 1 ) * 7 + 2 ] ] };
	field.timeScale = 4;
	monkey.placeAt( 0.3, 0, 0 );
	const flown = monkey.fly( flight, { canopy: 'umbrella', home: V( 0, 0, 0 ) } );
	let done = false; flown.then( () => { done = true; } );
	let guard = 0, sawHang = false, sawRoll = false;
	while ( ! done && guard ++ < 4000 ) { frame( 1 / 60 ); if ( guard % 8 === 0 ) await GPUdone(); const c = model.current; sawHang ||= c === 'canopy-hang' || c === 'steer'; sawRoll ||= c === 'land-roll'; if ( ! finite() ) break; }
	check( 'flight resolves', done, guard + ' frames' );
	check( 'flight: canopy hang, steer and land-roll all played', sawHang && sawRoll, `hang ${ sawHang } roll ${ sawRoll }` );
	check( 'flight: canopy exists', !! monkey.canopy );
	check( 'flight: lands on the ground', monkey.root.position.y < 0.05, monkey.root.position.y.toFixed( 3 ) );
	window.__result = { checks };

}

async function GPUdoneShot() { await GPU.queue.onSubmittedWorkDone(); }
main().catch( ( e ) => { console.error( e ); window.__result = { checks, error: String( e && e.stack || e ) }; } );
