// Interface sounds: almost none. Tabs, toggles, selects, steppers and picks are silent ( click, tick, keyTurn and
// coverFlip stay exported because App.js and fieldscreen.js call them, and do nothing ). Two moments sound: the Launch
// press ( thunk ) and the countdown voice ( countdown( n ), liftoff() ). All are real CC0 recordings ( see
// public/sounds/CREDITS.md ) on one shared AudioContext. The context starts on the first user gesture; until then
// every call is a no-op. A mute toggle is remembered. flight.js plays its samples on the same bus ( bus, sample, play ).
//
// Master bus: samples -> master gain -> gentle compressor -> fast limiter -> soft ceiling at -1 dBFS -> speakers.

const BASE = ( import.meta.env && import.meta.env.BASE_URL || '/' ) + 'sounds/';
const MASTER = 0.8;

let ctx = null;
let master = null;
let out = null; // the last node before the speakers, where the tests listen
let muted = false;
try { muted = localStorage.getItem( 'cadmonkey.muted' ) === '1'; } catch ( _ ) { /* no storage */ }
const listeners = new Set();
const buffers = new Map(); // name ( 'ui/click_on' ) -> AudioBuffer
const active = new Set(); // one-shots in flight, so mute can cut them
let loading = null;
let ext = 'ogg';

function ensure() {

	if ( ctx ) return ctx;
	const AC = window.AudioContext || window.webkitAudioContext;
	if ( ! AC ) return null;
	ctx = new AC();
	master = ctx.createGain();
	master.gain.value = muted ? 0 : MASTER;
	// gentle glue compression, then a fast limiter, then a soft clipper whose ceiling is -1 dBFS: nothing clips or jumps out
	const comp = ctx.createDynamicsCompressor();
	comp.threshold.value = - 22; comp.knee.value = 18; comp.ratio.value = 2.5; comp.attack.value = 0.012; comp.release.value = 0.25;
	const lim = ctx.createDynamicsCompressor();
	lim.threshold.value = - 4; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.08;
	const clip = ctx.createWaveShaper();
	const CEIL = 10 ** ( - 1.6 / 20 ), KNEE = 0.62, N = 4097, curve = new Float32Array( N );
	for ( let i = 0; i < N; i ++ ) {

		const x = ( i / ( N - 1 ) ) * 4 - 2, a = Math.abs( x );
		curve[ i ] = Math.sign( x ) * ( a <= KNEE ? a : KNEE + ( CEIL - KNEE ) * Math.tanh( ( a - KNEE ) / ( CEIL - KNEE ) ) );

	}

	clip.curve = curve; clip.oversample = '4x';
	master.connect( comp ); comp.connect( lim ); lim.connect( clip ); clip.connect( ctx.destination );
	out = clip;
	try { ext = new Audio().canPlayType( 'audio/ogg; codecs=opus' ) ? 'ogg' : 'm4a'; } catch ( _ ) { ext = 'm4a'; }
	loading = loadAll();
	return ctx;

}

/** fetch and decode every sample in public/sounds/manifest.json; a missing file is skipped */
async function loadAll() {

	try {

		const list = await ( await fetch( BASE + 'manifest.json' ) ).json();
		const names = [ ...list.ui, ...list.flight, ...list.ambience ];
		await Promise.all( names.map( async ( name ) => {

			try {

				const raw = await ( await fetch( `${ BASE }${ name }.${ ext }` ) ).arrayBuffer();
				buffers.set( name, await ctx.decodeAudioData( raw ) );

			} catch ( _ ) { /* skipped: that sound stays silent */ }

		} ) );

	} catch ( _ ) { /* no manifest: stay silent */ }

}

/** call from any user gesture; safe to call repeatedly */
export function unlock() {

	const c = ensure();
	if ( c && c.state === 'suspended' ) c.resume().catch( () => {} );

}

for ( const ev of [ 'pointerdown', 'keydown', 'touchend' ] ) window.addEventListener( ev, unlock, { capture: true } );

export function isMuted() { return muted; }
export function onMuteChange( fn ) { listeners.add( fn ); }

function stopAll() {

	for ( const v of [ ...active ] ) { try { v.src.stop(); } catch ( _ ) { /* not started or ended */ } }
	active.clear();

}

export function setMuted( m ) {

	muted = !! m;
	try { localStorage.setItem( 'cadmonkey.muted', muted ? '1' : '0' ); } catch ( _ ) { /* no storage */ }
	if ( master ) master.gain.setTargetAtTime( muted ? 0 : MASTER, ctx.currentTime, 0.01 );
	// a short grace so a sound fired just before the mute ( the settings test ) is not clipped mid-click
	if ( muted ) setTimeout( () => { if ( muted ) stopAll(); }, 80 );
	for ( const fn of listeners ) fn( muted );

}

const live = () => ctx && ctx.state === 'running' && ! muted;
/** true when a UI sound played now would be heard: the context is running and nothing is muted */
export function isLive() { return !! live(); }

/** a decoded sample or undefined while it loads. name is 'ui/click_on' ( folder and file, no extension ) */
export function sample( name ) { return buffers.get( name ); }

/** resolves once every sample has been fetched and decoded; null where WebAudio is missing */
export function ready() { ensure(); return loading; }

/** the names that are decoded now */
export function loaded() { return [ ...buffers.keys() ]; }

/**
 * play a sample once. o: gain, rate ( playback rate, pitches it ), delay ( seconds from now ), lowpass ( Hz ), dest,
 * loop. Returns { src, gain } or null when nothing can play. Tracked, so muting cuts it.
 */
export function play( name, o = {} ) {

	if ( ! live() ) return null;
	const buf = buffers.get( name );
	if ( ! buf ) return null;
	const src = ctx.createBufferSource();
	src.buffer = buf; src.loop = !! o.loop;
	if ( o.rate ) src.playbackRate.value = o.rate;
	const g = ctx.createGain(); g.gain.value = o.gain === undefined ? 1 : o.gain;
	src.connect( g );
	let tail = g, lp = null;
	if ( o.lowpass && o.lowpass < 15000 ) {

		lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = o.lowpass;
		g.connect( lp ); tail = lp;

	}

	tail.connect( o.dest || master );
	const v = { src, gain: g };
	active.add( v );
	src.onended = () => { active.delete( v ); try { tail.disconnect(); g.disconnect(); } catch ( _ ) { /* gone */ } };
	src.start( ctx.currentTime + ( o.delay || 0 ) + 0.001 );
	return v;

}

const jitter = ( s = 0.04 ) => 1 + ( Math.random() * 2 - 1 ) * s;
const COMMS = { three: 'ui/three', two: 'ui/two', one: 'ui/one' };

/** routine interface sounds are gone: these keep the old call sites working and make no sound */
export function click() {}
export function tick() {}
export function keyTurn() {}
export function coverFlip() {}

/**
 * the Launch press: one soft physical button. App.js also calls thunk() for other buttons; the press only sounds
 * while the field screen is counting down ( fieldscreen sets body[data-fphase=countdown] just before it calls this ).
 */
export function thunk() {

	if ( typeof document !== 'undefined' && document.body && document.body.dataset.fphase !== 'countdown' ) return;
	play( 'ui/launch_press', { gain: 0.117, rate: jitter( 0.02 ) } );

}

/** the countdown voice: n = 3, 2 or 1, a calm radio-band voice ( 300 Hz to 3.4 kHz ) */
export function countdown( n ) {

	const name = n === 3 ? COMMS.three : n === 2 ? COMMS.two : n === 1 ? COMMS.one : null;
	if ( ! name ) return null;
	return play( name, { gain: n === 3 ? 0.06 : 0.07 } );

}

/** liftoff: the radio key-up double click that ends a transmission, same comms band as the voice */
export function liftoff() {

	return play( 'ui/liftoff', { gain: 0.075 } );

}

/** the shared context and master gain for the flight sounds; null where WebAudio is missing */
export function bus() {

	const c = ensure();
	return c ? { ctx: c, master, out, live: live() } : null;

}

/** dev and tests: the context state and how many one-shots are sounding */
export function status() { return { state: ctx ? ctx.state : 'none', muted, playing: active.size, loaded: buffers.size }; }
