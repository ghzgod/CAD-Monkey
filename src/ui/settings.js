// User settings kept in localStorage so they survive a reload. Each change fires 'cadmonkey:setting'
// on window with { key, value } so the parts that care ( the buddy, the field ) can follow it live.

const PREFIX = 'cadmonkey.';
const DEFAULTS = { monkey: false, ride: false };

export function getSetting( key ) {

	try {

		const v = localStorage.getItem( PREFIX + key );
		if ( v !== null ) return JSON.parse( v );

	} catch ( _ ) { /* no storage, or a bad value: fall back to the default */ }
	return DEFAULTS[ key ];

}

export function setSetting( key, value ) {

	try { localStorage.setItem( PREFIX + key, JSON.stringify( value ) ); } catch ( _ ) { /* no storage */ }
	window.dispatchEvent( new CustomEvent( 'cadmonkey:setting', { detail: { key, value } } ) );

}
