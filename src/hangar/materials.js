// Per-part material parameters and how they are packed for the path tracer.
//
// Two modes:
//   'printed'   filament colour per part, layer lines as a normal perturbation along the part's print Z at the
//               real layer height, a faint z-seam, a little subsurface tint ( PLA ).
//   'finished'  role based defaults ( white satin paint, black paint, titanium, heat tinted dark metal, carbon ),
//               every field editable per part.
//
// GPU layout, 5 vec4f per part ( MAT_STRIDE floats ):
//   0  base.rgb ( linear ), metallic
//   1  roughness, clearcoat weight, clearcoat roughness, subsurface tint
//   2  layer height ( m, 0 = no layer lines ), layer line strength, seam strength, heat tint
//   3  print axis in the part frame ( xyz ), seam azimuth ( rad )
//   4  weave ( 0 / 1 ), spare x3

export const MAT_STRIDE = 20;

const lin = ( c ) => ( c <= 0.04045 ? c / 12.92 : Math.pow( ( c + 0.055 ) / 1.055, 2.4 ) );

/** '#rrggbb' or [ r, g, b ] ( 0..1 or 0..255 sRGB ) to linear rgb */
export function toLinear( c ) {

	let r, g, b;
	if ( typeof c === 'string' ) {

		const h = c.replace( '#', '' );
		r = parseInt( h.slice( 0, 2 ), 16 ) / 255; g = parseInt( h.slice( 2, 4 ), 16 ) / 255; b = parseInt( h.slice( 4, 6 ), 16 ) / 255;

	} else {

		const s = Math.max( c[ 0 ], c[ 1 ], c[ 2 ] ) > 1.0001 ? 255 : 1;
		r = c[ 0 ] / s; g = c[ 1 ] / s; b = c[ 2 ] / s;

	}

	return [ lin( r ), lin( g ), lin( b ) ];

}

// ---- finished: role based defaults ----

const PAINT_WHITE = { base: toLinear( '#e8e8e4' ), metal: 0, rough: 0.34, coat: 0.45, coatRough: 0.12, sss: 0, heat: 0, weave: 0 };
const PAINT_BLACK = { base: toLinear( '#161617' ), metal: 0, rough: 0.38, coat: 0.5, coatRough: 0.12, sss: 0, heat: 0, weave: 0 };
const PAINT_GREY = { base: toLinear( '#a9adb1' ), metal: 0, rough: 0.4, coat: 0.3, coatRough: 0.15, sss: 0, heat: 0, weave: 0 };
const TITANIUM = { base: [ 0.54, 0.5, 0.455 ], metal: 1, rough: 0.36, coat: 0, coatRough: 0.2, sss: 0, heat: 0.0, weave: 0 };
const ENGINE = { base: [ 0.3, 0.29, 0.28 ], metal: 1, rough: 0.42, coat: 0, coatRough: 0.2, sss: 0, heat: 0.85, weave: 0 };
const CARBON = { base: toLinear( '#060607' ), metal: 0, rough: 0.3, coat: 0.95, coatRough: 0.035, sss: 0, heat: 0, weave: 1 };

const FINISHED = {
	nose: PAINT_WHITE, body: PAINT_WHITE, transition: PAINT_WHITE, coupler: PAINT_BLACK, ring: PAINT_WHITE,
	mount: PAINT_GREY, fin: PAINT_WHITE, fincan: PAINT_WHITE, lug: PAINT_WHITE, leg: CARBON, gridfin: TITANIUM,
	engine: ENGINE, cover: PAINT_WHITE, decor: PAINT_WHITE, unknown: PAINT_GREY,
};

export function defaultFinished( role ) {

	return { ...( FINISHED[ role ] || PAINT_GREY ), base: [ ...( FINISHED[ role ] || PAINT_GREY ).base ] };

}

// ---- printed: filament colours ----

const FILAMENT = {
	nose: '#ece9e2', body: '#ece9e2', transition: '#ece9e2', coupler: '#26282c', ring: '#c4c7cb', mount: '#9ca1a7',
	fin: '#34373d', fincan: '#34373d', lug: '#34373d', leg: '#34373d', gridfin: '#34373d', engine: '#34373d',
	cover: '#ece9e2', decor: '#ece9e2', unknown: '#b8bcc2',
};

export function defaultFilament( role ) {

	return toLinear( FILAMENT[ role ] || FILAMENT.unknown );

}

export function defaultPrinted( role, filament = null ) {

	return { base: filament || defaultFilament( role ), metal: 0, rough: 0.46, coat: 0, coatRough: 0.2, sss: 0.2, heat: 0, weave: 0 };

}

// ---- print axis ----

const FLAT_ROLES = new Set( [ 'fin', 'gridfin', 'cover', 'lug', 'ring', 'decor' ] );
const _bbox = new WeakMap();

export function partBounds( part ) {

	let b = _bbox.get( part );
	if ( b ) return b;
	const p = part.positions;
	b = [ Infinity, Infinity, Infinity, - Infinity, - Infinity, - Infinity ];
	for ( let i = 0; i < p.length; i += 3 ) {

		if ( p[ i ] < b[ 0 ] ) b[ 0 ] = p[ i ]; if ( p[ i + 1 ] < b[ 1 ] ) b[ 1 ] = p[ i + 1 ]; if ( p[ i + 2 ] < b[ 2 ] ) b[ 2 ] = p[ i + 2 ];
		if ( p[ i ] > b[ 3 ] ) b[ 3 ] = p[ i ]; if ( p[ i + 1 ] > b[ 4 ] ) b[ 4 ] = p[ i + 1 ]; if ( p[ i + 2 ] > b[ 5 ] ) b[ 5 ] = p[ i + 2 ];

	}

	_bbox.set( part, b );
	return b;

}

/** Print Z in the part frame: flat parts print on their flat side, tubes and cones print upright along their long axis. */
export function printAxis( part, bounds = partBounds( part ) ) {

	const e = [ bounds[ 3 ] - bounds[ 0 ], bounds[ 4 ] - bounds[ 1 ], bounds[ 5 ] - bounds[ 2 ] ];
	let k = 0;
	if ( FLAT_ROLES.has( part.role ) ) {

		k = e[ 0 ] <= e[ 1 ] && e[ 0 ] <= e[ 2 ] ? 0 : ( e[ 1 ] <= e[ 2 ] ? 1 : 2 );

	} else {

		k = e[ 0 ] >= e[ 1 ] && e[ 0 ] >= e[ 2 ] ? 0 : ( e[ 1 ] >= e[ 2 ] ? 1 : 2 );

	}

	const a = [ 0, 0, 0 ]; a[ k ] = 1;
	return a;

}

function hashAngle( s ) {

	let h = 2166136261;
	for ( let i = 0; i < s.length; i ++ ) { h ^= s.charCodeAt( i ); h = Math.imul( h, 16777619 ); }
	return ( ( h >>> 0 ) / 4294967296 ) * Math.PI * 2;

}

/**
 * Pack the material of one part into out[ offset .. offset + MAT_STRIDE ).
 * @param {'printed'|'finished'} mode
 * @param {Object|null} override  fields to replace ( base as linear rgb, metal, rough, coat, ... )
 * @param {{ layerHeight?: number }} print   layerHeight in metres ( default 0.2 mm )
 */
export function packMaterial( out, offset, part, mode, override, print = {} ) {

	const m = mode === 'printed' ? defaultPrinted( part.role ) : defaultFinished( part.role );
	if ( override ) Object.assign( m, override );
	const a = printAxis( part );
	const printed = mode === 'printed';
	const layer = printed ? ( print.layerHeight || 0.0002 ) : 0;
	const seam = printed && ! FLAT_ROLES.has( part.role ) ? 0.55 : 0;
	const o = offset;
	out[ o ] = m.base[ 0 ]; out[ o + 1 ] = m.base[ 1 ]; out[ o + 2 ] = m.base[ 2 ]; out[ o + 3 ] = m.metal;
	out[ o + 4 ] = m.rough; out[ o + 5 ] = m.coat; out[ o + 6 ] = m.coatRough; out[ o + 7 ] = m.sss;
	out[ o + 8 ] = layer; out[ o + 9 ] = printed ? 1 : 0; out[ o + 10 ] = seam; out[ o + 11 ] = m.heat;
	out[ o + 12 ] = a[ 0 ]; out[ o + 13 ] = a[ 1 ]; out[ o + 14 ] = a[ 2 ]; out[ o + 15 ] = hashAngle( part.id );
	out[ o + 16 ] = m.weave; out[ o + 17 ] = 0; out[ o + 18 ] = 0; out[ o + 19 ] = 0;
	return m;

}
