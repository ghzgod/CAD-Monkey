// Environment lighting: Radiance .hdr loader, a procedural studio fallback, and the importance sampling
// tables for the path tracer.
//
// Mapping ( equirectangular, y up ):  u = atan2( d.x, -d.z ) / 2pi + 0.5,  v = acos( d.y ) / pi  ( v = 0 at the zenith ).
// Sampling tables ( one Float32Array, W x H image ):
//   [ 0, H )                 marginal CDF over rows, normalised, cdf[ y ] = P( row <= y )
//   [ H, H + W*H )           conditional CDF within each row, normalised
//   [ H + W*H, H + 2*W*H )   solid angle pdf of every pixel
// Pixel weight = max( luminance, floor ) * sin( theta ), so every direction the BSDF can reach has a non-zero pdf.

function toHalf( v ) {

	const f = new Float32Array( 1 ), u = new Uint32Array( f.buffer );
	f[ 0 ] = v;
	const x = u[ 0 ];
	const sign = ( x >>> 16 ) & 0x8000;
	let exp = ( ( x >>> 23 ) & 0xff ) - 127 + 15;
	let man = x & 0x7fffff;
	if ( exp >= 31 ) return sign | 0x7bff; // clamp to max finite half
	if ( exp <= 0 ) {

		if ( exp < - 10 ) return sign;
		man = ( man | 0x800000 ) >> ( 1 - exp );
		return sign | ( ( man + 0x1000 ) >> 13 );

	}

	return sign | ( exp << 10 ) | ( ( man + 0x1000 ) >> 13 );

}

/** Decode a Radiance RGBE file into { width, height, data: Float32Array rgb } */
export function parseHDR( buffer ) {

	const u8 = new Uint8Array( buffer );
	let pos = 0;
	const readLine = () => {

		let s = '';
		while ( pos < u8.length && u8[ pos ] !== 10 ) s += String.fromCharCode( u8[ pos ++ ] );
		pos ++;
		return s;

	};

	if ( ! readLine().startsWith( '#?' ) ) throw new Error( 'not a Radiance file' );
	for ( ;; ) { const l = readLine(); if ( l === '' ) break; if ( pos >= u8.length ) throw new Error( 'bad hdr header' ); }
	const res = readLine().match( /([-+])Y\s+(\d+)\s+([-+])X\s+(\d+)/ );
	if ( ! res ) throw new Error( 'bad hdr resolution' );
	const height = parseInt( res[ 2 ] ), width = parseInt( res[ 4 ] );
	const flipY = res[ 1 ] === '+';
	const out = new Float32Array( width * height * 3 );
	const scan = new Uint8Array( width * 4 );
	for ( let y = 0; y < height; y ++ ) {

		if ( width >= 8 && width < 32768 && u8[ pos ] === 2 && u8[ pos + 1 ] === 2 && ! ( u8[ pos + 2 ] & 0x80 ) ) {

			pos += 4;
			for ( let c = 0; c < 4; c ++ ) {

				let x = 0;
				while ( x < width ) {

					let n = u8[ pos ++ ];
					if ( n > 128 ) { n -= 128; const v = u8[ pos ++ ]; while ( n -- ) scan[ ( x ++ ) * 4 + c ] = v; }
					else while ( n -- ) scan[ ( x ++ ) * 4 + c ] = u8[ pos ++ ];

				}

			}

		} else {

			for ( let x = 0; x < width * 4; x ++ ) scan[ x ] = u8[ pos ++ ];

		}

		const row = flipY ? height - 1 - y : y;
		for ( let x = 0; x < width; x ++ ) {

			const e = scan[ x * 4 + 3 ];
			const f = e ? Math.pow( 2, e - 136 ) : 0;
			const o = ( row * width + x ) * 3;
			out[ o ] = scan[ x * 4 ] * f; out[ o + 1 ] = scan[ x * 4 + 1 ] * f; out[ o + 2 ] = scan[ x * 4 + 2 ] * f;

		}

	}

	return { width, height, data: out };

}

/** A plain studio: soft grey sweep, one big key softbox, a fill strip and a rim strip. Used when the HDRI cannot be fetched. */
export function proceduralStudio( width = 1024, height = 512 ) {

	const data = new Float32Array( width * height * 3 );
	for ( let y = 0; y < height; y ++ ) {

		const th = ( y + 0.5 ) / height * Math.PI;
		for ( let x = 0; x < width; x ++ ) {

			const ph = ( ( x + 0.5 ) / width - 0.5 ) * Math.PI * 2;
			const dx = Math.sin( th ) * Math.sin( ph ), dy = Math.cos( th ), dz = - Math.sin( th ) * Math.cos( ph );
			let v = 0.12 + 0.12 * Math.max( 0, dy );
			const box = ( cx, cy, cz, w, i ) => {

				const l = Math.hypot( cx, cy, cz );
				const d = ( dx * cx + dy * cy + dz * cz ) / l;
				return d > 0.5 ? i * Math.exp( - Math.pow( ( 1 - d ) / ( w * 0.15 ), 4 ) ) : 0;

			};

			v += box( 0.6, 0.8, 0.5, 0.5, 14 ) + box( - 0.9, 0.3, 0.3, 0.35, 3 ) + box( 0.1, 0.4, - 1, 0.4, 6 );
			const o = ( y * width + x ) * 3;
			data[ o ] = v; data[ o + 1 ] = v * 0.99; data[ o + 2 ] = v * 0.97;

		}

	}

	return { width, height, data };

}

/** Pack to rgba16float and build the sampling tables. */
export function prepareEnvironment( { width: W, height: H, data } ) {

	const half = new Uint16Array( W * H * 4 );
	let mean = 0;
	const lum = new Float32Array( W * H );
	for ( let i = 0; i < W * H; i ++ ) {

		const r = data[ i * 3 ], g = data[ i * 3 + 1 ], b = data[ i * 3 + 2 ];
		half[ i * 4 ] = toHalf( r ); half[ i * 4 + 1 ] = toHalf( g ); half[ i * 4 + 2 ] = toHalf( b ); half[ i * 4 + 3 ] = 0x3c00;
		lum[ i ] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
		mean += lum[ i ];

	}

	mean /= W * H;
	const floor = Math.max( 1e-4, mean * 0.02 );
	const tables = new Float32Array( H + 2 * W * H );
	const cond = H, pdf = H + W * H;
	const rowSum = new Float64Array( H );
	let total = 0;
	for ( let y = 0; y < H; y ++ ) {

		const sinT = Math.sin( ( y + 0.5 ) / H * Math.PI );
		let s = 0;
		for ( let x = 0; x < W; x ++ ) {

			const w = Math.max( lum[ y * W + x ], floor ) * sinT;
			s += w;
			tables[ cond + y * W + x ] = s; // running sum, normalised below

		}

		rowSum[ y ] = s;
		total += s;
		for ( let x = 0; x < W; x ++ ) tables[ cond + y * W + x ] /= s;
		tables[ cond + y * W + W - 1 ] = 1;

	}

	let run = 0;
	for ( let y = 0; y < H; y ++ ) {

		run += rowSum[ y ];
		tables[ y ] = run / total;

	}

	tables[ H - 1 ] = 1;
	for ( let y = 0; y < H; y ++ ) {

		const sinT = Math.sin( ( y + 0.5 ) / H * Math.PI );
		const dOmega = ( 2 * Math.PI / W ) * ( Math.PI / H ) * sinT;
		for ( let x = 0; x < W; x ++ ) {

			const w = Math.max( lum[ y * W + x ], floor ) * sinT;
			tables[ pdf + y * W + x ] = w / total / dOmega;

		}

	}

	// radiance of an unshadowed, perfectly diffuse white floor ( irradiance from the upper hemisphere / pi ):
	// the backdrop uses it so the seamless sweep and the floor meet without a visible edge
	const up = [ 0, 0, 0 ];
	for ( let y = 0; y < H / 2; y ++ ) {

		const th = ( y + 0.5 ) / H * Math.PI;
		const dOmega = ( 2 * Math.PI / W ) * ( Math.PI / H ) * Math.sin( th );
		const c = Math.cos( th ) * dOmega / Math.PI;
		for ( let x = 0; x < W; x ++ ) {

			const i = ( y * W + x ) * 3;
			up[ 0 ] += data[ i ] * c; up[ 1 ] += data[ i + 1 ] * c; up[ 2 ] += data[ i + 2 ] * c;

		}

	}

	return { width: W, height: H, half, tables, meanLuminance: mean, upRadiance: up };

}

export async function loadHDR( url ) {

	const res = await fetch( url );
	if ( ! res.ok ) throw new Error( `hdri ${ url }: ${ res.status }` );
	return parseHDR( await res.arrayBuffer() );

}
