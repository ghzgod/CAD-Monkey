// The part of a motor case that sticks out behind its mount, as a Part (contracts.js) drawn by the hangar and the field.
// Only the protruding stretch, plus a few mm inside the mount, is built: the rest is hidden by the tube. Model frame
// (+Y up the rocket, y = 0 at the body's aft end), metres.
import { overhangOf } from '../physics/motor.js';

const SEG = 36;
const INSIDE = 0.003; // m of case drawn inside the mount so the join has no gap
const IDENTITY = () => Float32Array.from( [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ] );
const cache = new Map();

/** @returns {import('../contracts.js').Part | null} null when the motor sits inside its mount */
export function motorCasePart( meta, spec ) {

	const ov = meta && spec && spec.mount ? overhangOf( meta, spec.mount ) : 0;
	if ( ! ( ov > 0 ) ) return null;
	const yMount = spec.length - spec.mount.sAft; // the mount's aft end
	const key = [ meta.id, meta.diameter, ov.toFixed(5), yMount.toFixed(5) ].join( '|' );
	if ( cache.has( key ) ) return cache.get( key );
	const r = meta.diameter / 2, y0 = yMount - ov, y1 = yMount + INSIDE;
	const pos = [], nor = [], idx = [];
	// side wall: two rings sharing a vertex per angle, smooth normals
	for ( let i = 0; i <= SEG; i ++ ) {

		const a = ( i / SEG ) * Math.PI * 2, c = Math.cos( a ), s = Math.sin( a );
		pos.push( r * c, y0, r * s, r * c, y1, r * s );
		nor.push( c, 0, s, c, 0, s );

	}

	for ( let i = 0; i < SEG; i ++ ) { const a = i * 2; idx.push( a, a + 1, a + 2, a + 1, a + 3, a + 2 ); }
	// aft cap (nozzle end), facing down the rocket
	const c0 = pos.length / 3;
	pos.push( 0, y0, 0 ); nor.push( 0, - 1, 0 );
	for ( let i = 0; i <= SEG; i ++ ) { const a = ( i / SEG ) * Math.PI * 2; pos.push( r * Math.cos( a ), y0, r * Math.sin( a ) ); nor.push( 0, - 1, 0 ); }
	for ( let i = 0; i < SEG; i ++ ) idx.push( c0, c0 + 1 + i, c0 + 2 + i );
	const part = {
		id: 'motor-case', name: 'Motor (sticks out of the mount)', role: 'engine', triCount: idx.length / 3,
		positions: Float32Array.from( pos ), normals: Float32Array.from( nor ), indices: Uint32Array.from( idx ),
		display: IDENTITY(), assembled: IDENTITY(), confidence: 1, volume: 0, area: 0, centroid: [ 0, ( y0 + y1 ) / 2, 0 ],
		symmetry: null, flight: null, meta: { virtual: true },
	};
	cache.set( key, part );
	if ( cache.size > 24 ) cache.delete( cache.keys().next().value );
	return part;

}
