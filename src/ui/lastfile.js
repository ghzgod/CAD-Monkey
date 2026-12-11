// The last rocket file opened, kept in IndexedDB so a page refresh reopens it instead of asking again.
// Files are stored as Blobs (a 130 MB STL fits; localStorage would not).

const DB = 'cad-monkey', STORE = 'files', KEY = 'last';

function db() {

	return new Promise( ( resolve, reject ) => {

		const req = indexedDB.open( DB, 1 );
		req.onupgradeneeded = () => req.result.createObjectStore( STORE );
		req.onsuccess = () => resolve( req.result );
		req.onerror = () => reject( req.error );

	} );

}

async function tx( mode, fn ) {

	const d = await db();
	try {

		return await new Promise( ( resolve, reject ) => {

			const t = d.transaction( STORE, mode );
			const req = fn( t.objectStore( STORE ) );
			t.oncomplete = () => resolve( req && req.result );
			t.onerror = () => reject( t.error );
			t.onabort = () => reject( t.error );

		} );

	} finally { d.close(); }

}

/** remember these files as the rocket to reopen */
export function saveLastFiles( files ) {

	const rec = files.map( ( f ) => ( { name: f.name, type: f.type, lastModified: f.lastModified, blob: f } ) );
	return tx( 'readwrite', ( s ) => s.put( rec, KEY ) );

}

/** the files saved by saveLastFiles, or null */
export async function loadLastFiles() {

	const rec = await tx( 'readonly', ( s ) => s.get( KEY ) );
	if ( ! Array.isArray( rec ) || ! rec.length ) return null;
	return rec.map( ( r ) => new File( [ r.blob ], r.name, { type: r.type, lastModified: r.lastModified } ) );

}

export function clearLastFiles() {

	return tx( 'readwrite', ( s ) => s.delete( KEY ) );

}
