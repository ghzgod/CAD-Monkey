// Procedural tree geometry, ported from EZ-Tree (src/lib/tree.js, rng.js, branch.js, options.js).
//
//   EZ-Tree, https://github.com/dgreenheck/ez-tree
//   MIT License, Copyright (c) 2024 Daniel Greenheck
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
//   documentation files (the "Software"), to deal in the Software without restriction, including without limitation
//   the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
//   to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above
//   copyright notice and this permission notice shall be included in all copies or substantial portions of the
//   Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
//   LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
//   SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
//   OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
//   DEALINGS IN THE SOFTWARE.
//
// What is ported: the branch recursion (trunk, child branches stratified along the parent, terminal branches for
// deciduous trees, evergreen taper and length falloff), the gnarliness / twist / growth-force section walk, the
// leaf placement, rounded leaf normals, and the per-detail meshing (section stride, radial segment factor, leaf
// stride). Not ported: the three.js scene objects, materials, trellis, wind shader and texture loading.
// Changes: the output is plain typed arrays; bark V runs along the branch length (cumulative meters over a tile
// size) instead of alternating 0/1 per ring; leaf UVs address a cell of an atlas; every leaf and every bark ring
// carries a vertex color; the skeleton can be rescaled to a target height, crown radius and trunk radius before
// meshing. The upstream `type === 'Deciduous'` section-length divisor never matches (the enum value is lower case),
// so it is left out.
//
// The generator is deterministic: one seed gives one tree, every meshing pass reuses the same skeleton.

import { Vector3, Euler, Quaternion } from '../../../engine/index.js';

// the upstream random generator (two multiply-with-carry streams)
class RNG {

	constructor( seed ) {

		this.m_w = ( 123456789 + seed ) & 0xffffffff;
		this.m_z = ( 987654321 - seed ) & 0xffffffff;

	}

	random( max = 1, min = 0 ) {

		this.m_z = ( 36969 * ( this.m_z & 65535 ) + ( this.m_z >> 16 ) ) & 0xffffffff;
		this.m_w = ( 18000 * ( this.m_w & 65535 ) + ( this.m_w >> 16 ) ) & 0xffffffff;
		const r = ( ( ( this.m_z << 16 ) + ( this.m_w & 65535 ) ) >>> 0 ) / 4294967296;
		return ( max - min ) * r + min;

	}

}

// per-level options are given as arrays [ level0, level1, ... ] (upstream used objects keyed by level)
const lv = ( a, l ) => a[ Math.min( l, a.length - 1 ) ];

const _up = new Vector3( 0, 1, 0 );

class Skeleton {

	constructor( o ) {

		this.o = o;
		this.rng = new RNG( o.seed );
		this.branches = []; // { sections: [ { origin, orientation, radius } ], segmentCount, baseRadius, level }
		this.leaves = []; // { origin, orientation, size }
		this.queue = [];
		const b = o.branch;
		this.queue.push( { origin: new Vector3(), orientation: new Euler(), length: lv( b.length, 0 ), radius: lv( b.radius, 0 ), level: 0, sectionCount: lv( b.sections, 0 ), segmentCount: lv( b.segments, 0 ) } );
		while ( this.queue.length ) this.grow( this.queue.shift() );

	}

	grow( br ) {

		const o = this.o, b = o.branch, rng = this.rng;
		let ori = br.orientation.clone();
		const org = br.origin.clone();
		const secLen = br.length / br.sectionCount;
		const sections = [];
		const dir = new Vector3( b.force.x, b.force.y, b.force.z ).normalize();
		for ( let i = 0; i <= br.sectionCount; i ++ ) {

			let r = br.radius;
			if ( i === br.sectionCount && br.level === b.levels ) r = 0.001;
			else if ( o.type === 'deciduous' ) r *= 1 - lv( b.taper, br.level ) * ( i / br.sectionCount );
			else r *= 1 - i / br.sectionCount; // evergreens taper to a point
			sections.push( { origin: org.clone(), orientation: ori.clone(), radius: r } );
			org.add( new Vector3( 0, secLen, 0 ).applyEuler( ori ) );
			// the thinner the branch, the more it wanders
			const gn = Math.max( 1, 1 / Math.sqrt( r ) ) * lv( b.gnarliness, br.level );
			ori.x += rng.random( gn, - gn );
			ori.z += rng.random( gn, - gn );
			const q = new Quaternion().setFromEuler( ori );
			q.multiply( new Quaternion().setFromAxisAngle( _up, lv( b.twist, br.level ) ) );
			// growth force: turn the section toward (or, negative strength, away from) the force direction
			const su = new Vector3( 0, 1, 0 ).applyQuaternion( q );
			const axis = new Vector3().crossVectors( su, dir );
			const sinF = axis.length();
			if ( sinF > 1e-6 ) {

				axis.divideScalar( sinF );
				const full = Math.atan2( sinF, su.dot( dir ) );
				const step = b.force.strength / r;
				q.premultiply( new Quaternion().setFromAxisAngle( axis, Math.max( - full, Math.min( full, step ) ) ) );

			}

			ori.setFromQuaternion( q );

		}

		this.branches.push( { sections, segmentCount: br.segmentCount, baseRadius: br.radius, level: br.level } );
		// deciduous trees continue out of the end of the parent: the terminal branch
		if ( o.type === 'deciduous' ) {

			const last = sections[ sections.length - 1 ];
			if ( br.level < b.levels ) {

				this.queue.push( { origin: last.origin, orientation: last.orientation, length: lv( b.length, br.level + 1 ), radius: last.radius, level: br.level + 1, sectionCount: br.sectionCount, segmentCount: br.segmentCount } );

			} else this.leaf( last.origin, last.orientation );

		}

		if ( br.level === b.levels ) this.leavesOn( sections );
		else if ( br.level < b.levels ) this.children( lv( b.children, br.level ), br.level + 1, sections );

	}

	// the point, radius and orientation at fraction t along a branch's sections
	at( sections, t ) {

		const n = sections.length - 1;
		const i = Math.floor( t * n );
		const A = sections[ i ], B = i === n ? A : sections[ i + 1 ];
		const a = ( t - i / n ) / ( 1 / n );
		const origin = new Vector3().lerpVectors( A.origin, B.origin, a );
		const qA = new Quaternion().setFromEuler( A.orientation ), qB = new Quaternion().setFromEuler( B.orientation );
		return { origin, a, A, B, orientation: new Euler().setFromQuaternion( qB.slerp( qA, a ) ) };

	}

	shuffled( n ) {

		const arr = Array.from( { length: n }, ( _, k ) => k );
		for ( let k = n - 1; k > 0; k -- ) {

			const r = Math.floor( this.rng.random() * ( k + 1 ) );
			[ arr[ k ], arr[ r ] ] = [ arr[ r ], arr[ k ] ];

		}

		return arr;

	}

	children( count, level, sections ) {

		const o = this.o, b = o.branch, rng = this.rng;
		const radialOffset = rng.random();
		const startMin = lv( b.start, level );
		const step = ( 1 - startMin ) / count;
		const slots = this.shuffled( count );
		for ( let i = 0; i < count; i ++ ) {

			const t = startMin + ( i + rng.random() ) * step;
			const p = this.at( sections, t );
			const radius = lv( b.radius, level ) * ( ( 1 - p.a ) * p.A.radius + p.a * p.B.radius );
			// stratified radial angle with a permuted slot, so height and bearing are uncorrelated
			const jitter = rng.random( 0.5, - 0.5 );
			const ang = 2 * Math.PI * ( radialOffset + ( slots[ i ] + jitter ) / count );
			const q1 = new Quaternion().setFromAxisAngle( new Vector3( 1, 0, 0 ), lv( b.angle, level ) * Math.PI / 180 );
			const q2 = new Quaternion().setFromAxisAngle( _up, ang );
			const q3 = new Quaternion().setFromEuler( p.orientation );
			const orientation = new Euler().setFromQuaternion( q3.multiply( q2.multiply( q1 ) ) );
			const length = lv( b.length, level ) * ( o.type === 'evergreen' ? 1 - t : 1 );
			this.queue.push( { origin: p.origin, orientation, length, radius, level, sectionCount: lv( b.sections, level ), segmentCount: lv( b.segments, level ) } );

		}

	}

	leavesOn( sections ) {

		const L = this.o.leaves, rng = this.rng;
		const radialOffset = rng.random();
		const count = L.count;
		const step = ( 1 - L.start ) / count;
		const slots = this.shuffled( count );
		for ( let i = 0; i < count; i ++ ) {

			const t = L.start + ( i + rng.random() ) * step;
			const p = this.at( sections, t );
			const jitter = rng.random( 0.5, - 0.5 );
			const ang = 2 * Math.PI * ( radialOffset + ( slots[ i ] + jitter ) / count );
			const q1 = new Quaternion().setFromAxisAngle( new Vector3( 1, 0, 0 ), L.angle * Math.PI / 180 );
			const q2 = new Quaternion().setFromAxisAngle( _up, ang );
			const q3 = new Quaternion().setFromEuler( p.orientation );
			this.leaf( p.origin, new Euler().setFromQuaternion( q3.multiply( q2.multiply( q1 ) ) ) );

		}

	}

	leaf( origin, orientation ) {

		const L = this.o.leaves;
		const size = L.size * ( 1 + this.rng.random( L.sizeVariance, - L.sizeVariance ) );
		this.leaves.push( { origin: origin.clone(), orientation: orientation.clone(), size } );

	}

	// extents of the grown tree (origins only): Ho top height, Ro horizontal radius holding 96 % of the leaf origins
	measure() {

		let Ho = 0, sum = 0;
		for ( const b of this.branches ) for ( const s of b.sections ) Ho = Math.max( Ho, s.origin.y );
		const rs = [];
		for ( const l of this.leaves ) {

			Ho = Math.max( Ho, l.origin.y );
			sum += l.size;
			rs.push( Math.hypot( l.origin.x, l.origin.z ) );

		}

		rs.sort( ( a, b ) => a - b );
		const Ro = rs.length ? rs[ Math.min( rs.length - 1, Math.floor( rs.length * 0.96 ) ) ] : 1;
		return { Ho, Ro, meanSize: this.leaves.length ? sum / this.leaves.length : 1, trunkR: this.branches[ 0 ].baseRadius };

	}

	// stretch the grown tree: y by sy, horizontal by sx; every radius by rs, every leaf by ls
	scale( sx, sy, rs, ls ) {

		const seen = new Set();
		const mv = ( v ) => { if ( ! seen.has( v ) ) { seen.add( v ); v.x *= sx; v.y *= sy; v.z *= sx; } };
		for ( const b of this.branches ) {

			for ( const s of b.sections ) { mv( s.origin ); s.radius *= rs; }
			b.baseRadius *= rs;

		}

		for ( const l of this.leaves ) { mv( l.origin ); l.size *= ls; }

	}

}

// Tree options (arrays are per branch level, level 0 = trunk):
//   seed, type: 'deciduous' | 'evergreen'
//   branch: { levels, angle[], children[], force: { x, y, z, strength }, gnarliness[], length[], radius[], sections[],
//             segments[], start[], taper[], twist[] }
//   leaves: { count, start, angle, size, sizeVariance, double }
export function growTree( options ) {

	return new Skeleton( options );

}

export const measureTree = ( sk ) => sk.measure();
export const scaleTree = ( sk, sx, sy, rs, ls ) => sk.scale( sx, sy, rs, ls );

// Rounded leaf normals and the two crossed quads follow the upstream mesher.
// detail: { sectionStride, segmentFactor, leafStride, leafScale, double }
// style: { barkTile (m per texture tile), barkColor [r,g,b], barkVar, leafCell: [ cx, cy, cols, rows ], leafColor [r,g,b], leafVar, rounded }
// returns { bark: { pos, nor, uv, col, idx }, leaf: { ... } } as typed arrays
export function meshTree( sk, style, detail = {} ) {

	const sectionStride = Math.max( 1, Math.floor( detail.sectionStride ?? 1 ) );
	const segmentFactor = detail.segmentFactor ?? 1;
	const leafStride = Math.max( 1, Math.floor( detail.leafStride ?? 1 ) );
	const leafScale = detail.leafScale ?? 1;
	const dbl = detail.double ?? sk.o.leaves.double !== false;
	const minBranchLevel = detail.maxLevel ?? 99;

	const B = { pos: [], nor: [], uv: [], col: [], idx: [] };
	const Lf = { pos: [], nor: [], uv: [], col: [], idx: [] };

	// ---- bark
	for ( const br of sk.branches ) {

		if ( br.level > minBranchLevel ) continue;
		const { sections, segmentCount, baseRadius } = br;
		const segs = Math.max( 3, Math.round( segmentCount * segmentFactor ) );
		const tile = style.barkTile || 1;
		const wraps = Math.max( 1, Math.round( 2 * Math.PI * baseRadius / tile ) );
		const sampled = [];
		for ( let i = 0; i < sections.length; i += sectionStride ) sampled.push( sections[ i ] );
		if ( ( sections.length - 1 ) % sectionStride !== 0 ) sampled.push( sections[ sections.length - 1 ] );
		const base = B.pos.length / 3;
		let run = 0;
		const v = new Vector3(), n = new Vector3();
		for ( let k = 0; k < sampled.length; k ++ ) {

			const s = sampled[ k ];
			if ( k > 0 ) run += s.origin.distanceTo( sampled[ k - 1 ].origin );
			const vv = run / tile;
			for ( let j = 0; j <= segs; j ++ ) {

				const a = 2 * Math.PI * ( j % segs ) / segs;
				v.set( Math.cos( a ), 0, Math.sin( a ) );
				n.copy( v ).applyEuler( s.orientation ).normalize();
				v.multiplyScalar( s.radius ).applyEuler( s.orientation ).add( s.origin );
				B.pos.push( v.x, v.y, v.z );
				B.nor.push( n.x, n.y, n.z );
				B.uv.push( j / segs * wraps, vv );
				B.col.push( style.barkColor[ 0 ], style.barkColor[ 1 ], style.barkColor[ 2 ] );

			}

		}

		const N = segs + 1;
		for ( let i = 0; i < sampled.length - 1; i ++ ) {

			for ( let j = 0; j < segs; j ++ ) {

				const v1 = base + i * N + j, v2 = v1 + 1, v3 = v1 + N, v4 = v2 + N;
				B.idx.push( v1, v3, v2, v2, v3, v4 );

			}

		}

	}

	// ---- leaves: two crossed quads hung from the leaf origin, fixed in the tree's own space
	const [ cx, cy, cols, rows ] = style.leafCell;
	const rounded = style.rounded !== false;
	const pad = 0.004;
	const u0 = ( cx + pad ) / cols, u1 = ( cx + 1 - pad ) / cols, v0 = ( cy + pad ) / rows, v1 = ( cy + 1 - pad ) / rows;
	const q = new Quaternion(), pv = [ new Vector3(), new Vector3(), new Vector3(), new Vector3() ], nn = new Vector3(), n4 = new Vector3();
	for ( let li = 0; li < sk.leaves.length; li += leafStride ) {

		const lf = sk.leaves[ li ];
		const W = lf.size * leafScale, H = W;
		// per-leaf shade, stable for a seed
		const h = Math.sin( li * 12.9898 + sk.o.seed * 78.233 ) * 43758.5453;
		const k = 1 + ( ( h - Math.floor( h ) ) - 0.5 ) * 2 * ( style.leafVar ?? 0.25 );
		const lc = [ style.leafColor[ 0 ] * k, style.leafColor[ 1 ] * k, style.leafColor[ 2 ] * k ];
		for ( let side = 0; side < ( dbl ? 2 : 1 ); side ++ ) {

			const rot = side * Math.PI / 2;
			const cs = Math.cos( rot ), sn = Math.sin( rot );
			// quad corners (x, y, z) in leaf space: top-left, bottom-left, bottom-right, top-right
			const corners = [ [ - W / 2, H ], [ - W / 2, 0 ], [ W / 2, 0 ], [ W / 2, H ] ];
			for ( let c = 0; c < 4; c ++ ) {

				const x = corners[ c ][ 0 ], y = corners[ c ][ 1 ];
				pv[ c ].set( x * cs, y, - x * sn ).applyEuler( lf.orientation ).add( lf.origin );

			}

			nn.set( 0, 0, 1 ).applyQuaternion( q.setFromEuler( lf.orientation ) );
			const i0 = Lf.pos.length / 3;
			for ( let c = 0; c < 4; c ++ ) {

				Lf.pos.push( pv[ c ].x, pv[ c ].y, pv[ c ].z );
				// average of the leaf direction and the direction out of the leaf origin: a rounded crown
				if ( rounded ) { n4.copy( nn ).add( pv[ c ] ).sub( lf.origin ).normalize(); Lf.nor.push( n4.x, n4.y, n4.z ); } else Lf.nor.push( nn.x, nn.y, nn.z );
				Lf.col.push( lc[ 0 ], lc[ 1 ], lc[ 2 ] );

			}

			Lf.uv.push( u0, v0, u0, v1, u1, v1, u1, v0 );
			Lf.idx.push( i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3 );

		}

	}

	return { bark: pack( B ), leaf: pack( Lf ) };

}

function pack( g ) {

	const big = g.pos.length / 3 > 65535;
	return { pos: new Float32Array( g.pos ), nor: new Float32Array( g.nor ), uv: new Float32Array( g.uv ), col: new Float32Array( g.col ), idx: big ? new Uint32Array( g.idx ) : new Uint16Array( g.idx ) };

}
