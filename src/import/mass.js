// Slicer-style part mass: perimeter walls (walls x lineWidth) around the surface plus infill inside, times density.

export const LOCAL_DENSITIES = { PLA: 1240, PETG: 1270, ABS: 1040, ASA: 1070, PC: 1200, 'PLA-CF': 1290, 'PETG-CF': 1300, 'PA-CF': 1150, TPU: 1210 };

/** Accepts { PLA: 1240 }, { PLA: { density: 1240 } }, [ { key|id|name, density } ] or { filaments: ... }. */
export function normalizeDensities( raw ) {

	if ( ! raw ) return { ...LOCAL_DENSITIES };
	const src = raw.filaments || raw;
	const out = {};
	const take = ( key, v ) => {

		const d = typeof v === 'number' ? v : v && ( v.density ?? v.rho ?? v.densityKgM3 ?? ( v.density_g_cm3 ? v.density_g_cm3 * 1000 : undefined ) );
		if ( typeof d === 'number' && isFinite( d ) ) out[ key ] = d < 20 ? d * 1000 : d; // g/cm^3 given as 1.24 becomes 1240

	};

	if ( Array.isArray( src ) ) for ( const e of src ) take( e.key || e.id || e.name, e );
	else for ( const k of Object.keys( src ) ) take( k, src[ k ] );
	return Object.keys( out ).length ? { ...LOCAL_DENSITIES, ...out } : { ...LOCAL_DENSITIES };

}

/** Read data/filaments.json when present (Node: from disk, browser: fetch). Falls back to the local table. */
export async function loadDensities() {

	try {

		if ( typeof process !== 'undefined' && process.versions && process.versions.node ) {

			const fs = await import( /* @vite-ignore */ 'node:fs' ), path = await import( /* @vite-ignore */ 'node:path' ), url = await import( /* @vite-ignore */ 'node:url' );
			const f = path.resolve( path.dirname( url.fileURLToPath( import.meta.url ) ), '../../data/filaments.json' );
			if ( fs.existsSync( f ) ) return normalizeDensities( JSON.parse( fs.readFileSync( f, 'utf8' ) ) );
			return normalizeDensities( null );

		}

		const r = await fetch( new URL( '../../data/filaments.json', import.meta.url ) );
		if ( r.ok ) return normalizeDensities( await r.json() );

	} catch ( e ) { /* local table */ }

	return normalizeDensities( null );

}

/**
 * Mass of a part. geom needs volume (m^3) and area (m^2).
 * shell = min(volume, area x walls x lineWidth); interior = (volume - shell) x infill.
 */
export function partMass( geom, print, densities = LOCAL_DENSITIES ) {

	const rho = densities[ print.filament ] ?? LOCAL_DENSITIES[ print.filament ] ?? 1240;
	const shell = Math.min( geom.volume, geom.area * print.walls * print.lineWidth );
	const solid = shell + ( geom.volume - shell ) * print.infill;
	return { mass: solid * rho, solidVolume: solid, effectiveFraction: geom.volume > 0 ? solid / geom.volume : 0, density: rho };

}

export const DEFAULT_PRINT = { filament: 'PLA', layerHeight: 0.0002, walls: 3, lineWidth: 0.0004, infill: 0.15 };
