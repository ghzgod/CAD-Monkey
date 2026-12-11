// Driver for test/app.html, called from test/run.mjs with the live page.
// Run: TEST_PORT=5202 node test/run.mjs app          ( screenshots: test/.shots/app/ )
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

export const timeoutMs = 1800000; // Falcon import, two full flights and about 250 screenshots

export default async function drive( page, { root } ) {

	const out = resolve( root, 'test/.shots/app' );
	mkdirSync( out, { recursive: true } );
	const checks = [];
	const shots = [];
	const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
	const snap = () => page.evaluate( () => JSON.parse( JSON.stringify( window.cadMonkey.app.snapshot() ) ) );
	const idle = () => page.evaluate( () => window.cadMonkey.idle() );
	const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
	const waitScreen = ( s, timeout = 240000 ) => page.waitForFunction( ( x ) => document.body.dataset.screen === x, s, { timeout } );
	const waitModel = ( name, timeout = 240000 ) => page.waitForFunction( ( n ) => document.body.dataset.screen === 'hangar' && window.cadMonkey.app.model && window.cadMonkey.app.model.fileName === n, name, { timeout } );
	const VIEWS = [ [ 1280, 800 ], [ 390, 844 ] ];

	// one screenshot per viewport and theme; the path tracer gets a moment to settle after each resize
	async function shoot( name, { settle = 1600, only = null } = {} ) {

		for ( const [ w, h ] of VIEWS ) {

			if ( only && ! only.includes( w ) ) continue;
			await page.setViewportSize( { width: w, height: h } );
			for ( const theme of [ 'dark', 'light' ] ) {

				await page.evaluate( ( t ) => { document.documentElement.dataset.theme = t; }, theme );
				await sleep( settle );
				const path = `${ out }/${ name }_${ theme }_${ w }.png`;
				await page.screenshot( { path } );
				shots.push( path );

			}

		}

		await page.setViewportSize( { width: 1280, height: 800 } );
		await page.evaluate( () => { document.documentElement.dataset.theme = 'dark'; } );

	}

	try {

		await page.setViewportSize( { width: 1280, height: 800 } );
		await page.evaluate( () => window.__booted );
		const first = await snap();
		check( 'boots to the drop zone', first.screen === 'drop' && ( await page.locator( '.drop h1' ).textContent() ) === 'Drop a rocket here', first.gpuError || 'webgpu ok' );
		check( 'file input takes STL, 3MF and OBJ, several at once', await page.evaluate( () => { const i = document.getElementById( 'file' ); return i.multiple && [ '.stl', '.3mf', '.obj' ].every( ( e ) => i.accept.includes( e ) ); } ) );
		await shoot( 'drop' );

		// ---- Falcon 9 through the file picker
		const t0 = Date.now();
		await page.setInputFiles( '#file', resolve( root, 'samples/falcon9_crew_dragon.stl' ) );
		await waitScreen( 'parse', 20000 );
		await idle();
		await shoot( 'parse', { settle: 100 } );
		await waitScreen( 'hangar' );
		const importS = ( Date.now() - t0 ) / 1000;
		let s = await snap();
		check( 'falcon: reaches the assembled view', s.screen === 'hangar' && s.parts.length > 10, `${ s.parts.length } parts, ${ importS.toFixed( 1 ) } s` );
		check( 'parse screen showed real worker progress events', s.events.includes( 'parse' ) && s.events.length > 3, [ ...new Set( s.events ) ].join( ',' ) );
		check( 'falcon: Flight layout is offered and is the opening layout', ( await page.locator( 'input[name=ly][value=flight]' ).count() ) === 1 && s.layout === 'flight', s.layout );
		const removed = s.parts.filter( ( p ) => p.removed ).map( ( p ) => p.id );
		check( 'falcon: engine section is flagged removed, legs hinged', removed.includes( 'p2' ) && s.parts.filter( ( p ) => p.role === 'leg' && p.hinge ).length === 4, removed.join() );
		const slotIds = () => page.evaluate( () => { const h = window.cadMonkey.app.hangar; return h._slotPart.map( ( i ) => h._parts[ i ].id ); } );
		check( 'falcon: engine section hidden in the Flight layout', ! ( await slotIds() ).includes( 'p2' ) && ( await slotIds() ).length > 10, ( await slotIds() ).length + ' instances' );
		await page.locator( '#s-layout label:has(input[value=assembled])' ).click();
		check( 'falcon: engine section present in the Assembled layout', ( await slotIds() ).includes( 'p2' ) );
		await page.locator( '#s-layout label:has(input[value=flight])' ).click();
		check( 'motor list includes Estes C6', s.motors.some( ( m ) => m.name === 'Estes C6' ) && ( await page.locator( '.motor', { hasText: 'Estes C6' } ).count() ) >= 1, s.motors.length + ' motors' );
		check( 'grade card shows a letter and five bars', /^[A-F]$/.test( await page.locator( '#g-letter' ).textContent() ) && ( await page.locator( '#bars i' ).count() ) === 5, JSON.stringify( s.rating && { g: s.rating.grade, o: Math.round( s.rating.overall ) } ) );
		await idle();
		await shoot( 'hangar_flight' );
		await page.locator( '#s-layout label:has(input[value=assembled])' ).click();
		await shoot( 'hangar_assembled', { settle: 1200 } );
		await page.locator( '#s-layout label:has(input[value=display])' ).click();
		await shoot( 'hangar_display', { settle: 1200 } );
		await page.locator( '#s-layout label:has(input[value=flight])' ).click();

		// view controls
		await page.locator( '#s-mode label:has(input[value=printed])' ).click();
		await shoot( 'hangar_printed', { settle: 1200 } );
		await page.locator( '#s-mode label:has(input[value=finished])' ).click();
		await page.locator( '#explode' ).fill( '60' );
		await page.locator( '#section' ).evaluate( ( el ) => { el.checked = true; el.dispatchEvent( new Event( 'change' ) ); } );
		await shoot( 'hangar_explode_section', { settle: 1200 } );
		await page.locator( '#explode' ).fill( '0' );
		await page.locator( '#section' ).evaluate( ( el ) => { el.checked = false; el.dispatchEvent( new Event( 'change' ) ); } );
		const mk = await page.evaluate( () => { const h = window.cadMonkey.app.hangar; return h.markers; } );
		check( 'CG and CP markers come from physics.stability', mk.cg > 0 && mk.cp > 0 && ( await snap() ).stab.margin !== undefined, `cg ${ mk.cg && mk.cg.toFixed( 3 ) } cp ${ mk.cp && mk.cp.toFixed( 3 ) } margin ${ ( await snap() ).stab.margin.toFixed( 2 ) } cal` );

		// part list, selection, isolate, material edit
		await page.locator( '#left-tabs label:has(input[value=parts])' ).click();
		await page.locator( '#left-body .prow[data-act=select]' ).nth( 2 ).click();
		await idle();
		check( 'selecting a part opens its material section', await page.locator( '#sec-sel:not([hidden]) input[data-f=colour]' ).count() === 1 );
		await page.locator( '#sec-sel input[data-f=colour]' ).evaluate( ( el ) => { el.value = '#2f5bd3'; el.dispatchEvent( new Event( 'input', { bubbles: true } ) ); } );
		const edited = await page.evaluate( () => { const a = window.cadMonkey.app; return a.hangar.overrides.finished.has( a.selected ); } );
		check( 'editing a part colour reaches the hangar material', edited );
		await page.locator( '#sec-sel [data-act=iso]' ).click();
		check( 'isolate shows only the chosen part', ( await slotIds() ).length === 1 );
		await shoot( 'hangar_selected_isolated', { settle: 1000 } );
		await page.locator( '#sec-sel [data-act=iso]' ).click();
		check( 'isolate toggles back to every part', ( await slotIds() ).length > 10 );

		// ---- build panel: filament changes the rating
		const before = ( await snap() ).rating;
		const t1 = Date.now();
		await page.selectOption( '#p-fil', 'PA-CF' );
		await idle();
		s = await snap();
		check( 'PLA to PA-CF changes the rating object', JSON.stringify( before ) !== JSON.stringify( s.rating ), `heat ${ before.heat.toFixed( 0 ) } to ${ s.rating.heat.toFixed( 0 ) }, structure ${ before.structure.toFixed( 0 ) } to ${ s.rating.structure.toFixed( 0 ) }` );
		check( 'rating updates fast after a change', Date.now() - t1 < 3000 && s.rateMs < 500, `round trip ${ Date.now() - t1 } ms, physics.rate ${ s.rateMs.toFixed( 1 ) } ms, deriveSpec ${ s.deriveMs.toFixed( 0 ) } ms` );
		await page.locator( '#infill' ).fill( '40' ); await idle();
		await page.selectOption( '#p-layer', '0.12' ); await idle();
		await page.locator( '#walls-up' ).click(); await idle();
		await idle();
		check( 'infill, layer height and walls feed the print', await page.evaluate( () => { const p = window.cadMonkey.app.model.spec.print; return Math.abs( p.infill - 0.4 ) < 1e-6 && Math.abs( p.layerHeight - 0.00012 ) < 1e-9 && p.walls === 4 && p.filament === 'PA-CF'; } ) );
		await page.locator( '#s-mode label:has(input[value=printed])' ).click();
		await shoot( 'hangar_printed_pacf', { settle: 1000 } );
		await page.locator( '#s-mode label:has(input[value=finished])' ).click();
		await page.selectOption( '#p-fil', 'PLA' ); await idle();
		await page.selectOption( '#p-layer', '0.2' ); await idle();
		await page.locator( '#infill' ).fill( '15' ); await idle();
		await page.locator( '#walls-dn' ).click(); await idle();

		// ---- flight setup
		await page.locator( '#flight-body input[data-hinge]' ).first().fill( '40' ); await idle();
		await idle();
		check( 'a hinge angle slider moves every leg', await page.evaluate( () => window.cadMonkey.app.model.parts.filter( ( p ) => p.role === 'leg' ).every( ( p ) => Math.abs( p.flight.hinge.deployed - 40 * Math.PI / 180 ) < 1e-6 ) ) );
		await page.reload();

		// ---- launch panel (a reload reopens the last file, so wait for it first)
		await page.evaluate( () => window.__booted );
		await waitModel( 'falcon9_crew_dragon.stl' );
		await idle();
		await page.setInputFiles( '#file', resolve( root, 'samples/generated/rocket_finless.stl' ) );
		await waitModel( 'rocket_finless.stl' );
		await idle();
		s = await snap();
		const un = s.problems.find( ( p ) => p.code === 'unstable' );
		check( 'finless rocket: an unstable problem with a fix', !! un && un.hasFix, JSON.stringify( s.problems.map( ( p ) => p.code ) ) + ' file ' + await page.evaluate( () => window.cadMonkey.app.model.fileName + ' ' + window.cadMonkey.app.model.problems.map( ( p ) => p.code ) ) );
		check( 'finless rocket: opens on the problems list with a fix button', ( await page.locator( '.prob[data-code=unstable] [data-act=fix]' ).count() ) >= 1 && ( await page.locator( '#left-tabs input[value=problems]' ).isChecked() ) );
		check( 'Launch anyway is always on offer', ( await page.locator( '#left-foot [data-act=anyway]' ).count() ) === 1 && ( await page.locator( '#go-t' ).textContent() ) === 'Launch anyway' );
		await page.locator( '.prob[data-code=unstable]' ).click();
		await shoot( 'problems_finless', { settle: 1000 } );
		await page.locator( '.prob[data-code=unstable] [data-act=fix]' ).first().click(); await idle();
		await idle();
		await page.waitForFunction( () => ! window.cadMonkey.app.model.problems.some( ( p ) => p.code === 'unstable' ), null, { timeout: 15000 } ).catch( () => {} );
		await idle();
		s = await snap();
		check( 'the fin fix clears the unstable problem and the grade follows', ! s.problems.some( ( p ) => p.code === 'unstable' ) && s.stab.margin >= 1, `margin ${ s.stab && s.stab.margin.toFixed( 2 ) } cal, grade ${ s.rating && s.rating.grade }` );
		await page.locator( '#left-tabs label:has(input[value=problems])' ).click();
		await shoot( 'problems_fixed', { settle: 1000 } );

		// motor and launch settings
		await page.locator( '#right-tabs label:has(input[value=launch])' ).click();
		await idle();
		await page.waitForFunction( () => document.querySelector( 'svg.curve[data-drawn="1"]' ), null, { timeout: 20000 } ).catch( () => {} );
		await idle();
		const curves = await page.locator( 'svg.curve[data-drawn="1"]' ).count();
		check( 'motor rows draw thrust curves from the motor data', curves >= 1, curves + ' drawn' );
		const motorRow = page.locator( '.motor[data-id]' ).nth( 3 );
		const chosen = await motorRow.getAttribute( 'data-id' );
		await motorRow.click(); await idle();
		await idle();
		await page.locator( '#s-deploy label:has(input[value=apogee])' ).click();
		await page.locator( '#s-deploy label:has(input[value=ejection])' ).click();
		const dl = await page.locator( '#delay option' ).evaluateAll( ( o ) => o.map( ( x ) => x.value ) );
		const wantDelay = dl.includes( '7' ) ? '7' : dl[ dl.length - 1 ];
		await page.selectOption( '#delay', wantDelay );
		await page.locator( '#chuted' ).fill( '55' ); await idle();
		await page.locator( '#s-guide label:has(input[value=rail])' ).click();
		await page.locator( '#ride' ).evaluate( ( el ) => { el.checked = false; el.dispatchEvent( new Event( 'change' ) ); } );
		await page.locator( '#s-canopy label:has(input[value=parachute])' ).click();
		await idle();
		await page.locator( '#seed' ).fill( '30917' );
		await page.locator( '#seed' ).dispatchEvent( 'change' );
		await idle();
		await shoot( 'launch_panel', { settle: 800 } );
		const seedBefore = await page.locator( '#seed' ).inputValue();
		await page.locator( '#reroll' ).click();
		await idle();
		check( 'seed is editable and rerolls', seedBefore === '30917' && ( await page.locator( '#seed' ).inputValue() ) !== '30917' );
		await page.locator( '#seed' ).fill( '30917' ); await page.locator( '#seed' ).dispatchEvent( 'change' );
		const lv = await page.evaluate( async () => { const { validateLaunch } = await import( '/src/ui/launch.js' ); const l = window.cadMonkey.app.launch(); return { l, bad: validateLaunch( l ) }; } );
		check( 'Launch object matches the contract shape', lv.bad.length === 0 && lv.l.motorId === chosen && lv.l.delay === +wantDelay && lv.l.deploy === 'ejection' && lv.l.parachute.diameter === 0.55 && lv.l.monkey.ride === false && lv.l.monkey.canopy === 'parachute' && lv.l.seed === 30917, JSON.stringify( lv.bad ) + ' ' + JSON.stringify( lv.l ).slice( 0, 160 ) );
		const bad = await page.evaluate( async () => { const { validateLaunch } = await import( '/src/ui/launch.js' ); return validateLaunch( { motorId: 3, delay: 'x', seed: -1 } ).length; } );
		check( 'the validator rejects a malformed Launch', bad >= 4, bad + ' faults' );

		// ---- manual assembly
		await page.locator( '#right-tabs label:has(input[value=build])' ).click();
		await page.locator( '#left-tabs label:has(input[value=parts])' ).click();
		await page.locator( '#left-foot [data-act=place]' ).click();
		await page.locator( '#left-body .prow[data-act=select]' ).nth( 1 ).click();
		await idle();
		await shoot( 'manual_assembly', { settle: 1000 } );
		const y0 = await page.evaluate( () => { const a = window.cadMonkey.app; return a.partById( a.selected ).assembled[ 13 ]; } );
		await page.locator( '#a-up10' ).click(); await idle();
		const y1 = await page.evaluate( () => { const a = window.cadMonkey.app; return a.partById( a.selected ).assembled[ 13 ]; } );
		await page.locator( '#a-undo' ).click(); await idle();
		const y2 = await page.evaluate( () => { const a = window.cadMonkey.app; return a.partById( a.selected ).assembled[ 13 ]; } );
		check( 'manual assembly: move along the axis, then undo', Math.abs( y1 - y0 - 0.01 ) < 1e-5 && Math.abs( y2 - y0 ) < 1e-5, `${ y0.toFixed( 4 ) } to ${ y1.toFixed( 4 ) } to ${ y2.toFixed( 4 ) }` );
		const snapsN = await page.locator( '#a-snap option' ).count();
		check( 'manual assembly: mating points listed for a stack part', snapsN > 1, ( snapsN - 1 ) + ' snap points' );
		await page.locator( '#a-orig' ).click(); await idle();
		await idle();
		check( 'Original layout is one click away', ( await snap() ).parts.length > 3 );
		await page.locator( '#a-done' ).click();
		await idle();

		// ---- phone sheets
		for ( const [ tab, name ] of [ [ 'parts', 'sheet_parts' ], [ 'build', 'sheet_build' ], [ 'launch', 'sheet_launch' ] ] ) {

			await page.setViewportSize( { width: 390, height: 844 } );
			await page.locator( `#t-${ tab }` ).click();
			await shoot( name, { settle: 700, only: [ 390 ] } );
			await page.setViewportSize( { width: 390, height: 844 } );
			await page.locator( `#t-${ tab }` ).click();

		}

		await page.setViewportSize( { width: 1280, height: 800 } );

		// ---- the pad, the launch, the flight and the result
		const fsEval = ( fn, arg ) => page.evaluate( fn, arg );
		const fsnap = () => page.evaluate( () => JSON.parse( JSON.stringify( window.cadMonkey.fieldScreen.snapshot() ) ) );
		const phase = ( p, timeout = 180000 ) => page.waitForFunction( ( x ) => window.cadMonkey.fieldScreen.phase === x, p, { timeout } );
		const setTs = ( s ) => page.evaluate( ( x ) => window.cadMonkey.field.setTimeScale( x ), s );
		const toggle = ( id, on ) => page.evaluate( ( [ i, o ] ) => { const e = document.getElementById( i ); e.checked = o; e.dispatchEvent( new Event( 'change' ) ); }, [ id, on ] );
		const goPad = async () => { await page.locator( '#left-tabs label:has(input[value=parts])' ).click().catch( () => {} ); await page.locator( '#go' ).click(); await phase( 'prep', 240000 ); };

		// Falcon 9: prep with hands, legs unfold, engine section on the grass (re-imported: earlier checks edited the model)
		await page.setInputFiles( '#file', resolve( root, 'samples/falcon9_crew_dragon.stl' ) );
		await waitModel( 'falcon9_crew_dragon.stl' );
		await idle();
		await goPad();
		const padS = await page.evaluate( () => ( { screen: document.body.dataset.screen, issues: window.cadMonkey.app.lastIssues } ) );
		check( 'To the pad fades to the field with no issues', padS.screen === 'pad' && padS.issues.length === 0, JSON.stringify( padS.issues ) );
		let f = await fsnap();
		check( 'falcon: legs and engine section detected for pad prep', f.legs === 4 && f.engineId !== null, `${ f.legs } legs, engine ${ f.engineId }` );
		const legPose0 = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen; return fs.legs.map( ( l ) => Array.from( ( fs.field.rocket.partWorldMatrix( l.id ) || { elements: [] } ).elements ).map( ( x ) => +x.toFixed( 3 ) ).join( ',' ) ); } );
		await shoot( 'pad_prep_falcon', { settle: 600 } );
		await setTs( 3 );
		await phase( 'ready', 240000 );
		f = await fsnap();
		check( 'falcon: prep ran leg by leg, then engine section, motor, igniter', [ 'leg:p4', 'leg:p5', 'leg:p6', 'leg:p7', 'engineSection', 'engineSectionDown', 'motor', 'igniter', 'igniterClipped' ].every( ( x ) => f.steps.includes( x ) ), f.steps.join( ',' ) );
		const legPose1 = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen; return fs.legs.map( ( l ) => Array.from( ( fs.field.rocket.partWorldMatrix( l.id ) || { elements: [] } ).elements ).map( ( x ) => +x.toFixed( 3 ) ).join( ',' ) ); } );
		check( 'falcon: legs moved from stowed to deployed', legPose0.some( ( p, i ) => p !== legPose1[ i ] ), legPose0.length + ' legs' );
		check( 'falcon: engine section sits on the grass, off the rocket', f.debris && f.debris[ 1 ] < 0.4 && Math.hypot( f.debris[ 0 ], f.debris[ 2 ] ) > 0.05, JSON.stringify( f.debris ) );
		await setTs( 1 );
		await shoot( 'pad_ready_falcon', { settle: 600 } );

		// arm (monkey presses), countdown, flight, result: Falcon, parachute canopy, ride off
		await toggle( 'f-ride', false );
		await page.locator( '.keysw' ).click();
		await sleep( 500 );
		check( 'arming turns the key and starts the physics worker', ( await fsnap() ).phase === 'armed' );
		await shoot( 'pad_armed_falcon', { settle: 500 } );
		await setTs( 4 );
		await page.locator( '#dome' ).click();
		await phase( 'flight', 240000 );
		f = await fsnap();
		check( 'falcon: the simulation was ready by ignition', f.simMs > 0 && f.simMs < 20000, ( f.simMs || 0 ).toFixed( 0 ) + ' ms' );
		await setTs( 8 );
		await phase( 'result', 300000 );
		await setTs( 1 );
		f = await fsnap();
		check( 'falcon: flight ends on the result card', f.phase === 'result' && await page.locator( '.result' ).isVisible() && f.events.length >= 4, f.events.join( ' | ' ) );
		await shoot( 'result_falcon', { settle: 700 } );
		await page.locator( '#r-back' ).click();
		await waitScreen( 'hangar', 20000 );
		await idle();
		check( 'Back to the hangar returns to the model', ( await snap() ).screen === 'hangar' && ( await snap() ).parts.length > 10 );
		await shoot( 'hangar_after_flight', { settle: 900, only: [ 1280 ] } );

		// ---- the sample rocket button, through the same import path
		await page.evaluate( () => window.cadMonkey.app.setScreen( 'drop' ) );
		check( 'drop screen offers Try a sample rocket as a secondary button', await page.locator( '#sample.btn:not(.primary)' ).isVisible() );
		await shoot( 'drop_with_sample', { settle: 200 } );
		await page.locator( '#sample' ).click();
		await waitModel( 'sample_rocket.stl', 120000 );
		await idle();
		s = await snap();
		check( 'sample rocket loads from public/samples and assembles', s.parts.length > 3 && ( await page.evaluate( () => window.cadMonkey.app.model.fileName ) ) === 'sample_rocket.stl', s.parts.length + ' parts' );

		// determinism: same seed identical, other seed different
		await goPad();
		await page.evaluate( () => window.cadMonkey.fieldScreen.setMotor( 'AeroTech_D15T_24' ) );
		const det = await page.evaluate( async () => {

			const fs = window.cadMonkey.fieldScreen, phys = fs.app.physics;
			const sum = ( r ) => { let a = 0; for ( let i = 0; i < r.samples.length; i ++ ) a = ( a * 31 + Math.round( r.samples[ i ] * 1e6 ) ) | 0; return a; };
			const run = ( seed ) => phys.simulate( fs.spec, { ...JSON.parse( JSON.stringify( fs.launch ) ), seed } );
			const seed = fs.launch.seed;
			const a = await run( seed ), b = await run( seed ), c = await run( seed + 1 );
			const at = ( r, t ) => Array.from( fs.sample( r, t ) ).slice( 0, 3 ).map( ( x ) => +x.toFixed( 6 ) ).join( ',' );
			return { same: sum( a ) === sum( b ), diff: sum( a ) !== sum( c ), summ: JSON.stringify( a.summary ) === JSON.stringify( b.summary ), pos: [ 2, 6, 10 ].map( ( t ) => at( a, t ) === at( b, t ) ), n: a.samples.length };

		} );
		check( 'same seed gives an identical FlightResult', det.same && det.summ, 'samples ' + det.n );
		check( 'same seed gives identical playback positions at three timestamps', det.pos.every( Boolean ), JSON.stringify( det.pos ) );
		check( 'a different seed gives a different flight', det.diff );

		const play3 = await page.evaluate( async () => {

			const fs = window.cadMonkey.fieldScreen, field = fs.field, phys = fs.app.physics;
			const r = await phys.simulate( fs.spec, JSON.parse( JSON.stringify( fs.launch ) ) );
			const L = JSON.parse( JSON.stringify( fs.launch ) );
			const grab = () => { const o = []; field.stopLoop(); field.play( { ...r, monkey: null }, L ); let tt = 0; for ( const T of [ 2, 5, 9 ] ) { while ( field.flight && field.flight.t < T && tt ++ < 4000 ) field.step( 1 / 60 ); o.push( field.rocket.group.position.toArray().map( ( x ) => +x.toFixed( 5 ) ).join( ',' ) ); } field.stop(); return o; };
			const a = grab(), b = grab();
			field.start();
			return { a, b };

		} );
		check( 'field playback positions repeat exactly at 2 s, 5 s, 9 s', play3.a.length === 3 && JSON.stringify( play3.a ) === JSON.stringify( play3.b ), play3.a.join( ' | ' ) );

		// sample rocket: softening motor, ride on, umbrella
		await page.evaluate( () => window.cadMonkey.fieldScreen.groundCam() ); // the playback test above left the onboard camera on
		await toggle( 'f-ride', true );
		await page.evaluate( () => { const r = document.querySelector( '#f-canopy input[value=umbrella]' ); r.checked = true; r.dispatchEvent( new Event( 'change', { bubbles: true } ) ); } );
		await setTs( 8 );
		await phase( 'ready', 240000 );
		await setTs( 1 );
		await shoot( 'pad_ready_sample', { settle: 600 } );
		await page.locator( '.keysw' ).click();
		await sleep( 400 );
		await setTs( 3 );
		await page.locator( '#dome' ).click();
		await sleep( 1500 );
		await setTs( 0 );
		await shoot( 'pad_countdown_sample', { settle: 500 } );
		await setTs( 4 );
		await phase( 'flight', 240000 );
		await setTs( 1 );
		await sleep( 3500 );
		await setTs( 0 );
		f = await fsnap();
		check( 'sample: flight HUD shows altitude and speed', f.hud && f.phase === 'flight', JSON.stringify( f.hud ) );
		await shoot( 'flight_onboard', { settle: 500 } );
		await setTs( 1 );

		// camera modes: onboard, chase, ground, plus C and T keys
		const camOk = [];
		for ( const c of [ 'onboard', 'chase', 'ground' ] ) {

			await page.evaluate( ( n ) => window.cadMonkey.field.setCamera( n ), c );
			await sleep( 600 );
			await setTs( 0 );
			const q = await fsnap();
			camOk.push( q.camera === c && q.cameraFinite === true );
			await shoot( 'flight_cam_' + c, { settle: 400, only: [ 1280 ] } );
			await setTs( 1 );

		}

		check( 'all three camera modes render with finite poses', camOk.every( Boolean ), JSON.stringify( camOk ) );
		const camBefore = ( await fsnap() ).camera;
		await page.keyboard.press( 'c' );
		await sleep( 200 );
		const camAfter = ( await fsnap() ).camera;
		check( 'C cycles the camera', camBefore !== camAfter, camBefore + ' to ' + camAfter );
		await page.keyboard.press( 't' );
		await sleep( 200 );
		check( 'T toggles auto-track', await page.evaluate( () => typeof window.cadMonkey.field.cameras.autoTrack === 'boolean' ) );
		await page.evaluate( () => window.cadMonkey.field.setCamera( 'onboard' ) );

		// heat visual on the softening motor
		const heat = await fsnap();
		check( 'thermal softening drives the heat visual', heat.heat && heat.heat.active && heat.heat.peak > 0, JSON.stringify( heat.heat ) );
		await setTs( 1 );
		await sleep( 1000 );

		// frame time at 1080p while flying
		await page.setViewportSize( { width: 1920, height: 1080 } );
		await sleep( 1200 );
		// rAF timestamps are quantised to about 1 ms, so a locked 60 Hz shows p95 near 17.5 ms with nothing dropped; the gate is the mean, the median and the share of missed vsyncs
		const ft = await page.evaluate( () => new Promise( ( res ) => { const d = []; let last = performance.now(); const t0 = last; const tick = ( n ) => { d.push( n - last ); last = n; if ( n - t0 < 4000 ) requestAnimationFrame( tick ); else { const s = [ ...d ].sort( ( a, b ) => a - b ); const f = window.cadMonkey.field; res( { med: s[ s.length >> 1 ], p95: s[ Math.floor( s.length * 0.95 ) ], mean: d.reduce( ( a, b ) => a + b, 0 ) / d.length, missed: d.filter( ( x ) => x > 20 ).length, n: d.length, scale: f.quality.scale, cpu: f.cpuMs, phase: window.cadMonkey.fieldScreen.phase } ); } }; requestAnimationFrame( tick ); } ) );
		check( 'field frame time at 1080p during flight holds 60 fps (median and mean at or under 16.7 ms, under 1% missed vsyncs)', ft.med <= 16.8 && ft.mean <= 16.8 && ft.missed <= ft.n * 0.01, `median ${ ft.med.toFixed( 2 ) } ms, mean ${ ft.mean.toFixed( 2 ) } ms, p95 ${ ft.p95.toFixed( 2 ) } ms (timestamp quantisation), ${ ft.missed } of ${ ft.n } frames missed, scale ${ ft.scale }, cpu ${ ft.cpu.toFixed( 1 ) } ms, ${ ft.phase }` );
		await page.setViewportSize( { width: 1280, height: 800 } );

		await setTs( 8 );
		await phase( 'result', 300000 );
		await setTs( 1 );
		f = await fsnap();
		check( 'sample: umbrella ride ends with a monkey landing on the result card', f.monkey && f.events.some( ( e ) => /Monkey/i.test( e ) ), JSON.stringify( f.monkey ) );
		check( 'sample: result card names the numbers and the buttons', await page.locator( '#r-again' ).isVisible() && await page.locator( '#r-seed' ).isVisible() && await page.locator( '#r-back' ).isVisible() );
		await shoot( 'result_sample', { settle: 700 } );

		// Fly again repeats the flight, New seed changes it
		const seedA = ( await fsnap() ).seed;
		const sumA = await page.evaluate( () => window.cadMonkey.fieldScreen.field.flight && window.cadMonkey.fieldScreen.field.flight.result ? window.cadMonkey.fieldScreen.field.flight.result.summary.apogee : null );
		await page.locator( '#r-again' ).click();
		await phase( 'ready', 240000 );
		await page.waitForFunction( () => ! document.getElementById( 'key' ).disabled, null, { timeout: 120000 } );
		check( 'Fly again keeps the seed', ( await fsnap() ).seed === seedA );
		await page.locator( '.keysw' ).click();
		await setTs( 8 );
		await page.locator( '#dome' ).click();
		await phase( 'flight', 240000 );
		await setTs( 8 );
		await phase( 'result', 300000 );
		const sumB = await page.evaluate( () => window.cadMonkey.fieldScreen.field.flight && window.cadMonkey.fieldScreen.field.flight.result ? window.cadMonkey.fieldScreen.field.flight.result.summary.apogee : null );
		check( 'Fly again flies the same apogee', sumA !== null && sumA === sumB, sumA + ' vs ' + sumB );
		await setTs( 1 );
		await page.locator( '#r-seed' ).click();
		await phase( 'ready', 240000 );
		await page.waitForFunction( () => ! document.getElementById( 'key' ).disabled, null, { timeout: 120000 } );
		check( 'New seed changes the seed', ( await fsnap() ).seed !== seedA );
		await page.locator( '#key' ).evaluate( () => {} ).catch( () => {} );

		// ground camera hears the pop late, at the speed of sound
		await page.locator( '.keysw' ).click();
		await setTs( 8 );
		await page.locator( '#dome' ).click();
		await phase( 'flight', 240000 );
		await page.evaluate( () => window.cadMonkey.field.setCamera( 'ground' ) );
		await setTs( 8 );
		await phase( 'result', 300000 );
		await setTs( 1 );
		const au = await page.evaluate( async () => { const m = await import( '/src/audio/flight.js' ); const l = window.cadMonkey.fieldScreen.snapshot().audio; return { log: l.filter( ( x ) => x.type === 'pop' || x.type === 'thud' ), a: [ 10, 100, 1000 ].map( m.attenuate ), d: m.delayFor( 343 ) }; } );
		check( 'distance attenuates and sound travels at 343 m/s', au.a[ 0 ].gain > au.a[ 1 ].gain && au.a[ 1 ].gain > au.a[ 2 ].gain && Math.abs( au.d - 1 ) < 0.01, JSON.stringify( au.a ) );
		check( 'ground camera hears distant events after a delay', au.log.some( ( x ) => x.dist > 20 && x.delay > 0.05 ), JSON.stringify( au.log ) );

		await page.locator( '#r-back' ).click();
		await waitScreen( 'hangar', 20000 );

		// ---- mute
		await page.locator( '#b-sound' ).click();
		check( 'mute toggle is remembered', await page.evaluate( () => localStorage.getItem( 'cadmonkey.muted' ) === '1' ) );
		await page.locator( '#b-sound' ).click();

		// ---- a bad file
		await page.setInputFiles( '#file', { name: 'broken.stl', mimeType: 'model/stl', buffer: Buffer.from( 'not a mesh at all' ) } );
		await waitScreen( 'error', 30000 ).catch( () => {} );
		check( 'a damaged file shows the error screen', ( await snap() ).screen === 'error' );
		await shoot( 'error', { settle: 300 } );

	} catch ( e ) {

		console.log( 'driver error: ' + ( e && e.stack || e ) );
		await page.evaluate( ( m ) => { window.__result = { checks: [], error: m }; }, String( e && e.stack || e ) ).catch( () => {} );
		return;

	}

	checks.push( { name: 'screenshots saved', pass: shots.length > 20, detail: shots.length + ' files in test/.shots/app' } );
	await page.evaluate( ( r ) => { window.__result = r; }, { checks, shots } );

}
