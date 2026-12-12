// Cluster mount on the Falcon 9: offered in the missing-parts list, applied, three 13 mm motors in the ports, the motor-count
// control, a flight with one flame per lit motor. Shots in test/.shots/cluster/. Run: TEST_PORT=5240 node test/run.mjs cluster
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';

export const timeoutMs = 900000;

export default async function drive( page, { root } ) {

	const out = resolve( root, 'test/.shots/cluster' );
	mkdirSync( out, { recursive: true } );
	const checks = [];
	const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
	const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
	const phase = ( p, timeout = 240000 ) => page.waitForFunction( ( x ) => window.cadMonkey.fieldScreen.phase === x, p, { timeout } );
	const shot = async ( name ) => { await page.screenshot( { path: resolve( out, name + '.png' ) } ); console.log( 'shot ' + name ); };
	page.on( 'pageerror', ( e ) => console.log( 'PAGEERR', String( e ).slice( 0, 300 ) ) );
	try {

		await page.setViewportSize( { width: 1280, height: 720 } );
		await page.evaluate( () => window.__booted );
		await page.setInputFiles( '#file', resolve( root, 'samples/falcon9_crew_dragon.stl' ) );
		await page.waitForFunction( () => document.body.dataset.screen === 'hangar' && window.cadMonkey.app.model && window.cadMonkey.app.model.fileName === 'falcon9_crew_dragon.stl', null, { timeout: 300000 } );
		await page.evaluate( () => window.cadMonkey.idle() );
		// the missing-parts list offers the cluster
		await page.locator( '#left-tabs label:has(input[value=problems])' ).click().catch( () => {} );
		const offered = await page.evaluate( () => [ ...document.querySelectorAll( '#left-body button[data-act=fix]' ) ].map( ( b ) => b.textContent.trim() ) );
		check( 'the problem list offers "Cluster mount, 3 x 13 mm"', offered.includes( 'Cluster mount, 3 x 13 mm' ), offered.join( ' | ' ) );
		await shot( 'hangar_offer_1280' );
		await page.evaluate( async () => { const a = window.cadMonkey.app, pr = a.model.problems.find( ( p ) => p.code === 'cluster-option' ); await a.applyFix( pr.fix ); } );
		await sleep( 800 );
		const st = await page.evaluate( () => { const a = window.cadMonkey.app; return { fix: ( a.model.fixes || [] ).map( ( f ) => f.kind ), ports: a.model.spec.mount && a.model.spec.mount.ports && a.model.spec.mount.ports.length, stl: !! document.querySelector( '#left-body button[data-act=stl]' ) }; } );
		check( 'applying it replaces the single mount: 3 ports in the spec, an STL button in the list', st.fix.includes( 'cluster' ) && st.ports === 3 && st.stl, JSON.stringify( st ) );
		// the Falcon ships with the 29 mm single mount applied; the cluster joins it and, applied last, is the one flown
		const both = await page.evaluate( () => { const a = window.cadMonkey.app; return { fixes: a.model.fixes.map( ( f ) => f.kind + ( f.params.motor ? f.params.motor : '' ) ), cluster: !! a.model.spec.mount.cluster }; } );
		check( 'the shipped 29 mm mount and the cluster both stay in the fix list, the cluster flown', both.fixes.includes( 'cluster13' ) && both.fixes.includes( 'mount29' ) && both.cluster, JSON.stringify( both ) );
		await shot( 'hangar_applied_1280' );
		// Flight layout: the base should read as the cluster mount with its motors
		await page.evaluate( async () => { const a = window.cadMonkey.app; a.setLayout( 'flight' ); await window.cadMonkey.idle(); } );
		await sleep( 800 );
		await shot( 'hangar_flight_1280' );
		await page.evaluate( async () => {
			const a = window.cadMonkey.app, h = a.hangar, sb = h._sceneBounds, c = [ ( sb.min[ 0 ] + sb.max[ 0 ] ) / 2, sb.min[ 1 ] + sb.radius * 0.07, ( sb.min[ 2 ] + sb.max[ 2 ] ) / 2 ];
			h.cam.target = c; h.cam.dist = sb.radius * 0.42; h.cam.pitch = 0.12; h.cam.vel = { yaw: 0, pitch: 0, px: 0, py: 0 }; h.cam.anim = null; h.cam.dirty = true; h._kick();
		} );
		await sleep( 1200 );
		await shot( 'hangar_flight_base_1280' );
		await page.evaluate( () => { const a = window.cadMonkey.app; a.hangar.setSection( true ); a.hangar._kick(); } );
		await sleep( 1200 );
		await shot( 'hangar_flight_base_cut_1280' );
		await page.evaluate( () => { const a = window.cadMonkey.app; a.hangar.setSection( false ); } );
		await page.evaluate( () => { const a = window.cadMonkey.app; a.setLayout( 'assembled' ); } );
		await sleep( 500 );
		await page.locator( '#go' ).click();
		await phase( 'ready', 240000 );
		await sleep( 1500 );
		const ui = await page.evaluate( () => { const s = document.getElementById( 'f-mcount' ); return s ? { n: s.options.length, v: s.value, dis: s.disabled, w: s.getBoundingClientRect().width, sw: s.scrollWidth } : null; } );
		check( 'the motor picker shows a motor-count control (3 motors, the only balanced count)', ui && ui.v === '3' && ui.n === 1, JSON.stringify( ui ) );
		const opts = await page.evaluate( () => { const s = document.getElementById( 'f-mmount' ); return s ? [ ...s.options ].map( ( o ) => o.textContent ) : null; } );
		check( 'the motor list offers both mounts: single and 3 x 13 cluster', opts && opts.length === 2 && opts.some( ( o ) => /Single mount/.test( o ) ) && opts.some( ( o ) => /Cluster mount, 3 x 13/.test( o ) ), JSON.stringify( opts ) );
		await page.selectOption( '#f-mmount', 'single' );
		await sleep( 1500 );
		const sg = await page.evaluate( () => { const f = window.cadMonkey.fieldScreen; return { ports: f.spec.mount.ports ? f.spec.mount.ports.length : 0, motors: f.app.motors.length, big: f.app.motors.filter( ( m ) => Math.abs( m.diameter - 0.029 ) < 1e-4 ).length, cl: !! f.field.rocket.cluster, sel: document.getElementById( 'f-mmount' ).value, count: !! document.getElementById( 'f-mcount' ) }; } );
		check( 'choosing the single mount: no ports, 29 mm motors listed, no cluster drawn, no count control', sg.ports === 0 && sg.big > 0 && ! sg.cl && sg.sel === 'single' && ! sg.count, JSON.stringify( sg ) );
		await shot( 'pad_single_mount_1280' );
		await page.selectOption( '#f-mmount', 'cluster' );
		await sleep( 1500 );
		const cb = await page.evaluate( () => { const f = window.cadMonkey.fieldScreen; return { ports: f.spec.mount.ports ? f.spec.mount.ports.length : 0, cl: !! f.field.rocket.cluster, motors: f.app.motors.length }; } );
		check( 'choosing the cluster again restores it: 3 ports, cluster drawn, 13 mm motors only', cb.ports === 3 && cb.cl && cb.motors > 0 && cb.motors < 10, JSON.stringify( cb ) );
		await page.evaluate( () => window.cadMonkey.fieldScreen.setMotor( 'Estes_A10_13' ) );
		await sleep( 600 );
		const seated = await page.evaluate( () => { const r = window.cadMonkey.field.rocket; return r.cluster ? r.cluster.motors.length : -1; } );
		check( 'three motors seated in the ports on the pad', seated === 3, String( seated ) );
		const low = async ( label, y, p, d, tag ) => {

			await page.evaluate( ( [ yaw, pitch, dist ] ) => {

				const f = window.cadMonkey.field, b = f.pad.rodBase();
				f.setCamera( 'ground' ); f.cameras.blend = 1; f.cameras.setAutoTrack( false );
				const g = f.cameras.ground;
				g.pos.set( b.x + Math.sin( yaw ) * dist, b.y + 0.03, b.z + Math.cos( yaw ) * dist );
				g.yaw = yaw; g.pitch = pitch; g.fov = 40;
				f.step( 1 / 60 ); f.step( 1 / 60 );

			}, [ y, p, d ] );
			await sleep( 400 );
			await shot( label );

		};

		await low( 'pad_from_below_1280', 0.5, - 0.3, 0.3 );
		// aim at the aft end of the mount from beside and below it
		const aim = async ( label, dx, dz, dy, up = 0.02, fov = 45 ) => {
			const info = await page.evaluate( ( [ dx, dz, dy, up, fov ] ) => {
				const f = window.cadMonkey.field, m = f.rocket.cluster.mesh, a = m.getWorldPosition( m.position.clone() );
				const bb = new ( m.position.constructor )(); const box = { min: 1e9 };
				m.updateWorldMatrix( true, false );
				const pos = m.geometry.attributes.position; let ymin = 1e9; const v = m.position.clone();
				for ( let i = 0; i < pos.count; i ++ ) { v.fromBufferAttribute( pos, i ).applyMatrix4( m.matrixWorld ); if ( v.y < ymin ) { ymin = v.y; bb.copy( v ); } }
				const cam = { x: bb.x + dx, y: Math.max( 0.03, bb.y + dy ), z: bb.z + dz };
				const vx = bb.x - cam.x, vy = bb.y + up - cam.y, vz = bb.z - cam.z, h = Math.hypot( vx, vz );
				f.setCamera( 'ground' ); f.cameras.blend = 1; f.cameras.setAutoTrack( false );
				const g = f.cameras.ground; g.pos.set( cam.x, cam.y, cam.z ); g.yaw = Math.atan2( - vx, - vz ); g.pitch = Math.atan2( vy, h ); g.fov = fov;
				f.step( 1 / 60 ); f.step( 1 / 60 );
				return { aft: [ bb.x, bb.y, bb.z ], cam, pitch: g.pitch, yaw: g.yaw };
			}, [ dx, dz, dy, up, fov ] );
			console.log( label, JSON.stringify( info ) );
			await sleep( 400 );
			await shot( label );
		};
		await aim( 'pad_up_into_mount_1280', 0.25, 0.2, - 0.3 );
		await aim( 'pad_base_close_1280', 0.18, 0.1, 0.012 );
		await aim( 'pad_base_under_1280', 0.1, 0.05, 0.004 );
		await aim( 'pad_into_bore_1280', 0.05, 0.02, 0.004, 0.09, 75 );
		// a diagnostic shot: the rocket held 0.15 m above the deflector so the camera can look up at the three motor ends without the plate in the way
		await page.evaluate( () => { const r = window.cadMonkey.field.rocket; r.group.position.y += 0.15; r.group.updateMatrixWorld( true ); } );
		await page.evaluate( () => { const m = window.cadMonkey.fieldScreen.monkey; if ( m && m.root ) m.root.visible = false; } );
		await aim( 'pad_motors_lifted_1280', 0.25, 0.17, - 0.13, 0.02, 50 );
		await aim( 'pad_motors_lifted_2_1280', - 0.09, 0.06, - 0.13, 0.0, 70 );
		await aim( 'pad_motors_lifted_3_1280', 0.06, - 0.07, - 0.13, 0.0, 70 );
		await page.evaluate( () => { const r = window.cadMonkey.field.rocket; r.group.position.y -= 0.15; r.group.updateMatrixWorld( true ); } );
		await page.evaluate( () => { const m = window.cadMonkey.fieldScreen.monkey; if ( m && m.root ) m.root.visible = true; } );
		await page.setViewportSize( { width: 390, height: 844 } );
		await sleep( 500 );
		await shot( 'pad_390' );
		await page.setViewportSize( { width: 1280, height: 720 } );
		await sleep( 500 );
		// fly it with the loop stopped at chosen times
		await page.evaluate( ( s ) => { const fs = window.cadMonkey.fieldScreen; fs.launch.seed = s; fs.app.L.seed = s; }, 31 );
		await page.evaluate( () => window.cadMonkey.field.setCamera( 'ground' ) );
		await page.locator( '.keysw' ).click();
		await sleep( 400 );
		await page.evaluate( () => window.cadMonkey.field.setTimeScale( 4 ) );
		await page.locator( '#dome' ).click();
		await page.evaluate( () => new Promise( ( res ) => {

			const fs = window.cadMonkey.fieldScreen, f = fs.field;
			const off = f.addUpdate( () => { if ( fs.phase === 'flight' ) { off(); f.stopLoop(); res(); } } );

		} ) );
		const info = await page.evaluate( () => { const F = window.cadMonkey.field.flight; const c = F.result.detail.cluster; return { n: c.motors.length, lit: c.motors.map( ( k ) => k.lit ), ign: c.motors.map( ( k ) => +k.tIgnite.toFixed(3) ), apogee: F.result.summary.apogee, ej: c.motors.map( ( k ) => k.ejectionTime && +k.ejectionTime.toFixed(2) ) }; } );
		check( 'the flight carries per-motor data (3 motors, ignition times differ)', info.n === 3 && new Set( info.ign ).size > 1, JSON.stringify( info ) );
		const goTo = ( t ) => page.evaluate( ( t ) => { const f = window.cadMonkey.field, F = f.flight; let n = 0; while ( F.t < t && n ++ < 9000 ) f.step( 1 / 60 ); return F.t; }, t );
		const flames = () => page.evaluate( () => window.cadMonkey.field.clusterPlumes.plumes.map( ( p ) => +p.intensity.toFixed( 2 ) ) );
		await goTo( 0.35 );
		const fl = await flames();
		check( 'one flame per lit motor while burning', fl.length === 3 && fl.filter( ( v ) => v > 0.2 ).length === info.lit.filter( Boolean ).length, JSON.stringify( fl ) + ' lit ' + JSON.stringify( info.lit ) );
		await page.evaluate( () => { const f = window.cadMonkey.field; f.setCamera( 'ground' ); f.cameras.blend = 1; f.step( 1 / 60 ); } );
		await shot( 'flight_ground_0p35_1280' );
		await page.evaluate( () => {

			const f = window.cadMonkey.field, F = f.flight, s = f._s;
			f.setCamera( 'ground' ); f.cameras.blend = 1; f.cameras.setAutoTrack( false );
			const g = f.cameras.ground;
			g.pos.set( s.pos.x + 0.35, s.pos.y - 0.45, s.pos.z + 0.35 );
			g.yaw = Math.atan2( 0.35, 0.35 ); g.pitch = 0.74; g.fov = 45;
			f.step( 1 / 600 ); f.step( 1 / 600 );

		} );
		await sleep( 300 );
		await shot( 'flight_from_below_1280' );
		await goTo( 1.2 );
		await page.evaluate( () => { const f = window.cadMonkey.field; f.setCamera( 'ground' ); f.cameras.setAutoTrack( true ); f.cameras.blend = 1; f.step( 1 / 60 ); } );
		await shot( 'flight_ground_1p2_1280' );
		await page.evaluate( () => window.cadMonkey.field.resumeLoop && window.cadMonkey.field.resumeLoop() );

	} catch ( e ) { check( 'driver ran to the end', false, String( e && e.stack || e ).slice( 0, 400 ) ); }
	await page.evaluate( ( c ) => { window.__result = { checks: c }; }, checks );

}
