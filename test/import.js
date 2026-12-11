// Import module in the browser, through the Web Worker path. Run: TEST_PORT=5201 node test/run.mjs import
import { importFiles } from '../src/import/index.js';

const checks = [];
const check = ( name, pass, detail = '' ) => checks.push( { name, pass: !! pass, detail } );

// count the workers the module starts, so the test proves the worker path ran
let started = 0;
const RealWorker = window.Worker;
window.Worker = class extends RealWorker { constructor( ...a ) { super( ...a ); started ++; } };

async function bytesOf( url ) { return new Uint8Array( await ( await fetch( url ) ).arrayBuffer() ); }

async function main() {

	check( 'Worker is available in this browser', typeof RealWorker === 'function' );

	// generated rocket, handed over as a File
	{
		const bytes = await bytesOf( '/samples/generated/rocket_exploded.stl' );
		const events = [];
		const before = started;
		const t0 = performance.now();
		const m = await importFiles( [ new File( [ bytes ], 'rocket_exploded.stl' ) ], { onProgress: e => events.push( e.stage ), usePreset: false } );
		const dt = performance.now() - t0;
		check( 'generated: a worker was started', started === before + 1 );
		check( 'generated: progress events arrived from the worker', events.length > 0 && events.includes( 'parse' ), [ ...new Set( events ) ].join( ',' ) );
		check( 'generated: six parts, nose body fincan mount ring ring', m.parts.length === 6 && [ 'nose', 'body', 'fincan', 'mount', 'ring' ].every( r => m.parts.some( p => p.role === r ) ), m.parts.map( p => p.role ).join() );
		check( 'generated: typed arrays came back as typed arrays', m.parts[ 0 ].positions instanceof Float32Array && m.parts[ 0 ].assembled instanceof Float32Array );
		const f = m.spec.finSets[ 0 ];
		check( 'generated: 3-fin set recovered through the worker', f && f.n === 3 && Math.abs( f.span - 0.08 ) < 0.0008, f && ( f.span * 1000 ).toFixed( 2 ) + ' mm' );
		check( 'generated: stable finned rocket (no unstable problem; motor data loaded on this thread)', ! m.problems.some( p => p.code === 'unstable' ), m.problems.map( p => p.code ).join() );
		console.log( 'generated import ' + dt.toFixed( 0 ) + ' ms' );
	}

	// the same bytes as { name, bytes }, finless: must raise unstable
	{
		const bytes = await bytesOf( '/samples/generated/rocket_finless.stl' );
		const m = await importFiles( [ { name: 'rocket_finless.stl', bytes } ], { usePreset: false } );
		const u = m.problems.find( p => p.code === 'unstable' );
		check( 'finless: unstable with a fins fix (stability on the main thread after the worker)', u && u.fix && u.fix.kind === 'fins' );
	}

	// Falcon 9 through the worker, algorithm only
	{
		const bytes = await bytesOf( '/samples/falcon9_crew_dragon.stl' );
		const t0 = performance.now();
		const m = await importFiles( [ { name: 'falcon9_crew_dragon.stl', bytes } ], { usePreset: false } );
		const dt = ( performance.now() - t0 ) / 1000;
		console.log( 'falcon import in the worker ' + dt.toFixed( 1 ) + ' s' );
		check( 'falcon: two shells ignored', m.ignored.length === 2 );
		const order = m.parts.filter( p => p.meta.stack && p.meta.placed ).sort( ( a, b ) => ( b.meta.stack.y0 + b.meta.L ) - ( a.meta.stack.y0 + a.meta.L ) ).map( p => p.id );
		check( 'falcon: stack order p24 p1 p22 p23 p16 p0 p2', order.join() === 'p24,p1,p22,p23,p16,p0,p2', order.join() );
		check( 'falcon: engine section removed', m.parts.find( p => p.id === 'p2' ).flight.removed === true );
		const legs = m.parts.filter( p => p.role === 'leg' );
		check( 'falcon: four hinged legs', legs.length === 4 && legs.every( l => l.flight.hinge && l.meta.placed ) );
		check( 'falcon: lugs and grid fins placed', m.parts.filter( p => p.role === 'lug' && p.meta.placed ).length === 2 && m.parts.filter( p => p.role === 'gridfin' && p.meta.placed ).length === 4 );
		check( 'falcon: Estes 18 mm bore listed as info, no no-mount block', ! m.problems.some( p => p.code === 'no-mount' && p.severity !== 'info' ) );
		check( 'falcon: Falcon parse + analysis under 30 s in a worker on this machine', dt < 30, dt.toFixed( 1 ) + ' s' );
	}

	// the shipped preset opens the Falcon assembled without any search
	{
		const bytes = await bytesOf( '/samples/falcon9_crew_dragon.stl' );
		const m = await importFiles( [ { name: 'falcon9_crew_dragon.stl', bytes } ] );
		check( 'falcon preset: engine removed and legs hinged on open', m.parts.find( p => p.id === 'p2' ).flight.removed === true && m.parts.filter( p => p.role === 'leg' && p.flight.hinge ).length === 4 );
	}

	window.__result = { checks };

}

main().catch( e => { console.error( e ); window.__result = { checks, error: String( e && e.stack || e ) }; } );
