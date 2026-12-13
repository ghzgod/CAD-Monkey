import test from 'node:test';
import assert from 'node:assert/strict';
import { trees, roofAt, eaves, solids, clear, orchardAt } from '../src/yard_geo.js';
import { makeWorld } from '../src/tw/monkey/roam.js';
import { MonkeyBody } from '../src/tw/monkey/body.js';
import { createPet } from '../src/pet.js';

const { hypot, atan2, sin, cos, PI } = Math;
const build = ( extra = [] ) => makeWorld( { trees, roofAt, eaves, solids: [ ...solids, ...extra ], clear: ( x, y ) => clear( x, y ), orchardAt } );

// body and paw points of the capsule: none may be inside geometry ( the world's own blocking test )
function inside( W, b, why ) {

	const bad = [];
	// the trunk of the body and a point on its back, just clear of the floor under it
	for ( const dz of [ 0.1, 0.25 ] ) if ( W.solidAt( b.x, b.y, b.z + dz, 0.06 ) > b.z + dz ) bad.push( why + ' body at +' + dz );
	// the four paws: a stride apart along the heading, either side across it, each on its own support
	for ( const [ f, s ] of [ [ 0.15, 0.07 ], [ 0.15, - 0.07 ], [ - 0.15, 0.07 ], [ - 0.15, - 0.07 ] ] ) {

		const px = b.x + cos( b.heading ) * f - sin( b.heading ) * s, py = b.y + sin( b.heading ) * f + cos( b.heading ) * s;
		const floor = W.floorAt( px, py, b.z );
		if ( floor.z - b.z > W.STEP + 1e-6 ) bad.push( why + ' paw floor above reach' );
		if ( W.solidAt( px, py, floor.z + 0.03, 0 ) > floor.z + 0.03 ) bad.push( why + ' paw inside a solid' );

	}

	return bad;

}

function walk( W, b, to, yaw, run, maxT, out ) {

	for ( let i = 0, n = Math.ceil( maxT * 60 ); i < n; i ++ ) {

		const d = hypot( to[ 0 ] - b.x, to[ 1 ] - b.y );
		if ( d < 0.15 ) break;
		const a = atan2( to[ 1 ] - b.y, to[ 0 ] - b.x );
		b.step( { move: [ 1, 0 ], yaw: yaw ?? a, run }, 1 / 60 );
		out( b );

	}

}

test( 'front steps are walkable surfaces: up and down never put a paw or the body inside a solid', () => {

	const W = build();
	const b = new MonkeyBody( W, { x: 3.37, y: 21.6, z: 0, heading: - PI / 2 } );
	const bad = []; let maxStepDiff = 0, maxZ = 0;
	const rec = ( bb ) => {

		bad.push( ...inside( W, bb, 'steps' ) );
		maxZ = Math.max( maxZ, bb.z );
		const f = W.floorAt( bb.x + cos( bb.heading ) * 0.16, bb.y + sin( bb.heading ) * 0.16, bb.z ).z, k = W.floorAt( bb.x - cos( bb.heading ) * 0.16, bb.y - sin( bb.heading ) * 0.16, bb.z ).z;
		maxStepDiff = Math.max( maxStepDiff, Math.abs( f - k ) );

	};
	walk( W, b, [ 3.37, 19.0 ], null, 1, 20, rec ); // up the four treads and onto the deck
	assert.ok( maxZ > 0.6, 'reached the deck, z ' + maxZ.toFixed( 3 ) );
	walk( W, b, [ 3.37, 21.6 ], null, 1, 20, rec ); // and back down
	assert.ok( b.z < 0.05, 'back on the ground' );
	assert.ok( maxStepDiff > 0.05, 'front and back paws read different treads ' + maxStepDiff.toFixed( 3 ) );
	assert.deepEqual( bad.slice( 0, 5 ), [] );

} );

test( 'a tall planter blocks a walk and he circles it without entering', () => {

	const planter = { kind: 'box', name: 'planter', x0: 9, x1: 10.5, y0: 22, y1: 23.2, top: 0.5 };
	const W = build( [ planter ] );
	const b = new MonkeyBody( W, { x: 8, y: 22.6, z: 0, heading: 0 } );
	const bad = [];
	for ( let i = 0; i < 600; i ++ ) {

		b.step( { move: [ 1, 0 ], yaw: 0, run: 1 }, 1 / 60 );
		bad.push( ...inside( W, b, 'planter' ) );
		assert.ok( ! ( b.x > planter.x0 && b.x < planter.x1 && b.y > planter.y0 && b.y < planter.y1 ), 'inside the planter footprint at frame ' + i );

	}

	assert.ok( b.z < 0.05, 'he did not climb a 0.5 m edge without a jump' );
	// a low curb ( 0.2 m ) he does step onto
	const W2 = build( [ { ...planter, top: 0.2 } ] );
	const c = new MonkeyBody( W2, { x: 8, y: 22.6, z: 0, heading: 0 } );
	for ( let i = 0; i < 90; i ++ ) c.step( { move: [ 1, 0 ], yaw: 0, run: 0 }, 1 / 60 );
	assert.ok( Math.abs( c.z - 0.2 ) < 1e-6, 'stood on the curb, z ' + c.z );
	assert.deepEqual( bad.slice( 0, 5 ), [] );

} );

test( 'a charged leap and a planned leap show no root speed spike', () => {

	const W = build();
	for ( const mode of [ 'charged', 'planned' ] ) {

		const b = new MonkeyBody( W, { x: - 6, y: - 8, z: 0, heading: 0 } );
		let prev = [ b.x, b.y, b.z ], worstH = 0, worstV = 0, airborne = 0;
		for ( let i = 0; i < 360; i ++ ) {

			let I;
			if ( mode === 'charged' ) I = { move: [ 1, 0 ], yaw: 0, run: 1, jump: i > 30 && i < 66 };
			else I = i === 40 ? { move: [ 1, 0 ], yaw: 0, run: 1, launch: { dir: 0, vh: 3.5, vz: 4 } } : { move: [ i < 40 ? 1 : 0, 0 ], yaw: 0, run: 1 };
			b.step( I, 1 / 60 );
			const h = hypot( b.x - prev[ 0 ], b.y - prev[ 1 ] ) * 60, v = Math.abs( b.z - prev[ 2 ] ) * 60;
			worstH = Math.max( worstH, h ); worstV = Math.max( worstV, v );
			if ( b.state === 'air' ) airborne ++;
			prev = [ b.x, b.y, b.z ];

		}

		assert.ok( airborne > 15, mode + ' left the ground' );
		assert.ok( worstH < 6.5, mode + ' horizontal speed ' + worstH.toFixed( 2 ) );
		assert.ok( worstV < 8.5, mode + ' vertical speed ' + worstV.toFixed( 2 ) );

	}

} );

// ------------------------------------------------------------------ the 60 s hand-over

const ctx = ( o = {} ) => ( {
	dt: 1 / 30, time: 0, phase: 'idle', ride: false, flying: false, counting: false, pad: [ 0, - 6, 0 ], stand: 1, padHeight: 0.4, nose: [ 0, - 6, 3 ], q: [ 0, 0, 0, 1 ],
	rocketPos: [ 0, - 6, 0.4 ], length: 0.8, radius: 0.02, landing: null, afterApogee: false, t: - 1, release: - 1, flightPos: null, down: false, ...o,
} );

test( 'unpossess: he idles in place for 60 s, then lives on; re-entering and a launch take him at once', () => {

	const run = ( p, sec, o, acts ) => { for ( let i = 0; i < sec * 30; i ++ ) { p.frame( ctx( o ) ); if ( acts ) acts.push( p.act ); } };
	const pet = createPet( { seed: 7 } );
	assert.equal( pet.possessed, false, 'a fresh load starts autonomous' );
	run( pet, 4 );
	pet.possess( true );
	pet.input( { move: [ 0, 0 ], yaw: 0 } );
	run( pet, 3 );
	assert.match( pet.act, /^player/ );
	const at = [ pet.body.x, pet.body.y ];
	pet.possess( false );
	const acts = [];
	run( pet, 55, null, acts );
	assert.ok( acts.every( ( a ) => /^rest/.test( a ) ), 'only idle things before 60 s: ' + [ ...new Set( acts ) ].join( ',' ) );
	assert.ok( hypot( pet.body.x - at[ 0 ], pet.body.y - at[ 1 ] ) < 2.5, 'stayed where he was left' );
	const later = [];
	run( pet, 400, null, later );
	assert.ok( later.some( ( a ) => ! /^rest/.test( a ) ), 'his own life resumed after the rest' );

	// back in early: possessed at once
	const p2 = createPet( { seed: 9 } );
	run( p2, 2 ); p2.possess( true ); run( p2, 1 ); p2.possess( false ); run( p2, 20 );
	p2.possess( true ); p2.input( { move: [ 0, 0 ], yaw: 0 } ); p2.frame( ctx() );
	assert.match( p2.act, /^player/ );

	// a launch ( ride on ) ends the rest at once
	const p3 = createPet( { seed: 11 } );
	run( p3, 2 ); p3.possess( true ); run( p3, 1 ); p3.possess( false ); run( p3, 10 );
	assert.ok( p3.stayT > 40 );
	p3.frame( ctx( { ride: true } ) );
	assert.equal( p3.stayT, 0 );
	assert.equal( p3.job, 'board' );

} );

test( 'left alone for five minutes he roams, finite and never inside a solid', () => {

	for ( const seed of [ 1, 5 ] ) {

		const pet = createPet( { seed } );
		const W = pet.W, b = pet.body;
		let far = 0; const bad = [], at = [ b.x, b.y ];
		for ( let i = 0; i < 300 * 30; i ++ ) {

			pet.frame( ctx() );
			assert.ok( Number.isFinite( b.x + b.y + b.z ), 'finite' );
			far = Math.max( far, hypot( b.x - at[ 0 ], b.y - at[ 1 ] ) );
			if ( b.state === 'ground' && i % 10 === 0 ) bad.push( ...inside( W, b, 'roam seed ' + seed ) );

		}

		assert.ok( far > 8, 'seed ' + seed + ' covered ground: ' + far.toFixed( 1 ) );
		assert.deepEqual( bad.slice( 0, 5 ), [] );

	}

} );

// ride range: a capuchin's hand spans about 6.5 cm, so he grips tubes of 2 to 8 cm and hangs from at least half a meter of airframe
test( 'ride fit: diameter and length limits, scaled by the game size', async () => {

	const { rideFit, shoulderOf, gripHeight, RIDE } = await import( '../src/ride.js' );
	const sample = { L: 0.7035, d: 0.0366, noseLen: 44.5 };
	assert.equal( rideFit( sample ).ok, true, 'the sample rocket is rideable at 1x' );
	assert.equal( rideFit( { ...sample, size: 2 } ).ok, true, 'and at 2x (7.3 cm)' );
	const wide = rideFit( { ...sample, size: 3 } );
	assert.equal( wide.ok, false );
	assert.equal( wide.notice, 'Too wide to grip: he\'ll watch from the ground.' );
	assert.equal( rideFit( { ...sample, size: 100 } ).ok, false );
	assert.equal( rideFit( { ...sample, d: 0.012 } ).ok, false, 'thinner than 2 cm' );
	assert.match( rideFit( { ...sample, d: 0.012 } ).why, /thin/ );
	assert.equal( rideFit( { L: 0.4, d: 0.04, noseLen: 60 } ).ok, false, 'too little airframe below the shoulder' );
	assert.match( rideFit( { L: 0.4, d: 0.04, noseLen: 60 } ).why, /short/ );
	assert.equal( rideFit( { L: 1.2, d: 0.08, noseLen: 100 } ).ok, true, 'the edge of the range' );
	assert.equal( rideFit( { L: 1.2, d: 0.081, noseLen: 100 } ).ok, false );
	// the grip is just under the nose cone shoulder, from the rocket's own geometry
	for ( const [ L, nose ] of [ [ 0.7035, 44.5 ], [ 1.2, 150 ], [ 0.9, 0 ] ] ) {

		const sh = shoulderOf( L, nose ), h = gripHeight( sh );
		assert.ok( sh <= 0.97 * L && sh >= 0.51 * L );
		assert.ok( Math.abs( h + RIDE.hand + 0.03 - sh ) < 1e-9 || h > sh - 0.18, 'hands sit 3 cm under the shoulder' );
		assert.ok( h + RIDE.hand <= sh, 'hands never above the shoulder' );

	}

} );
