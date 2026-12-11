import { Mesh, Group, Matrix4, Vector3, Quaternion, Euler } from '../engine/index.js';
import { BufferGeometry, BufferAttribute, Float32BufferAttribute, BoxGeometry, CircleGeometry, TorusGeometry } from '../engine/geometry/index.js';
import { standard } from './materials/Materials.js';
import { Material } from '../engine/render/Material.js';
import { Texture } from '../engine/gpu/Texture.js';
import { generateMipmaps } from '../engine/gpu/Mipmaps.js';
import { ShaderModule } from '../engine/gpu/Shader.js';
import { mulberry32 } from './util/Noise.js';
import { segRadius } from '../physics/aero.js';

// Crash breakup on screen. The physics (src/physics/breakup.js) says which joints broke and where every piece goes;
// this file draws it with the rocket's own part meshes.
//   - A part that stays in one piece is posed through RocketActor.setPartPose.
//   - A part that splits (a tube cracked at its weak layer, a fin snapped at the root) is cut into one mesh per piece.
//     Cracks follow the print layers: the crack height steps in whole layer heights around the circumference, and the
//     cut faces are capped with the wall ring (tubes) or the section of the fin (fins).
//   - Debris shards from the crack zones and dirt thrown out of the soil are small ballistic bodies; the smoke system
//     supplies the dust.
// Nothing here decides what breaks.

const _s = new Vector3();
const ZERO_MAT = [ 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1 ];
const _m = new Matrix4(), _p = new Vector3(), _q = new Quaternion(), _one = new Vector3( 1, 1, 1 ), _g = new Matrix4(), _gi = new Matrix4(), _fm = new Matrix4();

const vkey = ( x, y, z ) => Math.round( x * 2e6 ) + ',' + Math.round( y * 2e6 ) + ',' + Math.round( z * 2e6 );


// ---------------------------------------------------------------------------------------------- soil textures and materials

// ambientCG Ground048 (CC0, https://ambientcg.com/a/Ground048): albedo, normal and roughness, shipped in public/field/crash/
async function loadImage( url ) {

	const r = await fetch( url );
	if ( ! r.ok ) throw new Error( `${ url }: ${ r.status }` );
	const bmp = await createImageBitmap( await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' } );
	const c = new OffscreenCanvas( bmp.width, bmp.height );
	const g = c.getContext( '2d', { willReadFrequently: true } );
	g.drawImage( bmp, 0, 0 );
	const d = g.getImageData( 0, 0, bmp.width, bmp.height ).data;
	const t = new Texture( { label: url, width: bmp.width, height: bmp.height, format: 'rgba8unorm', mips: true, usage: [ 'sample', 'copyDst' ], sampler: 'aniso4Repeat', data: new Uint8Array( d.buffer, d.byteOffset, d.byteLength ) } );
	t.getGPU();
	generateMipmaps( t );
	return t;

}

const CRASH_NOISE = new ShaderModule( { name: 'crashNoise', code: /* wgsl */`
fn crH( p: vec2f ) -> f32 { return fract( sin( dot( p, vec2f( 127.1, 311.7 ) ) ) * 43758.5453 ); }
fn crN( p: vec2f ) -> f32 {
	let i = floor( p ); let f = fract( p ); let u = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( crH( i ), crH( i + vec2f( 1.0, 0.0 ) ), u.x ), mix( crH( i + vec2f( 0.0, 1.0 ) ), crH( i + vec2f( 1.0, 1.0 ) ), u.x ), u.y );
}
fn crF( p: vec2f ) -> f32 { return crN( p ) * 0.55 + crN( p * 2.3 + 7.0 ) * 0.3 + crN( p * 5.1 + 13.0 ) * 0.15; }
` } );

function soilMaterials( tex ) {

	const textures = { crSoilA: tex[ 0 ], crSoilN: tex[ 1 ], crSoilR: tex[ 2 ] };
	const sodTextures = { ...textures, crGrass: tex[ 3 ] };
	// the divot floor and torn apron. Vertex colour: r = distance in from the rim (0 at the rim to 1 at 8 cm), g = moisture
	// (1 in the middle: dark, wet, smooth; 0 at the apron: dry, pale, rough). The rim is feathered into the grass with noise.
	const soil = new Material( {
		name: 'crash-soil', modules: [ CRASH_NOISE ], textures, vertexColors: true, transparent: true, depthWrite: false, roughness: 1, metalness: 0,
		surface: /* wgsl */`
	let uv = in.P.xz * 2.0; // world-space planar mapping: no pinch at the centre of the polar mesh
	let a = pow( textureSample( crSoilA, smpAniso4Repeat, uv ).rgb, vec3f( 2.2 ) );
	let nm = textureSample( crSoilN, smpAniso4Repeat, uv ).xyz * 2.0 - 1.0;
	let rg = textureSample( crSoilR, smpAniso4Repeat, uv ).r;
	let w = in.color.r; let wet = in.color.g;
	let xz = in.P.xz;
	let fr = crF( xz * 26.0 );
	s.alpha = smoothstep( 0.0, 0.55, w + ( fr - 0.5 ) * 0.9 );
	let turf = vec3f( 0.085, 0.1, 0.03 ) * ( 0.6 + 0.8 * crF( xz * 60.0 ) );
	let dry = mix( a * 0.8, turf, 0.45 * ( 1.0 - wet ) * smoothstep( 0.2, 0.8, crF( xz * 9.0 ) ) );
	s.albedo = mix( dry, a * 0.32, wet );
	s.roughness = mix( 0.95, 0.6, wet ) * ( 0.75 + 0.35 * rg );
	let Ng = normalize( in.N );
	s.normal = normalize( Ng + ( vec3f( 1.0, 0.0, 0.0 ) * nm.x + vec3f( 0.0, 0.0, 1.0 ) * nm.y ) * 1.1 );
`,
	} );
	// a slab of torn turf: the field's grass colour on the upward faces, pale roots and soil underneath, matte
	const sod = new Material( {
		name: 'crash-sod', modules: [ CRASH_NOISE ], textures: sodTextures, vertexColors: true, roughness: 0.9, metalness: 0,
		surface: /* wgsl */`
	let P = in.P;
	let a = pow( textureSample( crSoilA, smpAniso4Repeat, P.xz * 4.0 ).rgb, vec3f( 2.2 ) );
	// the slab's own top (vertex colour r, 1 on the turf face, 0 underneath), so a flipped scrap shows its soil and roots
	let top = smoothstep( 0.55, 0.95, in.color.r );
	// the meadow's own grass albedo (ground/grass_color.jpg) in world space at the terrain shader's two scales (Terrain.js gA, gB)
	let gA = pow( textureSample( crGrass, smpAniso4Repeat, P.xz / 1.7 ).rgb, vec3f( 2.2 ) );
	let gB = pow( textureSample( crGrass, smpAniso4Repeat, P.xz / 0.43 + vec2f( 0.3 ) ).rgb, vec3f( 2.2 ) );
	let blade = crN( vec2f( P.x * 140.0 + P.y * 40.0, P.z * 30.0 ) );
	let grass = mix( gA, gB, 0.6 ) * 0.85 * ( 0.85 + 0.3 * blade );
	let roots = mix( a * 0.5, vec3f( 0.3, 0.26, 0.18 ), smoothstep( 0.55, 0.9, crN( P.xz * 160.0 + P.y * 90.0 ) ) );
	s.albedo = mix( roots, grass, top );
	s.roughness = 0.9;
`,
	} );
	return { soil, sod };

}

// ---------------------------------------------------------------------------------------------- mesh cutting

class Soup {

	// triangles of welded vertex objects {x,y,z,nx,ny,nz,k}
	constructor() { this.tris = []; this.cache = new Map(); }

	vert( x, y, z, nx, ny, nz ) {

		const k = vkey( x, y, z );
		let v = this.cache.get( k );
		if ( ! v ) { v = { x, y, z, nx, ny, nz, k }; this.cache.set( k, v ); }
		return v;

	}

}

// Split every edge that the predicate marks, conformingly (neighbours share the same midpoint), until none is marked.
// mark( a, b ) -> null | t in (0,1) where to split. Triangles use the three templates for one, two or three split edges.
function refine( tris, mark, maxRounds, vertex ) {

	let cur = tris;
	for ( let round = 0; round < maxRounds; round ++ ) {

		const mids = new Map();
		let any = false;
		const midOf = ( a, b ) => {

			const key = a.k < b.k ? a.k + '|' + b.k : b.k + '|' + a.k;
			if ( mids.has( key ) ) return mids.get( key );
			const t = a.k < b.k ? mark( a, b ) : ( mark( b, a ) === null ? null : 1 - mark( b, a ) );
			let m = null;
			if ( t !== null ) {

				const A = a.k < b.k ? a : b, B = a.k < b.k ? b : a, tt = a.k < b.k ? t : 1 - t;
				const nx = A.nx + ( B.nx - A.nx ) * tt, ny = A.ny + ( B.ny - A.ny ) * tt, nz = A.nz + ( B.nz - A.nz ) * tt, nl = Math.hypot( nx, ny, nz ) || 1;
				m = vertex( A.x + ( B.x - A.x ) * tt, A.y + ( B.y - A.y ) * tt, A.z + ( B.z - A.z ) * tt, nx / nl, ny / nl, nz / nl );

			}

			mids.set( key, m );
			return m;

		};

		const out = [];
		for ( const t of cur ) {

			const m01 = midOf( t[ 0 ], t[ 1 ] ), m12 = midOf( t[ 1 ], t[ 2 ] ), m20 = midOf( t[ 2 ], t[ 0 ] );
			const n = ( m01 ? 1 : 0 ) + ( m12 ? 1 : 0 ) + ( m20 ? 1 : 0 );
			if ( n === 0 ) { out.push( t ); continue; }
			any = true;
			let a = t[ 0 ], b = t[ 1 ], c = t[ 2 ], ab = m01, bc = m12, ca = m20;
			// rotate so the split edges are ab (and bc)
			if ( n === 1 ) {

				if ( bc ) { [ a, b, c, ab, bc, ca ] = [ b, c, a, bc, ca, ab ]; } else if ( ca ) { [ a, b, c, ab, bc, ca ] = [ c, a, b, ca, ab, bc ]; }
				out.push( [ a, ab, c ], [ ab, b, c ] );

			} else if ( n === 2 ) {

				if ( ! ab ) { [ a, b, c, ab, bc, ca ] = [ b, c, a, bc, ca, ab ]; } else if ( ! bc ) { [ a, b, c, ab, bc, ca ] = [ c, a, b, ca, ab, bc ]; }
				// now ab and bc are split
				out.push( [ ab, b, bc ], [ a, ab, bc ], [ a, bc, c ] );

			} else out.push( [ a, ab, ca ], [ ab, b, bc ], [ ca, bc, c ], [ ab, bc, ca ] );

		}

		cur = out;
		if ( ! any ) break;

	}

	return cur;

}

function loopsOf( edges ) {

	// edges: array of [a, b] vertex objects, directed along the triangle winding
	const next = new Map();
	for ( const e of edges ) { const l = next.get( e[ 0 ].k ); if ( l ) l.push( e ); else next.set( e[ 0 ].k, [ e ] ); }
	const used = new Set(), loops = [];
	for ( const e0 of edges ) {

		if ( used.has( e0 ) ) continue;
		const loop = [ e0[ 0 ] ];
		let e = e0;
		let guard = 0;
		while ( e && guard ++ < 100000 ) {

			used.add( e );
			const c = next.get( e[ 1 ].k );
			if ( e[ 1 ].k === e0[ 0 ].k ) break;
			loop.push( e[ 1 ] );
			e = c ? c.find( ( x ) => ! used.has( x ) ) : null;

		}

		if ( loop.length >= 3 ) loops.push( loop );

	}

	return loops;

}

export class Breakup {

	constructor( field ) {

		this.field = field;
		this.group = new Group();
		this.group.name = 'Breakup';
		field.scene.add( this.group );
		this.active = false;
		this.pieces = [];
		this.shards = [];
		this.clods = [];
		this.res = null;
		this.t = 0;
		this.started = false;

	}

	clear() {

		this._reset();
		this._unwarm();

	}

	_reset() {

		const A = this.field.rocket;
		for ( const p of this.pieces ) {

			if ( p.part ) A.setPartPose( p.partId, null );
			if ( p.mesh ) { this.group.remove( p.mesh ); p.mesh.geometry.dispose(); }
			for ( const x of p.extras || [] ) { this.group.remove( x ); x.geometry.dispose(); }

		}

		for ( const id of this.hidden || [] ) A.setPartPose( id, null );
		for ( const e of A.parts.values() ) if ( e.mesh.material !== e.mat ) e.mesh.material = e.mat;
		for ( const m of this.crater || [] ) { this.group.remove( m ); if ( m.geometry && m.geometry !== this.boxGeo && ! ( this.lumpGeos && this.lumpGeos.includes( m.geometry ) ) && ! ( this.slabGeos && this.slabGeos.includes( m.geometry ) ) ) m.geometry.dispose(); }
		this.crater = [];
		const gm = this._grassMat();
		if ( gm ) { gm.uniforms.clearDisc.value.set( 0, 0, 0, 0 ); gm.uniforms.flatDisc.value.set( 0, 0, 0, 0 ); }
		this.centroid = null; this.nearC = null;
		if ( this.chaseScale ) { this.field.cameras.chase.dist = this.chaseScale; this.chaseScale = 0; }
		for ( const s of this.shards ) this.group.remove( s.mesh );
		for ( const c of this.clods ) this.group.remove( c.mesh );
		this.pieces = []; this.shards = []; this.clods = []; this.hidden = []; this.puffs = [];
		this.poolUsed = 0;
		this.active = false; this.started = false; this.res = null; this.t = 0;
		this.group.visible = true;

	}

	// ------------------------------------------------------------------------------------------ materials

	// Printed mode draws layer lines from one axis and origin held in the material, so every piece needs its own material
	// to keep its lines on its own frame. A material compiles its pipeline in the background, so the pool is made (and drawn
	// once, at zero size) while the rocket is still flying; the pieces take them at impact without a pop.
	warm( res ) {

		const A = this.field.rocket;
		this.warmed = res;
		const g = new BufferGeometry();
		g.setAttribute( 'position', new Float32BufferAttribute( new Float32Array( [ 0, 0, 0, 1, 0, 0, 0, 1, 0 ] ), 3 ) );
		g.setAttribute( 'normal', new Float32BufferAttribute( new Float32Array( [ 0, 0, 1, 0, 0, 1, 0, 0, 1 ] ), 3 ) );
		g.setIndex( new BufferAttribute( new Uint32Array( [ 0, 1, 2 ] ), 1 ) );
		g.computeBoundingSphere();
		// the scene's own materials for the crash (stress-whitened plastic, soil, sod, shards, the divot): each compiles on its first draw
		this.mats = this.mats || {
			white: standard( { color: 0xf6f3ec, roughness: 0.92, metalness: 0 } ),
			shard: standard( { color: 0xe9e6dc, roughness: 0.6, metalness: 0 } ),
			dirt: standard( { color: 0x2c2016, roughness: 0.95, metalness: 0 } ),
			sod: standard( { color: 0x2a3417, roughness: 1, metalness: 0 } ),
			fracture: standard( { color: 0xd9d5c9, roughness: 0.9, metalness: 0 } ),
		};
		this.warmMeshes = this.warmMeshes || Object.values( this.mats ).map( ( m ) => {

			const mesh = new Mesh( g, m );
			mesh.matrixAutoUpdate = false; mesh.frustumCulled = false; mesh.matrix.makeScale( 0, 0, 0 ); mesh.matrixWorldNeedsUpdate = true;
			this.group.add( mesh );
			return mesh;

		} );
		if ( ! this.soilReady ) {

			const base = ( ( import.meta.env && import.meta.env.BASE_URL ) || '/' ) + 'field/crash/';
			this.soilReady = Promise.all( [ 'soil_albedo', 'soil_normal', 'soil_rough' ].map( ( n ) => loadImage( base + n + '.jpg' ) ).concat( [ loadImage( base + '../ground/grass_color.jpg' ) ] ) ).then( async ( tex ) => {

				this.soilMats = soilMaterials( tex );
				for ( const c of this.clods || [] ) if ( c.kind === 'sod' ) c.mesh.material = this.soilMats.sod;
				// compile both pipelines now, drawn once at zero size with the divot's vertex layout (position, normal, uv, colour)
				const wg = new BufferGeometry();
				wg.setAttribute( 'position', new Float32BufferAttribute( new Float32Array( [ 0, 0, 0, 1, 0, 0, 0, 1, 0 ] ), 3 ) );
				wg.setAttribute( 'normal', new Float32BufferAttribute( new Float32Array( [ 0, 0, 1, 0, 0, 1, 0, 0, 1 ] ), 3 ) );
				wg.setAttribute( 'uv', new Float32BufferAttribute( new Float32Array( [ 0, 0, 1, 0, 0, 1 ] ), 2 ) );
				wg.setAttribute( 'color', new Float32BufferAttribute( new Float32Array( [ 1, 1, 1, 1, 1, 1, 1, 1, 1 ] ), 3 ) );
				wg.setIndex( new BufferAttribute( new Uint32Array( [ 0, 1, 2 ] ), 1 ) );
				wg.computeBoundingSphere();
				for ( const m of [ this.soilMats.soil, this.soilMats.sod ] ) {

					const mesh = new Mesh( wg, m );
					mesh.matrixAutoUpdate = false; mesh.frustumCulled = false; mesh.matrix.makeScale( 0, 0, 0 ); mesh.matrixWorldNeedsUpdate = true;
					this.group.add( mesh );
					( this.warmMeshes || ( this.warmMeshes = [] ) ).push( mesh );

				}

			} ).catch( ( e ) => console.warn( 'crash soil textures: ' + e.message ) );

		}

		if ( A.mode !== 'printed' ) return;
		this.pool = [];
		const n = Math.min( 14, res.bodies.length + 2 );
		for ( let i = 0; i < n; i ++ ) {

			const axis = new Vector3( 0, 1, 0 ), origin = new Vector3();
			const mat = A._material( 'body', axis, origin );
			const mesh = new Mesh( g, mat );
			mesh.matrixAutoUpdate = false; mesh.frustumCulled = false; mesh.matrix.makeScale( 0, 0, 0 ); mesh.matrixWorldNeedsUpdate = true;
			this.group.add( mesh );
			this.pool.push( { mat, axis, origin, mesh } );

		}

	}

	_unwarm() {

		for ( const p of this.pool || [] ) this.group.remove( p.mesh );
		for ( const m of this.warmMeshes || [] ) this.group.remove( m );
		this.warmMeshes = null;
		this.pool = null; this.warmed = null;

	}

	// the material a piece draws with: its own (printed) or the part's (finished)
	_matFor( entry ) {

		const A = this.field.rocket;
		if ( A.mode !== 'printed' || ! this.pool ) return { mat: entry.mat };
		const slot = this.pool[ this.poolUsed ++ ] || this.pool[ this.pool.length - 1 ];
		return { mat: slot.mat, slot };

	}

	// ------------------------------------------------------------------------------------------ build

	// result: FlightResult.breakup; groundY: terrain height at the contact point
	build( res, model, groundY ) {

		this._reset();
		this.res = res;
		this.model = model;
		this.groundY = groundY;
		this.hidden = [];
		const spec = model.spec, lh = res.layout.lh || spec.print.layerHeight || 2e-4;
		const rAt = ( y ) => {

			const L = spec.length, s = Math.min( L, Math.max( 0, L - y ) );
			for ( const seg of spec.body ) if ( s <= seg.s0 + seg.length + 1e-9 ) return Math.max( 0, segRadius( seg, Math.min( seg.length, Math.max( 0, s - seg.s0 ) ) ) );
			return spec.refRadius;

		};

		const A = this.field.rocket;
		const bodies = res.bodies, joints = res.joints;
		const rng = mulberry32( ( res.seed ^ 0x51ed270b ) >>> 0 );
		// which body renders each body: zones joined by an unbroken layer joint draw as one mesh (a crushed one is squashed, never cut)
		const rep = bodies.map( ( _, i ) => i );
		const find = ( i ) => { while ( rep[ i ] !== i ) { rep[ i ] = rep[ rep[ i ] ]; i = rep[ i ]; } return i; };
		for ( const j of joints ) {

			if ( j.broken ) continue;
			if ( j.type === 'layer' ) rep[ find( j.b ) ] = find( j.a ); // an unbroken layer joint is one tube, crushed or not
			if ( j.type === 'fin' ) rep[ find( j.b ) ] = find( j.a );

		}

		const repOf = ( i ) => find( i );
		this.repMap = bodies.map( ( _, i ) => repOf( i ) );
		const squash = ( i ) => {

			// crush of a rendered piece: the shortening at its two ends (neighbouring joints) and at the unbroken layer joints inside it, m
			let lo = 0, hi = 0;
			const members = bodies.map( ( _, k ) => k ).filter( ( k ) => repOf( k ) === i && bodies[ k ].kind !== 'fin' );
			const yMin = Math.min( ...members.map( ( k ) => bodies[ k ].y0 ) ), yMax = Math.max( ...members.map( ( k ) => bodies[ k ].y1 ) );
			const internal = [];
			for ( const j of joints ) {

				if ( j.type === 'fin' ) continue;
				const ia = members.includes( j.a ), ib = members.includes( j.b );
				if ( ib && ! ia ) lo = Math.max( lo, j.stroke );
				else if ( ia && ! ib ) hi = Math.max( hi, j.stroke );
				else if ( ia && ib && j.type === 'layer' && j.stroke > 3e-4 ) internal.push( { y: j.y, s: j.stroke } );

			}

			return { lo, hi, yMin, yMax, internal };

		};

		// parts that own bodies
		const byPart = new Map();
		bodies.forEach( ( b, i ) => { if ( b.partId ) { if ( ! byPart.has( b.partId ) ) byPart.set( b.partId, [] ); byPart.get( b.partId ).push( i ); } } );
		const partOf = new Map( model.parts.map( ( p ) => [ p.id, p ] ) );
		const poseless = [];
		for ( const part of model.parts ) {

			if ( part.flight && part.flight.removed ) continue;
			const owned = byPart.get( part.id );
			if ( ! owned ) { poseless.push( part ); continue; }
			const reps = [ ...new Set( owned.map( repOf ) ) ];
			if ( reps.length === 1 ) {

				const q = squash( reps[ 0 ] );
				const crushed = bodies[ reps[ 0 ] ].kind !== 'fin' && ( q.lo > 5e-4 || q.hi > 5e-4 || q.internal.length );
				if ( ! crushed ) { this._wholePiece( part, reps[ 0 ] ); continue; }

			}

			this._cutPart( part, owned, reps, { rep: repOf, rAt, lh, rng, squash, spec, res } );
			this.hidden.push( part.id );
			A.setPartPose( part.id, ZERO_MAT );

		}

		// parts that no body owns (rings, mounts, lugs): they ride the body that holds their middle
		for ( const part of poseless ) {

			const c = part.centroid || [ 0, 0, 0 ], M = part.assembled;
			const y = M[ 1 ] * c[ 0 ] + M[ 5 ] * c[ 1 ] + M[ 9 ] * c[ 2 ] + M[ 13 ];
			let best = - 1, bd = Infinity;
			bodies.forEach( ( b, i ) => { if ( b.kind === 'fin' ) return; const d = y >= b.y0 && y <= b.y1 ? 0 : Math.min( Math.abs( y - b.y0 ), Math.abs( y - b.y1 ) ); if ( d < bd ) { bd = d; best = i; } } );
			if ( best >= 0 ) this._wholePiece( part, repOf( best ) );

		}

		this._shards();
		this._clods();
		this._crater();
		this.pieceCount = this.pieces.length;

	}

	_wholePiece( part, body ) {

		const piece = { part: true, partId: part.id, body };
		const entry = this.field.rocket.parts.get( part.id );
		if ( entry ) { const m = this._matFor( entry ); if ( m.slot ) { entry.mesh.material = m.mat; piece.slot = m.slot; } }
		this.pieces.push( piece );

	}

	_cutPart( part, owned, reps, C ) {

		const { rAt, lh, rng, squash, res, spec } = C;
		const bodies = res.bodies, joints = res.joints;
		const FM = this.field.rocket._flightMatrix( part, new Matrix4() ).elements;
		const tf = ( x, y, z ) => [ FM[ 0 ] * x + FM[ 4 ] * y + FM[ 8 ] * z + FM[ 12 ], FM[ 1 ] * x + FM[ 5 ] * y + FM[ 9 ] * z + FM[ 13 ], FM[ 2 ] * x + FM[ 6 ] * y + FM[ 10 ] * z + FM[ 14 ] ];
		const tn = ( x, y, z ) => { const a = [ FM[ 0 ] * x + FM[ 4 ] * y + FM[ 8 ] * z, FM[ 1 ] * x + FM[ 5 ] * y + FM[ 9 ] * z, FM[ 2 ] * x + FM[ 6 ] * y + FM[ 10 ] * z ]; const l = Math.hypot( ...a ) || 1; return [ a[ 0 ] / l, a[ 1 ] / l, a[ 2 ] / l ]; };
		const soup = new Soup();
		const vertex = ( x, y, z, nx, ny, nz ) => soup.vert( x, y, z, nx, ny, nz );
		const P = part.positions, N = part.normals, I = part.indices;
		let tris = [];
		for ( let i = 0; i < I.length; i += 3 ) {

			const t = [];
			for ( let k = 0; k < 3; k ++ ) {

				const o = I[ i + k ] * 3, p = tf( P[ o ], P[ o + 1 ], P[ o + 2 ] ), n = tn( N[ o ], N[ o + 1 ], N[ o + 2 ] );
				t.push( vertex( p[ 0 ], p[ 1 ], p[ 2 ], n[ 0 ], n[ 1 ], n[ 2 ] ) );

			}

			if ( t[ 0 ] !== t[ 1 ] && t[ 1 ] !== t[ 2 ] && t[ 0 ] !== t[ 2 ] ) tris.push( t );

		}

		// cuts of this part: broken or crushed layer joints between zones that render apart, in y order
		const zoneBodies = owned.filter( ( i ) => bodies[ i ].kind !== 'fin' ).sort( ( a, b ) => bodies[ a ].y0 - bodies[ b ].y0 );
		const finBodies = owned.filter( ( i ) => bodies[ i ].kind === 'fin' );
		const cuts = [];
		for ( let z = 1; z < zoneBodies.length; z ++ ) {

			const lower = zoneBodies[ z - 1 ], upper = zoneBodies[ z ];
			if ( C.rep( lower ) === C.rep( upper ) ) continue;
			const j = joints.find( ( q ) => q.a === lower && q.b === upper );
			cuts.push( { y: bodies[ upper ].y0, broken: !! ( j && j.broken ), lower, upper, walk: this._walk( rng, lh, rAt( bodies[ upper ].y0 ) ), lh } );

		}

		const finCuts = [];
		for ( const f of finBodies ) {

			const b = bodies[ f ], j = joints.find( ( q ) => q.type === 'fin' && q.b === f );
			if ( C.rep( f ) === C.rep( j.a ) ) continue;
			finCuts.push( { body: f, phi: b.phi, hs: b.hs, rb: b.rb, t: b.t, host: j.a, walk: this._walk( rng, lh, 0.05 ) } );

		}

		// refine around every cut so the staircase and the caps have resolution
		const ampY = ( c ) => ( c.broken ? lh * 12 : 0 );
		const maxE = 0.6e-3;
		const yBands = cuts.map( ( c ) => [ c.y - ampY( c ) - 1e-4, c.y + ampY( c ) + 1e-4, c.broken ] );
		const finSlab = ( c, x, y, z ) => { const cp = Math.cos( c.phi ), sp = Math.sin( c.phi ); return { u: cp * x + sp * z, w: - sp * x + cp * z }; };
		const mark = ( a, b ) => {

			const dy = b.y - a.y, len = Math.hypot( b.x - a.x, dy, b.z - a.z );
			for ( const [ lo, hi, broken ] of yBands ) {

				if ( ! broken ) {

					// planar cut: split exactly at the plane
					if ( ( a.y - lo ) * ( b.y - lo ) < 0 && Math.abs( dy ) > 1e-9 ) return ( lo + 1e-4 - a.y ) / dy;

				} else if ( len > maxE && ! ( ( a.y < lo && b.y < lo ) || ( a.y > hi && b.y > hi ) ) ) return 0.5;

			}

			for ( const c of finCuts ) {

				const sa = finSlab( c, a.x, a.y, a.z ), sb = finSlab( c, b.x, b.y, b.z );
				const r0 = c.rb + c.hs - lh * 16, r1 = c.rb + c.hs + lh * 16;
				const inSlab = Math.abs( sa.w ) < c.t + 1e-3 || Math.abs( sb.w ) < c.t + 1e-3;
				if ( inSlab && len > maxE && ! ( ( sa.u < r0 && sb.u < r0 ) || ( sa.u > r1 && sb.u > r1 ) ) ) return 0.5;

			}

			return null;

		};

		tris = refine( tris, mark, 14, vertex );

		// classify triangles by their centroid
		const cutY = ( c, x, z ) => {

			if ( ! c.broken ) return c.y;
			const th = Math.atan2( z, x ), w = c.walk, n = w.length, f = ( ( th + Math.PI ) / ( 2 * Math.PI ) ) * n, i0 = Math.floor( f ) % n;
			return c.y + w[ i0 ] * c.lh;

		};

		const pieceOf = new Map();
		for ( const r of reps ) pieceOf.set( r, { rep: r, tris: [] } );
		const zoneRep = ( yy, x, z ) => {

			let k = 0;
			for ( const c of cuts ) if ( yy > cutY( c, x, z ) ) k ++; else break;
			return C.rep( zoneBodies[ k ] );

		};

		for ( const t of tris ) {

			const cx = ( t[ 0 ].x + t[ 1 ].x + t[ 2 ].x ) / 3, cy = ( t[ 0 ].y + t[ 1 ].y + t[ 2 ].y ) / 3, cz = ( t[ 0 ].z + t[ 1 ].z + t[ 2 ].z ) / 3;
			let target = null;
			const rr = Math.hypot( cx, cz );
			if ( finCuts.length && rr > rAt( cy ) + 0.4e-3 ) {

				for ( const c of finCuts ) {

					const s = finSlab( c, cx, cy, cz );
					if ( Math.abs( s.w ) < c.t / 2 + 0.8e-3 && s.u > c.rb * 0.8 ) {

						const col = Math.floor( ( ( cy - bodies[ c.body ].y0 ) / Math.max( 1e-3, bodies[ c.body ].y1 - bodies[ c.body ].y0 ) ) * c.walk.length );
						const jag = c.walk[ Math.max( 0, Math.min( c.walk.length - 1, col ) ) ] * lh * 0.6;
						if ( s.u > c.rb + c.hs + jag ) { target = C.rep( c.body ); break; }

					}

				}

			}

			if ( target === null ) target = zoneRep( cy, cx, cz );
			( pieceOf.get( target ) || pieceOf.get( reps[ 0 ] ) ).tris.push( t );

		}

		// geometry per piece
		const A = this.field.rocket;
		const entry = A.parts.get( part.id );
		for ( const pc of pieceOf.values() ) {

			if ( ! pc.tris.length ) continue;
			const b = bodies[ pc.rep ];
			const com = b.com;
			const sq = b.kind === 'fin' ? { lo: 0, hi: 0, yMin: 0, yMax: 1, internal: [] } : squash( pc.rep );
			const pos = [], nor = [];
			const edgeCount = new Map();
			const ek = ( a, c ) => a.k + '>' + c.k;
			for ( const t of pc.tris ) for ( let e = 0; e < 3; e ++ ) edgeCount.set( ek( t[ e ], t[ ( e + 1 ) % 3 ] ), ( edgeCount.get( ek( t[ e ], t[ ( e + 1 ) % 3 ] ) ) || 0 ) + 1 );
			const boundary = [];
			for ( const t of pc.tris ) for ( let e = 0; e < 3; e ++ ) { const a = t[ e ], c = t[ ( e + 1 ) % 3 ]; if ( ! edgeCount.has( ek( c, a ) ) ) boundary.push( [ a, c ] ); }
			const smooth = ( x ) => { const c = Math.min( 1, Math.max( 0, x ) ); return c * c * ( 3 - 2 * c ); };
			const warp = ( v ) => {

				if ( ! sq.lo && ! sq.hi && ! ( sq.internal && sq.internal.length ) ) return [ v.x, v.y, v.z ];
				const rr = Math.hypot( v.x, v.z );
				if ( rr > rAt( v.y ) + 0.6e-3 ) return [ v.x, v.y, v.z ]; // fins and other attachments keep their shape
				const len = sq.yMax - sq.yMin, u = Math.min( 1, Math.max( 0, ( v.y - sq.yMin ) / len ) );
				let ny = sq.yMin + sq.lo / 2 + u * ( len - sq.lo / 2 - sq.hi / 2 );
				let k = 1 + 0.45 * ( ( sq.lo + sq.hi ) / 2 / len ) * Math.sin( Math.PI * u );
				for ( const c of sq.internal ) {

					// a crushed layer zone: everything above it drops by the stroke, and the wall buckles outward there
					const w = Math.max( 0.006, 3 * c.s );
					ny -= c.s * smooth( ( v.y - ( c.y - w ) ) / ( 2 * w ) );
					k += Math.min( 0.6, 0.6 * c.s / w ) * Math.exp( - ( ( v.y - c.y ) / w ) * ( ( v.y - c.y ) / w ) );

				}

				return [ v.x * k, ny, v.z * k ];

			};

			for ( const t of pc.tris ) for ( let k = 0; k < 3; k ++ ) { const w = warp( t[ k ] ); pos.push( w[ 0 ] - com[ 0 ], w[ 1 ] - com[ 1 ], w[ 2 ] - com[ 2 ] ); nor.push( t[ k ].nx, t[ k ].ny, t[ k ].nz ); }
			// caps on the cut faces
			const loops = loopsOf( boundary );
			const warped = new Map();
			const W = ( v ) => { let w = warped.get( v.k ); if ( ! w ) { w = warp( v ); warped.set( v.k, w ); } return w; };
			const cx = pos.length ? pos.filter( ( _, i ) => i % 3 === 0 ).reduce( ( s, v ) => s + v, 0 ) / ( pos.length / 3 ) : 0;
			const cy = pos.length ? pos.filter( ( _, i ) => i % 3 === 1 ).reduce( ( s, v ) => s + v, 0 ) / ( pos.length / 3 ) : 0;
			const cz = pos.length ? pos.filter( ( _, i ) => i % 3 === 2 ).reduce( ( s, v ) => s + v, 0 ) / ( pos.length / 3 ) : 0;
			const addTri = ( a, bb, c ) => {

				const e1 = [ bb[ 0 ] - a[ 0 ], bb[ 1 ] - a[ 1 ], bb[ 2 ] - a[ 2 ] ], e2 = [ c[ 0 ] - a[ 0 ], c[ 1 ] - a[ 1 ], c[ 2 ] - a[ 2 ] ];
				let n = [ e1[ 1 ] * e2[ 2 ] - e1[ 2 ] * e2[ 1 ], e1[ 2 ] * e2[ 0 ] - e1[ 0 ] * e2[ 2 ], e1[ 0 ] * e2[ 1 ] - e1[ 1 ] * e2[ 0 ] ];
				const l = Math.hypot( ...n );
				if ( l < 1e-14 ) return;
				n = n.map( ( q ) => q / l );
				const mid = [ ( a[ 0 ] + bb[ 0 ] + c[ 0 ] ) / 3 - cx, ( a[ 1 ] + bb[ 1 ] + c[ 1 ] ) / 3 - cy, ( a[ 2 ] + bb[ 2 ] + c[ 2 ] ) / 3 - cz ];
				const flip = n[ 0 ] * mid[ 0 ] + n[ 1 ] * mid[ 1 ] + n[ 2 ] * mid[ 2 ] < 0;
				const tri = flip ? [ a, c, bb ] : [ a, bb, c ];
				const nn = flip ? n.map( ( q ) => - q ) : n;
				for ( const v of tri ) { pos.push( v[ 0 ], v[ 1 ], v[ 2 ] ); nor.push( nn[ 0 ], nn[ 1 ], nn[ 2 ] ); }

			};

			// a flat-shaded quad of the fracture face. The outer edge loop runs along the winding of the wall's own triangles, so
			// the face that closes it must run the other way round that edge: that winding faces out of the solid.
			const capPos = [], capNor = [];
			const capQuad = ( a, bb, c, d ) => {

				const tri = ( p0, p1, p2 ) => {

					const e1 = [ p1[ 0 ] - p0[ 0 ], p1[ 1 ] - p0[ 1 ], p1[ 2 ] - p0[ 2 ] ], e2 = [ p2[ 0 ] - p0[ 0 ], p2[ 1 ] - p0[ 1 ], p2[ 2 ] - p0[ 2 ] ];
					const n = [ e1[ 1 ] * e2[ 2 ] - e1[ 2 ] * e2[ 1 ], e1[ 2 ] * e2[ 0 ] - e1[ 0 ] * e2[ 2 ], e1[ 0 ] * e2[ 1 ] - e1[ 1 ] * e2[ 0 ] ];
					const l = Math.hypot( ...n );
					if ( l < 1e-15 ) return;
					for ( const v of [ p0, p1, p2 ] ) { capPos.push( v[ 0 ], v[ 1 ], v[ 2 ] ); capNor.push( n[ 0 ] / l, n[ 1 ] / l, n[ 2 ] / l ); }

				};

				tri( bb, a, d ); tri( bb, d, c );

			};

			const rel = ( v ) => { const w = W( v ); return [ w[ 0 ] - com[ 0 ], w[ 1 ] - com[ 1 ], w[ 2 ] - com[ 2 ] ]; };
			const stats = loops.map( ( lp ) => {

				let mr = 0, my = 0;
				for ( const v of lp ) { mr += Math.hypot( v.x, v.z ); my += v.y; }
				mr /= lp.length; my /= lp.length;
				// a ring runs once round the axis at one radius: the fracture of a tube wall
				let dev = 0, wind = 0, prev = Math.atan2( lp[ lp.length - 1 ].z, lp[ lp.length - 1 ].x );
				for ( const v of lp ) { dev = Math.max( dev, Math.abs( Math.hypot( v.x, v.z ) - mr ) ); let d = Math.atan2( v.z, v.x ) - prev; while ( d > Math.PI ) d -= 2 * Math.PI; while ( d < - Math.PI ) d += 2 * Math.PI; wind += d; prev = Math.atan2( v.z, v.x ); }
				return { lp, mr, my, ring: dev < 0.45e-3 && Math.abs( Math.abs( wind ) - 2 * Math.PI ) < 0.3 && lp.length > 12 };

			} );
			const used = new Set();
			const bands = []; // ribbons of stress-whitened plastic along the outer edge of each wall fracture
			// the fracture face of a hollow tube: an annulus of the real wall. Each vertex of the outer edge is joined to the
			// point of the bore edge at the same angle and height, so every layer step shows as a tread and a riser, and the
			// bore stays open.
			for ( const o of stats ) {

				if ( used.has( o ) || ! o.ring ) continue;
				const inner = stats.find( ( q ) => q !== o && ! used.has( q ) && q.ring && Math.abs( q.my - o.my ) < 4e-3 && q.mr < o.mr - 0.25e-3 && q.mr > 0.5 * o.mr );
				if ( ! inner ) continue;
				used.add( o ); used.add( inner );
				const k = inner.mr / o.mr;
				const toward = pc.rep !== undefined && bodies[ pc.rep ].com[ 1 ] > o.my ? 1 : - 1; // which way the piece's body lies along the axis
				const P = o.lp.map( ( v ) => W( v ) );
				const Pi = P.map( ( w ) => [ w[ 0 ] * k, w[ 1 ], w[ 2 ] * k ] );
				const R = ( w ) => [ w[ 0 ] - com[ 0 ], w[ 1 ] - com[ 1 ], w[ 2 ] - com[ 2 ] ];
				const Rb = o.lp.map( ( v, i ) => R( P[ i ] ) ), Ri = Pi.map( R );
				const n = Rb.length;
				for ( let i = 0; i < n; i ++ ) {

					const j = ( i + 1 ) % n;
					capQuad( Rb[ i ], Rb[ j ], Ri[ j ], Ri[ i ] );
					// stress whitening: a band 1 mm wide on the outside of the wall, running back from the break into the piece
					const off = ( w ) => [ w[ 0 ], w[ 1 ] + toward * 1.0e-3, w[ 2 ] ];
					const out = ( w, d ) => { const l = Math.hypot( w[ 0 ] + com[ 0 ], w[ 2 ] + com[ 2 ] ) || 1; return [ w[ 0 ] + ( w[ 0 ] + com[ 0 ] ) / l * d, w[ 1 ], w[ 2 ] + ( w[ 2 ] + com[ 2 ] ) / l * d ]; };
					const a0 = out( Rb[ i ], 0.12e-3 ), b0 = out( Rb[ j ], 0.12e-3 ), a1 = out( off( Rb[ i ] ), 0.12e-3 ), b1 = out( off( Rb[ j ] ), 0.12e-3 );
					bands.push( [ a0, b0, b1, a1 ] );

				}

			}

			for ( const o of stats ) {

				if ( used.has( o ) ) continue;
				// a solid section (a fin root, a nose tip): fan from its centre
				const c = [ 0, 0, 0 ];
				for ( const v of o.lp ) { const r = rel( v ); c[ 0 ] += r[ 0 ]; c[ 1 ] += r[ 1 ]; c[ 2 ] += r[ 2 ]; }
				c[ 0 ] /= o.lp.length; c[ 1 ] /= o.lp.length; c[ 2 ] /= o.lp.length;
				for ( let i = 0; i < o.lp.length; i ++ ) addTri( rel( o.lp[ i ] ), rel( o.lp[ ( i + 1 ) % o.lp.length ] ), c );

			}

			const g = new BufferGeometry();
			g.setAttribute( 'position', new Float32BufferAttribute( new Float32Array( pos ), 3 ) );
			g.setAttribute( 'normal', new Float32BufferAttribute( new Float32Array( nor ), 3 ) );
			const idx = new Uint32Array( pos.length / 3 );
			for ( let i = 0; i < idx.length; i ++ ) idx[ i ] = i;
			g.setIndex( new BufferAttribute( idx, 1 ) );
			g.computeBoundingSphere();
			const { mat, slot } = this._matFor( entry ); // finished: the part's own material (pipeline already compiled); printed: a pooled one with its own layer axis
			const mesh = new Mesh( g, mat );
			mesh.name = part.id + '#' + pc.rep;
			mesh.castShadow = true; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.frustumCulled = false;
			this.group.add( mesh );
			const verts = new Float32Array( pos );
			const piece = { part: false, partId: part.id, body: pc.rep, mesh, mat, slot, verts, tris: pos.length / 9, caps: loops.length, extras: [] };
			const ribbon = ( P, N, mat, name, shadow ) => {

				const g2 = new BufferGeometry();
				g2.setAttribute( 'position', new Float32BufferAttribute( new Float32Array( P ), 3 ) );
				g2.setAttribute( 'normal', new Float32BufferAttribute( new Float32Array( N ), 3 ) );
				const ix = new Uint32Array( P.length / 3 );
				for ( let i = 0; i < ix.length; i ++ ) ix[ i ] = i;
				g2.setIndex( new BufferAttribute( ix, 1 ) );
				g2.computeBoundingSphere();
				const m2 = new Mesh( g2, mat );
				m2.name = mesh.name + name;
				m2.castShadow = shadow; m2.receiveShadow = true; m2.matrixAutoUpdate = false; m2.frustumCulled = false;
				this.group.add( m2 );
				piece.extras.push( m2 );

			};

			// the fracture face itself: rough, matte plastic (not the glossy outside), on the same body
			if ( capPos.length ) ribbon( capPos, capNor, this.mats.fracture, '#fracture', true );
			// where each fracture face is (piece-local centre and outward normal), for the close-up cameras: the cap triangles
			// split by height into one face per cut end of this piece
			piece.faces = [];
			if ( capPos.length ) {

				const T = []; for ( let i = 0; i < capPos.length; i += 9 ) T.push( { y: ( capPos[ i + 1 ] + capPos[ i + 4 ] + capPos[ i + 7 ] ) / 3, i } );
				T.sort( ( p, q ) => p.y - q.y );
				let cut = - 1, gap = 0.006;
				for ( let i = 1; i < T.length; i ++ ) if ( T[ i ].y - T[ i - 1 ].y > gap ) { gap = T[ i ].y - T[ i - 1 ].y; cut = i; }
				for ( const grp of cut < 0 ? [ T ] : [ T.slice( 0, cut ), T.slice( cut ) ] ) {

					const c = [ 0, 0, 0 ], n = [ 0, 0, 0 ];
					for ( const t of grp ) for ( let k = 0; k < 3; k ++ ) { c[ k ] += ( capPos[ t.i + k ] + capPos[ t.i + 3 + k ] + capPos[ t.i + 6 + k ] ) / 3; n[ k ] += capNor[ t.i + k ]; }
					const l = Math.hypot( ...n ) || 1;
					piece.faces.push( { c: c.map( ( x ) => x / grp.length ), n: n.map( ( x ) => x / l ) } );

				}

			}

			if ( bands.length ) {

				// the stress-whitened rim, a thin chalky ribbon riding the same body
				const bp = [], bn = [];
				for ( const q of bands ) {

					const ax = q[ 1 ][ 0 ] - q[ 0 ][ 0 ], ay = q[ 1 ][ 1 ] - q[ 0 ][ 1 ], az = q[ 1 ][ 2 ] - q[ 0 ][ 2 ], bx = q[ 3 ][ 0 ] - q[ 0 ][ 0 ], by = q[ 3 ][ 1 ] - q[ 0 ][ 1 ], bz = q[ 3 ][ 2 ] - q[ 0 ][ 2 ];
					let n = [ ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx ];
					const l = Math.hypot( ...n ) || 1;
					n = n.map( ( x ) => x / l );
					const rx = q[ 0 ][ 0 ] + com[ 0 ], rz = q[ 0 ][ 2 ] + com[ 2 ];
					const flip = n[ 0 ] * rx + n[ 2 ] * rz < 0;
					const order = flip ? [ 0, 3, 2, 0, 2, 1 ] : [ 0, 1, 2, 0, 2, 3 ];
					for ( const k of order ) { bp.push( ...q[ k ] ); bn.push( flip ? - n[ 0 ] : n[ 0 ], flip ? - n[ 1 ] : n[ 1 ], flip ? - n[ 2 ] : n[ 2 ] ); }

				}

				const bg = new BufferGeometry();
				bg.setAttribute( 'position', new Float32BufferAttribute( new Float32Array( bp ), 3 ) );
				bg.setAttribute( 'normal', new Float32BufferAttribute( new Float32Array( bn ), 3 ) );
				const bi = new Uint32Array( bp.length / 3 );
				for ( let i = 0; i < bi.length; i ++ ) bi[ i ] = i;
				bg.setIndex( new BufferAttribute( bi, 1 ) );
				bg.computeBoundingSphere();
				const bm = new Mesh( bg, this.mats.white );
				bm.name = mesh.name + '#whitened';
				bm.castShadow = false; bm.receiveShadow = true; bm.matrixAutoUpdate = false; bm.frustumCulled = false;
				this.group.add( bm );
				piece.extras.push( bm );

			}

			this.pieces.push( piece );

		}

	}

	// How a printed wall lets go. The crack follows one layer interface for most of the way round, steps across 2 to 6 layers
	// in a few places where it jumps to a neighbouring interface (a seam, a stringing void), has single-layer teeth, and leaves
	// a few narrow torn tabs where fibres pulled out a taller strip. Result: whole layer offsets per angular sample.
	_walk( rng, lh, r ) {

		const n = Math.max( 48, Math.round( ( 2 * Math.PI * r ) / 0.0012 ) );
		const w = new Array( n ).fill( 0 );
		const K = 6;
		let level = 0;
		const nSteps = 2 + Math.floor( rng() * 3 );
		const stepAt = new Map();
		for ( let k = 0; k < nSteps; k ++ ) stepAt.set( Math.floor( rng() * n ), ( rng() < 0.5 ? - 1 : 1 ) * ( 2 + Math.floor( rng() * 5 ) ) );
		for ( let i = 0; i < n; i ++ ) {

			if ( stepAt.has( i ) ) level = Math.max( - K, Math.min( K, level + stepAt.get( i ) ) );
			w[ i ] = level;

		}

		// single-layer teeth
		for ( let i = 0; i < n; i ++ ) if ( rng() < 0.07 ) w[ i ] += rng() < 0.5 ? - 1 : 1;
		// torn tabs: a few samples wide, 3 to 8 layers proud of the break, leaning to the side the break stepped toward
		const nTabs = 1 + Math.floor( rng() * 3 );
		for ( let k = 0; k < nTabs; k ++ ) {

			const i0 = Math.floor( rng() * n ), wd = 2 + Math.floor( rng() * 3 ), h = ( rng() < 0.5 ? - 1 : 1 ) * ( 3 + Math.floor( rng() * 6 ) );
			for ( let i = 0; i < wd; i ++ ) w[ ( i0 + i ) % n ] += h;

		}

		for ( let i = 0; i < n; i ++ ) w[ i ] = Math.max( - 11, Math.min( 11, w[ i ] ) );
		return w;

	}

	_shards() {

		const res = this.res;
		const geo = new BoxGeometry( 1, 1, 1 );
		for ( const s of res.shards ) {

			const mesh = new Mesh( geo, this.mats.shard );
			mesh.matrixAutoUpdate = false; mesh.frustumCulled = false; mesh.castShadow = true;
			this.group.add( mesh );
			this.shards.push( { mesh, s, size: s.size } );

		}

	}

	// ------------------------------------------------------------------------------------------ ground: divot and ejecta

	// the direction the rocket was travelling over the ground, from its centre-of-mass velocity at first contact
	_travel() {

		const v = this.res.impact.vel || [ 0, - 1, 0 ];
		const vh = Math.hypot( v[ 0 ], v[ 2 ] ), sp = Math.hypot( v[ 0 ], v[ 1 ], v[ 2 ] ) || 1;
		return { az: Math.atan2( v[ 2 ], v[ 0 ] ), lean: Math.min( 1, vh / sp ), vh, sp };

	}

	// One thrown particle: ballistic flight with quadratic air drag and bounces on the turf, integrated once at build and
	// sampled every frame. Sphere drag Cd 0.8 to 1.0 (Hoerner, Fluid-Dynamic Drag; https://archive.org/details/FluidDynamicDragHoerner),
	// air 1.225 kg/m3, soil grains and clods 1300 kg/m3 bulk (NRCS soil bulk density), restitution 0.3 and friction 0.6 on turf
	// (the same values the breakup physics uses for the ground).
	_fly( p0, v0, rad, rho, floor = rad ) {

		const g = 9.80665, dt = 1 / 240, N = 4 * 240;
		const k = 0.5 * 1.225 * 0.9 * Math.PI * rad * rad / ( rho * ( 4 / 3 ) * Math.PI * rad * rad * rad );
		const x = p0.slice(), v = v0.slice();
		const tr = new Float32Array( ( N / 2 + 1 ) * 3 );
		let rest = - 1;
		for ( let i = 0; i <= N; i ++ ) {

			if ( i % 2 === 0 ) { const j = ( i / 2 ) * 3; tr[ j ] = x[ 0 ]; tr[ j + 1 ] = x[ 1 ]; tr[ j + 2 ] = x[ 2 ]; }
			if ( rest >= 0 ) continue;
			const sp = Math.hypot( v[ 0 ], v[ 1 ], v[ 2 ] );
			v[ 0 ] -= k * sp * v[ 0 ] * dt; v[ 1 ] -= ( g + k * sp * v[ 1 ] ) * dt; v[ 2 ] -= k * sp * v[ 2 ] * dt;
			x[ 0 ] += v[ 0 ] * dt; x[ 1 ] += v[ 1 ] * dt; x[ 2 ] += v[ 2 ] * dt;
			if ( x[ 1 ] < floor ) {

				x[ 1 ] = floor;
				if ( v[ 1 ] < 0 ) v[ 1 ] = - 0.3 * v[ 1 ];
				v[ 0 ] *= 0.6; v[ 2 ] *= 0.6;
				if ( Math.hypot( v[ 0 ], v[ 1 ], v[ 2 ] ) < 0.12 ) { rest = i; v[ 0 ] = v[ 1 ] = v[ 2 ] = 0; }

			}

		}

		return { tr, rest: rest < 0 ? N : rest };

	}

	_gauss( rng ) { return Math.sqrt( - 2 * Math.log( Math.max( 1e-9, rng() ) ) ) * Math.cos( 2 * Math.PI * rng() ); }

	// A shared lumpy rock-like blob (a UV sphere with a noisy radius and flat-shaded faces): clods, torn sod and soil lumps read as
	// irregular torn matter instead of boxes. Four variants so neighbours differ.
	_lumps() {

		if ( this.lumpGeos ) return this.lumpGeos;
		const rng = mulberry32( 0x51ed270b ), out = [];
		for ( let v = 0; v < 4; v ++ ) {

			const NS = 9, NR = 6, pts = [];
			for ( let r = 0; r <= NR; r ++ ) for ( let k = 0; k < NS; k ++ ) {

				const ph = r / NR * Math.PI, th = k / NS * Math.PI * 2;
				const rad = r === 0 || r === NR ? 0.5 * ( 0.8 + 0.4 * rng() ) : 0.5 * ( 0.7 + 0.55 * rng() );
				pts.push( [ rad * Math.sin( ph ) * Math.cos( th ), rad * Math.cos( ph ), rad * Math.sin( ph ) * Math.sin( th ) ] );

			}

			const pos = [], nor = [], idx = [];
			const tri = ( a, b, c ) => {

				const A = pts[ a ], B = pts[ b ], C = pts[ c ];
				const e1 = [ B[ 0 ] - A[ 0 ], B[ 1 ] - A[ 1 ], B[ 2 ] - A[ 2 ] ], e2 = [ C[ 0 ] - A[ 0 ], C[ 1 ] - A[ 1 ], C[ 2 ] - A[ 2 ] ];
				let n = [ e1[ 1 ] * e2[ 2 ] - e1[ 2 ] * e2[ 1 ], e1[ 2 ] * e2[ 0 ] - e1[ 0 ] * e2[ 2 ], e1[ 0 ] * e2[ 1 ] - e1[ 1 ] * e2[ 0 ] ];
				const l = Math.hypot( ...n ) || 1; n = n.map( ( x ) => x / l );
				// face away from the centre
				if ( n[ 0 ] * ( A[ 0 ] + B[ 0 ] + C[ 0 ] ) + n[ 1 ] * ( A[ 1 ] + B[ 1 ] + C[ 1 ] ) + n[ 2 ] * ( A[ 2 ] + B[ 2 ] + C[ 2 ] ) < 0 ) { n = n.map( ( x ) => - x ); const t = b; b = c; c = t; }
				const base = pos.length / 3;
				for ( const i of [ a, b, c ] ) { pos.push( ...pts[ i ] ); nor.push( ...n ); }
				idx.push( base, base + 1, base + 2 );

			};

			for ( let r = 0; r < NR; r ++ ) for ( let k = 0; k < NS; k ++ ) {

				const a = r * NS + k, b = r * NS + ( k + 1 ) % NS, c = a + NS, d = b + NS;
				tri( a, b, d ); tri( a, d, c );

			}

			const g = new BufferGeometry();
			g.setAttribute( 'position', new Float32BufferAttribute( new Float32Array( pos ), 3 ) );
			g.setAttribute( 'normal', new Float32BufferAttribute( new Float32Array( nor ), 3 ) );
			g.setIndex( new BufferAttribute( new Uint32Array( idx ), 1 ) );
			g.computeBoundingSphere();
			out.push( g );

		}

		return ( this.lumpGeos = out );

	}

	// Torn turf slabs: an irregular outline (noise on the radius, a notch or two), flat, 0.8 to 1.5 cm thick once scaled, built
	// from a centre, a middle ring and an outer ring so the top is subdivided and bends a little; normals smoothed.
	// Unit size: diameter 1 in x and z, thickness 1 in y.
	_slabs() {

		if ( this.slabGeos ) return this.slabGeos;
		const rng = mulberry32( 0x2f6b9d31 ), out = [];
		for ( let v = 0; v < 4; v ++ ) {

			const NS = 30, ph = [ rng() * 6.28, rng() * 6.28, rng() * 6.28, rng() * 6.28, rng() * 6.28 ];
			const notches = [ rng() * 6.28, rng() * 6.28, rng() * 6.28 ], bend = ( rng() - 0.5 ) * 0.5;
			const pos = [];
			// torn outline: low harmonics for the lobes, high ones for the frayed edge, three bites out of it
			const radius = ( th ) => 0.5 * ( 1 + 0.14 * Math.sin( 2 * th + ph[ 0 ] ) + 0.11 * Math.sin( 3 * th + ph[ 1 ] ) + 0.08 * Math.sin( 7 * th + ph[ 2 ] ) + 0.07 * Math.sin( 11 * th + ph[ 3 ] ) + 0.05 * Math.sin( 17 * th + ph[ 4 ] ) - notches.reduce( ( a, nc, q ) => a + ( 0.34 - 0.07 * q ) * Math.exp( - Math.pow( Math.atan2( Math.sin( th - nc ), Math.cos( th - nc ) ) / ( 0.16 + 0.05 * q ), 2 ) ), 0 ) );
			const hAt = ( x, z ) => bend * x + 0.08 * Math.sin( 9 * x + ph[ 0 ] ) * Math.cos( 8 * z + ph[ 1 ] );
			pos.push( [ 0, 0.5 + hAt( 0, 0 ), 0 ] );
			for ( const f of [ 0.5, 1.0 ] ) for ( let k = 0; k < NS; k ++ ) { const th = k / NS * 6.2832, r = radius( th ) * f, x = Math.cos( th ) * r, z = Math.sin( th ) * r; pos.push( [ x, ( f < 1 ? 0.5 : 0.42 ) + hAt( x, z ), z ] ); }
			// bottom ring and centre, slightly bowed
			const topN = pos.length;
			pos.push( [ 0, - 0.5, 0 ] );
			for ( let k = 0; k < NS; k ++ ) { const th = k / NS * 6.2832, r = radius( th ) * 0.92; pos.push( [ Math.cos( th ) * r, - 0.5 + 0.05 * Math.sin( 5 * th + ph[ 2 ] ), Math.sin( th ) * r ] ); }
			const idx = [];
			for ( let k = 0; k < NS; k ++ ) {

				const k1 = ( k + 1 ) % NS;
				idx.push( 0, 1 + k1, 1 + k );
				idx.push( 1 + k, 1 + k1, 1 + NS + k1, 1 + k, 1 + NS + k1, 1 + NS + k );
				// wall from the outer top ring down to the bottom ring
				idx.push( 1 + NS + k, 1 + NS + k1, topN + 1 + k1, 1 + NS + k, topN + 1 + k1, topN + 1 + k );
				idx.push( topN, topN + 1 + k, topN + 1 + k1 );

			}

			const nor = pos.map( () => [ 0, 0, 0 ] );
			for ( let t = 0; t < idx.length; t += 3 ) {

				const [ a, b, c ] = [ idx[ t ], idx[ t + 1 ], idx[ t + 2 ] ], A = pos[ a ], B = pos[ b ], C = pos[ c ];
				const e1 = [ B[ 0 ] - A[ 0 ], B[ 1 ] - A[ 1 ], B[ 2 ] - A[ 2 ] ], e2 = [ C[ 0 ] - A[ 0 ], C[ 1 ] - A[ 1 ], C[ 2 ] - A[ 2 ] ];
				let n = [ e1[ 1 ] * e2[ 2 ] - e1[ 2 ] * e2[ 1 ], e1[ 2 ] * e2[ 0 ] - e1[ 0 ] * e2[ 2 ], e1[ 0 ] * e2[ 1 ] - e1[ 1 ] * e2[ 0 ] ];
				// outward: away from the slab's centre (the slab is convex enough for this to hold on every face)
				const m = [ ( A[ 0 ] + B[ 0 ] + C[ 0 ] ) / 3, ( A[ 1 ] + B[ 1 ] + C[ 1 ] ) / 3, ( A[ 2 ] + B[ 2 ] + C[ 2 ] ) / 3 ];
				if ( n[ 0 ] * m[ 0 ] + n[ 1 ] * m[ 1 ] + n[ 2 ] * m[ 2 ] < 0 ) { n = n.map( ( q ) => - q ); idx[ t + 1 ] = c; idx[ t + 2 ] = b; }
				for ( const i of [ a, b, c ] ) { nor[ i ][ 0 ] += n[ 0 ]; nor[ i ][ 1 ] += n[ 1 ]; nor[ i ][ 2 ] += n[ 2 ]; }

			}

			const P = [], N = [];
			pos.forEach( ( p, i ) => { const l = Math.hypot( ...nor[ i ] ) || 1; P.push( ...p ); N.push( nor[ i ][ 0 ] / l, nor[ i ][ 1 ] / l, nor[ i ][ 2 ] / l ); } );
			const g = new BufferGeometry();
			g.setAttribute( 'position', new Float32BufferAttribute( new Float32Array( P ), 3 ) );
			g.setAttribute( 'normal', new Float32BufferAttribute( new Float32Array( N ), 3 ) );
			g.setAttribute( 'uv', new Float32BufferAttribute( new Float32Array( pos.length * 2 ), 2 ) );
			// vertex colour r: 1 on the turf face (centre and both top rings), 0 on the underside; the wall fades between
			const C = []; pos.forEach( ( q, i ) => { const t = i < topN ? 1 : 0; C.push( t, t, t ); } );
			g.setAttribute( 'color', new Float32BufferAttribute( new Float32Array( C ), 3 ) );
			g.setIndex( new BufferAttribute( new Uint32Array( idx ), 1 ) );
			g.computeBoundingSphere();
			out.push( g );

		}

		return ( this.slabGeos = out );

	}

	// Soil clods, torn sod and a fine spray, thrown from the contact point. Counts follow the energy the soil took, speeds the
	// impact speed (ejecta leave at a fraction of it), and the azimuths lean down range by how oblique the arrival was.
	_clods() {

		const res = this.res, rng = mulberry32( ( res.seed ^ 0x7f4a7c15 ) >>> 0 );
		const soilJ = Math.max( 0, res.energy.soil ), c = res.soil.contactPoint || [ 0, 0, 0 ];
		const tr = this._travel();
		const vmax = Math.max( 1.5, Math.min( 6.5, 0.13 * tr.sp ) );
		const nClod = Math.max( 40, Math.min( 100, Math.round( 7 * Math.sqrt( soilJ ) ) ) );
		const nSod = Math.max( 3, Math.min( 10, Math.round( 1.5 + 0.9 * Math.sqrt( soilJ ) ) ) );
		const nSpray = Math.max( 20, Math.min( 150, Math.round( 12 * Math.sqrt( soilJ ) ) ) );
		const geo = this.boxGeo || ( this.boxGeo = new BoxGeometry( 1, 1, 1 ) );
		const lean = tr.lean;
		const azimuth = () => ( rng() < 0.15 + 0.8 * ( 1 - lean ) ? rng() * Math.PI * 2 : tr.az + 0.6 * this._gauss( rng ) );
		const add = ( kind, size, mat, speed, elLo, elHi, sx, sy, sz, rho, slab ) => {

			const az = azimuth(), el = ( elLo + rng() * ( elHi - elLo ) ) * Math.PI / 180;
			const sp = speed * ( 0.25 + 0.75 * rng() );
			const r0 = 0.01 + rng() * 0.03;
			const mesh = new Mesh( ( slab ? this._slabs() : this._lumps() )[ Math.floor( rng() * 4 ) ], mat );
			mesh.matrixAutoUpdate = false; mesh.frustumCulled = false; mesh.castShadow = size > 0.006;
			this.group.add( mesh );
			// a turf scrap is a thin plate: tumbling drag is k = 0.5 rho_air Cd (0.6 A) / (rho h A), the sphere form's k at radius 1.25 h
				const th = size * sy, fl = this._fly( [ c[ 0 ] + Math.cos( az ) * r0, 0.012, c[ 2 ] + Math.sin( az ) * r0 ], [ Math.cos( az ) * Math.cos( el ) * sp, Math.sin( el ) * sp, Math.sin( az ) * Math.cos( el ) * sp ], slab ? 1.25 * th : size / 2, rho, slab ? 0.5 * th + 0.003 : size / 2 );
			const axis = new Vector3( rng() - 0.5, rng() - 0.5, rng() - 0.5 ).normalize();
			// where a scrap comes to rest: random yaw, mostly flat, up to 18 degrees of tilt, about 30% turned over so the roots show
				const tilt = rng() * 0.31, yaw = rng() * Math.PI * 2, flip = rng() < 0.3, tdir = rng() * Math.PI * 2;
				const qRest = slab ? new Quaternion().setFromAxisAngle( new Vector3( 0, 1, 0 ), yaw ).multiply( new Quaternion().setFromAxisAngle( new Vector3( Math.cos( tdir ), 0, Math.sin( tdir ) ), tilt + ( flip ? Math.PI : 0 ) ) ) : null;
				this.clods.push( { kind, mesh, size, sx, sy, sz, ...fl, axis, rate: 4 + rng() * 14, t0: res.soil.firstContactT || 0, qRest, lift: slab ? 0.2 * size * Math.sin( tilt ) : 0 } );

		};

		for ( let i = 0; i < nClod; i ++ ) add( 'clod', 0.005 + rng() * rng() * 0.02, this.mats.dirt, vmax, 25, 65, 1, 0.8, 1, 1300 );
		// turf scraps: 2 to 5 cm across, 0.8 to 1.5 cm thick (a 36 mm tube beside them is the scale check); few against the crumbs
		for ( let i = 0; i < nSod; i ++ ) { const D = 0.02 + rng() * 0.03, h = 0.008 + rng() * 0.007; add( 'sod', D, this.soilMats ? this.soilMats.sod : this.mats.sod, 0.55 * vmax, 25, 60, 1, h / D, 0.6 + 0.4 * rng(), 1100, true ); }
		for ( let i = 0; i < nSpray; i ++ ) add( 'spray', 0.0015 + rng() * 0.002, this.mats.dirt, 1.4 * vmax, 15, 55, 1, 1, 1, 1300 );

	}

	// The divot: a 40 m/s dart through turf leaves a shallow ragged tear, not a ring. A dark patch of bare soil with an
	// irregular outline stretched down range, a wider scuffed apron of crushed grass and sod around it, torn flaps of turf
	// folded back at the rim, and the grass itself pressed to stubble inside it (a uniform on the grass material).
	_crater() {

		const res = this.res, cp = res.soil.contactPoint || [ 0, 0, 0 ], R = res.layout.R || 0.015;
		const tr = this._travel();
		const side = res.impact.mode === 'side';
		const depth = Math.max( 0.004, Math.min( 0.08, res.soil.maxDepth ) );
		const rng = mulberry32( ( res.seed ^ 0x3c6ef372 ) >>> 0 );
		const gY = ( x, z ) => ( this.field.terrainData ? this.field.terrainData.heightAt( x, z ) : this.groundY );
		const a0 = side ? Math.min( 0.2, 0.2 * res.layout.L ) : R * 2.2 + depth * 1.6;
		const b0 = side ? R * 1.6 + depth : a0;
		const stretch = 1 + 1.4 * tr.lean;
		// the long axis of the patch: down range for a steep hit, along the body for a side slap
		let ax = Math.cos( tr.az ), az = Math.sin( tr.az );
		if ( side && res.impact.axis ) { const h = Math.hypot( res.impact.axis[ 0 ], res.impact.axis[ 2 ] ) || 1; ax = res.impact.axis[ 0 ] / h; az = res.impact.axis[ 2 ] / h; }
		const outline = ( scale ) => {

			const ph = [ rng() * 6.28, rng() * 6.28, rng() * 6.28, rng() * 6.28 ];
			const tongues = []; const nt = 4 + Math.floor( rng() * 4 );
			for ( let i = 0; i < nt; i ++ ) tongues.push( [ rng() * 6.283, 0.1 + rng() * 0.12, 0.18 + rng() * 0.3 ] );
			return ( th ) => {

				let f = 1 + 0.14 * Math.sin( 2 * th + ph[ 0 ] ) + 0.1 * Math.sin( 3 * th + ph[ 1 ] ) + 0.07 * Math.sin( 5 * th + ph[ 2 ] ) + 0.05 * Math.sin( 8 * th + ph[ 3 ] );
				for ( const [ c, w, h ] of tongues ) { let d = Math.atan2( Math.sin( th - c ), Math.cos( th - c ) ); f += h * Math.exp( - ( d / w ) * ( d / w ) ); }
				return f * scale;

			};

		};

		// The divot floor and apron: one polar mesh over the terrain with a ragged outline stretched down range. The terrain
		// itself cannot be carved, so the physics dent is carried by the shading: normals come from a virtual height field
		// (a bowl as deep as the soil dented, a lumpy ridge of turned-up soil round the rim, heavier down range) while the
		// vertices only rise where that field is above the terrain. Vertex colour: r = metres in from the rim over 8 cm (the
		// rim is feathered into the grass in the fragment shader), g = moisture (dark and wet in the middle, pale and dry out
		// on the apron).
		const ph = [ rng() * 6.28, rng() * 6.28, rng() * 6.28, rng() * 6.28, rng() * 6.28 ];
		const inner = outline( 1.0 );
		const outer = ( th ) => inner( th ) * 1.45 * ( 1 + 0.12 * Math.sin( 3 * th + ph[ 3 ] ) + 0.08 * Math.sin( 7 * th + ph[ 4 ] ) );
		const RHO = 1.0;
		const dent = depth;
		const rings = 14, sectors = 64;
		const hv = ( th, rho ) => {

			const bowl = rho < 0.9 ? dent * ( 1 - Math.pow( rho / 0.9, 2 ) ) : 0;
			const ridge = Math.exp( - Math.pow( ( rho - 0.95 ) / 0.2, 2 ) ) * ( 0.01 + 0.02 * ( 0.5 + 0.5 * Math.sin( 3 * th + ph[ 0 ] ) ) ) * ( 1 + 1.2 * tr.lean * Math.max( 0, Math.cos( th ) ) );
			const wx = Math.cos( th ) * rho * inner( th ) * a0, wz = Math.sin( th ) * rho * inner( th ) * b0;
			const lump = ( 0.5 + 0.25 * Math.sin( 71 * wx + ph[ 1 ] ) * Math.sin( 63 * wz + ph[ 2 ] ) + 0.25 * Math.sin( 37 * ( wx + wz ) + ph[ 4 ] ) ) * 0.007 * Math.min( 1, rho * 1.5 ) * ( rho < 1.2 ? 1 : 0 );
			return - bowl + ridge + lump;

		};

		{

			const pos = [], uvs = [], col = [], hArr = [], idx = [];
			const addV = ( th, rho ) => {

				const rm = rho <= 1 ? inner( th ) : outer( th );
				const f = rho * ( rho <= 1 ? 1 : outer( th ) / inner( th ) );
				const fr = rho * inner( th ) + Math.max( 0, rho - 1 ) * ( outer( th ) - inner( th ) );
				const lu = Math.cos( th ) * fr * a0 * ( side ? 1 : stretch ) + 0.35 * a0 * ( stretch - 1 ) * Math.min( 1, rho ), lw = Math.sin( th ) * fr * b0;
				const x = cp[ 0 ] + ax * lu - az * lw, z = cp[ 2 ] + az * lu + ax * lw;
				const h = hv( th, rho * Math.min( 1, 1 ) );
				const gy = gY( x, z );
				pos.push( x, gy + 0.003 + Math.max( h, 0 ), z ); hArr.push( h, rm, f );
				uvs.push( x / 0.5, z / 0.5 );
				// metres to the rim: the rim sits at rho = RHO_MAX
				const metric = Math.hypot( Math.cos( th ) * a0 * ( side ? 1 : stretch ), Math.sin( th ) * b0 );
				const toRim = metric * ( inner( th ) + 0.45 * ( outer( th ) - inner( th ) ) - fr );
				col.push( Math.max( 0, Math.min( 1, toRim / 0.08 ) ), 1 - Math.min( 1, Math.max( 0, ( rho - 0.55 ) / 0.5 ) ), 0 );

			};

			// rho runs 0..1.45; rings crowd toward the rim so the feather is smooth
			const rhoOf = ( r ) => RHO * 1.45 * ( 1 - Math.pow( 1 - r / rings, 1.8 ) );
			addV( 0, 0 );
			for ( let r = 1; r <= rings; r ++ ) for ( let k = 0; k < sectors; k ++ ) addV( ( k / sectors ) * Math.PI * 2, rhoOf( r ) );
			for ( let k = 0; k < sectors; k ++ ) idx.push( 0, 1 + ( k + 1 ) % sectors, 1 + k );
			for ( let r = 1; r < rings; r ++ ) for ( let k = 0; k < sectors; k ++ ) {

				const i0 = 1 + ( r - 1 ) * sectors + k, i1 = 1 + ( r - 1 ) * sectors + ( k + 1 ) % sectors, j0 = i0 + sectors, j1 = i1 + sectors;
				idx.push( i0, i1, j1, i0, j1, j0 );

			}

			// normals from the virtual height field: the surface (x, virtual height, z)
			const nv = pos.length / 3, nor = new Float32Array( nv * 3 );
			const vp = ( i ) => [ pos[ 3 * i ], gY( pos[ 3 * i ], pos[ 3 * i + 2 ] ) + hArr[ 3 * i ], pos[ 3 * i + 2 ] ];
			for ( let t = 0; t < idx.length; t += 3 ) {

				const A = vp( idx[ t ] ), B = vp( idx[ t + 1 ] ), C = vp( idx[ t + 2 ] );
				const e1 = [ B[ 0 ] - A[ 0 ], B[ 1 ] - A[ 1 ], B[ 2 ] - A[ 2 ] ], e2 = [ C[ 0 ] - A[ 0 ], C[ 1 ] - A[ 1 ], C[ 2 ] - A[ 2 ] ];
				let n = [ e1[ 1 ] * e2[ 2 ] - e1[ 2 ] * e2[ 1 ], e1[ 2 ] * e2[ 0 ] - e1[ 0 ] * e2[ 2 ], e1[ 0 ] * e2[ 1 ] - e1[ 1 ] * e2[ 0 ] ];
				if ( n[ 1 ] < 0 ) n = n.map( ( x ) => - x );
				for ( let q = 0; q < 3; q ++ ) { const i = idx[ t + q ]; nor[ 3 * i ] += n[ 0 ]; nor[ 3 * i + 1 ] += n[ 1 ]; nor[ 3 * i + 2 ] += n[ 2 ]; }

			}

			for ( let i = 0; i < nv; i ++ ) { const l = Math.hypot( nor[ 3 * i ], nor[ 3 * i + 1 ], nor[ 3 * i + 2 ] ) || 1; nor[ 3 * i ] /= l; nor[ 3 * i + 1 ] /= l; nor[ 3 * i + 2 ] /= l; }
			// faces must wind counter-clockwise seen from above
			for ( let t = 0; t < idx.length; t += 3 ) {

				const a = idx[ t ], b = idx[ t + 1 ], c = idx[ t + 2 ];
				const cr = ( pos[ 3 * b + 2 ] - pos[ 3 * a + 2 ] ) * ( pos[ 3 * c ] - pos[ 3 * a ] ) - ( pos[ 3 * b ] - pos[ 3 * a ] ) * ( pos[ 3 * c + 2 ] - pos[ 3 * a + 2 ] );
				if ( cr < 0 ) { idx[ t + 1 ] = c; idx[ t + 2 ] = b; }

			}

			const g = new BufferGeometry();
			g.setAttribute( 'position', new Float32BufferAttribute( new Float32Array( pos ), 3 ) );
			g.setAttribute( 'normal', new Float32BufferAttribute( nor, 3 ) );
			g.setAttribute( 'uv', new Float32BufferAttribute( new Float32Array( uvs ), 2 ) );
			g.setAttribute( 'color', new Float32BufferAttribute( new Float32Array( col ), 3 ) );
			g.setIndex( new BufferAttribute( new Uint32Array( idx ), 1 ) );
			g.computeBoundingSphere();
			const mats = this.soilMats;
			const m = new Mesh( g, mats ? mats.soil : this.mats.dirt );
			m.matrixAutoUpdate = false; m.frustumCulled = false; m.receiveShadow = true;
			m.matrix.identity(); m.matrixWorldNeedsUpdate = true;
			this.group.add( m );
			this.crater.push( m );

		}

		// loose soil lumps lying in and beside the patch
		for ( let i = 0; i < 60; i ++ ) {

			const th = rng() * Math.PI * 2, f = inner( th ) * ( 0.3 + rng() * 1.9 );
			const lu = Math.cos( th ) * f * a0 * ( side ? 1 : stretch ), lw = Math.sin( th ) * f * b0;
			const x = cp[ 0 ] + ax * lu - az * lw, z = cp[ 2 ] + az * lu + ax * lw, s = 0.006 + rng() * rng() * 0.024;
			const m = new Mesh( this._lumps()[ ( i + 1 ) & 3 ], this.mats.dirt );
			m.matrixAutoUpdate = false; m.frustumCulled = false; m.castShadow = true;
			m.matrix.compose( new Vector3( x, gY( x, z ) + s * 0.35, z ), new Quaternion().setFromEuler( new Euler( rng() * 3, rng() * 6, rng() * 3 ) ), new Vector3( s, s * 0.7, s * 0.9 ) );
			m.matrixWorldNeedsUpdate = true;
			this.group.add( m );
			this.crater.push( m );

		}

		// the grass inside is pressed down
		const gm = this._grassMat();
		if ( gm ) gm.uniforms.flatDisc.value.set( cp[ 0 ], cp[ 2 ], Math.max( 0.9, 1.1 * ( this.nearR || 0.6 ) + 0.3 ), 0 );
		if ( gm ) gm.uniforms.clearDisc.value.set( cp[ 0 ] + ax * 0.3 * a0 * ( stretch - 1 ), cp[ 2 ] + az * 0.3 * a0 * ( stretch - 1 ), Math.max( a0, b0 ) * 1.25 * ( side ? 1 : 0.85 * stretch ), 1 + ( res.seed % 997 ) / 997 );

	}

	_grassMat() {

		const g = this.field.vegetation && this.field.vegetation.grass;
		const m = g && g.meshes && g.meshes[ 0 ] && g.meshes[ 0 ].material;
		return m && m.uniforms && m.uniforms.clearDisc && m.uniforms.flatDisc ? m : null;

	}

	// where the tracking cameras look while the pieces move: the main body of the debris and the divot, not the one fin
	// that sailed 20 m
	framing() {

		if ( ! this.active || ! this.nearC ) return null;
		const L = Math.max( 0.3, 1.3 * this.nearR );
		// the chase camera stands about 0.55 m off the wreck whatever its size: its distance is max( 2.5, 4 L ) times this scale
		if ( this.chaseScale ) this.field.cameras.chase.dist = this.chaseScale * 0.45 / Math.max( 2.5, 4 * L );
		// the velocity the cameras read: a slow sink toward the ground down range, so the ground operator stays on a tight lens
		// and the chase camera looks down on the debris from behind instead of skimming the grass
		const tr = this._travel();
		return { pos: new Vector3( this.nearC.x, this.nearC.y, this.nearC.z ), length: L, vel: new Vector3( Math.cos( tr.az ) * 1.6, - 4.2, Math.sin( tr.az ) * 1.6 ) };

	}

	// F: the flight; pos, quat: the rocket pose the field is about to use (replaced while the breakup runs); returns true while active
	drive( F, sdt, pos, quat ) {

		const res = F.result.breakup;
		if ( ! res ) return false;
		if ( this.warmed !== res ) this.warm( res );
		const t0 = F.landedAt - ( res.rewound || 0 );
		if ( ! this.started ) {

			if ( F.t < t0 - 1e-9 ) return false;
			const gy = this.field.terrainData ? this.field.terrainData.heightAt( pos.x, pos.z ) : 0;
			this.rocketPos = pos.clone(); this.rocketQuat = quat.clone();
			this.build( res, this.field.model, gy );
			// the chase camera swings in on the wreck: half its usual standoff, held until the crash is cleared
			this.chaseScale = this.field.cameras.chase.dist;
			this.field.cameras.chase.dist = this.chaseScale * 0.35; // refined each frame in framing()
			this.started = true;
			this.t = Math.max( 0, F.t - t0 );
			this.puffed = false;
			this.active = true;

		} else this.t += sdt;
		pos.copy( this.rocketPos ); quat.copy( this.rocketQuat );
		this.field.rocket.setPose( this.rocketPos, this.rocketQuat );
		this.pose( this.t );
		return true;

	}

	// poses of every body at breakup time t, in the world: arrays x (3), q (4)
	bodyPose( i, t, outX, outQ ) {

		const T = this.res.track, f = Math.min( T.n - 1, Math.max( 0, t / T.dt ) ), a = Math.floor( f ), b = Math.min( T.n - 1, a + 1 ), k = f - a, nb = T.nb, d = T.data;
		const oa = a * nb * 7 + i * 7, ob = b * nb * 7 + i * 7;
		for ( let c = 0; c < 3; c ++ ) outX[ c ] = d[ oa + c ] + ( d[ ob + c ] - d[ oa + c ] ) * k;
		const sg = d[ oa + 3 ] * d[ ob + 3 ] + d[ oa + 4 ] * d[ ob + 4 ] + d[ oa + 5 ] * d[ ob + 5 ] + d[ oa + 6 ] * d[ ob + 6 ] < 0 ? - 1 : 1;
		let l = 0;
		for ( let c = 0; c < 4; c ++ ) { outQ[ c ] = d[ oa + 3 + c ] + ( sg * d[ ob + 3 + c ] - d[ oa + 3 + c ] ) * k; l += outQ[ c ] * outQ[ c ]; }
		l = 1 / Math.sqrt( l );
		for ( let c = 0; c < 4; c ++ ) outQ[ c ] *= l;
		outX[ 1 ] += this.groundY;

	}

	pose( t ) {

		const res = this.res, A = this.field.rocket, X = [ 0, 0, 0 ], Q = [ 0, 0, 0, 1 ];
		A.group.updateMatrixWorld( true );
		_g.copy( A.group.matrixWorld ); _gi.copy( _g ).invert();
		this.min = Infinity; this.bad = 0; this.below = 0;
		let cx = 0, cy = 0, cz = 0, nc = 0;
		const pts = [];
		for ( const p of this.pieces ) {

			this.bodyPose( p.body, t, X, Q );
			if ( ! Number.isFinite( X[ 0 ] + X[ 1 ] + X[ 2 ] + Q[ 0 ] + Q[ 1 ] + Q[ 2 ] + Q[ 3 ] ) ) { this.bad ++; continue; }
			_p.set( X[ 0 ], X[ 1 ], X[ 2 ] ); _q.set( Q[ 0 ], Q[ 1 ], Q[ 2 ], Q[ 3 ] );
			cx += X[ 0 ]; cy += X[ 1 ]; cz += X[ 2 ]; nc ++; pts.push( X[ 0 ], X[ 1 ], X[ 2 ] );
			if ( p.slot ) {

				// the layer lines follow this piece: its own axis and its model origin in the world
				const com = res.bodies[ p.body ].com;
				p.slot.axis.set( 0, 1, 0 ).applyQuaternion( _q );
				p.slot.origin.set( - com[ 0 ], - com[ 1 ], - com[ 2 ] ).applyQuaternion( _q ).add( _p );

			}
			if ( p.part ) {

				// part frame -> model (flight matrix) -> body rest frame (minus its centre) -> world through the body pose
				const part = A.parts.get( p.partId );
				if ( ! part ) continue;
				const com = res.bodies[ p.body ].com;
				_m.compose( _p, _q, _one );
				_fm.makeTranslation( - com[ 0 ], - com[ 1 ], - com[ 2 ] );
				_m.multiply( _fm );
				_fm.fromArray( part.part.assembled );
				const h = part.part.flight && part.part.flight.hinge;
				if ( h ) A._flightMatrix( part.part, _fm );
				_m.multiply( _fm );
				const local = new Matrix4().multiplyMatrices( _gi, _m );
				A.setPartPose( p.partId, local );
				this._lowest( part.part.positions, _m, p );
				const c = part.mesh.matrix; void c;

			} else {

				_m.compose( _p, _q, _one );
				p.mesh.matrix.copy( _m );
				for ( const x of p.extras || [] ) { x.matrix.copy( _m ); x.matrixWorldNeedsUpdate = true; }
				p.mesh.matrixWorldNeedsUpdate = true;
				this._lowest( p.verts, _m, p, true );
				if ( p.mat.uniforms && p.mat.uniforms.axis ) { /* layer lines follow the piece */ }

			}

		}

		if ( nc ) {

			const c = this.centroid || ( this.centroid = new Vector3() );
			c.set( cx / nc, cy / nc, cz / nc );
			let r = 0;
			for ( let i = 0; i < pts.length; i += 3 ) r = Math.max( r, Math.hypot( pts[ i ] - c.x, pts[ i + 1 ] - c.y, pts[ i + 2 ] - c.z ) );
			this.extent = r + 0.12;
			// the main body of the debris: everything within 3 m of the contact point, with the divot itself, for the cameras
			const cp = res.soil.contactPoint || [ 0, 0, 0 ];
			let nx = cp[ 0 ], ny = this.groundY + 0.05, nz = cp[ 2 ], nn = 1;
			const keep = [];
			for ( let i = 0; i < pts.length; i += 3 ) if ( Math.hypot( pts[ i ] - cp[ 0 ], pts[ i + 2 ] - cp[ 2 ] ) < 3 ) { nx += pts[ i ]; ny += pts[ i + 1 ]; nz += pts[ i + 2 ]; nn ++; keep.push( i ); }
			const nc2 = this.nearC || ( this.nearC = new Vector3() );
			nc2.set( nx / nn, ny / nn, nz / nn );
			let nr = 0.15;
			for ( const i of keep ) nr = Math.max( nr, Math.hypot( pts[ i ] - nc2.x, pts[ i + 1 ] - nc2.y, pts[ i + 2 ] - nc2.z ) );
			this.nearR = nr;
			const gm2 = this._grassMat();
			if ( gm2 ) gm2.uniforms.flatDisc.value.set( cp[ 0 ], cp[ 2 ], Math.max( 0.9, 1.1 * nr + 0.3 ), 0 );

		}

		// shards and clods
		const tAbs = t;
		for ( const s of this.shards ) {

			const tr = s.s.track, dt = res.track.dt, k = Math.floor( Math.max( 0, tAbs - s.s.t ) / dt );
			const i = Math.min( k, tr.length / 3 - 1 );
			const live = tAbs >= s.s.t;
			s.mesh.visible = live;
			if ( ! live ) continue;
			const sec = Math.max( 0, tAbs - s.s.t );
			_p.set( tr[ i * 3 ], tr[ i * 3 + 1 ] + this.groundY, tr[ i * 3 + 2 ] );
			const moving = i < tr.length / 3 - 1 && ( Math.abs( tr[ i * 3 + 1 ] - tr[ Math.min( tr.length / 3 - 1, i + 3 ) * 3 + 1 ] ) > 1e-5 );
			const spin = moving ? sec : Math.min( sec, 0.4 );
			_q.setFromAxisAngle( _p.clone().set( s.s.spin[ 0 ], s.s.spin[ 1 ], s.s.spin[ 2 ] ).normalize(), Math.hypot( ...s.s.spin ) * spin * 0.2 );
			_m.compose( _p, _q, _fm.makeScale( s.size, s.size * 0.3, s.size * 0.7 ) && new Vector3( s.size, s.size * 0.3, s.size * 0.7 ) );
			s.mesh.matrix.copy( _m ); s.mesh.matrixWorldNeedsUpdate = true;
			this.min = Math.min( this.min, tr[ i * 3 + 1 ] );

		}

		const t0 = res.soil.firstContactT || 0;
		for ( const c of this.clods ) {

			const live = t >= t0;
			c.mesh.visible = live;
			if ( ! live ) continue;
			const f = Math.max( 0, ( t - c.t0 ) * 120 ), i = Math.min( Math.floor( f ), c.tr.length / 3 - 2 ), k = Math.min( 1, f - i );
			const o = i * 3;
			_p.set( c.tr[ o ] + ( c.tr[ o + 3 ] - c.tr[ o ] ) * k, c.tr[ o + 1 ] + ( c.tr[ o + 4 ] - c.tr[ o + 1 ] ) * k + this.groundY, c.tr[ o + 2 ] + ( c.tr[ o + 5 ] - c.tr[ o + 2 ] ) * k );
			const tf = Math.min( Math.max( 0, t - c.t0 ), c.rest / 240 );
			_q.setFromAxisAngle( c.axis, tf * c.rate );
			if ( c.qRest ) {

				// tumbling in flight, then settling into its resting pose over the last part of the travel
				const w = Math.min( 1, Math.max( 0, tf / Math.max( 1e-3, c.rest / 240 ) ) ), ws = Math.max( 0, ( w - 0.6 ) / 0.4 );
				_q.slerp( c.qRest, ws * ws * ( 3 - 2 * ws ) );
				_p.y += c.lift * ws;

			}

			_m.compose( _p, _q, _s.set( c.size * c.sx, c.size * c.sy, c.size * c.sz ) );
			c.mesh.matrix.copy( _m ); c.mesh.matrixWorldNeedsUpdate = true;

		}

		if ( ! this.puffed && t >= t0 ) {

			this.puffed = true;
			const cp = res.soil.contactPoint || [ 0, 0, 0 ];
			const tr = this._travel(), rr = mulberry32( ( res.seed ^ 0x2545f491 ) >>> 0 );
			// soil dust, sized by the energy the soil took (a bigger hit lifts a bigger cloud), thrown down range with the ejecta,
			// rising a little as it is warmed and loosened, then drifting with the wind (the smoke solver relaxes it to the wind
			// over about a second) and thinning over 2 to 4 s. Tinted soil brown grey in the smoke shader.
			const soilJ = Math.max( 0, res.energy.soil );
			const sz = Math.min( 2.4, Math.max( 0.9, 0.6 + 0.12 * Math.sqrt( soilJ + 1 ) ) );
			const smoke = this.field.smoke, v = new Vector3(), pp = new Vector3();
			const n = Math.round( 30 + Math.min( 40, 0.8 * tr.sp ) );
			for ( let i = 0; i < n; i ++ ) {

				const a = rr() < 0.3 + 0.6 * ( 1 - tr.lean ) ? rr() * Math.PI * 2 : tr.az + 0.5 * this._gauss( rr ), k = 0.25 + rr();
				const sp = ( 0.6 + 0.1 * tr.sp ) * k;
				v.set( Math.cos( a ) * sp, 0.3 + rr() * 0.08 * tr.sp, Math.sin( a ) * sp );
				pp.set( cp[ 0 ] + Math.cos( a ) * 0.04, this.groundY + 0.02 + rr() * 0.05, cp[ 2 ] + Math.sin( a ) * 0.04 );
				this.puffs.push( smoke.puffs[ smoke.head ] );
				smoke._spawn( pp, v, { life: 2.0 + rr() * 2.0, r0: 0.04 * sz, r1: ( 0.55 + rr() * 0.6 ) * sz, dens: 0.9 + rr() * 0.4, hot: 0.5, dust: true } );

			}

		}

	}

	_lowest( verts, m, p, flat = false ) {

		const e = m.elements, n = verts.length / 3;
		let lo = Infinity;
		const stride = flat ? 1 : Math.max( 1, Math.floor( n / 4000 ) );
		for ( let i = 0; i < n; i += stride ) {

			const y = e[ 1 ] * verts[ i * 3 ] + e[ 5 ] * verts[ i * 3 + 1 ] + e[ 9 ] * verts[ i * 3 + 2 ] + e[ 13 ];
			if ( y < lo ) lo = y;

		}

		p.lowest = lo;
		if ( lo < this.min ) this.min = lo;

	}

	// numbers for the test: lowest world height of any fragment, count of pieces, NaN poses
	report() {

		const res = this.res;
		const fr = new Set();
		if ( res ) for ( const p of this.pieces ) { const k = res.fragments.findIndex( ( f ) => f.members.includes( p.body ) ); if ( k >= 0 ) fr.add( k ); }
		return { fragmentsShown: fr.size, pieces: this.pieces.length, shards: this.shards.length, clods: this.clods.length, lowest: this.min, bad: this.bad, t: this.t, physicsFragments: res ? res.fragmentCount : 0, groundY: this.groundY, rested: res ? res.atRest : false };

	}

}
