import { DataUtils } from '../../../engine/index.js';
import { WORLD } from '../WorldLayout.js';
import { polylineDistance } from '../TerrainData.js';

// CPU bakes of the terrain maps sampled by the terrain material (reworked for the meadow):
//   normal RGBA8: nx * 0.5 + 0.5, nz * 0.5 + 0.5, mown-turf weight, ambient occlusion (cavity term)
//   splat  RGBA8: farm track body, track verge (worn / sparse edge), hedge base (shade, bare soil), reserved
// Both over the near grid (2 m texels).

const sstep = ( a, b, x ) => {

	const t = Math.min( 1, Math.max( 0, ( x - a ) / ( b - a ) ) );
	return t * t * ( 3 - 2 * t );

};

export function bakeTerrainMaps( terrain ) {

	const t0 = performance.now();
	const { res, heights: H, texel, origin } = terrain;
	const normal = new Uint8Array( res * res * 4 );
	const splat = new Uint8Array( res * res * 4 );
	const hAt = ( i, j ) => H[ Math.min( res - 1, Math.max( 0, j ) ) * res + Math.min( res - 1, Math.max( 0, i ) ) ];
	const tw = WORLD.track.width * 0.5;
	for ( let j = 0; j < res; j ++ ) {

		const z = origin + ( j + 0.5 ) * texel;
		for ( let i = 0; i < res; i ++ ) {

			const x = origin + ( i + 0.5 ) * texel;
			const k = ( j * res + i ) * 4;
			const hx = hAt( i + 1, j ) - hAt( i - 1, j ), hz = hAt( i, j + 1 ) - hAt( i, j - 1 );
			const nx = - hx, ny = 2 * texel, nz = - hz;
			const l = Math.hypot( nx, ny, nz );
			// cavity: height Laplacian over a few texels (hollows darker, crests lighter)
			const lap = ( hAt( i - 2, j ) + hAt( i + 2, j ) + hAt( i, j - 2 ) + hAt( i, j + 2 ) ) * 0.25 - hAt( i, j );
			const ao = Math.min( 1, Math.max( 0.55, 1 - lap * 0.9 ) );
			const r = Math.hypot( x, z );
			const mown = 1 - sstep( WORLD.mownRadius, WORLD.mownRadius + WORLD.mownFade, r );
			normal[ k ] = Math.round( 255 * ( nx / l * 0.5 + 0.5 ) );
			normal[ k + 1 ] = Math.round( 255 * ( nz / l * 0.5 + 0.5 ) );
			normal[ k + 2 ] = Math.round( 255 * mown );
			normal[ k + 3 ] = Math.round( 255 * ao );

			const [ dTrack ] = polylineDistance( WORLD.track.pts, x, z );
			const body = 1 - sstep( tw - 0.4, tw + 0.6, dTrack );
			const verge = ( 1 - sstep( tw + 0.5, tw + 2.4, dTrack ) ) * ( 1 - body );
			let dh = Infinity;
			for ( const h of WORLD.hedges ) dh = Math.min( dh, polylineDistance( h.pts, x, z )[ 0 ] );
			const hedge = 1 - sstep( 0.8, 3.4, dh );
			splat[ k ] = Math.round( 255 * body );
			splat[ k + 1 ] = Math.round( 255 * verge );
			splat[ k + 2 ] = Math.round( 255 * hedge );
			splat[ k + 3 ] = 0;

		}

	}

	return { normal, splat, ms: { total: performance.now() - t0 } };

}

// Returns half-float mip levels for a DataTexture.
export function buildShadowHeights( terrain, factor = 4 ) {

	const { res, heights: H } = terrain;
	const n = res / factor;
	let cur = new Float32Array( n * n );
	let maxHeight = - Infinity;
	const inv = 1 / ( factor * factor );
	for ( let j = 0; j < n; j ++ ) for ( let i = 0; i < n; i ++ ) {

		let s = 0;
		for ( let b = 0; b < factor; b ++ ) {

			const row = ( j * factor + b ) * res + i * factor;
			for ( let a = 0; a < factor; a ++ ) s += H[ row + a ];

		}

		const v = s * inv;
		cur[ j * n + i ] = v;
		if ( v > maxHeight ) maxHeight = v;

	}

	const toHalf = ( src ) => {

		const out = new Uint16Array( src.length );
		for ( let i = 0; i < src.length; i ++ ) out[ i ] = DataUtils.toHalfFloat( src[ i ] );
		return out;

	};

	const levels = [ { data: toHalf( cur ), width: n, height: n } ];
	let w = n;
	while ( w > 1 ) {

		const m = w >> 1;
		const next = new Float32Array( m * m );
		for ( let j = 0; j < m; j ++ ) for ( let i = 0; i < m; i ++ ) {

			const a = 2 * j * w + 2 * i;
			next[ j * m + i ] = Math.max( cur[ a ], cur[ a + 1 ], cur[ a + w ], cur[ a + w + 1 ] );

		}

		levels.push( { data: toHalf( next ), width: m, height: m } );
		cur = next;
		w = m;

	}

	return { levels, texel: terrain.texel * factor, maxHeight };

}
