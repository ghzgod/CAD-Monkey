// Saved assembly configs, keyed by the file hash. IndexedDB in a browser, a Map in Node or when IndexedDB is missing.
const DB = 'cad-monkey-import', STORE = 'configs';
const memory = new Map();

function open() {

	return new Promise( ( resolve, reject ) => {

		const r = indexedDB.open( DB, 1 );
		r.onupgradeneeded = () => r.result.createObjectStore( STORE );
		r.onsuccess = () => resolve( r.result );
		r.onerror = () => reject( r.error );

	} );

}

const hasIdb = () => typeof indexedDB !== 'undefined' && indexedDB !== null;

async function tx( mode, fn ) {

	const db = await open();
	return new Promise( ( resolve, reject ) => {

		const t = db.transaction( STORE, mode ), req = fn( t.objectStore( STORE ) );
		t.oncomplete = () => { db.close(); resolve( req ? req.result : undefined ); };
		t.onerror = t.onabort = () => { db.close(); reject( t.error ); };

	} );

}

export async function putConfig( fileHash, config ) {

	const copy = JSON.parse( JSON.stringify( config ) );
	if ( ! hasIdb() ) { memory.set( fileHash, copy ); return; }
	try { await tx( 'readwrite', s => s.put( copy, fileHash ) ); } catch ( e ) { memory.set( fileHash, copy ); }

}

export async function getConfig( fileHash ) {

	if ( hasIdb() ) {

		try { const v = await tx( 'readonly', s => s.get( fileHash ) ); if ( v ) return v; } catch ( e ) { /* fall through to memory */ }

	}

	return memory.has( fileHash ) ? JSON.parse( JSON.stringify( memory.get( fileHash ) ) ) : null;

}

export async function deleteConfig( fileHash ) {

	memory.delete( fileHash );
	if ( hasIdb() ) { try { await tx( 'readwrite', s => s.delete( fileHash ) ); } catch ( e ) { /* ignore */ } }

}

/**
 * A shipped preset for a known file, keyed by its hash: src/import/presets/<sha256>.json (same shape as a saved config).
 * Browser builds read them through the bundler's glob; Node reads the folder next to this file.
 */
export async function getPreset( fileHash ) {

	if ( ! /^[0-9a-f]{64}$/.test( fileHash ) ) return null;
	try {

		if ( typeof import.meta.glob === 'function' ) {

			const g = import.meta.glob( './presets/*.json', { import: 'default' } );
			const k = './presets/' + fileHash + '.json';
			return g[ k ] ? await g[ k ]() : null;

		}

		if ( typeof process !== 'undefined' && process.versions && process.versions.node ) {

			const fsName = 'node:fs', fs = await import( /* @vite-ignore */ fsName );
			const f = new URL( './presets/' + fileHash + '.json', import.meta.url );
			return fs.existsSync( f ) ? JSON.parse( fs.readFileSync( f, 'utf8' ) ) : null;

		}

	} catch ( e ) { /* no preset */ }

	return null;

}

/** The user's saved config, else the shipped preset for this file. */
export async function getConfigOrPreset( fileHash ) {

	return ( await getConfig( fileHash ) ) || ( await getPreset( fileHash ) );

}
