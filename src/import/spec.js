// RocketModel to RocketSpec for the flight configuration: removed parts are gone, hinged parts are deployed.
import { partMass, DEFAULT_PRINT, LOCAL_DENSITIES } from './mass.js';
import { apply, applyDir } from './mat.js';
import { fitTrapezoid } from './analyze.js';
import { flightMatrix } from './flight.js';
import { copyGroups } from './assemble.js';
import { clusterMount, clusterMass } from './cluster.js';

export const ROUGHNESS_FACTOR = 0.3; // starting value: k = 0.3 x layer height (printed layer steps are not sand grain)
const MISALIGN = 0.0044; // 0.25 deg, 1-sigma per fin, a printed-and-glued fin

// model.mountChoice = 'single' flies the file's own mount even while a cluster fix is applied (the field screen offers both)
const clusterFix = model => model.mountChoice === 'single' ? undefined : ( model.fixes || [] ).find( f => f.kind === 'cluster' );
// a chosen cluster mount replaces the single mount tube and its rings
// a bigger single mount ( params.replaces ) swaps the file's own tube the same way
const swapMount = model => ( model.fixes || [] ).find( f => f.kind === 'mount' && f.params.replaces );
const flightParts = model => model.parts.filter( p => p.meta.placed && ! p.flight.removed && ! ( ( clusterFix( model ) || swapMount( model ) ) && ( p.role === 'mount' || p.meta.placeKind === 'mount-ring' ) ) );

// ------------------------------------------------------------------------------------------ outer profile

/** Outer radius sampled every `step` metres along y over the flight stack. Returns { y: Float64Array r, step, top }. */
export function outerProfile( parts, step = 0.5e-3 ) {

	const stack = parts.filter( p => p.meta.stack && p.meta.prof );
	let top = 0, bot = Infinity;
	for ( const p of stack ) { top = Math.max( top, p.meta.stack.y0 + p.meta.L ); bot = Math.min( bot, p.meta.stack.y0 ); }
	if ( ! stack.length ) return { r: new Float64Array( 0 ), step, top: 0, bot: 0 };
	const n = Math.ceil( ( top - bot ) / step ), r = new Float64Array( n );
	for ( const p of stack ) {

		const { y0, flip } = p.meta.stack, m = p.meta;
		for ( let i = 0; i < n; i ++ ) {

			const y = bot + ( i + 0.5 ) * step, yl = flip ? m.L - ( y - y0 ) : y - y0;
			if ( yl < 0 || yl > m.L ) continue;
			const b = Math.min( m.prof.nb - 1, Math.max( 0, Math.floor( yl / m.prof.dy ) ) );
			if ( m.prof.rMed[ b ] > r[ i ] ) r[ i ] = m.prof.rMed[ b ];

		}

	}

	return { r, step, top, bot };

}

const ogive = ( u, R, L ) => { const rho = ( R * R + L * L ) / ( 2 * R ); return Math.sqrt( Math.max( 0, rho * rho - ( L - u * L ) ** 2 ) ) + R - rho; };
const NOSE = {
	cone: ( u, R ) => R * u,
	ogive: ( u, R, L ) => ogive( u, R, L ),
	parabolic: ( u, R ) => R * ( 2 * u - u * u ),
	haack: ( u, R ) => { const th = Math.acos( 1 - 2 * u ); return R / Math.sqrt( Math.PI ) * Math.sqrt( Math.max( 0, th - Math.sin( 2 * th ) / 2 ) ); },
	elliptical: ( u, R ) => R * Math.sqrt( Math.max( 0, 1 - ( 1 - u ) * ( 1 - u ) ) )
};

const PRIOR = { ogive: 0.8 };

/** Nose shape fit: pts are [s, r] from the tip. Returns { shape, rms } with 'profile' when nothing fits within 2% of R. */
export function fitNose( pts, R, L ) {

	let best = { shape: 'profile', rms: Infinity };
	for ( const k of Object.keys( NOSE ) ) {

		let e = 0;
		for ( const [ s, r ] of pts ) { const d = NOSE[ k ]( s / L, R, L ) - r; e += d * d; }
		const rms = Math.sqrt( e / pts.length ) * ( PRIOR[ k ] || 1 ); // least squares, with a mild preference for the common tangent ogive where the shapes differ by under 1% of the radius
		if ( rms < best.rms ) best = { shape: k, rms };

	}

	if ( best.rms > 0.02 * R ) return { shape: 'profile', rms: best.rms };
	return best;

}

/** Segment a profile r(s) (s from the tip) into nose, tubes and transitions. */
export function segmentProfile( rOfS, ds ) {

	const n = rOfS.length;
	let rMax = 0;
	for ( let i = 0; i < n; i ++ ) rMax = Math.max( rMax, rOfS[ i ] );
	if ( ! n || rMax <= 0 ) return [];
	const flatTol = 0.004 * rMax + 0.1e-3, win = Math.max( 4, Math.round( 4e-3 / ds ) );
	const flat = new Uint8Array( n );
	for ( let i = 0; i + win <= n; i ++ ) {

		let lo = Infinity, hi = - Infinity;
		for ( let k = i; k < i + win; k ++ ) { lo = Math.min( lo, rOfS[ k ] ); hi = Math.max( hi, rOfS[ k ] ); }
		if ( hi - lo <= flatTol && lo > 0.25 * rMax ) for ( let k = i; k < i + win; k ++ ) flat[ k ] = 1;

	}

	const segs = [];
	// nose: from the tip to the first flat run (or to the maximum radius when there is none)
	let first = flat.indexOf( 1 );
	if ( first < 0 ) first = rOfS.indexOf( rMax );
	let R1 = 0;
	for ( let i = first; i < Math.min( n, first + Math.round( 15e-3 / ds ) ); i ++ ) R1 = Math.max( R1, rOfS[ i ] );
	let ne = first;
	for ( let i = 0; i < n; i ++ ) if ( rOfS[ i ] >= R1 - Math.max( 0.02e-3, 0.001 * R1 ) ) { ne = i; break; } // first station that reaches the radius the nose blends into
	const R = R1;
	let L = ne * ds, bestFit = null;
	if ( ne >= 3 && R > 0 ) {

		// refine the nose length: the profile blends into the tube tangentially, so the threshold crossing falls short
		const maxExtra = Math.min( 12e-3, 0.25 * ne * ds );
		for ( let Lc = ne * ds; Lc <= ne * ds + maxExtra + 1e-9; Lc += ds ) {

			const pts = [];
			const nL = Math.round( Lc / ds ), stride = Math.max( 1, Math.floor( nL / 40 ) );
			for ( let i = 0; i <= nL; i += stride ) pts.push( [ i * ds, rOfS[ Math.min( n - 1, i ) ] ] );
			const fit = fitNose( pts, R, Lc );
			if ( ! bestFit || fit.rms < bestFit.fit.rms ) bestFit = { fit, Lc, pts };

		}

	}

	if ( bestFit && L > 2e-3 ) {

		L = bestFit.Lc;
		const seg = { type: 'nose', s0: 0, length: L, r0: 0, r1: R, shape: bestFit.fit.shape };
		if ( bestFit.fit.shape === 'profile' ) seg.profile = bestFit.pts;
		segs.push( seg );
		ne = Math.round( L / ds );

	}

	// the rest: flat runs are tubes, the gaps between them transitions
	let i = ne;
	while ( i < n ) {

		if ( flat[ i ] ) {

			let j = i;
			while ( j < n && flat[ j ] ) j ++;
			let sum = 0;
			for ( let k = i; k < j; k ++ ) sum += rOfS[ k ];
			segs.push( { type: 'tube', s0: i * ds, length: ( j - i ) * ds, r0: sum / ( j - i ), r1: sum / ( j - i ), shape: 'cone' } );
			i = j;

		} else {

			let j = i;
			while ( j < n && ! flat[ j ] ) j ++;
			if ( rOfS[ i ] > 0 && ( j - i ) * ds > 0.5e-3 ) segs.push( { type: 'transition', s0: i * ds, length: ( j - i ) * ds, r0: rOfS[ i ], r1: rOfS[ j - 1 ], shape: 'cone' } );
			i = j;

		}

	}

	// merge neighbouring tubes of nearly equal radius and make segments contiguous
	const out = [];
	for ( const s of segs ) {

		const p = out[ out.length - 1 ];
		if ( p && p.type === 'tube' && s.type === 'tube' && Math.abs( p.r0 - s.r0 ) < 0.3e-3 ) { p.r1 = p.r0 = ( p.r0 * p.length + s.r0 * s.length ) / ( p.length + s.length ); p.length += s.length; } else out.push( s );

	}

	for ( let k = 0; k < out.length; k ++ ) { // snap: each starts where the previous ends

		if ( k > 0 ) { out[ k ].length += out[ k ].s0 - ( out[ k - 1 ].s0 + out[ k - 1 ].length ); out[ k ].s0 = out[ k - 1 ].s0 + out[ k - 1 ].length; }
		if ( k > 0 && out[ k ].type === 'tube' ) out[ k ].r0 = out[ k ].r1 = out[ k ].r0;

	}

	return out;

}

// ------------------------------------------------------------------------------------------ mass

function addTensor( I, m, c, R, I0 ) { // I0 3x3 in part frame about the part centroid, R part->model rotation (3x3 rows), c centroid in model

	const Rt = R, T = [ 0, 1, 2 ].map( i => [ 0, 1, 2 ].map( j => { let s = 0; for ( let a = 0; a < 3; a ++ ) for ( let b = 0; b < 3; b ++ ) s += Rt[ i ][ a ] * I0[ a ][ b ] * Rt[ j ][ b ]; return s; } ) );
	for ( let i = 0; i < 3; i ++ ) for ( let j = 0; j < 3; j ++ ) I[ i ][ j ] += T[ i ][ j ];
	void m; void c;

}

/** Mass, centroid and inertia of one part in the model frame (flight pose). */
export function partMassModel( part, print, densities ) {

	const pm = partMass( part, print, densities );
	const M = flightMatrix( part );
	const c = apply( M, part.centroid );
	const R = [ [ M[ 0 ], M[ 4 ], M[ 8 ] ], [ M[ 1 ], M[ 5 ], M[ 9 ] ], [ M[ 2 ], M[ 6 ], M[ 10 ] ] ];
	const k = part.volume > 0 ? pm.solidVolume * pm.density / part.volume : 0; // unit-density tensor scaled to the part's mass
	const I0 = part.meta.inertia.map( r => r.map( v => v * k ) );
	return { mass: pm.mass, c, R, I0, pm };

}

export function massProperties( parts, print, densities, extra = [] ) {

	let m = 0, cx = 0, cy = 0, cz = 0;
	const items = parts.map( p => partMassModel( p, print, densities ) );
	for ( const it of items ) { m += it.mass; cx += it.mass * it.c[ 0 ]; cy += it.mass * it.c[ 1 ]; cz += it.mass * it.c[ 2 ]; }
	for ( const e of extra ) { m += e.mass; cx += e.mass * e.c[ 0 ]; cy += e.mass * e.c[ 1 ]; cz += e.mass * e.c[ 2 ]; }
	if ( m <= 0 ) return { mass: 0, cg: [ 0, 0, 0 ], I: [ [ 0, 0, 0 ], [ 0, 0, 0 ], [ 0, 0, 0 ] ] };
	const cg = [ cx / m, cy / m, cz / m ];
	const I = [ [ 0, 0, 0 ], [ 0, 0, 0 ], [ 0, 0, 0 ] ];
	const pa = ( mm, c ) => {

		const d = [ c[ 0 ] - cg[ 0 ], c[ 1 ] - cg[ 1 ], c[ 2 ] - cg[ 2 ] ], d2 = d[ 0 ] * d[ 0 ] + d[ 1 ] * d[ 1 ] + d[ 2 ] * d[ 2 ];
		for ( let i = 0; i < 3; i ++ ) for ( let j = 0; j < 3; j ++ ) I[ i ][ j ] += mm * ( ( i === j ? d2 : 0 ) - d[ i ] * d[ j ] );

	};

	for ( const it of items ) { addTensor( I, it.mass, it.c, it.R, it.I0 ); pa( it.mass, it.c ); }
	for ( const e of extra ) { if ( e.I ) for ( let i = 0; i < 3; i ++ ) for ( let j = 0; j < 3; j ++ ) I[ i ][ j ] += e.I[ i ][ j ]; pa( e.mass, e.c ); }
	return { mass: m, cg, I, items };

}

// ------------------------------------------------------------------------------------------ fins

function finSetFromPart( parts, bodyRadiusOf, length ) {

	const sets = [];
	for ( const g of copyGroups( parts ) ) {

		const p = g.members[ 0 ], f = p.meta.fin;
		if ( ! f ) continue;
		const M = p.assembled, yRoot = M[ 13 ]; // fin frame origin: root, aft end
		const rb = Math.hypot( M[ 12 ], M[ 14 ] );
		sets.push( {
			n: g.members.length, s0: length - ( yRoot + f.rootChord ), rootChord: f.rootChord, tipChord: f.tipChord, span: f.span, sweep: f.sweep,
			thickness: f.thickness, bodyRadius: rb || bodyRadiusOf( yRoot ), cant: 0, misalignment: MISALIGN, crossSection: 'square', partId: p.id, phase: Math.atan2( M[ 14 ], M[ 12 ] )
		} );

	}

	return sets;

}

/** Legs at their deployed angle, fitted to the nearest trapezoid in the plane of the leg. */
function finSetFromLegs( parts, bodyRadiusOf, length ) {

	// Each leg is one panel of a fin set. Its plane contains the body axis and the leg's radial direction at its azimuth.
	// Normal force follows the planform (the leg's outline in that plane, as a trapezoid); drag follows the frontal area
	// seen along the body axis, which is carried as thickness = frontal area / span.
	const sets = [];
	// legs folded against the body (deployed = stowed) are not aero surfaces
	const legs = parts.filter( p => p.role === 'leg' && p.flight.hinge && Math.abs( p.flight.hinge.deployed - p.flight.hinge.stowed ) > 1e-6 );
	for ( const g of copyGroups( legs ) ) {

		const p = g.members[ 0 ], M = flightMatrix( p );
		const nV = p.positions.length / 3, stride = Math.max( 1, Math.floor( nV / 8000 ) );
		const w = [];
		let cx = 0, cz = 0;
		for ( let v = 0; v < nV; v += stride ) { const q = apply( M, [ p.positions[ v * 3 ], p.positions[ v * 3 + 1 ], p.positions[ v * 3 + 2 ] ] ); w.push( q ); cx += q[ 0 ]; cz += q[ 2 ]; }
		const l = Math.hypot( cx, cz ) || 1, ux = cx / l, uz = cz / l; // radial direction of the leg
		const pts = [], cells = new Set();
		for ( const q of w ) { pts.push( [ q[ 1 ], q[ 0 ] * ux + q[ 2 ] * uz ] ); cells.add( Math.round( q[ 0 ] / 0.5e-3 ) * 100003 + Math.round( q[ 2 ] / 0.5e-3 ) ); }
		const yPivot = p.flight.hinge.pivot[ 1 ];
		const rb = bodyRadiusOf( yPivot );
		const fit = fitTrapezoid( pts.filter( q => q[ 1 ] >= rb * 0.999 ), rb );
		if ( ! fit ) continue;
		const frontal = cells.size * 0.25e-6;
		sets.push( {
			n: g.members.length, s0: length - fit.yRootLE, rootChord: fit.rootChord, tipChord: fit.tipChord, span: fit.span, sweep: fit.sweep,
			thickness: Math.min( frontal / Math.max( fit.span, 1e-6 ), 0.5 * fit.rootChord + fit.tipChord ), bodyRadius: rb, cant: 0, misalignment: MISALIGN, crossSection: 'rounded', partId: p.id, leg: { frontalArea: frontal, azimuth: Math.atan2( - uz, ux ) }
		} );

	}

	return sets;

}

function fusedFinSets( parts, length ) {

	const sets = [];
	for ( const p of parts ) {

		const fi = p.meta.finInfo;
		if ( ! fi || ! fi.fins.length || ! p.meta.stack ) continue;
		const { y0, flip } = p.meta.stack;
		const dy = p.meta.prof.dy;
		const fits = fi.fins.filter( f => f.fit );
		if ( ! fits.length ) continue;
		const f0 = fits[ 0 ];
		const yRootTE = ( flip ? p.meta.L - f0.fit.yRootLE : f0.fit.yRootTE ) + y0;
		sets.push( {
			n: fits.length, s0: length - ( yRootTE + f0.fit.rootChord ), rootChord: f0.fit.rootChord, tipChord: f0.fit.tipChord, span: f0.fit.span, sweep: f0.fit.sweep,
			thickness: f0.thickness, bodyRadius: f0.rb, cant: 0, misalignment: MISALIGN, crossSection: 'square', partId: p.id, phase: f0.angle
		} );

	}

	return sets;

}

// ------------------------------------------------------------------------------------------ spec

export function deriveSpec( model, print = DEFAULT_PRINT, densities = LOCAL_DENSITIES ) {

	const parts = flightParts( model );
	const prof = outerProfile( parts );
	const nB = prof.r.length;
	const length = nB ? prof.top : 0;
	const ds = prof.step;
	// r as a function of station: reverse
	const rS = new Float64Array( nB );
	for ( let i = 0; i < nB; i ++ ) rS[ i ] = prof.r[ nB - 1 - i ];
	const body = nB ? segmentProfile( rS, ds ) : [];
	let refRadius = 0;
	for ( let i = 0; i < nB; i ++ ) refRadius = Math.max( refRadius, prof.r[ i ] );
	const bodyRadiusOf = y => { const i = Math.min( nB - 1, Math.max( 0, Math.floor( ( y - ( prof.bot || 0 ) ) / ds ) ) ); return nB ? prof.r[ i ] : 0; };

	const finSets = [ ...finSetFromPart( parts.filter( p => p.role === 'fin' ), bodyRadiusOf, length ), ...fusedFinSets( parts, length ), ...finSetFromLegs( parts, bodyRadiusOf, length ) ];
	// accepted fin fixes
	const extra = [];
	const rho = densities[ print.filament ] ?? 1240;
	for ( const fx of model.fixes || [] ) {

		if ( fx.kind === 'fins' ) {

			const q = fx.params;
			finSets.push( { n: q.n, s0: q.s0, rootChord: q.rootChord, tipChord: q.tipChord, span: q.span, sweep: q.sweep, thickness: q.thickness, bodyRadius: refRadius, cant: 0, misalignment: MISALIGN, crossSection: 'square' } );
			const m = q.n * 0.5 * ( q.rootChord + q.tipChord ) * q.span * q.thickness * rho;
			const sc = length - ( q.s0 + q.rootChord / 2 );
			extra.push( { mass: m, c: [ refRadius + q.span / 3, sc, 0 ] } );

		} else if ( fx.kind === 'noseWeight' ) extra.push( { mass: fx.params.mass, c: [ 0, length - fx.params.s, 0 ] } );
		else if ( fx.kind === 'lug' ) extra.push( { mass: 0.0005, c: [ refRadius, length - fx.params.s, 0 ] } );
		else if ( fx.kind === 'cluster' ) {

			const cm = clusterMass( fx.params, rho );
			extra.push( { mass: cm.mass, c: [ 0, length - fx.params.sAft + cm.cy, 0 ] } );

		} else if ( fx.kind === 'mount' && ! clusterFix( model ) ) {

			const q = fx.params, v = Math.PI * ( ( q.outerDiameter / 2 ) ** 2 - ( q.innerDiameter / 2 ) ** 2 ) * q.length;
			extra.push( { mass: v * rho, c: [ 0, length - q.sAft + q.length / 2 - q.length, 0 ] } );

		}

	}

	const mp = massProperties( parts, print, densities, extra );
	// the model frame has y toward the nose, stations are measured from the tip
	const cg = length - mp.cg[ 1 ];
	const Ixx = mp.I[ 1 ][ 1 ], Iyy = ( mp.I[ 0 ][ 0 ] + mp.I[ 2 ][ 2 ] ) / 2;

	// mount
	let mount = null;
	const mp0 = parts.find( p => p.role === 'mount' );
	const cfx = clusterFix( model );
	const sfx = swapMount( model );
	if ( cfx ) mount = clusterMount( cfx.params );
	else if ( sfx ) mount = { sAft: sfx.params.sAft, innerDiameter: sfx.params.innerDiameter, length: sfx.params.length, wall: ( sfx.params.outerDiameter - sfx.params.innerDiameter ) / 2 };
	else if ( mp0 ) {

		const y = mp0.assembled[ 13 ], f = mp0.meta.feat;
		mount = { sAft: length - y, innerDiameter: 2 * f.bore, length: mp0.meta.L, wall: f.rMax - f.bore };

	} else {

		const fx = ( model.fixes || [] ).find( q => q.kind === 'mount' );
		if ( fx ) mount = { sAft: fx.params.sAft, innerDiameter: fx.params.innerDiameter, length: fx.params.length, wall: ( fx.params.outerDiameter - fx.params.innerDiameter ) / 2 };

	}

	// recovery bay: free bore between the top of the mount (or the aft end) and the base of the nose shoulder
	let recoveryBay = null;
	const nose = parts.find( p => p.role === 'nose' && p.meta.stack );
	const stackParts = parts.filter( p => p.meta.stack && p.role !== 'nose' && p.meta.feat && p.meta.feat.boreFrac > 0.6 );
	if ( nose && stackParts.length ) {

		const yTopOfMount = mp0 ? mp0.assembled[ 13 ] + mp0.meta.L : ( mount ? length - mount.sAft + mount.length : prof.bot || 0 );
		const yNoseBase = nose.meta.stack.y0 + ( nose.meta.stack.flip ? 0 : 0 );
		const len = yNoseBase - yTopOfMount;
		let bore = Infinity;
		for ( const p of stackParts ) { const { y0 } = p.meta.stack; if ( y0 + p.meta.L > yTopOfMount && y0 < yNoseBase ) bore = Math.min( bore, p.meta.feat.bore ); }
		if ( len > 0 && isFinite( bore ) ) recoveryBay = { bayLength: len, bayDiameter: 2 * bore, sBay: length - yNoseBase };

	}

	// protuberances
	const protuberances = [];
	for ( const p of parts ) {

		if ( ! [ 'lug', 'gridfin', 'decor' ].includes( p.role ) ) continue;
		const M = flightMatrix( p );
		const nV = p.positions.length / 3;
		let lo = [ Infinity, Infinity, Infinity ], hi = [ - Infinity, - Infinity, - Infinity ];
		for ( let v = 0; v < nV; v += Math.max( 1, Math.floor( nV / 3000 ) ) ) { const q = apply( M, [ p.positions[ v * 3 ], p.positions[ v * 3 + 1 ], p.positions[ v * 3 + 2 ] ] ); for ( let k = 0; k < 3; k ++ ) { lo[ k ] = Math.min( lo[ k ], q[ k ] ); hi[ k ] = Math.max( hi[ k ], q[ k ] ); } }
		protuberances.push( { s: length - ( lo[ 1 ] + hi[ 1 ] ) / 2, frontalArea: ( hi[ 0 ] - lo[ 0 ] ) * ( hi[ 2 ] - lo[ 2 ] ), wetArea: p.area, length: hi[ 1 ] - lo[ 1 ], partId: p.id } );

	}

	// the nose cone as its own body for the recovery model: mass, cg station from the tip and inertia from the same part
	// mass model the airframe uses (axial Ia, transverse It about its own cg)
	let noseCone = null;
	const noseParts = parts.filter( p => p.role === 'nose' );
	if ( noseParts.length ) {

		const np = noseParts.reduce( ( a, b ) => ( b.assembled && a.assembled && b.assembled[ 13 ] > a.assembled[ 13 ] ? b : a ) );
		const nm = partMassModel( np, print, densities );
		const Rm = nm.R, I = [ 0, 1, 2 ].map( i => [ 0, 1, 2 ].map( j => { let v = 0; for ( let a = 0; a < 3; a ++ ) for ( let b = 0; b < 3; b ++ ) v += Rm[ i ][ a ] * nm.I0[ a ][ b ] * Rm[ j ][ b ]; return v; } ) );
		if ( nm.mass > 0 ) noseCone = { mass: nm.mass, cg: length - nm.c[ 1 ], Ia: I[ 1 ][ 1 ], It: ( I[ 0 ][ 0 ] + I[ 2 ][ 2 ] ) / 2, partId: np.id };

	}

	return {
		length, refRadius, body, finSets, protuberances, noseCone,
		dry: { mass: mp.mass, cg, Ixx, Iyy },
		mount, roughness: ROUGHNESS_FACTOR * print.layerHeight, recoveryBay, print: { ...print },
		// printed parts stacked along the axis, aft first (the joints a hard landing can break): id, role, aft and forward end in model y
		stack: parts.filter( p => p.meta.stack && p.meta.L ).map( p => ( { id: p.id, role: p.role, y0: p.meta.stack.y0, y1: p.meta.stack.y0 + p.meta.L } ) ).sort( ( a, b ) => a.y0 - b.y0 )
	};

}

export { applyDir };
