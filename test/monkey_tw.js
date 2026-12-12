import { attachField } from '../src/tw/surface.js';
import { Matrix4, Quaternion, Vector3 } from '../src/tw/engine/math/index.js';
import { tube, lathe } from '../src/shapes.js';

// Standalone check of the capuchin through src/tw on grass. Every state the app produces, driven by hand:
//   window.__scene( name )   start a scene          window.__advance( s )  run the state clock without drawing
//   window.__hold( true )    stop the clock         window.__bench( n )    frame cost with and without fur
// ?scene=name starts one by itself.

const { sin, cos, PI, hypot } = Math;
const rod = tube( 1, 1, 0, 12 );
const ball = lathe( Array.from( { length: 12 }, ( _, j ) => [ sin( PI * j / 11 ), - cos( PI * j / 11 ) ] ), 18 );
const T = ( x, y, z ) => new Matrix4().makeTranslation( x, y, z );
const S = ( x, y = x, z = x ) => new Matrix4().makeScale( x, y, z );
const Q = ( q ) => new Matrix4().makeRotationFromQuaternion( new Quaternion( ...q ).normalize() );
const SUN = { cloud: 28, haze: 22, rain: 0, wind: 2, lat: 39, day: 168, hour: 15 };
const HANG = 0.76;

// the rocket of the ride scenes: 0.9 m, radius 18 mm
const ROCKET = { L: 0.9, r: 0.018 };
const rocketItems = ( pos, q ) => [
	{ p: rod, matrix: T( ...pos ).multiply( Q( q ) ).multiply( S( ROCKET.r, ROCKET.r, ROCKET.L ) ), color: '#eeeef0', kind: 0, alpha: 1 },
	{ p: rod, matrix: T( ...pos ).multiply( Q( q ) ).multiply( S( ROCKET.r * 1.02, ROCKET.r * 1.02, 0.1 ) ), color: '#fc5a1d', kind: 0, alpha: 1 } ];
// e: 0 open above the hand, 1 draped flat on the grass beside him ( the rope has let go )
const canopyItems = ( hand, D, e = 0 ) => {

	const dx = cos( 1.9 ) * 0.8 * D * e, dy = sin( 1.9 ) * 0.8 * D * e, cz = ( hand[ 2 ] - HANG + 0.03 ) * e + ( hand[ 2 ] + 0.85 ) * ( 1 - e );
	const items = [ { p: ball, matrix: T( hand[ 0 ] + dx, hand[ 1 ] + dy, cz ).multiply( S( D / 2, D / 2, D * 0.2 * ( 1 - 0.94 * e ) ) ), color: '#138aca', kind: 0, alpha: 1 } ];
	for ( let i = 0; i < ( e > 0 ? 0 : 8 ); i ++ ) {

		const a = i * PI / 4, tip = [ hand[ 0 ] + cos( a ) * D * 0.48, hand[ 1 ] + sin( a ) * D * 0.48, hand[ 2 ] + 0.85 ];
		const d = [ hand[ 0 ] - tip[ 0 ], hand[ 1 ] - tip[ 1 ], hand[ 2 ] - tip[ 2 ] ], len = hypot( ...d );
		const q = new Quaternion().setFromUnitVectors( new Vector3( 0, 0, 1 ), new Vector3( d[ 0 ] / len, d[ 1 ] / len, d[ 2 ] / len ) );
		items.push( { p: rod, matrix: T( ...tip ).multiply( new Matrix4().makeRotationFromQuaternion( q ) ).multiply( S( 0.0025, 0.0025, len ) ), color: '#e1d7bc', kind: 0, alpha: 1 } );

	}

	return items;

};

const tilt = ( a ) => [ sin( a / 2 ), 0, 0, cos( a / 2 ) ];

const ring = ( speed, pose ) => ( t ) => {

	const R = 3, w = speed / R, a = w * t;
	const pos = [ R * cos( a ), R * sin( a ), 0 ];
	return { state: { pose, pos, heading: a + PI / 2, nose: [ 0, 0, 3 ], release: - 1, t }, look: { at: [ pos[ 0 ], pos[ 1 ], 0.25 ], off: [ - 1.1 * cos( a ) - 1.0 * sin( a ), - 1.1 * sin( a ) + 1.0 * cos( a ), 0.3 ], fov: 0.6 } };

};

const still = ( pose, hop = false ) => ( t ) => ( {
	state: { pose, pos: [ 0, 0, hop ? Math.max( 0, 0.165 * sin( t * 9.3 ) ) : 0 ], heading: 0.3, nose: [ 3, 1, 4 ], release: - 1, t },
	look: { at: [ 0, 0, 0.28 ], off: [ 0.45, - 1.3, 0.3 ], fov: 0.55 },
} );

// the rocket stands at ( 0, 0 ), tail on the ground; he climbs on, then it lifts and wobbles
const rocketAt = ( t ) => {

	const lift = t < 1.6 ? 0 : 0.5 * 12 * ( t - 1.6 ) ** 2;
	return { pos: [ 0, 0, Math.min( 25, lift ) ], q: tilt( 0.18 * sin( t * 2.1 ) ), length: ROCKET.L, radius: ROCKET.r };

};

const SCENES = {
	idle: still( 'idle' ),
	walk: ring( 0.7, 'walk' ),
	amble: ring( 2.0, 'amble' ),
	gallop: ring( 4.4, 'gallop' ),
	hop: still( 'hop', true ),
	flinch: still( 'flinch' ),
	look: still( 'look' ),
	climb: ( t ) => {

		const p = Math.min( 1, t / 1.4 ), r = rocketAt( 0 );
		return { state: { pose: 'climb', pos: [ - 0.57, 0.02, 0 ], heading: 0, climb: p, rocket: r, release: - 1, t }, items: rocketItems( r.pos, r.q ), look: { at: [ - 0.1, 0, 0.25 ], off: [ - 0.9, - 1.1, 0.25 ], fov: 0.55 } };

	},
	grip: ( t ) => {

		const r = rocketAt( t + 1.6 + 1.2 );
		return { state: { pose: 'grip', pos: [ - 0.1, 0, 0 ], heading: 0, climb: 1, rocket: r, release: - 1, t }, items: rocketItems( r.pos, r.q ), look: { at: [ - 0.1, 0, r.pos[ 2 ] + 0.3 ], off: [ - 1.1, - 0.9, 0.1 ], fov: 0.5 } };

	},
	// released 16 m up: fall 1.5 s, canopy, descent, roll, cheer ( release at t 0 )
	flight: ( t ) => {

		// 24 m up: 1.5 s of fall, then 3 m/s under the canopy, touchdown at 5.8 s
		const g = 9.81, z0 = 24, zc = z0 - 0.5 * g * 1.5 * 1.5, tl = 1.5 + zc / 3;
		const z = t < 1.5 ? z0 - 0.5 * g * t * t : Math.max( 0, zc - 3 * ( t - 1.5 ) );
		const tm = Math.min( t, tl );
		const x = 1.4 * ( 1 - cos( tm * 0.5 ) ), y = 0.6 * sin( tm * 0.4 );
		const down = z <= 0.01;
		const state = { pose: down ? 'celebrate' : 'steer', pos: [ x, y, z ], heading: 0, nose: null, release: 0, t, home: [ 6, 0, 0 ] };
		const e = down ? Math.min( 1, ( t - tl ) / 1.5 ) : 0, e2 = e * e * ( 3 - 2 * e );
		const items = t >= 1.5 ? canopyItems( [ x, y, z + HANG ], Math.min( 1.55, 0.2 + ( t - 1.5 ) * 2 ), down ? Math.max( 1e-3, e2 ) : 0 ) : [];
		return { state, items, look: { at: [ x, y, Math.max( 0.45, z + 0.7 ) ], off: [ 2.4, - 4.2, 0.6 ], fov: 0.6 } };

	},
	furclose: ( t ) => ( { state: { pose: 'idle', pos: [ 0, 0, 0 ], heading: 0.3, release: - 1, t }, look: { at: [ 0.0, 0.0, 0.32 ], off: [ 0.12, - 0.3, 0.08 ], fov: 0.38 } } ),
	furback: ( t ) => ( { state: { pose: 'idle', pos: [ 0, 0, 0 ], heading: - 2.4, release: - 1, t }, look: { at: [ 0.0, 0.0, 0.22 ], off: [ 0.1, - 0.45, 0.2 ], fov: 0.5 } } ),
};

const canvas = document.querySelector( 'canvas' );
const hud = document.getElementById( 'hud' );
const surface = attachField( {}, canvas );
let driver = null, scene = 'idle', t = 0, held = false, frames = 0, last = null;
const s = { ...SUN };

async function boot() {

	await surface.meadow();
	const tw = surface.field;
	if ( ! tw || ! tw.monkey ) throw new Error( 'the field did not start' );
	window.__tw = tw;
	driver = tw.monkey;
	window.__driver = driver;
	const qs = new URLSearchParams( location.search );
	if ( qs.get( 'scene' ) ) scene = qs.get( 'scene' );
	canvas.dataset.loaded = 'true';
	requestAnimationFrame( loop );

}

function loop() {

	const dt = 1 / 60;
	if ( ! held ) t += dt;
	const f = SCENES[ scene ]( t );
	last = f;
	const L = f.look;
	surface.render( { monkey: f.state, eye: [ L.at[ 0 ] + L.off[ 0 ], L.at[ 1 ] + L.off[ 1 ], L.at[ 2 ] + L.off[ 2 ] ], target: L.at, origin: [ 0, 0, 0 ], s, list: f.items || [], fov: L.fov, time: t, wind: 2, up: [ 0, 0, 1 ] } );
	frames ++;
	hud.textContent = `${ scene }  t ${ t.toFixed( 2 ) }  pose ${ f.state.pose }  clip ${ driver.monkey.current }  shells ${ driver.shells }`;
	requestAnimationFrame( loop );

}

window.__scene = ( name ) => { scene = name; t = 0; held = false; };
window.__advance = ( sec ) => {

	// run the state clock without drawing: the driver sees every 1/60 s step
	const n = Math.round( sec * 60 );
	for ( let i = 0; i < n; i ++ ) { t += 1 / 60; driver.update( SCENES[ scene ]( t ).state, 1 / 60 ); }

};

window.__hold = ( v ) => { held = v; };
window.__time = () => t;
window.__frames = () => frames;
window.__info = () => ( { scene, t, clip: driver.monkey.current, shells: driver.shells, y: driver.root.position.y, visible: driver.root.visible } );
window.__bench = async ( n = 150 ) => {

	const run = async ( on ) => {

		driver.setFur( on );
		await new Promise( ( r ) => requestAnimationFrame( r ) );
		const f0 = frames, t0 = performance.now();
		while ( frames - f0 < n ) await new Promise( ( r ) => requestAnimationFrame( r ) );
		return ( performance.now() - t0 ) / n;

	};

	window.__tw.quality.auto = false;
	const a = await run( true ), b = await run( false ), c = await run( true );
	driver.setFur( true );
	const s0 = performance.now();
	for ( let i = 0; i < 200; i ++ ) driver.update( last.state, 1 / 60 );
	return { withFurMs: ( a + c ) / 2, noFurMs: b, driverUpdateMs: ( performance.now() - s0 ) / 200, shells: driver.shells };

};

boot().catch( ( e ) => { document.body.dataset.error = String( e && e.stack || e ); console.error( e ); } );
