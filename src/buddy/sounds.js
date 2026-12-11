import { isMuted, onMuteChange } from '../audio/ui.js';

// Rare, quiet capuchin calls ( CC0, see public/sounds/buddy/LICENSE.md ). The file list is read from
// public/sounds/buddy/index.json. Nothing plays before the first user gesture, while muted, or closer
// than 20 s to the last call ( a call on a jump landing may follow after 6 s ).

const MIN_GAP = 20, LAND_GAP = 20, GAIN = 0.1; // files are peak-normalised to -6 dB: about -26 dBFS out, 18 dB under a UI click

export class BuddySounds {

	constructor() {

		this.ctx = null;
		this.buffers = [];
		this.last = - 1e9;
		this.unlocked = false;
		this.muted = isMuted();
		this.log = []; // for tests: { name, t }
		this.base = import.meta.env.BASE_URL + 'sounds/buddy/';
		onMuteChange( ( m ) => { this.muted = m; if ( m ) this.stop(); } );
		const go = () => this._unlock();
		for ( const ev of [ 'pointerdown', 'keydown', 'touchend' ] ) window.addEventListener( ev, go, { capture: true, once: true } );

	}

	async _unlock() {

		if ( this.unlocked ) return;
		this.unlocked = true;
		try {

			const AC = window.AudioContext || window.webkitAudioContext;
			if ( ! AC ) return;
			this.ctx = new AC();
			this.gain = this.ctx.createGain();
			this.gain.gain.value = GAIN;
			this.gain.connect( this.ctx.destination );
			const a = new Audio();
			const ext = a.canPlayType( 'audio/ogg; codecs=opus' ) ? 'ogg' : 'm4a';
			const list = await ( await fetch( this.base + 'index.json' ) ).json();
			for ( const name of list ) {

				try {

					const buf = await ( await fetch( `${ this.base }${ name }.${ ext }` ) ).arrayBuffer();
					this.buffers.push( { name, buf: await this.ctx.decodeAudioData( buf ) } );

				} catch ( e ) { /* a missing file is skipped */ }

			}

		} catch ( e ) { /* no audio: stay silent */ }

	}

	stop() {

		if ( this.cur ) { try { this.cur.stop(); } catch ( e ) { /* ended */ } this.cur = null; }

	}

	// kind: 'idle' | 'land'. Returns the name played, or null.
	play( kind = 'idle', now = performance.now() / 1000 ) {

		if ( this.muted || isMuted() || ! this.ctx || ! this.buffers.length || this.ctx.state !== 'running' ) return null;
		if ( now - this.last < ( kind === 'land' ? LAND_GAP : MIN_GAP ) ) return null;
		const b = this.buffers[ Math.floor( Math.random() * this.buffers.length ) ];
		const src = this.ctx.createBufferSource();
		src.buffer = b.buf;
		src.connect( this.gain );
		src.start();
		this.cur = src;
		this.last = now;
		this.log.push( { name: b.name, t: now, kind } );
		return b.name;

	}

}
