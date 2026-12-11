// Slicer viewport tests, headless Chrome WebGPU: TEST_PORT=5206 node test/run.mjs viewer
// Query: ?falcon=0 skips the 2.66 M triangle Falcon 9. Screenshots go to test/.shots/viewer/ through viewer.drive.mjs.
import '../src/ui/app.css';
import { SlicerView } from '../src/viewer/SlicerView.js';
import { importFiles, deriveSpec, problemKey } from '../src/import/index.js';

const checks = [];
window.__live = checks;
const q = new URLSearchParams( location.search );
const check = ( name, pass, detail ) => { checks.push( { name, pass: !! pass, detail } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
const I4 = () => new Float32Array( [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ] );
const raf2 = () => new Promise( ( r ) => requestAnimationFrame( () => requestAnimationFrame( r ) ) );

function lathe( profile, seg = 72 ) {

	// profile: [ [ y, r ], ... ] bottom to top; smooth normals from the profile tangent
	const pos = [], nor = [], idx = [];
	for ( let i = 0; i < profile.length; i ++ ) {

		const a = profile[ Math.max( 0, i - 1 ) ], b = profile[ Math.min( profile.length - 1, i + 1 ) ];
		const dy = b[ 0 ] - a[ 0 ], dr = b[ 1 ] - a[ 1 ];
		const l = Math.hypot( dy, dr ) || 1;
		const ny = - dr / l, nr = dy / l; // outward in ( y, r )
		for ( let j = 0; j <= seg; j ++ ) {

			const ph = j / seg * Math.PI * 2, c = Math.cos( ph ), s = Math.sin( ph );
			pos.push( profile[ i ][ 1 ] * c, profile[ i ][ 0 ], profile[ i ][ 1 ] * s );
			nor.push( nr * c, ny, nr * s );

		}

	}

	for ( let i = 0; i < profile.length - 1; i ++ ) for ( let j = 0; j < seg; j ++ ) {

		const a = i * ( seg + 1 ) + j, b = a + 1, c = a + seg + 1, d = c + 1;
		idx.push( a, c, b, b, c, d );

	}

	return { positions: new Float32Array( pos ), normals: new Float32Array( nor ), indices: new Uint32Array( idx ) };

}

function prism( poly, thick ) {

	// extrude a convex polygon in the xy plane by +-thick / 2 along z, flat normals
	const pos = [], nor = [], idx = [];
	const add = ( vs, n ) => { const b = pos.length / 3; for ( const v of vs ) { pos.push( ...v ); nor.push( ...n ); } for ( let k = 1; k < vs.length - 1; k ++ ) idx.push( b, b + k, b + k + 1 ); };
	const h = thick / 2;
	add( poly.map( ( p ) => [ p[ 0 ], p[ 1 ], h ] ), [ 0, 0, 1 ] );
	add( poly.map( ( p ) => [ p[ 0 ], p[ 1 ], - h ] ).reverse(), [ 0, 0, - 1 ] );
	for ( let i = 0; i < poly.length; i ++ ) {

		const a = poly[ i ], b = poly[ ( i + 1 ) % poly.length ];
		const e = [ b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ] ];
		const l = Math.hypot( ...e );
		add( [ [ a[ 0 ], a[ 1 ], - h ], [ b[ 0 ], b[ 1 ], - h ], [ b[ 0 ], b[ 1 ], h ], [ a[ 0 ], a[ 1 ], h ] ], [ e[ 1 ] / l, - e[ 0 ] / l, 0 ] );

	}

	return { positions: new Float32Array( pos ), normals: new Float32Array( nor ), indices: new Uint32Array( idx ) };

}

function mkPart( id, name, role, g, assembled = I4(), display = I4() ) {

	return { id, name, role, triCount: g.indices.length / 3, ...g, display, assembled, confidence: 1, volume: 0, area: 0, centroid: [ 0, 0, 0 ], symmetry: null, flight: { removed: false, hinge: null } };

}

function rotY( a, x = 0, y = 0, z = 0 ) {

	const c = Math.cos( a ), s = Math.sin( a );
	return new Float32Array( [ c, 0, - s, 0, 0, 1, 0, 0, s, 0, c, 0, x, y, z, 1 ] );

}

function smallRocket() {

	const R = 0.03;
	const body = lathe( [ [ 0, R ], [ 0.002, R ], [ 0.4, R ], [ 0.4, R * 0.999 ] ] );
	const nose = lathe( Array.from( { length: 24 }, ( _, i ) => { const t = i / 23; return [ 0.4 + 0.16 * t, R * Math.sqrt( Math.max( 0, 1 - t * t ) ) ]; } ) );
	const finPoly = [ [ R * 0.98, 0 ], [ R * 0.98, 0.11 ], [ R + 0.055, 0.04 ], [ R + 0.055, 0.0 ] ].map( ( p ) => [ p[ 0 ], p[ 1 ] ] );
	const fin = prism( finPoly, 0.003 );
	const parts = [ mkPart( 'body', 'Body tube', 'body', body, I4(), rotY( 0, 0, 0, 0 ) ), mkPart( 'nose', 'Nose cone', 'nose', nose ) ];
	for ( let k = 0; k < 3; k ++ ) {

		const p = mkPart( 'fin' + k, 'Fin ' + ( k + 1 ), 'fin', fin, rotY( k * 2 * Math.PI / 3 ), new Float32Array( [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.14 + k * 0.1, 0, 0.12, 1 ] ) );
		p.symmetry = { n: 3, index: k };
		parts.push( p );

	}

	return { fileHash: 'generated', fileName: 'generated.stl', unitScale: 1, parts, ignored: [], problems: [], fixes: [], spec: { length: 0.56, refRadius: R, print: { layerHeight: 0.0002 } } };

}


// ---------------------------------------------------------------- helpers

const canvas = document.getElementById( 'c' );
let view;
const bytesOf = async ( url ) => new Uint8Array( await ( await fetch( url ) ).arrayBuffer() );
const loadModel = async ( url ) => importFiles( [ { name: url.split( '/' ).pop(), bytes: await bytesOf( url ) } ], { usePreset: false } );
const diff = ( a, b ) => { let n = 0; for ( let i = 0; i < a.data.length; i += 4 ) if ( a.data[ i ] !== b.data[ i ] || a.data[ i + 1 ] !== b.data[ i + 1 ] || a.data[ i + 2 ] !== b.data[ i + 2 ] ) n ++; return n; };
const aspect = () => view.outW / view.outH;
const ndc = ( p ) => view.cam.project( p, aspect() );
const inView = ( p, m = 0 ) => { const s = ndc( p ); return !! s && Math.abs( s[ 0 ] ) <= 1 - m && Math.abs( s[ 1 ] ) <= 1 - m; };
const cssOf = ( p ) => { const r = canvas.getBoundingClientRect(), s = ndc( p ); return [ r.left + ( s[ 0 ] * 0.5 + 0.5 ) * r.width, r.top + ( 0.5 - s[ 1 ] * 0.5 ) * r.height ]; };
const boxCentre = ( b ) => [ ( b[ 0 ] + b[ 3 ] ) / 2, ( b[ 1 ] + b[ 4 ] ) / 2, ( b[ 2 ] + b[ 5 ] ) / 2 ];
const corners = ( b ) => Array.from( { length: 8 }, ( _, c ) => [ b[ c & 1 ? 3 : 0 ], b[ c & 2 ? 4 : 1 ], b[ c & 4 ? 5 : 2 ] ] );
const drawn = ( cap ) => { let n = 0; for ( let y = 0; y < cap.height; y += 2 ) { const r = ( y * cap.width ) * 4; for ( let x = 1; x < cap.width; x += 2 ) { const i = r + x * 4, j = r; if ( Math.abs( cap.data[ i ] - cap.data[ j ] ) + Math.abs( cap.data[ i + 1 ] - cap.data[ j + 1 ] ) + Math.abs( cap.data[ i + 2 ] - cap.data[ j + 2 ] ) > 24 ) n ++; } } return n / ( cap.width * cap.height / 4 ); };
const centreOfEnt = ( id ) => boxCentre( view._ent.find( ( e ) => e.part.id === id ).box );

// shots: the page asks the driver ( viewer.drive.mjs ) for a viewport and a screenshot of the real page
let shotId = 0;
const fullscreen = () => { canvas.style.cssText = 'display:block;position:fixed;inset:0;width:100vw;height:100vh'; };
window.__prep = async () => { view.resize(); await view.redraw(); await raf2(); };
async function setViewport( w, h ) { const id = ++ shotId; window.__want = { id, name: null, w, h }; while ( window.__got !== id ) await sleep( 25 ); }
async function shoot( name, w, h ) { const id = ++ shotId; window.__want = { id, name, w, h }; while ( window.__got !== id ) await sleep( 25 ); }
const setTheme = async ( t ) => { document.documentElement.dataset.theme = t; await sleep( 30 ); };

// stand-in for the app's "Can it fly?" list: same markup and data attributes, same fix path
const listEl = document.getElementById( 'left-body' );
let cur = null;
function renderList() {

	listEl.innerHTML = cur.problems.map( ( pr, i ) => `<div class="prob ${ pr.severity }" data-act="problem" data-i="${ i }" data-code="${ pr.code }"><b>${ pr.message }</b><div class="btns">${ [ pr.fix, ...( pr.alternatives || [] ) ].filter( Boolean ).map( ( fx, k ) => `<button class="btn ${ k ? '' : 'primary' }" data-act="fix" data-i="${ i }" data-k="${ k }">fix ${ fx.kind }</button>` ).join( '' ) }</div></div>` ).join( '' );

}

listEl.addEventListener( 'click', ( e ) => {

	const t = e.target.closest( '[data-act]' );
	if ( ! t ) return;
	const i = + t.dataset.i;
	if ( t.dataset.act === 'problem' ) view.focusProblem( cur.problems[ i ], cur );
	else if ( t.dataset.act === 'fix' ) {

		e.stopPropagation();
		const fx = [ cur.problems[ i ].fix, ...( cur.problems[ i ].alternatives || [] ) ].filter( Boolean )[ + t.dataset.k ];
		cur.fixes = ( cur.fixes || [] ).filter( ( f ) => f.kind !== fx.kind );
		cur.fixes.push( JSON.parse( JSON.stringify( fx ) ) );
		view.highlight( [] );
		deriveSpec( cur );
		renderList();

	}

} );

const jointGap = ( F ) => {

	// nose side parts against the rest, by the centres of their boxes
	const L = cur.spec.length, ups = [], downs = [];
	for ( const e of view._ent ) { const c = boxCentre( e.box )[ 1 ] - view._shift[ 1 ]; if ( L - c < F.jointS ) ups.push( c ); else downs.push( c ); }
	return ups.length && downs.length ? Math.min( ...ups ) - Math.max( ...downs ) : NaN;

};

// ---------------------------------------------------------------- tests

async function main() {

	view = new SlicerView( canvas );
	await view.init();
	check( 'the viewer starts on the GPU', !! view.device );

	// ---- a small generated rocket, 1920 x 1080
	const small = smallRocket();
	await view.setModel( small, { layout: 'assembled' } );
	await view.redraw();
	{
		const a = await view.capture();
		await view.redraw();
		const b = await view.capture();
		check( 'two frames at the same camera are pixel identical', diff( a, b ) === 0, diff( a, b ) + ' pixels differ' );
		check( 'the frame draws the rocket and the plate', drawn( a ) > 0.008, ( drawn( a ) * 100 ).toFixed( 1 ) + ' % of pixels off the gradient' );
		view.cam.orbit( 0.45, 0.12 ); view.cam.update( 0 );
		await view.redraw();
		const c = await view.capture();
		await view.redraw();
		const d = await view.capture();
		check( 'an orbit frame is clean ( identical again, no noise )', diff( c, d ) === 0 && drawn( c ) > 0.008 && diff( a, c ) > 1000, diff( c, d ) + ' pixels differ between repeats' );
	}

	// ---- picking, sync CPU and the GPU id buffer
	{
		view.setLayout( 'assembled' ); view.cam.animateTo( { yaw: Math.PI / 4, pitch: 0.4 }, 0 ); view.frameModel(); await view.redraw();
		let allOk = true, detail = [];
		for ( const id of [ 'body', 'nose' ] ) {

			const [ x, y ] = cssOf( centreOfEnt( id ) );
			const s = view.pick( x, y ), g = await view.pickAsync( x, y );
			detail.push( id + ':' + s + '/' + g );
			if ( s !== id || g !== id ) allOk = false;

		}

		check( 'picking returns the right part id ( CPU ray and GPU id buffer agree )', allOk, detail.join( ' ' ) );
		check( 'picking empty space returns null', view.pick( 6, 6 ) === null && ( await view.pickAsync( 6, 6 ) ) === null );
	}

	// ---- layouts frame correctly
	for ( const layout of [ 'display', 'assembled', 'flight' ] ) {

		view.setLayout( layout ); await view.redraw();
		const act = view._ent.filter( ( e ) => e.active );
		const all = act.flatMap( ( e ) => corners( e.box ) );
		const inside = all.every( ( p ) => inView( p, 0 ) );
		const minY = Math.min( ...act.map( ( e ) => e.box[ 1 ] ) );
		// display centres the footprint; assembled and flight stand the rocket's axis ( the body tube ) at the plate centre
		const ref = layout === 'display' ? [ Math.min( ...act.map( ( e ) => e.box[ 0 ] ) ), Math.max( ...act.map( ( e ) => e.box[ 3 ] ) ), Math.min( ...act.map( ( e ) => e.box[ 2 ] ) ), Math.max( ...act.map( ( e ) => e.box[ 5 ] ) ) ] : ( ( bb ) => [ bb[ 0 ], bb[ 3 ], bb[ 2 ], bb[ 5 ] ] )( view._ent.find( ( e ) => e.part.id === 'body' ).box );
		const cx = ( ref[ 0 ] + ref[ 1 ] ) / 2, cz = ( ref[ 2 ] + ref[ 3 ] ) / 2;
		const half = view._plate.half;
		check( `layout ${ layout }: every part is in the frustum`, inside );
		check( `layout ${ layout }: rests on the plate, centred, plate is a 256 mm multiple`, Math.abs( minY ) < 1e-5 && Math.abs( cx ) < 1e-4 && Math.abs( cz ) < 1e-4 && Math.abs( ( half * 2 / 0.256 ) - Math.round( half * 2 / 0.256 ) ) < 1e-4, `minY ${ minY.toExponential( 1 ) } centre ${ cx.toFixed( 4 ) },${ cz.toFixed( 4 ) } plate ${ ( half * 2 * 1000 ).toFixed( 0 ) } mm` );

	}

	// ---- section cut
	{
		view.setLayout( 'assembled' ); view.cam.animateTo( { yaw: Math.PI / 4, pitch: 0.3 }, 0 ); view.frameModel(); await view.redraw();
		const off = await view.capture();
		view.setSection( true ); await view.redraw();
		const on = await view.capture();
		let warm = 0, warmOff = 0;
		for ( let i = 0; i < on.data.length; i += 4 ) { if ( on.data[ i ] > on.data[ i + 2 ] + 14 ) warm ++; if ( off.data[ i ] > off.data[ i + 2 ] + 14 ) warmOff ++; }
		const [ x, y ] = cssOf( centreOfEnt( 'body' ) );
		const s = view.pick( x, y ), g = await view.pickAsync( x, y );
		check( 'the section cut removes half and draws a cap', diff( off, on ) > 2000 && warm > warmOff + 300, `${ diff( off, on ) } pixels changed, ${ warm - warmOff } warm cap pixels` );
		check( 'picking respects the cut ( CPU and GPU agree )', s === g, s + '/' + g );
		view.setSection( false );
	}

	// ---- events and gestures
	{
		const removed = [], added = [];
		view.on( 'remove', ( e ) => removed.push( e.id ) );
		view.on( 'add', ( e ) => added.push( e.files ) );
		view.highlight( [ 'nose' ] );
		window.dispatchEvent( new KeyboardEvent( 'keydown', { key: 'Delete' } ) );
		check( 'Delete emits remove for the selected part', removed.length === 1 && removed[ 0 ] === 'nose', removed.join() );
		view.highlight( [] );
		window.dispatchEvent( new KeyboardEvent( 'keydown', { key: 'Delete' } ) );
		check( 'Delete with nothing selected does nothing', removed.length === 1 );
		let winDrop = 0;
		const wd = () => { winDrop ++; };
		window.addEventListener( 'drop', wd );
		const dt = new DataTransfer(); dt.items.add( new File( [ 'solid x' ], 'extra.stl' ) );
		canvas.dispatchEvent( new DragEvent( 'drop', { dataTransfer: dt, bubbles: true, cancelable: true } ) );
		window.removeEventListener( 'drop', wd );
		check( 'a file dropped on the viewport emits add and is not passed to the window', added.length === 1 && added[ 0 ].length === 1 && added[ 0 ][ 0 ].name === 'extra.stl' && winDrop === 0, `${ added.length } add, ${ winDrop } window drops` );
		window.dispatchEvent( new KeyboardEvent( 'keydown', { key: '2' } ) );
		await sleep( 450 );
		check( 'key 2 turns to the top view', view.cam.pitch > 1.5, 'pitch ' + view.cam.pitch.toFixed( 2 ) );
		window.dispatchEvent( new KeyboardEvent( 'keydown', { key: '0' } ) );
		await sleep( 450 );
		check( 'key 0 turns to the front view', Math.abs( view.cam.pitch ) < 0.05 && Math.abs( view.cam.yaw ) < 0.05, `yaw ${ view.cam.yaw.toFixed( 2 ) } pitch ${ view.cam.pitch.toFixed( 2 ) }` );
		window.dispatchEvent( new KeyboardEvent( 'keydown', { key: 'f' } ) );
		check( 'F frames everything', view._sceneBounds && inView( view._sceneBounds.centre, 0.5 ) );
	}

	// ---- problem focus on every fixture problem
	const fixtures = [ 'finless', 'nomount', 'nonose', 'plated', 'fused', 'exploded' ];
	for ( const name of fixtures ) {

		const probe = await loadModel( `/samples/generated/rocket_${ name }.stl` );
		for ( let i = 0; i < probe.problems.length; i ++ ) {

			cur = await loadModel( `/samples/generated/rocket_${ name }.stl` );
			const pr = cur.problems[ i ];
			const tag = `${ name }/${ pr.code }`;
			await view.setModel( cur, { layout: 'assembled' } );
			view.frameModel();
			renderList();
			listEl.querySelector( `.prob[data-i="${ i }"]` ).click();
			await sleep( 800 );
			await view.redraw();
			const F = view.focus;
			if ( ! F ) { check( `${ tag }: clicking the problem starts a focus`, false ); continue; }
			const f = pr.focus, L = cur.spec.length, pull = F.joint ? F.gap : 0;
			const yTop = L - f.s0 + view._shift[ 1 ] + pull, yBot = L - f.s1 + view._shift[ 1 ] - pull;
			const pts = [ F.anchor, [ F.anchor[ 0 ], yTop, F.anchor[ 2 ] ], [ F.anchor[ 0 ], yBot, F.anchor[ 2 ] ] ];
			const span = Math.abs( ndc( pts[ 1 ] )[ 1 ] - ndc( pts[ 2 ] )[ 1 ] ) / 2;
			check( `${ tag }: the camera frustum contains the focus`, pts.every( ( p ) => inView( p, 0 ) ), `span ${ ( span * 100 ).toFixed( 0 ) } % of the height` );
			const nGhost = view._ent.filter( ( e ) => e.ghost ).length, nFocus = view._ent.filter( ( e ) => F.ids.has( e.part.id ) ).length;
			check( `${ tag }: parts outside the focus are ghosted`, F.ids.size ? ( nGhost === view._ent.length - nFocus && nFocus > 0 ) : nGhost === 0, `${ nGhost } ghosted, ${ nFocus } in focus` );
			const el = document.querySelector( '.cm-callout.on' );
			const r = el && el.getBoundingClientRect();
			const a = cssOf( F.anchor );
			check( `${ tag }: the callout is visible, inside the viewport and clear of the focus point`, r && r.width > 100 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && getComputedStyle( el ).opacity === '1' && ! ( a[ 0 ] > r.left && a[ 0 ] < r.right && a[ 1 ] > r.top && a[ 1 ] < r.bottom ), r ? `${ Math.round( r.left ) },${ Math.round( r.top ) } ${ Math.round( r.width ) }x${ Math.round( r.height ) }` : 'no callout' );
			const gap1 = F.joint ? jointGap( F ) : 0;
			window.dispatchEvent( new KeyboardEvent( 'keydown', { key: 'Escape' } ) );
			await sleep( 80 );
			await view.redraw();
			const gap0 = F.joint ? jointGap( F ) : 0;
			check( `${ tag }: Esc restores the stack, the ghosts and the callout`, ! view.focus && view._ent.every( ( e ) => ! e.ghost ) && ! document.querySelector( '.cm-callout.on' ) && ( ! F.joint || gap1 - gap0 >= 1.2 * F.d * 0.9 ), F.joint ? `joint gap ${ ( gap0 * 1000 ).toFixed( 1 ) } to ${ ( gap1 * 1000 ).toFixed( 1 ) } mm` : 'no joint' );
			if ( F.joint ) check( `${ tag }: the joint gap opened`, gap1 - gap0 >= 0.6 * F.d, `${ ( ( gap1 - gap0 ) * 1000 ).toFixed( 1 ) } mm for a caliber of ${ ( F.d * 1000 ).toFixed( 1 ) } mm` );
			if ( pr.fix ) {

				listEl.querySelector( `.prob[data-i="${ i }"]` ).click();
				await sleep( 700 );
				const key = problemKey( pr );
				const btn = document.querySelector( '.cm-callout.on [data-act="fix"][data-k="0"]' );
				check( `${ tag }: the callout has the fix button`, !! btn );
				if ( btn ) {

					btn.click();
					await sleep( 150 );
					check( `${ tag }: the callout fix button applies the fix and the problem leaves the list`, ! cur.problems.some( ( p ) => problemKey( p ) === key ) && ! view.focus && ! document.querySelector( '.cm-callout.on' ), cur.problems.map( ( p ) => p.code ).join() || 'none left' );

				}

			}

		}

	}

	// ---- the Falcon 9, 2.66 M triangles
	let falcon = null;
	if ( q.get( 'falcon' ) !== '0' ) {

		const t0 = performance.now();
		falcon = await loadModel( '/samples/falcon9_crew_dragon.stl' );
		console.log( 'falcon import ' + ( ( performance.now() - t0 ) / 1000 ).toFixed( 1 ) + ' s' );
		cur = falcon;
		const t1 = performance.now();
		await view.setModel( falcon, { layout: 'display' } );
		const load = performance.now() - t1;
		check( 'falcon: 2.2 M triangles ( 2.66 M in the file, stray shells ignored ) load with no BVH build', view.stats.triangles > 2.0e6 && ! ( 'blas' in view ) && load < 8000, `${ Math.round( view.stats.triangles ) } triangles, ${ load.toFixed( 0 ) } ms to upload` );
		await view.redraw();
		const act = view._ent.filter( ( e ) => e.active );
		check( 'falcon display: the original layout lies on the plate', Math.abs( Math.min( ...act.map( ( e ) => e.box[ 1 ] ) ) ) < 1e-4 && act.flatMap( ( e ) => corners( e.box ) ).every( ( p ) => inView( p, 0 ) ), `plate ${ ( view._plate.half * 2 ).toFixed( 3 ) } m` );
		for ( const layout of [ 'display', 'assembled' ] ) {

			view.setLayout( layout ); await view.redraw();
			const b = await view.benchmark( 90, 0.03 );
			check( `falcon ${ layout }: orbit at 60 fps at 1080p`, b.msPerFrame <= 16.7, `${ b.msPerFrame.toFixed( 2 ) } ms per frame ( ${ b.fps.toFixed( 0 ) } fps ), ${ canvas.width }x${ canvas.height }` );

		}

		view.setLayout( 'assembled' ); view.frameModel(); await view.redraw();
		const [ cx, cy ] = cssOf( view._sceneBounds.centre );
		const t2 = performance.now();
		const pid = view.pick( cx, cy );
		const pickMs = performance.now() - t2;
		const gid = await view.pickAsync( cx, cy );
		check( 'falcon: picking agrees between the CPU ray and the id buffer', pid === gid, `${ pid } / ${ gid }, CPU ${ pickMs.toFixed( 0 ) } ms` );

	}

	// ---------------------------------------------------------------- screenshots
	fullscreen();
	const rocket = await loadModel( '/samples/generated/rocket_exploded.stl' );
	const finless = await loadModel( '/samples/generated/rocket_finless.stl' );
	// ---- round 2: camera restore, framing in the free area, leader line
	{
		const top = 60, dock = 150;
		const freeFit = ( tag, W, H ) => {

			const act = view._ent.filter( ( e ) => e.active ), pts = act.flatMap( ( e ) => corners( e.box ) );
			let miny = 1e9, maxy = - 1e9, minx = 1e9, maxx = - 1e9;
			for ( const p of pts ) { const c = cssOf( p ); miny = Math.min( miny, c[ 1 ] ); maxy = Math.max( maxy, c[ 1 ] ); minx = Math.min( minx, c[ 0 ] ); maxx = Math.max( maxx, c[ 0 ] ); }
			check( `framing ${ tag }: the whole model sits between the top bar and the dock`, miny >= top - 1 && maxy <= H - dock + 1 && minx >= -1 && maxx <= W + 1, `y ${ miny.toFixed( 0 ) }..${ maxy.toFixed( 0 ) } of ${ top }..${ H - dock }, x ${ minx.toFixed( 0 ) }..${ maxx.toFixed( 0 ) } of ${ W }` );

		};

		await setViewport( 1280, 720 );
		cur = await loadModel( '/samples/generated/rocket_finless.stl' );
		await view.setModel( cur, { layout: 'assembled' } ); view.resize(); view.frameModel(); await view.redraw();
		freeFit( 'finless 1280x720', 1280, 720 );
		const before = { t: [ ...view.cam.target ], d: view.cam.dist, y: view.cam.yaw, p: view.cam.pitch };
		renderList();
		const un = cur.problems.findIndex( ( p ) => p.code === 'unstable' );
		listEl.querySelector( `.prob[data-i="${ un }"]` ).click();
		await sleep( 800 ); await view.redraw();
		const zoomed = Math.abs( view.cam.dist - before.d ) > 0.02 * before.d || view.cam.target.some( ( v, i ) => Math.abs( v - before.t[ i ] ) > 0.02 * before.d );
		// leader: ends on the card edge, dot on the focus point
		{
			const r = document.querySelector( '.cm-callout.on' ).getBoundingClientRect(), L = document.querySelector( '.cm-layer line:not(.cm-halo)' ), dot = document.querySelector( '.cm-layer circle:not([fill="none"])' ), a = cssOf( view.focus.anchor );
			const x2 = + L.getAttribute( 'x2' ), y2 = + L.getAttribute( 'y2' );
			const onEdge = x2 >= r.left - 1.5 && x2 <= r.right + 1.5 && y2 >= r.top - 1.5 && y2 <= r.bottom + 1.5 && ( Math.abs( x2 - r.left ) < 1.5 || Math.abs( x2 - r.right ) < 1.5 || Math.abs( y2 - r.top ) < 1.5 || Math.abs( y2 - r.bottom ) < 1.5 );
			const len = Math.hypot( x2 - a[ 0 ], y2 - a[ 1 ] );
			check( 'callout: the leader ends on the card edge, the dot sits on the focus point', onEdge && len > 30 && Math.abs( + dot.getAttribute( 'cx' ) - a[ 0 ] ) < 1 && Math.abs( + dot.getAttribute( 'cy' ) - a[ 1 ] ) < 1, `leader ${ len.toFixed( 0 ) } px, ends ${ x2.toFixed( 0 ) },${ y2.toFixed( 0 ) } card ${ Math.round( r.left ) }..${ Math.round( r.right ) } x ${ Math.round( r.top ) }..${ Math.round( r.bottom ) }` );
		}

		window.dispatchEvent( new KeyboardEvent( 'keydown', { key: 'Escape' } ) );
		await sleep( 700 ); await view.redraw();
		const k = view.cam;
		const back = Math.abs( k.dist - before.d ) < 1e-3 * before.d && Math.abs( k.yaw - before.y ) < 1e-3 && Math.abs( k.pitch - before.p ) < 1e-3 && k.target.every( ( v, i ) => Math.abs( v - before.t[ i ] ) < 1e-3 * before.d );
		check( 'Esc eases the camera back to where it was before the focus', zoomed && back, `camera moved for the focus ${ zoomed }, dist ${ k.dist.toFixed( 3 ) } vs ${ before.d.toFixed( 3 ) }` );
		await setViewport( 390, 844 ); await sleep( 80 ); await view.redraw();
		freeFit( 'finless after Esc then resize to 390x844', 390, 844 );
		for ( const layout of [ 'display', 'assembled', 'flight' ] ) { view.setLayout( layout ); await view.redraw(); freeFit( `finless ${ layout } 390x844`, 390, 844 ); }
		if ( falcon ) {

			cur = falcon;
			await view.setModel( falcon, { layout: 'assembled' } ); await view.redraw();
			freeFit( 'falcon assembled 390x844', 390, 844 );
			view.cam.frame( [ 0, 0, 0 ], 1, 1.12 ); await view.redraw();
			freeFit( 'falcon via the app call cam.frame, 390x844', 390, 844 );
			await setViewport( 1280, 720 ); await sleep( 80 ); await view.redraw();
			freeFit( 'falcon after resize back to 1280x720', 1280, 720 );

		}

	}

	for ( const [ w, h ] of [ [ 1280, 720 ], [ 390, 844 ] ] ) {

		await setViewport( w, h );
		for ( const theme of [ 'dark', 'light' ] ) {

			await setTheme( theme );
			const tag = `${ w }_${ theme }`;
			if ( falcon ) {

				cur = falcon;
				await view.setModel( falcon, { layout: 'display' } ); view.frameModel(); await shoot( `falcon_display_${ tag }`, w, h );
				view.setLayout( 'assembled' ); await shoot( `falcon_assembled_${ tag }`, w, h );
				view.setLayout( 'flight' ); await shoot( `falcon_flight_${ tag }`, w, h );
				view.setLayout( 'assembled' );
				const big = falcon.parts.slice().sort( ( a, b ) => b.triCount - a.triCount )[ 0 ];
				view.highlight( [ big.id ] ); await shoot( `falcon_selected_${ tag }`, w, h );
				view.highlight( [] ); view.cam.animateTo( { yaw: Math.PI / 4, pitch: 0.3 }, 0 ); view.setSection( true ); await shoot( `falcon_section_${ tag }`, w, h );
				view.setSection( false );
				renderList();
				const loose = falcon.problems.findIndex( ( p ) => p.code === 'loose-fit' );
				if ( loose >= 0 ) { view.frameModel(); listEl.querySelector( `.prob[data-i="${ loose }"]` ).click(); await sleep( 800 ); await shoot( `falcon_focus_loose_${ tag }`, w, h ); view.clearFocus(); }

			}

			cur = rocket;
			await view.setModel( rocket, { layout: 'assembled' } ); view.frameModel(); await shoot( `rocket_assembled_${ tag }`, w, h );
			view.setLayout( 'display' ); await shoot( `rocket_display_${ tag }`, w, h );
			cur = finless;
			await view.setModel( finless, { layout: 'assembled' } ); view.frameModel(); renderList();
			const un = finless.problems.findIndex( ( p ) => p.code === 'unstable' );
			listEl.querySelector( `.prob[data-i="${ un }"]` ).click(); await sleep( 800 ); await shoot( `finless_focus_unstable_${ tag }`, w, h );
			view.clearFocus();

		}

	}

	const failed = checks.filter( ( c ) => ! c.pass );
	console.log( `RESULT ${ checks.length - failed.length } ${ failed.length }` );
	window.__result = { checks };

}

main().catch( ( e ) => { console.error( e ); window.__result = { checks, error: String( e && e.stack || e ) }; } );
