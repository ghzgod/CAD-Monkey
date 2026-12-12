// Screenshots of the town around the launch field, from several eyes placed directly through window.__tw.
//
//   node test/town_shots.mjs <port>
//
// Needs a server already running on that port ( npm run build && npx vite preview --port 5191 --strictPort --host 127.0.0.1 ).
// Output: ~/Desktop/Claude_In_Progress/cad_monkey/render_check/town_*.png. Also prints the town stats and the frame cost.
import fs from 'node:fs';
import os from 'node:os';

const port = process.argv[ 2 ];
if ( ! port ) { console.error( 'usage: node test/town_shots.mjs <port>' ); process.exit( 2 ); }
const PW = process.env.PLAYWRIGHT || os.homedir() + '/.npm/_npx/9833c18b2d85bc59/node_modules/playwright/index.mjs';
const { chromium } = await import( PW );
const out = os.homedir() + '/Desktop/Claude_In_Progress/cad_monkey/render_check';
fs.mkdirSync( out, { recursive: true } );
const errors = [];

const browser = await chromium.launch( { headless: true, args: [ '--enable-unsafe-webgpu', '--enable-features=Vulkan,WebGPU', '--use-angle=metal' ] } );
const page = await browser.newPage( { viewport: { width: Number( process.env.VW || 1280 ), height: Number( process.env.VH || 800 ) }, deviceScaleFactor: Number( process.env.DSF || 1 ) } );
page.on( 'console', ( m ) => { if ( m.type() === 'error' ) errors.push( 'console: ' + m.text().slice( 0, 300 ) ); } );
page.on( 'pageerror', ( e ) => errors.push( 'pageerror: ' + String( e ).slice( 0, 400 ) ) );
await page.addInitScript( () => { const sub = GPUQueue.prototype.submit; GPUQueue.prototype.submit = function ( ...a ) { window.__q = this; return sub.apply( this, a ); }; } );
await page.goto( `http://127.0.0.1:${ port }/` );
await page.click( '[data-a="sample"]' );
await page.click( '[data-a="field"]' );
await page.waitForSelector( 'canvas[data-ready]', { timeout: 240000 } );
await page.waitForTimeout( 2500 );

console.log( 'town', JSON.stringify( await page.evaluate( () => window.__tw && window.__tw.town ? window.__tw.town.stats : null ) ) );

// z-up metres, absolute ( origin 0 ): eye and target; the frame wrapper replaces the app's own camera
const place = ( eye, target, fov = 0.9, ortho = false ) => page.evaluate( ( [ e, t, f, o ] ) => {

	const tw = window.__tw;
	if ( ! tw._orig ) tw._orig = tw.render.bind( tw );
	tw.render = ( v ) => { window.__v = v; return tw._orig( { ...v, eye: e, target: t, origin: [ 0, 0, 0 ], up: o ? [ 0, 1, 0 ] : [ 0, 0, 1 ], fov: f } ); };

}, [ eye, target, fov, ortho ] );

const SHOTS = [
	[ 'air_over_yard', [ 0, - 20, 120 ], [ - 500, 120, 5 ], 1.0 ],
	[ 'air_west', [ - 250, 40, 150 ], [ - 700, 250, 0 ], 1.0 ],
	[ 'street_road', [ - 150, - 43, 1.7 ], [ - 380, - 44, 3 ], 0.95 ],
	[ 'street_road_town', [ - 608, 240, 1.7 ], [ - 700, 262, 3 ], 0.95 ],
	[ 'street_road_east', [ 20, - 41, 1.7 ], [ 230, - 43, 2 ], 0.95 ],
	[ 'sr99_main', [ - 440, 20, 1.7 ], [ - 520, 400, 3 ], 0.95 ],
	[ 'sr99_town', [ - 600, 560, 40 ], [ - 640, 760, 2 ], 1.0 ],
	[ 'topdown_registration', [ - 450, 0, 700 ], [ - 450, 0.001, 0 ], 0.45, true ],
	[ 'topdown_town', [ - 650, 250, 450 ], [ - 650, 250.001, 0 ], 0.5, true ],
];

for ( const [ name, eye, target, fov, ortho ] of SHOTS ) {

	await place( eye, target, fov, ortho );
	await page.waitForTimeout( 2500 );
	await page.screenshot( { path: `${ out }/town_${ name }.png` } );
	console.log( 'shot', name );

}

// frame cost: mean frame time over 3 s looking at the densest street, with and without the town in the scene
// unthrottled: render back to back and wait for the queue each time, so the vsync cap does not hide the cost
const bench = async ( label ) => {

	const free = await page.evaluate( async () => {

		const tw = window.__tw; for ( let i = 0; i < 20; i ++ ) { tw.render( window.__v ); await window.__q.onSubmittedWorkDone(); }
		const t0 = performance.now(), N = 200;
		for ( let i = 0; i < N; i ++ ) { tw.render( window.__v ); await window.__q.onSubmittedWorkDone(); }
		return ( performance.now() - t0 ) / N;

	} );
	console.log( 'unthrottled frame ms', label, free.toFixed( 2 ) );
	return free;

};
const benchRaf = async ( label ) => {

	const ms = await page.evaluate( () => new Promise( ( res ) => {

		let n = 0; const t0 = performance.now();
		const f = () => { n ++; if ( performance.now() - t0 > 3000 ) res( ( performance.now() - t0 ) / n ); else requestAnimationFrame( f ); };
		requestAnimationFrame( f );

	} ) );
	console.log( 'frame ms', label, ms.toFixed( 2 ) );
	return ms;

};

// GPU-bound view: 80 m up over the yard looking across the town, fixed full render scale, 2x pixel density
await page.evaluate( () => { const t = window.__tw; t.quality.auto = false; t.setRenderScale( 1 ); } );
await place( [ 0, - 20, 80 ], [ - 500, 120, 5 ], 1.0 );
await page.waitForTimeout( 2000 );
const on = await bench( 'town + town trees' );
await page.evaluate( () => { const t = window.__tw; t.townTreesOn = false; t.place( t.trees ); } );
await page.waitForTimeout( 1500 );
const noTrees = await bench( 'town, no town trees' );
await page.evaluate( () => { window.__tw.town.group.visible = false; } );
await page.waitForTimeout( 800 );
const off = await bench( 'no town at all' );
await page.evaluate( () => { const t = window.__tw; t.town.group.visible = true; t.townTreesOn = true; t.place( t.trees ); } );
console.log( 'photo tree instances', await page.evaluate( () => window.__tw.vegetation.photoTrees.count ) );
console.log( 'town trees cost ms', ( on - noTrees ).toFixed( 2 ), 'town geometry cost ms', ( noTrees - off ).toFixed( 2 ) );

console.log( errors.length ? 'ERRORS\n' + errors.join( '\n' ) : 'no console errors' );
await browser.close();
