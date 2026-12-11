import { Mesh, Group, Matrix4, Vector3, Quaternion } from '../engine/index.js';
import { BufferGeometry, BufferAttribute, Float32BufferAttribute, BoxGeometry } from '../engine/geometry/index.js';
import { standard } from './materials/Materials.js';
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

const ZERO_MAT = [ 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1 ];
const _m = new Matrix4(), _p = new Vector3(), _q = new Quaternion(), _one = new Vector3( 1, 1, 1 ), _g = new Matrix4(), _gi = new Matrix4(), _fm = new Matrix4();

const vkey = ( x, y, z ) => Math.round( x * 2e6 ) + ',' + Math.round( y * 2e6 ) + ',' + Math.round( z * 2e6 );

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

		const A = this.field.rocket;
		for ( const p of this.pieces ) {

			if ( p.part ) A.setPartPose( p.partId, null );
			if ( p.mesh ) { this.group.remove( p.mesh ); p.mesh.geometry.dispose(); }

		}

		for ( const id of this.hidden || [] ) A.setPartPose( id, null );
		for ( const s of this.shards ) this.group.remove( s.mesh );
		for ( const c of this.clods ) this.group.remove( c.mesh );
		this.pieces = []; this.shards = []; this.clods = []; this.hidden = [];
		this.active = false; this.started = false; this.res = null; this.t = 0;
		this.group.visible = true;

	}

	// ------------------------------------------------------------------------------------------ build

	// result: FlightResult.breakup; groundY: terrain height at the contact point
	build( res, model, groundY ) {

		this.clear();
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
		// which body renders each body: zones joined by an unbroken, uncrushed layer joint draw as one
		const rep = bodies.map( ( _, i ) => i );
		const find = ( i ) => { while ( rep[ i ] !== i ) { rep[ i ] = rep[ rep[ i ] ]; i = rep[ i ]; } return i; };
		for ( const j of joints ) {

			if ( j.broken ) continue;
			if ( j.type === 'layer' && j.stroke < 0.001 ) rep[ find( j.b ) ] = find( j.a );
			if ( j.type === 'fin' ) rep[ find( j.b ) ] = find( j.a );

		}

		const repOf = ( i ) => find( i );
		const squash = ( i ) => {

			// shortening of the piece at its lower and upper joint (crush), m
			let lo = 0, hi = 0;
			const members = bodies.map( ( _, k ) => k ).filter( ( k ) => repOf( k ) === i && bodies[ k ].kind !== 'fin' );
			const yMin = Math.min( ...members.map( ( k ) => bodies[ k ].y0 ) ), yMax = Math.max( ...members.map( ( k ) => bodies[ k ].y1 ) );
			for ( const j of joints ) {

				if ( j.type === 'fin' ) continue;
				if ( members.includes( j.b ) && ! members.includes( j.a ) ) lo = Math.max( lo, j.stroke );
				if ( members.includes( j.a ) && ! members.includes( j.b ) ) hi = Math.max( hi, j.stroke );

			}

			return { lo, hi, yMin, yMax };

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
			if ( reps.length === 1 ) { this.pieces.push( { part: true, partId: part.id, body: reps[ 0 ] } ); continue; }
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
			if ( best >= 0 ) this.pieces.push( { part: true, partId: part.id, body: repOf( best ) } );

		}

		this._shards();
		this._clods();
		this.pieceCount = this.pieces.length;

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
			const sq = b.kind === 'fin' ? { lo: 0, hi: 0, yMin: 0, yMax: 1 } : squash( pc.rep );
			const pos = [], nor = [];
			const edgeCount = new Map();
			const ek = ( a, c ) => a.k + '>' + c.k;
			for ( const t of pc.tris ) for ( let e = 0; e < 3; e ++ ) edgeCount.set( ek( t[ e ], t[ ( e + 1 ) % 3 ] ), ( edgeCount.get( ek( t[ e ], t[ ( e + 1 ) % 3 ] ) ) || 0 ) + 1 );
			const boundary = [];
			for ( const t of pc.tris ) for ( let e = 0; e < 3; e ++ ) { const a = t[ e ], c = t[ ( e + 1 ) % 3 ]; if ( ! edgeCount.has( ek( c, a ) ) ) boundary.push( [ a, c ] ); }
			const sqY = ( v ) => v;
			const warp = ( v ) => {

				if ( sq.lo === 0 && sq.hi === 0 ) return [ v.x, v.y, v.z ];
				const len = sq.yMax - sq.yMin, u = Math.min( 1, Math.max( 0, ( v.y - sq.yMin ) / len ) );
				const rr = Math.hypot( v.x, v.z );
				if ( rr > rAt( v.y ) + 0.6e-3 ) return [ v.x, v.y, v.z ]; // fins and other attachments keep their shape
				const ny = sq.yMin + sq.lo / 2 + u * ( len - sq.lo / 2 - sq.hi / 2 );
				const bulge = 1 + 0.45 * ( ( sq.lo + sq.hi ) / 2 / len ) * Math.sin( Math.PI * u );
				return [ v.x * bulge, ny, v.z * bulge ];

			};

			void sqY;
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

			const rel = ( v ) => { const w = W( v ); return [ w[ 0 ] - com[ 0 ], w[ 1 ] - com[ 1 ], w[ 2 ] - com[ 2 ] ]; };
			const stats = loops.map( ( lp ) => { let mr = 0; for ( const v of lp ) mr += Math.hypot( v.x, v.z ); return { lp, mr: mr / lp.length, minY: Math.min( ...lp.map( ( v ) => v.y ) ), maxY: Math.max( ...lp.map( ( v ) => v.y ) ) }; } );
			const used = new Set();
			// annulus: outer loop with an inner loop at the same height near the axis
			for ( const o of stats ) {

				if ( used.has( o ) ) continue;
				const inner = stats.find( ( q ) => q !== o && ! used.has( q ) && Math.abs( q.minY - o.minY ) < 3e-3 && q.mr < o.mr && q.mr > 0.3 * o.mr && o.lp.length > 8 );
				if ( inner ) {

					used.add( o ); used.add( inner );
					const ang = ( v ) => Math.atan2( v.z, v.x );
					const sortLoop = ( lp ) => { const a = lp.map( ( v ) => ( { v, a: ang( v ) } ) ); let s = 0; for ( let i = 1; i < a.length; i ++ ) if ( a[ i ].a < a[ s ].a ) s = i; return a.slice( s ).concat( a.slice( 0, s ) ); };
					const ao = sortLoop( o.lp ), ai = sortLoop( inner.lp );
					const unwrap = ( arr ) => { let prev = arr[ 0 ].a; for ( let i = 1; i < arr.length; i ++ ) { while ( arr[ i ].a < prev - 1e-9 ) arr[ i ].a += 2 * Math.PI; prev = arr[ i ].a; } };
					unwrap( ao ); unwrap( ai );
					let i = 0, k = 0;
					const nO = ao.length, nI = ai.length;
					while ( i < nO || k < nI ) {

						const co = ao[ i % nO ], ci = ai[ k % nI ];
						const nextO = i < nO ? ( i + 1 < nO ? ao[ i + 1 ].a : ao[ 0 ].a + 2 * Math.PI ) : Infinity, nextI = k < nI ? ( k + 1 < nI ? ai[ k + 1 ].a : ai[ 0 ].a + 2 * Math.PI ) : Infinity;
						if ( i < nO && ( nextO <= nextI || k >= nI ) ) { addTri( rel( co.v ), rel( ao[ ( i + 1 ) % nO ].v ), rel( ci.v ) ); i ++; } else { addTri( rel( ci.v ), rel( ao[ i % nO ].v ), rel( ai[ ( k + 1 ) % nI ].v ) ); k ++; }

					}

				}

			}

			for ( const o of stats ) {

				if ( used.has( o ) ) continue;
				// single loop: fan from its centre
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
			const mat = entry.mat; // the part's own material: its pipeline is already compiled, so the pieces never pop in
			const mesh = new Mesh( g, mat );
			mesh.name = part.id + '#' + pc.rep;
			mesh.castShadow = true; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.frustumCulled = false;
			this.group.add( mesh );
			const verts = new Float32Array( pos );
			this.pieces.push( { part: false, partId: part.id, body: pc.rep, mesh, mat, verts, tris: pos.length / 9, caps: loops.length } );

		}

	}

	// a seeded random walk of whole layer offsets around the circumference: the crack steps up and down the print layers
	_walk( rng, lh, r ) {

		const n = Math.max( 24, Math.round( ( 2 * Math.PI * r ) / 0.0025 ) );
		const w = new Array( n );
		let o = 0;
		const K = 6;
		const slant = ( rng() - 0.5 ) * 2 * Math.min( K, 4 ), ph = rng() * Math.PI * 2;
		for ( let i = 0; i < n; i ++ ) {

			if ( rng() < 0.45 ) o += rng() < 0.5 ? - 1 : 1; else if ( rng() < 0.12 ) o += rng() < 0.5 ? - 3 : 3;
			o = Math.max( - K, Math.min( K, o ) );
			w[ i ] = Math.round( o + slant * Math.cos( ( i / n ) * Math.PI * 2 - ph ) );

		}

		return w;

	}

	// ------------------------------------------------------------------------------------------ debris and dirt

	_shards() {

		const res = this.res;
		const geo = new BoxGeometry( 1, 1, 1 );
		for ( const s of res.shards ) {

			const mesh = new Mesh( geo, this.shardMat || ( this.shardMat = standard( { color: 0xe9e6dc, roughness: 0.6, metalness: 0 } ) ) );
			mesh.matrixAutoUpdate = false; mesh.frustumCulled = false; mesh.castShadow = true;
			this.group.add( mesh );
			this.shards.push( { mesh, s, size: s.size } );

		}

	}

	_clods() {

		const res = this.res, rng = mulberry32( ( res.seed ^ 0x7f4a7c15 ) >>> 0 );
		const e = res.energy, soilJ = Math.max( 0, e.soil ), c = res.soil.contactPoint || [ 0, 0, 0 ];
		const n = Math.max( 4, Math.min( 70, Math.round( 5 * Math.sqrt( soilJ ) ) ) );
		const vmax = Math.max( 1.5, Math.min( 9, 0.28 * res.impact.speed ) );
		const geo = new BoxGeometry( 1, 1, 1 );
		for ( let i = 0; i < n; i ++ ) {

			const size = 0.003 + rng() * rng() * 0.012;
			const az = rng() * Math.PI * 2, el = 0.5 + rng() * 0.8, sp = vmax * ( 0.25 + 0.75 * rng() );
			const mesh = new Mesh( geo, this.dirtMat || ( this.dirtMat = standard( { color: 0x3a2a1b, roughness: 0.95, metalness: 0 } ) ) );
			mesh.matrixAutoUpdate = false; mesh.frustumCulled = false; mesh.castShadow = true;
			this.group.add( mesh );
			// ballistic with one bounce at 0.2, then it sticks; computed analytically per query
			const v = [ Math.cos( az ) * Math.cos( el ) * sp, Math.sin( el ) * sp, Math.sin( az ) * Math.cos( el ) * sp ];
			const jitter = 0.01 + rng() * 0.02;
			this.clods.push( { mesh, size, p0: [ c[ 0 ] + Math.cos( az ) * jitter, 0.004, c[ 2 ] + Math.sin( az ) * jitter ], v, spin: [ ( rng() - 0.5 ) * 20, ( rng() - 0.5 ) * 20, ( rng() - 0.5 ) * 20 ], t0: res.soil.firstContactT || 0 } );

		}

	}

	_clodAt( c, t ) {

		const g = 9.80665, tt = Math.max( 0, t - c.t0 );
		const p = c.p0.slice(), v = c.v.slice();
		let rest = 0;
		let x = p[ 0 ], y = p[ 1 ], z = p[ 2 ];
		let vx = v[ 0 ], vy = v[ 1 ], vz = v[ 2 ], left = tt;
		const r = c.size / 2;
		for ( let b = 0; b < 4 && left > 0; b ++ ) {

			const disc = vy * vy + 2 * g * ( y - r );
			const tf = disc > 0 ? ( vy + Math.sqrt( disc ) ) / g : 0;
			if ( left < tf ) { x += vx * left; z += vz * left; y += vy * left - 0.5 * g * left * left; left = 0; break; }
			x += vx * tf; z += vz * tf; y = r; left -= tf;
			vy = 0.2 * ( - ( vy - g * tf ) ); vx *= 0.6; vz *= 0.6;
			if ( vy < 0.4 ) { vy = 0; rest = 1; break; }

		}

		if ( rest ) { const sl = Math.min( left, 0.15 ); x += vx * sl; z += vz * sl; y = r; }
		return [ x, Math.max( y, r ), z, tt ];

	}

	// ------------------------------------------------------------------------------------------ per frame

	// F: the flight; pos, quat: the rocket pose the field is about to use (replaced while the breakup runs); returns true while active
	drive( F, sdt, pos, quat ) {

		const res = F.result.breakup;
		if ( ! res ) return false;
		const t0 = F.landedAt - ( res.rewound || 0 );
		if ( ! this.started ) {

			if ( F.t < t0 - 1e-9 ) return false;
			this.started = true;
			const gy = this.field.terrainData ? this.field.terrainData.heightAt( pos.x, pos.z ) : 0;
			this.rocketPos = pos.clone(); this.rocketQuat = quat.clone();
			this.build( res, this.field.model, gy );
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
		for ( const p of this.pieces ) {

			this.bodyPose( p.body, t, X, Q );
			if ( ! Number.isFinite( X[ 0 ] + X[ 1 ] + X[ 2 ] + Q[ 0 ] + Q[ 1 ] + Q[ 2 ] + Q[ 3 ] ) ) { this.bad ++; continue; }
			_p.set( X[ 0 ], X[ 1 ], X[ 2 ] ); _q.set( Q[ 0 ], Q[ 1 ], Q[ 2 ], Q[ 3 ] );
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
				p.mesh.matrixWorldNeedsUpdate = true;
				this._lowest( p.verts, _m, p, true );
				if ( p.mat.uniforms && p.mat.uniforms.axis ) { /* layer lines follow the piece */ }

			}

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
			const q = this._clodAt( c, t );
			_p.set( q[ 0 ], q[ 1 ] + this.groundY, q[ 2 ] );
			_q.setFromAxisAngle( new Vector3( c.spin[ 0 ], c.spin[ 1 ], c.spin[ 2 ] ).normalize(), Math.min( q[ 3 ], 0.8 ) * 8 );
			_m.compose( _p, _q, new Vector3( c.size, c.size * 0.8, c.size ) );
			c.mesh.matrix.copy( _m ); c.mesh.matrixWorldNeedsUpdate = true;

		}

		if ( ! this.puffed && t >= t0 ) {

			this.puffed = true;
			const cp = res.soil.contactPoint || [ 0, 0, 0 ];
			const base = new Vector3( cp[ 0 ], this.groundY + 0.01, cp[ 2 ] );
			// a low soil puff: small, short-lived, thrown out along the grass (the ejection-charge burst is far too big)
			const smoke = this.field.smoke, v = new Vector3(), pp = new Vector3();
			const n = Math.round( 10 + Math.min( 30, 0.7 * res.impact.speed ) ), sp = 0.4 + 0.05 * res.impact.speed, rr = mulberry32( ( res.seed ^ 0x2545f491 ) >>> 0 );
			for ( let i = 0; i < n; i ++ ) {

				const a = rr() * Math.PI * 2, k = 0.3 + rr();
				v.set( Math.cos( a ) * sp * k, 0.15 + rr() * 0.5 * sp * 0.4, Math.sin( a ) * sp * k );
				pp.copy( base ).add( new Vector3( Math.cos( a ) * 0.02, rr() * 0.03, Math.sin( a ) * 0.02 ) );
				smoke._spawn( pp, v, { life: 1.6 + rr() * 1.2, r0: 0.015, r1: 0.06 + rr() * 0.09, dens: 0.3, hot: 0 } );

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
