import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeWorld } from '../src/tw/monkey/roam.js';
import { MonkeyBody } from '../src/tw/monkey/body.js';
import { createPet } from '../src/pet.js';
import { parseTown, townRoofAt, townSolids, townForMonkey } from '../src/town.js';

const { hypot } = Math;

// a flat-roofed building, 4 m high: x 100..112, y -20..-8
const BOX = { x0: 100, x1: 112, y0: - 20, y1: - 8, h: 4 };
const boxRoof = ( x, y ) => ( x >= BOX.x0 && x <= BOX.x1 && y >= BOX.y0 && y <= BOX.y1 ? BOX.h : - 1 );
const world = ( trees = [] ) => makeWorld( { town: { roofAt: boxRoof, trees, lanes: [], yardHalf: 20 } } );

const buried = ( W, b ) => W.solidAt( b.x, b.y, b.z + 0.1, 0.06 ) > b.z + 0.1;

test( 'a scripted run into a town wall never enters the building', () => {

	const W = world();
	const b = new MonkeyBody( W, { x: 90, y: - 14, z: 0, heading: 0 } );
	let maxX = - 1e9;
	for ( let i = 0; i < 20 * 60; i ++ ) {

		b.step( { move: [ 1, 0 ], yaw: 0, run: 2 }, 1 / 60 );
		maxX = Math.max( maxX, b.x );
		assert.ok( ! buried( W, b ), 'inside the wall at frame ' + i );

	}

	assert.ok( maxX <= BOX.x0 + 1e-6, 'stopped at the wall, reached x ' + maxX.toFixed( 3 ) );
	assert.ok( maxX > BOX.x0 - 0.5, 'and walked up to it, reached x ' + maxX.toFixed( 3 ) );
	assert.ok( b.z < 0.05, 'did not climb a 4 m wall' );

} );

test( 'a real town building ( from town.json ) stops him too', () => {

	parseTown( JSON.parse( fs.readFileSync( new URL( '../public/town.json', import.meta.url ), 'utf8' ) ) );
	const s = townSolids.find( ( q ) => q.roof !== 'fan' && q.x0 < - 600 ) || townSolids[ 0 ];
	const W = makeWorld( { town: { roofAt: townRoofAt, trees: [], lanes: [], yardHalf: 20 } } );
	let hits = 0, runs = 0;
	for ( const dir of [ [ 1, 0 ], [ 0, 1 ], [ - 1, 0 ], [ 0, - 1 ] ] ) {

		// from 25 m out on each side, straight at the middle
		const cx = ( s.x0 + s.x1 ) / 2, cy = ( s.y0 + s.y1 ) / 2;
		const sx = cx - dir[ 0 ] * ( ( s.x1 - s.x0 ) / 2 + 25 ), sy = cy - dir[ 1 ] * ( ( s.y1 - s.y0 ) / 2 + 25 );
		if ( townRoofAt( sx, sy ) >= 0 ) continue; // the run would start inside another building
		runs ++;
		const b = new MonkeyBody( W, { x: sx, y: sy, z: 0, heading: Math.atan2( dir[ 1 ], dir[ 0 ] ) } );
		for ( let i = 0; i < 30 * 60; i ++ ) {

			b.step( { move: [ 1, 0 ], yaw: Math.atan2( dir[ 1 ], dir[ 0 ] ), run: 2 }, 1 / 60 );
			assert.ok( ! buried( W, b ), 'inside the real building at frame ' + i );
			if ( townRoofAt( b.x, b.y ) >= 0 ) assert.ok( b.z >= townRoofAt( b.x, b.y ) - 0.1, 'standing in the footprint below the roof' );

		}

		if ( hypot( b.x - cx, b.y - cy ) < ( s.x1 - s.x0 + s.y1 - s.y0 ) / 2 + 2 ) hits ++;

	}

	assert.ok( runs >= 2 && hits >= 1, 'runs ' + runs + ', reached the building in ' + hits );

} );

test( 'he climbs a town tree and gets onto a flat roof from its crown', () => {

	const tree = { x: 98.4, y: - 14, h: 7, crown: 2.6 };
	const W = world( [ tree ] );
	assert.ok( W.poles.some( ( p ) => hypot( p.x - tree.x, p.y - tree.y ) < 0.01 ), 'the town tree is a climbable pole' );
	const b = new MonkeyBody( W, { x: 99.5, y: - 14, z: 0, heading: Math.PI } );
	// walk to the trunk holding grab, up it, out onto the crown, then east
	let phase = 'walk', maxZ = 0;
	for ( let i = 0; i < 40 * 60 && phase !== 'done'; i ++ ) {

		let I;
		if ( phase === 'walk' ) { I = { move: [ 1, 0 ], yaw: Math.PI, run: 0, grab: true }; if ( b.state === 'climb' ) phase = 'up'; }
		if ( phase === 'up' ) { I = { move: [ 1, 0 ], yaw: b.heading, run: 0, grab: true }; if ( b.state !== 'climb' ) phase = 'out'; }
		if ( phase === 'out' ) { I = { move: [ 1, 0 ], yaw: 0, run: 1 }; if ( b.on === 'roof' && b.state === 'ground' && b.x > BOX.x0 + 1 ) phase = 'done'; }
		b.step( I, 1 / 60 );
		maxZ = Math.max( maxZ, b.z );
		assert.ok( ! buried( W, b ), 'inside geometry at frame ' + i + ' phase ' + phase );

	}

	assert.ok( maxZ > 4.5, 'climbed the trunk, highest ' + maxZ.toFixed( 2 ) );
	assert.equal( phase, 'done', 'reached the roof, ended ' + b.state + ' on ' + b.on + ' at ' + b.x.toFixed( 2 ) + ',' + b.y.toFixed( 2 ) + ',' + b.z.toFixed( 2 ) );
	assert.ok( Math.abs( b.z - BOX.h ) < 0.05, 'standing on the roof, z ' + b.z.toFixed( 3 ) );
	// and walks on across it without leaving or sinking
	for ( let i = 0; i < 4 * 60; i ++ ) { b.step( { move: [ 0.5, 0 ], yaw: 0, run: 0 }, 1 / 60 ); assert.ok( b.on === 'roof' && Math.abs( b.z - BOX.h ) < 0.05, 'stays on the roof' ); }

} );

test( 'left alone he sometimes goes out to a town tree and never ends inside a solid', () => {

	parseTown( JSON.parse( fs.readFileSync( new URL( '../public/town.json', import.meta.url ), 'utf8' ) ) );
	const pet = createPet( { seed: 3 } );
	const W = pet.W, b = pet.body;
	W.attachTown( townForMonkey( W.center[ 0 ], W.center[ 1 ], 220 ) );
	pet.brain.rebuild();
	assert.ok( W.townOut.length > 0, 'a town tree is reachable from the lanes' );
	const ctx = { dt: 1 / 30, time: 0, phase: 'idle', ride: false, flying: false, counting: false, pad: [ 0, - 6, 0 ], stand: 1, padHeight: 0.4, nose: [ 0, - 6, 3 ], q: [ 0, 0, 0, 1 ], rocketPos: [ 0, - 6, 0.4 ], length: 0.8, radius: 0.02, landing: null, afterApogee: false, t: - 1, release: - 1, flightPos: null, down: false };
	let out = 0; const bad = [];
	for ( let i = 0; i < 8 * 60 * 30; i ++ ) {

		pet.frame( ctx );
		assert.ok( Number.isFinite( b.x + b.y + b.z ), 'finite' );
		if ( W.townOut.some( ( t ) => hypot( t.x - b.x, t.y - b.y ) < 3 ) ) out ++;
		if ( b.state === 'ground' && i % 10 === 0 && buried( W, b ) ) bad.push( [ b.x, b.y, b.z ] );

	}

	assert.ok( out > 30, 'he reached a town tree, frames near one ' + out );
	assert.deepEqual( bad.slice( 0, 3 ), [] );

} );
