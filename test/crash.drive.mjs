// Crash suite: flies the sample rocket into the ground ballistic, captures 30 frames at 60 fps from 0.1 s before contact
// through 1.5 s after, plus a still of the debris at rest, and checks every frame. Contact sheets: test/.shots/crash/.
import fs from 'node:fs';
import path from 'node:path';
export const timeoutMs = 600000;

export default async function drive( page, { root } ) {

	const out = path.join( root, 'test/.shots/crash' );
	fs.mkdirSync( out, { recursive: true } );
	for ( const f of fs.readdirSync( out ) ) if ( /\.png$/.test( f ) ) fs.rmSync( path.join( out, f ) );
	await page.setViewportSize( { width: 960, height: 600 } );
	await page.waitForFunction( () => window.__ready || window.__result, null, { timeout: 300000 } );
	const checks = [];
	const check = ( name, pass, detail = '' ) => checks.push( { name, pass: !! pass, detail: String( detail ) } );
	const fatal = await page.evaluate( () => window.__result );
	if ( fatal ) { await page.evaluate( ( r ) => { window.__result = r; }, fatal ); return; }
	const info = await page.evaluate( () => window.__info );
	check( 'ballistic landing produced a breakup', info.hasBreakup, JSON.stringify( info ) );
	if ( ! info.hasBreakup ) { await page.evaluate( ( c ) => { window.__result = { checks: c }; }, checks ); return; }
	const landing = info.fail.find( ( f ) => f.type === 'landingDamage' );
	check( 'landingDamage failure reports what broke in words', !! landing && /\d+ m\/s/.test( landing.message || '' ), landing && landing.message );
	const res = await page.evaluate( () => window.__crash.res() );
	const t0 = await page.evaluate( () => window.__crash.contact() );
	await page.evaluate( ( t ) => window.__crash.seek( t ), t0 - 0.1 );

	const frames = [];
	const reports = [];
	let prev = null;
	for ( let i = 0; i < 30; i ++ ) {

		// 30 frames from -0.1 s to +1.5 s: uneven spacing (60 fps steps, 3 per capture at the end) so the impact is dense
		const n = i === 0 ? 0 : ( i < 8 ? 1 : i < 16 ? 2 : 5 );
		if ( n ) await page.evaluate( ( k ) => window.__crash.frame( k ), n );
		const rp = await page.evaluate( () => window.__crash.report() );
		reports.push( rp );
		const file = path.join( out, `frame_${ String( i ).padStart( 2, '0' ) }.png` );
		await page.screenshot( { path: file } );
		frames.push( file );
		prev = rp;

	}

	const last = reports[ reports.length - 1 ];
	const started = reports.filter( ( r ) => r.active );
	check( 'breakup became active at contact', started.length >= 20, `${ started.length } active frames` );
	const dent = res.maxDepth + 0.006;
	const act = started;
	check( 'no fragment below the ground on any frame', act.every( ( r ) => r.lowest > r.groundY - dent ), `min height above ground ${ Math.min( ...act.map( ( r ) => r.lowest - r.groundY ) ).toFixed( 4 ) } m, soil dent ${ res.maxDepth.toFixed( 4 ) } m` );
	check( 'no NaN in any pose', act.every( ( r ) => r.bad === 0 && Number.isFinite( r.lowest ) ) && reports.every( ( r ) => ! r.bad ) );
	check( 'fragment count matches the physics result', act.every( ( r ) => r.fragmentsShown === res.fragmentCount ), `shown ${ last.fragmentsShown } physics ${ res.fragmentCount }` );
	check( 'the physics ends with every fragment at rest', res.atRest, `tEnd ${ res.tEnd.toFixed( 2 ) } s` );
	check( 'energy closes within 1 %', Math.abs( res.closure ) < 0.01, `${ ( res.closure * 100 ).toFixed( 3 ) } %` );

	// the still: run to rest and capture
	await page.evaluate( ( t ) => window.__crash.frame( Math.ceil( t * 60 ) ), Math.min( res.tEnd, 12 ) );
	const rest = await page.evaluate( () => window.__crash.report() );
	const restFile = path.join( out, 'debris_at_rest.png' );
	await page.screenshot( { path: restFile } );
	for ( const [ name, d, up, side ] of [ [ 'closeup_a', 0.35, 0.12, 0 ], [ 'closeup_b', 0.3, 0.1, 1.6 ], [ 'closeup_c', 0.28, 0.2, - 1.2 ] ] ) {

		await page.evaluate( ( a ) => window.__crash.look( ...a ), [ d, up, side ] );
		await page.evaluate( () => window.__crash.frame( 3 ) );
		await page.screenshot( { path: path.join( out, name + '.png' ) } );

	}

	console.log( ( await page.evaluate( () => window.__crash.pieceInfo() ) ).join( '\n' ) );
	const rest2 = await page.evaluate( async () => { await window.__crash.frame( 30 ); return window.__crash.report(); } );
	check( 'fragments are still at rest (no jitter)', Math.abs( rest2.lowest - rest.lowest ) < 1e-6 && rest.bad === 0, `lowest ${ rest.lowest.toFixed( 5 ) } then ${ rest2.lowest.toFixed( 5 ) }` );
	check( 'the rest pose is above the ground', rest.lowest > rest.groundY - dent, `${ ( rest.lowest - rest.groundY ).toFixed( 4 ) } m` );
	const errs = await page.evaluate( () => window.__crash.errors() );
	check( 'zero console errors', errs.length === 0, errs.slice( 0, 3 ).join( ' | ' ) );

	// contact sheets: 3 sheets of 10 frames (5 x 2), labelled with the frame number
	const sheets = [];
	for ( let s = 0; s < 3; s ++ ) {

		const imgs = frames.slice( s * 10, s * 10 + 10 ).map( ( f ) => 'data:image/png;base64,' + fs.readFileSync( f ).toString( 'base64' ) );
		const sctx = await page.context().browser().newContext(), sp = await sctx.newPage();
		await sp.setViewportSize( { width: 1600, height: 760 } );
		await sp.setContent( `<body style="margin:0;background:#111;display:grid;grid-template-columns:repeat(5,320px);gap:0;grid-auto-rows:200px;line-height:0">${ imgs.map( ( u, k ) => `<div style="position:relative;height:200px;overflow:hidden"><img src="${ u }" style="width:320px;height:200px;object-fit:cover;display:block"><span style="position:absolute;left:4px;top:4px;color:#fff;font:12px monospace;background:#0008;padding:1px 3px">#${ s * 10 + k }</span></div>` ).join( '' ) }</body>` );
		await sp.waitForTimeout( 400 );
		const f = path.join( out, `sheet_${ s + 1 }.png` );
		await sp.screenshot( { path: f, clip: { x: 0, y: 0, width: 1600, height: 400 } } );
		await sctx.close();
		sheets.push( f );

	}

	check( 'contact sheets written', sheets.every( ( f ) => fs.existsSync( f ) ), sheets.join( ', ' ) );
	await page.evaluate( ( c ) => { window.__result = { checks: c }; }, checks );

}
