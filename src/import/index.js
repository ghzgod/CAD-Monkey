// Public API of the import and assembly module.
import { analyzeFiles, assembleModel, buildModel, refresh } from './pipeline.js';
import { copyGroups } from './assemble.js';
import { DEFAULT_PRINT, LOCAL_DENSITIES, loadDensities } from './mass.js';
import { putConfig, getConfig, getConfigOrPreset } from './configStore.js';
import { ensureMotorData } from './motorData.js';

let densitiesPromise = null;
const densities = () => ( densitiesPromise ||= loadDensities().catch( () => LOCAL_DENSITIES ) );

function runInWorker( files, onProgress ) {

	return new Promise( ( resolve, reject ) => {

		const w = new Worker( new URL( './worker.js', import.meta.url ), { type: 'module' } );
		const transfer = [];
		const list = files.map( f => {

			if ( f.bytes instanceof Uint8Array ) { const bytes = f.bytes.buffer.byteLength === f.bytes.byteLength ? f.bytes : f.bytes.slice(); transfer.push( bytes.buffer ); return { name: f.name, bytes }; }
			return f; // a File: structured clone is cheap and read inside the worker

		} );
		w.onmessage = e => {

			const m = e.data;
			if ( m.type === 'progress' ) onProgress && onProgress( { stage: m.stage, fraction: m.fraction } );
			else if ( m.type === 'done' ) { w.terminate(); resolve( m.model ); }
			else if ( m.type === 'error' ) { w.terminate(); reject( new Error( m.message ) ); }

		};

		w.onerror = e => { w.terminate(); reject( new Error( e.message || 'import worker failed' ) ); };
		w.postMessage( { type: 'import', files: list }, transfer );

	} );

}

/**
 * Parse, analyse and assemble dropped files. files: File objects or { name, bytes }.
 * A saved config for the same file hash is applied on top of the automatic result.
 */
export async function importFiles( files, { onProgress, print = DEFAULT_PRINT, inThread = false, usePreset = true } = {} ) {

	const list = Array.from( files );
	await ensureMotorData();
	let model;
	if ( ! inThread && typeof Worker !== 'undefined' ) model = await runInWorker( list, onProgress );
	else model = await analyzeFiles( list, { onProgress, print, densities: await densities() } );
	model.fixes = model.fixes || [];
	if ( inThread === false && typeof Worker !== 'undefined' ) refresh( model, { print, densities: await densities() } ); // the worker has no motor data: redo stability on this thread
	const saved = usePreset ? await getConfigOrPreset( model.fileHash ) : await getConfig( model.fileHash );
	if ( saved ) applyConfig( model, saved, print );
	else if ( model.spec && print !== DEFAULT_PRINT ) refresh( model, { print, densities: await densities() } );
	return model;

}

/** Re-run placement, flight detection, spec and problems. Manual placements and flight edits are kept. */
export function reassemble( model, print = DEFAULT_PRINT ) {

	const manual = new Map();
	for ( const p of model.parts ) if ( p.meta.flightManual ) manual.set( p.id, JSON.parse( JSON.stringify( p.flight ) ) );
	assembleModel( model, { print, densities: LOCAL_DENSITIES } );
	for ( const p of model.parts ) if ( manual.has( p.id ) ) p.flight = manual.get( p.id );
	if ( manual.size ) refresh( model, { print, densities: LOCAL_DENSITIES } );
	return model;

}

/** Corners of a part's file-layout bounding box ( min xyz, max xyz ), through its display matrix. */
function displayBox( p ) {

	const q = p.positions, m = p.display, lo = [ Infinity, Infinity, Infinity ], hi = [ - Infinity, - Infinity, - Infinity ];
	let b = [ Infinity, Infinity, Infinity, - Infinity, - Infinity, - Infinity ];
	for ( let i = 0; i < q.length; i += 3 ) for ( let k = 0; k < 3; k ++ ) { const v = q[ i + k ]; if ( v < b[ k ] ) b[ k ] = v; if ( v > b[ 3 + k ] ) b[ 3 + k ] = v; }
	for ( let c = 0; c < 8; c ++ ) {

		const x = b[ c & 1 ? 3 : 0 ], y = b[ c & 2 ? 4 : 1 ], z = b[ c & 4 ? 5 : 2 ];
		for ( let k = 0; k < 3; k ++ ) { const w = m[ k ] * x + m[ 4 + k ] * y + m[ 8 + k ] * z + m[ 12 + k ]; if ( w < lo[ k ] ) lo[ k ] = w; if ( w > hi[ k ] ) hi[ k ] = w; }

	}

	return { lo, hi };

}

/**
 * Add parts from more files to a model. The files go through the same parse, weld, split and analyse path as an
 * import ( in the worker when there is one ), the new parts are merged into model.parts under fresh ids, and the
 * whole model is reassembled: placed parts keep their hand placement, everything else is placed again with the
 * new parts included. model.lastAdded lists the new part ids. A new part that lands on top of the file layout is
 * moved clear of it ( display view only ).
 */
export async function addFiles( model, files, { onProgress, print = DEFAULT_PRINT, inThread = false } = {} ) {

	const list = Array.from( files );
	await ensureMotorData();
	let add;
	if ( ! inThread && typeof Worker !== 'undefined' ) add = await runInWorker( list, onProgress );
	else add = await buildModel( list, { onProgress, print, densities: await densities() } );
	const taken = new Set( model.parts.map( p => p.id ) );
	let k = 0;
	const nextId = () => { let id; do { id = 'a' + ( ++ k ); } while ( taken.has( id ) ); taken.add( id ); return id; };
	const batch = ( model.addedBatches = ( model.addedBatches || 0 ) + 1 );
	const live = model.parts.filter( p => ! model.ignored.includes( p.id ) ).map( displayBox );
	const idMap = new Map(), added = [];
	for ( const p of add.parts ) { idMap.set( p.id, nextId() ); }
	const counts = {};
	for ( const p of model.parts ) { const n = parseInt( String( p.name ).split( ' ' ).pop(), 10 ); if ( isFinite( n ) ) counts[ p.role ] = Math.max( counts[ p.role ] || 0, n ); }
	for ( const p of add.parts ) {

		const id = idMap.get( p.id );
		counts[ p.role ] = ( counts[ p.role ] || 0 ) + 1;
		p.id = id; p.name = p.role + ' ' + counts[ p.role ];
		p.meta.added = true;
		if ( p.meta.subassembly !== undefined ) p.meta.subassembly = batch * 1e5 + p.meta.subassembly;
		// the file layout of the new part must not sit inside the old one
		const nb = displayBox( p );
		if ( live.some( b => [ 0, 1, 2 ].every( a => nb.lo[ a ] < b.hi[ a ] && nb.hi[ a ] > b.lo[ a ] ) ) ) {

			const maxX = Math.max( ...live.map( b => b.hi[ 0 ] ) );
			const dx = maxX + 0.03 - nb.lo[ 0 ];
			p.display = Float32Array.from( p.display ); p.display[ 12 ] += dx;
			p.assembled = Float32Array.from( p.display );

		}

		model.parts.push( p );
		added.push( id );

	}

	for ( const old of add.ignored || [] ) model.ignored.push( idMap.get( old ) );
	model.fileName = [ model.fileName, ...list.map( f => f.name ) ].filter( Boolean ).join( ', ' );
	// copies of a fin, leg or grid fin in the old and new files make one n-fold set
	const active = model.parts.filter( p => ! model.ignored.includes( p.id ) );
	for ( const g of copyGroups( active ) ) if ( g.members.length >= 2 && [ 'fin', 'leg', 'gridfin' ].includes( g.role ) ) g.members.forEach( ( p, i ) => { p.symmetry = { n: g.members.length, index: i }; } );
	model.lastAdded = added;
	return reassemble( model, print );

}

/** Take a part out of the rocket. It goes to model.ignored ( restorable ) and the rest is reassembled. */
export function removePart( model, partId, { print = DEFAULT_PRINT } = {} ) {

	if ( ! model.parts.some( p => p.id === partId ) ) throw new Error( 'no part ' + partId );
	if ( ! model.ignored.includes( partId ) ) model.ignored.push( partId );
	return reassemble( model, print );

}

/** Bring a removed part back and reassemble. */
export function restorePart( model, partId, { print = DEFAULT_PRINT } = {} ) {

	model.ignored = model.ignored.filter( id => id !== partId );
	return reassemble( model, print );

}

/** Place a part by hand. matrix: 16 numbers, column-major, part frame to model frame. */
export function setPartAssembled( model, partId, matrix ) {

	const p = model.parts.find( q => q.id === partId );
	if ( ! p ) throw new Error( 'no part ' + partId );
	p.assembled = Float32Array.from( matrix );
	p.confidence = 1;
	p.meta.manual = true;
	p.meta.placed = true;
	p.meta.placeKind = 'manual';
	const onAxis = Math.abs( matrix[ 0 ] * matrix[ 0 ] + matrix[ 2 ] * matrix[ 2 ] - 1 ) < 1e-3 && Math.abs( Math.abs( matrix[ 5 ] ) - 1 ) < 1e-3;
	p.meta.stack = onAxis && Math.abs( matrix[ 12 ] ) < 1e-6 && Math.abs( matrix[ 14 ] ) < 1e-6 ? { y0: matrix[ 13 ], flip: matrix[ 5 ] < 0 } : null;
	if ( model.ignored.includes( p.id ) ) model.ignored = model.ignored.filter( id => id !== p.id );
	refresh( model, { print: DEFAULT_PRINT, densities: LOCAL_DENSITIES } );
	return model;

}

/** Set flight state: { removed?, hinge? } on a part. Survives reassemble. */
export function setFlightState( model, partId, flightState ) {

	const p = model.parts.find( q => q.id === partId );
	if ( ! p ) throw new Error( 'no part ' + partId );
	p.flight = { ...p.flight, ...flightState };
	p.meta.flightManual = true;
	refresh( model, { print: DEFAULT_PRINT, densities: LOCAL_DENSITIES } );
	return model;

}

export function deriveSpec( model, print = DEFAULT_PRINT ) {

	refresh( model, { print, densities: LOCAL_DENSITIES } );
	return model.spec;

}

const plain = v => ( ArrayBuffer.isView( v ) ? Array.from( v ) : v );

export { problemKey } from './problems.js';

export function configOf( model ) {

	return {
		version: 2,
		fileHash: model.fileHash,
		ignored: model.ignored.slice(),
		fixes: JSON.parse( JSON.stringify( model.fixes || [] ) ),
		dismissed: ( model.dismissed || [] ).slice(),
		parts: model.parts.map( p => ( {
			id: p.id, manual: !! p.meta.manual, placed: !! p.meta.placed, confidence: p.confidence,
			assembled: plain( p.assembled ), stack: p.meta.stack || null, flight: JSON.parse( JSON.stringify( p.flight ) ), flightManual: !! p.meta.flightManual,
			...( p.meta.paint ? { paint: p.meta.paint } : {} )
		} ) )
	};

}

/** A preset from an assembled model: every placed part is recorded, and the removed section and hinged legs as confirmed. */
export function presetOf( model ) {

	const c = configOf( model );
	for ( const s of c.parts ) {

		const p = model.parts.find( q => q.id === s.id );
		s.manual = !! p.meta.placed;
		s.flightManual = !! ( p.flight.removed || p.flight.hinge );

	}

	return c;

}

export async function saveConfig( model ) {

	const c = configOf( model );
	await putConfig( model.fileHash, c );
	return c;

}

export async function loadConfig( fileHash ) {

	return getConfigOrPreset( fileHash );

}

/** Apply a saved config: manual placements, flight edits, ignored list. */
export function applyConfig( model, c, print = DEFAULT_PRINT ) {

	model.ignored = c.ignored.slice();
	model.fixes = c.fixes || [];
	model.dismissed = ( c.dismissed || [] ).slice();
	for ( const s of c.parts ) {

		const p = model.parts.find( q => q.id === s.id );
		if ( ! p ) continue;
		if ( s.manual ) { p.assembled = Float32Array.from( s.assembled ); p.confidence = s.confidence; p.meta.manual = true; p.meta.placed = s.placed; p.meta.stack = s.stack; p.meta.placeKind = 'manual'; }
		if ( s.flightManual ) { p.flight = s.flight; p.meta.flightManual = true; }
		if ( s.paint ) p.meta.paint = s.paint; // the model's own paint job ( '#rrggbb' ), the finished colour unless she recolours the part

	}

	refresh( model, { print, densities: LOCAL_DENSITIES } );
	return model;

}
