// Makes the physics motor library and filament table available to the import module (stability checks, motor lists).
import { getMotorLibrary, setMotorLibrary, setFilaments } from '../physics/simulate.js';
import { makeMotorLibrary } from '../physics/motor.js';

let pending = null;

/** Load once. Node reads data/ from disk; a browser fetches /data. Resolves false when the data is not reachable. */
export function ensureMotorData( base = '/data' ) {

	if ( getMotorLibrary() ) return Promise.resolve( true );
	return ( pending ||= load( base ).catch( () => false ) );

}

async function load( base ) {

	if ( typeof process !== 'undefined' && process.versions && process.versions.node ) {

		const spec = '../physics/nodeData.js';
		const mod = await import( /* @vite-ignore */ spec );
		mod.loadNodeData();
		return true;

	}

	const index = await ( await fetch( base + '/motors/index.json' ) ).json();
	const fil = await ( await fetch( base + '/filaments.json' ) ).json();
	setMotorLibrary( makeMotorLibrary( index, () => { throw new Error( 'motor curves are not loaded by the import module' ); } ) );
	setFilaments( fil );
	return true;

}

export const motorIndex = () => { const l = getMotorLibrary(); return l ? l.index : null; };
