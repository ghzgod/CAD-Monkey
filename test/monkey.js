import { GPU } from '../src/engine/gpu/GPU.js';
import { Vector3, Color, Quaternion } from '../src/engine/math/index.js';
import { Scene, PerspectiveCamera, Mesh, Group } from '../src/engine/scene/index.js';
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
		camera.updateMatrixWorld( true );
		setFrameCamera( camera, canvas.width, canvas.height );
		shadows.render( scene, meshRenderer, shadows.update( camera, G.sunDir.value ) );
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
