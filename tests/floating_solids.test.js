import test from 'node:test';
import assert from 'node:assert/strict';
import { trees, roofAt, eaves, solids, clear, orchardAt } from '../src/yard_geo.js';
import { makeWorld } from '../src/tw/monkey/roam.js';
import { MonkeyBody } from '../src/tw/monkey/body.js';

const { PI } = Math;
const buried = ( W, b ) => [ 0.1, 0.25 ].some( ( dz ) => W.solidAt( b.x, b.y, b.z + dz, 0.06 ) > b.z + dz );

test( 'a solid with z0 fills only z0 to its top: he walks under the high edge of the yard array', () => {

	const rack = solids.filter( ( s ) => s.name === 'ground rack' );
	assert.ok( rack.length >= 2 && rack.some( ( s ) => s.z0 > 1 ), 'the yard has the floating array slices' );
	const W = makeWorld( { trees, roofAt, eaves, solids, clear: ( x, y ) => clear( x, y ), orchardAt } );
	const hi = rack.reduce( ( a, s ) => ( s.top > a.top ? s : a ) );
	// from open ground on the high side, south under it
	const x = ( hi.x0 + hi.x1 ) / 2;
	const b = new MonkeyBody( W, { x, y: hi.y1 + 1.5, z: 0, heading: - PI / 2 } );
	let minY = 1e9;
	for ( let i = 0; i < 4 * 60; i ++ ) {

		b.step( { move: [ 1, 0 ], yaw: - PI / 2, run: 0 }, 1 / 60 );
		minY = Math.min( minY, b.y );
		assert.ok( ! buried( W, b ), 'inside the array at frame ' + i );

	}

	assert.ok( minY < hi.y0 - 0.05, 'walked right through under the high slice, to y ' + minY.toFixed( 2 ) + ' past ' + hi.y0 );
	assert.ok( b.z < 0.05, 'on the ground under it, z ' + b.z.toFixed( 3 ) );
	// the ground under it is free for the brain's planner too, and the slice's own footprint is not climbed through
	assert.ok( W.free( x, ( hi.y0 + hi.y1 ) / 2 ), 'open ground under the high edge' );
	assert.ok( W.solidAt( x, ( hi.y0 + hi.y1 ) / 2, 0.12, 0.06 ) < 0, 'no solid at foot height under it' );
	assert.ok( W.solidAt( x, ( hi.y0 + hi.y1 ) / 2, hi.top - 0.1, 0.06 ) >= hi.top, 'a solid at the slice itself' );

} );

test( 'he steps onto the low edge of a floating slab and stands on its top', () => {

	// a low edge ( 0.2 m, down to the ground ) rising into a slab that floats 0.9 m up
	const slab = [
		{ kind: 'box', name: 'rack', x0: 60, x1: 61, y0: 0, y1: 2, top: 0.2, z0: 0 },
		{ kind: 'box', name: 'rack', x0: 61, x1: 63, y0: 0, y1: 2, top: 1.3, z0: 0.9 },
	];
	const W = makeWorld( { solids: slab } );
	// onto the low edge from the ground
	const b = new MonkeyBody( W, { x: 58.5, y: 1, z: 0, heading: 0 } );
	for ( let i = 0; i < 2 * 60; i ++ ) { b.step( { move: [ 1, 0 ], yaw: 0, run: 0 }, 1 / 60 ); assert.ok( ! buried( W, b ), 'inside at frame ' + i ); if ( b.x > 60.5 ) break; }
	assert.ok( b.x > 60.2, 'got onto the low edge, x ' + b.x.toFixed( 2 ) );
	assert.ok( Math.abs( b.z - 0.2 ) < 1e-6, 'standing on its top, z ' + b.z );
	// the high slab over the ground beside it: walk under from the open side
	const c = new MonkeyBody( W, { x: 64.5, y: 1, z: 0, heading: Math.PI } );
	for ( let i = 0; i < 3 * 60; i ++ ) { c.step( { move: [ 1, 0 ], yaw: Math.PI, run: 0 }, 1 / 60 ); assert.ok( ! buried( W, c ), 'inside the slab at frame ' + i ); if ( c.x < 62.2 ) break; }
	assert.ok( c.x < 62.4, 'went in under the floating slab, x ' + c.x.toFixed( 2 ) );
	assert.ok( c.z < 0.05, 'on the ground under it' );
	// and the same slab is a top he can stand on once up: floorAt from a point beside it at its height
	assert.equal( W.floorAt( 62, 1, 1.3 ).z, 1.3, 'its top is a floor' );
	assert.equal( W.floorAt( 62, 1, 0 ).z, 0, 'but the floor from the ground is the ground' );

} );
