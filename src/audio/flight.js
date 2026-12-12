// Field sounds: real recordings ( CC0, see public/sounds/CREDITS.md ) on the shared bus from ui.js.
//
//  - the motor: one continuous burn. A recorded ignition, a 16 s plateau built from real motor audio ( no periodicity
//    under 2 s ), then a recorded tail-off when thrust ends. Smaller classes are resampled higher and play quieter.
//  - the ejection charge: a small muffled poof, heard late ( distance / 343 ) and duller with distance.
//  - the chute rustle: only when the camera is within about 5 m of the canopy.
//  - the landing: a light plastic tap on grass for a soft touchdown, a hard plastic crack with a dull soil thud for a
//    crash, picked from the flight result and scaled by impact energy.
//  - the meadow: a soft low-passed wind bed that follows the wind setting ( silent in calm air ), rare skylark song,
//    distant insects in warm daytime weather only, and rain while the rain flag is on. No tropical birds, no hiss.
//
// Every sound sits at a place in the world; the listener is the camera. Loudness falls with distance ( inverse law ),
// the high end falls faster ( air absorption, a distance-dependent low-pass ) and the sound arrives late at the speed
// of sound. The motor's delay may only change slowly ( a few percent of real time ), which is a gentle doppler.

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

/** air absorption for the loud broadband sources ( motor, poof ): at 40 m the top is gone, at 1 m it is nearly open */
export const airCorner = ( d ) => clamp( Math.min( attenuate( d ).lowpass, 14000 / ( 1 + d / 6 ) ), 500, 16000 );

// per-sound trims on the master bus; the files carry their own relative loudness ( see CREDITS.md )
const LEVEL = { igniter: 0.056, poof: 0.8, chute: 0.055, roar: 0.54, rain: 0.034, wind: 0.08, bird: 0.0157, insect: 0.018, soft: 0.5, crash: 0.8 };
const BIRDS = [ 1, 2, 3, 4, 5 ].map( ( i ) => 'ambience/skylark_' + i );
const BIRD_GAP = [ 20, 60 ]; // seconds between calls
const INSECT_GAP = [ 45, 110 ];
const CHUTE_RANGE = 5; // m
const DOPPLER = 0.05; // the delay moves at most 5 % of real time: a pitch shift of up to 5 %
const near = ( g ) => Math.min( 1.2, g * 1.5 ); // the distance gain: 1.2 at 1 m, 0.67 at 5 m, 0.14 at 40 m

/** motor class from its peak thrust: small motors are higher pitched and quieter, big ones lower and louder */
export function motorVoice( thrustMax ) {

	const f = Math.max( thrustMax, 1 );
	return { rate: clamp( 1.05 * Math.pow( 20 / f, 0.22 ), 0.72, 1.55 ), level: clamp( 0.45 + 0.55 * Math.log( f / 5 ) / Math.log( 100 / 5 ), 0.4, 1.15 ) };

}

export class FlightAudio {

	constructor() {

		this.log = []; // for the tests: { type, dist, delay }
		this.nodes = null; // no continuous graph; kept so old callers reading it get null
		this.listener = { x: 0, y: 1.5, z: 0 };
		this.env = { windSpeed: 3, rain: 0, gustiness: 0.25, temperature: 288, sun: null };
		this.t = 0;
		this.roarV = null; // the burning motor's voice
		this.tailV = null; // the recorded tail-off after it
		this.rainV = null;
		this.windV = null;
		this.birdAt = 0; // wall-clock seconds; 0 = not scheduled yet
		this.insectAt = 0;
		this.lastFizz = - 1e9;
		this.fuseV = null; // the grains of the burning lead's hiss that are still sounding
		this.fuseNext = 0;
		onMuteChange( ( m ) => { if ( m ) this._dropVoices(); } );

	}

	_ctx() { return bus(); }

	_fadeOut( v, tc = 0.05, stopAfter = 0.35 ) {

		const t = v.ctx.currentTime;
		for ( const g of v.gains ) { g.gain.cancelScheduledValues( t ); g.gain.setTargetAtTime( 0, t, tc ); }
		for ( const s of v.srcs ) { try { s.stop( t + stopAfter ); } catch ( _ ) { /* already stopped */ } }

	}

	_dropVoices() {

		this.fuse( null );
		for ( const k of [ 'roarV', 'rainV', 'tailV', 'windV' ] ) {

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

	_record( type, dist, extra ) {

		const e = { type, dist, delay: delayFor( dist ), ...extra };
		this.log.push( e );
		if ( this.log.length > 400 ) this.log.shift();
		return e;

	}

	/** one sample at a place: late by the distance, quieter and duller with it */
	_spot( type, name, at, { level = 1, rate = 1, extraDelay = 0, muffle = false, extra } = {} ) {

		const dist = this.distance( at );
		const e = this._record( type, dist, extra );
		const a = attenuate( dist );
		play( name, { gain: level * near( a.gain ), rate, lowpass: muffle ? airCorner( dist ) : a.lowpass, delay: e.delay + extraDelay } );
		return e;

	}

	// ------------------------------------------------------------------ one-shots

	/** igniter: a brief quiet crackle at the clips ( one call in a breath ) */
	fizz( at ) {

		const t = now();
		if ( t - this.lastFizz < 0.8 ) return this._record( 'fizz', this.distance( at ) );
		this.lastFizz = t;
		return this._spot( 'fizz', 'flight/igniter', at, { level: LEVEL.igniter, rate: jitter( 0.04 ) } );

	}

	/**
	 * the burning igniter lead: a continuous quiet hiss and crackle at the bead while it burns. The recorded igniter is cut
	 * into short grains at random offsets, strung one after another, each late by the distance and duller with it.
	 * Call every frame with the bead position; pass null ( or false ) to stop it at once.
	 */
	fuse( at, burning = true ) {

		const b = this._ctx();
		if ( ! at || ! burning ) {

			if ( this.fuseV ) { for ( const g of this.fuseV ) { try { g.src.stop(); g.out.disconnect(); } catch ( _ ) { /* ended */ } } this.fuseV = null; }
			this.fuseNext = 0;
			return;

		}

		const t = now();
		if ( t < ( this.fuseNext || 0 ) ) return;
		this.fuseNext = t + 0.12 + Math.random() * 0.14;
		const dist = this.distance( at );
		this._record( 'fuse', dist );
		const buf = b && b.live ? sample( 'flight/igniter' ) : null;
		if ( ! buf ) return;
		const a = attenuate( dist ), { ctx, master } = b;
		const len = 0.16 + Math.random() * 0.2;
		const src = ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = jitter( 0.12 );
		const g = ctx.createGain(), lp = ctx.createBiquadFilter();
		lp.type = 'lowpass'; lp.frequency.value = a.lowpass;
		const t0 = ctx.currentTime + delayFor( dist ) + 0.005, peak = LEVEL.igniter * 0.7 * near( a.gain ) * ( 0.6 + 0.8 * Math.random() );
		g.gain.setValueAtTime( 0, t0 ); g.gain.linearRampToValueAtTime( peak, t0 + 0.03 ); g.gain.setValueAtTime( peak, t0 + len - 0.05 ); g.gain.linearRampToValueAtTime( 0, t0 + len );
		src.connect( g ); g.connect( lp ); lp.connect( master );
		src.start( t0, Math.random() * Math.max( 0.01, buf.duration - len ), len );
		const v = { src, out: lp };
		if ( ! this.fuseV ) this.fuseV = new Set();
		this.fuseV.add( v );
		src.onended = () => { if ( this.fuseV ) this.fuseV.delete( v ); try { lp.disconnect(); g.disconnect(); } catch ( _ ) { /* gone */ } };

	}

	/** ejection charge: a small muffled black-powder poof, and the canopy cloth only if the camera is near it */
	pop( at, withChute = true ) {

		const e = this._spot( 'pop', 'flight/poof', at, { level: LEVEL.poof, rate: jitter( 0.05 ), muffle: true } );
		if ( withChute ) this.chute( at, 0.35 );
		return e;

	}

	/** nylon cloth flapping as the canopy opens; only within about 5 m of the camera. after = the pause behind the pop */
	chute( at, after = 0 ) {

		const dist = this.distance( at );
		if ( dist > CHUTE_RANGE ) return this._record( 'chute-far', dist );
		return this._spot( 'chute', 'flight/chute', at, { level: LEVEL.chute, rate: jitter( 0.04 ), extraDelay: after } );

	}

	/**
	 * the touchdown. r: the flight result ( breakup, landingSpeed ). A breakup is a crash: a hard plastic crack and a dull
	 * soil thud, pitched down and louder with impact energy. Otherwise a light plastic tap on grass, scaled by speed.
	 */
	landing( at, r = {} ) {

		const v = Math.max( 0, + r.landingSpeed || 0 );
		const crash = !! r.breakup;
		if ( crash ) {

			const energy = clamp( ( Math.max( v, 4 ) / 12 ) ** 2, 0.1, 1.6 ); // relative to a 12 m/s impact
			return this._spot( 'thud', 'flight/crash', at, { level: LEVEL.crash * Math.min( 1.1, 0.35 + 0.65 * Math.sqrt( energy ) ), rate: jitter( 0.04 ) * clamp( 1.12 - 0.18 * energy, 0.85, 1.1 ), extra: { kind: 'crash', energy } } );

		}

		const e = clamp( ( v / 6 ) ** 2, 0.08, 1 );
		return this._spot( 'thud', 'flight/land_soft', at, { level: LEVEL.soft * ( 0.4 + 0.6 * Math.sqrt( e ) ), rate: jitter( 0.05 ), extra: { kind: 'soft', energy: e } } );

	}

	/** old name for a touchdown; strength 0..1 stands in for the impact speed */
	thud( at, strength = 0.6 ) {

		return this.landing( at, { landingSpeed: clamp( strength, 0, 1.2 ) * 5 } );

	}

	/** a meadow bird, from somewhere in the field: one quiet skylark phrase */
	chirp() {

		const name = BIRDS[ Math.floor( Math.random() * BIRDS.length ) ];
		play( name, { gain: LEVEL.bird, rate: jitter( 0.04 ) } );

	}

	insects() {

		play( 'ambience/insects', { gain: LEVEL.insect } );

	}

	// ------------------------------------------------------------------ the motor

	_startRoar( b, thrustMax, dist ) {

		const { ctx, master } = b;
		const start = sample( 'flight/roar_start' ), loop = sample( 'flight/roar_loop' );
		if ( ! start || ! loop ) return null;
		const { rate, level } = motorVoice( thrustMax );
		const t0 = ctx.currentTime + 0.005;
		const vol = ctx.createGain(); vol.gain.value = 0;
		const air = ctx.createBiquadFilter(), air2 = ctx.createBiquadFilter(); // two poles each: a 24 dB per octave air-absorption slope
		air.type = air2.type = 'lowpass'; air.frequency.value = air2.frequency.value = airCorner( dist ); air.Q.value = air2.Q.value = 0.6;
		const delay = ctx.createDelay( 8 ); delay.delayTime.value = Math.min( 7.5, delayFor( dist ) );
		vol.connect( air ); air.connect( air2 ); air2.connect( delay ); delay.connect( master );
		// the recorded ignition runs straight into the long plateau ( one 16 s recording, crossfaded where it wraps )
		const sg = ctx.createGain(), lg = ctx.createGain();
		const s = ctx.createBufferSource(); s.buffer = start; s.playbackRate.value = rate; s.connect( sg ); sg.connect( vol );
		const l = ctx.createBufferSource(); l.buffer = loop; l.loop = true; l.playbackRate.value = rate; l.connect( lg ); lg.connect( vol );
		const sd = start.duration / rate, X = Math.min( 0.12, sd * 0.4 );
		sg.gain.setValueAtTime( 1, t0 ); sg.gain.setValueAtTime( 1, t0 + sd - X ); sg.gain.linearRampToValueAtTime( 0, t0 + sd );
		lg.gain.setValueAtTime( 0, t0 ); lg.gain.setValueAtTime( 0, t0 + sd - X ); lg.gain.linearRampToValueAtTime( 1, t0 + sd );
		s.start( t0 ); l.start( t0 + sd - X, Math.random() * ( loop.duration - 2 ) );
		return { ctx, vol, air, air2, delay, srcs: [ s, l ], gains: [ sg, lg, vol ], rate, level, curDelay: delay.delayTime.value, lastT: ctx.currentTime, born: ctx.currentTime, quiet: ctx.currentTime };

	}

	_endRoar() {

		const v = this.roarV;
		if ( ! v ) return;
		this.roarV = null;
		const { ctx } = v;
		const t = ctx.currentTime;
		// the plateau steps aside for the recorded tail-off, which begins at the plateau's level
		for ( const g of [ v.gains[ 0 ], v.gains[ 1 ] ] ) { g.gain.cancelScheduledValues( t ); g.gain.setTargetAtTime( 0, t, 0.03 ); }
		for ( const s of v.srcs ) { try { s.stop( t + 0.25 ); } catch ( _ ) { /* ended */ } }
		const tail = sample( 'flight/roar_tail' );
		if ( ! tail ) { v.vol.gain.setTargetAtTime( 0, t, 0.05 ); return; }
		const ts = ctx.createBufferSource(); ts.buffer = tail; ts.playbackRate.value = v.rate; ts.connect( v.vol ); ts.start( t );
		const clean = () => { if ( this.tailV === v ) this.tailV = null; try { v.vol.disconnect(); v.air.disconnect(); v.air2.disconnect(); v.delay.disconnect(); } catch ( _ ) { /* gone */ } };
		ts.onended = clean;
		v.srcs.push( ts );
		this.tailV = v;

	}

	/**
	 * the roar follows the motor: thrust in newtons ( 0 when it is out ), source position for distance and delay.
	 * Distance: level falls as 1 / ( 1 + d / 4 ), the top end falls with an air-absorption low-pass, and the sound
	 * arrives d / 343 s late. The delay is slewed, never jumped, so a rocket flying away drops a few percent in pitch.
	 */
	roar( thrust, thrustMax, at ) {

		const b = this._ctx();
		if ( ! b ) return;
		const k = thrustMax > 0 ? clamp( thrust / thrustMax, 0, 1 ) : 0;
		const burning = k > 0.02 && b.live;
		const dist = this.distance( at ), a = attenuate( dist );
		const tNow = b.ctx.currentTime;
		if ( burning && ! this.roarV ) this.roarV = this._startRoar( b, thrustMax, dist );
		const v = this.roarV;
		if ( v ) {

			if ( burning ) {

				const g = v.level * LEVEL.roar * near( a.gain ) * Math.pow( clamp( 0.3 + 0.9 * k, 0.3, 1.15 ), 1.2 );
				v.vol.gain.setTargetAtTime( g, tNow, 0.05 );
				const f = airCorner( dist );
				v.air.frequency.setTargetAtTime( f, tNow, 0.12 ); v.air2.frequency.setTargetAtTime( f, tNow, 0.12 );
				const target = Math.min( 7.5, delayFor( dist ) ), dt = Math.max( 0.001, tNow - v.lastT );
				let cur = v.curDelay;
				if ( Math.abs( target - cur ) > 0.35 ) cur = target; // a camera cut: no gentle way to get there
				else cur += clamp( target - cur, - DOPPLER * dt, DOPPLER * dt );
				if ( cur !== v.curDelay ) {

					const p = v.delay.delayTime;
					p.cancelScheduledValues( tNow ); p.setValueAtTime( v.curDelay, tNow ); p.linearRampToValueAtTime( cur, tNow + Math.max( dt, 0.016 ) );
					v.curDelay = cur;

				}

				v.lastT = tNow; v.quiet = tNow;

			} else if ( ! b.live ) this._dropVoices();
			else if ( tNow - ( v.quiet || tNow ) > 0.1 ) this._endRoar();
			else if ( v.quiet === undefined ) v.quiet = tNow;

		}

		this.lastRoar = { thrust, dist, delay: delayFor( dist ), gain: k * a.gain };

	}

	// ------------------------------------------------------------------ the meadow

	/** wind speed, gustiness, rain, temperature ( K ) and sun ( { hour } ) from the same environment the field draws */
	setEnvironment( env ) {

		this.env = { windSpeed: env.windSpeed, rain: env.rain, gustiness: env.gustiness, temperature: env.temperature, sun: env.sun };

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

	/** the wind bed: real breeze, low-passed, very quiet; absent in calm air, rising and falling with the wind setting */
	_wind( b, w, gustiness ) {

		const { ctx, master } = b;
		const t = ctx.currentTime;
		const gust = 1 + gustiness * ( Math.sin( this.t * 0.45 ) * 0.4 + Math.sin( this.t * 1.1 + 1.3 ) * 0.25 );
		const lvl = w < 1 ? 0 : LEVEL.wind * Math.pow( clamp( ( w - 0.5 ) / 12, 0, 1.2 ), 1.1 ) * gust;
		if ( lvl > 0.002 ) {

			if ( ! this.windV ) {

				const buf = sample( 'ambience/wind' );
				if ( ! buf ) return;
				const g = ctx.createGain(); g.gain.value = 0;
				const lp = ctx.createBiquadFilter(), lp2 = ctx.createBiquadFilter(); lp.type = lp2.type = 'lowpass'; lp.frequency.value = lp2.frequency.value = 600; lp.Q.value = lp2.Q.value = 0.5;
				const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true;
				s.connect( lp ); lp.connect( lp2 ); lp2.connect( g ); g.connect( master ); s.start( t, Math.random() * buf.duration );
				this.windV = { ctx, srcs: [ s ], gains: [ g ], lp, lp2 };

			}

			this.windV.gains[ 0 ].gain.setTargetAtTime( lvl, t, 1.2 );
			this.windV.lp.frequency.setTargetAtTime( 450 + w * 60, t, 1.5 ); this.windV.lp2.frequency.setTargetAtTime( 450 + w * 60, t, 1.5 );

		} else if ( this.windV ) {

			const v = this.windV;
			this.windV = null;
			this._fadeOut( v, 0.8, 4 );

		}

	}

	_warmDay() {

		const e = this.env, h = e.sun && Number.isFinite( e.sun.hour ) ? e.sun.hour : 12;
		return ( e.temperature || 0 ) >= 291 && h >= 8 && h <= 19.5 && e.rain < 0.05 && e.windSpeed < 7;

	}

	/** the field calls this every frame ( field screen only ): the wind bed, rain, a rare skylark, rare insects in summer */
	ambience( dt ) {

		const b = this._ctx();
		if ( ! b ) return;
		this.t += dt;
		const w = this.env.windSpeed, rain = this.env.rain;
		if ( ! b.live ) { if ( this.rainV || this.windV ) { this._dropVoices(); this.windV = null; } return; }
		this._rain( b, rain > 0.05 ? LEVEL.rain * clamp( 0.45 + rain * 0.8, 0.45, 1 ) : 0 );
		this._wind( b, w, this.env.gustiness );
		const t = now();
		if ( ! this.birdAt ) this.birdAt = t + BIRD_GAP[ 0 ] + Math.random() * ( BIRD_GAP[ 1 ] - BIRD_GAP[ 0 ] );
		if ( t >= this.birdAt ) {

			if ( rain < 0.05 && w < 9 ) this.chirp();
			this.birdAt = t + BIRD_GAP[ 0 ] + Math.random() * ( BIRD_GAP[ 1 ] - BIRD_GAP[ 0 ] );

		}

		if ( ! this.insectAt ) this.insectAt = t + 30 + Math.random() * 40;
		if ( t >= this.insectAt ) {

			if ( this._warmDay() ) this.insects();
			this.insectAt = t + INSECT_GAP[ 0 ] + Math.random() * ( INSECT_GAP[ 1 ] - INSECT_GAP[ 0 ] );

		}

	}

	/** silence the roar and the meadow, for leaving the field */
	hush() {

		this.fuse( null );
		for ( const k of [ 'roarV', 'rainV', 'tailV', 'windV' ] ) {

			const v = this[ k ];
			if ( v ) { this[ k ] = null; this._fadeOut( v, 0.08, 0.5 ); }

		}

		this.birdAt = 0; this.insectAt = 0;

	}

}
