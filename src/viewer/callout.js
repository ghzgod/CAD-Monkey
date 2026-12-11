import './viewer.css';

// The "Can it fly?" callout: a card tied to the focused part by a 1 px leader line in the severity colour.

export const SEVERITY = { block: '#D7262E', warn: '#F2BE22', info: '#2F5BD3' };

const WHY = {
	'unstable': 'The point where air pushes on the rocket is ahead of its balance point, so it tumbles instead of flying straight. Fins at the tail, or weight in the nose, move the balance forward.',
	'no-nose': 'Nothing closes the top, so air tears at the open tube and the airframe drags badly.',
	'no-mount': 'There is no tube to hold the motor, so it would shoot out of the back instead of pushing the rocket.',
	'loose-fit': 'The motor is smaller than the tube holding it. It can rattle and slide, so wrap it with masking tape until it fits snug.',
	'no-launch-guide': 'Without a lug or rail button the rocket cannot ride a launch rail and leaves the pad at a random angle.',
	'no-recovery-bay': 'There is no room above the motor for a parachute, so the rocket would come down at full speed.',
	'unmated': 'These parts did not snap onto the stack on their own. Place them by hand so the rocket is whole.',
	'outlier': 'These shells sit far from the rest of the rocket, so they were left out. You can restore them.',
	'thin-wall': 'These walls are thinner than the printer can lay down in solid perimeters, so they print weak or with gaps.'
};

const esc = ( s ) => String( s ).replace( /[&<>"]/g, ( c ) => ( { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ c ] ) );

export function fixLabel( fx ) {

	const p = fx.params || {};
	if ( fx.kind === 'fins' ) return `Add ${ p.n || '' } clear fins`.replace( '  ', ' ' );
	if ( fx.kind === 'mount' ) return `Add ${ p.innerDiameter ? Math.round( p.innerDiameter * 1000 ) + ' mm ' : '' }mount`.replace( '  ', ' ' );
	if ( fx.kind === 'lug' ) return 'Add a launch lug';
	if ( fx.kind === 'noseWeight' ) return `Add ${ p.mass ? Math.round( p.mass * 1000 ) + ' g of ' : '' }nose weight`;
	return 'Fix it';

}

const visibleRect = ( sel ) => {

	const el = document.querySelector( sel );
	if ( ! el ) return null;
	const cs = getComputedStyle( el );
	if ( cs.display === 'none' || cs.visibility === 'hidden' ) return null;
	const r = el.getBoundingClientRect();
	return r.width > 2 && r.height > 2 ? r : null;

};

/** the part of the viewport no panel covers: { x0, y0, x1, y1 } in CSS px */
export function freeRect() {

	const W = innerWidth, H = innerHeight;
	const out = { x0: 0, y0: 0, x1: W, y1: H };
	const phone = W < 700;
	const top = visibleRect( '.top' );
	if ( top ) out.y0 = Math.max( out.y0, top.bottom );
	const left = visibleRect( '#left' ), right = visibleRect( '#right' ), dock = visibleRect( '#dock' );
	if ( ! phone ) {

		if ( left && left.left < W / 2 ) out.x0 = Math.max( out.x0, left.right );
		if ( right && right.right > W / 2 ) out.x1 = Math.min( out.x1, right.left );

	}

	if ( dock && dock.top > H / 3 ) out.y1 = Math.min( out.y1, dock.top );
	if ( phone ) { const tabs = visibleRect( '.tabs' ); if ( tabs && tabs.top > H / 2 ) out.y1 = Math.min( out.y1, tabs.top - 6 ); }
	return out;

}

export class Callout {

	constructor( { onFix = null, onClose = null } = {} ) {

		this.onFix = onFix; this.onClose = onClose;
		this.svg = document.createElementNS( 'http://www.w3.org/2000/svg', 'svg' );
		this.svg.setAttribute( 'class', 'cm-layer' );
		this.svg.setAttribute( 'aria-hidden', 'true' );
		this.line = document.createElementNS( 'http://www.w3.org/2000/svg', 'line' );
		this.dot = document.createElementNS( 'http://www.w3.org/2000/svg', 'circle' );
		this.ring = document.createElementNS( 'http://www.w3.org/2000/svg', 'circle' );
		this.ring.setAttribute( 'fill', 'none' ); this.ring.setAttribute( 'stroke-width', '1' ); this.ring.setAttribute( 'r', '9' );
		this.dot.setAttribute( 'r', '3.5' );
		this.halo = document.createElementNS( 'http://www.w3.org/2000/svg', 'line' );
		this.halo.setAttribute( 'class', 'cm-halo' );
		this.svg.append( this.halo, this.line, this.ring, this.dot );
		this.card = document.createElement( 'div' );
		this.card.className = 'cm-callout';
		this.card.setAttribute( 'role', 'dialog' );
		this.card.setAttribute( 'aria-live', 'polite' );
		this.card.addEventListener( 'click', ( e ) => this._click( e ) );
		this.problem = null;
		this.on = false;
		document.body.append( this.svg, this.card );
		this.svg.style.display = 'none';
		this.card.style.display = 'none';

	}

	show( problem, index, model ) {

		this.problem = problem; this.index = index; this.model = model;
		const col = SEVERITY[ problem.severity ] || SEVERITY.warn;
		this.col = col;
		this.card.style.setProperty( '--sev', col );
		const fixes = [ problem.fix, ...( problem.alternatives || [] ) ].filter( Boolean );
		this.card.innerHTML = `<button class="cm-x" aria-label="Close" data-cm="close"><svg viewBox="0 0 24 24" stroke-width="2.2"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
			<div class="cm-title">${ esc( problem.message ) }</div>
			<div class="cm-why">${ esc( WHY[ problem.code ] || 'This changes how the rocket prints or flies.' ) }</div>
			${ fixes.length ? `<div class="cm-btns">${ fixes.map( ( fx, k ) => `<button class="btn ${ k === 0 ? 'primary' : '' }" data-act="fix" data-i="${ index }" data-k="${ k }"><svg aria-hidden="true"><use href="#i-wand"/></svg>${ esc( fixLabel( fx ) ) }</button>` ).join( '' ) }</div>` : '' }`;
		this.line.setAttribute( 'stroke', col ); this.ring.setAttribute( 'stroke', col ); this.dot.setAttribute( 'fill', col );
		this.card.style.display = ''; this.svg.style.display = '';
		this.card.classList.toggle( 'sheet', innerWidth < 700 );
		this.on = true;
		requestAnimationFrame( () => { if ( this.on ) this.card.classList.add( 'on' ); } );

	}

	hide() {

		this.on = false; this.problem = null;
		this.card.classList.remove( 'on' );
		this.card.style.display = 'none'; this.svg.style.display = 'none';

	}

	get visible() { return this.on; }

	/** rect of the card in CSS px ( or null ) */
	rect() { return this.on ? this.card.getBoundingClientRect() : null; }

	_click( e ) {

		const t = e.target.closest( '[data-cm="close"], [data-act="fix"]' );
		if ( ! t ) return;
		e.stopPropagation();
		if ( t.dataset.cm === 'close' ) { if ( this.onClose ) this.onClose(); return; }
		const i = + t.dataset.i, k = + t.dataset.k;
		const real = document.querySelector( `#left-body [data-act="fix"][data-i="${ i }"][data-k="${ k }"]` );
		if ( real ) { real.click(); return; }
		const fx = [ this.problem.fix, ...( this.problem.alternatives || [] ) ].filter( Boolean )[ k ];
		if ( this.onFix ) this.onFix( { problem: this.problem, fix: fx, i, k } );

	}

	/** place the card for an anchor ( CSS px ) and draw the leader */
	place( ax, ay ) {

		if ( ! this.on ) return;
		const W = innerWidth, free = freeRect(), card = this.card;
		const phone = W < 700;
		card.classList.toggle( 'sheet', phone );
		const gap = 52, m = 12;
		let cw, ch, x, y;
		if ( phone ) {

			card.style.left = ''; card.style.top = 'auto';
			card.style.bottom = Math.round( innerHeight - free.y1 + 8 ) + 'px';
			const r = card.getBoundingClientRect();
			cw = r.width; ch = r.height; x = r.left; y = r.top;

		} else {

			card.style.bottom = 'auto';
			const r0 = card.getBoundingClientRect();
			cw = r0.width; ch = r0.height;
			const fits = ( px, py ) => px >= free.x0 + m && px + cw <= free.x1 - m && py >= free.y0 + m && py + ch <= free.y1 - m;
			const clampY = ( py ) => Math.max( free.y0 + m, Math.min( free.y1 - m - ch, py ) );
			const tries = [ [ ax + gap, clampY( ay - ch / 2 ) ], [ ax - gap - cw, clampY( ay - ch / 2 ) ] ];
			const clampX = ( px ) => Math.max( free.x0 + m, Math.min( free.x1 - m - cw, px ) );
			tries.push( [ clampX( ax - cw / 2 ), Math.min( free.y1 - m - ch, ay + gap ) ], [ clampX( ax - cw / 2 ), Math.max( free.y0 + m, ay - gap - ch ) ] );
			const clear = ( px, py ) => ! ( ax > px - 14 && ax < px + cw + 14 && ay > py - 14 && ay < py + ch + 14 );
			[ x, y ] = tries.find( ( [ px, py ] ) => fits( px, py ) && clear( px, py ) ) || tries.find( ( [ px, py ] ) => clear( px, py ) ) || tries[ 0 ];
			card.style.left = Math.round( x ) + 'px'; card.style.top = Math.round( y ) + 'px';

		}

		// the leader runs from the dot at the focus point to the nearest point of the card edge, and stops there
		const ex = Math.max( x, Math.min( x + cw, ax ) ), ey = Math.max( y, Math.min( y + ch, ay ) );
		const d = Math.hypot( ex - ax, ey - ay );
		const k = d > 0 ? 9 / d : 0;
		for ( const L of [ this.line, this.halo ] ) {

			L.setAttribute( 'x1', ax + ( ex - ax ) * k ); L.setAttribute( 'y1', ay + ( ey - ay ) * k );
			L.setAttribute( 'x2', ex ); L.setAttribute( 'y2', ey );
			L.style.display = d > 12 ? '' : 'none';

		}

		for ( const c of [ this.dot, this.ring ] ) { c.setAttribute( 'cx', ax ); c.setAttribute( 'cy', ay ); }

	}

	dispose() { this.svg.remove(); this.card.remove(); }

}
