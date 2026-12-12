// Findings and their fixes. Stability comes from the physics module (the lightest-loaded motor that fits the mount).
import { stability, getMotorLibrary } from '../physics/simulate.js';
import { DEFAULT_PRINT, LOCAL_DENSITIES } from './mass.js';
import { motorsFor } from '../physics/motor.js';
import { clusterFix as makeClusterFix, clusterMount } from './cluster.js';

export const MOTOR_DIAMETERS = [ 13, 18, 24, 29, 38, 54, 75, 98 ]; // mm
export const LOOSE_NOTE_OVER = 0.6e-3; // more clearance than this earns the masking tape note

/** Motors that fit a mount: bore >= motor diameter, at most 3.5 mm over it, and short enough for the tube. Lightest first. */
export function fittingMotors( index, mount ) {

	if ( ! index || ! mount ) return [];
	return motorsFor( index, mount ).sort( ( a, b ) => a.totalMass - b.totalMass || a.id.localeCompare( b.id ) );

}

/** The standard motor diameter (mm) nearest to a bore, for the no-mount fix. */
export function nearestMotor( boreDiameter ) {

	const mm = boreDiameter * 1000;
	let best = MOTOR_DIAMETERS[ 0 ];
	for ( const d of MOTOR_DIAMETERS ) if ( Math.abs( d + 0.3 - mm ) < Math.abs( best + 0.3 - mm ) ) best = d;
	return best;

}

const marginOf = ( spec, id ) => stability( spec, id );

/** Fins sized to 1.5 cal: n fins, root 1.5 body diameters, span grown until the margin reaches the target. */
export function finFix( spec, motorId, density, target = 1.5 ) {

	const d = 2 * spec.refRadius, n = 3;
	const rootChord = 1.5 * d, tipChord = 0.5 * rootChord, sweep = 0.5 * rootChord, thickness = Math.max( 0.002, 0.06 * rootChord * 0.3 );
	const s0 = spec.length - rootChord;
	let span = 0.8 * d, best = null;
	for ( let i = 0; i < 80; i ++ ) {

		const fix = { n, rootChord, tipChord, span, sweep, thickness, s0 };
		const m = n * 0.5 * ( rootChord + tipChord ) * span * thickness * density;
		const cgNew = ( spec.dry.mass * spec.dry.cg + m * ( s0 + rootChord / 2 ) ) / ( spec.dry.mass + m );
		const trial = { ...spec, finSets: [ ...spec.finSets, { ...fix, bodyRadius: spec.refRadius, cant: 0, misalignment: 0, crossSection: 'square' } ], dry: { ...spec.dry, mass: spec.dry.mass + m, cg: cgNew } };
		const r = marginOf( trial, motorId );
		best = { fix, margin: r.margin };
		if ( r.margin >= target ) break;
		span *= 1.06;

	}

	return best;

}

/** Nose weight that lifts the margin to the target: a lump at 60 % of the nose length, mass solved from the cg shift. */
export function noseWeightFix( spec, motorId, target = 1.5 ) {

	const meta = getMotorLibrary().meta( motorId );
	const nose = spec.body.find( s => s.type === 'nose' );
	const s = ( nose ? nose.length : 0.15 * spec.length ) * 0.6;
	let r = marginOf( spec, motorId ), mass = 0, best = null;
	const dRef = 2 * spec.refRadius, Mtot = spec.dry.mass + meta.totalMass;
	const cgTarget = r.cp - target * dRef;
	if ( r.cg > cgTarget ) mass = Mtot * ( r.cg - cgTarget ) / ( cgTarget - s );
	for ( let i = 0; i < 6 && mass > 0; i ++ ) { // refine: the added mass also moves the cg of the whole
		const cgDry = ( spec.dry.mass * spec.dry.cg + mass * s ) / ( spec.dry.mass + mass );
		const t = marginOf( { ...spec, dry: { ...spec.dry, mass: spec.dry.mass + mass, cg: cgDry } }, motorId );
		best = { mass, s, margin: t.margin };
		if ( Math.abs( t.margin - target ) < 0.01 ) break;
		mass *= 1 + ( target - t.margin ) * 0.15;
	}

	return best || { mass: 0, s, margin: r.margin };

}

/**
 * @returns {import('../contracts.js').Problem[]}
 */
/** Stable key for a problem, used to record the ones the user has confirmed by hand. */
export function problemKey( pr ) {

	return pr.code + ':' + pr.partIds.join( ',' );

}


// ---- focus: where along the rocket a problem lives, so the viewer can zoom there ----

const _lbox = new WeakMap();

/** Axial station span ( m from the nose tip ) a placed part covers, from its assembled matrix. */
function stationSpan( p, length ) {

	let b = _lbox.get( p.positions );
	if ( ! b ) {

		const q = p.positions;
		b = [ Infinity, Infinity, Infinity, - Infinity, - Infinity, - Infinity ];
		for ( let i = 0; i < q.length; i += 3 ) {

			if ( q[ i ] < b[ 0 ] ) b[ 0 ] = q[ i ]; if ( q[ i ] > b[ 3 ] ) b[ 3 ] = q[ i ];
			if ( q[ i + 1 ] < b[ 1 ] ) b[ 1 ] = q[ i + 1 ]; if ( q[ i + 1 ] > b[ 4 ] ) b[ 4 ] = q[ i + 1 ];
			if ( q[ i + 2 ] < b[ 2 ] ) b[ 2 ] = q[ i + 2 ]; if ( q[ i + 2 ] > b[ 5 ] ) b[ 5 ] = q[ i + 2 ];

		}

		_lbox.set( p.positions, b );

	}

	const m = p.assembled;
	let lo = Infinity, hi = - Infinity;
	for ( let c = 0; c < 8; c ++ ) {

		const y = m[ 1 ] * b[ c & 1 ? 3 : 0 ] + m[ 5 ] * b[ c & 2 ? 4 : 1 ] + m[ 9 ] * b[ c & 4 ? 5 : 2 ] + m[ 13 ];
		if ( y < lo ) lo = y; if ( y > hi ) hi = y;

	}

	return [ length - hi, length - lo ];

}

/** Station span of a group of parts, clamped into the rocket; null when none of them lies on it. */
function spanOfParts( parts, length ) {

	let a = Infinity, b = - Infinity;
	for ( const p of parts ) {

		if ( ! p.positions || ! p.positions.length ) continue;
		const [ s0, s1 ] = stationSpan( p, length );
		if ( s1 < 0 || s0 > length ) continue; // not on the rocket ( an unplaced part )
		a = Math.min( a, s0 ); b = Math.max( b, s1 );

	}

	return isFinite( a ) ? [ a, b ] : null;

}

export function findProblems( model, spec, print = DEFAULT_PRINT, densities = LOCAL_DENSITIES ) {

	const out = [];
	let unstableAt = null;
	const lib = getMotorLibrary();
	const flight = model.parts.filter( p => p.meta.placed && ! p.flight.removed );
	const rho = densities[ print.filament ] ?? 1240;
	const nose = flight.find( p => p.role === 'nose' ) || flight.find( p => p.meta.axisym && p.meta.feat && p.meta.feat.top.rOut < 0.2 * p.meta.feat.rMax );
	if ( ! nose ) out.push( { code: 'no-nose', severity: 'block', message: 'No nose cone: nothing closes the top of the airframe.', partIds: [], fix: null } );

	// motor mount: a motor fits when bore >= diameter and the bore is at most 3.5 mm over it
	const fixedCluster = ( model.fixes || [] ).find( f => f.kind === 'cluster' );
	const mountPart = fixedCluster ? null : flight.find( p => p.role === 'mount' );
	const fixedMount = fixedCluster || ( model.fixes || [] ).find( f => f.kind === 'mount' );
	const aftBody = flight.filter( p => p.meta.stack && p.role !== 'engine' ).sort( ( a, b ) => a.meta.stack.y0 - b.meta.stack.y0 )[ 0 ];
	let mountSpec = spec.mount, motors = [];
	if ( mountPart && spec.mount ) {

		motors = fittingMotors( lib && lib.index, spec.mount );
		const bore = spec.mount.innerDiameter;
		if ( lib && ! motors.length && ! fixedMount ) {

			const nd = nearestMotor( bore );
			out.push( {
				code: 'no-mount', severity: 'warn', partIds: [ mountPart.id ],
				message: 'Mount bore ' + ( bore * 1000 ).toFixed( 1 ) + ' mm takes no motor in the library (a motor may be up to 3.5 mm under the bore; nearest standard is ' + nd + ' mm).',
				fix: { kind: 'mount', params: { motor: nd, innerDiameter: ( nd + 0.3 ) / 1000, outerDiameter: ( nd + 0.3 ) / 1000 + 0.0024, length: mountPart.meta.L, sAft: spec.length, rings: { n: 2, thickness: 0.004 } } }
			} );

		} else if ( motors.length ) {

			const widest = Math.max( ...motors.map( m => m.diameter ) );
			const clearance = bore - widest;
			if ( clearance > LOOSE_NOTE_OVER + 5e-6 ) {

				out.push( {
					code: 'loose-fit', severity: 'info', partIds: [ mountPart.id ],
					message: 'Loose fit: bore ' + ( bore * 1000 ).toFixed( 1 ) + ' mm, ' + ( widest * 1000 ).toFixed( 0 ) + ' mm motor, ' + ( clearance * 1000 ).toFixed( 1 ) + ' mm clearance. Wrap the motor with masking tape.',
					fix: null
				} );

			}

		}

	} else if ( ! fixedMount ) {

		const innerBody = aftBody ? 2 * ( aftBody.meta.ends ? ( ( aftBody.meta.stack.flip ? aftBody.meta.ends.top : aftBody.meta.ends.bottom ).rIn || aftBody.meta.feat.bore ) : aftBody.meta.feat.bore ) : 0;
		const fits = MOTOR_DIAMETERS.filter( d => ( d + 0.3 + 2.4 + 0.4 ) / 1000 <= innerBody );
		const nd = fits.length ? fits[ fits.length - 1 ] : null;
		out.push( {
			code: 'no-mount', severity: 'block', partIds: [], message: 'No motor mount tube' + ( nd ? ' (a ' + nd + ' mm mount fits the aft bore)' : '' ) + '.',
			fix: nd ? { kind: 'mount', params: { motor: nd, innerDiameter: ( nd + 0.3 ) / 1000, outerDiameter: ( nd + 0.3 + 2.4 ) / 1000, length: Math.min( 0.1, 0.6 * spec.length ), sAft: spec.length, rings: { n: 2, thickness: 0.004, outerDiameter: innerBody - 0.0004 } } } : null
		} );

	}

	if ( fixedMount ) {

		const q = fixedMount.params;
		mountSpec = fixedCluster ? clusterMount( q ) : { sAft: q.sAft, innerDiameter: q.innerDiameter, length: q.length, wall: ( q.outerDiameter - q.innerDiameter ) / 2 };
		motors = fittingMotors( lib && lib.index, mountSpec );

	}

	// cluster mount: offered whenever a balanced cluster of standard motors fits the aft bore
	if ( ! fixedCluster && aftBody ) {

		const inner = 2 * aftBody.meta.feat.bore; // the airframe bore the printed bundle fills
		const cf = lib ? makeClusterFix( inner, spec.length, lib.index ) : null;
		if ( cf ) {

			const existing = out.find( pr => pr.code === 'no-mount' );
			if ( existing ) existing.alternatives = [ ...( existing.alternatives || [] ), cf ];
			else out.push( { code: 'cluster-option', severity: 'info', partIds: [], message: 'A cluster of ' + cf.params.count + ' x ' + cf.params.motor + ' mm motors fits the aft bore, for rockets that need more thrust than one motor gives.', fix: cf } );

		}

	}

	// a bigger single mount: the standard sizes that fit the aft bore, when the file's own tube takes only smaller motors
	{

		const own = flight.find( p => p.role === 'mount' );
		if ( lib && own && aftBody && ! ( model.fixes || [] ).some( f => f.kind === 'mount' ) ) {

			const ownBore = 2 * own.meta.feat.bore, innerBody = 2 * aftBody.meta.feat.bore;
			const sizes = MOTOR_DIAMETERS.filter( d => ( d + 0.3 + 2.4 + 0.4 ) / 1000 <= innerBody && ( d + 0.3 ) / 1000 > ownBore + 1e-4 );
			if ( sizes.length ) {

				const mk = d => ( { kind: 'mount', params: { motor: d, innerDiameter: ( d + 0.3 ) / 1000, outerDiameter: ( d + 0.3 + 2.4 ) / 1000, length: own.meta.L, sAft: spec.length, rings: { n: 2, thickness: 0.004 }, replaces: true } } );
				const top = sizes[ sizes.length - 1 ];
				out.push( { code: 'bigger-mount', severity: 'info', partIds: [ own.id ], message: 'A ' + top + ' mm motor mount fits the aft bore; the file\'s own tube takes ' + ( ownBore * 1000 ).toFixed( 1 ) + ' mm bore motors only. A bigger motor means more thrust.', fix: mk( top ), alternatives: sizes.slice( 0, -1 ).reverse().map( mk ) } );

			}

		}

	}

	// stability with the lightest-loaded motor that fits
	if ( lib && spec.body.length && motors.length ) {

		const motor = motors[ 0 ], sp = mountSpec === spec.mount ? spec : { ...spec, mount: mountSpec };
		let res = null;
		try { res = marginOf( sp, motor.id ); } catch ( e ) { res = null; }
		if ( res && ( ! isFinite( res.margin ) || res.margin < 1 ) ) {

			unstableAt = { cg: res.cg, cp: res.cp };

			const legIds = new Set( model.parts.filter( p => p.role === 'leg' ).map( p => p.id ) );
			const hasFins = spec.finSets.some( f => ! legIds.has( f.partId ) );
			const finsFix = finFix( sp, motor.id, rho );
			let fix, alternatives = [];
			if ( hasFins ) {

				const nw = noseWeightFix( sp, motor.id );
				fix = nw.mass > 0 ? { kind: 'noseWeight', params: { mass: nw.mass, s: nw.s } } : null;
				if ( finsFix ) alternatives = [ { kind: 'fins', params: finsFix.fix } ];

			} else fix = finsFix ? { kind: 'fins', params: finsFix.fix } : null;
			out.push( {
				code: 'unstable', severity: 'block', partIds: [], alternatives,
				message: 'Static margin ' + ( isFinite( res.margin ) ? res.margin.toFixed( 2 ) : 'n/a' ) + ' cal with a ' + motor.commonName + ' loaded, below 1.',
				fix
			} );

		}

	}

	if ( ! spec.recoveryBay || spec.recoveryBay.bayLength < Math.max( 0.04, 1.5 * spec.recoveryBay.bayDiameter ) ) out.push( { code: 'no-recovery-bay', severity: 'warn', partIds: [], message: 'No bay long enough for a parachute above the motor mount.', fix: null } );
	const guide = flight.some( p => p.role === 'lug' ) || ( model.fixes || [] ).some( f => f.kind === 'lug' );
	if ( ! guide && spec.body.length ) out.push( { code: 'no-launch-guide', severity: 'warn', partIds: [], message: 'No launch lug or rail button.', fix: { kind: 'lug', params: { s: spec.dry.cg, innerDiameter: 0.0045, length: 0.012 } } } );
	const unmated = model.parts.filter( p => ! p.meta.placed && ! model.ignored.includes( p.id ) && p.role !== 'decor' );
	if ( unmated.length ) out.push( { code: 'unmated', severity: 'warn', partIds: unmated.map( p => p.id ), message: unmated.length + ' part' + ( unmated.length === 1 ? '' : 's' ) + ' could not be placed automatically; place them by hand.', fix: null } );
	if ( model.ignored.length ) out.push( { code: 'outlier', severity: 'info', partIds: model.ignored.slice(), message: model.ignored.length + ' stray shell' + ( model.ignored.length === 1 ? '' : 's' ) + ' ignored as far outside the part cloud (restorable).', fix: null } );
	const thin = flight.filter( p => p.meta.feat && p.meta.axisym && p.meta.feat.boreFrac > 0.8 && ( p.meta.feat.rMax - p.meta.feat.bore ) < print.walls * print.lineWidth * 0.9 && p.meta.L > 0.02 );
	if ( thin.length ) out.push( { code: 'thin-wall', severity: 'warn', partIds: thin.map( p => p.id ), message: 'Wall thinner than ' + print.walls + ' perimeters of ' + ( print.lineWidth * 1000 ).toFixed( 1 ) + ' mm.', fix: null } );

	// ---- where each problem lives: stations ( m from the nose tip ) and the stack joint nearest to it ----
	const L = spec.length || 0, d = 2 * ( spec.refRadius || 0 ), clamp = ( v ) => Math.max( 0, Math.min( L, isFinite( v ) ? v : 0 ) );
	const chain = flight.filter( p => p.meta.stack ).sort( ( a, b ) => b.meta.stack.y0 - a.meta.stack.y0 );
	const joints = []; // joint j sits between the j-th and ( j + 1 )-th part of the stack, nose first
	for ( let i = 0; i < chain.length - 1; i ++ ) joints.push( L - chain[ i ].meta.stack.y0 );
	const jointNear = ( s ) => { let best = null; joints.forEach( ( js, j ) => { if ( best === null || Math.abs( js - s ) < Math.abs( joints[ best ] - s ) ) best = j; } ); return best; };
	const mountSpan = () => { const m = mountSpec; return m && isFinite( m.sAft ) ? [ m.sAft - m.length, m.sAft ] : null; };
	function focusOf( pr ) {

		const byIds = ( ids ) => spanOfParts( ids.map( id => model.parts.find( q => q.id === id ) ).filter( Boolean ), L );
		const fixP = pr.fix && pr.fix.params || {};
		let span = null, joint = null;
		switch ( pr.code ) {

			case 'no-nose': span = [ 0, 1.5 * d ]; break;
			case 'unstable': {

				const a = unstableAt || { cg: spec.dry.cg, cp: spec.dry.cg };
				const aft = ( spec.finSets || [] ).filter( f => f.s0 !== undefined && f.rootChord ).map( f => [ f.s0, f.s0 + f.rootChord ] );
				if ( ! aft.length && isFinite( fixP.s0 ) && fixP.rootChord ) aft.push( [ fixP.s0, fixP.s0 + fixP.rootChord ] );
				if ( ! aft.length ) aft.push( [ L - 1.5 * d, L ] );
				span = [ Math.min( a.cg, a.cp, ...aft.map( x => x[ 0 ] ) ), Math.max( a.cg, a.cp, ...aft.map( x => x[ 1 ] ) ) ];
				break;

			}

			case 'no-mount': case 'loose-fit': case 'cluster-option': case 'bigger-mount': span = ( pr.partIds.length ? byIds( pr.partIds ) : null ) || ( isFinite( fixP.sAft ) ? [ fixP.sAft - fixP.length, fixP.sAft ] : null ) || mountSpan() || [ L - 1.5 * d, L ]; break;
			case 'no-launch-guide': span = [ spec.dry.cg - d / 2, spec.dry.cg + d / 2 ]; break;
			case 'no-recovery-bay': {

				const ms = mountSpan(), nose = spec.body.find( x => x.type === 'nose' );
				const top = spec.recoveryBay ? spec.recoveryBay.sBay : ( nose ? nose.length : 0.15 * L );
				span = [ top, ms ? ms[ 0 ] : L - 3 * d ];
				if ( span[ 1 ] <= span[ 0 ] ) span = [ top, top + 3 * d ];
				joint = jointNear( 0.5 * ( span[ 0 ] + span[ 1 ] ) );
				break;

			}

			case 'outlier': span = [ 0, L ]; break;
			default: span = byIds( pr.partIds ); // unmated, thin-wall

		}

		if ( ! span ) span = [ 0, L ];
		let s0 = clamp( Math.min( span[ 0 ], span[ 1 ] ) ), s1 = clamp( Math.max( span[ 0 ], span[ 1 ] ) );
		if ( s1 - s0 < 0.6 * d ) { const c = 0.5 * ( s0 + s1 ); s0 = clamp( c - 0.3 * d ); s1 = clamp( c + 0.3 * d ); }
		return { s0, s1, partIds: pr.partIds.slice(), joint, jointS: joint === null ? null : joints[ joint ] };

	}

	for ( const pr of out ) pr.focus = focusOf( pr );
	const dismissed = model.dismissed || [];
	return dismissed.length ? out.filter( pr => ! dismissed.includes( problemKey( pr ) ) ) : out;

}
