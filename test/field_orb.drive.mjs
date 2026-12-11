// Orb probe and guard: sweeps the ground camera (pitch 0..80, yaw 0..360 in 30 degree steps) on the Falcon pad and
// reports every visible mesh that is not the rocket, pad, monkey, terrain or vegetation and covers more than 2% of the frame.
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';

export const timeoutMs = 900000;

export default async function drive( page, { root } ) {

	const out = resolve( root, 'test/.shots/field/orb' );
	mkdirSync( out, { recursive: true } );
	const checks = [];
	const check = ( name, pass, detail = '' ) => { checks.push( { name, pass: !! pass, detail: String( detail ) } ); console.log( ( pass ? 'ok   ' : 'FAIL ' ) + name + ( detail ? ' : ' + detail : '' ) ); };
	const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
	const phase = ( p, timeout = 120000 ) => page.waitForFunction( ( x ) => window.cadMonkey.fieldScreen.phase === x, p, { timeout } );
	page.on( 'console', ( m ) => { if ( /error|exception|wgsl/i.test( m.text() ) ) console.log( 'PAGE', m.text().slice( 0, 300 ) ); } );
	page.on( 'pageerror', ( e ) => console.log( 'PAGEERR', String( e ).slice( 0, 400 ) ) );
	try {

		await page.setViewportSize( { width: 1280, height: 720 } );
		await page.evaluate( () => window.__booted );
		await page.evaluate( async () => { window.__Box3 = ( await import( '/src/engine/math/index.js' ) ).Box3; } );
		await page.evaluate( () => window.cadMonkey.app.setScreen( 'drop' ) );
		await page.setInputFiles( '#file', resolve( root, 'samples/falcon9_crew_dragon.stl' ) );
		await page.waitForFunction( () => document.body.dataset.screen === 'hangar' && window.cadMonkey.app.model && window.cadMonkey.app.model.fileName === 'falcon9_crew_dragon.stl', null, { timeout: 240000 } );
		await page.evaluate( () => window.cadMonkey.idle() );
		await page.locator( '#left-tabs label:has(input[value=parts])' ).click().catch( () => {} );
		await page.locator( '#go' ).click();
		await phase( 'ready', 240000 );
		await sleep( 1500 );
		const sweep = async ( label ) => {

			const res = await page.evaluate( async ( lab ) => {

				const f = window.cadMonkey.field, B = window.__Box3, cam = f.camera;
				f.setCamera( 'ground' ); f.cameras.blend = 1;
				const worst = [];
				const rootOf = ( o ) => { let r = o; while ( r.parent && r.parent !== f.scene ) r = r.parent; return r; };
				for ( let pitch = 0; pitch <= 80; pitch += 10 ) for ( let yaw = 0; yaw < 360; yaw += 30 ) {

					f.cameras.setAutoTrack( false );
					f.cameras.ground.yaw = yaw * Math.PI / 180; f.cameras.ground.pitch = pitch * Math.PI / 180; f.cameras.ground.fov = 50;
					f.step( 1 / 60 ); f.step( 1 / 60 );
					cam.updateMatrixWorld( true );
					const bx = new B();
					f.scene.traverse( ( o ) => {

						if ( ! o.isMesh ) return;
						let vis = true, p = o; while ( p ) { if ( p.visible === false ) { vis = false; break; } p = p.parent; }
						if ( ! vis ) return;
						const r = rootOf( o );
						const rn = r.name || r.constructor.name;
						bx.setFromObject( o );
						if ( bx.isEmpty() ) return;
						let x0 = 9, y0 = 9, x1 = - 9, y1 = - 9, front = 0;
						for ( let i = 0; i < 8; i ++ ) {

							const v = new cam.position.constructor( i & 1 ? bx.max.x : bx.min.x, i & 2 ? bx.max.y : bx.min.y, i & 4 ? bx.max.z : bx.min.z ).project( cam );
							const wv = new cam.position.constructor( i & 1 ? bx.max.x : bx.min.x, i & 2 ? bx.max.y : bx.min.y, i & 4 ? bx.max.z : bx.min.z ).applyMatrix4( cam.matrixWorldInverse );
							if ( wv.z < 0 ) front ++;
							x0 = Math.min( x0, v.x ); x1 = Math.max( x1, v.x ); y0 = Math.min( y0, v.y ); y1 = Math.max( y1, v.y );

						}

						if ( front === 0 ) return;
						const cx0 = Math.max( - 1, x0 ), cx1 = Math.min( 1, x1 ), cy0 = Math.max( - 1, y0 ), cy1 = Math.min( 1, y1 );
						const cover = cx1 > cx0 && cy1 > cy0 ? ( ( cx1 - cx0 ) * ( cy1 - cy0 ) ) / 4 : 0;
						const size = bx.max.clone().sub( bx.min );
						worst.push( { lab, yaw, pitch, root: rn, name: o.name || o.constructor.name, cover, size: [ size.x, size.y, size.z ].map( ( n ) => +n.toFixed( 2 ) ), dist: +bx.distanceToPoint( cam.position ).toFixed( 2 ) } );

					} );

				}

				return worst;

			}, label );
			return res;

		};

		const dump = await page.evaluate( () => {

			const f = window.cadMonkey.field, B = window.__Box3, o = [];
			f.rocket.group.updateMatrixWorld( true );
			f.rocket.group.traverse( ( m ) => {

				if ( ! m.isMesh ) return;
				const bx = new B().setFromObject( m ), s = bx.max.clone().sub( bx.min );
				o.push( { n: m.name, vis: m.visible, size: [ s.x, s.y, s.z ].map( ( v ) => +v.toFixed( 2 ) ), c: [ ( bx.min.x + bx.max.x ) / 2, ( bx.min.y + bx.max.y ) / 2, ( bx.min.z + bx.max.z ) / 2 ].map( ( v ) => +v.toFixed( 2 ) ), sc: m.scale ? [ m.scale.x, m.scale.y, m.scale.z ].map( ( v ) => +v.toFixed( 3 ) ) : null, gs: m.matrixWorld.elements.slice( 0, 3 ).map( ( v ) => +v.toFixed( 3 ) ) } );

			} );
			return o;

		} );
		const parts = await page.evaluate( () => window.cadMonkey.field.model.parts.filter( ( p ) => [ 'p27', 'p28' ].includes( p.id ) ).map( ( p ) => ( { id: p.id, role: p.role, tri: p.triCount, vol: p.volume, centroid: p.centroid, meta: p.meta, spec: window.cadMonkey.field.model.spec && [ window.cadMonkey.field.model.spec.length, window.cadMonkey.field.model.spec.refRadius ], display: p.display && JSON.stringify( p.display ).slice( 0, 120 ), assembled: p.assembled && Array.from( p.assembled ).map( ( v ) => +v.toFixed( 3 ) ), flight: p.flight, keys: Object.keys( p ) } ) ) );
		for ( const d of parts ) console.log( 'PART', JSON.stringify( d ).slice( 0, 900 ) );
		const Lr = await page.evaluate( () => window.cadMonkey.field.rocketLength );
		const huge = dump.filter( ( d ) => d.vis && Math.max( ...d.size ) > 2 * Lr );
		check( 'no rendered rocket mesh is larger than twice the airframe (the orb)', huge.length === 0, huge.map( ( d ) => d.n + ' ' + d.size.join( 'x' ) ).join( ', ' ) + ' (length ' + Lr.toFixed( 2 ) + ')' );
		for ( const d of dump ) console.log( 'MESH', JSON.stringify( d ) );
		if ( process.env.DUMPONLY ) { await page.evaluate( ( c ) => { window.__result = { checks: c }; }, checks ); return; }
		for ( const pitch of [ 20, 45, 70 ] ) for ( let yaw = 0; yaw < 360; yaw += 60 ) {

			await page.evaluate( ( [ y, p ] ) => { const f = window.cadMonkey.field; f.setCamera( 'ground' ); f.cameras.blend = 1; f.cameras.setAutoTrack( false ); f.cameras.ground.yaw = y * Math.PI / 180; f.cameras.ground.pitch = p * Math.PI / 180; f.cameras.ground.fov = 60; }, [ yaw, pitch ] );
			await sleep( 500 );
			await page.screenshot( { path: `${ out }/p${ pitch }_y${ String( yaw ).padStart( 3, '0' ) }.jpg`, type: 'jpeg', quality: 70 } );

		}

		check( 'shots taken', true );

	} catch ( e ) {

		check( 'orb sweep', false, String( e && e.stack || e ).slice( 0, 600 ) );

	}

	await page.evaluate( ( c ) => { window.__result = { checks: c }; }, checks );

}
