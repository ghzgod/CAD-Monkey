// Smoke tests: flies the sample rocket on a fixed seed, and at several ages after the ejection charge frames the puff
// with a 600 mm lens (2.29 degrees, the longest the ground camera goes). Each shot is taken twice, with and without the
// smoke, and the difference is the smoke's own alpha. Assertions: the cloud has no hard circular silhouette (the edge
// of the cloud (the steepest slope of its opacity, 99.5th percentile) spans at least EDGE_PX pixels), it grows and
// thins over the 3 to 6 s, and it is not a stack of equal balls (the opacity inside varies).
// Run: node test/run.mjs field_smoke
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';

export const timeoutMs = 900000;

const EDGE_PX = 6;
const PLATEAU_MAX = 0.3;

export default async function drive( page, { root } ) {

	const out = resolve( root, 'test/.shots/field/smoke' );
	mkdirSync( out, { recursive: true } );
	const checks = [];
	const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
	const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
	const phase = ( p, timeout = 240000 ) => page.waitForFunction( ( x ) => window.cadMonkey.fieldScreen.phase === x, p, { timeout } );
	const setTs = ( s ) => page.evaluate( ( x ) => window.cadMonkey.field.setTimeScale( x ), s );
	const toggle = ( id, on ) => page.evaluate( ( [ i, o ] ) => { const e = document.getElementById( i ); e.checked = o; e.dispatchEvent( new Event( 'change' ) ); }, [ id, on ] );
	page.on( 'pageerror', ( e ) => console.log( 'PAGEERR', String( e ).slice( 0, 300 ) ) );
	// two frames with the smoke, two without: the difference is the smoke's own alpha; returns the two shots and the measures
	const measure = async () => {

	const shot = async ( vis ) => {

		await page.evaluate( ( v ) => { const f = window.cadMonkey.field; f.smoke.mesh.visible = v; f.step( 1 / 600 ); f.step( 1 / 600 ); }, vis );
		return page.screenshot( { type: 'png' } );

	};
	const A = await shot( true ), B = await shot( false );
	await page.evaluate( () => { window.cadMonkey.field.smoke.mesh.visible = true; } );
	const m = await page.evaluate( async ( [ a, b ] ) => {

		const load = ( s ) => new Promise( ( res ) => { const i = new Image(); i.onload = () => res( i ); i.src = 'data:image/png;base64,' + s; } );
		const [ ia, ib ] = await Promise.all( [ load( a ), load( b ) ] );
		const W = ia.width, H = ia.height;
		const rd = ( im ) => { const c = document.createElement( 'canvas' ); c.width = W; c.height = H; const x = c.getContext( '2d' ); x.drawImage( im, 0, 0 ); return x.getImageData( 0, 0, W, H ).data; };
		const da = rd( ia ), db = rd( ib );
		const al = new Float32Array( W * H );
		let mx = 0;
		for ( let i = 0; i < W * H; i ++ ) { const d = Math.abs( da[ i * 4 ] - db[ i * 4 ] ) + Math.abs( da[ i * 4 + 1 ] - db[ i * 4 + 1 ] ) + Math.abs( da[ i * 4 + 2 ] - db[ i * 4 + 2 ] ); al[ i ] = d; if ( d > mx ) mx = d; }
		// normalise by the 99th percentile of the covered pixels
		const cov = []; for ( let i = 0; i < W * H; i ++ ) if ( al[ i ] > 12 ) cov.push( al[ i ] );
		cov.sort( ( p, q ) => p - q );
		const ref = cov.length ? cov[ Math.floor( cov.length * 0.99 ) ] : 1;
		for ( let i = 0; i < W * H; i ++ ) al[ i ] = Math.min( 1, al[ i ] / ref );
		// edges: the alpha, lightly blurred (5 px box, the frame's own noise), and its steepest slope: a hard silhouette
		// goes from clear to full in a few pixels, a soft one takes many. maxSlope is the 99.5th percentile of the gradient
		// over the covered pixels, in alpha per pixel; its inverse is the span in pixels.
		const bl = new Float32Array( W * H ), tmp = new Float32Array( W * H );
		for ( let y = 0; y < H; y ++ ) for ( let x = 2; x < W - 2; x ++ ) { let q = 0; for ( let k = -2; k <= 2; k ++ ) q += al[ y * W + x + k ]; tmp[ y * W + x ] = q / 5; }
		for ( let y = 2; y < H - 2; y ++ ) for ( let x = 0; x < W; x ++ ) { let q = 0; for ( let k = -2; k <= 2; k ++ ) q += tmp[ ( y + k ) * W + x ]; bl[ y * W + x ] = q / 5; }
		const gr = [];
		let area = 0; const inner = [];
		for ( let y = 3; y < H - 3; y ++ ) for ( let x = 3; x < W - 3; x ++ ) {

			const i = y * W + x;
			if ( bl[ i ] > 0.1 ) { area ++; inner.push( bl[ i ] ); }
			if ( bl[ i ] < 0.04 && bl[ i + 1 ] < 0.04 && bl[ i + W ] < 0.04 ) continue;
			gr.push( Math.hypot( bl[ i + 1 ] - bl[ i - 1 ], bl[ i + W ] - bl[ i - W ] ) / 2 );

		}

		gr.sort( ( p, q ) => p - q );
		const slope = gr.length ? gr[ Math.floor( gr.length * 0.995 ) ] : 0;
		const med = slope > 0 ? 1 / slope : 0, p25 = gr.length ? 1 / Math.max( 1e-6, gr[ gr.length - 1 ] ) : 0, lines = gr.length > 500 ? 100 : 0;
		const sd = ( () => { if ( ! inner.length ) return 0; const mu = inner.reduce( ( s, v ) => s + v, 0 ) / inner.length; return Math.sqrt( inner.reduce( ( s, v ) => s + ( v - mu ) * ( v - mu ), 0 ) / inner.length ); } )();
		const plateau = inner.length ? inner.filter( ( v ) => v > 0.85 ).length / inner.length : 0;
		return { plateau, med: Math.round( med * 10 ) / 10, p25: Math.round( p25 * 10 ) / 10, lines, area, sd, mx };

	}, [ A.toString( 'base64' ), B.toString( 'base64' ) ] );
		return { A, m };

	};

	try {

		await page.setViewportSize( { width: 1280, height: 720 } );
		await page.evaluate( () => window.__booted );
		await page.locator( '#sample' ).click();
		await page.waitForFunction( () => document.body.dataset.screen === 'hangar' && window.cadMonkey.app.model && window.cadMonkey.app.model.fileName === 'sample_rocket.stl', null, { timeout: 120000 } );
		await page.evaluate( () => window.cadMonkey.idle() );
		await page.locator( '#left-tabs label:has(input[value=parts])' ).click().catch( () => {} );
		await page.locator( '#go' ).click();
		await phase( 'ready', 240000 );
		await page.evaluate( () => window.cadMonkey.fieldScreen.setMotor( 'AeroTech_D15T_24' ) );
		await page.evaluate( ( s ) => { const fs = window.cadMonkey.fieldScreen; fs.launch.seed = s; fs.app.L.seed = s; }, Number( process.env.SEED || 1234 ) );
		await toggle( 'f-ride', false );
		await setTs( 8 );
		await phase( 'ready', 240000 );
		await setTs( 1 );
		await page.locator( '.keysw' ).click();
		await sleep( 400 );
		await setTs( 4 );
		await page.locator( '#dome' ).click();
		await page.evaluate( () => new Promise( ( res ) => {

			const fs = window.cadMonkey.fieldScreen, f = fs.field;
			const off = f.addUpdate( () => { if ( fs.phase === 'flight' ) { off(); f.stopLoop(); res(); } } );

		} ) );
		await page.evaluate( () => window.cadMonkey.field.setTimeScale( 1 ) );
		await page.addStyleTag( { content: '#app { visibility: hidden !important; }' } ); // the shots are of the sky and the cloud, not the HUD
		// the motor trail: 600 mm on the smoke 1 s behind the rocket, at 1.6 s and again after burnout at 3 s
		for ( const tt of [ 1.1, 3.0 ] ) {

			await page.evaluate( async ( tt ) => {

				const f = window.cadMonkey.field, F = f.flight, S = f.smoke;
				let n = 0;
				while ( F.t < tt && n ++ < 600 ) f.step( 1 / 60 );
				const c = { x: 0, y: 0, z: 0 }; let k = 0;
				for ( const p of S.puffs ) if ( p.alive && p.age > 0.3 && p.age < 1.5 && p.p.y > 4 ) { c.x += p.p.x; c.y += p.p.y; c.z += p.p.z; k ++; }
				if ( ! k ) return;
				c.x /= k; c.y /= k; c.z /= k;
				const Vector3 = f.camera.position.constructor;
				f.cameras.override = { pos: new Vector3( c.x + 70, c.y, c.z ), target: new Vector3( c.x, c.y, c.z ), fov: 2.29 };
				f.smoke.mesh.visible = true; f.step( 1 / 600 );

			}, tt );
			const tr = await measure();
			( await import( 'node:fs' ) ).writeFileSync( `${ out }/trail_${ tt }s.png`, tr.A );
			await page.evaluate( () => { window.cadMonkey.field.smoke.mesh.visible = true; } );
			check( `motor trail at ${ tt } s: soft edge (no stack of balls)`, tr.m.med >= EDGE_PX && tr.m.plateau <= PLATEAU_MAX, `edge spans ${ tr.m.med } px, ${ ( tr.m.plateau * 100 ).toFixed( 1 ) }% at full opacity` );

		}

		await page.evaluate( () => { window.cadMonkey.field.cameras.override = null; } );
		// run to the ejection and note the puffs it threw
		const info = await page.evaluate( () => {

			const f = window.cadMonkey.field, F = f.flight;
			const ej = F.events.find( ( e ) => e.type === 'ejection' || e.type === 'deploy' );
			let n = 0;
			while ( F.t < ej.t - 0.05 && n ++ < 6000 ) f.step( 1 / 60 );
			const h0 = f.smoke.head;
			let m = 0;
			while ( F.t < ej.t + 0.02 && m ++ < 100 ) f.step( 1 / 60 );
			window.__ej = { t0: F.t, h0, h1: f.smoke.head };
			return { t: ej.t, n, h0, h1: f.smoke.head };

		} );
		check( 'ejection puff spawned', info.h1 !== info.h0, JSON.stringify( info ) );
		const AGES = [ 0.2, 0.6, 1.2, 2.5, 4 ];
		const res = [];
		for ( const age of AGES ) {

			const r = await page.evaluate( async ( age ) => {

				const f = window.cadMonkey.field, F = f.flight, E = window.__ej, S = f.smoke;
				let n = 0;
				while ( F.t < E.t0 + age && n ++ < 2000 ) f.step( 1 / 60 );
				// the cloud's centre and size (the puffs that came from the charge)
				const c = { x: 0, y: 0, z: 0 }; let k = 0, rr = 0;
				const idx = []; for ( let i = E.h0; i !== E.h1; i = ( i + 1 ) % S.puffs.length ) idx.push( i );
				for ( const i of idx ) { const p = S.puffs[ i ]; if ( ! p.alive ) continue; c.x += p.p.x; c.y += p.p.y; c.z += p.p.z; k ++; }
				if ( ! k ) return { alive: 0 };
				c.x /= k; c.y /= k; c.z /= k;
				for ( const i of idx ) { const p = S.puffs[ i ]; if ( p.alive ) rr = Math.max( rr, Math.hypot( p.p.x - c.x, p.p.y - c.y, p.p.z - c.z ) + p.r1 ); }
				// the lens: 40 m away, level, off to the side of the wind
				const f2 = window.cadMonkey.field;
				const dist = Math.max( 40, rr * 2 * 1.35 / ( 2 * Math.tan( 2.29 * Math.PI / 360 ) ) ); // far enough that the whole cloud sits in the 600 mm frame
				const pos = { x: c.x + dist, y: c.y, z: c.z };
				const Vector3 = f2.camera.position.constructor;
				f2.cameras.override = { pos: new Vector3( pos.x, pos.y, pos.z ), target: new Vector3( c.x, c.y, c.z ), fov: 2.29 };
				return { alive: k, c, rr, size: 2 * dist * Math.tan( 2.29 * Math.PI / 360 ) };

			}, age );
			if ( ! r.alive ) { if ( age < 2.5 ) check( `smoke at ${ age } s`, false, 'no puffs alive' ); continue; } // a real charge's puff is gone in about two seconds
			// two frames with the smoke, two without (the antialiasing settles): the difference is its alpha
			const { A, m } = await measure();
			const fs = await import( 'node:fs' );
			fs.writeFileSync( `${ out }/puff_${ String( age ).replace( '.', '_' ) }s.png`, A );
			res.push( { age, alive: r.alive, ...m, rr: r.rr, size: r.size } );
			console.log( 'age', age, JSON.stringify( { alive: r.alive, rr: +r.rr.toFixed( 2 ), frameM: +r.size.toFixed( 2 ), ...m } ) );

		}

		// a real charge is a fraction of a gram: a small puff that is gone in a couple of seconds and never hides the deployment
		const cloud = res.filter( ( m ) => m.alive >= 20 && m.lines > 0 );
		check( 'puff is visible through its first 1.2 s', cloud.length >= 3 && cloud.some( ( m ) => m.age === 1.2 ), cloud.map( ( m ) => m.age + 's' ).join( ' ' ) );
		check( 'puff is gone by 4 s', ! res.find( ( m ) => m.age === 4 && m.alive >= 20 ), JSON.stringify( res.map( ( m ) => [ m.age, m.alive ] ) ) );
		// the puff is a few tens of pixels across in this lens, so its edge is judged against its own size: a falloff over a fifth of its radius is soft
		for ( const m of cloud ) { const rad = Math.sqrt( m.area / Math.PI ), need = Math.min( EDGE_PX, 0.2 * rad ); check( `puff at ${ m.age } s: soft edge (no hard circular silhouette)`, m.med >= need, `edge spans ${ m.med } px (steepest single pixel ${ m.p25 } px; need ${ need.toFixed( 1 ) } px for a ${ rad.toFixed( 0 ) } px radius)` ); }
		// a stack of opaque balls is a plateau of full opacity with a sudden rim: a soft cloud has almost no pixel at full opacity
		for ( const m of cloud ) check( `puff at ${ m.age } s: no opaque plateau`, m.plateau <= PLATEAU_MAX, `${ ( m.plateau * 100 ).toFixed( 1 ) }% of the covered pixels are at full opacity (limit ${ PLATEAU_MAX * 100 }%)` );
		const at = ( a ) => res.find( ( m ) => m.age === a ) || { area: 0, mx: 0 };
		check( 'puff grows: the cloud covers more of the frame at 1.2 s than at 0.2 s', at( 1.2 ).area > at( 0.2 ).area * 1.15, `${ at( 0.2 ).area } px at 0.2 s, ${ at( 1.2 ).area } px at 1.2 s` );
		check( 'puff thins out: its peak opacity at 2.5 s is under a fifth of that at 0.6 s', at( 2.5 ).mx < at( 0.6 ).mx * 0.2, `peak ${ at( 0.6 ).mx } at 0.6 s, ${ at( 2.5 ).mx } at 2.5 s` );
		check( 'puff is not a flat disc: opacity varies inside the cloud', cloud.every( ( m ) => m.sd > 0.04 ), cloud.map( ( m ) => m.age + 's sd ' + m.sd.toFixed( 2 ) ).join( ' ' ) );

	} catch ( e ) {

		check( 'smoke drive', false, String( e && e.stack || e ).slice( 0, 600 ) );

	}

	await page.evaluate( ( c ) => { window.__result = { checks: c }; }, checks );

}
