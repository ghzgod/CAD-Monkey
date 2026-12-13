import { Noise2D, smoothstep, clamp } from '../util/Noise.js';
import { WORLD } from './WorldLayout.js';
import { decalDistance } from '../../decals.js';
import { paved, ditchDepth } from '../../../yard_geo.js';

// distance from (x, z) to the polyline `pts` ( [ [ x, z ], ... ] ), and the arc position of the nearest point
export function polylineDistance( pts, x, z ) {

	let best = Infinity, along = 0, acc = 0;
	for ( let i = 0; i < pts.length - 1; i ++ ) {

		const ax = pts[ i ][ 0 ], az = pts[ i ][ 1 ], bx = pts[ i + 1 ][ 0 ], bz = pts[ i + 1 ][ 1 ];
		const dx = bx - ax, dz = bz - az;
		const l2 = dx * dx + dz * dz || 1;
		const t = clamp( ( ( x - ax ) * dx + ( z - az ) * dz ) / l2, 0, 1 );
		const d = Math.hypot( x - ( ax + dx * t ), z - ( az + dz * t ) );
		const len = Math.sqrt( l2 );
		if ( d < best ) {

			best = d;
			along = acc + t * len;

		}

		acc += len;

	}

	return [ best, along ];

}

// CPU-side procedural meadow heightmap plus bilinear queries (reworked from Tidewater's island
// TerrainData: same interface the terrain, grass and plant scatter consume: size, res, texel, origin,
// heights, heightAt, normalAt, pathDistance, buildMinMax / boundsFor).
//
// One continuous height function (heightFn) is sampled twice: the near grid (2 m texels) the grass and
// the terrain material work from, and the far grid (64 m texels) that carries the rolling fields and
// low hills out to the horizon. Gently rolling meadow; flat mown area around the pad.
export class TerrainData {

	constructor( seed = 11 ) {

		this.size = WORLD.terrainSize;
		this.res = WORLD.terrainRes;
		this.texel = this.size / this.res;
		this.origin = - this.size / 2;
		this.noise = new Noise2D( seed );
		this.noise2 = new Noise2D( seed * 31 + 5 );
		this.noise3 = new Noise2D( seed * 131 + 17 );
		this.noise4 = new Noise2D( seed * 977 + 3 );

		const t0 = performance.now();
		const n = this.res * this.res;
		this.heights = new Float32Array( n );
		for ( let j = 0; j < this.res; j ++ ) {

			const z = this.origin + ( j + 0.5 ) * this.texel;
			for ( let i = 0; i < this.res; i ++ ) this.heights[ j * this.res + i ] = this.heightFn( this.origin + ( i + 0.5 ) * this.texel, z );

		}

		this.far = { size: WORLD.farSize, res: WORLD.farRes, origin: - WORLD.farSize / 2 };
		this.far.texel = this.far.size / this.far.res;
		this.far.heights = new Float32Array( this.far.res * this.far.res );
		for ( let j = 0; j < this.far.res; j ++ ) {

			const z = this.far.origin + ( j + 0.5 ) * this.far.texel;
			for ( let i = 0; i < this.far.res; i ++ ) this.far.heights[ j * this.far.res + i ] = this.heightFn( this.far.origin + ( i + 0.5 ) * this.far.texel, z );

		}

		this.buildMinMax();
		this.timings = { heights: performance.now() - t0 };

	}

	// ------------------------------------------------------------------ the height function

	heightFn( x, z ) {

		const r = Math.hypot( x, z );
		// launch area: dead flat to the mown radius, easing into the roll by ~150 m
		const flat = 1 - smoothstep( WORLD.flatRadius, WORLD.flatRadius + WORLD.flatFade, r );
		// the roll: long gentle swells (300 - 400 m) with a few meters of height, and low swales
		const roll = this.noise.fbm( x / 360 + 7.1, z / 360 - 3.3, 3 ) * 1.1 + this.noise2.noise( x / 97 - 1.9, z / 97 + 5.2 ) * 0.12;
		// the hills: 4 - 8 km swells rising with distance; keeps a horizon line a few km out
		const hv = this.noise3.fbm( x / 6200 + 2.3, z / 6200 - 8.7, 4 );
		const hills = Math.pow( Math.max( 0, hv + 0.12 ), 1.5 ) * 210 + this.noise4.fbm( x / 1500 + 4.4, z / 1500 + 9.1, 3 ) * 12;
		const ramp = smoothstep( 650, 7000, r );
		const rampClose = smoothstep( 180, 900, r );
		return roll * ( 1 - flat ) * ( 0.35 + 0.65 * rampClose ) + hills * ramp + this.noise4.noise( x / 41, z / 41 ) * 0.07 * ( 1 - flat );

	}

	// ------------------------------------------------------------------ queries

	// the grid surface with the yard lawn's ditch dug into it: the same surface the GPU draws (TerrainGPU terrainHeightAt)
	// and the grass stands on; the monkey and the plants read the ground from here
	heightAt( x, z ) {

		return this.gridAt( x, z ) - ditchDepth( x, - z );

	}

	// bilinear, the same surface the GPU samples. Outside the near domain: the analytic function
	gridAt( x, z ) {

		const { res, texel, origin, heights } = this;
		const fx = ( x - origin ) / texel - 0.5, fz = ( z - origin ) / texel - 0.5;
		if ( fx < 0 || fz < 0 || fx >= res - 1 || fz >= res - 1 ) return this.heightFn( x, z );
		const i = Math.floor( fx ), j = Math.floor( fz );
		const tx = fx - i, tz = fz - j;
		const k = j * res + i;
		const a = heights[ k ] + ( heights[ k + 1 ] - heights[ k ] ) * tx;
		const b = heights[ k + res ] + ( heights[ k + res + 1 ] - heights[ k + res ] ) * tx;
		return a + ( b - a ) * tz;

	}

	normalAt( x, z, out ) {

		const e = this.texel;
		const hx = this.heightAt( x + e, z ) - this.heightAt( x - e, z );
		const hz = this.heightAt( x, z + e ) - this.heightAt( x, z - e );
		out.set( - hx, 2 * e, - hz ).normalize();
		return out;

	}

	// distance (m) from (x, z) to the edge of the farm track (negative on it)
	pathDistance( x, z ) {

		return Math.min( decalDistance( x, z ), paved( x, - z ) );

	}

	// distance to the nearest hedgerow center line (m)
	hedgeDistance( x, z ) {

		let best = Infinity;
		for ( const h of WORLD.hedges ) best = Math.min( best, polylineDistance( h.pts, x, z )[ 0 ] );
		return best;

	}

	// 0..1 weight of the mown launch turf
	mownAt( x, z ) {

		return 1 - smoothstep( WORLD.mownRadius, WORLD.mownRadius + WORLD.mownFade, Math.hypot( x, z ) );

	}

	// min/max pyramid of the far grid for CDLOD culling bounds ( the near grid is the same function )
	buildMinMax() {

		const { res, heights } = this.far;
		const n = res / 4;
		const mn0 = new Float32Array( n * n ), mx0 = new Float32Array( n * n );
		for ( let tj = 0; tj < n; tj ++ ) for ( let ti = 0; ti < n; ti ++ ) {

			let mn = Infinity, mx = - Infinity;
			const jEnd = Math.min( res - 1, ( tj + 1 ) * 4 ), iEnd = Math.min( res - 1, ( ti + 1 ) * 4 );
			for ( let j = tj * 4; j <= jEnd; j ++ ) for ( let i = ti * 4; i <= iEnd; i ++ ) {

				const h = heights[ j * res + i ];
				if ( h < mn ) mn = h;
				if ( h > mx ) mx = h;

			}

			mn0[ tj * n + ti ] = mn;
			mx0[ tj * n + ti ] = mx;

		}

		this.mmN = n;
		this.mmTexel = this.far.texel * 4;
		this.mmMin = mn0;
		this.mmMax = mx0;

	}

	// [ minY, maxY ] of the ground inside the box (margin: the near grid is finer than the far one)
	boundsFor( x0, z0, x1, z1 ) {

		const n = this.mmN, ts = this.mmTexel, o = this.far.origin;
		const i0 = clamp( Math.floor( ( x0 - o ) / ts ), 0, n - 1 ), i1 = clamp( Math.floor( ( x1 - o ) / ts ), 0, n - 1 );
		const j0 = clamp( Math.floor( ( z0 - o ) / ts ), 0, n - 1 ), j1 = clamp( Math.floor( ( z1 - o ) / ts ), 0, n - 1 );
		let mn = Infinity, mx = - Infinity;
		for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

			const k = j * n + i;
			if ( this.mmMin[ k ] < mn ) mn = this.mmMin[ k ];
			if ( this.mmMax[ k ] > mx ) mx = this.mmMax[ k ];

		}

		return [ mn - 8, mx + 8 ];

	}

}
