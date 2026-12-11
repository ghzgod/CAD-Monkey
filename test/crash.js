import { GPU } from '../src/engine/gpu/GPU.js';
import { Vector3 } from '../src/engine/math/index.js';
import { Field } from '../src/field/Field.js';
import { importFiles } from '../src/import/index.js';
import { createPhysics } from '../src/physics/index.js';
import { buildLaunch, defaultEnv } from '../src/ui/launch.js';

// Crash page: flies the sample rocket with the ejection delay far too long, so it lands ballistic, and exposes the
// stepping the driver needs (window.__crash). The driver (crash.drive.mjs) captures the frames and reads the checks.

const GPUdone = () => GPU.queue.onSubmittedWorkDone();
const errors = [];
window.addEventListener( 'error', ( e ) => errors.push( String( e.message ) ) );
window.addEventListener( 'unhandledrejection', ( e ) => errors.push( String( e.reason ) ) );
const origErr = console.error;
console.error = ( ...a ) => { errors.push( a.map( String ).join( ' ' ) ); origErr( ...a ); };

async function main() {

	const canvas = document.getElementById( 'c' );
	const field = window.__field = new Field( canvas );
	await field.init( {} );
	await importFiles( [], { inThread: true } ).catch( () => null );
	const bytes = new Uint8Array( await ( await fetch( '/samples/sample_rocket.stl' ) ).arrayBuffer() );
	const model = await importFiles( [ { name: 'sample_rocket.stl', bytes } ], { inThread: true, usePreset: false } );
	const physics = await createPhysics( { dataUrl: '/data', useWorker: false } );
	const motors = physics.motorsFor( model.spec.mount );
	const motor = ( motors.find( ( m ) => m.fits !== false ) || motors[ 0 ] );
	const motorId = motor.id || motor.motorId || motor;
	const launch = buildLaunch( { motorId, delay: 40, deploy: 'ejection', chuteD: 0.45, chuteCd: 0.75, railLen: 0.91, railAngle: 0, railHeading: 0, env: { ...defaultEnv(), windSpeed: 2 }, ride: false, canopy: 0, seed: 20260611 } );
	const result = await physics.simulate( model.spec, launch );
	field.setRocket( model );
	field.setEnvironment( launch.env );
	field.setRenderScale( 1 );
	field.play( result, launch );
	const F = field.flight, res = result.breakup;
	window.__info = { motorId, hasBreakup: !! res, landing: F.landedAt, fail: result.failures.map( ( f ) => ( { type: f.type, message: f.message || '', detail: f.detail } ) ), summary: res ? res.words && res.words.text : '' };
	if ( ! res ) { window.__ready = true; return; }
	const gp = res.soil.contactPoint;
	const gh = field.terrainData.heightAt( gp[ 0 ], gp[ 2 ] );
	field.post.motionBlur.shutter.value = 0;
	field.cameras.override = { pos: new Vector3( gp[ 0 ] + 0.8, gh + 0.7, gp[ 2 ] + 1.05 ), target: new Vector3( gp[ 0 ], gh + 0.12, gp[ 2 ] ), fov: 46 };
	field.setTimeScale( 1 );
	field.timeScale = 1;
	window.__crash = {
		// run the field to flight time t at 60 Hz
		async seek( t ) { let g = 0; while ( F.t < t - 1e-4 && g ++ < 40000 ) { field.step( 1 / 60 ); if ( g % 20 === 0 ) await GPUdone(); } await GPUdone(); },
		async frame( n = 1 ) { for ( let i = 0; i < n; i ++ ) field.step( 1 / 60 ); await GPUdone(); },
		report: () => ( { ...field.crash.report(), active: field.crash.active, t: field.crash.t, ft: F.t } ),
		contact: () => F.landedAt - res.rewound,
		res: () => ( { fragmentCount: res.fragmentCount, atRest: res.atRest, tEnd: res.tEnd, rewound: res.rewound, maxDepth: res.soil.maxDepth, text: res.words && res.words.text, closure: res.energy.closure, speed: res.impact.speed, mode: res.impact.mode } ),
		// close-up on the debris at rest: from the side the camera already sits on, d metres away
		look( d, up = 0.25, side = 0 ) {

			const fr = res.fragments, c = [ 0, 0, 0 ];
			for ( const f of fr ) { c[ 0 ] += f.com[ 0 ] / fr.length; c[ 2 ] += f.com[ 2 ] / fr.length; }
			const y = field.terrainData.heightAt( c[ 0 ], c[ 2 ] ), a = 0.78 + side;
			field.cameras.override = { pos: new Vector3( c[ 0 ] + Math.sin( a ) * d, y + up, c[ 2 ] + Math.cos( a ) * d ), target: new Vector3( c[ 0 ], y + 0.01, c[ 2 ] ), fov: 40 };

		},
		pieceInfo: () => field.crash.pieces.map( ( p ) => [ p.partId, p.body, res.bodies[ p.body ].kind, p.part ? 'whole' : p.tris + ' tris ' + p.caps + ' caps ' + ( () => { const e = p.mesh.matrix.elements, v = p.verts; let lo = [ 1e9, 1e9, 1e9 ], hi = [ - 1e9, - 1e9, - 1e9 ]; for ( let i = 0; i < v.length; i += 3 ) for ( let k = 0; k < 3; k ++ ) { const w = e[ k ] * v[ i ] + e[ 4 + k ] * v[ i + 1 ] + e[ 8 + k ] * v[ i + 2 ] + e[ 12 + k ]; lo[ k ] = Math.min( lo[ k ], w ); hi[ k ] = Math.max( hi[ k ], w ); } return 'world ' + lo.map( ( x ) => x.toFixed( 3 ) ) + ' .. ' + hi.map( ( x ) => x.toFixed( 3 ) ) + ' vis ' + p.mesh.visible; } )() ].join( ' ' ) ).concat( [ 'bodies: ' + res.bodies.map( ( b, i ) => i + ':' + b.kind + ':' + b.partId ).join( ' ' ), 'joints: ' + res.joints.map( ( j ) => j.type + ( j.broken ? 'X' : '' ) + '(' + j.a + '-' + j.b + ')' ).join( ' ' ) ] ),
		errors: () => errors.slice(),
	};
	window.__ready = true;

}

main().catch( ( e ) => { window.__result = { checks: [], error: String( e && e.stack || e ) }; } );
