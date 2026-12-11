// UI sounds, synthesised with WebAudio. No sample files. The AudioContext starts on the first user gesture; until
// then every call is a no-op. A mute toggle is remembered.

let ctx = null;
let master = null;
let muted = false;
try { muted = localStorage.getItem( 'cadmonkey.muted' ) === '1'; } catch ( _ ) { /* no storage */ }
const listeners = new Set();

function ensure() {

	if ( ctx ) return ctx;
	const AC = window.AudioContext || window.webkitAudioContext;
	if ( ! AC ) return null;
	ctx = new AC();
	master = ctx.createGain();
	master.gain.value = muted ? 0 : 0.8;
	const comp = ctx.createDynamicsCompressor();
	master.connect( comp ); comp.connect( ctx.destination );
	return ctx;

}

/** call from any user gesture; safe to call repeatedly */
export function unlock() {

	const c = ensure();
	if ( c && c.state === 'suspended' ) c.resume().catch( () => {} );

}

for ( const ev of [ 'pointerdown', 'keydown', 'touchend' ] ) window.addEventListener( ev, unlock, { capture: true } );

export function isMuted() { return muted; }
export function onMuteChange( fn ) { listeners.add( fn ); }
export function setMuted( m ) {

	muted = !! m;
	try { localStorage.setItem( 'cadmonkey.muted', muted ? '1' : '0' ); } catch ( _ ) { /* no storage */ }
	if ( master ) master.gain.setTargetAtTime( muted ? 0 : 0.8, ctx.currentTime, 0.01 );
	for ( const fn of listeners ) fn( muted );

}

const live = () => ctx && ctx.state === 'running' && ! muted;
/** true when a UI sound played now would be heard: the context is running and nothing is muted */
export function isLive() { return !! live(); }

let noiseBuf = null;
function noise() {

	if ( noiseBuf ) return noiseBuf;
	noiseBuf = ctx.createBuffer( 1, ctx.sampleRate * 0.5, ctx.sampleRate );
	const d = noiseBuf.getChannelData( 0 );
	let s = 12345;
	for ( let i = 0; i < d.length; i ++ ) { s = ( s * 1664525 + 1013904223 ) >>> 0; d[ i ] = s / 2147483648 - 1; }
	return noiseBuf;

}

/** a burst of filtered noise */
function burst( t, { dur = 0.02, type = 'bandpass', f0 = 3000, f1 = f0, q = 1.2, gain = 0.5 } = {} ) {

	const src = ctx.createBufferSource(); src.buffer = noise();
	const f = ctx.createBiquadFilter(); f.type = type; f.Q.value = q;
	f.frequency.setValueAtTime( f0, t ); f.frequency.exponentialRampToValueAtTime( Math.max( 20, f1 ), t + dur );
	const g = ctx.createGain();
	g.gain.setValueAtTime( 0, t ); g.gain.linearRampToValueAtTime( gain, t + 0.002 ); g.gain.exponentialRampToValueAtTime( 0.0001, t + dur );
	src.connect( f ); f.connect( g ); g.connect( master );
	src.start( t, Math.random() * 0.3 ); src.stop( t + dur + 0.02 );

}

/** a pitched body: a sine or triangle with a pitch drop */
function tone( t, { f0 = 180, f1 = 90, dur = 0.06, gain = 0.4, type = 'sine' } = {} ) {

	const o = ctx.createOscillator(); o.type = type;
	o.frequency.setValueAtTime( f0, t ); o.frequency.exponentialRampToValueAtTime( Math.max( 20, f1 ), t + dur );
	const g = ctx.createGain();
	g.gain.setValueAtTime( 0, t ); g.gain.linearRampToValueAtTime( gain, t + 0.003 ); g.gain.exponentialRampToValueAtTime( 0.0001, t + dur );
	o.connect( g ); g.connect( master );
	o.start( t ); o.stop( t + dur + 0.02 );

}

/** mechanical toggle click: a sharp top and a small thock; higher when switched on */
export function click( on = true ) {

	if ( ! live() ) return;
	const t = ctx.currentTime + 0.001;
	burst( t, { dur: 0.012, f0: on ? 4200 : 3000, q: 2.2, gain: 0.55 } );
	tone( t, { f0: on ? 260 : 200, f1: on ? 130 : 95, dur: 0.045, gain: 0.35, type: 'triangle' } );
	burst( t + 0.028, { dur: 0.01, f0: on ? 2400 : 1800, q: 3, gain: 0.2 } );

}

/** a light tick for buttons and list rows */
export function tick() {

	if ( ! live() ) return;
	const t = ctx.currentTime + 0.001;
	burst( t, { dur: 0.008, f0: 3600, q: 2.5, gain: 0.3 } );

}

/** the arming key: a ratchet of detents, then a firm stop */
export function keyTurn( armed = true ) {

	if ( ! live() ) return;
	const t = ctx.currentTime + 0.001;
	const n = 6;
	for ( let i = 0; i < n; i ++ ) {

		const k = armed ? i : n - 1 - i;
		const at = t + i * 0.032;
		burst( at, { dur: 0.01, type: 'highpass', f0: 2600 + k * 260, q: 0.8, gain: 0.35 } );
		tone( at, { f0: 700 + k * 90, f1: 420 + k * 50, dur: 0.02, gain: 0.12, type: 'square' } );

	}

	const end = t + n * 0.032 + 0.01;
	tone( end, { f0: 150, f1: 70, dur: 0.09, gain: 0.5, type: 'triangle' } );
	burst( end, { dur: 0.02, f0: 1500, q: 1.5, gain: 0.35 } );

}

/** the flip cover: a hinge scrape and a plastic clack at the end of travel */
export function coverFlip( open = true ) {

	if ( ! live() ) return;
	const t = ctx.currentTime + 0.001;
	burst( t, { dur: 0.11, f0: open ? 700 : 2400, f1: open ? 2400 : 700, q: 4, gain: 0.16 } );
	const end = t + 0.12;
	burst( end, { dur: 0.018, f0: 2200, q: 1.8, gain: 0.5 } );
	tone( end, { f0: 420, f1: 210, dur: 0.07, gain: 0.3, type: 'triangle' } );
	if ( open ) { tone( end + 0.07, { f0: 330, f1: 190, dur: 0.05, gain: 0.14, type: 'triangle' } ); }

}

/** the domed button: a deep soft thunk, mostly low end with a short muffled knock */
export function thunk() {

	if ( ! live() ) return;
	const t = ctx.currentTime + 0.001;
	tone( t, { f0: 120, f1: 36, dur: 0.32, gain: 0.85, type: 'sine' } );
	tone( t, { f0: 62, f1: 40, dur: 0.4, gain: 0.5, type: 'sine' } );
	burst( t, { dur: 0.07, type: 'lowpass', f0: 900, f1: 180, q: 0.7, gain: 0.55 } );
	burst( t, { dur: 0.012, f0: 1400, q: 1.2, gain: 0.18 } );

}

/** the shared context and master gain for the flight sounds; null where WebAudio is missing */
export function bus() {

	const c = ensure();
	return c ? { ctx: c, master, live: live() } : null;

}

/** dev and tests: the context state */
export function status() { return { state: ctx ? ctx.state : 'none', muted }; }
