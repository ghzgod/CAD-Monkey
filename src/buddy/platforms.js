// Where the buddy can stand: the top edges of the app's visible elements, plus the viewport floor.

const SOURCES = [
	[ 'button.btn', true ], [ '.ibtn', true ], [ '.brand', true ], [ '.top .tools', true ],
	[ '.drop', false ], [ '.slab', false ], [ '.dock', false ], [ '.asmbar', false ],
];

export const SHAKE_SELECTOR = 'button.btn, .ibtn, .brand, .top .tools';

// the elements a sitting buddy must never overlap: anything that is not the empty backdrop
export function isBackdrop( el ) {

	return ! el || el === document.documentElement || el === document.body || el.id === 'stage' || el.id === 'field' || el.id === 'app' || el.classList.contains( 'world' );

}

// frozen: Map( el -> rect ) of elements that are mid-shake, so their transform never moves their platform
export function collectPlatforms( vw, vh, bodyPx, frozen = null ) {

	const out = [];
	const seen = new Set();
	for ( const [ sel, shake ] of SOURCES ) {

		for ( const el of document.querySelectorAll( sel ) ) {

			if ( seen.has( el ) ) continue;
			seen.add( el );
			const r = frozen && frozen.has( el ) ? frozen.get( el ) : el.getBoundingClientRect();
			if ( r.width < 24 || r.height < 12 ) continue;
			if ( r.top < bodyPx + 6 || r.top > vh - 4 || r.right < 8 || r.left > vw - 8 ) continue;
			const cs = getComputedStyle( el );
			if ( cs.visibility === 'hidden' || cs.display === 'none' || parseFloat( cs.opacity ) < 0.1 ) continue;
			const x0 = Math.max( 0, r.left ), x1 = Math.min( vw, r.right );
			if ( x1 - x0 < 24 ) continue;
			// something else (another panel) covering the edge is not a place to stand
			if ( ! frozen || ! frozen.has( el ) ) {

				const hit = document.elementFromPoint( Math.min( vw - 1, Math.max( 0, ( x0 + x1 ) / 2 ) ), r.top + 3 );
				if ( ! hit || ! ( el === hit || el.contains( hit ) ) ) continue;

			}

			// a card and its inner slab share an edge: one platform
			if ( out.some( ( q ) => Math.abs( q.y - r.top ) < 1.5 && Math.abs( q.x0 - x0 ) < 3 && Math.abs( q.x1 - x1 ) < 3 ) ) continue;
			out.push( { el, x0, x1, y: r.top, shake, floor: false, rect: r } );

		}

	}

	out.push( { el: null, x0: 0, x1: vw, y: vh, shake: false, floor: true, rect: null } );
	return out;

}

// the first resting place for a sitting buddy: lowest and leftmost spot whose footprint covers only backdrop
export function choosePerch( platforms, vw, vh, bodyPx, { busy = null } = {} ) {

	const fw = bodyPx * 0.85, fh = bodyPx * 0.95;
	const band = vw >= 900 ? vw * 0.17 : vw * 0.2; // the centre of the 3D view, where the model sits
	const bz = busy || { x0: vw / 2 - band, x1: vw / 2 + band };
	const cands = [];
	for ( const p of platforms ) {

		const lo = p.x0 + fw / 2 + 4, hi = p.x1 - fw / 2 - 4;
		if ( hi < lo ) continue;
		for ( let x = lo; x <= hi; x += 14 ) cands.push( { p, x, y: p.y, score: x + ( vh - p.y ) * 1.3 + ( p.floor ? 0 : 40 ) } );

	}

	cands.sort( ( a, b ) => a.score - b.score );
	for ( const c of cands ) {

		const l = c.x - fw / 2, r = c.x + fw / 2, t = c.y - fh, b = c.y - 1;
		if ( t < 0 || r > vw - 2 || l < 2 ) continue;
		if ( r > bz.x0 && l < bz.x1 ) continue;
		if ( footprintFree( l, t, r, b ) ) return { x: c.x, y: c.y, plat: c.p, rect: { l, t, r, b } };

	}

	return null;

}

export function footprintFree( l, t, r, b ) {

	for ( let i = 0; i <= 4; i ++ ) {

		for ( let j = 0; j <= 4; j ++ ) {

			const hit = document.elementFromPoint( l + ( r - l ) * i / 4, t + ( b - t ) * j / 4 );
			if ( ! isBackdrop( hit ) ) return false;

		}

	}

	return true;

}
