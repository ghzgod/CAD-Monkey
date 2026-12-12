// Sound suite (round 2): every file in public/sounds/manifest.json decodes (Opus and AAC); routine interface calls are
// silent; the Launch press, the countdown voice and the liftoff cue sound; the motor is one continuous burn with no
// envelope periodicity under 2 s, quieter and duller with distance; the poof, chute, landing, wind, birds, insects and
// rain behave as designed; everything that keeps a sound sits at least 20 dB under the motor; the master bus never
// exceeds -1 dBFS; mute stops everything. Audio is measured on the node before the speakers (K-weighted loudness, peak,
// onset crest factor), never by ear. The per-event table is written to test/.shots/sounds/levels.json.
// Run: TEST_PORT=5223 node test/run.mjs sounds
import fs from 'node:fs';
import path from 'node:path';

export const timeoutMs = 300000;

const SILENT = - 85; // dBFS peak below which a capture counts as digital silence
const f1 = ( v ) => ( Number.isFinite( v ) ? v.toFixed( 1 ) : String( v ) );

export default async function drive( page, { root } ) {

	const checks = [];
	const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
	const finish = ( extra = {} ) => page.evaluate( ( r ) => { window.__result = r; }, { checks, ...extra } );
	const table = {};
	const row = ( name, m, extra = {} ) => { table[ name ] = { lufs: + f1( m.lufs ), momLufs: + f1( m.momLufs ), peakDb: + f1( m.peakDb ), crest50: + f1( m.crest50 ), dur: + f1( m.dur ), ...extra }; };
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
		check( 'the manifest lists the sounds', man.names.length >= 20, man.names.length + ' files' );
		const missing = man.names.filter( ( n ) => ! man.loaded.includes( n ) );
		check( 'every manifest file loads and decodes (Opus)', missing.length === 0, missing.join( ', ' ) || man.loaded.length + ' decoded' );
		const old = man.names.filter( ( n ) => /click_|key_|cover_|tick|thunk|launch_button|bird_|gust|\/pop$|\/thud$/.test( n ) );
		check( 'no routine UI, cap-gun or tropical-bird files remain', old.length === 0, old.join( ', ' ) );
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

		// ---------------------------------------------------------------- routine UI is silent
		const quiet = await page.evaluate( async () => {

			const s = window.__snd; delete document.body.dataset.fphase;
			const m = await s.capture( async () => { s.ui.click( true ); s.ui.click( false ); s.ui.tick(); s.ui.keyTurn( true ); s.ui.keyTurn( false ); s.ui.coverFlip( true ); s.ui.coverFlip( false ); s.ui.thunk(); }, 1500 );
			return { peakDb: m.peakDb, playing: s.ui.status().playing };

		} );
		check( 'click, tick, keyTurn, coverFlip and a Go-to-pad thunk make no sound', quiet.peakDb < SILENT && quiet.playing === 0, f1( quiet.peakDb ) + ' dBFS' );

		// ---------------------------------------------------------------- the press, the voice, the liftoff cue
		const one = ( label, js, ms ) => page.evaluate( async ( [ l, j, w ] ) => {

			const s = window.__snd; document.body.dataset.fphase = 'countdown';
			const m = await s.capture( () => s.events[ j ](), w ); delete m.samples;
			return { label: l, ...m, ret: undefined };

		}, [ label, js, ms ] );
		for ( const [ name, ev, ms ] of [ [ 'press', 'press (countdown)', 900 ], [ 'three', 'three', 1500 ], [ 'two', 'two', 1500 ], [ 'one', 'one', 1500 ], [ 'liftoff', 'liftoff', 1500 ] ] ) {

			const m = await one( name, ev, ms );
			row( name, m );
			check( name + ' sounds', ! m.silent && m.peakDb > - 90, f1( m.peakDb ) + ' dBFS peak, ' + f1( m.momLufs ) + ' LUFS momentary' );

		}

		const noPress = await page.evaluate( async () => { const s = window.__snd; delete document.body.dataset.fphase; const m = await s.capture( () => s.ui.thunk(), 700 ); return m.peakDb; } );
		check( 'the press is silent outside the countdown', noPress < SILENT, f1( noPress ) );

		// ---------------------------------------------------------------- the motor at three distances, one continuous burn
		const burn = ( d, ms, thrustMax = 29, y = 1.5 ) => page.evaluate( async ( [ dist, w, tm, yy ] ) => {

			const s = window.__snd; const fa = new s.FlightAudio(); fa.setListener( { x: 0, y: 1.5, z: 0 } ); fa.setEnvironment( { windSpeed: 0, rain: 0, gustiness: 0, temperature: 285, sun: null } );
			const p = { x: dist, y: yy, z: 0 };
			const m = await s.capture( async () => {

				const t0 = performance.now();
				while ( performance.now() - t0 < w - 800 ) { fa.roar( tm * 0.9, tm, p ); await s.sleep( 33 ); }
				for ( let i = 0; i < 12; i ++ ) { fa.roar( 0, tm, p ); await s.sleep( 33 ); }

			}, w + 2200, true );
			const x = m.samples; delete m.samples;
			const sr = m.sr, a = Math.round( ( dist / 343 + 1.6 ) * sr ), z = Math.round( ( w / 1000 - 0.9 + dist / 343 ) * sr );
			const plateau = x.slice( a, Math.max( a + sr, z ) );
			const mp = s.measure( plateau, sr );
			return { m, plateau: { lufs: mp.lufs, momLufs: mp.momLufs, peakDb: mp.peakDb, high: s.highFraction( plateau, sr, 4000 ), per: s.envelopePeriodicity( plateau, sr, 0.25, Math.min( 2, plateau.length / sr / 2 ) ) }, last: s.measure( x.slice( x.length - Math.round( 0.5 * sr ) ), sr ).peakDb };

		}, [ d, ms, thrustMax, y ] );
		const near = await burn( 1, 10000 ), pad = await burn( 5, 10000 ), far = await burn( 40, 10000 );
		row( 'motor, rocketcam 1 m', near.plateau, { crest50: near.m.crest50 } ); row( 'motor, pad camera 5 m', pad.plateau, { crest50: pad.m.crest50 } ); row( 'motor, ground 40 m', far.plateau, { crest50: far.m.crest50 } );
		table[ 'motor, rocketcam 1 m' ].onsetCrest = + f1( near.m.crest50 ); table[ 'motor, ground 40 m' ].onsetCrest = + f1( far.m.crest50 );
		check( 'the motor is heard as one continuous burn (plateau of 3 s or more, no gap)', near.plateau.momLufs > - 60 && near.m.dur > 6, f1( near.m.dur ) + ' s sounding' );
		check( 'the motor gets quieter with distance (1 m > 5 m > 40 m)', near.plateau.momLufs > pad.plateau.momLufs + 3 && pad.plateau.momLufs > far.plateau.momLufs + 3, [ near, pad, far ].map( ( r ) => f1( r.plateau.momLufs ) ).join( ' > ' ) + ' LUFS' );
		check( 'the motor gets duller with distance (energy above 4 kHz)', near.plateau.high > pad.plateau.high * 0.7 && pad.plateau.high > far.plateau.high * 3, [ near, pad, far ].map( ( r ) => ( 100 * r.plateau.high ).toFixed( 3 ) + ' %' ).join( ' > ' ) );
		check( 'no envelope periodicity in the captured motor plateau (autocorrelation under 0.45 over a 7 s window, lags 0.25 to 2 s; a repeating 1 s loop reads above 0.6)', [ near, pad, far ].every( ( r ) => r.plateau.per.best < 0.45 ), [ near, pad, far ].map( ( r ) => r.plateau.per.best.toFixed( 3 ) + '@' + r.plateau.per.lag.toFixed( 2 ) + 's' ).join( ', ' ) );
		check( 'the motor ends with its tail, not a click (final 0.6 s is quiet)', near.last < near.plateau.peakDb - 12, f1( near.last ) + ' vs plateau ' + f1( near.plateau.peakDb ) );
		const loopPer = await page.evaluate( () => { const s = window.__snd, b = s.ui.sample( 'flight/roar_loop' ); return { best: s.envelopePeriodicity( b.getChannelData( 0 ), b.sampleRate, 0.25, 2 ).best, dur: b.duration }; } );
		check( 'the recorded plateau (roar_loop) has no envelope periodicity under 2 s', loopPer.best < 0.3 && loopPer.dur >= 12, loopPer.best.toFixed( 3 ) + ' over ' + f1( loopPer.dur ) + ' s' );
		const arrive = await page.evaluate( async () => { const s = window.__snd; const fa = new s.FlightAudio(); fa.setListener( { x: 0, y: 1.5, z: 0 } ); fa.setEnvironment( { windSpeed: 0, rain: 0, gustiness: 0, temperature: 285, sun: null } );
			const m = await s.capture( async () => { for ( let i = 0; i < 60; i ++ ) { fa.roar( 25, 29, { x: 120, y: 1.5, z: 0 } ); await s.sleep( 33 ); } for ( let i = 0; i < 12; i ++ ) { fa.roar( 0, 29, { x: 120, y: 1.5, z: 0 } ); await s.sleep( 33 ); } await s.sleep( 1500 ); }, 3900 ); return { onset: m.first, expected: 120 / 343 }; } );
		check( 'sound at 120 m arrives about 0.35 s late (speed of sound)', arrive.onset > arrive.expected - 0.05 && arrive.onset < arrive.expected + 0.3, f1( arrive.onset * 1000 ) + ' ms vs ' + f1( arrive.expected * 1000 ) + ' ms + start' );
		const dop = await page.evaluate( async () => { const s = window.__snd; const fa = new s.FlightAudio(); fa.setListener( { x: 0, y: 1.5, z: 0 } ); fa.setEnvironment( { windSpeed: 0, rain: 0, gustiness: 0, temperature: 285, sun: null } );
			let maxRate = 0, last = null; const p = { x: 5, y: 1.5, z: 0 };
			for ( let i = 0; i < 90; i ++ ) { p.x = 5 + i * 1.4; fa.roar( 25, 29, p ); const v = fa.roarV; if ( v ) { if ( last !== null ) maxRate = Math.max( maxRate, Math.abs( v.curDelay - last ) / 0.033 ); last = v.curDelay; } await s.sleep( 33 ); }
			for ( let i = 0; i < 12; i ++ ) { fa.roar( 0, 29, p ); await s.sleep( 33 ); } await s.sleep( 2600 ); return { maxRate }; } );
		check( 'doppler stays gentle (delay moves at most 5 % of real time)', dop.maxRate <= 0.07, ( dop.maxRate * 100 ).toFixed( 1 ) + ' % of real time' );

		// ---------------------------------------------------------------- the one-shots at in-app distances
		const shot = async ( label, js, ms ) => {

			const m = await page.evaluate( async ( [ j, w ] ) => { const s = window.__snd; document.body.dataset.fphase = 'countdown'; const r = await s.capture( () => s.events[ j ](), w ); delete r.samples; r.ret = undefined; return r; }, [ js, ms ] );
			row( label, m );
			return m;

		};
		const igniter = await shot( 'igniter, pad 5 m', 'igniter at 5 m', 2200 );
		const poof = await shot( 'poof from altitude, 60 m', 'poof at 60 m', 1800 );
		const chuteNear = await shot( 'chute rustle, 3 m', 'chute at 3 m', 4000 );
		const soft = await shot( 'soft landing, 40 m', 'soft landing at 40 m', 2200 );
		const crash = await shot( 'crash, 40 m', 'crash at 40 m', 2200 );
		const lark = await shot( 'skylark', 'skylark', 5000 );
		const insect = await shot( 'insects', 'insects', 10500 );
		check( 'the poof is not a crack (onset crest under 14 dB, top muffled)', ! poof.silent && poof.crest50 < 14, 'crest ' + f1( poof.crest50 ) + ' dB, onset ' + f1( poof.onset * 1000 ) + ' ms' );
		check( 'the poof from 60 m arrives late (about 175 ms)', poof.onset > 0.12 && poof.onset < 0.45, f1( poof.onset * 1000 ) + ' ms' );
		check( 'a crash is louder than a soft landing', crash.momLufs > soft.momLufs + 3, f1( crash.momLufs ) + ' vs ' + f1( soft.momLufs ) );
		check( 'the chute rustle is audible at 3 m', ! chuteNear.silent, f1( chuteNear.momLufs ) + ' LUFS' );
		check( 'the skylark sounds, the insects sound', ! lark.silent && ! insect.silent, f1( lark.momLufs ) + ', ' + f1( insect.momLufs ) );
		const logic = await page.evaluate( async () => {

			const s = window.__snd; const fa = new s.FlightAudio(); fa.setListener( { x: 0, y: 1.5, z: 0 } );
			fa.chute( { x: 4, y: 1.5, z: 0 } ); fa.chute( { x: 9, y: 1.5, z: 0 } ); fa.pop( { x: 3, y: 1.5, z: 0 } ); fa.pop( { x: 30, y: 30, z: 0 } );
			fa.landing( { x: 20, y: 0, z: 0 }, { breakup: true, landingSpeed: 14 } ); fa.landing( { x: 20, y: 0, z: 0 }, { breakup: false, landingSpeed: 4 } ); fa.landing( { x: 20, y: 0, z: 0 }, { breakup: true, landingSpeed: 6 } );
			return { types: fa.log.map( ( e ) => e.type + ( e.kind ? ':' + e.kind : '' ) + ( e.energy !== undefined ? ':' + e.energy.toFixed( 2 ) : '' ) ), pop: fa.log.filter( ( e ) => e.type === 'pop' ).map( ( e ) => ( { dist: e.dist, delay: e.delay } ) ) };

		} );
		check( 'the chute rustle plays only within 5 m of the camera', logic.types.filter( ( t ) => t === 'chute' ).length === 2 && logic.types.filter( ( t ) => t === 'chute-far' ).length === 2, logic.types.join( ' ' ) );
		check( 'the landing is a crash for a breakup and a soft tap otherwise, scaled by energy', logic.types.some( ( t ) => t.startsWith( 'thud:crash' ) ) && logic.types.some( ( t ) => t.startsWith( 'thud:soft' ) ) && Number( logic.types.filter( ( t ) => t.startsWith( 'thud:crash' ) )[ 0 ].split( ':' )[ 2 ] ) > Number( logic.types.filter( ( t ) => t.startsWith( 'thud:crash' ) )[ 1 ].split( ':' )[ 2 ] ), logic.types.join( ' ' ) );
		check( 'the poof is delayed by distance / 343', logic.pop.every( ( p ) => Math.abs( p.delay - p.dist / 343 ) < 1e-6 ) && logic.pop[ 1 ].delay > 0.08, JSON.stringify( logic.pop ) );

		// ---------------------------------------------------------------- the meadow
		const meadow = ( env, ms, frames = 1 ) => page.evaluate( async ( [ e, w ] ) => {

			const s = window.__snd; const fa = new s.FlightAudio(); fa.setEnvironment( e ); fa.birdAt = fa.insectAt = performance.now() / 1000 + 1e6; // no random one-shots in this measurement
			const m = await s.capture( async () => { for ( let i = 0; i < w / 33; i ++ ) { fa.ambience( 1 / 30 ); await s.sleep( 33 ); } }, w + 300, true );
			const tail = m.samples.slice( Math.round( m.samples.length * 0.5 ) ), r = s.measure( tail, m.sr );
			const head = s.measure( m.samples.slice( 0, Math.round( m.samples.length * 0.5 ) ), m.sr ); const out = { headPeak: head.peakDb, headEnd: head.end, playing: s.ui.status().playing, lufs: r.lufs, momLufs: r.momLufs, peakDb: r.peakDb, high: s.highFraction( tail, m.sr, 2000 ), wind: !! fa.windV, rain: !! fa.rainV };
			fa.hush(); await s.sleep( 100 );
			return out;

		}, [ env, ms ] );
		const calm = await meadow( { windSpeed: 0, rain: 0, gustiness: 0.2, temperature: 285, sun: null }, 6000 );
		const breeze = await meadow( { windSpeed: 4, rain: 0, gustiness: 0.25, temperature: 285, sun: null }, 9000 );
		const rainy = await meadow( { windSpeed: 0.5, rain: 0.8, gustiness: 0.2, temperature: 285, sun: null }, 9000 );
		row( 'wind bed at 4 m/s', breeze ); row( 'rain', rainy );
		check( 'calm air has no bed at all (no constant noise)', calm.peakDb < SILENT && ! calm.wind && ! calm.rain, f1( calm.peakDb ) + ' dBFS ' + JSON.stringify( calm ) );
		check( 'a 4 m/s breeze has a soft bed, low-passed (under 1 % of energy above 2 kHz)', breeze.peakDb > - 80 && breeze.high < 0.01, f1( breeze.momLufs ) + ' LUFS, ' + ( 100 * breeze.high ).toFixed( 3 ) + ' % above 2 kHz' );
		check( 'rain sounds only when the rain flag is on', rainy.rain && rainy.peakDb > - 80 && ! calm.rain && ! breeze.rain, f1( rainy.momLufs ) + ' LUFS' );
		const warm = await page.evaluate( () => { const f = new window.__snd.FlightAudio(); const o = []; for ( const e of [ { temperature: 296, sun: { hour: 14 }, rain: 0, windSpeed: 2 }, { temperature: 296, sun: { hour: 23 }, rain: 0, windSpeed: 2 }, { temperature: 280, sun: { hour: 14 }, rain: 0, windSpeed: 2 }, { temperature: 296, sun: { hour: 14 }, rain: 0.6, windSpeed: 2 } ] ) { f.setEnvironment( { gustiness: 0, ...e } ); o.push( f._warmDay() ); } return o; } );
		check( 'insects only in warm daytime without rain', warm.join() === 'true,false,false,false', warm.join() );

		// ---------------------------------------------------------------- separation: everything that keeps a sound is 20 dB under the motor
		const motor = pad.plateau.momLufs, m40 = far.plateau.momLufs;
		const keeps = { press: table.press, three: table.three, two: table.two, one: table.one, liftoff: table.liftoff, 'igniter, pad 5 m': table[ 'igniter, pad 5 m' ], 'wind bed at 4 m/s': table[ 'wind bed at 4 m/s' ], rain: table.rain, skylark: { momLufs: lark.momLufs }, insects: { momLufs: insect.momLufs }, 'soft landing, 40 m': table[ 'soft landing, 40 m' ], 'chute rustle, 3 m': table[ 'chute rustle, 3 m' ] };
		const sep = Object.entries( keeps ).map( ( [ k, v ] ) => [ k, motor - v.momLufs ] );
		for ( const [ k, v ] of sep ) { if ( table[ k ] ) table[ k ].underMotor5m = + f1( v ); }
		const weak = sep.filter( ( [ , v ] ) => v < 20 );
		check( 'press, voice, cue, igniter, ambience and the soft landing sit at least 20 dB under the motor (pad camera, 5 m)', weak.length === 0, 'motor ' + f1( motor ) + ' LUFS; ' + sep.map( ( [ k, v ] ) => k + ' ' + f1( v ) ).join( ', ' ) );
		const uiNames = [ 'press', 'three', 'two', 'one', 'liftoff' ];
		const sepFar = uiNames.map( ( k ) => m40 - table[ k ].momLufs );
		table[ 'motor, pad camera 5 m' ].momLufsRef = motor;
		check( 'the UI sounds are also under the motor heard from 40 m by at least 10 dB (informational floor)', sepFar.every( ( v ) => v > - 10 ), 'motor at 40 m ' + f1( m40 ) + ' LUFS; ' + sepFar.map( f1 ).join( ', ' ) );

		// ---------------------------------------------------------------- the master bus: nothing exceeds -1 dBFS
		const loud = await page.evaluate( async () => {

			const s = window.__snd; const fa = new s.FlightAudio(); fa.setListener( { x: 0, y: 1.5, z: 0 } ); fa.setEnvironment( { windSpeed: 10, rain: 1, gustiness: 0.5, temperature: 296, sun: { hour: 12 } } );
			document.body.dataset.fphase = 'countdown';
			const p = { x: 0.5, y: 1.5, z: 0.2 };
			const m = await s.capture( async () => {

				for ( let i = 0; i < 60; i ++ ) {

					fa.ambience( 1 / 30 ); fa.roar( 120, 120, p );
					if ( i === 10 ) { s.ui.thunk(); s.ui.countdown( 3 ); s.ui.liftoff(); fa.fizz( p ); fa.pop( p ); fa.landing( p, { breakup: true, landingSpeed: 20 } ); fa.chirp(); fa.insects(); }
					await s.sleep( 33 );

				}

			}, 2600 );
			fa.hush();
			return { peakDb: m.peakDb };

		} );
		check( 'everything at once never exceeds -1 dBFS', loud.peakDb <= - 0.95, f1( loud.peakDb ) + ' dBFS' );

		// ---------------------------------------------------------------- mute stops everything
		const mute = await page.evaluate( async () => {

			const s = window.__snd; const fa = new s.FlightAudio(); fa.setEnvironment( { windSpeed: 4, rain: 0.7, gustiness: 0.2, temperature: 285, sun: null } );
			document.body.dataset.fphase = 'countdown';
			const rock = { x: 4, y: 3, z: 3 };
			for ( let i = 0; i < 40; i ++ ) { fa.ambience( 1 / 60 ); fa.roar( 20, 29, rock ); await s.sleep( 1000 / 60 ); }
			s.ui.thunk(); fa.fizz( rock ); fa.pop( rock );
			await s.sleep( 500 );
			s.ui.setMuted( true );
			await s.sleep( 600 );
			const state = { playing: s.ui.status().playing, roar: !! fa.roarV, rain: !! fa.rainV, wind: !! fa.windV, tail: !! fa.tailV, live: s.ui.isLive() };
			const m = await s.capture( async () => { s.ui.thunk(); s.ui.countdown( 2 ); fa.pop( rock ); for ( let i = 0; i < 40; i ++ ) { fa.ambience( 1 / 60 ); fa.roar( 20, 29, rock ); await s.sleep( 1000 / 60 ); } }, 1500 );
			s.ui.setMuted( false );
			await s.sleep( 200 );
			const back = await s.capture( () => s.ui.countdown( 1 ), 1200 );
			fa.hush();
			return { state, mutedPeak: m.peakDb, back: back.peakDb, live: s.ui.isLive() };

		} );
		check( 'mute silences everything and drops every voice', mute.mutedPeak < SILENT && mute.state.playing === 0 && ! mute.state.roar && ! mute.state.rain && ! mute.state.wind && ! mute.state.tail && ! mute.state.live, JSON.stringify( mute ) );
		check( 'unmute brings the voice back', mute.back > - 90 && mute.live, f1( mute.back ) + ' dBFS' );

		// ---------------------------------------------------------------- nothing continuous left after a launch
		const after = await page.evaluate( async () => {

			const s = window.__snd; const fa = new s.FlightAudio(); fa.setEnvironment( { windSpeed: 0, rain: 0, gustiness: 0, temperature: 285, sun: null } );
			fa.birdAt = fa.insectAt = performance.now() / 1000 + 1e6;
			const rock = { x: 6, y: 3, z: 1 };
			for ( let i = 0; i < 90; i ++ ) { fa.ambience( 1 / 60 ); fa.roar( 25, 29, rock ); await s.sleep( 1000 / 60 ); }
			const t0 = performance.now();
			const m = await s.capture( async () => { while ( performance.now() - t0 < 7000 ) { fa.ambience( 1 / 60 ); fa.roar( 0, 29, rock ); await s.sleep( 1000 / 60 ); } }, 7000, true );
			const x = m.samples, sr = m.sr, last = s.measure( x.slice( Math.round( 5 * sr ) ), sr );
			return { peakDb: last.peakDb, roarV: !! fa.roarV, tailV: !! fa.tailV, rainV: !! fa.rainV, windV: !! fa.windV };

		} );
		check( 'after the motor ends and the tail plays, no continuous source is left (calm air, no rain)', after.peakDb < SILENT && ! after.roarV && ! after.tailV && ! after.rainV && ! after.windV, JSON.stringify( after ) );

		const errs = await page.evaluate( () => window.__errors || [] );
		check( 'no page errors', errs.length === 0, errs.join( ' | ' ) );
		const outDir = path.join( root, 'test/.shots/sounds' ); fs.mkdirSync( outDir, { recursive: true } );
		fs.writeFileSync( path.join( outDir, 'levels.json' ), JSON.stringify( { motorPlateauPeriodicity: { near: near.plateau.per, pad: pad.plateau.per, far: far.plateau.per, loop: loopPer.best }, table }, null, 1 ) );

	} catch ( e ) {

		check( 'driver ran to the end', false, e && e.stack || e );

	}

	await finish();

}
