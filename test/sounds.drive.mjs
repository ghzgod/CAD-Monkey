// Sound suite: every file in public/sounds/manifest.json loads and decodes (Opus and AAC both), each UI sound plays
// through the real ui.js function, the three motor classes play at their burn length and are scaled by class, nothing
// continuous is left playing after a launch, the idle field is silent for 10 s, rain and wind gusts play only when
// they should, and mute stops everything. Audio is captured with an AnalyserNode on the shared master gain.
// Run: TEST_PORT=5223 node test/run.mjs sounds
import fs from 'node:fs';
import path from 'node:path';

export const timeoutMs = 300000;

const SILENT = - 85; // dBFS RMS: anything below is digital silence for this purpose
const SIGNAL = - 55; // anything above is a sound being heard

export default async function drive( page, { root, PORT } ) {

	const checks = [];
	const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
	const finish = ( extra = {} ) => page.evaluate( ( r ) => { window.__result = r; }, { checks, ...extra } );
	try {

		await page.waitForFunction( () => window.__ready, null, { timeout: 60000 } );
		await page.mouse.click( 20, 20 ); // a user gesture starts the audio context
		await page.evaluate( async () => { const s = window.__snd; s.ui.unlock(); s.ensureTap(); await s.ui.ready(); } );
		await page.waitForFunction( () => window.__snd.ui.status().state === 'running', null, { timeout: 10000 } ).catch( () => {} );
		const st = await page.evaluate( () => window.__snd.ui.status() );
		check( 'the audio context is running', st.state === 'running', JSON.stringify( st ) );
		if ( st.state !== 'running' ) { await finish(); return; }

		// ---------------------------------------------------------------- the manifest
		const man = await page.evaluate( () => ( { names: window.__snd.names, loaded: window.__snd.ui.loaded() } ) );
		check( 'the manifest lists the sounds', man.names.length >= 24, man.names.length + ' files' );
		const missing = man.names.filter( ( n ) => ! man.loaded.includes( n ) );
		check( 'every manifest file loads and decodes (Opus)', missing.length === 0, missing.join( ', ' ) || man.loaded.length + ' decoded' );
		const bad = await page.evaluate( async () => {

			const out = [];
			for ( const n of window.__snd.names ) {

				const b = window.__snd.ui.sample( n );
				if ( ! b || b.duration < 0.05 || b.sampleRate < 8000 ) { out.push( n + ' (no buffer)' ); continue; }
				const d = b.getChannelData( 0 );
				let s = 0, p = 0; for ( let i = 0; i < d.length; i ++ ) { s += d[ i ] * d[ i ]; p = Math.max( p, Math.abs( d[ i ] ) ); }
				if ( Math.sqrt( s / d.length ) < 1e-4 || ! Number.isFinite( s ) ) out.push( n + ' (silent)' );
				if ( p > 1.0 ) out.push( n + ' (over full scale)' );

			}

			return out;

		} );
		check( 'every decoded buffer has audible, in-range samples', bad.length === 0, bad.join( ', ' ) );
		const aac = await page.evaluate( async () => {

			const AC = window.AudioContext || window.webkitAudioContext;
			const c = new AC(); const out = [];
			for ( const n of window.__snd.names ) {

				try { const r = await fetch( `/sounds/${ n }.m4a` ); if ( ! r.ok ) throw new Error( String( r.status ) ); await c.decodeAudioData( await r.arrayBuffer() ); } catch ( e ) { out.push( n + ':' + e.message ); }

			}

			c.close();
			return out;

		} );
		check( 'every file also has an AAC fallback that decodes', aac.length === 0, aac.join( ', ' ) || 'all decoded' );

		// ---------------------------------------------------------------- UI sounds through the real functions
		const ui = [ [ 'click( true )', 'click', [ true ], 700 ], [ 'click( false )', 'click', [ false ], 700 ], [ 'tick()', 'tick', [], 700 ], [ 'keyTurn( true )', 'keyTurn', [ true ], 1800 ], [ 'keyTurn( false )', 'keyTurn', [ false ], 1300 ],
			[ 'coverFlip( true )', 'coverFlip', [ true ], 1000 ], [ 'coverFlip( false )', 'coverFlip', [ false ], 1300 ], [ 'thunk()', 'thunk', [], 2100 ] ];
		const peaks = {};
		for ( const [ label, fn, args, wait ] of ui ) {

			const r = await page.evaluate( async ( [ f, a, w ] ) => {

				const s = window.__snd;
				await s.sleep( 300 );
				const a0 = s.clock(); await s.sleep( 250 ); const quiet = s.maxDb( a0, s.clock() );
				const t = s.clock(); s.ui[ f ]( ...a ); await s.sleep( w );
				return { quiet, heard: s.maxDb( t, t + w / 1000 ), left: s.ui.status().playing };

			}, [ fn, args, wait ] );
			peaks[ label ] = r.heard;
			check( `ui.${ label } is silent before and audible when called`, r.quiet < SILENT && r.heard > SIGNAL, `before ${ r.quiet.toFixed( 0 ) } dB, during ${ r.heard.toFixed( 1 ) } dB` );

		}

		const on = await page.evaluate( () => { const s = window.__snd; return [ s.ui.sample( 'ui/click_on' ), s.ui.sample( 'ui/click_off' ) ].map( ( b ) => Array.from( b.getChannelData( 0 ).slice( 0, 2000 ) ) ); } );
		const diff = on[ 0 ].reduce( ( m, v, i ) => m + Math.abs( v - on[ 1 ][ i ] ), 0 );
		check( 'toggle on and off are two distinct recordings', diff > 5, 'sum abs diff ' + diff.toFixed( 1 ) );
		const keys = await page.evaluate( () => { const s = window.__snd; return [ s.ui.sample( 'ui/key_armed' ).duration, s.ui.sample( 'ui/key_disarmed' ).duration, s.ui.sample( 'ui/cover_open' ).duration, s.ui.sample( 'ui/cover_close' ).duration ]; } );
		check( 'armed and disarmed key sounds differ, as do cover open and shut', keys[ 0 ] !== keys[ 1 ] && keys[ 2 ] !== keys[ 3 ], keys.map( ( d ) => d.toFixed( 3 ) ).join( ' / ' ) );

		// ---------------------------------------------------------------- distance physics kept
		const phys = await page.evaluate( () => { const s = window.__snd; return { a: [ 1, 10, 100, 1000 ].map( s.attenuate ), d: s.delayFor( 343 ), d0: s.delayFor( 0 ) }; } );
		check( 'attenuate falls with distance and delayFor is d / 343', phys.a[ 0 ].gain > phys.a[ 1 ].gain && phys.a[ 1 ].gain > phys.a[ 2 ].gain && phys.a[ 2 ].gain > phys.a[ 3 ].gain && phys.a[ 3 ].lowpass < phys.a[ 0 ].lowpass && Math.abs( phys.d - 1 ) < 1e-9 && phys.d0 === 0, JSON.stringify( phys.a.map( ( x ) => [ +x.gain.toFixed( 3 ), Math.round( x.lowpass ) ] ) ) );
		const far = await page.evaluate( async () => {

			const s = window.__snd; const fa = new s.FlightAudio(); fa.setListener( { x: 0, y: 1.5, z: 0 } );
			const t = s.clock(); fa.pop( { x: 343 * 1.5, y: 1.5, z: 0 }, false ); // 514 m away: 1.5 s late
			await s.sleep( 900 ); const early = s.maxDb( t, s.clock() );
			await s.sleep( 1500 ); const late = s.maxDb( t + 1.45, s.clock() );
			await s.sleep( 600 );
			const near = new s.FlightAudio(); near.setListener( { x: 0, y: 1.5, z: 0 } );
			const t2 = s.clock(); near.pop( { x: 6, y: 1.5, z: 0 }, false ); await s.sleep( 500 ); const nearDb = s.maxDb( t2, s.clock() );
			return { early, late, nearDb, delay: fa.log[ 0 ].delay };

		} );
		check( 'a pop 514 m away arrives about 1.5 s late', far.early < SILENT && far.late > SIGNAL - 10 && Math.abs( far.delay - 1.5 ) < 0.01, JSON.stringify( far ) );
		check( 'the same pop is far louder up close', far.nearDb > far.late + 6, `near ${ far.nearDb.toFixed( 1 ) } dB, far ${ far.late.toFixed( 1 ) } dB` );

		// ---------------------------------------------------------------- the launch sequence, three motor classes
		const motor = await page.evaluate( () => { const s = window.__snd; return [ 'A', 'D', 'G' ].map( ( k ) => ( { k, ...s.motorVoice( s.CLASSES[ k ].peak ) } ) ); } );
		check( 'smaller motors are pitched higher by resampling, and quieter by total impulse', motor[ 0 ].rate > motor[ 1 ].rate && motor[ 1 ].rate > motor[ 2 ].rate && motor[ 0 ].level < motor[ 1 ].level && motor[ 1 ].level < motor[ 2 ].level, JSON.stringify( motor.map( ( m ) => [ m.k, +m.rate.toFixed( 2 ), +m.level.toFixed( 2 ) ] ) ) );
		const seqs = [];
		for ( const k of [ 'A', 'D', 'G' ] ) {

			const r = await page.evaluate( async ( key ) => {

				const s = window.__snd;
				const res = await s.sequence( key, { fast: true } );
				const T = res.T;
				// the roar window: from ignition to the pop (the pop is a separate event)
				const roarStart = s.firstAbove( - 50, T.ignition - 0.1, T.pop );
				const roarEnd = s.lastAbove( - 50, T.ignition, T.pop - 0.05 );
				return { T, burn: res.burn, delay: res.delay, roarStart, roarEnd, roarPeak: s.maxDb( T.ignition, T.burnEnd + 0.2 ), tailPeak: s.maxDb( T.burnEnd + 0.1, T.pop ),
					popPeak: s.maxDb( T.pop, T.pop + 0.5 ), chute: s.maxDb( T.pop + 0.5, T.pop + 2.5 ), thud: s.maxDb( T.thud, T.thud + 0.8 ), igniter: s.maxDb( T.fizz, T.fizz + 1.2 ), button: s.maxDb( T.button, T.button + 0.6 ),
					key: s.maxDb( T.key, T.key + 0.8 ), cover: s.maxDb( T.cover, T.cover + 0.5 ), end: T.end };

			}, k );
			seqs.push( r );
			const audible = r.roarEnd - r.roarStart;
			check( `launch ${ k }: key, cover, button, igniter, roar, ejection, chute and landing are all heard`, r.key > SIGNAL && r.cover > SIGNAL && r.button > SIGNAL && r.igniter > SIGNAL && r.roarPeak > SIGNAL && r.popPeak > SIGNAL && r.chute > SIGNAL - 5 && r.thud > SIGNAL, JSON.stringify( { key: +r.key.toFixed( 0 ), cover: +r.cover.toFixed( 0 ), button: +r.button.toFixed( 0 ), igniter: +r.igniter.toFixed( 0 ), roar: +r.roarPeak.toFixed( 0 ), pop: +r.popPeak.toFixed( 0 ), chute: +r.chute.toFixed( 0 ), thud: +r.thud.toFixed( 0 ) } ) );
			check( `launch ${ k }: the roar lasts the motor's burn plus its recorded tail-off`, audible > r.burn - 0.25 && audible < r.burn + 2.6, `burn ${ r.burn } s, audible ${ audible.toFixed( 2 ) } s` );
			// nothing continuous left: five seconds after the sequence ends
			await page.evaluate( ( ms ) => window.__snd.sleep( ms ), 5200 );
			const left = await page.evaluate( ( end ) => { const s = window.__snd; return { db: s.maxDb( s.clock() - 1.2, s.clock() ), playing: s.ui.status().playing, roar: !! s.fa.roarV, tail: !! s.fa.tailV, rain: !! s.fa.rainV }; }, r.end );
			check( `launch ${ k }: no continuous source is left playing 5 s after the sequence`, left.db < SILENT && left.playing === 0 && ! left.roar && ! left.tail && ! left.rain, JSON.stringify( left ) );

		}

		check( 'the roar is louder for a bigger motor class', seqs[ 0 ].roarPeak < seqs[ 1 ].roarPeak && seqs[ 1 ].roarPeak < seqs[ 2 ].roarPeak + 0.5, seqs.map( ( s ) => s.roarPeak.toFixed( 1 ) ).join( ' < ' ) + ' dB' );
		check( 'a longer burn sounds longer', ( seqs[ 0 ].roarEnd - seqs[ 0 ].roarStart ) < ( seqs[ 1 ].roarEnd - seqs[ 1 ].roarStart ) && ( seqs[ 1 ].roarEnd - seqs[ 1 ].roarStart ) < ( seqs[ 2 ].roarEnd - seqs[ 2 ].roarStart ), seqs.map( ( s ) => ( s.roarEnd - s.roarStart ).toFixed( 2 ) + ' s' ).join( ' < ' ) );

		// ---------------------------------------------------------------- the field at idle: rain off, wind under 8 m/s
		const idle = await page.evaluate( async () => {

			const s = window.__snd; const fa = new s.FlightAudio();
			fa.setListener( { x: 0, y: 1.5, z: 0 } ); fa.setEnvironment( { windSpeed: 5, rain: 0, gustiness: 0.5 } );
			let called = 0; for ( const m of [ 'chirp', 'gust', 'fizz', 'pop', 'thud', 'chute' ] ) { const o = fa[ m ].bind( fa ); fa[ m ] = ( ...a ) => { called ++; return o( ...a ); }; }
			await s.sleep( 400 );
			const t = s.clock(); const frames = 600;
			for ( let i = 0; i < frames; i ++ ) { fa.ambience( 1 / 60 ); fa.roar( 0, 20, { x: 4, y: 0.2, z: 3 } ); await s.sleep( 1000 / 60 ); } // 10 s of the field's per-frame calls
			return { db: s.maxDb( t, s.clock() ), playing: s.ui.status().playing, called, rain: !! fa.rainV, roar: !! fa.roarV, nextBirdIn: fa.birdAt - performance.now() / 1000 };

		} );
		check( 'idle field (rain off, wind 5 m/s): nothing plays for 10 s', idle.db < SILENT && idle.playing === 0 && idle.called === 0 && ! idle.rain && ! idle.roar, JSON.stringify( idle ) );
		check( 'the first bird is at least 20 s away and the gap is 20 to 60 s', idle.nextBirdIn > 9 && idle.nextBirdIn < 61, idle.nextBirdIn.toFixed( 1 ) + ' s left' );

		// birds: one call, quiet
		const bird = await page.evaluate( async () => {

			const s = window.__snd; const fa = new s.FlightAudio();
			fa.setEnvironment( { windSpeed: 3, rain: 0, gustiness: 0.2 } ); fa.ambience( 0.016 ); // schedules the first call
			const gaps = []; let calls = 0; const o = fa.chirp.bind( fa ); fa.chirp = () => { calls ++; o(); };
			const first = fa.birdAt - performance.now() / 1000;
			fa.birdAt = performance.now() / 1000 - 0.1; const t = s.clock();
			fa.ambience( 0.016 ); await s.sleep( 1800 );
			const next = fa.birdAt - performance.now() / 1000;
			return { first, next, calls, db: s.maxDb( t, s.clock() ) };

		} );
		check( 'a bird is one quiet one-shot, next call 20 to 60 s later', bird.calls === 1 && bird.db > SIGNAL - 15 && bird.db < - 14 && bird.first >= 19.9 && bird.next >= 19.9 && bird.next <= 60.1, JSON.stringify( bird ) );

		// ---------------------------------------------------------------- rain only while it rains
		const rain = await page.evaluate( async () => {

			const s = window.__snd; const fa = new s.FlightAudio();
			fa.setEnvironment( { windSpeed: 3, rain: 0.7, gustiness: 0.2 } );
			const t = s.clock();
			for ( let i = 0; i < 150; i ++ ) { fa.ambience( 1 / 60 ); await s.sleep( 1000 / 60 ); }
			await s.sleep( 1500 );
			const during = s.maxDb( t + 2, s.clock() ), hasV = !! fa.rainV;
			fa.setEnvironment( { windSpeed: 3, rain: 0, gustiness: 0.2 } );
			const t1 = s.clock();
			for ( let i = 0; i < 60; i ++ ) { fa.ambience( 1 / 60 ); await s.sleep( 1000 / 60 ); }
			await s.sleep( 4200 );
			const after = s.maxDb( s.clock() - 1.2, s.clock() );
			return { during, hasV, after, gone: ! fa.rainV, playing: s.ui.status().playing };

		} );
		check( 'rain plays while rain is on', rain.hasV && rain.during > SIGNAL, JSON.stringify( rain ) );
		check( 'rain is gone a few seconds after it stops', rain.gone && rain.after < SILENT, JSON.stringify( rain ) );

		// ---------------------------------------------------------------- wind gusts: only above 8 m/s, at most one per 15 s
		const gust = await page.evaluate( async () => {

			const s = window.__snd; const out = {};
			for ( const w of [ 7.9, 12 ] ) {

				const fa = new s.FlightAudio(); fa.setEnvironment( { windSpeed: w, rain: 0, gustiness: 0.5 } );
				let n = 0; const o = fa.gust.bind( fa ); fa.gust = ( ...a ) => { n ++; o( ...a ); };
				const t = s.clock();
				for ( let i = 0; i < 480; i ++ ) { fa.ambience( 1 / 60 ); await s.sleep( 1000 / 60 ); } // 8 s
				out[ w ] = { n, db: s.maxDb( t, s.clock() ), gap: fa.gustAt - performance.now() / 1000 };

			}

			return out;

		} );
		check( 'no gust at 7.9 m/s', gust[ 7.9 ].n === 0 && gust[ 7.9 ].db < SILENT, JSON.stringify( gust[ 7.9 ] ) );
		check( 'a quiet gust at 12 m/s, and the next is at least 15 s away', gust[ 12 ].n === 1 && gust[ 12 ].db > SIGNAL - 15 && gust[ 12 ].db < - 12 && gust[ 12 ].gap > 7, JSON.stringify( gust[ 12 ] ) );

		// ---------------------------------------------------------------- mute stops everything
		const mute = await page.evaluate( async () => {

			const s = window.__snd; const fa = new s.FlightAudio();
			fa.setEnvironment( { windSpeed: 3, rain: 0.7, gustiness: 0.2 } );
			const rock = { x: 4, y: 3, z: 3 };
			for ( let i = 0; i < 40; i ++ ) { fa.ambience( 1 / 60 ); fa.roar( 20, 29, rock ); await s.sleep( 1000 / 60 ); }
			s.ui.thunk(); fa.fizz( rock ); fa.pop( rock );
			await s.sleep( 700 );
			const before = s.maxDb( s.clock() - 0.5, s.clock() );
			s.ui.setMuted( true );
			await s.sleep( 450 );
			const t = s.clock(); await s.sleep( 1200 );
			const muted = s.maxDb( t, s.clock() );
			const state = { playing: s.ui.status().playing, roar: !! fa.roarV, rain: !! fa.rainV, tail: !! fa.tailV, live: s.ui.isLive() };
			// calls while muted make no sound, and the frame loop does not bring the voices back
			s.ui.click( true ); s.ui.thunk(); fa.pop( rock );
			for ( let i = 0; i < 40; i ++ ) { fa.ambience( 1 / 60 ); fa.roar( 20, 29, rock ); await s.sleep( 1000 / 60 ); }
			const still = s.maxDb( t + 1.3, s.clock() );
			s.ui.setMuted( false );
			await s.sleep( 200 );
			const t2 = s.clock(); s.ui.click( true ); await s.sleep( 500 );
			const back = s.maxDb( t2, s.clock() );
			return { before, muted, state, still, back, live: s.ui.isLive() };

		} );
		check( 'sound is playing before the mute', mute.before > SIGNAL, mute.before.toFixed( 1 ) + ' dB' );
		check( 'mute silences everything and drops every voice', mute.muted < SILENT && mute.still < SILENT && mute.state.playing === 0 && ! mute.state.roar && ! mute.state.rain && ! mute.state.tail && ! mute.state.live, JSON.stringify( mute ) );
		check( 'unmute brings the UI sounds back', mute.back > SIGNAL && mute.live, mute.back.toFixed( 1 ) + ' dB' );

		const errs = await page.evaluate( () => window.__errors || [] );
		check( 'no page errors', errs.length === 0, errs.join( ' | ' ) );
		const tapDump = await page.evaluate( () => window.__snd.tap.samples.length );
		const outDir = path.join( root, 'test/.shots/sounds' ); fs.mkdirSync( outDir, { recursive: true } );
		fs.writeFileSync( path.join( outDir, 'run_summary.json' ), JSON.stringify( { port: PORT, samples: tapDump, sequences: seqs.map( ( s ) => ( { burn: s.burn, roarPeak: s.roarPeak, audible: s.roarEnd - s.roarStart, popPeak: s.popPeak, thud: s.thud } ) ), peaks }, null, 1 ) );

	} catch ( e ) {

		check( 'driver ran to the end', false, e && e.stack || e );

	}

	await finish();

}
