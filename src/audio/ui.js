// UI sounds: real recordings (CC0, see public/sounds/CREDITS.md), decoded once and played through one shared
// AudioContext. The context starts on the first user gesture; until then every call is a no-op. A mute toggle is
// remembered. flight.js plays its own samples through the same context and master gain (bus, sample, play).

const BASE = ( import.meta.env && import.meta.env.BASE_URL || '/' ) + 'sounds/';
const MASTER = 0.8;

let ctx = null;
let master = null;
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
	const comp = ctx.createDynamicsCompressor();
	master.connect( comp ); comp.connect( ctx.destination );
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

/** toggle click: two different real switch sounds, one for on and one for off */
export function click( on = true ) {

	play( on ? 'ui/click_on' : 'ui/click_off', { gain: 0.8, rate: jitter( 0.03 ) } );

}

/** a light detent for buttons and list rows */
export function tick() {

	play( 'ui/tick', { gain: 0.6, rate: jitter( 0.05 ) } );

}

/** the arming key in its lock; armed and disarmed are separate recordings */
export function keyTurn( armed = true ) {

	play( armed ? 'ui/key_armed' : 'ui/key_disarmed', { gain: armed ? 0.9 : 0.8 } );

}

/** the flip cover: a plastic lid snapping open or shut */
export function coverFlip( open = true ) {

	play( open ? 'ui/cover_open' : 'ui/cover_close', { gain: 0.9 } );

}

/** the launch button: a heavy industrial switch body under a chunky arcade button click */
export function thunk() {

	play( 'ui/thunk', { gain: 0.85 } );
	play( 'ui/launch_button', { gain: 0.7 } );

}

/** the shared context and master gain for the flight sounds; null where WebAudio is missing */
export function bus() {

	const c = ensure();
	return c ? { ctx: c, master, live: live() } : null;

}

/** dev and tests: the context state and how many one-shots are sounding */
export function status() { return { state: ctx ? ctx.state : 'none', muted, playing: active.size, loaded: buffers.size }; }
