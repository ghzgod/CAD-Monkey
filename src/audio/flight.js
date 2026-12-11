// Field sounds, synthesised with WebAudio on the shared context from ui.js: igniter fizz, motor roar, ejection pop,
// and a meadow bed of wind, birds and rain. Every sound sits at a place in the world; the listener is the camera.
// Loudness falls with distance (inverse law plus air absorption on the high end) and the sound arrives late at the
// speed of sound, so with the camera on the ground a pop at 400 m lands over a second after you see the puff.

import { bus } from './ui.js';

const SOUND = 343; // m/s
const clamp = ( v, a, b ) => ( v < a ? a : v > b ? b : v );

/** loudness and the filter corner for a source at d metres; 1 m is the reference */
export function attenuate( d ) {

	return { gain: 1 / ( 1 + d / 4 ), lowpass: clamp( 16000 / ( 1 + d / 60 ), 600, 16000 ) };

}

export const delayFor = ( d ) => d / SOUND;

export class FlightAudio {

	constructor() {

		this.log = []; // for the tests: { type, dist, delay }
		this.nodes = null;
		this.noise = null;
		this.listener = { x: 0, y: 1.5, z: 0 };
		this.birdTimer = 0;
		this.birdsOn = false; // the synthesized chirp is off until a real recording replaces it
		this.env = { windSpeed: 3, rain: 0, gustiness: 0.25 };
		this.t = 0;

	}

	_ctx() {

		const b = bus();
		if ( ! b ) return null;
		if ( ! this.nodes ) this._build( b );
		return b;

	}

	_buffer( ctx ) {

		if ( this.noise ) return this.noise;
		const len = ctx.sampleRate * 3;
		const b = ctx.createBuffer( 1, len, ctx.sampleRate ), d = b.getChannelData( 0 );
		let s = 987654321;
		for ( let i = 0; i < len; i ++ ) { s = ( s * 1664525 + 1013904223 ) >>> 0; d[ i ] = s / 2147483648 - 1; }
		return ( this.noise = b );

	}

	_build( { ctx, master } ) {

		const buf = this._buffer( ctx );
		const loop = () => { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.start( 0, Math.random() * 2 ); return s; };

		// roar: a delayed, low-passed noise bed plus a body tone; the delay is the distance, the corner is the air
		const roarSrc = loop(), roarLP = ctx.createBiquadFilter(), roarBP = ctx.createBiquadFilter(), roarGain = ctx.createGain(), roarDelay = ctx.createDelay( 8 ), air = ctx.createBiquadFilter();
		roarLP.type = 'lowpass'; roarLP.frequency.value = 1400; roarBP.type = 'peaking'; roarBP.frequency.value = 180; roarBP.gain.value = 9;
		roarGain.gain.value = 0; air.type = 'lowpass'; air.frequency.value = 16000;
		roarSrc.connect( roarLP ); roarLP.connect( roarBP ); roarBP.connect( roarGain ); roarGain.connect( air ); air.connect( roarDelay ); roarDelay.connect( master );
		const rumble = ctx.createOscillator(); rumble.type = 'sawtooth'; rumble.frequency.value = 52;
		const rumbleLP = ctx.createBiquadFilter(); rumbleLP.type = 'lowpass'; rumbleLP.frequency.value = 140;
		const rumbleGain = ctx.createGain(); rumbleGain.gain.value = 0;
		rumble.connect( rumbleLP ); rumbleLP.connect( rumbleGain ); rumbleGain.connect( air );
		rumble.start();

		// meadow: wind (band-passed noise with gusts), and a rain hiss
		const windSrc = loop(), windBP = ctx.createBiquadFilter(), windGain = ctx.createGain();
		windBP.type = 'bandpass'; windBP.frequency.value = 420; windBP.Q.value = 0.55; windGain.gain.value = 0;
		windSrc.connect( windBP ); windBP.connect( windGain ); windGain.connect( master );
		const rainSrc = loop(), rainHP = ctx.createBiquadFilter(), rainGain = ctx.createGain();
		rainHP.type = 'highpass'; rainHP.frequency.value = 2400; rainGain.gain.value = 0;
		rainSrc.connect( rainHP ); rainHP.connect( rainGain ); rainGain.connect( master );
		this.nodes = { ctx, master, roarSrc, roarLP, roarGain, roarDelay, air, rumble, rumbleGain, windSrc, windBP, windGain, rainSrc, rainGain };
		for ( const s of [ roarSrc, windSrc, rainSrc ] ) this._srcs = ( this._srcs || [] ).concat( s );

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

	// ------------------------------------------------------------------ one-shots

	_hiss( ctx, master, t, { dur, f0, f1, gain, q = 0.8, type = 'bandpass', crackle = 0 } ) {

		const src = ctx.createBufferSource(); src.buffer = this._buffer( ctx );
		const f = ctx.createBiquadFilter(); f.type = type; f.Q.value = q;
		f.frequency.setValueAtTime( f0, t ); f.frequency.exponentialRampToValueAtTime( Math.max( 40, f1 ), t + dur );
		const g = ctx.createGain();
		g.gain.setValueAtTime( 0, t ); g.gain.linearRampToValueAtTime( gain, t + Math.min( 0.04, dur * 0.2 ) ); g.gain.exponentialRampToValueAtTime( 0.0002, t + dur );
		if ( crackle ) {

			const lfo = ctx.createOscillator(); lfo.type = 'square'; lfo.frequency.value = 38;
			const lg = ctx.createGain(); lg.gain.value = crackle * gain;
			lfo.connect( lg ); lg.connect( g.gain ); lfo.start( t ); lfo.stop( t + dur );

		}

		src.connect( f ); f.connect( g );
		const out = ctx.createGain(); out.gain.value = 1; g.connect( out );
		src.start( t, Math.random() * 2 ); src.stop( t + dur + 0.05 );
		return out;

	}

	/** igniter: a short, bright sizzle at the clips */
	fizz( at ) {

		const dist = this.distance( at );
		const e = this._record( 'fizz', dist );
		const b = this._ctx();
		if ( ! b || ! b.live ) return e;
		const { ctx, master } = b, a = attenuate( dist );
		const t = ctx.currentTime + e.delay;
		const out = this._hiss( ctx, master, t, { dur: 1.3, f0: 6500, f1: 3200, gain: 0.34 * a.gain * 3, q: 1.1, crackle: 0.6 } );
		const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = a.lowpass;
		out.connect( lp ); lp.connect( master );
		return e;

	}

	/** ejection charge: a flat crack and a hollow thump */
	pop( at ) {

		const dist = this.distance( at );
		const e = this._record( 'pop', dist );
		const b = this._ctx();
		if ( ! b || ! b.live ) return e;
		const { ctx, master } = b, a = attenuate( dist );
		const t = ctx.currentTime + e.delay;
		const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = a.lowpass; lp.connect( master );
		const crack = this._hiss( ctx, master, t, { dur: 0.09, f0: 3800, f1: 900, gain: 0.9 * a.gain * 3, q: 0.7 } );
		crack.connect( lp );
		const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime( 170, t ); o.frequency.exponentialRampToValueAtTime( 48, t + 0.16 );
		const g = ctx.createGain(); g.gain.setValueAtTime( 0.0001, t ); g.gain.linearRampToValueAtTime( 0.9 * a.gain * 3, t + 0.006 ); g.gain.exponentialRampToValueAtTime( 0.0002, t + 0.22 );
		o.connect( g ); g.connect( lp ); o.start( t ); o.stop( t + 0.25 );
		return e;

	}

	/** a thud: the rocket or the monkey meeting the grass */
	thud( at, strength = 0.6 ) {

		const dist = this.distance( at );
		const e = this._record( 'thud', dist );
		const b = this._ctx();
		if ( ! b || ! b.live ) return e;
		const { ctx, master } = b, a = attenuate( dist );
		const t = ctx.currentTime + e.delay;
		const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime( 95, t ); o.frequency.exponentialRampToValueAtTime( 38, t + 0.2 );
		const g = ctx.createGain(); g.gain.setValueAtTime( 0.0001, t ); g.gain.linearRampToValueAtTime( strength * a.gain * 3, t + 0.01 ); g.gain.exponentialRampToValueAtTime( 0.0002, t + 0.3 );
		o.connect( g ); g.connect( master ); o.start( t ); o.stop( t + 0.35 );
		return e;

	}

	/** a bird, from somewhere in the trees */
	chirp() {

		const b = this._ctx();
		if ( ! b || ! b.live ) return;
		const { ctx, master } = b, t = ctx.currentTime + 0.02;
		const base = 2600 + Math.random() * 1800, n = 2 + Math.floor( Math.random() * 3 );
		for ( let i = 0; i < n; i ++ ) {

			const at = t + i * ( 0.09 + Math.random() * 0.05 );
			const o = ctx.createOscillator(); o.type = 'sine';
			o.frequency.setValueAtTime( base, at ); o.frequency.exponentialRampToValueAtTime( base * ( 1.25 + Math.random() * 0.4 ), at + 0.06 );
			const g = ctx.createGain(); g.gain.setValueAtTime( 0.0001, at ); g.gain.linearRampToValueAtTime( 0.025, at + 0.01 ); g.gain.exponentialRampToValueAtTime( 0.0002, at + 0.08 );
			o.connect( g ); g.connect( master ); o.start( at ); o.stop( at + 0.1 );

		}

	}

	// ------------------------------------------------------------------ beds

	/** the roar follows the motor: thrust in newtons (0 when it is out), source position for distance and delay */
	roar( thrust, thrustMax, at ) {

		const b = this._ctx();
		if ( ! b ) return;
		const { ctx } = b, n = this.nodes;
		const dist = this.distance( at ), a = attenuate( dist );
		const k = thrustMax > 0 ? clamp( thrust / thrustMax, 0, 1 ) : 0;
		const now = ctx.currentTime;
		const on = b.live ? 1 : 0;
		n.roarGain.gain.setTargetAtTime( on * k * 0.5 * a.gain * 3, now, 0.04 );
		n.rumbleGain.gain.setTargetAtTime( on * k * 0.22 * a.gain * 3, now, 0.05 );
		n.roarLP.frequency.setTargetAtTime( 500 + 1700 * k, now, 0.08 );
		n.air.frequency.setTargetAtTime( a.lowpass, now, 0.1 );
		n.roarDelay.delayTime.setTargetAtTime( Math.min( 7.5, delayFor( dist ) ), now, 0.05 );
		this.lastRoar = { thrust, dist, delay: delayFor( dist ), gain: k * a.gain };

	}

	/** the meadow: call every frame with the frame time. wind speed and rain come from the same environment the field draws */
	setEnvironment( env ) {

		this.env = { windSpeed: env.windSpeed, rain: env.rain, gustiness: env.gustiness };

	}

	ambience( dt ) {

		const b = this._ctx();
		if ( ! b ) return;
		const { ctx } = b, n = this.nodes;
		this.t += dt;
		const w = this.env.windSpeed, gust = 1 + this.env.gustiness * ( Math.sin( this.t * 0.7 ) * 0.5 + Math.sin( this.t * 1.9 + 1.3 ) * 0.3 );
		const lvl = clamp( w / 12, 0, 1.2 ) * gust;
		const on = b.live ? 1 : 0;
		// the synthesized wind and rain beds read as white noise; they stay silent until real field recordings replace them
		void on; void lvl;
		n.windGain.gain.setTargetAtTime( 0, ctx.currentTime, 0.3 );
		n.rainGain.gain.setTargetAtTime( 0, ctx.currentTime, 0.5 );
		if ( this.birdsOn && this.env.rain < 0.3 && w < 9 ) {

			this.birdTimer -= dt;
			if ( this.birdTimer <= 0 ) { this.chirp(); this.birdTimer = 2.5 + Math.random() * 6; }

		}

	}

	/** silence the roar and the meadow, for leaving the field */
	hush() {

		const n = this.nodes;
		if ( ! n ) return;
		const now = n.ctx.currentTime;
		for ( const g of [ n.roarGain, n.rumbleGain, n.windGain, n.rainGain ] ) g.gain.setTargetAtTime( 0, now, 0.1 );

	}

}
