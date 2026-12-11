// Two-level acceleration structure.
//   BLAS: one BVH per part, built once in a worker pool (bvh.build.js), cached per Part object.
//   TLAS: a small BVH over part instances (world AABBs), rebuilt on the main thread whenever a part moves,
//         explodes, hides or the layout changes. Parts are never re-tessellated, so a move costs microseconds.
// Also here: affine helpers and a CPU traversal over the same arrays (used by pick() and by the tests).

import { LEAF_FLAG, buildBVH } from './bvh.build.js';
export { LEAF_FLAG, buildBVH };

// ---- 3x4 row-major affine helpers ( 12 floats ) ----

/** column-major 4x4 -> row-major 3x4 */
export function rows3x4( m ) {

	return new Float32Array( [
		m[ 0 ], m[ 4 ], m[ 8 ], m[ 12 ],
		m[ 1 ], m[ 5 ], m[ 9 ], m[ 13 ],
		m[ 2 ], m[ 6 ], m[ 10 ], m[ 14 ],
	] );

}

export function invert3x4( a ) {

	const a00 = a[ 0 ], a01 = a[ 1 ], a02 = a[ 2 ], tx = a[ 3 ];
	const a10 = a[ 4 ], a11 = a[ 5 ], a12 = a[ 6 ], ty = a[ 7 ];
	const a20 = a[ 8 ], a21 = a[ 9 ], a22 = a[ 10 ], tz = a[ 11 ];
	const c00 = a11 * a22 - a12 * a21, c01 = a02 * a21 - a01 * a22, c02 = a01 * a12 - a02 * a11;
	const c10 = a12 * a20 - a10 * a22, c11 = a00 * a22 - a02 * a20, c12 = a02 * a10 - a00 * a12;
	const c20 = a10 * a21 - a11 * a20, c21 = a01 * a20 - a00 * a21, c22 = a00 * a11 - a01 * a10;
	let det = a00 * c00 + a01 * c10 + a02 * c20;
	det = Math.abs( det ) > 1e-30 ? 1 / det : 0;
	const r = new Float32Array( 12 );
	r[ 0 ] = c00 * det; r[ 1 ] = c01 * det; r[ 2 ] = c02 * det;
	r[ 4 ] = c10 * det; r[ 5 ] = c11 * det; r[ 6 ] = c12 * det;
	r[ 8 ] = c20 * det; r[ 9 ] = c21 * det; r[ 10 ] = c22 * det;
	r[ 3 ] = - ( r[ 0 ] * tx + r[ 1 ] * ty + r[ 2 ] * tz );
	r[ 7 ] = - ( r[ 4 ] * tx + r[ 5 ] * ty + r[ 6 ] * tz );
	r[ 11 ] = - ( r[ 8 ] * tx + r[ 9 ] * ty + r[ 10 ] * tz );
	return r;

}

export function transformBounds( m, b ) {

	const mn = [ Infinity, Infinity, Infinity ], mx = [ - Infinity, - Infinity, - Infinity ];
	for ( let i = 0; i < 8; i ++ ) {

		const x = i & 1 ? b[ 3 ] : b[ 0 ], y = i & 2 ? b[ 4 ] : b[ 1 ], z = i & 4 ? b[ 5 ] : b[ 2 ];
		const wx = m[ 0 ] * x + m[ 1 ] * y + m[ 2 ] * z + m[ 3 ];
		const wy = m[ 4 ] * x + m[ 5 ] * y + m[ 6 ] * z + m[ 7 ];
		const wz = m[ 8 ] * x + m[ 9 ] * y + m[ 10 ] * z + m[ 11 ];
		if ( wx < mn[ 0 ] ) mn[ 0 ] = wx; if ( wy < mn[ 1 ] ) mn[ 1 ] = wy; if ( wz < mn[ 2 ] ) mn[ 2 ] = wz;
		if ( wx > mx[ 0 ] ) mx[ 0 ] = wx; if ( wy > mx[ 1 ] ) mx[ 1 ] = wy; if ( wz > mx[ 2 ] ) mx[ 2 ] = wz;

	}

	return [ mn[ 0 ], mn[ 1 ], mn[ 2 ], mx[ 0 ], mx[ 1 ], mx[ 2 ] ];

}

// ---- BLAS cache with a worker pool ----

export class BlasBuilder {

	constructor( { workers = Math.max( 1, Math.min( 6, ( navigator.hardwareConcurrency || 4 ) - 1 ) ), useWorkers = true } = {} ) {

		this.cache = new WeakMap();
		this.pending = new Map(); // part -> promise
		this.useWorkers = useWorkers && typeof Worker !== 'undefined';
		this.nWorkers = workers;
		this.pool = [];
		this.queue = [];
		this.nextId = 1;
		this.waiting = new Map();
		this.stats = { builds: 0, totalMs: 0, wallMs: 0, tris: 0 };

	}

	_spawn() {

		const w = new Worker( new URL( './bvh.worker.js', import.meta.url ), { type: 'module' } );
		const slot = { worker: w, busy: false };
		w.onmessage = ( e ) => {

			const { id, result, error } = e.data;
			slot.busy = false;
			const p = this.waiting.get( id );
			this.waiting.delete( id );
			if ( p ) error ? p.reject( new Error( error ) ) : p.resolve( result );
			this._pump();

		};

		w.onerror = ( e ) => {

			slot.busy = false;
			console.error( 'bvh worker', e.message );
			this._pump();

		};

		this.pool.push( slot );
		return slot;

	}

	_pump() {

		while ( this.queue.length ) {

			let slot = this.pool.find( ( s ) => ! s.busy );
			if ( ! slot && this.pool.length < this.nWorkers ) slot = this._spawn();
			if ( ! slot ) return;
			const job = this.queue.shift();
			slot.busy = true;
			this.waiting.set( job.id, job );
			slot.worker.postMessage( { id: job.id, positions: job.part.positions, normals: job.part.normals, indices: job.part.indices } );

		}

	}

	/** BLAS for one part ( cached by Part object ). */
	get( part ) {

		const hit = this.cache.get( part );
		if ( hit ) return Promise.resolve( hit );
		if ( this.pending.has( part ) ) return this.pending.get( part );
		const p = ( this.useWorkers
			? new Promise( ( resolve, reject ) => {

				const job = { id: this.nextId ++, part, resolve, reject };
				// biggest parts first so the long build starts at once
				const at = this.queue.findIndex( ( j ) => j.part.indices.length < part.indices.length );
				if ( at < 0 ) this.queue.push( job ); else this.queue.splice( at, 0, job );
				this._pump();

			} )
			: Promise.resolve( buildBVH( part.positions, part.normals, part.indices ) ) )
			.then( ( r ) => {

				this.cache.set( part, r );
				this.pending.delete( part );
				this.stats.builds ++; this.stats.totalMs += r.buildMs; this.stats.tris += r.triCount;
				return r;

			} );
		this.pending.set( part, p );
		return p;

	}

	/** Build all, returns BLASs in order. Wall time is recorded in stats.wallMs. */
	async getAll( parts ) {

		const t0 = performance.now();
		const out = await Promise.all( parts.map( ( p ) => this.get( p ) ) );
		this.stats.wallMs = performance.now() - t0;
		return out;

	}

	dispose() {

		for ( const s of this.pool ) s.worker.terminate();
		this.pool = [];

	}

}

// ---- TLAS ----

/**
 * Build a BVH over instance AABBs ( leaf size 1 ). Returns the node array ( same layout as BLAS nodes, leaf `a` =
 * position in `order` ) and `order`: instance indices in leaf order.
 * @param {number[][]} boxes  [ minx miny minz maxx maxy maxz ] per instance
 */
export function buildTLAS( boxes ) {

	const n = boxes.length;
	const order = new Uint32Array( n );
	for ( let i = 0; i < n; i ++ ) order[ i ] = i;
	const nodes = new Uint32Array( Math.max( 1, 2 * n ) * 8 );
	const nf = new Float32Array( nodes.buffer );
	if ( n === 0 ) {

		nu_leaf( nodes, 0, 0, 0 );
		return { nodes: nodes.slice( 0, 8 ), nodeCount: 1, order };

	}

	let count = 1;
	const cen = boxes.map( ( b ) => [ ( b[ 0 ] + b[ 3 ] ) / 2, ( b[ 1 ] + b[ 4 ] ) / 2, ( b[ 2 ] + b[ 5 ] ) / 2 ] );

	const build = ( node, s, e ) => {

		let mn = [ Infinity, Infinity, Infinity ], mx = [ - Infinity, - Infinity, - Infinity ];
		let cmn = [ Infinity, Infinity, Infinity ], cmx = [ - Infinity, - Infinity, - Infinity ];
		for ( let i = s; i < e; i ++ ) {

			const b = boxes[ order[ i ] ], c = cen[ order[ i ] ];
			for ( let k = 0; k < 3; k ++ ) {

				if ( b[ k ] < mn[ k ] ) mn[ k ] = b[ k ]; if ( b[ 3 + k ] > mx[ k ] ) mx[ k ] = b[ 3 + k ];
				if ( c[ k ] < cmn[ k ] ) cmn[ k ] = c[ k ]; if ( c[ k ] > cmx[ k ] ) cmx[ k ] = c[ k ];

			}

		}

		const o = node * 8;
		const pad = 1e-6 * Math.max( mx[ 0 ] - mn[ 0 ], mx[ 1 ] - mn[ 1 ], mx[ 2 ] - mn[ 2 ] ) + 1e-9;
		nf[ o ] = mn[ 0 ] - pad; nf[ o + 1 ] = mn[ 1 ] - pad; nf[ o + 2 ] = mn[ 2 ] - pad;
		nf[ o + 4 ] = mx[ 0 ] + pad; nf[ o + 5 ] = mx[ 1 ] + pad; nf[ o + 6 ] = mx[ 2 ] + pad;
		if ( e - s === 1 ) { nodes[ o + 3 ] = s; nodes[ o + 7 ] = ( LEAF_FLAG | 1 ) >>> 0; return; }
		const ex = [ cmx[ 0 ] - cmn[ 0 ], cmx[ 1 ] - cmn[ 1 ], cmx[ 2 ] - cmn[ 2 ] ];
		const axis = ex[ 0 ] >= ex[ 1 ] && ex[ 0 ] >= ex[ 2 ] ? 0 : ( ex[ 1 ] >= ex[ 2 ] ? 1 : 2 );
		// median split by centroid ( the instance count is tiny )
		const slice = Array.from( order.subarray( s, e ) ).sort( ( a, b ) => cen[ a ][ axis ] - cen[ b ][ axis ] );
		for ( let i = 0; i < slice.length; i ++ ) order[ s + i ] = slice[ i ];
		const m = ( s + e ) >> 1;
		const left = count; count += 2;
		nodes[ o + 3 ] = left; nodes[ o + 7 ] = axis;
		build( left, s, m );
		build( left + 1, m, e );

	};

	build( 0, 0, n );
	return { nodes: nodes.slice( 0, count * 8 ), nodeCount: count, order };

}

function nu_leaf( nodes, o, first, cnt ) {

	nodes[ o + 3 ] = first; nodes[ o + 7 ] = ( LEAF_FLAG | cnt ) >>> 0;

}

// ---- CPU traversal ( pick, tests ) ----

const _stackA = new Int32Array( 64 );
const _stackB = new Int32Array( 64 );

function slab( nf, o, ox, oy, oz, ix, iy, iz, tmax ) {

	let t0 = 0, t1 = tmax;
	let a = ( nf[ o ] - ox ) * ix, b = ( nf[ o + 4 ] - ox ) * ix;
	if ( a > b ) { const t = a; a = b; b = t; }
	if ( a > t0 ) t0 = a; if ( b < t1 ) t1 = b;
	a = ( nf[ o + 1 ] - oy ) * iy; b = ( nf[ o + 5 ] - oy ) * iy;
	if ( a > b ) { const t = a; a = b; b = t; }
	if ( a > t0 ) t0 = a; if ( b < t1 ) t1 = b;
	a = ( nf[ o + 2 ] - oz ) * iz; b = ( nf[ o + 6 ] - oz ) * iz;
	if ( a > b ) { const t = a; a = b; b = t; }
	if ( a > t0 ) t0 = a; if ( b < t1 ) t1 = b;
	return t0 <= t1 ? t0 : - 1;

}

/** closest hit in one BLAS ( object space ). Returns { t, tri, u, v } or null. */
export function intersectBlas( blas, ox, oy, oz, dx, dy, dz, tmax, clip = null ) {

	const nu = blas.nodes, nf = blas._nf || ( blas._nf = new Float32Array( nu.buffer, nu.byteOffset, nu.length ) );
	const tf = blas._tf || ( blas._tf = new Float32Array( blas.tris.buffer, blas.tris.byteOffset, blas.tris.length ) );
	const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
	let sp = 0, node = 0, best = null;
	_stackA[ 0 ] = - 1;
	for ( ;; ) {

		const o = node * 8;
		if ( slab( nf, o, ox, oy, oz, ix, iy, iz, tmax ) >= 0 ) {

			const b = nu[ o + 7 ];
			if ( b & LEAF_FLAG ) {

				const first = nu[ o + 3 ], cnt = b & 0x7fffffff;
				for ( let k = first; k < first + cnt; k ++ ) {

					const q = k * 12;
					const ax = tf[ q ], ay = tf[ q + 1 ], az = tf[ q + 2 ];
					const e1x = tf[ q + 4 ] - ax, e1y = tf[ q + 5 ] - ay, e1z = tf[ q + 6 ] - az;
					const e2x = tf[ q + 8 ] - ax, e2y = tf[ q + 9 ] - ay, e2z = tf[ q + 10 ] - az;
					const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
					const det = e1x * px + e1y * py + e1z * pz;
					if ( Math.abs( det ) < 1e-30 ) continue;
					const inv = 1 / det;
					const sx = ox - ax, sy = oy - ay, sz = oz - az;
					const u = ( sx * px + sy * py + sz * pz ) * inv;
					if ( u < 0 || u > 1 ) continue;
					const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
					const v = ( dx * qx + dy * qy + dz * qz ) * inv;
					if ( v < 0 || u + v > 1 ) continue;
					const t = ( e2x * qx + e2y * qy + e2z * qz ) * inv;
					if ( t > 1e-7 && t < tmax ) {

						if ( clip && ! clip( ox + t * dx, oy + t * dy, oz + t * dz ) ) continue;
						tmax = t; best = { t, tri: k, u, v };

					}

				}

			} else {

				const l = nu[ o + 3 ], ax = b;
				// visit the near child first
				const dir = ax === 0 ? dx : ( ax === 1 ? dy : dz );
				const near = dir >= 0 ? l : l + 1, far = dir >= 0 ? l + 1 : l;
				_stackA[ ++ sp ] = far;
				node = near;
				continue;

			}

		}

		if ( sp === 0 ) break;
		node = _stackA[ sp -- ];
		if ( node < 0 ) break;

	}

	return best;

}

/**
 * Closest hit through the TLAS. `scene` = { tlas: { nodes, order }, instances: [ { blas, w2o, o2w } ] } where the
 * instances array is in the same order as the GPU slots ( leaf order ).
 */
export function intersectScene( scene, ox, oy, oz, dx, dy, dz, tmax = Infinity, clip = null ) {

	const nu = scene.tlas.nodes, nf = scene.tlas._nf || ( scene.tlas._nf = new Float32Array( nu.buffer, nu.byteOffset, nu.length ) );
	const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
	let sp = 0, node = 0, best = null;
	for ( ;; ) {

		const o = node * 8;
		if ( slab( nf, o, ox, oy, oz, ix, iy, iz, tmax ) >= 0 ) {

			const b = nu[ o + 7 ];
			if ( b & LEAF_FLAG ) {

				const slot = nu[ o + 3 ];
				const inst = scene.instances[ slot ];
				const m = inst.w2o;
				const lx = m[ 0 ] * ox + m[ 1 ] * oy + m[ 2 ] * oz + m[ 3 ];
				const ly = m[ 4 ] * ox + m[ 5 ] * oy + m[ 6 ] * oz + m[ 7 ];
				const lz = m[ 8 ] * ox + m[ 9 ] * oy + m[ 10 ] * oz + m[ 11 ];
				const ldx = m[ 0 ] * dx + m[ 1 ] * dy + m[ 2 ] * dz;
				const ldy = m[ 4 ] * dx + m[ 5 ] * dy + m[ 6 ] * dz;
				const ldz = m[ 8 ] * dx + m[ 9 ] * dy + m[ 10 ] * dz;
				const h = intersectBlas( inst.blas, lx, ly, lz, ldx, ldy, ldz, tmax, clip ? ( px, py, pz ) => {

					const w = inst.o2w;
					return clip( w[ 0 ] * px + w[ 1 ] * py + w[ 2 ] * pz + w[ 3 ], w[ 4 ] * px + w[ 5 ] * py + w[ 6 ] * pz + w[ 7 ], w[ 8 ] * px + w[ 9 ] * py + w[ 10 ] * pz + w[ 11 ] );

				} : null );
				if ( h ) { tmax = h.t; best = { t: h.t, slot, tri: h.tri, u: h.u, v: h.v }; }

			} else {

				const l = nu[ o + 3 ];
				const dir = b === 0 ? dx : ( b === 1 ? dy : dz );
				_stackB[ ++ sp ] = dir >= 0 ? l + 1 : l;
				node = dir >= 0 ? l : l + 1;
				continue;

			}

		}

		if ( sp === 0 ) break;
		node = _stackB[ sp -- ];

	}

	return best;

}

/** Brute force reference: closest hit over all triangles of a BLAS, no hierarchy. */
export function bruteBlas( blas, ox, oy, oz, dx, dy, dz, tmax = Infinity ) {

	const tf = new Float32Array( blas.tris.buffer, blas.tris.byteOffset, blas.tris.length );
	let best = null;
	for ( let k = 0; k < blas.triCount; k ++ ) {

		const q = k * 12;
		const ax = tf[ q ], ay = tf[ q + 1 ], az = tf[ q + 2 ];
		const e1x = tf[ q + 4 ] - ax, e1y = tf[ q + 5 ] - ay, e1z = tf[ q + 6 ] - az;
		const e2x = tf[ q + 8 ] - ax, e2y = tf[ q + 9 ] - ay, e2z = tf[ q + 10 ] - az;
		const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
		const det = e1x * px + e1y * py + e1z * pz;
		if ( Math.abs( det ) < 1e-30 ) continue;
		const inv = 1 / det;
		const sx = ox - ax, sy = oy - ay, sz = oz - az;
		const u = ( sx * px + sy * py + sz * pz ) * inv;
		if ( u < 0 || u > 1 ) continue;
		const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
		const v = ( dx * qx + dy * qy + dz * qz ) * inv;
		if ( v < 0 || u + v > 1 ) continue;
		const t = ( e2x * qx + e2y * qy + e2z * qz ) * inv;
		if ( t > 1e-7 && t < tmax ) { tmax = t; best = { t, tri: k, u, v }; }

	}

	return best;

}
