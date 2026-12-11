// Public API of the import and assembly module.
import { analyzeFiles, assembleModel, refresh } from './pipeline.js';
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

export function configOf( model ) {

	return {
		version: 1,
		fileHash: model.fileHash,
		ignored: model.ignored.slice(),
		fixes: JSON.parse( JSON.stringify( model.fixes || [] ) ),
		parts: model.parts.map( p => ( {
			id: p.id, manual: !! p.meta.manual, placed: !! p.meta.placed, confidence: p.confidence,
			assembled: plain( p.assembled ), stack: p.meta.stack || null, flight: JSON.parse( JSON.stringify( p.flight ) ), flightManual: !! p.meta.flightManual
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
	for ( const s of c.parts ) {

		const p = model.parts.find( q => q.id === s.id );
		if ( ! p ) continue;
		if ( s.manual ) { p.assembled = Float32Array.from( s.assembled ); p.confidence = s.confidence; p.meta.manual = true; p.meta.placed = s.placed; p.meta.stack = s.stack; p.meta.placeKind = 'manual'; }
		if ( s.flightManual ) { p.flight = s.flight; p.meta.flightManual = true; }

	}

	refresh( model, { print, densities: LOCAL_DENSITIES } );
	return model;

}
