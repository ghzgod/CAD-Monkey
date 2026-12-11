// Driver for test/viewer.js, headless Chrome only: the page asks for a viewport and a shot, this takes it
// ( the callout is DOM, so the shot is of the real page ).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const timeoutMs = 600000;

export default async function drive( page, { root } ) {

	const dir = join( root, 'test', '.shots', 'viewer' );
	mkdirSync( dir, { recursive: true } );
	let last = 0;
	for ( ;; ) {

		const done = await page.evaluate( () => !! window.__result ).catch( () => true );
		if ( done ) return;
		const want = await page.evaluate( () => window.__want || null ).catch( () => null );
		if ( ! want || want.id <= last ) { await new Promise( ( r ) => setTimeout( r, 40 ) ); continue; }
		last = want.id;
		await page.setViewportSize( { width: want.w, height: want.h } );
		await page.evaluate( () => window.__prep() );
		if ( want.name ) await page.screenshot( { path: join( dir, want.name + '.png' ) } );
		await page.evaluate( ( id ) => { window.__got = id; }, want.id );

	}

}
