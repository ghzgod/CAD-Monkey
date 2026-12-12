// The launch choices a user made for one rocket, kept per file hash in localStorage so a reload brings them back.
// Only values the user changed are stored; anything missing stays automatic.
const KEY = 'cadmonkey.launch.';
const memory = new Map(); // used when localStorage is missing ( Node, private mode )

const store = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch ( _ ) { return null; } };

/** the saved choices for a file hash, or {} */
export function loadPrefs( hash ) {

	if ( ! hash ) return {};
	const s = store();
	try {

		const raw = s ? s.getItem( KEY + hash ) : memory.get( hash );
		const v = raw ? JSON.parse( raw ) : null;
		return v && typeof v === 'object' ? v : {};

	} catch ( _ ) { return {}; }

}

/** merge changed values into the saved choices for a file hash; returns what is now stored */
export function savePrefs( hash, patch ) {

	if ( ! hash ) return {};
	const next = { ...loadPrefs( hash ), ...patch };
	const raw = JSON.stringify( next ), s = store();
	try { if ( s ) s.setItem( KEY + hash, raw ); else memory.set( hash, raw ); } catch ( _ ) { memory.set( hash, raw ); }
	return next;

}

export function clearPrefs( hash ) {

	const s = store();
	memory.delete( hash );
	try { if ( s ) s.removeItem( KEY + hash ); } catch ( _ ) { /* no storage */ }

}
