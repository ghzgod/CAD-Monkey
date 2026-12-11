import { Matrix4, Vector3, Quaternion } from '../engine/math/index.js';

// Locomotion clips, measured at load instead of guessed: the ground speed a clip was authored for.
//
// The clip is posed through the model's own rest pose and node hierarchy ( no GPU, no live model state ), the
// limbs that touch the ground are followed over one cycle, and while a limb is in stance ( low, near the
// lowest part of its arc ) it moves backwards under the body at exactly the speed the body must travel for
// that foot to stay planted. Playback rate = ground speed / that clip speed.

const LIMBS = [ 'foot_L', 'foot_R', 'hand_L', 'hand_R' ];
const SAMPLES = 96;

const _m = new Matrix4(), _p = new Vector3(), _q = new Quaternion(), _s = new Vector3();

function sampleChannel( ch, t, out ) {

	const T = ch.times, V = ch.values, w = ch.path === 'rotation' ? 4 : 3, n = T.length;
	if ( n === 1 || t <= T[ 0 ] ) { for ( let c = 0; c < w; c ++ ) out[ c ] = V[ c ]; return; }
	if ( t >= T[ n - 1 ] ) { for ( let c = 0; c < w; c ++ ) out[ c ] = V[ ( n - 1 ) * w + c ]; return; }
	let k = 0;
	while ( k < n - 2 && T[ k + 1 ] <= t ) k ++;
	const f = ch.step ? 0 : ( t - T[ k ] ) / ( T[ k + 1 ] - T[ k ] );
	const a = k * w, b = ( k + 1 ) * w;
	if ( w === 4 ) {

		const d = V[ a ] * V[ b ] + V[ a + 1 ] * V[ b + 1 ] + V[ a + 2 ] * V[ b + 2 ] + V[ a + 3 ] * V[ b + 3 ];
		const sb = d < 0 ? - f : f;
		const x = V[ a ] * ( 1 - f ) + V[ b ] * sb, y = V[ a + 1 ] * ( 1 - f ) + V[ b + 1 ] * sb, z = V[ a + 2 ] * ( 1 - f ) + V[ b + 2 ] * sb, q = V[ a + 3 ] * ( 1 - f ) + V[ b + 3 ] * sb;
		const l = 1 / Math.hypot( x, y, z, q );
		out[ 0 ] = x * l; out[ 1 ] = y * l; out[ 2 ] = z * l; out[ 3 ] = q * l;

	} else for ( let c = 0; c < 3; c ++ ) out[ c ] = V[ a + c ] + ( V[ b + c ] - V[ a + c ] ) * f;

}

// world positions of the named nodes at time t of a clip, in model space, relative to the root node's ground point
function poseAt( model, clip, t, nodeIdx ) {

	const N = model.nodeCount, L = model.rest.map( ( r ) => ( { t: r.t.slice(), r: r.r.slice(), s: r.s.slice() } ) );
	const tmp = new Float32Array( 4 );
	for ( const ch of clip.channels ) {

		sampleChannel( ch, t, tmp );
		const dst = ch.path === 'rotation' ? L[ ch.node ].r : ch.path === 'translation' ? L[ ch.node ].t : L[ ch.node ].s;
		const w = ch.path === 'rotation' ? 4 : 3;
		for ( let c = 0; c < w; c ++ ) dst[ c ] = tmp[ c ];

	}

	const W = new Array( N );
	for ( const i of model.order ) {

		_p.set( L[ i ].t[ 0 ], L[ i ].t[ 1 ], L[ i ].t[ 2 ] ); _q.set( L[ i ].r[ 0 ], L[ i ].r[ 1 ], L[ i ].r[ 2 ], L[ i ].r[ 3 ] ); _s.set( L[ i ].s[ 0 ], L[ i ].s[ 1 ], L[ i ].s[ 2 ] );
		const M = new Matrix4().compose( _p, _q, _s );
		const par = model.parent[ i ];
		W[ i ] = par >= 0 ? new Matrix4().multiplyMatrices( W[ par ], M ) : M;

	}

	const out = {};
	for ( const [ name, i ] of Object.entries( nodeIdx ) ) { const e = W[ i ].elements; out[ name ] = [ e[ 12 ], e[ 13 ], e[ 14 ] ]; }
	return out;

}

const median = ( a ) => { const s = a.slice().sort( ( x, y ) => x - y ); return s[ s.length >> 1 ]; };

// -> { speed: m/s the clip's stance feet move back at, start: cycle time with both feet down, duration, limbs, slip }
export function measureClip( model, name ) {

	const clip = model.clips.get( name );
	if ( ! clip ) return null;
	const D = clip.duration;
	const idx = {};
	for ( const n of [ ...LIMBS, 'root' ] ) { const i = model.gltf.nodes.findIndex( ( x ) => x.name === n ); if ( i >= 0 ) idx[ n ] = i; }
	const frames = [];
	for ( let k = 0; k < SAMPLES; k ++ ) frames.push( poseAt( model, clip, D * k / SAMPLES, idx ) );
	const dt = D / SAMPLES;
	const speeds = [], limbs = {};
	let slipSum = 0, slipN = 0;
	for ( const L of LIMBS ) {

		if ( ! ( L in idx ) ) continue;
		const z = frames.map( ( f ) => f[ L ][ 2 ] - ( 'root' in idx ? f.root[ 2 ] : 0 ) );
		const y = frames.map( ( f ) => f[ L ][ 1 ] );
		const lo = Math.min( ...y ), hi = Math.max( ...y );
		if ( hi - lo < 0.01 ) continue; // a limb that never leaves the ground or never reaches it says nothing
		const stance = [];
		for ( let k = 0; k < SAMPLES; k ++ ) if ( y[ k ] < lo + 0.2 * ( hi - lo ) ) stance.push( k );
		if ( stance.length < 4 ) continue;
		const vz = stance.map( ( k ) => ( z[ ( k + 1 ) % SAMPLES ] - z[ ( k + SAMPLES - 1 ) % SAMPLES ] ) / ( 2 * dt ) );
		const mean = vz.reduce( ( a, b ) => a + b, 0 ) / vz.length;
		const v = - mean;
		limbs[ L ] = { speed: v, stance: stance.length / SAMPLES, lift: hi - lo };
		if ( v > 0.02 ) { speeds.push( v ); for ( const x of vz ) { slipSum += Math.abs( x + v ); slipN ++; } }

	}

	if ( ! speeds.length ) return null;
	const feetSp = [ 'foot_L', 'foot_R' ].filter( ( n ) => limbs[ n ] && limbs[ n ].speed > 0.02 ).map( ( n ) => limbs[ n ].speed );
	const speed = median( feetSp.length ? feetSp : speeds ); // the feet carry the body; hands only when there are no usable feet
	// the phase to enter the loop at: the feet nearest the ground together
	let best = 0, bestY = Infinity;
	for ( let k = 0; k < SAMPLES; k ++ ) {

		const f = frames[ k ], s = ( f.foot_L ? f.foot_L[ 1 ] : 0 ) + ( f.foot_R ? f.foot_R[ 1 ] : 0 );
		if ( s < bestY ) { bestY = s; best = k; }

	}

	return { speed, start: D * best / SAMPLES, duration: D, limbs, slip: slipN ? slipSum / slipN : 0 };

}

export function measureGait( model ) {

	const out = {};
	for ( const n of [ 'walk', 'run' ] ) { try { const g = measureClip( model, n ); if ( g ) out[ n ] = g; } catch ( e ) { /* a clip that cannot be measured keeps its default */ } }
	return out;

}
