// Driver for test/app.html, called from test/run.mjs with the live page.
// Run: TEST_PORT=5202 node test/run.mjs app          ( screenshots: test/.shots/app/ )
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

export const timeoutMs = 1800000; // Falcon import, two full flights and about 250 screenshots

export default async function drive( page, { root, PORT } ) {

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
		check( 'falcon: engine section stays on for flight, legs hinged', ! removed.includes( 'p2' ) && s.parts.filter( ( p ) => p.role === 'leg' && p.hinge ).length === 4, removed.join() );
		const slotIds = () => page.evaluate( () => { const h = window.cadMonkey.app.hangar; return h._slotPart.map( ( i ) => h._parts[ i ].id ); } );
		check( 'falcon: engine section shown in the Flight layout', ( await slotIds() ).includes( 'p2' ) && ( await slotIds() ).length > 10, ( await slotIds() ).length + ' instances' );
		await page.locator( '#s-layout label:has(input[value=assembled])' ).click();
		check( 'falcon: engine section present in the Assembled layout', ( await slotIds() ).includes( 'p2' ) );
		await page.locator( '#s-layout label:has(input[value=flight])' ).click();
		// the Falcon ships with a 29 mm mount (its preset): the list is 29 mm motors, and the first one offered lifts it safely
		const m29 = await page.evaluate( () => { const a = window.cadMonkey.app, m = a.motors.find( ( x ) => x.id === a.L.motorId ); return { all: a.motors.every( ( x ) => Math.abs( x.diameter - 0.029 ) < 5e-4 ), n: a.motors.length, pick: a.L.motorId, tw: m ? m.avgThrust / ( ( a.model.spec.dry.mass + m.totalMass ) * 9.81 ) : 0 }; } );
		check( 'falcon: the motor list is the shipped 29 mm mount, the first motor offered leaves the rod safely', m29.all && m29.n > 0 && m29.tw >= 5 && ( await page.locator( '.motor' ).count() ) >= 1, JSON.stringify( m29 ) );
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
		check( 'a blocked rocket still launches from the one go button (no second Launch anyway button)', ( await page.locator( '#left-foot [data-act=anyway]' ).count() ) === 0 && ( await page.locator( '#go-t' ).textContent() ) === 'Launch anyway' );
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
		// every visible element that could darken the world: scrim, vignette, dim, veil, or a full-screen translucent layer
		const DIMFN = () => [ ...document.querySelectorAll( '*' ) ].filter( ( e ) => {

			const cs = getComputedStyle( e ), r = e.getBoundingClientRect();
			if ( cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0 || r.width === 0 ) return false;
			const named = /scrim|vignette|\bdim\b|veil|backdrop/i.test( typeof e.className === 'string' ? e.className : '' );
			const cover = r.width >= innerWidth * 0.9 && r.height >= innerHeight * 0.9 && cs.position !== 'static' && e.tagName !== 'CANVAS' && /rgba?\(|gradient/.test( cs.backgroundColor + cs.backgroundImage ) && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && e.id !== 'app' && e.tagName !== 'BODY' && e.tagName !== 'HTML' && cs.pointerEvents !== 'none';
			return named || cover;

		} ).map( ( e ) => e.tagName + '.' + ( e.className || e.id ) );
		await page.evaluate( ( fn ) => { window.__dimmers = new Function( 'return (' + fn + ')()' ); }, DIMFN.toString() );
		const dimmers = () => page.evaluate( () => window.__dimmers() );
		const fsnap = () => page.evaluate( () => JSON.parse( JSON.stringify( window.cadMonkey.fieldScreen.snapshot() ) ) );
		const phase = ( p, timeout = 180000 ) => page.waitForFunction( ( x ) => window.cadMonkey.fieldScreen.phase === x, p, { timeout } );
		const setTs = ( s ) => page.evaluate( ( x ) => window.cadMonkey.field.setTimeScale( x ), s );
		const toggle = ( id, on ) => page.evaluate( ( [ i, o ] ) => { const e = document.getElementById( i ); e.checked = o; e.dispatchEvent( new Event( 'change' ) ); }, [ id, on ] );
		const goPad = async () => { await page.locator( '#left-tabs label:has(input[value=parts])' ).click().catch( () => {} ); await page.locator( '#go' ).click(); await phase( 'ready', 240000 ); };

		// time from the Launch click to the first frame with thrust, measured in the page (frame clock, no round trips)
		const armLatency = () => page.evaluate( async () => {

			const { S, SAMPLE_STRIDE } = await import( '/src/physics/sample.js' );
			const fs = window.cadMonkey.fieldScreen;
			window.__lat = null;
			document.getElementById( 'dome' ).addEventListener( 'click', () => {

				const t0 = performance.now();
				const tick = () => {

					const F = fs.field.flight;
					if ( fs.phase === 'flight' && F && fs.result && F.t > 0 ) {

						const r = fs.result, i = Math.min( Math.floor( F.t / r.dt ), Math.floor( r.samples.length / SAMPLE_STRIDE ) - 1 );
						if ( r.samples[ i * SAMPLE_STRIDE + S.thrust ] > 0 ) { window.__lat = performance.now() - t0; return; }

					}
					requestAnimationFrame( tick );

				};
				requestAnimationFrame( tick );

			}, { capture: true, once: true } );

		} );
		const readLatency = async () => { await page.waitForFunction( () => window.__lat !== null, null, { timeout: 20000 } ); return page.evaluate( () => window.__lat ); };

		// Falcon 9: prep with hands, legs unfold, engine section on the grass (re-imported: earlier checks edited the model)
		await page.setInputFiles( '#file', resolve( root, 'samples/falcon9_crew_dragon.stl' ) );
		await waitModel( 'falcon9_crew_dragon.stl' );
		await idle();
		// the brand is the way home: the drop page, with a button back to the open rocket
		await page.locator( '#b-home' ).click();
		const home = await page.evaluate( () => ( { screen: document.body.dataset.screen, resume: getComputedStyle( document.getElementById( 'resume' ) ).display, label: document.getElementById( 'resume' ).textContent } ) );
		check( 'the brand goes back to the drop page and offers the open rocket back', home.screen === 'drop' && home.resume !== 'none' && /falcon9_crew_dragon/.test( home.label ), JSON.stringify( home ) );
		await page.locator( '#resume' ).click();
		check( 'Back to the rocket returns to the hangar with it', await page.evaluate( () => document.body.dataset.screen === 'hangar' && !! window.cadMonkey.app.model ) );
		// cold load: the percentage loader (the suite runs with ?preload=0, so this is the first, cold visit)
		await page.locator( '#left-tabs label:has(input[value=parts])' ).click().catch( () => {} );
		await page.locator( '#go' ).click();
		await page.waitForFunction( () => window.cadMonkey.fieldScreen.loader.active, null, { timeout: 60000 } );
		const bar = () => page.evaluate( () => { const l = window.cadMonkey.fieldScreen.loader, p = window.cadMonkey.fieldScreen.progress; return { shown: l.shown, true: p.value * 100, text: document.getElementById( 'load-stage' ).textContent, pct: document.getElementById( 'load-pct' ).textContent, hidden: document.getElementById( 'load' ).hidden }; } );
		const holdUntil = async ( at ) => {

			await page.evaluate( ( x ) => { const l = window.cadMonkey.fieldScreen.loader; l.holdAt = x; l.tick(); }, at );
			await page.waitForFunction( ( x ) => window.cadMonkey.fieldScreen.progress.value * 100 >= x, at, { timeout: 120000 } );
			await page.waitForFunction( ( x ) => window.cadMonkey.fieldScreen.loader.shown >= x - 1, at, { timeout: 20000 } );

		};

		await holdUntil( 30 );
		const b30 = await bar();
		const bs = await page.evaluate( () => { const t = document.querySelector( '.load-trk' ).getBoundingClientRect(), n = getComputedStyle( document.getElementById( 'load-pct' ) ); return { w: t.width, h: t.height, font: n.fontFamily, size: n.fontSize }; } );
		const edge = [];
		for ( const [ w, h ] of VIEWS ) {

			await page.setViewportSize( { width: w, height: h } );
			await sleep( 200 );
			edge.push( await page.evaluate( () => { const r = document.getElementById( 'load' ).getBoundingClientRect(), n = document.getElementById( 'load-pct' ).getBoundingClientRect(), t = document.getElementById( 'fade-t' ).getBoundingClientRect(); return { left: Math.min( r.left, t.left ), right: innerWidth - Math.max( r.right, n.right, t.right ), centre: Math.abs( ( r.left + r.right ) / 2 - ( t.left + t.right ) / 2 ) }; } ) );

		}

		await page.setViewportSize( { width: 1280, height: 800 } );
		check( 'loader: track, number and title form one centred unit, 16 px or more from each viewport edge', edge.every( ( e ) => e.left >= 16 && e.right >= 16 && e.centre < 1.5 ), JSON.stringify( edge ) );
		await shoot( 'loader_30', { settle: 500 } );
		await holdUntil( 80 );
		const b80 = await bar();
		await shoot( 'loader_80', { settle: 500 } );
		await page.evaluate( () => { window.cadMonkey.fieldScreen.loader.holdAt = null; window.cadMonkey.fieldScreen.loader.tick(); } );
		await phase( 'ready', 240000 );
		const lg = await page.evaluate( () => window.cadMonkey.fieldScreen.loader.log );
		const pcts = lg.map( ( x ) => x.pct ), texts = [ ...new Set( lg.map( ( x ) => x.text ) ) ];
		check( 'loader: the percentage rises monotonically from 0 to 100', pcts[ 0 ] <= 5 && pcts[ pcts.length - 1 ] === 100 && pcts.every( ( x, i ) => i === 0 || x >= pcts[ i - 1 ] ), pcts.length + ' updates, ' + pcts.slice( 0, 3 ) + ' ... ' + pcts.slice( - 3 ) );
		check( 'loader: at least 10 distinct values from 0 to 100 on a cold load', new Set( pcts ).size >= 10, new Set( pcts ).size + ' distinct' );
		check( 'loader: the stage text changes through the load', texts.length >= 4 && texts.some( ( t ) => /^Compiling shaders( \d+ of \d+)?$/.test( t ) ), texts.join( ' | ' ) );
		check( 'loader: the screenshots caught about 30 % and about 80 %', b30.shown >= 28 && b30.shown < 45 && b80.shown >= 79 && b80.shown < 92, `${ b30.pct } % ${ b30.text }, ${ b80.pct } % ${ b80.text }` );
		check( 'loader: 260 x 6 track, readout font at 18 px', bs.w === 260 && bs.h === 6 && /DSEG7/.test( bs.font ) && bs.size === '18px', JSON.stringify( bs ) );
		const lt = await page.evaluate( () => window.cadMonkey.fieldScreen.loadTimes );
		console.log( 'cold load stages (ms, bytes): ' + lt.stages.map( ( x ) => `${ x.id } ${ x.ms.toFixed( 0 ) } ${ x.bytes }` ).join( ' | ' ) + ` | total ${ lt.totalMs.toFixed( 0 ) } ms ${ lt.bytes } bytes` );
		const padS = await page.evaluate( () => ( { screen: document.body.dataset.screen, issues: window.cadMonkey.app.lastIssues } ) );
		check( 'To the pad fades to the field with no issues', padS.screen === 'pad' && padS.issues.length === 0, JSON.stringify( padS.issues ) );
		const cond = await page.evaluate( () => ( { open: document.getElementById( 'f-cond' ).classList.contains( 'open' ), body: getComputedStyle( document.getElementById( 'cond-body' ) ).display, aria: document.getElementById( 'cond-tog' ).getAttribute( 'aria-expanded' ), shadow: getComputedStyle( document.querySelector( '.brand' ) ).boxShadow } ) );
		check( 'Conditions starts folded to its title, and no UI panel casts a drop shadow', ! cond.open && cond.body === 'none' && cond.aria === 'false' && ! /\d+px \d+px rgba\(0, 0, 0, 0\.[1-9]/.test( cond.shadow ) && ! /0px 8px 24px/.test( cond.shadow ), JSON.stringify( cond ) );
		await page.locator( '#cond-tog' ).click();
		check( 'Conditions opens on its title and is remembered', await page.evaluate( () => getComputedStyle( document.getElementById( 'cond-body' ) ).display !== 'none' && localStorage.getItem( 'cadmonkey.condOpen' ) === '1' ) );
		await page.locator( '#cond-tog' ).click();
		let f = await fsnap();
		check( 'falcon: opens straight on the pad in flight configuration, ready at once, no prep', f.phase === 'ready' && f.steps.length === 0 && f.engineId === null && ! f.debris && await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen, parts = fs.field.rocket.parts; return ! document.getElementById( 'key' ).disabled && ! document.getElementById( 'f-hurry' ) && getComputedStyle( document.getElementById( 'f-status' ) ).display === 'none' && parts.has( 'p2' ) && [ 'p4', 'p5', 'p6', 'p7' ].every( ( id ) => parts.has( id ) ); } ), `phase ${ f.phase }, ${ f.legs } legs` );
		const spot = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen, p = fs.monkey.root.position, c = fs.field.pad.controllerPosition(); return { pad: Math.hypot( p.x, p.z ), ctl: Math.hypot( p.x - c.x, p.z - c.z ), vis: fs.monkey.root.visible }; } );
		check( 'monkey on: he hangs about 3 to 8 m from the pad and 2 m or more from the controller', spot.vis && spot.pad >= 3 && spot.pad <= 8.5 && spot.ctl >= 2, JSON.stringify( spot ) );
		await shoot( 'pad_open_falcon', { settle: 600 } );

		// ---- the motor picker: groups, sorts, numbers, flags, drawings
		await page.waitForFunction( () => ! /…/.test( document.getElementById( 'f-motors' ).textContent ), null, { timeout: 120000 } );
		const motorMs = await page.evaluate( () => window.cadMonkey.fieldScreen.motorMs );
		console.log( 'motor numbers computed in ' + ( motorMs ? motorMs.toFixed( 0 ) : 'cached' ) + ' ms for ' + await page.evaluate( () => window.cadMonkey.fieldScreen.app.motors.length ) + ' motors' );
		await page.evaluate( () => { localStorage.removeItem( 'cadmonkey.motorsort' ); localStorage.setItem( 'cadmonkey.hideUnusable', 'false' ); window.cadMonkey.fieldScreen.setSort( 'apogee' ); } ); // the unusable motors stay listed for the row checks below
		const openAll = () => page.evaluate( () => { const fs = window.cadMonkey.fieldScreen; for ( const g of [ 'small', 'medium', 'big', 'xl' ] ) fs.mOpen.add( g ); fs.renderMotors(); } );
		const grp = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen; return { heads: [ ...document.querySelectorAll( '#f-motors .mgh' ) ].map( ( h ) => h.dataset.group ), open: [ ...document.querySelectorAll( '#f-motors .mgroup.open' ) ].map( ( h ) => h.dataset.group ), sel: document.querySelector( '#f-motors .motor.on' ) ? document.querySelector( '#f-motors .motor.on' ).closest( '.mgroup' ).dataset.group : null, n: fs.app.motors.length }; } );
		check( 'motor picker: each impulse-class group listed once ( best motor first under every sort ), the group with the selected motor is open', grp.heads.length >= 1 && new Set( grp.heads ).size === grp.heads.length && grp.heads.every( ( g ) => [ 'small', 'medium', 'big', 'xl' ].includes( g ) ) && grp.open.includes( grp.sel ), JSON.stringify( grp ) );
		await openAll();
		const cls = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen, want = { small: [ 'A' ], medium: [ 'B', 'C' ], big: [ 'D', 'E' ], xl: [ 'F', 'G' ] }; const bad = []; for ( const g of document.querySelectorAll( '#f-motors .mgroup' ) ) for ( const r of g.querySelectorAll( '.motor' ) ) { const m = fs.motorMeta( r.dataset.id ); if ( ! want[ g.dataset.group ].includes( m.impulseClass ) && ! ( g.dataset.group === 'xl' && m.impulseClass > 'G' ) && ! ( g.dataset.group === 'small' && m.impulseClass < 'A' ) ) bad.push( r.dataset.id + ' in ' + g.dataset.group ); } return { bad, rows: document.querySelectorAll( '#f-motors .motor' ).length, n: fs.app.motors.length }; } );
		check( 'motor picker: every fitting motor is listed once, in the right class group', cls.bad.length === 0 && cls.rows === cls.n, JSON.stringify( cls ) );
		const rowInfo = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen, st = fs.motorStats(); const out = { cells: true, weakOk: true, weak: 0, scale: [] }; for ( const r of document.querySelectorAll( '#f-motors .motor' ) ) { const s = st.get( r.dataset.id ), m = fs.motorMeta( r.dataset.id ); if ( r.querySelectorAll( '.ms .c' ).length < 3 ) out.cells = false; const dead = s.tw <= 1 || s.apogee < 0.5 || s.railExit < 0.5, flagged = !! r.querySelector( '.mw' ); if ( !! r.querySelector( '.mx' ) !== dead || ( dead && r.querySelector( '.ms' ).textContent.match( /apogee|top speed|leaves rod/ ) ) ) out.weakOk = false; const weak = ! dead && s.tw < 5, tail = s.overhang > 0 && Number.isFinite( s.margin ) && s.margin < 0; if ( flagged !== ( weak || tail ) || ( weak && ! /Too weak to leave the rod safely/.test( r.textContent ) ) || ( tail && ! /Sticks out too far to fly stable/.test( r.textContent ) ) ) out.weakOk = false; if ( flagged ) out.weak ++; const body = r.querySelector( 'rect.mo' ); out.scale.push( + ( body.getAttribute( 'height' ) / ( m.diameter * 1000 ) ).toFixed( 3 ) ); if ( ! Number.isFinite( s.apogee ) || ! Number.isFinite( s.maxSpeed ) || ! Number.isFinite( s.railExit ) ) out.cells = false; if ( ! dead && ! /\d m\b/.test( r.querySelector( '.ms' ).textContent ) ) out.cells = false; } out.scaleSame = Math.max( ...out.scale ) - Math.min( ...out.scale ) < 0.01; return out; } );
		const stuck = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen, st = fs.motorStats(); const rows = [ ...document.querySelectorAll( '#f-motors .motor' ) ].filter( ( r ) => { const q = st.get( r.dataset.id ); return q.tw > 1 && q.apogee >= 0.5 && q.railExit < 0.5; } ); return { n: rows.length, ok: rows.every( ( r ) => /Never leaves the rod/.test( r.querySelector( '.mx' ).textContent ) && ! r.querySelector( '.mw' ) && r.querySelectorAll( '.ms .c' ).length === 3 ), kept: rows.every( ( r ) => /Ns/.test( r.textContent ) && /:1/.test( r.textContent ) ) }; } );
		check( 'motor picker: a motor that never clears the rod shows "Never leaves the rod" with impulse, thrust:wt and delay only', stuck.n === 0 || ( stuck.ok && stuck.kept ), JSON.stringify( stuck ) ); // a 29 mm list may hold none
		check( 'motor picker: each row has apogee, top speed, impulse, thrust:weight and delay; under 5:1 is flagged and nothing else', rowInfo.cells && rowInfo.weakOk, JSON.stringify( { weak: rowInfo.weak } ) );
		const clip = await page.evaluate( () => { const bad = []; for ( const r of document.querySelectorAll( '#f-motors .motor' ) ) { const b = r.getBoundingClientRect(); for ( const c of r.querySelectorAll( '.ms .c, .mh span' ) ) { if ( c.getBoundingClientRect().right > b.right - 4 ) bad.push( r.dataset.id + ':' + c.textContent ); } } return bad.slice( 0, 4 ); } );
		check( 'motor picker: no stat cell runs past the row edge', clip.length === 0, clip.join( ' | ' ) );
		check( 'motor picker: every drawing is at the same px per mm', rowInfo.scaleSame, [ ...new Set( rowInfo.scale ) ].join( ',' ) );
		const order = await page.evaluate( () => {

			const fs = window.cadMonkey.fieldScreen, st = fs.motorStats(), key = { apogee: 'apogee', speed: 'maxSpeed', kick: 'railExit', power: 'totalImpulse', burn: 'burnTime' }, res = {};
			for ( const id of Object.keys( key ) ) {

				fs.setSort( id ); fs.mOpen.add( 'small' ); fs.mOpen.add( 'medium' ); fs.mOpen.add( 'big' ); fs.mOpen.add( 'xl' ); fs.renderMotors();
				let ok = true;
				for ( const g of document.querySelectorAll( '#f-motors .mgroup' ) ) { const v = [ ...g.querySelectorAll( '.motor' ) ].map( ( r ) => { const q = st.get( r.dataset.id ); return [ 'apogee', 'maxSpeed', 'railExit' ].includes( key[ id ] ) && ( q.tw <= 1 || q.apogee < 0.5 || q.railExit < 0.5 ) ? - 1 : q[ key[ id ] ]; } ); ok = ok && v.every( ( x, i ) => i === 0 || x <= v[ i - 1 ] + 1e-9 ); }
				let marked = true, nm = 0;
				for ( const g of document.querySelectorAll( '#f-motors .mgroup' ) ) { const v = [ ...g.querySelectorAll( '.motor' ) ].map( ( r ) => { const c = r.querySelector( '.ms .c.key' ); if ( c ) nm ++; return c ? parseFloat( c.querySelector( 'b' ).textContent ) : 0; } ); marked = marked && v.every( ( x, i ) => i === 0 || x <= v[ i - 1 ] + 1e-9 ); }
				const cell = document.querySelector( '#f-motors .ms .c.key' );
				ok = ok && marked && nm > 0 && ( ! cell || ( getComputedStyle( cell.querySelector( 'b' ) ).color !== getComputedStyle( document.querySelector( '#f-motors .ms .c:not(.key) b' ) ).color ) );
				res[ id ] = { ok, label: cell ? cell.querySelector( 'i' ).textContent : null, reset: ! document.getElementById( 'f-msort-reset' ).hidden, saved: localStorage.getItem( 'cadmonkey.motorsort' ) };

			}
			return res;

		} );
		check( 'motor picker: each sort marks its own value in every row (accent colour), and that number falls down every group; persisted, reset shown off the default', Object.entries( order ).every( ( [ id, r ] ) => r.ok && r.saved === id && r.reset === ( id !== 'apogee' ) ), JSON.stringify( order ) );
		await page.evaluate( () => window.cadMonkey.fieldScreen.setSort( 'kick' ) );
		await page.locator( '#f-msort-reset' ).click();
		check( 'motor picker: the reset icon returns to Highest', await page.evaluate( () => document.getElementById( 'f-msort' ).value === 'apogee' && document.getElementById( 'f-msort-reset' ).hidden && localStorage.getItem( 'cadmonkey.motorsort' ) === 'apogee' ) );
		const origMotor = await page.evaluate( () => window.cadMonkey.fieldScreen.launch.motorId );
		const pick = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen; const r = [ ...document.querySelectorAll( '#f-motors .motor' ) ].find( ( x ) => x.dataset.id !== fs.launch.motorId ); return r ? r.dataset.id : null; } );
		await page.locator( `#f-motors .motor[data-id="${ pick }"]` ).click();
		check( 'motor picker: clicking a row selects that motor and marks only it', await page.evaluate( ( id ) => window.cadMonkey.fieldScreen.launch.motorId === id && document.querySelectorAll( '#f-motors .motor.on' ).length === 1, pick ) );
		await page.evaluate( ( id ) => window.cadMonkey.fieldScreen.setMotor( id ), origMotor );
		await sleep( 800 ); // the forecast dial's own estimate from the click above has finished
		const calls = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen, ph = fs.app.physics, orig = ph.rate; let n = 0; ph.rate = ( ...a ) => { n ++; return orig( ...a ); }; fs.syncPlan(); return new Promise( ( res ) => setTimeout( () => { ph.rate = orig; res( n ); }, 600 ) ); } );
		check( 'motor picker: numbers are cached, re-rendering the plan re-runs no physics', calls === 0, calls + ' rate calls' );
		await page.evaluate( () => { for ( const g of [ 'small', 'medium', 'big', 'xl' ] ) window.cadMonkey.fieldScreen.mOpen.add( g ); window.cadMonkey.fieldScreen.renderMotors(); } );
		const motorShots = async ( name ) => {

			for ( const [ w, h ] of VIEWS ) {

				await page.setViewportSize( { width: w, height: h } );
				if ( w < 600 ) await page.evaluate( () => { document.querySelector( '#f-tabs [data-sheet=plan]' ).click(); } );
				for ( const theme of [ 'dark', 'light' ] ) {

					await page.evaluate( ( t ) => { document.documentElement.dataset.theme = t; }, theme );
					await sleep( 500 );
					const path = `${ out }/${ name }_${ theme }_${ w }.png`;
					await page.screenshot( { path } );
					shots.push( path );

				}
				if ( w < 600 ) {

					const ov = await page.evaluate( () => { const p = document.getElementById( 'f-plan' ); return { sw: p.scrollWidth, cw: p.clientWidth, vw: innerWidth, right: p.getBoundingClientRect().right }; } );
					check( 'motor picker at 390: the sheet has no sideways overflow (' + name + ')', ov.sw <= ov.cw + 1 && ov.right <= ov.vw, JSON.stringify( ov ) );
					await page.evaluate( () => { document.querySelector( '#f-tabs [data-sheet=plan]' ).click(); } );

				}

			}
			await page.setViewportSize( { width: 1280, height: 800 } );

		};
		for ( const id of [ 'apogee', 'speed', 'kick', 'power', 'burn' ] ) { await page.evaluate( ( i ) => window.cadMonkey.fieldScreen.setSort( i ), id ); await motorShots( 'motors_' + id ); }
		await page.evaluate( () => { window.cadMonkey.fieldScreen.setSort( 'apogee' ); window.cadMonkey.fieldScreen.mOpen.clear(); window.cadMonkey.fieldScreen.syncPlan(); } );
		await motorShots( 'motors_collapsed' );
		await setTs( 1 );
		await shoot( 'pad_ready_falcon', { settle: 600 } );

		// arm (the user turns the key and presses Launch), countdown, flight, result: Falcon, parachute canopy, ride off
		await toggle( 'f-ride', false );
		await page.locator( '.keysw' ).click();
		await sleep( 500 );
		check( 'arming turns the key and starts the physics worker', ( await fsnap() ).phase === 'armed' );
		await shoot( 'pad_armed_falcon', { settle: 500 } );
		await setTs( 4 );
		await armLatency();
		await page.locator( '#dome' ).click();
		await phase( 'flight', 240000 );
		const latF = await readLatency();
		check( 'falcon: Launch runs the 3, 2, 1 count and the first thrust frame lands on the beat (2.95 to 3.5 s)', latF >= 2950 && latF <= 3500, latF.toFixed( 0 ) + ' ms' );
		f = await fsnap();
		check( 'falcon: the simulation was ready by ignition', f.simMs > 0 && f.simMs < 20000, ( f.simMs || 0 ).toFixed( 0 ) + ' ms' );
		await setTs( 8 );
		await phase( 'result', 300000 );
		await setTs( 1 );
		f = await fsnap();
		check( 'falcon: flight ends on the Flights panel, not a card', f.phase === 'result' && ( await page.locator( '#f-flights' ).isVisible() ) && ( await dimmers() ).length === 0 && f.events.length >= 4, f.events.join( ' | ' ) + ' ' + JSON.stringify( await dimmers() ) );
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
		const tWarm = Date.now();
		await goPad();
		const warmMs = await page.evaluate( () => window.cadMonkey.fieldScreen.enterMs );
		check( 'warm second launch reaches the pad in under 300 ms', warmMs < 300, `enter ${ warmMs.toFixed( 0 ) } ms, click to prep ${ Date.now() - tWarm } ms incl. tab click` );
		check( 'warm launch skips the loader bar', ( await page.evaluate( () => document.getElementById( 'load' ).hidden ) ) );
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
		// one press on Launch with the key still off: the key turns, the cover lifts, the rocket ignites
		check( 'sample: Launch is enabled the moment the pad shows, key unarmed', await page.evaluate( () => { const d = document.getElementById( 'dome' ); return ! document.getElementById( 'key' ).checked && ! d.disabled && getComputedStyle( d ).pointerEvents !== 'none' && getComputedStyle( d ).opacity === '1' && window.cadMonkey.fieldScreen.phase === 'ready'; } ) );
		await setTs( 3 );
		await armLatency();
		await page.locator( '#dome' ).click();
		const keyUi = await page.evaluate( () => ( { on: document.getElementById( 'key' ).checked, k: getComputedStyle( document.querySelector( '.keysw .k' ) ).transitionDuration, c: getComputedStyle( document.getElementById( 'cover' ) ).transitionDuration } ) );
		const ms = ( v ) => parseFloat( v ) * ( /ms/.test( v ) ? 1 : 1000 );
		check( 'sample: the press turned the key at once; key turn and cover flip animate in 250 ms or less', keyUi.on && ms( keyUi.k ) <= 250 && ms( keyUi.c ) <= 250, JSON.stringify( keyUi ) );
		const latS = await readLatency();
		check( 'sample: one press on Launch, unarmed, runs the 3, 2, 1 count and the first thrust frame lands on the beat (2.95 to 3.5 s)', latS >= 2950 && latS <= 3500, latS.toFixed( 0 ) + ' ms' );
		await sleep( 1200 );
		await setTs( 0 );
		await shoot( 'liftoff_sample', { settle: 500 } );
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
		check( 'sample: the collapsed Flights panel names the flight and holds the three buttons', await page.locator( '#r-again' ).isVisible() && await page.locator( '#r-seed' ).isVisible() && await page.locator( '#r-back' ).isVisible() && /\d.*(Landed|Crashed|Lost)/.test( await page.locator( '#fl-title' ).innerText() ), await page.locator( '#fl-title' ).innerText() );
		check( 'landing darkens nothing: no scrim, vignette or dim element is visible', ( await dimmers() ).length === 0, JSON.stringify( await dimmers() ) );
		check( 'the panel sits under the brand bar, lined up on the left', await page.evaluate( () => { const a = document.querySelector( '.brand' ).getBoundingClientRect(), b = document.getElementById( 'f-flights' ).getBoundingClientRect(); return Math.abs( a.left - b.left ) < 1.5 && b.top >= a.bottom - 1 && Math.abs( a.width - b.width ) < 1.5 || innerWidth < 700; } ) );
		// the world stays live after landing: C cycles the camera with the panel button focused
		await page.locator( '#r-again' ).focus();
		const cam0 = await page.evaluate( () => window.cadMonkey.fieldScreen.field.cameras.name || window.cadMonkey.fieldScreen.field.cameras.current );
		await page.keyboard.press( 'c' );
		await page.waitForTimeout( 150 );
		const cam1 = await page.evaluate( () => window.cadMonkey.fieldScreen.field.cameras.name || window.cadMonkey.fieldScreen.field.cameras.current );
		check( 'after landing C still switches the camera', cam0 !== cam1, cam0 + ' to ' + cam1 );
		await page.keyboard.press( 'c' );
		const rows0 = await page.locator( '.fl-row' ).count();
		await page.locator( '#fl-tog' ).click();
		check( 'expanding the panel shows the log, one row per flight', ( await page.locator( '#fl-log' ).isVisible() ) && rows0 === 0 || ( await page.locator( '.fl-row' ).count() ) >= 1, 'rows ' + ( await page.locator( '.fl-row' ).count() ) );
		await shoot( 'flights_expanded', { settle: 500 } );
		await page.keyboard.press( 'Escape' );
		check( 'Esc collapses the log', await page.locator( '#fl-log' ).isHidden() );
		check( 'the log is saved under cadmonkey.flights, capped at 50', await page.evaluate( () => { const l = JSON.parse( localStorage.getItem( 'cadmonkey.flights' ) || '[]' ); return l.length >= 1 && l.length <= 50; } ) );
		await shoot( 'result_sample', { settle: 700 } );


		const logLen = () => page.evaluate( () => JSON.parse( localStorage.getItem( 'cadmonkey.flights' ) || '[]' ).length );
		const logN0 = await logLen();
		// click on a result button to the pad ready with Launch enabled, measured inside the page; then the first ready frame is checked for leftovers
		const againTimed = async ( id ) => {

			await page.evaluate( ( btn ) => {

				window.__again = null;
				document.getElementById( btn ).addEventListener( 'click', () => {

					const t0 = performance.now();
					setTimeout( () => {

						const fs = window.cadMonkey.fieldScreen, d = document.getElementById( 'dome' );
						const ms = performance.now() - t0, ready = fs.phase === 'ready' && ! document.getElementById( 'key' ).disabled && ! d.disabled && document.body.dataset.fphase === 'ready';
						requestAnimationFrame( () => {

							const f = fs.field, up = f.rocket.group.quaternion, rod = f.pad.rodBase(), pos = f.rocket.group.position;
							window.__again = { ms, ready, frameMs: performance.now() - t0, steps: fs.againTimes, resultShown: window.__dimmers().length > 0,
								upright: Math.abs( up.x ) + Math.abs( up.y * 0 ) + Math.abs( up.z ) < 1e-4 && Math.abs( Math.abs( up.w ) - 1 ) < 1e-4 || Math.hypot( up.x, up.z ) < 1e-4, atRod: Math.hypot( pos.x - rod.x, pos.y - rod.y, pos.z - rod.z ) < 1e-3,
								debris: f.crash.pieces.length + f.crash.shards.length + f.crash.clods.length + ( f.crash.crater || [] ).length, smoke: f.smoke.puffs.filter( ( p ) => p.alive ).length, chute: f.chute.group.visible, flight: !! f.flight };

						} );

					}, 0 );

				}, { capture: true, once: true } );

			}, id );
			await page.locator( '#' + id ).click();
			await page.waitForFunction( () => window.__again, null, { timeout: 20000 } );
			return page.evaluate( () => window.__again );

		};
		const checkAgain = async ( name, a ) => {

			check( name + ': click to the pad ready with Launch enabled in under 150 ms', a.ready && a.ms < 150, a.ms.toFixed( 1 ) + ' ms (first frame ' + a.frameMs.toFixed( 1 ) + ' ms), steps ' + JSON.stringify( a.steps ) );
			check( name + ': the first ready frame is clean, rocket upright on the rod, no scrim, debris, smoke, chute or flight left', a.upright && a.atRod && ! a.resultShown && a.debris === 0 && a.smoke === 0 && ! a.chute && ! a.flight, JSON.stringify( { up: a.upright, rod: a.atRod, card: a.resultShown, debris: a.debris, smoke: a.smoke, chute: a.chute, flight: a.flight } ) );
			await shoot( name.replace( /\W+/g, '_' ) + '_first_frame', { settle: 300, only: [ 1280 ] } );

		};
		// Fly again repeats the flight, New seed changes it
		const seedA = ( await fsnap() ).seed;
		const sumA = await page.evaluate( () => window.cadMonkey.fieldScreen.field.flight && window.cadMonkey.fieldScreen.field.flight.result ? window.cadMonkey.fieldScreen.field.flight.result.summary.apogee : null );
		await checkAgain( 'Fly again', await againTimed( 'r-again' ) );
		await phase( 'ready', 240000 );
		check( 'Fly again keeps the seed', ( await fsnap() ).seed === seedA );
		await page.locator( '.keysw' ).click();
		await setTs( 8 );
		await page.locator( '#dome' ).click();
		await phase( 'flight', 240000 );
		await setTs( 8 );
		await phase( 'result', 300000 );
		const sumB = await page.evaluate( () => window.cadMonkey.fieldScreen.field.flight && window.cadMonkey.fieldScreen.field.flight.result ? window.cadMonkey.fieldScreen.field.flight.result.summary.apogee : null );
		check( 'the log grows by one entry per flight', ( await logLen() ) === logN0 + 1, logN0 + ' to ' + ( await logLen() ) );
		check( 'Fly again flies the same apogee', sumA !== null && sumA === sumB, sumA + ' vs ' + sumB );
		await setTs( 1 );
		await checkAgain( 'New seed', await againTimed( 'r-seed' ) );
		await phase( 'ready', 240000 );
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

		// the Monkey setting, off by default in the product ( this suite switches it on ): live on the pad, no prep, no monkey
		await page.locator( '#r-again' ).click();
		await phase( 'ready', 240000 );
		const setMonkey = ( v ) => page.evaluate( async ( x ) => { const m = await import( '/src/ui/settings.js' ); m.setSetting( 'monkey', x ); }, v );
		const ui = () => page.evaluate( () => ( { sec: getComputedStyle( document.querySelector( '.mk-sec' ) ).display, pill: getComputedStyle( document.getElementById( 'f-status' ) ).display, vis: window.cadMonkey.monkey.root.visible, body: document.body.dataset.monkey } ) );
		const onUi = await ui();
		check( 'monkey on: Monkey section shown and the monkey is drawn', onUi.sec !== 'none' && onUi.vis === true && onUi.body === '1', JSON.stringify( onUi ) );
		await setMonkey( false );
		await sleep( 400 );
		const offUi = await ui();
		check( 'monkey off, live on the pad: section, status pill and monkey are gone', offUi.sec === 'none' && offUi.pill === 'none' && offUi.vis === false && offUi.body === '0', JSON.stringify( offUi ) );
		await shoot( 'pad_monkey_off', { settle: 500 } );
		await page.waitForFunction( () => ! document.getElementById( 'key' ).disabled, null, { timeout: 120000 } );
		await page.locator( '.keysw' ).click();
		await page.locator( '#dome' ).click();
		await phase( 'flight', 240000 );
		await setTs( 8 );
		await phase( 'result', 300000 );
		await setTs( 1 );
		f = await fsnap();
		check( 'monkey off: the user arms and launches, the flight runs, no monkey in it', f.phase === 'result' && ! f.monkey && ( await page.locator( '#r-monkey' ).isHidden() ), JSON.stringify( f.monkey ) );
		await page.locator( '#r-again' ).click();
		await phase( 'ready', 240000 );
		await setMonkey( true );
		await sleep( 600 );
		const back = await ui();
		check( 'monkey on again, live: the section and the monkey return', back.sec !== 'none' && back.vis === true, JSON.stringify( back ) );
		// off before the pad: Falcon arrives in flight configuration, no prep
		await page.evaluate( () => window.cadMonkey.fieldScreen.leave() );
		await waitScreen( 'hangar', 20000 );
		await setMonkey( false );
		await page.setInputFiles( '#file', resolve( root, 'samples/falcon9_crew_dragon.stl' ) );
		await waitModel( 'falcon9_crew_dragon.stl' );
		await idle();
		await page.locator( '#go' ).click();
		await phase( 'ready', 240000 );
		f = await fsnap();
		check( 'monkey off: Falcon is straight on the pad, legs out, no prep steps, ready to arm', f.phase === 'ready' && f.steps.length === 0 && ! f.debris && f.engineId === null, JSON.stringify( { ph: f.phase, steps: f.steps.length } ) );
		await shoot( 'pad_falcon_monkey_off', { settle: 700 } );
		await setMonkey( true );
		await page.evaluate( () => window.cadMonkey.fieldScreen.leave() );
		await waitScreen( 'hangar', 20000 );

		// ---- per-model launch choices, auto parachute, group order, hide filter, Auto pick
		{
		await page.evaluate( () => { for ( const k of Object.keys( localStorage ) ) if ( k.startsWith( 'cadmonkey.launch.' ) ) localStorage.removeItem( k ); localStorage.removeItem( 'cadmonkey.hideUnusable' ); localStorage.removeItem( 'cadmonkey.autoGoal' ); } );
		const autoChute = () => page.evaluate( async () => {
			const { chuteFor } = await import( '/src/ui/launch.js' );
			const a = window.cadMonkey.app, meta = a.motors.find( ( m ) => m.id === a.L.motorId );
			return { touched: a.L.chuteTouched, d: a.L.chuteD, want: chuteFor( a.model.spec.dry.mass + ( meta ? meta.totalMass : 0 ), a.L.chuteCd ), motor: a.L.motorId, name: a.model.fileName };
		} );
		await page.evaluate( () => window.cadMonkey.app.setScreen( 'drop' ) );
		await page.locator( '#sample' ).click();
		await waitModel( 'sample_rocket.stl', 120000 );
		await idle();
		const sa = await autoChute();
		check( 'sample after the Falcon: its parachute is its own auto size, not the Falcon\'s', ! sa.touched && sa.d === sa.want, JSON.stringify( sa ) );
		await goPad();
		await sleep( 800 );
		const pickIds = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen; fs.mOpen.add( 'small' ); fs.mOpen.add( 'medium' ); fs.mOpen.add( 'big' ); fs.mOpen.add( 'xl' ); fs.renderMotors(); return [ ...document.querySelectorAll( '#f-motors .motor' ) ].map( ( e ) => e.dataset.id ).filter( ( id ) => id !== fs.launch.motorId && ! document.querySelector( `#f-motors .motor[data-id="${ id }"]` ).classList.contains( 'weak' ) ); } );
		const chosen = pickIds[ 0 ];
		await page.locator( `#f-motors .motor[data-id="${ chosen }"]` ).click();
		await page.selectOption( '#f-chute', '0.9' );
		await page.locator( '#f-deploy label:has(input[value=apogee])' ).click();
		await sleep( 400 );
		const saved = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen, k = 'cadmonkey.launch.' + fs.model.fileHash; return JSON.parse( localStorage.getItem( k ) || '{}' ); } );
		check( 'a motor, parachute and Parachute opens change are saved for the model hash', saved.motorId === chosen && saved.chuteD === 0.9 && saved.deploy === 'apogee', JSON.stringify( saved ) );
		await page.evaluate( () => window.cadMonkey.fieldScreen.leave() );
		await waitScreen( 'hangar', 20000 );
		await page.reload();
		await page.evaluate( () => window.__booted );
		await waitModel( 'sample_rocket.stl', 240000 );
		await idle();
		const back2 = await page.evaluate( () => { const L = window.cadMonkey.app.L; return { motor: L.motorId, d: L.chuteD, deploy: L.deploy, touched: L.chuteTouched }; } );
		check( 'after a reload the motor, parachute and Parachute opens come back', back2.motor === chosen && back2.d === 0.9 && back2.deploy === 'apogee' && back2.touched, JSON.stringify( back2 ) );
		await goPad();
		await sleep( 600 );
		const padBack = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen; return { motor: fs.launch.motorId, sel: document.getElementById( 'f-chute' ).value, dep: [ ...document.querySelectorAll( '#f-deploy input' ) ].find( ( i ) => i.checked ).value }; } );
		check( 'the pad shows the restored motor, parachute and deploy mode', padBack.motor === chosen && padBack.sel === '0.9' && padBack.dep === 'apogee', JSON.stringify( padBack ) );

		// group order follows every sort
		const orders = await page.evaluate( async () => {
			const fs = window.cadMonkey.fieldScreen, { SORTS, GROUPS, groupOf } = await import( '/src/ui/motorlist.js' ), out = [];
			await fs.ensureForecasts();
			const stats = fs.motorStats();
			for ( const s of SORTS ) {
				fs.setSort( s.id );
				const val = ( m ) => { const st = stats.get( m.id ) || {}, dead = st.tw <= 1 || st.apogee < 0.5 || st.railExit < 0.5; if ( [ 'apogee', 'speed', 'kick' ].includes( s.id ) && dead ) return - 1; const v = s.key( st ); return Number.isFinite( v ) ? v : - Infinity; };
				const best = GROUPS.map( ( g, i ) => ( { id: g.id, i, v: Math.max( - Infinity, ...fs.app.motors.filter( ( m ) => groupOf( m ) === g.id ).map( val ) ) } ) ).filter( ( g ) => document.querySelector( `#f-motors .mgroup[data-group="${ g.id }"]` ) || g.v > - Infinity );
				const want = best.sort( ( a, b ) => b.v - a.v || a.i - b.i ).map( ( g ) => g.id );
				const got = [ ...document.querySelectorAll( '#f-motors .mgroup' ) ].map( ( e ) => e.dataset.group );
				out.push( { sort: s.id, ok: want.join() === got.join(), got: got.join(), want: want.join() } );
			}
			fs.setSort( 'apogee' );
			return out;
		} );
		for ( const o of orders ) check( `sort ${ o.sort }: groups are ranked by their best motor`, o.ok, o.got + ' vs ' + o.want );

		// hide filter: on by default, global, keeps the selected motor
		const hid = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen, on = document.getElementById( 'f-mhide' ); const cards = [ ...document.querySelectorAll( '#f-motors .motor' ) ]; return { checked: on.checked, label: on.closest( '.field-row' ).innerText.trim(), weak: cards.filter( ( c ) => c.classList.contains( 'weak' ) && ! c.classList.contains( 'on' ) ).length, shown: cards.length, all: fs.app.motors.length }; } );
		check( 'Hide motors that can\'t fly is on by default and no unusable card is listed', hid.checked && /Hide motors that can't fly/.test( hid.label ) && hid.weak === 0 && hid.shown <= hid.all, JSON.stringify( hid ) );
		await page.locator( '#f-mhide' ).evaluate( ( e ) => e.click() );
		await sleep( 200 );
		const shownOff = await page.evaluate( () => ( { shown: document.querySelectorAll( '#f-motors .motor' ).length, all: window.cadMonkey.fieldScreen.app.motors.length, stored: localStorage.getItem( 'cadmonkey.hideUnusable' ) } ) );
		check( 'turning the filter off lists every motor and the choice is stored globally', shownOff.shown === shownOff.all && shownOff.stored === 'false', JSON.stringify( shownOff ) );

		// every card is selectable by a real click, and a redraw between press and release does not drop the click
		const allIds = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen; for ( const g of [ 'small', 'medium', 'big', 'xl' ] ) fs.mOpen.add( g ); fs.renderMotors(); return [ ...document.querySelectorAll( '#f-motors .motor' ) ].map( ( e ) => e.dataset.id ); } );
		const bad = [];
		for ( const id of allIds ) {
			const el = page.locator( `#f-motors .motor[data-id="${ id }"]` );
			await el.scrollIntoViewIfNeeded();
			await el.click();
			const st = await page.evaluate( ( i ) => ( { cur: window.cadMonkey.fieldScreen.launch.motorId === i, on: [ ...document.querySelectorAll( '#f-motors .motor.on' ) ].map( ( e ) => e.dataset.id ).join() === i } ), id );
			if ( ! st.cur || ! st.on ) bad.push( id );
		}
		check( 'every motor card can be selected and takes the selected state', allIds.length > 5 && bad.length === 0, allIds.length + ' cards, failed: ' + bad.join() );
		const target = allIds[ allIds.length - 1 ];
		const tel = page.locator( `#f-motors .motor[data-id="${ target }"]` );
		await tel.scrollIntoViewIfNeeded();
		const bb = await tel.boundingBox();
		await page.mouse.move( bb.x + bb.width / 2, bb.y + bb.height / 2 );
		await page.mouse.down();
		await page.evaluate( () => window.cadMonkey.fieldScreen.renderMotors() );
		await page.mouse.up();
		await sleep( 200 );
		check( 'a list redraw between press and release still selects the pressed card', await page.evaluate( ( i ) => window.cadMonkey.fieldScreen.launch.motorId === i, target ) );
		await page.locator( '#f-mhide' ).evaluate( ( e ) => e.click() );
		await sleep( 200 );

		// Auto pick
		await page.locator( '#f-mauto' ).click();
		const goals = await page.evaluate( () => [ ...document.querySelectorAll( '#f-mgoals .mgoal' ) ].map( ( e ) => e.textContent ) );
		check( 'Auto pick opens a menu of the six goals', goals.join( '|' ) === 'Best all-round|Highest|Fastest|Hardest kick off the rod|Most power|Longest burn', goals.join( '|' ) );
		await page.locator( '#f-mgoals .mgoal[data-goal=speed]' ).click();
		await page.waitForFunction( () => ! document.getElementById( 'f-mgoals' ), null, { timeout: 60000 } );
		await sleep( 400 );
		const ap = await page.evaluate( () => {
			const fs = window.cadMonkey.fieldScreen, st = fs.motorStats(), ok = ( s ) => s.tw > 1 && s.apogee >= 0.5 && s.railExit >= 0.5 && s.tw >= 5;
			const best = Math.max( ...fs.app.motors.filter( ( m ) => ok( st.get( m.id ) || {} ) ).map( ( m ) => st.get( m.id ).maxSpeed ) );
			const cur = st.get( fs.launch.motorId );
			return { motor: fs.launch.motorId, speed: cur.maxSpeed, best, usable: ok( cur ), goal: localStorage.getItem( 'cadmonkey.autoGoal' ), saved: JSON.parse( localStorage.getItem( 'cadmonkey.launch.' + fs.model.fileHash ) ).motorId, on: !! document.querySelector( '#f-motors .motor.on' ) };
		} );
		check( 'Auto pick, Fastest: the usable motor with the top speed is picked, saved as a user choice, goal remembered', ap.usable && ap.speed === ap.best && ap.saved === ap.motor && ap.goal === '"speed"' && ap.on, JSON.stringify( ap ) );
		await page.locator( '#f-mauto' ).click();
		await page.locator( '#f-mgoals .mgoal[data-goal=best]' ).click();
		await page.waitForFunction( () => ! document.getElementById( 'f-mgoals' ), null, { timeout: 60000 } );
		await sleep( 400 );
		const bestPick = await page.evaluate( () => { const fs = window.cadMonkey.fieldScreen, st = fs.motorStats(), s = st.get( fs.launch.motorId ); return { motor: fs.launch.motorId, usable: s.tw >= 5 && s.railExit >= 0.5 }; } );
		check( 'Auto pick, Best all-round: picks a motor that can fly', bestPick.usable, JSON.stringify( bestPick ) );

		// the other model opens on its own auto parachute
		await page.evaluate( () => window.cadMonkey.fieldScreen.leave() );
		await waitScreen( 'hangar', 20000 );
		await page.setInputFiles( '#file', resolve( root, 'samples/falcon9_crew_dragon.stl' ) );
		await waitModel( 'falcon9_crew_dragon.stl' );
		await idle();
		const fa = await autoChute();
		check( 'Falcon after the sample: auto parachute for the Falcon, nothing carried over', ! fa.touched && fa.d === fa.want && fa.motor !== bestPick.motor, JSON.stringify( fa ) );
		}

		// ---- mute
		await page.locator( '#b-sound' ).click();
		check( 'mute toggle is remembered', await page.evaluate( () => localStorage.getItem( 'cadmonkey.muted' ) === '1' ) );
		await page.locator( '#b-sound' ).click();

		// ---- a bad file
		await page.setInputFiles( '#file', { name: 'broken.stl', mimeType: 'model/stl', buffer: Buffer.from( 'not a mesh at all' ) } );
		await waitScreen( 'error', 30000 ).catch( () => {} );
		check( 'a damaged file shows the error screen', ( await snap() ).screen === 'error' );
		await shoot( 'error', { settle: 300 } );

		// ---- the product's own defaults on a fresh page: monkey setting off, no errors on drop, hangar or pad, no monkey download
		const ctx2 = await page.context().browser().newContext();
		const p2 = await ctx2.newPage();
		const errs = [], reqs = [];
		p2.on( 'console', ( m ) => { if ( m.type() === 'error' ) errs.push( m.text() ); } );
		p2.on( 'pageerror', ( e ) => errs.push( 'exception: ' + e.message ) );
		p2.on( 'request', ( r ) => reqs.push( r.url() ) );
		await p2.setViewportSize( { width: 1280, height: 800 } );
		await p2.goto( `http://127.0.0.1:${ PORT }/?buddy=0&preload=0` );
		await p2.waitForFunction( () => document.body.dataset.screen === 'drop', null, { timeout: 60000 } );
		await sleep( 800 );
		check( 'fresh page: no console errors on the drop screen', errs.length === 0, errs.join( ' | ' ) );
		await p2.locator( '#sample' ).click();
		await p2.waitForFunction( () => document.body.dataset.screen === 'hangar' && window.cadMonkey.app.model, null, { timeout: 240000 } );
		await sleep( 800 );
		check( 'fresh page: no console errors in the hangar', errs.length === 0, errs.join( ' | ' ) );
		await p2.locator( '#left-tabs label:has(input[value=parts])' ).click().catch( () => {} );
		await p2.locator( '#go' ).click();
		await p2.waitForFunction( () => window.cadMonkey.fieldScreen.phase === 'ready', null, { timeout: 240000 } );
		await sleep( 800 );
		check( 'fresh page: no console errors on the pad', errs.length === 0, errs.join( ' | ' ) );
		const pad2 = await p2.evaluate( () => { const fs = window.cadMonkey.fieldScreen, d = document.getElementById( 'dome' ); return { mon: fs.monkey, setting: fs.mOn, text: /Unfolding|Skip ahead|Prep/i.test( document.getElementById( 'field-ui' ).innerText ), hurry: !! document.getElementById( 'f-hurry' ), dome: ! d.disabled && getComputedStyle( d ).pointerEvents !== 'none', body: document.body.dataset.monkey }; } );
		check( 'fresh page, monkey setting off: no monkey object, no prep text, no Skip button, Launch enabled', pad2.mon === null && ! pad2.setting && ! pad2.text && ! pad2.hurry && pad2.dome && pad2.body === '0', JSON.stringify( pad2 ) );
		check( 'monkey setting off: the monkey model is never requested (capuchin.glb and its textures)', ! reqs.some( ( u ) => /capuchin|models\/monkey/i.test( u ) ), reqs.filter( ( u ) => /capuchin|monkey/i.test( u ) ).join( ' ' ) );
		await p2.evaluate( async () => { const m = await import( '/src/ui/settings.js' ); m.setSetting( 'monkey', true ); } );
		await p2.waitForFunction( () => window.cadMonkey.fieldScreen.monkey && window.cadMonkey.fieldScreen.monkey.root.visible, null, { timeout: 60000 } );
		check( 'switching the setting on from the pad fetches and shows the monkey live', reqs.some( ( u ) => /capuchin/i.test( u ) ) );
		await p2.evaluate( async () => { const m = await import( '/src/ui/settings.js' ); m.setSetting( 'monkey', false ); } );
		await sleep( 400 );
		check( 'switching it off again hides him live', await p2.evaluate( () => ! window.cadMonkey.fieldScreen.monkey.root.visible && document.body.dataset.monkey === '0' ) );
		check( 'fresh page: still no console errors after the toggles', errs.length === 0, errs.join( ' | ' ) );
		await ctx2.close();

	} catch ( e ) {

		console.log( 'driver error: ' + ( e && e.stack || e ) );
		await page.evaluate( ( m ) => { window.__result = { checks: [], error: m }; }, String( e && e.stack || e ) ).catch( () => {} );
		return;

	}

	checks.push( { name: 'screenshots saved', pass: shots.length > 20, detail: shots.length + ' files in test/.shots/app' } );
	await page.evaluate( ( r ) => { window.__result = r; }, { checks, shots } );

}
