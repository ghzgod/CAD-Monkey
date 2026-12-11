// Mesh parsers. Every parser returns a triangle soup: Float32Array, 9 floats per triangle, in file units, plus the
// unit scale to metres when the format states one (3MF) or null when it has to be guessed (STL, OBJ).
// No per-triangle objects: binary STL is read straight from the byte buffer with a DataView.

const CHUNK_TRIS = 200000;

class SoupBuilder {

	constructor( cap = 1024 ) {

		this.a = new Float32Array( cap * 9 );
		this.n = 0;

	}

	push( ax, ay, az, bx, by, bz, cx, cy, cz ) {

		if ( ( this.n + 1 ) * 9 > this.a.length ) {

			const b = new Float32Array( this.a.length * 2 );
			b.set( this.a );
			this.a = b;

		}

		const a = this.a, o = this.n * 9;
		a[ o ] = ax; a[ o + 1 ] = ay; a[ o + 2 ] = az;
		a[ o + 3 ] = bx; a[ o + 4 ] = by; a[ o + 5 ] = bz;
		a[ o + 6 ] = cx; a[ o + 7 ] = cy; a[ o + 8 ] = cz;
		this.n ++;

	}

	done() {

		return this.a.slice( 0, this.n * 9 );

	}

}

const dec = new TextDecoder();

export function isBinaryStl( bytes ) {

	if ( bytes.length < 84 ) return false;
	const dv = new DataView( bytes.buffer, bytes.byteOffset, bytes.byteLength );
	const n = dv.getUint32( 80, true );
	if ( 84 + n * 50 === bytes.length ) return true;
	// some exporters pad; an ASCII file starts with "solid" and has the word facet near the start
	const head = dec.decode( bytes.subarray( 0, Math.min( 512, bytes.length ) ) );
	return ! ( /^\s*solid/i.test( head ) && /facet/i.test( head ) ) && 84 + n * 50 <= bytes.length;

}

/**
 * Binary STL, read in chunks so progress can be reported and no intermediate copies are made.
 * @param {Uint8Array} bytes
 */
export async function parseBinaryStl( bytes, onProgress ) {

	const dv = new DataView( bytes.buffer, bytes.byteOffset, bytes.byteLength );
	const n = dv.getUint32( 80, true );
	const out = new Float32Array( n * 9 );
	for ( let t0 = 0; t0 < n; t0 += CHUNK_TRIS ) {

		const t1 = Math.min( n, t0 + CHUNK_TRIS );
		for ( let t = t0; t < t1; t ++ ) {

			const o = 84 + t * 50 + 12, w = t * 9;
			for ( let k = 0; k < 9; k ++ ) out[ w + k ] = dv.getFloat32( o + k * 4, true );

		}

		if ( onProgress ) {

			onProgress( t1 / n );
			await Promise.resolve();

		}

	}

	return { soup: out, unitScale: null };

}

export function parseAsciiStl( bytes ) {

	const text = dec.decode( bytes );
	const re = /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g;
	const sb = new SoupBuilder( 4096 );
	let m, k = 0;
	const v = new Float64Array( 9 );
	while ( ( m = re.exec( text ) ) ) {

		v[ k ++ ] = parseFloat( m[ 1 ] ); v[ k ++ ] = parseFloat( m[ 2 ] ); v[ k ++ ] = parseFloat( m[ 3 ] );
		if ( k === 9 ) {

			sb.push( v[ 0 ], v[ 1 ], v[ 2 ], v[ 3 ], v[ 4 ], v[ 5 ], v[ 6 ], v[ 7 ], v[ 8 ] );
			k = 0;

		}

	}

	return { soup: sb.done(), unitScale: null };

}

export function parseObj( bytes ) {

	const text = dec.decode( bytes );
	const verts = [];
	const sb = new SoupBuilder( 4096 );
	for ( const line of text.split( /\r?\n/ ) ) {

		if ( line.charCodeAt( 0 ) === 118 && line.charCodeAt( 1 ) === 32 ) { // "v "

			const p = line.trim().split( /\s+/ );
			verts.push( parseFloat( p[ 1 ] ), parseFloat( p[ 2 ] ), parseFloat( p[ 3 ] ) );

		} else if ( line.charCodeAt( 0 ) === 102 && line.charCodeAt( 1 ) === 32 ) { // "f "

			const p = line.trim().split( /\s+/ ).slice( 1 );
			const nv = verts.length / 3;
			const ix = p.map( s => {

				const i = parseInt( s, 10 );
				return ( i < 0 ? nv + i : i - 1 ) * 3;

			} );
			for ( let k = 1; k + 1 < ix.length; k ++ ) {

				const a = ix[ 0 ], b = ix[ k ], c = ix[ k + 1 ];
				sb.push( verts[ a ], verts[ a + 1 ], verts[ a + 2 ], verts[ b ], verts[ b + 1 ], verts[ b + 2 ], verts[ c ], verts[ c + 1 ], verts[ c + 2 ] );

			}

		}

	}

	return { soup: sb.done(), unitScale: null };

}

// ---------------------------------------------------------------------------------------------------- 3MF

async function inflateRaw( u8 ) {

	const stream = new Blob( [ u8 ] ).stream().pipeThrough( new DecompressionStream( 'deflate-raw' ) );
	return new Uint8Array( await new Response( stream ).arrayBuffer() );

}

/** Read every entry of a zip into a Map name -> Uint8Array. */
export async function unzip( bytes ) {

	const dv = new DataView( bytes.buffer, bytes.byteOffset, bytes.byteLength );
	let e = bytes.length - 22;
	while ( e >= 0 && dv.getUint32( e, true ) !== 0x06054b50 ) e --;
	if ( e < 0 ) throw new Error( 'not a zip file' );
	const count = dv.getUint16( e + 10, true );
	let p = dv.getUint32( e + 16, true );
	const files = new Map();
	for ( let i = 0; i < count; i ++ ) {

		if ( dv.getUint32( p, true ) !== 0x02014b50 ) break;
		const method = dv.getUint16( p + 10, true ), csize = dv.getUint32( p + 20, true );
		const nl = dv.getUint16( p + 28, true ), el = dv.getUint16( p + 30, true ), cl = dv.getUint16( p + 32, true );
		const lho = dv.getUint32( p + 42, true );
		const name = dec.decode( bytes.subarray( p + 46, p + 46 + nl ) );
		const lnl = dv.getUint16( lho + 26, true ), lel = dv.getUint16( lho + 28, true );
		const data = bytes.subarray( lho + 30 + lnl + lel, lho + 30 + lnl + lel + csize );
		if ( method === 0 ) files.set( name, data );
		else if ( method === 8 ) files.set( name, await inflateRaw( data ) );
		p += 46 + nl + el + cl;

	}

	return files;

}

const UNITS = { micron: 1e-6, millimeter: 1e-3, centimeter: 1e-2, inch: 0.0254, foot: 0.3048, meter: 1 };
const IDENT = [ 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0 ];

function mulT( a, b ) { // apply a, then b; 3MF row-vector 4x3 matrices

	const r = new Array( 12 );
	for ( let i = 0; i < 4; i ++ ) {

		for ( let j = 0; j < 3; j ++ ) {

			r[ i * 3 + j ] = ( i < 3 ? a[ i * 3 ] * b[ j ] + a[ i * 3 + 1 ] * b[ 3 + j ] + a[ i * 3 + 2 ] * b[ 6 + j ] : a[ 9 ] * b[ j ] + a[ 10 ] * b[ 3 + j ] + a[ 11 ] * b[ 6 + j ] + b[ 9 + j ] );

		}

	}

	return r;

}

function attrs( s ) {

	const o = {}, re = /([\w:.-]+)\s*=\s*"([^"]*)"/g;
	let m;
	while ( ( m = re.exec( s ) ) ) o[ m[ 1 ] ] = m[ 2 ];
	return o;

}

function parseModelXml( text ) {

	const objects = new Map(), build = [];
	let unit = 'millimeter', cur = null, mode = null;
	const re = /<(\/?)([\w:.]+)((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(\/?)>/g;
	let m;
	while ( ( m = re.exec( text ) ) ) {

		const close = m[ 1 ] === '/', tag = m[ 2 ].replace( /^.*:/, '' ), selfc = m[ 4 ] === '/';
		if ( close ) {

			if ( tag === 'object' ) cur = null;
			continue;

		}

		if ( tag === 'model' ) unit = attrs( m[ 3 ] ).unit || unit;
		else if ( tag === 'object' ) {

			const a = attrs( m[ 3 ] );
			cur = { id: a.id, verts: [], tris: [], comps: [] };
			objects.set( a.id, cur );
			if ( selfc ) cur = null;

		} else if ( tag === 'vertex' && cur ) {

			const a = attrs( m[ 3 ] );
			cur.verts.push( + a.x, + a.y, + a.z );

		} else if ( tag === 'triangle' && cur ) {

			const a = attrs( m[ 3 ] );
			cur.tris.push( + a.v1, + a.v2, + a.v3 );

		} else if ( tag === 'component' && cur ) {

			const a = attrs( m[ 3 ] );
			cur.comps.push( { id: a.objectid, path: a.path || null, t: a.transform ? a.transform.trim().split( /\s+/ ).map( Number ) : IDENT } );

		} else if ( tag === 'item' ) {

			const a = attrs( m[ 3 ] );
			build.push( { id: a.objectid, t: a.transform ? a.transform.trim().split( /\s+/ ).map( Number ) : IDENT } );

		}

	}

	return { objects, build, unit };

}

export async function parse3mf( bytes ) {

	const files = await unzip( bytes );
	const models = new Map();
	for ( const [ name, data ] of files ) if ( /\.model$/i.test( name ) ) models.set( '/' + name.replace( /^\/+/, '' ), parseModelXml( dec.decode( data ) ) );
	let mainName = [ ...models.keys() ].find( k => /3dmodel\.model$/i.test( k ) ) || [ ...models.keys() ][ 0 ];
	if ( ! mainName ) throw new Error( '3MF has no model part' );
	const main = models.get( mainName );
	const sb = new SoupBuilder( 4096 );
	const emit = ( model, id, t, depth ) => {

		const obj = model.objects.get( id );
		if ( ! obj || depth > 16 ) return;
		const v = obj.verts, w = new Float64Array( v.length );
		for ( let i = 0; i < v.length; i += 3 ) {

			const x = v[ i ], y = v[ i + 1 ], z = v[ i + 2 ];
			w[ i ] = x * t[ 0 ] + y * t[ 3 ] + z * t[ 6 ] + t[ 9 ];
			w[ i + 1 ] = x * t[ 1 ] + y * t[ 4 ] + z * t[ 7 ] + t[ 10 ];
			w[ i + 2 ] = x * t[ 2 ] + y * t[ 5 ] + z * t[ 8 ] + t[ 11 ];

		}

		const tr = obj.tris;
		for ( let i = 0; i < tr.length; i += 3 ) {

			const a = tr[ i ] * 3, b = tr[ i + 1 ] * 3, c = tr[ i + 2 ] * 3;
			sb.push( w[ a ], w[ a + 1 ], w[ a + 2 ], w[ b ], w[ b + 1 ], w[ b + 2 ], w[ c ], w[ c + 1 ], w[ c + 2 ] );

		}

		for ( const c of obj.comps ) {

			const sub = c.path ? models.get( '/' + c.path.replace( /^\/+/, '' ) ) || model : model;
			emit( sub, c.id, mulT( c.t, t ), depth + 1 );

		}

	};

	const items = main.build.length ? main.build : [ ...main.objects.keys() ].map( id => ( { id, t: IDENT } ) );
	for ( const it of items ) emit( main, it.id, it.t, 0 );
	return { soup: sb.done(), unitScale: UNITS[ main.unit ] || 1e-3 };

}

// ---------------------------------------------------------------------------------------------------- units

/**
 * Guess the unit scale (file units to metres) from the robust size of the model: percentile extents of a sample,
 * so a stray far-away shell does not decide it. Default is millimetres.
 */
export function detectUnits( soup ) {

	const nTri = soup.length / 9;
	if ( ! nTri ) return 1e-3;
	const step = Math.max( 1, Math.floor( nTri / 20000 ) );
	const xs = [], ys = [], zs = [];
	for ( let t = 0; t < nTri; t += step ) {

		const o = t * 9;
		xs.push( soup[ o ] ); ys.push( soup[ o + 1 ] ); zs.push( soup[ o + 2 ] );

	}

	const ext = a => {

		a.sort( ( p, q ) => p - q );
		return a[ Math.floor( ( a.length - 1 ) * 0.98 ) ] - a[ Math.floor( ( a.length - 1 ) * 0.02 ) ];

	};

	const e = Math.max( ext( xs ), ext( ys ), ext( zs ) );
	if ( e <= 3.5 ) return 1; // 0.1 to 3.5 m rocket in metres
	if ( e < 60 ) return 0.0254; // 4 to 60 inch
	return 1e-3;

}

const extOf = name => ( name.match( /\.([^.]+)$/ ) || [ , '' ] )[ 1 ].toLowerCase();

/**
 * Parse one file ({ name, bytes: Uint8Array } or a File). Returns { soup in metres, unitScale, name, bytes }.
 */
export async function parseFile( file, { onProgress, units } = {} ) {

	const name = file.name;
	const bytes = file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array( await file.arrayBuffer() );
	const ext = extOf( name );
	let r;
	if ( ext === '3mf' || ( bytes[ 0 ] === 0x50 && bytes[ 1 ] === 0x4b ) ) r = await parse3mf( bytes );
	else if ( ext === 'obj' ) r = parseObj( bytes );
	else r = isBinaryStl( bytes ) ? await parseBinaryStl( bytes, onProgress ) : parseAsciiStl( bytes );
	const scale = units || r.unitScale || detectUnits( r.soup );
	if ( scale !== 1 ) {

		const s = r.soup;
		for ( let i = 0; i < s.length; i ++ ) s[ i ] *= scale;

	}

	return { soup: r.soup, unitScale: scale, name, bytes };

}

/** Concatenate several soups into one. */
export function mergeSoups( list ) {

	let n = 0;
	for ( const s of list ) n += s.length;
	const out = new Float32Array( n );
	let o = 0;
	for ( const s of list ) {

		out.set( s, o );
		o += s.length;

	}

	return out;

}

export async function sha256Hex( bytes ) {

	const d = new Uint8Array( await crypto.subtle.digest( 'SHA-256', bytes ) );
	return Array.from( d, b => b.toString( 16 ).padStart( 2, '0' ) ).join( '' );

}
