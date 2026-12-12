import { GPU } from '../src/engine/gpu/GPU.js';
import { Vector3, Quaternion } from '../src/engine/math/index.js';
import { BoxGeometry, CylinderGeometry } from '../src/engine/geometry/index.js';
import { Field } from '../src/field/Field.js';
import { createCanopy } from '../src/field/Chute.js';
import { SAMPLE_STRIDE, S, SAMPLE_DT } from '../src/physics/sample.js';

// Field test page. Without ?manual it boots the field, plays the synthetic flight in fast time and
// reports checks (window.__result); with ?manual=1 it exposes window.__shot( name ) for
// test/field_shots.js (screenshots into test/.shots/field/).

const GPUdone = () => GPU.queue.onSubmittedWorkDone();
const checks = [];
const check = ( name, pass, detail = '' ) => checks.push( { name, pass: !! pass, detail: String( detail ) } );
window.__checks = checks;
const params = new URLSearchParams( location.search );

// ---- placeholder rocket: body tube, ogive-ish cone, three fins, a hinged leg and a removed stand
function partFrom( id, role, geo, assembled, extra = {} ) {

	const pos = geo.attributes.position.array, nor = geo.attributes.normal.array, idx = geo.index.array;
	return { id, name: id, role, triCount: idx.length / 3, positions: new Float32Array( pos ), normals: new Float32Array( nor ), indices: new Uint32Array( idx ), assembled: new Float32Array( assembled ), flight: { removed: false, hinge: null }, ...extra };

}

const T = ( x, y, z ) => [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1 ];
const RY = ( a, x, y, z ) => [ Math.cos( a ), 0, - Math.sin( a ), 0, 0, 1, 0, 0, Math.sin( a ), 0, Math.cos( a ), 0, x, y, z, 1 ];

export function placeholderRocket() {

	const r = 0.03, L = 0.55, nose = 0.14;
	const parts = [
		partFrom( 'body', 'body', new CylinderGeometry( r, r, L - nose, 32, 1, true ), T( 0, ( L - nose ) / 2, 0 ) ),
		partFrom( 'nose', 'nose', new CylinderGeometry( 0.002, r, nose, 32, 8 ), T( 0, L - nose + nose / 2, 0 ) ),
		partFrom( 'ring', 'ring', new CylinderGeometry( r * 1.01, r * 1.01, 0.02, 32 ), T( 0, 0.12, 0 ) ),
		partFrom( 'engine', 'engine', new CylinderGeometry( 0.016, 0.02, 0.04, 20 ), T( 0, - 0.01, 0 ) ),
	];
	for ( let i = 0; i < 3; i ++ ) parts.push( partFrom( 'fin' + i, 'fin', new BoxGeometry( 0.05, 0.09, 0.003 ), RY( i * Math.PI * 2 / 3, 0, 0.07, 0 ).map( ( v, k ) => k === 12 ? Math.cos( i * Math.PI * 2 / 3 ) * 0 : v ) ) );
	// move each fin out to the body surface: part frame is the fin box, offset by the radius plus half span
	for ( let i = 0; i < 3; i ++ ) {

		const a = i * Math.PI * 2 / 3, c = Math.cos( a ), s = Math.sin( a ), d = r + 0.025;
		parts[ 4 + i ].assembled = new Float32Array( [ c, 0, - s, 0, 0, 1, 0, 0, s, 0, c, 0, c * d, 0.07, - s * d, 1 ] );

	}

	const leg = partFrom( 'leg', 'leg', new BoxGeometry( 0.01, 0.08, 0.004 ), T( r + 0.005, 0.06, 0 ) );
	leg.flight = { removed: false, hinge: { pivot: [ r + 0.005, 0.1, 0 ], axis: [ 0, 0, 1 ], stowed: 0, deployed: - 0.9 } };
	const stand = partFrom( 'stand', 'decor', new BoxGeometry( 0.1, 0.01, 0.1 ), T( 0, - 0.05, 0 ) );
	stand.flight = { removed: true, hinge: null };
	parts.push( leg, stand );
	return { fileHash: 'test', fileName: 'placeholder', unitScale: 1, parts, ignored: [], problems: [], spec: { length: L, refRadius: r } };

}

// ---- synthetic flight: vertical boost 1.6 s after a 0.6 s wait, coast to ~290 m, chute at apogee
export function syntheticFlight() {

	const dt = SAMPLE_DT, lead = 0.6, burn = 1.6, acc = 42, g = 9.81, drift = 3, descent = 4.5;
	const vBurn = acc * burn, yBurn = 0.5 * acc * burn * burn;
	const coast = vBurn / g, yApex = yBurn + vBurn * coast - 0.5 * g * coast * coast;
	const tApex = lead + burn + coast, tOpen = tApex + 0.4, fall = ( yApex - 0.5 * g * 0.16 ) / descent;
	const tLand = tOpen + 1.2 + fall;
	const n = Math.ceil( ( tLand + 2 ) / dt );
	const samples = new Float32Array( n * SAMPLE_STRIDE );
	const q = new Quaternion();
	for ( let i = 0; i < n; i ++ ) {

		const t = i * dt, o = i * SAMPLE_STRIDE;
		let y = 0, x = 0, vy = 0, vx = 0, thrust = 0, burning = 0, chute = 0, tilt = 0;
		if ( t >= lead && t < lead + burn ) { const u = t - lead; y = 0.5 * acc * u * u; vy = acc * u; thrust = 12; burning = 1; } else if ( t >= lead + burn && t < tOpen ) {

			const u = t - lead - burn;
			y = yBurn + vBurn * u - 0.5 * g * u * u; vy = vBurn - g * u;
			tilt = Math.min( 1, Math.max( 0, ( t - ( tApex - 0.5 ) ) / 1 ) ) * 2.4;

		} else if ( t >= tOpen ) {

			const u = t - tOpen;
			const yo = yApex - 0.5 * g * 0.16;
			chute = Math.min( 1, u / 1.2 );
			const yy = u < 1.2 ? yo - u * 6 : yo - 7.2 - ( u - 1.2 ) * descent;
			y = Math.max( 0.03, yy ); vy = - descent; vx = drift; x = drift * u * 0.6;
			tilt = 2.4;

		}

		if ( t < lead ) { y = 0; vy = 0; }
		q.setFromAxisAngle( new Vector3( 0, 0, 1 ), tilt );
		samples.set( [ t, x, y + 0.0, 0, q.x, q.y, q.z, q.w, vx, vy, 0, 0, 0, 0, 0.12, 0.3, thrust, 0, 0, 0, chute, burning ], o );

	}

	const events = [
		{ type: 'ignition', t: lead }, { type: 'railExit', t: lead + 0.12 }, { type: 'burnout', t: lead + burn },
		{ type: 'apogee', t: tApex }, { type: 'ejection', t: tApex + 0.3 }, { type: 'deploy', t: tOpen }, { type: 'landing', t: tLand },
	];
	return { dt, samples, events, failures: [], monkey: null, summary: { apogee: yApex }, times: { lead, burn, tApex, tOpen, tLand } };

}

const ENV = { sun: { latitude: 45, dayOfYear: 170, hour: 12.5 }, cloud: 0.3, rain: 0, humidity: 0.5, windSpeed: 3, windFrom: 4.0 };
const V = ( x, y, z ) => new Vector3( x, y, z );
const SHOTS = {
	noon: { env: ENV, cam: [ V( 0, 1.7, 7 ), V( 0, 5, - 100 ) ] },
	meadow: { env: ENV, cam: [ V( - 20, 1.7, - 22 ), V( 60, 4, - 160 ) ], fov: 62 },
	golden: { env: { ...ENV, sun: { latitude: 45, dayOfYear: 170, hour: 19.4 }, cloud: 0.4 }, cam: [ V( 0, 1.7, 7 ), V( 0, 5, - 100 ) ] },
	overcast: { env: { ...ENV, cloud: 0.97, humidity: 0.7 }, cam: [ V( 0, 1.7, 7 ), V( 0, 5, - 100 ) ] },
	rain: { env: { ...ENV, cloud: 0.95, rain: 0.5, humidity: 0.9, sun: { latitude: 45, dayOfYear: 170, hour: 14 } }, cam: [ V( 0, 1.7, 7 ), V( 0, 5, - 100 ) ], settle: 300 },
	trees: { env: ENV, cam: [ V( - 20, 1.7, 20 ), V( - 250, 12, 75 ) ], fov: 40 },
	treeline_near: { env: ENV, cam: [ V( - 20, 1.7, 20 ), V( - 250, 12, 75 ) ], fov: 40 },
	treeline_far: { env: ENV, cam: [ V( - 20, 1.7, - 5 ), V( - 900, 15, - 250 ) ], fov: 50 },
	pad: { env: ENV, cam: [ V( 1.1, 0.45, 1.1 ), V( 0, 0.3, 0 ) ], fov: 45, rocket: true },
	pad_rail: { env: ENV, cam: [ V( 1.1, 0.7, 1.1 ), V( 0, 0.5, 0 ) ], fov: 45, rocket: true, motor: 29 },
	controller: { env: ENV, cam: [ V( 3.05, 0.26, 4.2 ), V( 3.4, 0.04, 3.6 ) ], fov: 40 },
	controller_top: { env: ENV, cam: [ V( 3.1, 0.5, 3.9 ), V( 3.4, 0.03, 3.6 ) ], fov: 42 },
	cable: { env: ENV, cam: [ V( 1.2, 0.9, 4.0 ), V( 2.2, 0.0, 2.2 ) ], fov: 55 },
	launch: { env: ENV, mode: 'ground', t: 0.75, speed: 1, settle: 2 },
	plume: { nomb: true, env: ENV, mode: 'ground', t: 1.3, speed: 1, cam: [ V( 4.5, 1.8, 5.5 ), V( 0, 9, 0 ) ], fov: 50, settle: 1 },
	plume_dusk: { nomb: true, env: { ...ENV, sun: { latitude: 45, dayOfYear: 170, hour: 19.6 } }, mode: 'chase', t: 1.0, chase: [ 1.2, 0.05, 1.5 ], settle: 90 },
	onboard100: { env: ENV, mode: 'onboard', yAbove: 100, speed: 1 },
	chase_down: { env: ENV, mode: 'chase', yAbove: 120, chase: [ 0.6, - 0.55, 4 ], speed: 1 },
	chute: { env: ENV, mode: 'chase', chuteT: 1.6, chase: [ 0.9, 0.12, 3.2 ], speed: 1 },
	chute_close: { env: ENV, mode: 'chase', chuteT: 3.0, chase: [ 0.7, 0.45, 1.6 ], speed: 1 },
	canopy: { env: ENV, canopy: 0.9, cam: [ V( 1.4, 1.6, 0.3 ), V( 0, 1.9, - 1.5 ) ], fov: 45, settle: 200 },
	chute_far: { env: ENV, mode: 'ground', chuteT: 14, speed: 1 },
	smoke: { env: ENV, mode: 'ground', t: 3.3, speed: 1, cam: [ V( 28, 1.7, 22 ), V( 0, 60, 0 ) ], fov: 45 },
	smoke_close: {  env: ENV, mode: 'ground', t: 2.4, speed: 1, cam: [ V( 6, 4, 6 ), V( 0, 14, 0 ) ], fov: 55 },
	landed: { env: ENV, mode: 'chase', landed: true, chase: [ 0.9, 0.18, 2.5 ] },
};

async function advance( field, tTarget, ts ) {

	field.timeScale = ts;
	let guard = 0;
	while ( field.flight && field.flight.t < tTarget - 1e-3 && guard ++ < 20000 ) {

		field.step( 1 / 60 );
		if ( guard % 16 === 0 ) await GPUdone();

	}

	await GPUdone();

}

async function main() {

	const canvas = document.getElementById( 'c' );
	const field = window.__field = new Field( canvas );
	const t0 = performance.now();
	await field.init( {} );
	check( 'init', true, `${ ( performance.now() - t0 ).toFixed( 0 ) } ms` );
	const model = placeholderRocket();
	const flight = syntheticFlight();
	field.setRocket( model );
	const events = [];
	for ( const type of [ 'ignition', 'railExit', 'burnout', 'apogee', 'ejection', 'deploy', 'landing', 'end' ] ) field.on( type, () => events.push( type ) );
	for ( let i = 0; i < 20; i ++ ) field.step( 1 / 60 );
	await GPUdone();
	window.__flight = flight;

	window.__frameTime = async ( n = 120 ) => {

		field.cameras.override = { pos: V( 0, 1.7, 7 ), target: V( 0, 5, - 100 ), fov: 55 };
		field.setEnvironment( ENV );
		for ( let i = 0; i < 30; i ++ ) field.step( 1 / 60 );
		await GPUdone();
		const t = performance.now();
		for ( let i = 0; i < n; i ++ ) { field.step( 1 / 60 ); if ( i % 10 === 9 ) await GPUdone(); }
		await GPUdone();
		return ( performance.now() - t ) / n;

	};

	window.__shot = async ( name ) => {

		const sh = SHOTS[ name ];
		field.stop();
		field.cameras.override = null;
		field.setRenderScale( 1 );
		field.post.motionBlur.shutter.value = sh.nomb ? 0 : 0.5;

		if ( sh.hide ) for ( const k of sh.hide ) field[ k ].mesh.visible = false;
		field.setEnvironment( sh.env );
		field.setTimeScale( 1 );
		field.wet = field.rainLevel;
		if ( sh.motor ) field.pad.setMotorDiameter( sh.motor ); else field.pad.setMotorDiameter( 18 );
		field.rocket.setVisible( !! ( sh.rocket || sh.mode ) );
		const tm = flight.times;
		if ( sh.cam ) field.cameras.override = { pos: sh.cam[ 0 ], target: sh.cam[ 1 ], fov: sh.fov || 55 };
		if ( sh.mode ) {

			field.play( flight, { motorDiameterMm: 18, parachute: { diameter: 0.45 } } );
			field.cameras.set( sh.mode );
			field.cameras.blend = 1;
			if ( sh.chase ) { field.cameras.chase.yaw = sh.chase[ 0 ]; field.cameras.chase.pitch = sh.chase[ 1 ]; field.cameras.chase.dist = sh.chase[ 2 ]; }
			if ( sh.t !== undefined ) await advance( field, sh.t, 1 );
			if ( sh.yAbove ) {

				// run to the height on the way up
				field.timeScale = 1;
				let guard = 0;
				while ( field.rocket.group.position.y < sh.yAbove && guard ++ < 4000 ) { field.step( 1 / 60 ); if ( guard % 16 === 0 ) await GPUdone(); }

			}

			if ( sh.chuteT !== undefined ) { field.flight.next = 0; await advance( field, tm.tOpen - 2.5, 40 ); await advance( field, tm.tOpen + sh.chuteT, 1 ); }
			if ( sh.landed ) { await advance( field, tm.tLand - 1, 60 ); await advance( field, tm.tLand + 3.0, 1 ); }

		}

		if ( sh.canopy ) {

			const cn = createCanopy( { kind: 'parachute', diameter: sh.canopy } );
			field.scene.add( cn.group );
			const st = { attach: V( 0, 1.5, - 1.5 ), axis: V( 0, 1, 0 ), wind: V( 0.4, 0, 0.2 ), velocity: V( 0, - 4.5, 0 ), inflation: 1, ground: ( x, z ) => field.terrainData.heightAt( x, z ), landed: false };
			field.addUpdate( ( dt ) => cn.update( dt, st ) );

		}

		const settle = sh.settle || 100;
		for ( let i = 0; i < settle; i ++ ) { field.step( 1 / 60 ); if ( i % 10 === 0 ) await GPUdone(); }
		await GPUdone();
		return { ok: true, t: field.flight ? +field.flight.t.toFixed( 2 ) : null, y: +field.rocket.group.position.y.toFixed( 1 ), cam: field.cameras.name };

	};

	if ( params.has( 'manual' ) ) { window.__ready = true; return; }

	// ---- automated checks: play the synthetic flight in fast time
	field.play( flight, { motorDiameterMm: 18, parachute: { diameter: 0.45 } } );
	await advance( field, flight.times.tLand + 2, 30 );
	await GPUdone();
	const want = [ 'ignition', 'railExit', 'burnout', 'apogee', 'ejection', 'deploy', 'landing' ];
	check( 'events fire in order', want.every( ( e, i ) => events[ i ] === e ), events.join( ',' ) );
	const p = field.rocket.group.position;
	const gh = field.terrainData.heightAt( p.x, p.z );
	check( 'rocket lands on the ground', Math.abs( p.y - gh ) < 1.0, p.y.toFixed( 2 ) + ' vs ' + gh.toFixed( 2 ) );
	field.cameras.set( 'onboard' );
	const order = [];
	for ( let i = 0; i < 4; i ++ ) window.dispatchEvent( new KeyboardEvent( 'keydown', { code: 'KeyC' } ) ), order.push( field.cameras.name );
	check( 'C cycles onboard>chase>walk>ground>onboard', order.join() === 'chase,walk,ground,onboard', order.join() );
	const tr0 = field.cameras.autoTrack;
	window.dispatchEvent( new KeyboardEvent( 'keydown', { code: 'KeyT' } ) );
	check( 'T toggles ground auto-track', field.cameras.autoTrack === ! tr0, String( field.cameras.autoTrack ) );
	window.dispatchEvent( new KeyboardEvent( 'keydown', { code: 'KeyT' } ) );
	check( 'no NaN pose', Number.isFinite( p.x + p.y + p.z ) );
	window.__result = { checks };

}

main().catch( ( e ) => { console.error( e ); window.__result = { checks, error: String( e && e.stack || e ) }; } );
