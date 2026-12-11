// Hangar tests, run in headless Chrome: node test/run.mjs hangar     ( screenshots: node test/hangar_shots.js )
// Query string: ?falcon=0 skips the 2.66 M triangle file, ?spp=N sets the Falcon 9 sample count ( default 128 ).
import { Hangar } from '../src/hangar/Hangar.js';
import { buildBVH, intersectScene, bruteBlas, rows3x4 } from '../src/hangar/bvh.js';
import { partBounds } from '../src/hangar/materials.js';

const checks = [];
window.__live = checks;
const shots = {};
window.__shots = shots;
const q = new URLSearchParams( location.search );
const check = ( name, pass, detail ) => { checks.push( { name, pass: !! pass, detail }, ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
const fmt = ( v, d = 4 ) => Number( v ).toPrecision( d );
const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
const I4 = () => new Float32Array( [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ] );

// ---------------------------------------------------------------- generated rocket

function lathe( profile, seg = 72 ) {

	// profile: [ [ y, r ], ... ] bottom to top; smooth normals from the profile tangent
	const pos = [], nor = [], idx = [];
	for ( let i = 0; i < profile.length; i ++ ) {

		const a = profile[ Math.max( 0, i - 1 ) ], b = profile[ Math.min( profile.length - 1, i + 1 ) ];
		const dy = b[ 0 ] - a[ 0 ], dr = b[ 1 ] - a[ 1 ];
		const l = Math.hypot( dy, dr ) || 1;
		const ny = - dr / l, nr = dy / l; // outward in ( y, r )
		for ( let j = 0; j <= seg; j ++ ) {

			const ph = j / seg * Math.PI * 2, c = Math.cos( ph ), s = Math.sin( ph );
			pos.push( profile[ i ][ 1 ] * c, profile[ i ][ 0 ], profile[ i ][ 1 ] * s );
			nor.push( nr * c, ny, nr * s );

		}

	}

	for ( let i = 0; i < profile.length - 1; i ++ ) for ( let j = 0; j < seg; j ++ ) {

		const a = i * ( seg + 1 ) + j, b = a + 1, c = a + seg + 1, d = c + 1;
		idx.push( a, c, b, b, c, d );

	}

	return { positions: new Float32Array( pos ), normals: new Float32Array( nor ), indices: new Uint32Array( idx ) };

}

function prism( poly, thick ) {

	// extrude a convex polygon in the xy plane by +-thick / 2 along z, flat normals
	const pos = [], nor = [], idx = [];
	const add = ( vs, n ) => { const b = pos.length / 3; for ( const v of vs ) { pos.push( ...v ); nor.push( ...n ); } for ( let k = 1; k < vs.length - 1; k ++ ) idx.push( b, b + k, b + k + 1 ); };
	const h = thick / 2;
	add( poly.map( ( p ) => [ p[ 0 ], p[ 1 ], h ] ), [ 0, 0, 1 ] );
	add( poly.map( ( p ) => [ p[ 0 ], p[ 1 ], - h ] ).reverse(), [ 0, 0, - 1 ] );
	for ( let i = 0; i < poly.length; i ++ ) {

		const a = poly[ i ], b = poly[ ( i + 1 ) % poly.length ];
		const e = [ b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ] ];
		const l = Math.hypot( ...e );
		add( [ [ a[ 0 ], a[ 1 ], - h ], [ b[ 0 ], b[ 1 ], - h ], [ b[ 0 ], b[ 1 ], h ], [ a[ 0 ], a[ 1 ], h ] ], [ e[ 1 ] / l, - e[ 0 ] / l, 0 ] );

	}

	return { positions: new Float32Array( pos ), normals: new Float32Array( nor ), indices: new Uint32Array( idx ) };

}

function mkPart( id, name, role, g, assembled = I4(), display = I4() ) {

	return { id, name, role, triCount: g.indices.length / 3, ...g, display, assembled, confidence: 1, volume: 0, area: 0, centroid: [ 0, 0, 0 ], symmetry: null, flight: { removed: false, hinge: null } };

}

function rotY( a, x = 0, y = 0, z = 0 ) {

	const c = Math.cos( a ), s = Math.sin( a );
	return new Float32Array( [ c, 0, - s, 0, 0, 1, 0, 0, s, 0, c, 0, x, y, z, 1 ] );

}

function smallRocket() {

	const R = 0.03;
	const body = lathe( [ [ 0, R ], [ 0.002, R ], [ 0.4, R ], [ 0.4, R * 0.999 ] ] );
	const nose = lathe( Array.from( { length: 24 }, ( _, i ) => { const t = i / 23; return [ 0.4 + 0.16 * t, R * Math.sqrt( Math.max( 0, 1 - t * t ) ) ]; } ) );
	const finPoly = [ [ R * 0.98, 0 ], [ R * 0.98, 0.11 ], [ R + 0.055, 0.04 ], [ R + 0.055, 0.0 ] ].map( ( p ) => [ p[ 0 ], p[ 1 ] ] );
	const fin = prism( finPoly, 0.003 );
	const parts = [ mkPart( 'body', 'Body tube', 'body', body, I4(), rotY( 0, 0, 0, 0 ) ), mkPart( 'nose', 'Nose cone', 'nose', nose ) ];
	for ( let k = 0; k < 3; k ++ ) {

		const p = mkPart( 'fin' + k, 'Fin ' + ( k + 1 ), 'fin', fin, rotY( k * 2 * Math.PI / 3 ), new Float32Array( [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.14 + k * 0.1, 0, 0.12, 1 ] ) );
		p.symmetry = { n: 3, index: k };
		parts.push( p );

	}

	return { fileHash: 'generated', fileName: 'generated.stl', unitScale: 1, parts, ignored: [], problems: [], fixes: [], spec: { length: 0.56, refRadius: R, print: { layerHeight: 0.0002 } } };

}

// engine bell, grid fin lattice, carbon leg, black interstage: the finished-mode material set
function materialsRocket() {

	const bell = lathe( Array.from( { length: 40 }, ( _, i ) => { const t = i / 39; return [ 0.1 * ( 1 - t ), 0.012 + 0.035 * Math.pow( t, 1.6 ) ]; } ).concat( Array.from( { length: 40 }, ( _, i ) => { const t = i / 39; return [ 0.1 * ( 1 - t ), 0.0125 + 0.0355 * Math.pow( t, 1.6 ) ]; } ).reverse() ), 96 );
	const rod = lathe( [ [ 0, 0.004 ], [ 0.002, 0.004 ], [ 0.17, 0.004 ], [ 0.17, 0.0039 ] ], 40 );
	const ring = lathe( [ [ 0, 0.03 ], [ 0.05, 0.03 ], [ 0.05, 0.0295 ] ], 96 );
	const tube = lathe( [ [ 0, 0.03 ], [ 0.2, 0.03 ], [ 0.2, 0.0295 ] ], 96 );
	const bars = [];
	for ( let i = 0; i < 5; i ++ ) { bars.push( prism( [ [ i * 0.012, 0 ], [ i * 0.012 + 0.003, 0 ], [ i * 0.012 + 0.003, 0.05 ], [ i * 0.012, 0.05 ] ], 0.02 ) ); bars.push( prism( [ [ 0, i * 0.012 ], [ 0.051, i * 0.012 ], [ 0.051, i * 0.012 + 0.003 ], [ 0, i * 0.012 + 0.003 ] ], 0.02 ) ); }
	let off = 0; const gp = [], gn = [], gi = [];
	for ( const b of bars ) { gp.push( ...b.positions ); gn.push( ...b.normals ); for ( const i of b.indices ) gi.push( i + off ); off += b.positions.length / 3; }
	const lattice = { positions: new Float32Array( gp ), normals: new Float32Array( gn ), indices: new Uint32Array( gi ) };
	const T = ( x, y, z ) => new Float32Array( [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1 ] );
	const parts = [
		mkPart( 'tube', 'Body', 'body', tube, T( 0, 0.1, 0 ) ), mkPart( 'inter', 'Interstage', 'coupler', ring, T( 0, 0.3, 0 ) ),
		mkPart( 'bell', 'Engine bell', 'engine', bell, T( 0.0, 0.0, 0 ) ), mkPart( 'grid', 'Grid fin', 'gridfin', lattice, T( 0.04, 0.2, 0.0 ) ),
		mkPart( 'leg', 'Leg', 'leg', rod, T( - 0.05, 0.1, 0.03 ) ),
	];
	return { fileHash: 'materials', fileName: 'materials.stl', unitScale: 1, parts, ignored: [], problems: [], fixes: [], spec: { length: 0.35, refRadius: 0.03, print: { layerHeight: 0.0002 } } };

}

// ---------------------------------------------------------------- STL

function parseSTL( buf ) {

	const dv = new DataView( buf );
	const n = dv.getUint32( 80, true );
	const pos = new Float32Array( n * 9 );
	let o = 84;
	for ( let t = 0; t < n; t ++, o += 50 ) for ( let k = 0; k < 9; k ++ ) pos[ t * 9 + k ] = dv.getFloat32( o + 12 + k * 4, true );
	return { n, pos };

}

// connected components over shared vertices ( open addressing hash on 0.01 unit quantised coordinates ), smooth normals with a crease angle
function segmentSTL( pos, n, { crease = 35 } = {} ) {

	const nv = n * 3;
	const bits = Math.ceil( Math.log2( nv * 2 ) );
	const mask = ( 1 << bits ) - 1;
	const table = new Int32Array( 1 << bits ).fill( - 1 );
	const uid = new Int32Array( nv );
	const parent = new Int32Array( n ); for ( let i = 0; i < n; i ++ ) parent[ i ] = i;
	const find = ( a ) => { while ( parent[ a ] !== a ) { parent[ a ] = parent[ parent[ a ] ]; a = parent[ a ]; } return a; };
	const union = ( a, b ) => { a = find( a ); b = find( b ); if ( a !== b ) parent[ a ] = b; };
	const vn = new Float32Array( nv * 3 );
	const fn = new Float32Array( n * 3 );
	for ( let t = 0; t < n; t ++ ) {

		const o = t * 9;
		const e1x = pos[ o + 3 ] - pos[ o ], e1y = pos[ o + 4 ] - pos[ o + 1 ], e1z = pos[ o + 5 ] - pos[ o + 2 ];
		const e2x = pos[ o + 6 ] - pos[ o ], e2y = pos[ o + 7 ] - pos[ o + 1 ], e2z = pos[ o + 8 ] - pos[ o + 2 ];
		const cx = e1y * e2z - e1z * e2y, cy = e1z * e2x - e1x * e2z, cz = e1x * e2y - e1y * e2x;
		const l = Math.hypot( cx, cy, cz ) || 1;
		fn[ t * 3 ] = cx / l; fn[ t * 3 + 1 ] = cy / l; fn[ t * 3 + 2 ] = cz / l;
		for ( let j = 0; j < 3; j ++ ) {

			const v = t * 3 + j, p = o + j * 3;
			const ix = Math.round( pos[ p ] * 100 ), iy = Math.round( pos[ p + 1 ] * 100 ), iz = Math.round( pos[ p + 2 ] * 100 );
			let h = ( Math.imul( ix, 73856093 ) ^ Math.imul( iy, 19349663 ) ^ Math.imul( iz, 83492791 ) ) & mask;
			let u = - 1;
			for ( ;; ) {

				const s = table[ h ];
				if ( s < 0 ) { table[ h ] = v; u = v; break; }
				const q = s * 3; // position index of vertex s
				if ( Math.round( pos[ q ] * 100 ) === ix && Math.round( pos[ q + 1 ] * 100 ) === iy && Math.round( pos[ q + 2 ] * 100 ) === iz ) { u = s; break; }
				h = ( h + 1 ) & mask;

			}

			uid[ v ] = u;
			if ( u !== v ) union( t, ( u / 3 ) | 0 );
			// area weighted ( the cross product length was divided out, weight by area again )
			vn[ u * 3 ] += cx; vn[ u * 3 + 1 ] += cy; vn[ u * 3 + 2 ] += cz;

		}

	}

	// components
	const comp = new Int32Array( n );
	const idOf = new Map();
	const counts = [];
	for ( let t = 0; t < n; t ++ ) {

		const r = find( t );
		let c = idOf.get( r );
		if ( c === undefined ) { c = counts.length; idOf.set( r, c ); counts.push( 0 ); }
		comp[ t ] = c; counts[ c ] ++;

	}

	const order = counts.map( ( c, i ) => i ).sort( ( a, b ) => counts[ b ] - counts[ a ] );
	const rank = new Int32Array( counts.length ); order.forEach( ( c, i ) => { rank[ c ] = i; } );
	const MAXP = 300;
	const outCount = Math.min( order.length, MAXP );
	const partOf = ( c ) => Math.min( rank[ c ], outCount - 1 );
	const tc = new Int32Array( outCount );
	for ( let t = 0; t < n; t ++ ) tc[ partOf( comp[ t ] ) ] ++;
	const S = 0.001; // mm to m
	const parts = [];
	for ( let k = 0; k < outCount; k ++ ) parts.push( { n: 0, positions: new Float32Array( tc[ k ] * 9 ), normals: new Float32Array( tc[ k ] * 9 ), indices: new Uint32Array( tc[ k ] * 3 ) } );
	const cosC = Math.cos( crease * Math.PI / 180 );
	for ( let t = 0; t < n; t ++ ) {

		const P = parts[ partOf( comp[ t ] ) ];
		const i = P.n ++;
		const fx = fn[ t * 3 ], fy = fn[ t * 3 + 1 ], fz = fn[ t * 3 + 2 ];
		for ( let j = 0; j < 3; j ++ ) {

			const o = i * 9 + j * 3;
			P.positions[ o ] = pos[ t * 9 + j * 3 ] * S; P.positions[ o + 1 ] = pos[ t * 9 + j * 3 + 1 ] * S; P.positions[ o + 2 ] = pos[ t * 9 + j * 3 + 2 ] * S;
			const u = uid[ t * 3 + j ] * 3;
			const l = Math.hypot( vn[ u ], vn[ u + 1 ], vn[ u + 2 ] ) || 1;
			const nx = vn[ u ] / l, ny = vn[ u + 1 ] / l, nz = vn[ u + 2 ] / l;
			if ( nx * fx + ny * fy + nz * fz > cosC ) { P.normals[ o ] = nx; P.normals[ o + 1 ] = ny; P.normals[ o + 2 ] = nz; } else { P.normals[ o ] = fx; P.normals[ o + 1 ] = fy; P.normals[ o + 2 ] = fz; }
			P.indices[ i * 3 + j ] = i * 3 + j;

		}

	}

	return { parts, componentCount: counts.length };

}

function falconModel( seg ) {

	const parts = seg.parts.map( ( g, i ) => {

		const b = partBounds( { positions: g.positions } );
		const e = [ b[ 3 ] - b[ 0 ], b[ 4 ] - b[ 1 ], b[ 5 ] - b[ 2 ] ].sort( ( a, c ) => c - a );
		// no semantic segmentation here: the biggest piece is the body, thin plates are fins, tiny parts are details
		let role = 'unknown';
		if ( i === 0 ) role = 'body'; else if ( e[ 2 ] < e[ 0 ] * 0.06 ) role = 'gridfin'; else if ( e[ 0 ] > 0.12 ) role = 'body'; else role = 'decor';
		const p = mkPart( 'p' + i, 'Piece ' + ( i + 1 ), role, g );
		return p;

	} );
	// the file carries two 12 m shells ( a sky dome and its twin ): treat anything over 3 m as an outlier the way the importer will
	const ignored = parts.filter( ( p ) => { const b = partBounds( p ); return Math.max( b[ 3 ] - b[ 0 ], b[ 4 ] - b[ 1 ], b[ 5 ] - b[ 2 ] ) > 3; } ).map( ( p ) => p.id );
	return { fileHash: 'falcon', fileName: 'falcon9_crew_dragon.stl', unitScale: 0.001, parts, ignored, problems: [], fixes: [], spec: { length: 0.5, refRadius: 0.05, print: { layerHeight: 0.0002 } } };

}

async function toPNG( shot ) {

	const c = new OffscreenCanvas( shot.width, shot.height );
	const ctx = c.getContext( '2d' );
	ctx.putImageData( new ImageData( shot.data, shot.width, shot.height ), 0, 0 );
	const blob = await c.convertToBlob( { type: 'image/png' } );
	const buf = new Uint8Array( await blob.arrayBuffer() );
	let s = '';
	for ( let i = 0; i < buf.length; i += 0x8000 ) s += String.fromCharCode( ...buf.subarray( i, i + 0x8000 ) );
	return 'data:image/png;base64,' + btoa( s );

}

function stats( px ) {

	// mean luminance, fraction of clipped white, fraction of pure black
	let sum = 0, white = 0, black = 0;
	const n = px.length / 4;
	for ( let i = 0; i < px.length; i += 4 ) { const l = 0.2126 * px[ i ] + 0.7152 * px[ i + 1 ] + 0.0722 * px[ i + 2 ]; sum += l; if ( l > 250 ) white ++; if ( l < 3 ) black ++; }
	return { mean: sum / n, white: white / n, black: black / n };

}

// ---------------------------------------------------------------- BVH checks

function rng( seed ) { let s = seed >>> 0; return () => { s = ( Math.imul( s, 1664525 ) + 1013904223 ) >>> 0; return s / 4294967296; }; }

function randomRays( n, centre, radius, seed = 7 ) {

	const r = rng( seed ), rays = new Float32Array( n * 8 );
	for ( let i = 0; i < n; i ++ ) {

		let ox, oy, oz;
		do { ox = r() * 2 - 1; oy = r() * 2 - 1; oz = r() * 2 - 1; } while ( ox * ox + oy * oy + oz * oz > 1 || ox * ox + oy * oy + oz * oz < 0.01 );
		const l = Math.hypot( ox, oy, oz );
		ox = centre[ 0 ] + ox / l * radius * 2.2; oy = centre[ 1 ] + oy / l * radius * 2.2; oz = centre[ 2 ] + oz / l * radius * 2.2;
		const tx = centre[ 0 ] + ( r() * 2 - 1 ) * radius * 0.6, ty = centre[ 1 ] + ( r() * 2 - 1 ) * radius * 0.6, tz = centre[ 2 ] + ( r() * 2 - 1 ) * radius * 0.6;
		let dx = tx - ox, dy = ty - oy, dz = tz - oz;
		const dl = Math.hypot( dx, dy, dz ); dx /= dl; dy /= dl; dz /= dl;
		rays.set( [ ox, oy, oz, 1e30, dx, dy, dz, 0 ], i * 8 );

	}

	return rays;

}

function bruteScene( hangar, ox, oy, oz, dx, dy, dz ) {

	let best = null;
	hangar._pickScene.instances.forEach( ( inst, slot ) => {

		const m = inst.w2o;
		const lx = m[ 0 ] * ox + m[ 1 ] * oy + m[ 2 ] * oz + m[ 3 ], ly = m[ 4 ] * ox + m[ 5 ] * oy + m[ 6 ] * oz + m[ 7 ], lz = m[ 8 ] * ox + m[ 9 ] * oy + m[ 10 ] * oz + m[ 11 ];
		const ldx = m[ 0 ] * dx + m[ 1 ] * dy + m[ 2 ] * dz, ldy = m[ 4 ] * dx + m[ 5 ] * dy + m[ 6 ] * dz, ldz = m[ 8 ] * dx + m[ 9 ] * dy + m[ 10 ] * dz;
		// reject on the part's own box only ( the triangles inside are still tested one by one )
		const bb = inst.blas.bounds;
		let t0 = 0, t1 = best ? best.t : Infinity;
		for ( let k = 0; k < 3; k ++ ) {

			const o = [ lx, ly, lz ][ k ], dd = [ ldx, ldy, ldz ][ k ];
			let a = ( bb[ k ] - o ) / dd, b = ( bb[ 3 + k ] - o ) / dd;
			if ( a > b ) { const t = a; a = b; b = t; }
			if ( a > t0 ) t0 = a; if ( b < t1 ) t1 = b;

		}

		if ( t0 > t1 ) return;
		const h = bruteBlas( inst.blas, lx, ly, lz, ldx, ldy, ldz, best ? best.t : Infinity );
		if ( h ) best = { t: h.t, slot };

	} );
	return best;

}

async function bvhChecks( hangar, label, count = 1500 ) {

	const rays = randomRays( count, hangar._sceneBounds.centre, hangar._sceneBounds.radius );
	let mism = 0, hits = 0, worst = 0, gpuMism = 0, gpuWorst = 0;
	const g = await hangar.tracer.queryRays( rays );
	for ( let i = 0; i < rays.length / 8; i ++ ) {

		const o = rays.subarray( i * 8, i * 8 + 8 );
		const a = intersectScene( hangar._pickScene, o[ 0 ], o[ 1 ], o[ 2 ], o[ 4 ], o[ 5 ], o[ 6 ] );
		const b = bruteScene( hangar, o[ 0 ], o[ 1 ], o[ 2 ], o[ 4 ], o[ 5 ], o[ 6 ] );
		if ( b ) hits ++;
		if ( !! a !== !! b || ( a && b && ( Math.abs( a.t - b.t ) > 1e-5 * Math.max( 1, b.t ) ) ) ) mism ++;
		else if ( a && b ) worst = Math.max( worst, Math.abs( a.t - b.t ) );
		const gt = g.f[ i * 4 ], gHit = g.u[ i * 4 + 3 ] === 1;
		if ( gHit !== !! b || ( gHit && b && Math.abs( gt - b.t ) > 2e-4 * Math.max( 1, b.t ) ) ) gpuMism ++;
		else if ( gHit && b ) gpuWorst = Math.max( gpuWorst, Math.abs( gt - b.t ) / Math.max( 1, b.t ) );

	}

	check( `${ label }: CPU BVH traversal equals brute force`, mism === 0 && hits > 100, `${ rays.length / 8 } rays, ${ hits } hits, ${ mism } mismatches, worst dt ${ fmt( worst ) }` );
	check( `${ label }: GPU traversal equals brute force`, gpuMism <= 2 && hits > 100, `${ gpuMism } mismatches of ${ rays.length / 8 }, worst relative dt ${ fmt( gpuWorst ) }` );

}

// ---------------------------------------------------------------- run

async function main() {

	const canvas = document.getElementById( 'c' );
	const hangar = new Hangar( canvas, { autoStart: false } );
	window.__hangar = hangar;
	await hangar.init();
	check( 'init: WebGPU device, HDRI loaded', hangar.hdri === 'studio_small_09_2k', hangar.hdri + ' ' + hangar.envInfo.width + 'x' + hangar.envInfo.height );
	check( 'canvas is 1920x1080', hangar.outW === 1920 && hangar.outH === 1080, hangar.outW + 'x' + hangar.outH );

	// ---- small generated rocket
	let converged = null;
	hangar.on( 'converged', ( n ) => { converged = n; } );
	const small = smallRocket();
	await hangar.setModel( small, { layout: 'assembled' } );
	check( 'small: model loads', hangar._active_n === 5, `${ hangar.stats.triangles } triangles, build ${ fmt( hangar.stats.buildMs ) } ms` );
	await bvhChecks( hangar, 'small' );

	// moved part: TLAS only rebuild, rays still match
	hangar.setPartTransform( 'fin1', new Float32Array( [ 0, 1, 0, 0, - 1, 0, 0, 0, 0, 0, 1, 0, 0.05, 0.2, 0.12, 1 ] ) );
	await bvhChecks( hangar, 'small moved part' );
	hangar.setPartTransform( 'fin1', null );
	hangar.setExplode( 0.6 );
	await bvhChecks( hangar, 'small exploded' );
	hangar.setExplode( 0 );
	hangar.isolate( 'nose' );
	check( 'isolate: one instance', hangar._active_n === 1 );
	hangar.isolate( null );
	check( 'flight layout drops removed parts', ( () => { const m = small.parts[ 2 ].flight; m.removed = true; hangar.setLayout( 'flight' ); const n = hangar._active_n; m.removed = false; hangar.setLayout( 'assembled' ); return n === 4; } )() );

	// ---- pick
	hangar.cam.yaw = 0.4; hangar.cam.pitch = 0.25;
	hangar.frameModel();
	hangar.cam.yaw = 0.4; hangar.cam.pitch = 0.25;
	const proj = ( id, local ) => {

		const p = small.parts.find( ( q ) => q.id === id );
		const w = [ p.assembled[ 0 ] * local[ 0 ] + p.assembled[ 4 ] * local[ 1 ] + p.assembled[ 8 ] * local[ 2 ] + p.assembled[ 12 ], p.assembled[ 1 ] * local[ 0 ] + p.assembled[ 5 ] * local[ 1 ] + p.assembled[ 9 ] * local[ 2 ] + p.assembled[ 13 ], p.assembled[ 2 ] * local[ 0 ] + p.assembled[ 6 ] * local[ 1 ] + p.assembled[ 10 ] * local[ 2 ] + p.assembled[ 14 ] ];
		const n = hangar.cam.project( w, 1920 / 1080 );
		return [ ( n[ 0 ] * 0.5 + 0.5 ) * 1920, ( 0.5 - n[ 1 ] * 0.5 ) * 1080 ];

	};

	// a point on the visible side of the body, one on the nose, one on a fin
	const bodyHit = ( () => { const b = hangar.cam.basis(); const t = [ 0, 0.2, 0 ]; return t; } )();
	const pBody = ( () => { const b = hangar.cam.basis(); const c = [ 0, 0.2, 0 ]; const p = hangar.cam.project( c, 1920 / 1080 ); return [ ( p[ 0 ] * 0.5 + 0.5 ) * 1920, ( 0.5 - p[ 1 ] * 0.5 ) * 1080 ]; } )();
	const pNose = ( () => { const p = hangar.cam.project( [ 0, 0.47, 0 ], 1920 / 1080 ); return [ ( p[ 0 ] * 0.5 + 0.5 ) * 1920, ( 0.5 - p[ 1 ] * 0.5 ) * 1080 ]; } )();
	const rect = canvas.getBoundingClientRect();
	const scaleX = rect.width / 1920, scaleY = rect.height / 1080;
	const got = { body: hangar.pick( pBody[ 0 ] * scaleX, pBody[ 1 ] * scaleY ), nose: hangar.pick( pNose[ 0 ] * scaleX, pNose[ 1 ] * scaleY ), sky: hangar.pick( 5, 5 ) };
	check( 'pick: body, nose, empty space', got.body === 'body' && got.nose === 'nose' && got.sky === null, JSON.stringify( got ) );
	// fin: find by scanning for the id along a horizontal line through the fin root
	let finId = null;
	for ( let y = 700; y < 1000 && ! finId; y += 6 ) for ( let x = 700; x < 1300 && ! finId; x += 6 ) { const id = hangar.pick( x * scaleX, y * scaleY ); if ( id && id.startsWith( 'fin' ) ) finId = id; }
	check( 'pick: finds a fin by scanning', !! finId, String( finId ) );

	// ---- converge without NaN, reference render
	hangar.setMode( 'finished' );
	hangar.setMarkers( { cg: 0.33, cp: 0.42 } );
	let t0 = performance.now();
	const smallSpp = Number( q.get( 'smallspp' ) ) || 256;
	await hangar.accumulate( smallSpp );
	const tSmall = performance.now() - t0;
	const acc = await hangar.tracer.readAccum();
	let nan = 0, sum = 0, maxv = 0;
	for ( let i = 0; i < acc.length; i += 4 ) { for ( let k = 0; k < 3; k ++ ) { const v = acc[ i + k ]; if ( ! Number.isFinite( v ) ) nan ++; else { sum += v; if ( v > maxv ) maxv = v; } } }
	check( 'small: 256 spp has no NaN / Inf', nan === 0 && sum > 0, `${ nan } bad values, mean ${ fmt( sum / ( acc.length * 0.75 ) ) }, max ${ fmt( maxv ) }, ${ fmt( tSmall / 1000 ) } s` );
	const sFin = await hangar.capture();
	shots.small_finished = await toPNG( sFin );
	const st = stats( sFin.data );
	check( 'small finished: image has tone range', st.mean > 40 && st.mean < 220 && st.black < 0.35, JSON.stringify( st ) );
	hangar.setMode( 'printed' );
	hangar.setMarkers( {} );
	await hangar.accumulate( smallSpp );
	shots.small_printed = await toPNG( await hangar.capture() );
	// layer lines up close ( 0.2 mm layers, 1.5 cm field of view )
	hangar.cam.target = [ 0, 0.25, 0.03 ]; hangar.cam.yaw = 0.0; hangar.cam.pitch = 0.0; hangar.cam.dist = 0.03; hangar.cam.dirty = true;
	hangar.setMarkers( {} );
	await hangar.accumulate( 128 );
	shots.small_printed_closeup = await toPNG( await hangar.capture() );
	hangar.setMode( 'finished' );
	await hangar.accumulate( 128 );
	shots.small_finished_closeup = await toPNG( await hangar.capture() );
	hangar.cam.yaw = 0.4; hangar.cam.pitch = 0.25; hangar.frameModel(); hangar.cam.yaw = 0.4; hangar.cam.pitch = 0.25; hangar.frameModel();
	hangar.setSection( true );
	hangar.setExplode( 0 );
	await hangar.accumulate( 64 );
	shots.small_section = await toPNG( await hangar.capture() );
	hangar.setSection( false );
	hangar.setExplode( 0.7 );
	hangar.highlight( [ 'fin0' ] );
	await hangar.accumulate( 64 );
	shots.small_explode_highlight = await toPNG( await hangar.capture() );
	hangar.highlight( [] );
	hangar.setExplode( 0 );

	// material set
	{

		const m = materialsRocket();
		await hangar.setModel( m, { layout: 'assembled' } );
		hangar.cam.yaw = 0.5; hangar.cam.pitch = 0.15; hangar.frameModel(); hangar.cam.yaw = 0.5; hangar.cam.pitch = 0.15; hangar.frameModel();
		hangar.setMode( 'finished' );
		await hangar.accumulate( 192 );
		shots.materials_finished = await toPNG( await hangar.capture() );
		hangar.cam.target = [ 0, 0.05, 0 ]; hangar.cam.dist = 0.22; hangar.cam.dirty = true;
		await hangar.accumulate( 192 );
		shots.materials_engine = await toPNG( await hangar.capture() );
		hangar.cam.target = [ - 0.05, 0.18, 0.03 ]; hangar.cam.dist = 0.04; hangar.cam.dirty = true;
		await hangar.accumulate( 192 );
		shots.materials_carbon = await toPNG( await hangar.capture() );
		await hangar.setModel( small, { layout: 'assembled' } );

	}

	// 'converged' event
	{

		const hs = new Hangar( canvas, { autoStart: false, targetSpp: 8 } );
		hs.tracer = hangar.tracer;
		hs.context = hangar.context; hs.format = hangar.format; hs.envInfo = hangar.envInfo;
		hs.outW = hangar.outW; hs.outH = hangar.outH;
		hs._sceneBounds = hangar._sceneBounds; hs._groundY = hangar._groundY; hs._parts = hangar._parts; hs.model = hangar.model;
		let ev = null; hs.on( 'converged', ( n ) => { ev = n; } );
		hangar.tracer.resetAccumulation();
		await hs.step( { frames: 1, spp: 8 } );
		check( "emits 'converged' with the spp count", ev === 8, String( ev ) );

	}

	// ---- Falcon 9
	if ( q.get( 'falcon' ) !== '0' ) await falcon( hangar );

	window.__result = { checks };

}

async function falcon( hangar ) {

	const tf = performance.now();
	const res = await fetch( '/samples/falcon9_crew_dragon.stl' );
	const buf = await res.arrayBuffer();
	const tFetch = performance.now() - tf;
	let t0 = performance.now();
	const { n, pos } = parseSTL( buf );
	const tParse = performance.now() - t0;
	t0 = performance.now();
	const seg = segmentSTL( pos, n );
	const tSeg = performance.now() - t0;
	check( 'falcon: STL parsed', n === 2655826, `${ n } triangles, ${ seg.componentCount } connected pieces ( ${ seg.parts.length } parts, biggest ${ seg.parts[ 0 ].indices.length / 3 } ), fetch ${ fmt( tFetch, 3 ) } ms, parse ${ fmt( tParse, 3 ) } ms, segment ${ fmt( tSeg, 3 ) } ms`, );
	const model = falconModel( seg );
	console.log( 'falcon largest extents: ' + model.parts.map( ( p ) => { const b = partBounds( p ); return { id: p.id, n: p.triCount, e: Math.max( b[ 3 ] - b[ 0 ], b[ 4 ] - b[ 1 ], b[ 5 ] - b[ 2 ] ), b }; } ).sort( ( a, c ) => c.e - a.e ).slice( 0, 8 ).map( ( o ) => `${ o.id }[${ o.n }] ${ fmt( o.e * 1000, 5 ) }mm ${ o.b.map( ( v ) => ( v * 1000 ).toFixed( 0 ) ).join( ',' ) }` ).join( ' | ' ) );
	console.log( 'falcon parts: ' + model.parts.slice( 0, 14 ).map( ( p ) => { const b = partBounds( p ); return `${ p.id }[${ p.triCount }] ${ p.role } x ${ fmt( b[ 0 ] * 1000, 4 ) }..${ fmt( b[ 3 ] * 1000, 4 ) } y ${ fmt( b[ 1 ] * 1000, 4 ) }..${ fmt( b[ 4 ] * 1000, 4 ) } z ${ fmt( b[ 2 ] * 1000, 4 ) }..${ fmt( b[ 5 ] * 1000, 4 ) }`; } ).join( ' | ' ) );
	t0 = performance.now();
	await hangar.setModel( model, { layout: 'display' } );
	const tLoad = performance.now() - t0;
	const mb = ( v ) => fmt( v / 1048576, 4 );
	console.log( `falcon bvh: wall ${ fmt( hangar.stats.buildMs, 4 ) } ms, sum of worker times ${ fmt( hangar.blas.stats.totalMs, 4 ) } ms, load ${ fmt( tLoad, 4 ) } ms, nodes ${ mb( hangar.tracer.stats.nodeBytes ) } MB, tris ${ mb( hangar.tracer.stats.triBytes ) } MB, render targets ${ mb( hangar.tracer.stats.targetBytes ) } MB` );
	const keepTris = model.parts.filter( ( p ) => ! model.ignored.includes( p.id ) ).reduce( ( a, p ) => a + p.triCount, 0 );
	check( 'falcon: BVH over all visible triangles', hangar.stats.triangles === keepTris && keepTris > 2.6e6, `${ hangar.stats.triangles } of ${ n } triangles ( ${ model.ignored.length } outlier shells left out ) in ${ hangar.blas.stats.builds } BLAS, wall ${ fmt( hangar.stats.buildMs, 4 ) } ms, GPU ${ mb( hangar.stats.gpuBytes ) } MB ( BVH ${ mb( hangar.tracer.stats.bufferBytes ) } MB )` );
	await bvhChecks( hangar, 'falcon', 4000 );

	// overview of the whole file layout
	for ( const [ name, yaw, pitch ] of [ [ 'falcon_overview_front', 0, 0.0 ], [ 'falcon_overview_top', 0, 1.45 ], [ 'falcon_overview_side', 1.5708, 0.0 ] ] ) {

		hangar.cam.yaw = yaw; hangar.cam.pitch = pitch; hangar.frameModel();
		hangar.cam.yaw = yaw; hangar.cam.pitch = pitch; hangar.frameModel();
		await hangar.accumulate( 24 );
		shots[ name ] = await toPNG( await hangar.capture() );

	}

	console.log( 'falcon scene bounds ' + JSON.stringify( hangar._sceneBounds.min.map( ( v ) => +( v * 1000 ).toFixed( 1 ) ) ) + ' .. ' + JSON.stringify( hangar._sceneBounds.max.map( ( v ) => +( v * 1000 ).toFixed( 1 ) ) ) + ' mm' );
	hangar.cam.yaw = 0.9; hangar.cam.pitch = 0.22; hangar.frameModel(); hangar.cam.yaw = 0.9; hangar.cam.pitch = 0.22; hangar.frameModel();
	hangar.start();
	const t1 = performance.now();
	let frames = 0;
	hangar.on( 'frame', ( f ) => { if ( f.moving ) frames ++; } );
	while ( performance.now() - t1 < 4000 ) { hangar.cam.orbit( 0.02, 0 ); await new Promise( requestAnimationFrame ); }
	const motionMs = hangar.stats.motionMs, scale = hangar._scale;
	hangar.stop();
	// the same work at a fixed internal size: 1080p full resolution and the scaled size the loop settled on
	hangar.cam.orbit( 0.001, 0 ); // distinct camera, no reuse
	let full = 0, scaled = 0;
	await hangar.step( { frames: 2, spp: 1, motion: true, scale: 1 } );
	full = await hangar.step( { frames: 4, spp: 1, motion: true, scale: 1 } );
	scaled = await hangar.step( { frames: 4, spp: 1, motion: true, scale } );
	console.log( `falcon motion: loop ${ frames } motion frames, ema ${ fmt( motionMs ) } ms at scale ${ fmt( scale ) }; fixed 1080p 1 spp ${ fmt( full ) } ms; scaled ${ fmt( scaled ) } ms` );
	check( 'falcon: motion frames under 33 ms at 1080p output', motionMs < 33 && frames > 10, `${ frames } frames, ${ fmt( motionMs ) } ms each at internal scale ${ fmt( scale ) } ( full resolution 1 spp: ${ fmt( full ) } ms )` );

	// accumulation
	const sppT = Number( q.get( 'spp' ) ) || 128;
	hangar.cam.orbit( 0, 0 );
	t0 = performance.now();
	await hangar.accumulate( sppT );
	const tAcc = performance.now() - t0;
	const perSpp = tAcc / sppT;
	console.log( `falcon accumulate: ${ sppT } spp in ${ fmt( tAcc / 1000 ) } s, ${ fmt( perSpp ) } ms per spp, 1024 spp would take ${ fmt( perSpp * 1024 / 1000 ) } s` );
	const acc = await hangar.tracer.readAccum();
	let nan = 0, mean = 0;
	for ( let i = 0; i < acc.length; i += 4 ) for ( let k = 0; k < 3; k ++ ) { const v = acc[ i + k ]; if ( ! Number.isFinite( v ) ) nan ++; else mean += v; }
	check( 'falcon: accumulates without NaN', nan === 0 && mean > 0, `${ sppT } spp, ${ nan } bad values, ${ fmt( perSpp ) } ms per spp` );
	const shot = await hangar.capture();
	shots.falcon_finished = await toPNG( shot );
	const st = stats( shot.data );
	check( 'falcon finished: image has tone range', st.mean > 30 && st.mean < 230 && st.black < 0.4, JSON.stringify( st ) );
	hangar.setMode( 'printed' );
	await hangar.accumulate( Math.min( sppT, 96 ) );
	shots.falcon_printed = await toPNG( await hangar.capture() );
	hangar.setMode( 'finished' );

	// pick on the real model: the pixel under the screen centre of the render must return a part
	// the CPU pick against the part id the GPU wrote for the same pixel
	await hangar.step( { frames: 1, spp: 1, reset: true } );
	const gid = await hangar.readIds();
	const rect = hangar.canvas.getBoundingClientRect();
	const ids = new Set();
	let agree = 0, total = 0, hitsN = 0;
	for ( let y = 60; y < 1040; y += 20 ) for ( let x = 60; x < 1860; x += 20 ) {

		const cpu = hangar.pick( ( x + 0.5 ) * rect.width / 1920, ( y + 0.5 ) * rect.height / 1080 );
		const gpu = gid.at( x, y );
		total ++;
		if ( cpu === gpu ) agree ++;
		if ( cpu ) { ids.add( cpu ); hitsN ++; }

	}

	console.log( `falcon pick: ${ ids.size } distinct parts, ${ hitsN } hits of ${ total } samples, ${ agree } agree with the GPU id buffer` );
	check( 'falcon: pick sees several parts', ids.size >= 5, String( ids.size ) );
	check( 'falcon: CPU pick agrees with the GPU id buffer', agree / total > 0.97, `${ agree } / ${ total }` );

	// explode on the huge model: TLAS only
	t0 = performance.now();
	hangar.setExplode( 0.5 );
	const tExplode = performance.now() - t0;
	check( 'falcon: explode rebuilds only the TLAS', tExplode < 100, `${ fmt( tExplode ) } ms` );
	hangar.setExplode( 0 );

}

// ?tune=1: contact sheets of lighting settings on the generated rocket ( not part of the checks )
async function tune() {

	const hangar = new Hangar( document.getElementById( 'c' ), { autoStart: false } );
	await hangar.init();
	await hangar.setModel( smallRocket(), { layout: 'assembled' } );
	const rots = ( q.get( 'rots' ) || '0,1.5708,3.1416,4.7124' ).split( ',' ).map( Number );
	for ( const r of rots ) {

		hangar.cam.yaw = 0.7; hangar.cam.pitch = 0.2; hangar.frameModel(); hangar.cam.yaw = 0.7; hangar.cam.pitch = 0.2; hangar.frameModel();
		hangar.setEnvironmentRotation( r );
		for ( const [ k, v ] of new URLSearchParams( q.get( 'grade' ) || '' ) ) { if ( k in hangar.studio ) hangar.studio[ k ] = Number( v ); else hangar.grade[ k ] = Number( v ); }
		hangar.setEnvironmentRotation( r );
		await hangar.accumulate( Number( q.get( 'spp' ) ) || 96 );
		shots[ 'tune_rot' + r.toFixed( 2 ) ] = await toPNG( await hangar.capture() );

	}

	window.__result = { checks: [ { name: 'tune', pass: true } ] };

}

( q.get( 'tune' ) ? tune() : main() ).catch( ( e ) => { console.error( e ); window.__result = { checks, error: String( e && e.stack || e ) }; } );
