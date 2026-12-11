// The whole import as plain functions: parse, weld, split, analyse, classify, assemble, flight state, spec, problems.
// Runs in the worker in the browser and directly in Node tests.
import { parseFile, mergeSoups, sha256Hex } from './parse.js';
import { weld, components, componentStats, rejectOutliers, groupComponents } from './topology.js';
import { extractGeom, analyzePart, classifyParts, massProps, chooseFrame, findBulkhead, findBayonet, refitFin, validateFins } from './analyze.js';
import { endDescriptor } from './ends.js';
import { assembleStack, assembleRest, normalizeFrame, copyGroups, CONF_MIN } from './assemble.js';
import { detectRemovable, detectHinges } from './flight.js';
import { deriveSpec } from './spec.js';
import { findProblems } from './problems.js';
import { DEFAULT_PRINT, LOCAL_DENSITIES, partMass } from './mass.js';
import { identity, invertRigid, apply } from './mat.js';

const tick = () => new Promise( r => setTimeout( r, 0 ) );

/** Plain-object copy of the profile features that survives structured cloning. */
function slimFeat( f ) { return f ? JSON.parse( JSON.stringify( f ) ) : null; }

function compFacts( verts, tris, comp, ci ) {

	const g = extractGeom( verts, tris, comp.order, comp.start[ ci ], comp.start[ ci + 1 ] );
	const mp = massProps( g.pos, g.idx );
	return { g, mp };

}

/** Try to cut a many-component group into a hub plus n repeated elongated clusters (landing legs on a ring). */
function splitGroup( members, edges, stats, comp ) {

	if ( members.length < 8 ) return null;
	let tot = 0, maxT = 0;
	for ( const c of members ) { tot += stats.triCount[ c ]; maxT = Math.max( maxT, stats.triCount[ c ] ); }
	if ( maxT > 0.35 * tot ) return null;
	const inG = new Set( members ), adj = new Map( members.map( c => [ c, new Set() ] ) );
	for ( const [ a, b ] of edges ) if ( inG.has( a ) && inG.has( b ) ) { adj.get( a ).add( b ); adj.get( b ).add( a ); }
	const byDeg = members.slice().sort( ( a, b ) => adj.get( b ).size - adj.get( a ).size || stats.triCount[ b ] - stats.triCount[ a ] );
	const ext = c => Math.max( stats.bb[ c * 6 + 3 ] - stats.bb[ c * 6 ], stats.bb[ c * 6 + 4 ] - stats.bb[ c * 6 + 1 ], stats.bb[ c * 6 + 5 ] - stats.bb[ c * 6 + 2 ] );
	let gLo = [ Infinity, Infinity, Infinity ], gHi = [ - Infinity, - Infinity, - Infinity ];
	for ( const c of members ) for ( let k = 0; k < 3; k ++ ) { gLo[ k ] = Math.min( gLo[ k ], stats.bb[ c * 6 + k ] ); gHi[ k ] = Math.max( gHi[ k ], stats.bb[ c * 6 + 3 + k ] ); }
	const gExt = Math.max( gHi[ 0 ] - gLo[ 0 ], gHi[ 1 ] - gLo[ 1 ], gHi[ 2 ] - gLo[ 2 ] );
	for ( let K = 1; K <= 3; K ++ ) {

		const hubs = new Set( byDeg.slice( 0, K ) );
		const seen = new Set( hubs ), clusters = [];
		for ( const c of members ) {

			if ( seen.has( c ) ) continue;
			const st = [ c ], cl = [];
			seen.add( c );
			while ( st.length ) { const x = st.pop(); cl.push( x ); for ( const y of adj.get( x ) ) if ( ! seen.has( y ) ) { seen.add( y ); st.push( y ); } }
			clusters.push( cl );

		}

		const info = clusters.map( cl => {

			let t = 0, lo = [ Infinity, Infinity, Infinity ], hi = [ - Infinity, - Infinity, - Infinity ];
			for ( const c of cl ) { t += stats.triCount[ c ]; for ( let k = 0; k < 3; k ++ ) { lo[ k ] = Math.min( lo[ k ], stats.bb[ c * 6 + k ] ); hi[ k ] = Math.max( hi[ k ], stats.bb[ c * 6 + 3 + k ] ); } }
			return { cl, t, ext: Math.max( hi[ 0 ] - lo[ 0 ], hi[ 1 ] - lo[ 1 ], hi[ 2 ] - lo[ 2 ] ) };

		} ).filter( c => c.cl.length >= 4 && c.ext >= 0.6 * gExt );
		if ( info.length < 2 ) continue;
		info.sort( ( a, b ) => b.t - a.t );
		const ref = info[ 0 ];
		const legs = info.filter( c => Math.abs( c.t - ref.t ) <= 0.03 * ref.t );
		if ( legs.length < 2 ) continue;
		const legSet = new Set();
		for ( const l of legs ) for ( const c of l.cl ) legSet.add( c );
		const hubComps = members.filter( c => ! legSet.has( c ) );
		return { legs: legs.map( l => l.cl ), hub: hubComps };

	}

	return null;

}

function trisOf( comp, list ) {

	const out = [];
	for ( const c of list ) for ( let k = comp.start[ c ]; k < comp.start[ c + 1 ]; k ++ ) out.push( comp.order[ k ] );
	return Uint32Array.from( out );

}

export async function buildModel( files, { onProgress = () => {}, print = DEFAULT_PRINT, densities = LOCAL_DENSITIES, units } = {} ) {

	const prog = ( stage, f ) => onProgress( { stage, fraction: f } );
	const parsed = [];
	for ( let i = 0; i < files.length; i ++ ) {

		prog( 'parse', i / files.length );
		const f = files[ i ];
		const bytes = f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array( await f.arrayBuffer() );
		parsed.push( await parseFile( { name: f.name, bytes }, { onProgress: x => prog( 'parse', ( i + x ) / files.length ), units } ) );

	}

	const hashes = [];
	for ( const p of parsed ) hashes.push( await sha256Hex( p.bytes ) );
	const fileHash = hashes.length === 1 ? hashes[ 0 ] : await sha256Hex( new TextEncoder().encode( hashes.slice().sort().join( '|' ) ) );
	const unitScale = parsed[ 0 ].unitScale;
	const soup = parsed.length === 1 ? parsed[ 0 ].soup : mergeSoups( parsed.map( p => p.soup ) );
	for ( const p of parsed ) { p.soup = null; p.bytes = null; }
	prog( 'weld', 0 );
	await tick();
	const w = weld( soup );
	const comp = components( w.verts, w.tris, w.nVerts, w.nTris );
	const stats = componentStats( w.verts, w.tris, comp );
	const { outlier } = rejectOutliers( stats );
	prog( 'group', 0 );
	await tick();
	const grouping = groupComponents( w.verts, w.tris, comp, stats, outlier );
	const gid = grouping.gid;
	const nG = Math.max( - 1, ...gid ) + 1;
	const lists = Array.from( { length: nG }, () => [] );
	for ( let c = 0; c < comp.nComp; c ++ ) lists[ gid[ c ] ].push( c );

	// units of work: each group, or the hub and legs of a split group
	const work = [];
	for ( let g = 0; g < nG; g ++ ) {

		const members = lists[ g ];
		if ( outlier[ members[ 0 ] ] ) { work.push( { comps: members, outlier: true, sub: g } ); continue; }
		const split = splitGroup( members, grouping.edges, stats, comp );
		if ( split ) {

			work.push( { comps: split.hub, sub: g, kind: 'hub' } );
			for ( const l of split.legs ) work.push( { comps: l, sub: g, kind: 'leg', legs: split.legs.length } );

		} else work.push( { comps: members, sub: g } );

	}

	const parts = [], infos = [];
	let done = 0;
	for ( const u of work ) {

		prog( 'analyse', done ++ / work.length );
		if ( done % 8 === 0 ) await tick();
		const order = trisOf( comp, u.comps );
		if ( ! order.length ) continue; // an empty group left behind by merging
		const geom = extractGeom( w.verts, w.tris, order, 0, order.length );
		const a = analyzePart( geom );
		let bells = 0, bulkhead = null, bayonet = false;
		if ( a.axisym && a.prof ) {

			bulkhead = findBulkhead( a.prof, a.feat.rMax );
			bayonet = a.L < 1.6 * 2 * a.feat.rMax && findBayonet( a.prof );

		}

		// engine bells: a family of 6 or more similar hollow comps, each 15 to 45 % of the part's diameter
		if ( u.comps.length >= 8 && ! u.kind ) {

			const fam = new Map();
			for ( const c of u.comps ) { const k = Math.round( stats.triCount[ c ] / 20 ); fam.set( k, ( fam.get( k ) || [] ).concat( c ) ); }
			for ( const list of fam.values() ) {

				if ( list.length < 6 ) continue;
				const { g, mp } = compFacts( w.verts, w.tris, comp, list[ 0 ] );
				const ca = analyzePart( g );
				void mp;
				if ( ca.axisym && ca.feat && ca.feat.boreFrac > 0.5 && ca.feat.bore > 0.3 * ca.feat.rMax && 2 * ca.feat.rMax > 0.15 * a.extents[ 0 ] && 2 * ca.feat.rMax < 0.45 * a.extents[ 0 ] ) bells = Math.max( bells, list.length );

			}

		}

		if ( u.kind === 'leg' ) a.sub = 'leg';
		// leg internals: pins
		let compInfo = null;
		if ( u.kind === 'leg' ) {

			compInfo = [];
			const inv = invertRigid( a.display );
			for ( const c of u.comps ) {

				if ( stats.triCount[ c ] > 1500 ) continue;
				const { g, mp } = compFacts( w.verts, w.tris, comp, c );
				if ( mp.volume <= 0 ) continue;
				const fr = chooseFrame( mp, g.pos, g.idx );
				const ey = fr.ey;
				let lo = Infinity, hi = - Infinity, rm = 0;
				for ( let v = 0; v < g.pos.length; v += 3 ) {

					const dx = g.pos[ v ] - mp.centroid[ 0 ], dy = g.pos[ v + 1 ] - mp.centroid[ 1 ], dz = g.pos[ v + 2 ] - mp.centroid[ 2 ];
					const t = dx * ey[ 0 ] + dy * ey[ 1 ] + dz * ey[ 2 ];
					lo = Math.min( lo, t ); hi = Math.max( hi, t );
					rm = Math.max( rm, Math.hypot( dx - t * ey[ 0 ], dy - t * ey[ 1 ], dz - t * ey[ 2 ] ) );

				}

				const Lc = hi - lo, fill = mp.volume / ( Math.PI * rm * rm * Lc || 1 );
				const pin = fr.symErr < 0.1 && fill > 0.85 && Lc < 4 * 2 * rm && 2 * rm < 0.2 * a.extents[ 1 ];
				if ( pin ) compInfo.push( { pin: true, local: apply( inv, mp.centroid ), d: 2 * rm, L: Lc } );

			}

		}

		const vf = a.finInfo ? validateFins( a.finInfo, a.feat.rMax, a.prof.dy ) : null;
		a.finInfo = vf;
		infos.push( { a, comps: u.comps.length, fins: vf ? vf.fins.length : 0, bells, bulkhead, bayonet, copies: 1, hubLike: u.kind === 'hub', kind: u.kind, outlier: u.outlier } );
		parts.push( { u, a, compInfo } );

	}

	// copies: parts of the same size repeated (for gridfin / leg decisions)
	for ( const info of infos ) info.copies = infos.filter( o => Math.abs( o.a.triCount - info.a.triCount ) <= 0.01 * info.a.triCount + 1 && Math.abs( o.a.L - info.a.L ) <= 0.02 * info.a.L + 1e-5 ).length;
	const roles = classifyParts( infos.filter( i => ! i.outlier ) );
	let ri = 0;
	const model = { fileHash, fileName: files.map( f => f.name ).join( ', ' ), unitScale, parts: [], ignored: [], problems: [], fixes: [], spec: null };
	const counters = {};
	parts.forEach( ( p, i ) => {

		const info = infos[ i ], a = p.a;
		let role, conf, why;
		if ( info.outlier ) { role = 'unknown'; conf = 0; why = 'outlier'; } else { ( { role, confidence: conf, why } = roles[ ri ++ ] ); }
		if ( p.u.kind === 'leg' ) { role = 'leg'; conf = 0.6; why = 'one of ' + p.u.legs + ' repeated elongated clusters on a hub'; }
		if ( p.u.kind === 'hub' && role !== 'ring' ) { why += '; hub of a split assembly'; if ( role === 'unknown' ) role = 'ring'; }
		if ( a.axisym === false && role === 'fin' ) refitFin( a );
		const id = 'p' + i;
		counters[ role ] = ( counters[ role ] || 0 ) + 1;
		const sym = null;
		const part = {
			id, name: role + ' ' + counters[ role ], role, triCount: a.triCount,
			positions: a.pos, normals: a.normals, indices: a.idx, display: a.display, assembled: new Float32Array( a.display ), confidence: 0,
			volume: a.volume, area: a.area, centroid: a.centroid, symmetry: sym, flight: { removed: false, hinge: null },
			meta: {
				L: a.L, axisym: a.axisym, feat: slimFeat( a.feat ), prof: a.prof ? { nb: a.prof.nb, dy: a.prof.dy, rMed: a.prof.rMed, rIn: a.prof.rIn } : null,
				inertia: a.inertia, widths: a.widths, fill: a.fill, planar: a.planar, extents: a.extents, fin: a.fin || null,
				finInfo: null, roleConfidence: conf, why, bells: info.bells, bulkhead: !! info.bulkhead, bayonet: info.bayonet, comps: info.comps,
				subassembly: p.u.sub, compInfo: p.compInfo, placed: false, symErr: a.symErr, sym: a.sym
			}
		};
		if ( a.finInfo ) part.meta.finInfo = a.finInfo;

		if ( info.outlier ) model.ignored.push( id );
		model.parts.push( part );

	} );

	// symmetry sets: copies of fins and legs get n-fold membership
	for ( const g of copyGroups( model.parts.filter( p => ! model.ignored.includes( p.id ) ) ) ) {

		if ( g.members.length >= 2 && [ 'fin', 'leg', 'gridfin' ].includes( g.role ) ) g.members.forEach( ( p, i ) => { p.symmetry = { n: g.members.length, index: i }; } );

	}

	return model;

}

/** Placement, flight state, spec and problems. Re-runnable: manual placements are kept. */
export function assembleModel( model, { print = DEFAULT_PRINT, densities = LOCAL_DENSITIES } = {} ) {

	const active = model.parts.filter( p => ! model.ignored.includes( p.id ) );
	for ( const p of model.parts ) {

		if ( p.meta.manual ) continue;
		p.assembled = new Float32Array( p.display );
		p.confidence = 0;
		p.meta.placed = false;
		p.meta.stack = null;
		p.meta.placeKind = undefined;
		p.meta.link = null;
		p.flight = { removed: p.meta.manualRemoved === true, hinge: null };

	}

	const autoParts = active.filter( p => ! p.meta.manual );
	const chain = assembleStack( autoParts );
	detectRemovable( autoParts, chain );
	const rest = assembleRest( active, chain );
	detectHinges( active );
	normalizeFrame( active );
	refresh( model, { print, densities } );
	return { chain: chain.map( c => ( { id: c.part.id, flip: c.flip, link: c.link } ) ), rest };

}

export function refresh( model, { print = DEFAULT_PRINT, densities = LOCAL_DENSITIES } = {} ) {

	model.spec = deriveSpec( model, print, densities );
	model.problems = findProblems( model, model.spec, print, densities );
	return model;

}

export async function analyzeFiles( files, opts = {} ) {

	const model = await buildModel( files, opts );
	opts.onProgress && opts.onProgress( { stage: 'assemble', fraction: 0 } );
	assembleModel( model, opts );
	return model;

}

export { CONF_MIN, identity, partMass };
