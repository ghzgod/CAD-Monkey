// The field loader: real progress for "Setting up the field".
// Progress = the stages that finished (weighted by their measured share of a cold load) plus how far the current
// stage got: bytes of finished downloads for the land and the monkey, pipelines drained for the shaders.
// The number on screen eases toward the true value and never moves backwards.
import { GPU } from '../engine/gpu/GPU.js';

// share of a cold load per stage, from the measured cold load: land 44 %, scene 26 %, shaders 23 %, monkey 5 %
export const STAGES = [
	{ id: 'graphics', label: 'Starting the graphics', weight: 1 },
	{ id: 'sky', label: 'Building the sky', weight: 3 },
	{ id: 'land', label: 'Growing the grass', weight: 42, bytes: 'land' },
	{ id: 'scene', label: 'Planting the trees', weight: 26 },
	{ id: 'shaders', label: 'Compiling shaders', weight: 23, pipes: true },
	{ id: 'monkey', label: 'Bringing the monkey', weight: 5, bytes: 'monkey' },
];
// download sizes of a cold load, bytes ( measured ): the land stage and the monkey stage
export const EXPECTED = { land: 15.0e6, monkey: 4.2e6 };

export class Progress {

	constructor() {

		this.reset();

	}

	reset() {

		this.index = - 1; this.done = true; this.value = 0; this.label = ''; this.detail = '';
		this.bytes = 0; this.maxPending = 0; this.t0 = performance.now(); this.times = [];
		this.listeners = new Set();

	}

	begin( { monkey = true } = {} ) {

		this.skipMonkey = ! monkey; this.bytesAll = 0;
		this.index = - 1; this.done = false; this.value = 0; this.t0 = performance.now(); this.times = [];
		this._seen = new Set();
		this._obs = new PerformanceObserver( ( list ) => { for ( const e of list.getEntries() ) this.count( e ); } );
		try { this._obs.observe( { type: 'resource', buffered: false } ); } catch { /* no resource timing */ }
		this._poll = setInterval( () => this.update(), 80 );
		this.bytesBy = { land: 0, monkey: 0 };
		this.stageBytes = 0; this.stageStart = performance.now(); this.maxPending = 0; this.detail = '';

	}

	count( e ) {

		if ( this._seen.has( e.name + e.startTime ) ) return;
		this._seen.add( e.name + e.startTime );
		const n = e.encodedBodySize || e.decodedBodySize || e.transferSize || 0;
		this.stageBytes += n; this.bytesAll += n;
		this.totalBytes = ( this.totalBytes || 0 ) + n;

	}

	/** enter a stage by id; the stage before it is complete */
	stage( id ) {

		if ( this.index >= 0 ) {

			const s = STAGES[ this.index ];
			this.times.push( { id: s.id, ms: performance.now() - this.stageStart, bytes: this.stageBytes } );

		}

		this.index = STAGES.findIndex( ( s ) => s.id === id );
		this.stageStart = performance.now(); this.stageBytes = 0; this.maxPending = 0; this.detail = '';
		this.update();

	}

	finish() {

		if ( this.index >= 0 ) this.times.push( { id: STAGES[ this.index ].id, ms: performance.now() - this.stageStart, bytes: this.stageBytes } );
		this.index = STAGES.length; this.done = true;
		clearInterval( this._poll ); if ( this._obs ) this._obs.disconnect();
		this.update();

	}

	update() {

		let v = 0;
		const wt = ( s ) => ( s.id === 'monkey' && this.skipMonkey ? 0 : s.weight );
		const total = STAGES.reduce( ( a, s ) => a + wt( s ), 0 );
		for ( let i = 0; i < STAGES.length; i ++ ) if ( i < this.index ) v += wt( STAGES[ i ] );
		this.base = v / total; // where this stage starts, 0 to 1
		const s = STAGES[ this.index ];
		if ( s && ! this.done ) {

			let f = 0;
			this.detail = '';
			if ( s.bytes ) f = Math.min( 0.95, ( s.bytes === 'land' ? this.bytesAll : this.stageBytes ) / EXPECTED[ s.bytes ] );
			if ( s.pipes ) {

				// pipelines keep being requested while the field warms up: count every one that appeared, and the ones that resolved
				const pend = GPU._pending ? GPU._pending.size : 0;
				if ( this._lastPend === undefined || this.index !== this._pipeStage ) { this._lastPend = 0; this.maxPending = 0; this._pipeStage = this.index; }
				if ( pend > this._lastPend ) this.maxPending += pend - this._lastPend;
				this._lastPend = pend;
				if ( this.maxPending > 0 ) { f = Math.min( 0.97, ( this.maxPending - pend ) / this.maxPending ); this.detail = ` ${ this.maxPending - pend } of ${ this.maxPending }`; }

			}

			v += wt( s ) * f;
			this.label = s.label + this.detail;

		}

		const t = this.done ? 1 : v / total;
		this.value = Math.max( this.value, Math.min( 1, t ) ); // never backwards
		for ( const l of this.listeners ) l( this );

	}

}

/** the overlay: track, fill, percentage in the readout font, stage line */
export class Loader {

	constructor( fade ) {

		this.fade = fade;
		fade.insertAdjacentHTML( 'beforeend', `<div class="load" id="load" hidden><div class="load-row"><div class="load-trk"><i id="load-fill"></i></div><b id="load-pct" aria-hidden="true">0</b></div><small id="load-stage"></small></div>` );
		this.root = fade.querySelector( '#load' ); this.fill = fade.querySelector( '#load-fill' ); this.pct = fade.querySelector( '#load-pct' ); this.stage = fade.querySelector( '#load-stage' );
		this.shown = 0; this.target = 0; this.raf = 0; this.active = false; this.marks = []; this.text = '';
		this.log = []; // what the screen showed, for the test
		this.root.setAttribute( 'role', 'progressbar' ); this.root.setAttribute( 'aria-valuemin', '0' ); this.root.setAttribute( 'aria-valuemax', '100' );

	}

	attach( progress ) {

		this.progress = progress;
		this.off = () => progress.listeners.delete( this.on );
		this.on = ( p ) => {

			this.target = Math.max( this.target, p.value * 100 );
			const last = this.marks[ this.marks.length - 1 ];
			if ( p.label && ( ! last || last.text !== p.label ) ) { this.marks.push( { at: p.index !== this._idx ? p.base * 100 : this.target, text: p.label } ); this._idx = p.index; } // the line under the bar follows the number on screen, not the load
			if ( ! this.raf ) this.tick();

		};
		progress.listeners.add( this.on );

	}

	show( from = 0 ) {

		this.shown = from; this.target = from; this.holdAt = null; this.log = []; this.marks = [ { at: 0, text: this.progress ? this.progress.label : '' } ]; this.text = ''; this._idx = this.progress ? this.progress.index : - 1; this.active = true; this.root.hidden = false;
		this.render( from );

	}

	/** 100%, held for a beat, then the bar goes */
	async finish() {

		this.target = 100;
		const t0 = performance.now();
		if ( ! this.raf ) this.tick();
		while ( this.holdAt != null || ( this.shown < 100 && performance.now() - t0 < 900 ) ) await new Promise( ( r ) => setTimeout( r, 30 ) );
		cancelAnimationFrame( this.raf ); this.raf = 0; this.shown = 100;
		this.render( 100 );
		await new Promise( ( r ) => setTimeout( r, 160 ) );
		this.hide();

	}

	hide() {

		this.active = false; this.root.hidden = true; cancelAnimationFrame( this.raf ); this.raf = 0;

	}

	tick() {

		if ( ! this.active ) { this.raf = 0; return; }
		const reduce = matchMedia( '(prefers-reduced-motion: reduce)' ).matches;
		const goal = this.holdAt != null ? Math.min( this.target, this.holdAt ) : this.target; // holdAt: the tests freeze the display to take a screenshot
		if ( reduce ) this.shown = goal;
		else this.shown = Math.max( this.shown, this.shown + ( goal - this.shown ) * 0.18 + ( goal > this.shown ? 0.05 : 0 ) );
		if ( goal - this.shown < 0.05 ) this.shown = goal;
		this.render( this.shown );
		this.raf = this.shown < goal ? requestAnimationFrame( () => this.tick() ) : 0;

	}

	render( v ) {

		const n = Math.min( 100, Math.round( v ) );
		this.fill.style.transform = `scaleX(${ ( Math.min( 100, v ) / 100 ).toFixed( 4 ) })`;
		this.pct.textContent = String( n );
		this.root.setAttribute( 'aria-valuenow', String( n ) );
		for ( const m of this.marks ) if ( m.at <= v + 0.001 ) this.text = m.text;
		this.stage.textContent = this.text;
		const last = this.log[ this.log.length - 1 ];
		if ( ! last || last.pct !== n || last.text !== this.stage.textContent ) this.log.push( { pct: n, text: this.stage.textContent } );

	}

}
