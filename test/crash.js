import { GPU } from '../src/engine/gpu/GPU.js';
import { Vector3, Quaternion, Matrix4 } from '../src/engine/math/index.js';
import { Field } from '../src/field/Field.js';
import { importFiles } from '../src/import/index.js';
import { createPhysics } from '../src/physics/index.js';
import { buildLaunch, defaultEnv } from '../src/ui/launch.js';

// Crash page. Every case is a real 6-DOF flight of the sample rocket with the ejection delay far too long, so the chute
// never opens and it lands ballistic; the breakup physics runs on whatever pose, velocity and spin it arrives with. Nothing
// about the impact is set by hand. The motor picks the arrival:
//   side10  Estes C11, light breeze: lands about 10 m/s, side-on
//   nose37  Estes C11, still air: lands nose-first at about 37 m/s
//   tail41  AeroTech E30T, still air: lands tail-first at about 41 m/s (the fin end is the stable end, so it is the common
//           fast arrival of a finned rocket)
// The driver (crash.drive.mjs) captures the frames; window.__crash is what it calls.

const GPUdone = () => GPU.queue.onSubmittedWorkDone();
const errors = [];
window.addEventListener( 'error', ( e ) => errors.push( String( e.message ) ) );
window.addEventListener( 'unhandledrejection', ( e ) => errors.push( String( e.reason ) ) );
const origErr = console.error;
console.error = ( ...a ) => { errors.push( a.map( String ).join( ' ' ) ); origErr( ...a ); };
const params = new URLSearchParams( location.search );
const CASE = params.get( 'case' ) || 'side10';

// attitude with the nose (model +Y) along ax
function qFrom( ax ) {

	const n = Math.hypot( ...ax ); ax = ax.map( ( x ) => x / n );
	const d = ax[ 1 ];
	if ( d < - 0.9999999 ) return [ 1, 0, 0, 0 ];
	const q = [ - ax[ 2 ], 0, ax[ 0 ], 1 + d ], l = Math.hypot( ...q );
	return q.map( ( x ) => x / l );

}

async function main() {

	const canvas = document.getElementById( 'c' );
	const field = window.__field = new Field( canvas );
	await field.init( {} );
	await importFiles( [], { inThread: true } ).catch( () => null );
	const bytes = new Uint8Array( await ( await fetch( '/samples/sample_rocket.stl' ) ).arrayBuffer() );
	const model = await importFiles( [ { name: 'sample_rocket.stl', bytes } ], { inThread: true, usePreset: false } );
	const physics = await createPhysics( { dataUrl: '/data', useWorker: false } );
	const motors = physics.motorsFor( model.spec.mount );
	const still = { altitude: 0, temperature: 288.15, pressure: 101325, humidity: 0, windSpeed: 0, windFrom: 0, gustiness: 0, cloud: 0.2, rain: 0, sun: defaultEnv().sun };
	const CASES = {
		side10: { motorId: ( motors.find( ( m ) => m.fits !== false ) || motors[ 0 ] ).id, delay: 40, env: { ...defaultEnv(), windSpeed: 2 } },
		nose37: { motorId: 'Estes_C11_24', delay: 60, env: still },
		tail41: { motorId: 'AeroTech_E30T_24', delay: 60, env: still },
	};
	const C = CASES[ CASE ];
	const launch = buildLaunch( { motorId: C.motorId, delay: C.delay, deploy: 'ejection', chuteD: 0.45, chuteCd: 0.75, railLen: 0.91, railAngle: 0, railHeading: 0, env: C.env, ride: false, canopy: 0, seed: 20260611 } );
	const motorId = C.motorId;
	const result = await physics.simulate( model.spec, launch );

	field.setRocket( model );
	if ( params.get( 'mode' ) === 'printed' ) field.rocket.setMode( 'printed' );
	field.setEnvironment( launch.env );
	field.setRenderScale( 1 );
	field.play( result, launch );
	const F = field.flight, res = result.breakup;
	window.__info = { case: CASE, motorId, hasBreakup: !! res, landing: F.landedAt, fail: result.failures.map( ( f ) => ( { type: f.type, message: f.message || '', detail: f.detail } ) ), summary: res ? res.words && res.words.text : '' };
	if ( ! res ) { window.__ready = true; return; }
	const gp = res.soil.contactPoint;
	const gh = field.terrainData.heightAt( gp[ 0 ], gp[ 2 ] );
	field.post.motionBlur.shutter.value = 0;
	// frame the whole debris field: its centre is the mean of the contact point and the resting pieces
	const fr = res.fragments;
	// pieces thrown farther than NEAR metres (a snapped fin can sail 25 m) leave the picture, as they do for a real bystander
	const NEAR = 4;
	const near = fr.filter( ( f ) => Math.hypot( f.com[ 0 ] - gp[ 0 ], f.com[ 2 ] - gp[ 2 ] ) <= NEAR );
	const cen = [ gp[ 0 ], gp[ 2 ] ];
	for ( const f of near ) { cen[ 0 ] += f.com[ 0 ]; cen[ 1 ] += f.com[ 2 ]; }
	cen[ 0 ] /= near.length + 1; cen[ 1 ] /= near.length + 1;
	let rad = 0.25;
	for ( const f of near ) rad = Math.max( rad, Math.hypot( f.com[ 0 ] - cen[ 0 ], f.com[ 2 ] - cen[ 1 ] ) + 0.15 );
	const dist = Math.max( 0.75, rad * 2.2 );
	const setCam = ( px, py, pz, tx, ty, tz, fov ) => { field.cameras.override = { pos: new Vector3( px, py, pz ), target: new Vector3( tx, ty, tz ), fov }; };
	const wide = () => setCam( cen[ 0 ] + dist * 0.55, gh + 0.25 + dist * 0.38, cen[ 1 ] + dist * 0.85, cen[ 0 ], gh + 0.04, cen[ 1 ], 40 );
	// ?app=1: no test camera at all, the app's own ground camera from the first frame of the flight
	if ( params.get( 'app' ) ) { field.cameras.override = null; field.cameras.set( 'ground' ); } else wide();
	field.setTimeScale( 1 );
	field.timeScale = 1;
	const cr = field.crash;
	const X = [ 0, 0, 0 ], Q = [ 0, 0, 0, 1 ];
	const worldOf = ( p, local ) => new Vector3( ...local ).applyMatrix4( p.mesh.matrix );
	const pieceOfBody = ( i ) => cr.pieces.find( ( p ) => ! p.part && p.body === cr.repMap[ i ] && p.partId === res.bodies[ i ].partId ) || cr.pieces.find( ( p ) => p.body === cr.repMap[ i ] );
	window.__crash = {
		// run the field to flight time t at 60 Hz
		async seek( t ) { let g = 0; while ( F.t < t - 1e-4 && g ++ < 60000 ) { field.step( 1 / 60 ); if ( g % 20 === 0 ) { await GPUdone(); if ( cr.soilReady ) await cr.soilReady; } } await GPUdone(); },
		// render without advancing time (the sway of the grass would swamp a pixel diff at a long lens)
		async still( n = 3 ) { for ( let i = 0; i < n; i ++ ) field.step( 0 ); await GPUdone(); },
		async frame( n = 1 ) { for ( let i = 0; i < n; i ++ ) field.step( 1 / 60 ); await GPUdone(); },
		report: () => ( { ...cr.report(), active: cr.active, t: cr.t, ft: F.t, centroid: cr.centroid ? cr.centroid.toArray() : null, poses: cr.pieces.map( ( p ) => { cr.bodyPose( p.body, cr.t, X, Q ); return [ ...X, ...Q ]; } ) } ),
		contact: () => F.landedAt - res.rewound,
		res: () => ( { fragmentCount: res.fragmentCount, atRest: res.atRest, tEnd: res.tEnd, rewound: res.rewound, maxDepth: res.soil.maxDepth, text: res.words && res.words.text, closure: res.energy.closure, speed: res.impact.speed, mode: res.impact.mode, brokenCount: res.brokenCount, peakForce: res.soil.peakForce } ),
		wide,
		hideGrass( hide ) { for ( const m of field.vegetation.grass.meshes ) m.visible = ! hide; },
		// the centre of the debris (the contact point and the near fragments) in normalised device coordinates; the middle 40 % is |x|,|y| < 0.4
		debrisCentre() {

			field.camera.updateMatrixWorld( true );
			const c = cr.nearC ? cr.nearC.clone() : new Vector3( cen[ 0 ], gh, cen[ 1 ] );
			const ndc = c.project( field.camera );
			return { x: ndc.x, y: ndc.y, ok: ndc.z > 0 && ndc.z < 1 && Math.abs( ndc.x ) < 0.4 && Math.abs( ndc.y ) < 0.4 };

		},
		// fragments whose centre projects inside the picture: the count of separate pieces a viewer can see
		inFrame() {

			field.camera.updateMatrixWorld( true );
			let n = 0, nearN = 0;
			const seen = [];
			res.fragments.forEach( ( f, k ) => {

				const pts = f.members.map( ( b ) => { cr.bodyPose( b, cr.t, X, Q ); return new Vector3( X[ 0 ], X[ 1 ], X[ 2 ] ); } );
				const c = pts.reduce( ( a, v ) => a.add( v ), new Vector3() ).multiplyScalar( 1 / pts.length );
				const ndc = c.clone().project( field.camera );
				const ok = ndc.z > 0 && ndc.z < 1 && Math.abs( ndc.x ) < 1 && Math.abs( ndc.y ) < 1;
				if ( ok ) n ++;
				if ( near.includes( f ) && ok ) nearN ++;
				seen.push( [ k, f.members.length, + ndc.x.toFixed( 2 ), + ndc.y.toFixed( 2 ) ] );

			} );
			return { n, nearN, nearTotal: near.length, seen };

		},
		// camera shots: each crack seen from both sides, the most crushed piece, and the crater with its shards
		shots() {

			const out = [];
			const up = new Vector3( 0, 1, 0 );
			const R = res.layout.R;
			for ( const j of res.joints ) {

				if ( ! j.broken || j.type !== 'layer' ) continue;
				const A = pieceOfBody( j.a ), B = pieceOfBody( j.b );
				if ( ! A || ! B ) continue;
				const comA = res.bodies[ cr.repMap[ j.a ] ].com;
				const ctr = worldOf( A, [ 0, j.y - comA[ 1 ], 0 ] );
				const e = A.mesh.matrix.elements, n = new Vector3( e[ 4 ], e[ 5 ], e[ 6 ] ).normalize();
				for ( const side of [ 1, - 1 ] ) {

					const side3 = n.clone().multiplyScalar( side * 0.17 );
					const pos = ctr.clone().add( side3 ).addScaledVector( up, 0.12 );
					out.push( { name: `crack_layer${ j.layer }_${ side > 0 ? 'lower' : 'upper' }`, pos: pos.toArray(), target: ctr.toArray(), fov: 28 } );
				}

			}

			// every fracture face of every cut piece, straight on from 0.17 m along its own outward normal (read off the cap geometry), 11 degree lens
			cr.pieces.forEach( ( p, pi ) => {

				( p.faces || [] ).forEach( ( f, fi ) => {

					const c = worldOf( p, f.c ), nw = new Vector3( ...f.n ).transformDirection( p.mesh.matrix );
					const pos = c.clone().addScaledVector( nw, 0.17 ).addScaledVector( up, 0.02 );
					pos.y = Math.max( pos.y, gh + 0.04 );
					out.push( { name: `face_p${ pi }_${ fi }`, pos: pos.toArray(), target: c.toArray(), fov: 11 } );
					// and the wall's edge itself at a 5 degree lens: the stepped, jagged break line, its tabs and the pale band
					const u = up.clone().addScaledVector( nw, - up.dot( nw ) ).normalize();
					const wall = c.clone().addScaledVector( u, R );
					const pc = wall.clone().addScaledVector( nw, 0.17 ).addScaledVector( u, 0.02 );
					pc.y = Math.max( pc.y, gh + 0.04 );
					out.push( { name: `edge_p${ pi }_${ fi }`, pos: pc.toArray(), target: wall.toArray(), fov: 5 } );

				} );

			} );

			// the most crushed joint
			let worst = null;
			for ( const j of res.joints ) if ( j.type !== 'fin' && j.stroke > ( worst ? worst.stroke : 0.003 ) ) worst = j;
			if ( worst ) {

				const P = pieceOfBody( worst.a ), com = res.bodies[ cr.repMap[ worst.a ] ].com;
				const ctr = worldOf( P, [ 0, worst.y - com[ 1 ], 0 ] );
				out.push( { name: `crush_${ ( worst.stroke * 1000 ).toFixed( 0 ) }mm`, pos: ctr.clone().add( new Vector3( 0.16, 0.14, 0.16 ) ).toArray(), target: ctr.toArray(), fov: 30 } );

			}

			const cp = new Vector3( gp[ 0 ], gh, gp[ 2 ] );
			out.push( { name: 'crater', pos: cp.clone().add( new Vector3( 0.3, 0.32, 0.3 ) ).toArray(), target: cp.clone().add( new Vector3( 0, 0.01, 0 ) ).toArray(), fov: 34 } );
			void R;
			return out;

		},
		setCam: ( s ) => setCam( s.pos[ 0 ], s.pos[ 1 ], s.pos[ 2 ], s.target[ 0 ], s.target[ 1 ], s.target[ 2 ], s.fov ),
		appCam( on, name = 'ground' ) {

			if ( on ) { field.cameras.override = null; field.cameras.set( name ); } else wide();

		},
		// the debris (every piece, the divot, the ejecta) on or off, for the pixel diff
		hideDebris( hide ) { cr.group.visible = ! hide; field.rocket.group.visible = ! hide; for ( const q of cr.puffs || [] ) { if ( hide ) { q._d = q.dens; q.dens = 0; } else if ( q._d !== undefined ) q.dens = q._d; } },
		camInfo: () => ( { name: field.cameras.name, fov: field.camera.fov, dist: cr.nearC ? field.camera.position.distanceTo( cr.nearC ) : 0, framing: ( () => { const f = cr.framing(); return f ? { len: f.length, pos: f.pos.toArray() } : null; } )() } ),
		pieceInfo: () => cr.pieces.map( ( p ) => [ p.partId, p.body, res.bodies[ p.body ].kind, p.part ? 'whole' : p.tris + ' tris ' + p.caps + ' caps' ].join( ' ' ) ),
		errors: () => errors.slice(),
	};
	window.__ready = true;

}

main().catch( ( e ) => { window.__result = { checks: [], error: String( e && e.stack || e ) }; } );
