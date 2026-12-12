// The motor picker: impulse-class groups, sort orders, per-motor numbers and a true-scale drawing.
// Pure helpers only; FieldScreen owns the state and the DOM events.

import { esc } from './util.js';
import { icon } from './icons.js';

export const GROUPS = [
	{ id: 'small', name: 'Small', note: '1/2A to A' },
	{ id: 'medium', name: 'Medium', note: 'B to C' },
	{ id: 'big', name: 'Big', note: 'D to E' },
	{ id: 'xl', name: 'Extra large', note: 'F to G' },
];

/** NAR class of a motor: anything under A and A itself is Small, anything over G is Extra large */
export function groupOf( meta ) {

	const c = String( meta.impulseClass || '' ).toUpperCase();
	if ( c === 'B' || c === 'C' ) return 'medium';
	if ( c === 'D' || c === 'E' ) return 'big';
	if ( c > 'E' && c.length === 1 ) return 'xl';
	return 'small';

}

export const SORTS = [
	{ id: 'apogee', name: 'Highest', key: ( s ) => s.apogee, unit: 'predicted apogee' },
	{ id: 'speed', name: 'Fastest', key: ( s ) => s.maxSpeed, unit: 'predicted top speed' },
	{ id: 'kick', name: 'Hardest kick', key: ( s ) => s.railExit, unit: 'speed leaving the rod' },
	{ id: 'power', name: 'Most power', key: ( s ) => s.totalImpulse, unit: 'total impulse' },
	{ id: 'burn', name: 'Longest burn', key: ( s ) => s.burnTime, unit: 'burn time' },
];
export const DEFAULT_SORT = 'apogee';
export const MIN_TW = 5;

/** what the Auto pick menu offers: the all-round rating, then one goal per sort */
export const GOALS = [ { id: 'best', name: 'Best all-round' }, ...SORTS.map( ( s ) => ( { id: s.id, name: s.id === 'kick' ? 'Hardest kick off the rod' : s.name } ) ) ];
export const DEFAULT_GOAL = 'best';

/**
 * Speed at the end of the rod, from the motor's own thrust curve with drag left out (it is small at rod speeds).
 * @param {{t:Float64Array|number[], F:Float64Array|number[], propMass:number, totalMass:number}} curve
 * @param {number} dryMass kg, rocket with parachute and no motor
 * @param {number} railLen m
 * @param {number} angle rad from vertical
 * @param {number} [count] identical motors fired together (a cluster mount), default 1
 * @returns {number} m/s, 0 when the motor cannot lift the rocket off
 */
export function railExitSpeed( curve, dryMass, railLen, angle, count = 1 ) {

	if ( count > 1 ) curve = { t: curve.t, F: Array.from( curve.F, ( f ) => f * count ), propMass: curve.propMass * count, totalMass: curve.totalMass * count, totalImpulse: ( curve.totalImpulse || integrate( curve.t, curve.F ) ) * count };
	const { t, F } = curve, n = t.length;
	const total = curve.totalImpulse || integrate( t, F );
	const g = 9.81 * Math.cos( angle );
	const dt = 0.001;
	let time = 0, s = 0, v = 0, burned = 0, k = 0;
	const tEnd = t[ n - 1 ];
	for ( let step = 0; step < 6000 && time < tEnd; step ++ ) {

		while ( k < n - 2 && t[ k + 1 ] <= time ) k ++;
		const f = ( time - t[ k ] ) / Math.max( t[ k + 1 ] - t[ k ], 1e-12 );
		const thrust = F[ k ] + f * ( F[ k + 1 ] - F[ k ] );
		const m = dryMass + curve.totalMass - curve.propMass * ( burned / total );
		const a = thrust / m - g;
		if ( a > 0 || v > 0 ) { v = Math.max( 0, v + a * dt ); s += v * dt; }
		burned += thrust * dt;
		time += dt;
		if ( s >= railLen ) return v;

	}
	return 0;

}

function integrate( t, F ) {

	let sum = 0;
	for ( let i = 1; i < t.length; i ++ ) sum += 0.5 * ( F[ i ] + F[ i - 1 ] ) * ( t[ i ] - t[ i - 1 ] );
	return sum;

}

/** liftoff weight ratio: average thrust over weight with the motor loaded */
export function thrustToWeight( meta, dryMass, count = 1 ) {

	return count * meta.avgThrust / ( ( dryMass + count * meta.totalMass ) * 9.81 );

}

/** the number a motor is ranked by under a sort; motors that cannot lift or never leave the rod rank below everything */
function sortValue( m, stats, sortId ) {

	const s = SORTS.find( ( x ) => x.id === sortId ) || SORTS[ 0 ];
	const st = stats.get( m.id ) || {};
	if ( [ 'apogee', 'speed', 'kick' ].includes( s.id ) && ( cannotLift( st ) || staysOnRod( st ) ) ) return - 1;
	const v = s.key( st );
	return Number.isFinite( v ) ? v : - Infinity;

}

/** best sorted order of one group's motors; motors without the sort's number go last */
export function sortMotors( list, stats, sortId ) {

	return list.slice().sort( ( a, b ) => sortValue( b, stats, sortId ) - sortValue( a, stats, sortId ) || a.totalMass - b.totalMass || a.id.localeCompare( b.id ) );

}

/**
 * Group ids in display order. Under every sort, the default included, the group holding the best motor for that sort comes
 * first. Ties keep the natural order (Small, Medium, Big, Extra large), and so does an unknown sort id.
 */
export function orderGroups( byGroup, stats, sortId ) {

	const ids = GROUPS.map( ( g ) => g.id );
	if ( ! SORTS.some( ( s ) => s.id === sortId ) ) return ids;
	const best = ( id ) => { const l = sortMotors( byGroup.get( id ) || [], stats, sortId ); return l.length ? sortValue( l[ 0 ], stats, sortId ) : - Infinity; };
	const rank = new Map( ids.map( ( id ) => [ id, best( id ) ] ) );
	return ids.slice().sort( ( a, b ) => rank.get( b ) - rank.get( a ) || ids.indexOf( a ) - ids.indexOf( b ) );

}

// ---------------------------------------------------------------- drawings

const LOOK = {
	paper: { body: '#CDA46B', band: '#C8322B', stripe: '#F4EEE2', nozzle: '#8C8478', cap: '#B58C55' },
	quest: { body: '#CDA46B', band: '#2F5BD3', stripe: '#F4EEE2', nozzle: '#8C8478', cap: '#B58C55' },
	aluminum: { body: '#B7BDC5', band: '#7C838D', stripe: '#D9DDE2', nozzle: '#2B2D31', cap: '#8E959E' },
	composite: { body: '#2A2C31', band: '#555963', stripe: '#3B3E45', nozzle: '#17181B', cap: '#1E2024' },
};

/**
 * Side view of one motor, nozzle on the left, drawn at `scale` px per mm so rows compare by eye.
 * @returns {string} inline svg
 */
export function motorSvg( meta, scale, boxW, boxH ) {

	const L = meta.length * 1000 * scale, D = meta.diameter * 1000 * scale;
	const look = meta.caseType === 'paper' ? ( meta.manufacturer === 'Quest' ? LOOK.quest : LOOK.paper ) : meta.caseType === 'composite' ? LOOK.composite : LOOK.aluminum;
	const y = ( boxH - D ) / 2;
	const nz = Math.max( 1.5, L * 0.07 );
	const nzH = D * 0.62;
	const paper = meta.caseType === 'paper';
	const bandW = Math.max( 1.2, L * 0.16 ), bandX = nz + ( L - nz ) * 0.3;
	const parts = [
		`<rect class="mo" x="${ nz.toFixed( 2 ) }" y="${ y.toFixed( 2 ) }" width="${ ( L - nz ).toFixed( 2 ) }" height="${ D.toFixed( 2 ) }" rx="${ Math.min( 1.5, D / 5 ).toFixed( 2 ) }" fill="${ look.body }"/>`,
		paper
			? `<rect x="${ bandX.toFixed( 2 ) }" y="${ y.toFixed( 2 ) }" width="${ bandW.toFixed( 2 ) }" height="${ D.toFixed( 2 ) }" fill="${ look.band }"/><rect x="${ ( bandX + bandW * 0.42 ).toFixed( 2 ) }" y="${ y.toFixed( 2 ) }" width="${ ( bandW * 0.16 ).toFixed( 2 ) }" height="${ D.toFixed( 2 ) }" fill="${ look.stripe }"/>`
			: `<rect x="${ ( L - Math.max( 1.5, L * 0.05 ) ).toFixed( 2 ) }" y="${ y.toFixed( 2 ) }" width="${ Math.max( 1.5, L * 0.05 ).toFixed( 2 ) }" height="${ D.toFixed( 2 ) }" fill="${ look.band }"/><rect x="${ ( nz + 1 ).toFixed( 2 ) }" y="${ ( y + D * 0.14 ).toFixed( 2 ) }" width="${ Math.max( 0, L - nz - 2 ).toFixed( 2 ) }" height="${ Math.max( 0.6, D * 0.1 ).toFixed( 2 ) }" fill="${ look.stripe }" opacity=".55"/>`,
		`<rect class="mo" x="0" y="${ ( ( boxH - nzH ) / 2 ).toFixed( 2 ) }" width="${ ( nz + 0.5 ).toFixed( 2 ) }" height="${ nzH.toFixed( 2 ) }" rx="1" fill="${ look.nozzle }"/>`,
	];
	return `<svg class="mdraw" width="${ boxW }" height="${ boxH }" viewBox="0 0 ${ boxW } ${ boxH }" aria-hidden="true"><g transform="translate(${ ( ( boxW - L ) / 2 ).toFixed( 2 ) } 0)">${ parts.join( '' ) }</g></svg>`;

}

// ---------------------------------------------------------------- markup

const fmt = ( v, d = 0 ) => ( Number.isFinite( v ) ? v.toFixed( d ) : '…' );

/** no lift: the motor cannot raise this rocket off the rod at all */
export const cannotLift = ( s ) => s.tw <= 1 || ( Number.isFinite( s.apogee ) && s.apogee < 0.5 );

/** lifts off but never clears the rod: the simulated rod-exit speed is nil */
export const staysOnRod = ( s ) => ! cannotLift( s ) && Number.isFinite( s.railExit ) && s.railExit < 0.5;

/** a motor the picker can offer: it lifts, clears the rod and has the safe thrust to weight */
export const flies = ( s ) => ! cannotLift( s ) && ! staysOnRod( s ) && ! ( s.tw < MIN_TW ) && ! unstableOverhang( s );

/** a motor sticking out of the mount that moves the CG aft of the CP: the real margin ( calibers, from the physics ) is negative */
export const unstableOverhang = ( s ) => s.overhang > 0 && Number.isFinite( s.margin ) && s.margin < 0;

/**
 * one row; `s` holds the numbers (some may still be missing while the physics runs).
 * The cell for the active sort is marked `.key` (accent colour, heavier weight) and carries `data-sort`.
 */
export function motorRow( meta, s, on, scale, sortId = DEFAULT_SORT, kept = false ) {

	const stuck = staysOnRod( s );
	const dead = cannotLift( s ) || stuck;
	const weak = ! dead && s.tw < MIN_TW;
	const tail = unstableOverhang( s );
	const delay = s.delay === null ? 'none' : fmt( s.delay ) + ' s';
	const num = ( v, d, unit ) => ( Number.isFinite( v ) ? fmt( Math.max( 0, v ), d ) + ' ' + unit : '…' );
	const cell = ( id, v, label ) => `<span class="c${ sortId === id ? ' key' : '' }"${ sortId === id ? ` data-sort="${ id }"` : '' }><b>${ v }</b><i>${ label }</i></span>`;
	const cells = [];
	if ( ! dead ) {

		cells.push( cell( 'apogee', num( s.apogee, 0, 'm' ), 'apogee' ) );
		// the speed slot shows the sorted number when that is rod speed or burn time
		if ( sortId === 'kick' ) cells.push( cell( 'kick', num( s.railExit, 0, 'm/s' ), 'leaves rod' ) );
		else if ( sortId === 'burn' ) cells.push( cell( 'burn', fmt( s.burnTime, 2 ) + ' s', 'burn time' ) );
		else cells.push( cell( 'speed', num( s.maxSpeed, 0, 'm/s' ), 'top speed' ) );

	} else if ( sortId === 'burn' ) cells.push( cell( 'burn', fmt( s.burnTime, 2 ) + ' s', 'burn time' ) );

	cells.push( cell( 'power', fmt( s.totalImpulse, s.totalImpulse < 10 ? 1 : 0 ) + ' Ns', 'impulse' ) );
	cells.push( cell( 'tw', fmt( s.tw, 1 ) + ':1', 'thrust:wt' ) );
	cells.push( cell( 'delay', delay, 'delay' ) );
	return `<div class="motor${ on ? ' on' : '' }${ weak || dead || tail ? ' weak' : '' }" data-id="${ esc( meta.id ) }" role="button" tabindex="0" aria-pressed="${ on }">
		<div class="mdw">${ motorSvg( meta, scale, 58, 30 ) }</div>
		<div class="mtx"><div class="mh"><b>${ esc( meta.designation ) }</b><span>${ esc( meta.manufacturer ) }</span></div>
		${ dead ? `<div class="mx">${ stuck ? 'Never leaves the rod' : 'Can\'t lift this rocket' }</div>` : '' }
		<div class="ms" style="grid-template-columns:repeat(${ cells.length },auto)">${ cells.join( '' ) }</div>
		${ s.overhang > 0 ? `<div class="mk">sticks out ${ Math.round( s.overhang ) } mm</div>` : '' }
		${ unstableOverhang( s ) ? '<div class="mw">Sticks out too far to fly stable</div>' : '' }
		${ weak ? '<div class="mw">Too weak to leave the rod safely</div>' : '' }
		${ kept ? '<div class="mk">Your pick, kept in the list</div>' : '' }</div></div>`;

}

/** the whole picker body: sort select, reset, and the groups */
export function motorListHtml( { motors, stats, sortId, selectedId, open, scale, counts = [], count = 1, mounts = [], mount = '', hideDead = false, goal = DEFAULT_GOAL, goalOpen = false } ) {

	const byGroup = new Map( GROUPS.map( ( g ) => [ g.id, [] ] ) );
	// with the filter on, motors that cannot fly are left out; the selected motor always stays, marked
	const shown = hideDead ? motors.filter( ( m ) => m.id === selectedId || flies( stats.get( m.id ) || {} ) ) : motors;
	for ( const m of shown ) byGroup.get( groupOf( m ) ).push( m );
	const sort = SORTS.find( ( s ) => s.id === sortId ) || SORTS[ 0 ];
	const head = `<div class="msort"><label for="f-msort">Sort by</label><select class="sel" id="f-msort">${ SORTS.map( ( s ) => `<option value="${ s.id }"${ s.id === sort.id ? ' selected' : '' }>${ s.name }, ${ s.unit }</option>` ).join( '' ) }</select><button class="ibtn" id="f-msort-reset" title="Back to Highest" aria-label="Reset sort to Highest"${ sort.id === DEFAULT_SORT ? ' hidden' : '' }>${ icon( 'i-undo' ) }</button></div>`;
	const body = orderGroups( byGroup, stats, sort.id ).map( ( id ) => GROUPS.find( ( g ) => g.id === id ) ).map( ( g ) => {

		const list = byGroup.get( g.id );
		if ( ! list.length ) return '';
		const isOpen = open.has( g.id );
		const rows = sortMotors( list, stats, sort.id ).map( ( m ) => motorRow( m, stats.get( m.id ) || {}, m.id === selectedId, scale, sort.id, hideDead && ! flies( stats.get( m.id ) || {} ) ) ).join( '' );
		return `<div class="mgroup${ isOpen ? ' open' : '' }" data-group="${ g.id }"><button class="mgh" data-group="${ g.id }" aria-expanded="${ isOpen }"><span>${ g.name }</span><small>${ g.note }</small><em>${ list.length }</em><u></u></button><div class="mgb"${ isOpen ? '' : ' hidden' }>${ rows }</div></div>`;

	} ).join( '' );
	const many = counts.length > 1 || ( counts.length === 1 && counts[ 0 ] > 1 );
	const num = many ? `<div class="msort"><label for="f-mcount">Motors</label><select class="sel" id="f-mcount"${ counts.length < 2 ? ' disabled' : '' }>${ counts.map( ( n ) => `<option value="${ n }"${ n === count ? ' selected' : '' }>${ n } motor${ n === 1 ? '' : 's' } in the cluster</option>` ).join( '' ) }</select></div>` : '';
	const mnt = mounts.length > 1 ? `<div class="msort"><label for="f-mmount">Mount</label><select class="sel" id="f-mmount">${ mounts.map( ( o ) => `<option value="${ esc( o.id ) }"${ o.id === mount ? ' selected' : '' }>${ esc( o.label ) }</option>` ).join( '' ) }</select></div>` : '';
	const hide = `<div class="field-row mfilter"><label class="lbl" for="f-mhide">Hide motors that can't fly</label><span class="toggle"><input type="checkbox" id="f-mhide"${ hideDead ? ' checked' : '' }><i></i></span></div>`;
	const auto = `<div class="mauto"><button class="btn" id="f-mauto" aria-expanded="${ goalOpen }" aria-controls="f-mgoals">Auto pick</button>${ goalOpen ? `<div class="mgoals" id="f-mgoals" role="group" aria-label="What's the goal?"><b>What's the goal?</b>${ GOALS.map( ( x ) => `<button class="mgoal${ x.id === goal ? ' on' : '' }" data-goal="${ x.id }">${ x.name }</button>` ).join( '' ) }</div>` : '' }</div>`;
	return mnt + num + head + hide + auto + body;

}

/** the shared px-per-mm for a list: the longest motor fits the drawing, the widest fits its height */
export function drawingScale( motors, boxW = 58, boxH = 30 ) {

	let L = 1, D = 1;
	for ( const m of motors ) { L = Math.max( L, m.length * 1000 ); D = Math.max( D, m.diameter * 1000 ); }
	return Math.min( ( boxW - 2 ) / L, boxH / D );

}
