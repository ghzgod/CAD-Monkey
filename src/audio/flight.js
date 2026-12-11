// Field sounds: real recordings ( CC0, see public/sounds/CREDITS.md ) on the shared context from ui.js. An igniter
// fizz, a motor roar, an ejection pop, a chute rustle, a landing thud, rain, and sparse one-shot birds and wind gusts.
// There is no continuous bed: the only loops are the roar ( while a motor burns ) and rain ( while it rains ).
// Every sound sits at a place in the world; the listener is the camera. Loudness falls with distance ( inverse law
// plus air absorption on the high end ) and the sound arrives late at the speed of sound, so with the camera on the
// ground a pop at 400 m lands over a second after you see the puff.

import { bus, sample, play, onMuteChange } from './ui.js';

const SOUND = 343; // m/s
const clamp = ( v, a, b ) => ( v < a ? a : v > b ? b : v );
const jitter = ( s ) => 1 + ( Math.random() * 2 - 1 ) * s;
const now = () => performance.now() / 1000;

/** loudness and the filter corner for a source at d metres; 1 m is the reference */
export function attenuate( d ) {

	return { gain: 1 / ( 1 + d / 4 ), lowpass: clamp( 16000 / ( 1 + d / 60 ), 600, 16000 ) };

}

export const delayFor = ( d ) => d / SOUND;

// where each sample sits relative to the others ( the files carry their real relative loudness; these trim them )
const LEVEL = { igniter: 1.4, pop: 0.75, thud: 0.8, chute: 1.4, roar: 0.8, rain: 1.6, gust: 1.5, bird: 2.0 };
const BIRDS = [ 'ambience/bird_1', 'ambience/bird_2', 'ambience/bird_3', 'ambience/bird_4', 'ambience/bird_5', 'ambience/bird_6' ];
const BIRD_GAP = [ 20, 60 ]; // seconds between calls
const GUST_WIND = 8, GUST_GAP = 15; // m/s, seconds
const near = ( g ) => Math.min( 1.2, g * 3 ); // the distance gain, as the field has always weighted it

/** motor class from its peak thrust: small motors are higher pitched and quieter, big ones lower and louder */
export function motorVoice( thrustMax ) {

	const f = Math.max( thrustMax, 1 );
	return { rate: clamp( 1.05 * Math.pow( 20 / f, 0.22 ), 0.72, 1.55 ), level: clamp( 0.45 + 0.55 * Math.log( f / 5 ) / Math.log( 100 / 5 ), 0.4, 1.15 ) };

}

export class FlightAudio {

	constructor() {

		this.log = []; // for the tests: { type, dist, delay }
		this.nodes = null; // no continuous graph any more; kept so old callers reading it get null
		this.listener = { x: 0, y: 1.5, z: 0 };
		this.env = { windSpeed: 3, rain: 0, gustiness: 0.25 };
		this.t = 0;
		this.roarV = null; // the burning motor's voice
		this.rainV = null;
		this.tailV = null; // the recorded tail-off after it
		this.birdAt = 0; // wall-clock seconds; 0 = not scheduled yet
		this.gustAt = 0;
		this.lastFizz = - 1e9;
		onMuteChange( ( m ) => { if ( m ) this._dropVoices(); } );

	}

	_ctx() { return bus(); }

	/** setting a loop's gain and stopping it a moment later */
	_fadeOut( v, tc = 0.05, stopAfter = 0.35 ) {

		const { ctx } = v;
		const t = ctx.currentTime;
		for ( const g of v.gains ) { g.gain.cancelScheduledValues( t ); g.gain.setTargetAtTime( 0, t, tc ); }
		for ( const s of v.srcs ) { try { s.stop( t + stopAfter ); } catch ( _ ) { /* already stopped */ } }

	}

	_dropVoices() {

		for ( const k of [ 'roarV', 'rainV', 'tailV' ] ) {

			const v = this[ k ];
			if ( v ) { for ( const s of v.srcs ) { try { s.stop(); } catch ( _ ) { /* ended */ } } this[ k ] = null; }

		}

	}

	/** the camera is the listener */
	setListener( p ) {

		this.listener.x = p.x; this.listener.y = p.y; this.listener.z = p.z;

	}

	distance( p ) {

		const l = this.listener;
		return Math.hypot( p.x - l.x, p.y - l.y, p.z - l.z );

	}

	_record( type, dist ) {

		const e = { type, dist, delay: delayFor( dist ) };
		this.log.push( e );
		if ( this.log.length > 400 ) this.log.shift();
		return e;

	}

	/** one sample at a place: late by the distance, quieter and duller with it */
	_spot( type, name, at, { level = 1, rate = 1, extraDelay = 0 } = {} ) {

		const dist = this.distance( at );
		const e = this._record( type, dist );
		const a = attenuate( dist );
		play( name, { gain: level * near( a.gain ), rate, lowpass: a.lowpass, delay: e.delay + extraDelay } );
		return e;

	}

	// ------------------------------------------------------------------ one-shots

	/** igniter: a match or sparkler fizz at the clips */
	fizz( at ) {

		const t = now();
		if ( t - this.lastFizz < 0.8 ) return this._record( 'fizz', this.distance( at ) ); // two calls in the same breath: one fizz
		this.lastFizz = t;
		return this._spot( 'fizz', 'flight/igniter', at, { level: LEVEL.igniter, rate: jitter( 0.04 ) } );

	}

	/** ejection charge: a small black-powder crack, and a moment later the chute cloth filling */
	pop( at, withChute = true ) {

		const e = this._spot( 'pop', 'flight/pop', at, { level: LEVEL.pop, rate: jitter( 0.05 ) } );
		if ( withChute ) this.chute( at, 0.35 );
		return e;

	}

	/** nylon cloth flapping as the canopy opens; after is the pause behind the pop, in seconds */
	chute( at, after = 0 ) {

		return this._spot( 'chute', 'flight/chute', at, { level: LEVEL.chute, rate: jitter( 0.04 ), extraDelay: after } );

	}

	/** a thud: the rocket or the monkey meeting the grass */
	thud( at, strength = 0.6 ) {

		const s = clamp( strength, 0.1, 1.2 );
		return this._spot( 'thud', 'flight/thud', at, { level: LEVEL.thud * Math.min( 1, 0.35 + s * 0.8 ), rate: jitter( 0.06 ) * ( 1.08 - s * 0.14 ) } );

	}

	/** a bird, from somewhere in the trees: one quiet one-shot */
	chirp() {

		const name = BIRDS[ Math.floor( Math.random() * BIRDS.length ) ];
		play( name, { gain: LEVEL.bird, rate: jitter( 0.05 ) } );

	}

	gust( w = 10 ) {

		play( 'ambience/gust', { gain: LEVEL.gust * clamp( ( w - GUST_WIND ) / 8, 0.3, 1 ), rate: jitter( 0.06 ) } );

	}

	// ------------------------------------------------------------------ the motor

	_startRoar( b, thrustMax ) {

		const { ctx, master } = b;
		const start = sample( 'flight/roar_start' ), loop = sample( 'flight/roar_loop' );
		if ( ! start || ! loop ) return null;
		const { rate, level } = motorVoice( thrustMax );
		const t0 = ctx.currentTime + 0.005;
		const vol = ctx.createGain(); vol.gain.value = 0;
		const air = ctx.createBiquadFilter(); air.type = 'lowpass'; air.frequency.value = 16000;
		const delay = ctx.createDelay( 8 );
		vol.connect( air ); air.connect( delay ); delay.connect( master );
		// the recorded ignition runs straight into a crossfaded loop of the plateau
		const sg = ctx.createGain(), lg = ctx.createGain();
		const s = ctx.createBufferSource(); s.buffer = start; s.playbackRate.value = rate; s.connect( sg ); sg.connect( vol );
		const l = ctx.createBufferSource(); l.buffer = loop; l.loop = true; l.playbackRate.value = rate; l.connect( lg ); lg.connect( vol );
		const sd = start.duration / rate, X = Math.min( 0.12, sd * 0.4 );
		sg.gain.setValueAtTime( 1, t0 ); sg.gain.setValueAtTime( 1, t0 + sd - X ); sg.gain.linearRampToValueAtTime( 0, t0 + sd );
		lg.gain.setValueAtTime( 0, t0 ); lg.gain.setValueAtTime( 0, t0 + sd - X ); lg.gain.linearRampToValueAtTime( 1, t0 + sd );
		s.start( t0 ); l.start( t0 + sd - X, Math.random() * 0.3 );
		const v = { ctx, vol, air, delay, srcs: [ s, l ], gains: [ sg, lg, vol ], rate, level, quiet: 0, ended: false };
		// loops are only stopped by us; the one-shot start ends by itself
		return v;

	}

	_endRoar() {

		const v = this.roarV;
		if ( ! v ) return;
		this.roarV = null;
		const { ctx } = v;
		const t = ctx.currentTime;
		// the sustain fades under the recorded tail-off, which plays at the level the burn had
		for ( const g of [ v.gains[ 0 ], v.gains[ 1 ] ] ) { g.gain.cancelScheduledValues( t ); g.gain.setTargetAtTime( 0, t, 0.03 ); }
		for ( const s of v.srcs ) { try { s.stop( t + 0.25 ); } catch ( _ ) { /* ended */ } }
		const tail = sample( 'flight/roar_tail' );
		if ( ! tail ) { v.vol.gain.setTargetAtTime( 0, t, 0.05 ); return; }
		const ts = ctx.createBufferSource(); ts.buffer = tail; ts.playbackRate.value = v.rate; ts.connect( v.vol ); ts.start( t );
		ts.onended = () => { if ( this.tailV === v ) this.tailV = null; try { v.vol.disconnect(); v.air.disconnect(); v.delay.disconnect(); } catch ( _ ) { /* gone */ } };
		v.srcs.push( ts );
		this.tailV = v;

	}

	/** the roar follows the motor: thrust in newtons ( 0 when it is out ), source position for distance and delay */
	roar( thrust, thrustMax, at ) {

		const b = this._ctx();
		if ( ! b ) return;
		const k = thrustMax > 0 ? clamp( thrust / thrustMax, 0, 1 ) : 0;
		const burning = k > 0.02 && b.live;
		const dist = this.distance( at ), a = attenuate( dist );
		const tNow = b.ctx.currentTime;
		if ( burning && ! this.roarV ) {

			// a motor that restarts while its tail still sounds ( a second run ) simply overlaps it
			this.roarV = this._startRoar( b, thrustMax );
			if ( this.roarV ) { this.roarV.delay.delayTime.value = Math.min( 7.5, delayFor( dist ) ); this.roarV.air.frequency.value = a.lowpass; }

		}

		const v = this.roarV;
		if ( v ) {

			if ( burning ) {

				v.quiet = 0;
				const g = v.level * LEVEL.roar * near( a.gain ) * Math.pow( clamp( 0.3 + 0.9 * k, 0.3, 1.15 ), 1.2 );
				v.vol.gain.setTargetAtTime( g, tNow, 0.05 );
				v.air.frequency.setTargetAtTime( a.lowpass, tNow, 0.1 );
				v.delay.delayTime.setTargetAtTime( Math.min( 7.5, delayFor( dist ) ), tNow, 0.05 );
				v.lastT = tNow;

			} else if ( ! b.live ) {

				this._dropVoices();

			} else if ( tNow - ( v.lastT || tNow ) > 0.1 ) this._endRoar();

		}

		this.lastRoar = { thrust, dist, delay: delayFor( dist ), gain: k * a.gain };

	}

	// ------------------------------------------------------------------ the meadow

	/** the meadow: call every frame with the frame time. wind speed and rain come from the same environment the field draws */
	setEnvironment( env ) {

		this.env = { windSpeed: env.windSpeed, rain: env.rain, gustiness: env.gustiness };

	}

	_rain( b, level ) {

		const { ctx, master } = b;
		const t = ctx.currentTime;
		if ( level > 0.01 ) {

			if ( ! this.rainV ) {

				const buf = sample( 'ambience/rain' );
				if ( ! buf ) return;
				const g = ctx.createGain(); g.gain.value = 0;
				const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true;
				s.connect( g ); g.connect( master ); s.start( t, Math.random() * buf.duration );
				this.rainV = { ctx, srcs: [ s ], gains: [ g ] };

			}

			this.rainV.gains[ 0 ].gain.setTargetAtTime( level, t, 0.6 );

		} else if ( this.rainV ) {

			const v = this.rainV;
			this.rainV = null;
			this._fadeOut( v, 0.4, 2.2 );

		}

	}

	/** only on the field screen ( the field calls it every frame ): rain while it rains, a rare bird, a rare gust */
	ambience( dt ) {

		const b = this._ctx();
		if ( ! b ) return;
		this.t += dt;
		const w = this.env.windSpeed, rain = this.env.rain;
		if ( ! b.live ) { if ( this.rainV ) this._dropVoices(); return; }
		this._rain( b, rain > 0.05 ? LEVEL.rain * clamp( 0.45 + rain * 0.8, 0.45, 1 ) : 0 );
		const t = now();
		if ( ! this.birdAt ) this.birdAt = t + BIRD_GAP[ 0 ] + Math.random() * ( BIRD_GAP[ 1 ] - BIRD_GAP[ 0 ] );
		if ( rain < 0.05 && t >= this.birdAt ) { this.chirp(); this.birdAt = t + BIRD_GAP[ 0 ] + Math.random() * ( BIRD_GAP[ 1 ] - BIRD_GAP[ 0 ] ); }
		if ( w > GUST_WIND ) {

			if ( ! this.gustAt ) this.gustAt = t + 2 + Math.random() * 4;
			if ( t >= this.gustAt ) { this.gust( w ); this.gustAt = t + GUST_GAP + Math.random() * 15; }

		} else this.gustAt = 0;

	}

	/** silence the roar and the meadow, for leaving the field */
	hush() {

		for ( const k of [ 'roarV', 'rainV', 'tailV' ] ) {

			const v = this[ k ];
			if ( v ) { this[ k ] = null; this._fadeOut( v, 0.08, 0.5 ); }

		}

		this.birdAt = 0; this.gustAt = 0;

	}

}
