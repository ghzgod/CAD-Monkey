// Crash suite. Three ballistic landings of the sample rocket, each a real 6-DOF flight with the chute never opening
// (about 10 m/s side-on, 37 m/s nose-first, 41 m/s tail-first; the fragment count is whatever the physics gives), each captured as a 30 fps strip from 0.2 s before impact to 1.5 s after, then the debris at
// rest from the wide camera, each crack from both sides with the grass hidden, the crushed tube and the crater, and the
// app's own ground and chase cameras. Everything lands in test/.shots/crash/.
import fs from 'node:fs';
import path from 'node:path';
export const timeoutMs = 1500000;

export default async function drive( page, { root, PORT } ) {

	// each run writes its own folder (crash/finished or crash/printed, with -fast for the short strip), so runs never wipe each other
	const out = path.join( root, 'test/.shots/crash', ( process.env.CRASH_MODE === 'printed' ? 'printed' : 'finished' ) + ( process.env.CRASH_FAST ? '-fast' : '' ) );
	fs.mkdirSync( out, { recursive: true } );
	for ( const f of fs.readdirSync( out ) ) if ( /\.png$/.test( f ) ) fs.rmSync( path.join( out, f ) );
	await page.setViewportSize( { width: 960, height: 600 } );
	const checks = [];
	const check = ( name, pass, detail = '' ) => checks.push( { name, pass: !! pass, detail: String( detail ) } );
	const finish = () => page.evaluate( ( c ) => { window.__result = { checks: c }; }, checks );
	const mark = ( s ) => console.log( `[${ new Date().toISOString().slice( 11, 19 ) }] ${ s }` );
	const shot = ( file ) => page.screenshot( { path: path.join( out, file ) } );
	const ev = ( fn, arg ) => page.evaluate( fn, arg );

	// CRASH_ONLY=tail41,nose37 limits the cases; CRASH_FAST=1 shoots a short strip and skips the sheets (iteration only, the checks that need the full strip then fail)
	const only = ( process.env.CRASH_ONLY || '' ).split( ',' ).filter( Boolean ), fast = !! process.env.CRASH_FAST;
	const mode = process.env.CRASH_MODE === 'printed' ? '&mode=printed' : '';
	const CASES = [ [ 'side10', 'case=side10' ], [ 'nose37', 'case=nose37' ], [ 'tail41', 'case=tail41' ] ].filter( ( c ) => ! only.length || only.includes( c[ 0 ] ) );
	for ( const [ name, query0 ] of CASES ) {

		const query = query0 + mode;

		mark( 'case ' + name );
		await page.goto( `http://127.0.0.1:${ PORT }/test/crash.html?${ query }` );
		await page.waitForFunction( () => window.__ready || ( window.__result && window.__result.error ), null, { timeout: 400000 } );
		const fatal = await ev( () => window.__result );
		if ( fatal ) { check( name + ': page boot', false, fatal.error ); await finish(); return; }
		const info = await ev( () => window.__info );
		check( `${ name }: ballistic landing produced a breakup`, info.hasBreakup, info.summary );
		if ( ! info.hasBreakup ) continue;
		const landing = info.fail.find( ( f ) => f.type === 'landingDamage' );
		check( `${ name }: landingDamage failure says what broke`, !! landing && /\d+ m\/s/.test( landing.message ), landing && landing.message );
		const res = await ev( () => window.__crash.res() );
		const t0 = await ev( () => window.__crash.contact() );
		await ev( ( t ) => window.__crash.seek( t ), t0 - 0.2 );

		// the strip: 52 frames at 30 fps, -0.2 s to +1.5 s
		const files = [], reports = [], stamps = [];
		for ( let i = 0; i < ( fast ? 12 : 52 ); i ++ ) {

			if ( i ) await ev( ( n ) => window.__crash.frame( n ), fast ? 6 : 2 );
			const rp = await ev( () => window.__crash.report() );
			reports.push( rp );
			const f = `${ name }_f${ String( i ).padStart( 2, '0' ) }.png`;
			await shot( f );
			files.push( f ); stamps.push( ( - 0.2 + i / 30 ).toFixed( 2 ) );

		}

		const act = reports.filter( ( r ) => r.active );
		const dent = res.maxDepth + 0.006;
		check( `${ name }: breakup active from contact`, act.length >= 45, `${ act.length } of 52 frames` );
		check( `${ name }: no fragment below the soil surface by more than the dent`, act.every( ( r ) => r.lowest > r.groundY - dent ), `deepest ${ Math.min( ...act.map( ( r ) => r.lowest - r.groundY ) ).toFixed( 4 ) } m, dent ${ res.maxDepth.toFixed( 4 ) } m` );
		check( `${ name }: no NaN in any pose`, reports.every( ( r ) => ! r.bad && ( ! r.poses || r.poses.every( ( p ) => p.every( Number.isFinite ) ) ) ) );
		check( `${ name }: fragment count matches the physics`, act.every( ( r ) => r.fragmentsShown === res.fragmentCount ), `shown ${ act[ act.length - 1 ].fragmentsShown } physics ${ res.fragmentCount }` );
		check( `${ name }: energy closes within 1 %`, Math.abs( res.closure ) < 0.01, `${ ( res.closure * 100 ).toFixed( 3 ) } %` );
		check( `${ name }: the physics ends with every fragment at rest`, res.atRest, `tEnd ${ res.tEnd.toFixed( 2 ) } s` );
		const peakLines = await ev( () => window.__crash.pieceInfo() );
		console.log( `${ name }: ${ res.text } | peak ${ res.peakForce.toFixed( 0 ) } N depth ${ ( res.maxDepth * 1000 ).toFixed( 0 ) } mm | ${ peakLines.length } pieces: ${ peakLines.join( '; ' ) }` );

		// to rest, then the wide still and the jitter test
		await ev( ( t ) => window.__crash.frame( t ), Math.max( 5, Math.ceil( ( res.tEnd - 1.5 ) * 60 ) ) );
		const r1 = await ev( () => window.__crash.report() );
		await shot( `${ name }_rest.png` );
		await ev( () => window.__crash.frame( 40 ) );
		const r2 = await ev( () => window.__crash.report() );
		const drift = Math.max( 0, ...r1.poses.map( ( p, i ) => Math.max( ...p.map( ( v, k ) => Math.abs( v - r2.poses[ i ][ k ] ) ) ) ) );
		check( `${ name }: fragments at rest stop moving (no jitter)`, drift < 1e-5, `max pose change over 0.67 s ${ drift.toExponential( 2 ) }` );
		check( `${ name }: rest pose not below the soil by more than the dent`, r1.lowest > r1.groundY - dent, `${ ( r1.lowest - r1.groundY ).toFixed( 4 ) } m` );
		const vis = await ev( () => window.__crash.inFrame() );
		console.log( `${ name }: in frame ${ vis.n } of ${ res.fragmentCount }: ${ JSON.stringify( vis.seen ) }` );
		check( `${ name }: every physics fragment that stays within 4 m of the impact is in frame (count set by the physics)`, vis.nearN === vis.nearTotal && vis.nearTotal >= 1, `${ vis.nearN } of ${ vis.nearTotal } fragments within 4 m in frame, ${ vis.n } of ${ res.fragmentCount } overall` );

		// crack faces, crush and crater from close in with the grass hidden
		await ev( () => window.__crash.hideGrass( true ) );
		const shots = await ev( () => window.__crash.shots() );
		const closeFiles = [];
		for ( const s of shots ) {

			await ev( ( a ) => window.__crash.setCam( a ), s );
			await ev( () => window.__crash.frame( 2 ) );
			const f = `${ name }_${ s.name }.png`;
			await shot( f ); closeFiles.push( f );

		}

		await ev( () => window.__crash.hideGrass( false ) );
		// the app's own cameras: what a player sees. The debris must cover real pixels, measured by rendering the same frame with
		// every piece, the divot and the ejecta hidden and counting the pixels that changed.
		// ground camera: a fresh load with the app camera live from the first frame of the real flight; measured 3 s after contact
		// (dust, spray and flying pieces in the air) and again once everything has settled. The chase camera is measured settled.
		const measure = async ( cam, label, live ) => {

			if ( ! live ) await ev( ( c ) => window.__crash.appCam( true, c ), cam );
			if ( label === 'settled' ) await ev( () => window.__crash.frame( 150 ) );
			await ev( () => window.__crash.still( 4 ) );
			const info = await ev( () => window.__crash.camInfo() );
			const tag = `${ name }_app_${ cam }_${ label }`;
			const bufA = await page.screenshot( { path: path.join( out, `${ tag }.png` ) } );
			await ev( () => window.__crash.hideDebris( true ) );
			await ev( () => window.__crash.still( 4 ) );
			const bufB = await page.screenshot( { path: path.join( out, `${ tag }_nodebris.png` ) } );
			await ev( () => window.__crash.hideDebris( false ) );
			const frac = await ev( async ( [ a, b ] ) => {

				const load = async ( x ) => { const bm = await createImageBitmap( await ( await fetch( 'data:image/png;base64,' + x ) ).blob() ); const c = new OffscreenCanvas( bm.width, bm.height ); const g = c.getContext( '2d' ); g.drawImage( bm, 0, 0 ); return g.getImageData( 0, 0, bm.width, bm.height ); };
				const A = await load( a ), B = await load( b );
				let n = 0;
				for ( let i = 0; i < A.data.length; i += 4 ) if ( Math.max( Math.abs( A.data[ i ] - B.data[ i ] ), Math.abs( A.data[ i + 1 ] - B.data[ i + 1 ] ), Math.abs( A.data[ i + 2 ] - B.data[ i + 2 ] ) ) > 30 ) n ++;
				return n / ( A.width * A.height );

			}, [ bufA.toString( 'base64' ), bufB.toString( 'base64' ) ] );
			console.log( `${ name }: ${ cam } camera ${ label }: fov ${ info.fov.toFixed( 1 ) } deg at ${ info.dist.toFixed( 1 ) } m, subject ${ info.framing ? info.framing.len.toFixed( 2 ) : '-' } m, debris covers ${ ( frac * 100 ).toFixed( 2 ) } % of the frame` );
			return { frac, info };

		};

		{
			const m = await measure( 'chase', 'settled', false );
			check( `${ name }: debris covers at least 1.5 % of the chase camera frame (pixel diff against the frame with the debris hidden)`, m.frac >= 0.015, `${ ( m.frac * 100 ).toFixed( 2 ) } %, fov ${ m.info.fov.toFixed( 1 ) }` );
		}

		await page.goto( `http://127.0.0.1:${ PORT }/test/crash.html?${ query }&app=1` );
		await page.waitForFunction( () => window.__ready || ( window.__result && window.__result.error ), null, { timeout: 400000 } );
		await ev( ( t ) => window.__crash.seek( t ), t0 - 0.2 );
		// the dust, seen the way the player sees it (the strip camera is too close for the smoke solver, which fades puffs inside 0.8 m)
		const dustFiles = [];
		for ( const [ k, n ] of [ [ 'c00', 12 ], [ 'c02', 12 ], [ 'c05', 18 ], [ 'c09', 24 ], [ 'c15', 36 ], [ 'c23', 48 ] ] ) {

			await ev( ( m ) => window.__crash.frame( m ), n );
			await ev( () => window.__crash.still( 2 ) );
			const f = `${ name }_dust_${ k }.png`; await shot( f ); dustFiles.push( f );

		}

		await ev( () => window.__crash.frame( 42 ) );
		{
			const m = await measure( 'ground', 'at3s', true );
			console.log( `${ name }: ground camera 3 s after contact covers ${ ( m.frac * 100 ).toFixed( 2 ) } % of the frame (reported, not asserted)` );
			const ctr = await ev( () => window.__crash.debrisCentre() );
			check( `${ name }: 3 s after contact the debris centre is inside the centre 40 % of the ground frame`, ctr.ok, `ndc ${ ctr.x.toFixed( 2 ) }, ${ ctr.y.toFixed( 2 ) }` );
			const appVis = await ev( () => window.__crash.inFrame() );
			check( `${ name }: the app ground camera keeps the debris in frame`, appVis.nearN === appVis.nearTotal, `${ appVis.nearN } of ${ appVis.nearTotal } near fragment centres on screen` );
			const m2 = await measure( 'ground', 'settled', true );
			console.log( `${ name }: ground camera settled coverage ${ ( m2.frac * 100 ).toFixed( 2 ) } % (reported, grazing view)` );
		}

		await ev( () => window.__crash.appCam( false ) );
		const errs = await ev( () => window.__crash.errors() );
		check( `${ name }: zero console errors`, errs.length === 0, errs.slice( 0, 3 ).join( ' | ' ) );

		// contact sheets: 18 frames per sheet, 6 x 3, labelled with the time to impact
		const sctx = await page.context().browser().newContext();
		for ( let s = 0; ! fast && s * 18 < files.length; s ++ ) {

			const sl = files.slice( s * 18, s * 18 + 18 );
			const cells = sl.map( ( f, k ) => `<div style="position:relative;height:200px;overflow:hidden"><img src="data:image/png;base64,${ fs.readFileSync( path.join( out, f ) ).toString( 'base64' ) }" style="width:320px;height:200px;object-fit:cover;display:block"><span style="position:absolute;left:4px;top:4px;color:#fff;font:12px monospace;background:#0008;padding:1px 3px">#${ s * 18 + k } t=${ stamps[ s * 18 + k ] }</span></div>` );
			const sp = await sctx.newPage();
			await sp.setViewportSize( { width: 1920, height: 600 } );
			await sp.setContent( `<body style="margin:0;background:#111;display:grid;grid-template-columns:repeat(6,320px);grid-auto-rows:200px;gap:0;line-height:0">${ cells.join( '' ) }</body>` );
			await sp.waitForTimeout( 400 );
			await sp.screenshot( { path: path.join( out, `${ name }_sheet_${ s + 1 }.png` ), clip: { x: 0, y: 0, width: 1920, height: 600 } } );
			await sp.close();

		}

		await sctx.close();
		for ( const f of files ) fs.rmSync( path.join( out, f ) ); // the strips live in the sheets
		mark( `${ name } done; close-ups: ${ closeFiles.join( ', ' ) }` );

	}

	await finish();

}
