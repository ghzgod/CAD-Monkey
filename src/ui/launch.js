// The Launch object, defaults, and a validator for the shape in src/contracts.js.
export const FILAMENT_COLOURS = { // as printed: a typical spool colour per filament
	PLA: '#e9e6df', PETG: '#9db7c9', ABS: '#cfd0d2', ASA: '#8e9296', PC: '#d9dde0', 'PLA-CF': '#2b2c2f', 'PETG-CF': '#27292c', 'PA-CF': '#323438', TPU: '#e8742c',
};

export const GUIDES = { rod: { name: 'Rod', length: 0.91 }, rail: { name: 'Rail', length: 1.22 } };

export function defaultEnv() {

	return {
		altitude: 0, temperature: 297.15, pressure: 101325, humidity: 0.55,
		windSpeed: 4, windFrom: 1.5 * Math.PI, gustiness: 0.25, cloud: 0.2, rain: 0,
		sun: { latitude: 38.9, dayOfYear: 172, hour: 16.67 }
	};

}

export const randomSeed = () => ( crypto.getRandomValues( new Uint32Array( 1 ) )[ 0 ] >>> 0 );
export const motorName = ( m ) => ( m.manufacturer + ' ' + m.designation ).trim();

/** nylon chute mass, kg: canopy and lines */
export const chuteMass = ( d ) => 0.002 + 0.07 * Math.PI * d * d / 4;

/** diameter for a 5 m/s descent, 5 cm steps */
export function chuteFor( mass, cd ) {

	const d = Math.sqrt( 8 * mass * 9.81 / ( Math.PI * 1.2 * cd * 25 ) );
	return Math.min( 1.2, Math.max( 0.2, Math.round( d * 20 ) / 20 ) );

}

/**
 * @param {Object} u  the launch panel's settings
 * @returns {import('../contracts.js').Launch}
 */
export function buildLaunch( u ) {

	return {
		motorId: u.motorId,
		delay: u.deploy === 'apogee' ? 0 : u.delay,
		deploy: u.deploy,
		parachute: { diameter: u.chuteD, cd: u.chuteCd, mass: chuteMass( u.chuteD ) },
		rail: { length: u.railLen, angle: u.railAngle, heading: u.railHeading || 0 },
		env: u.env || defaultEnv(),
		monkey: { ride: !! u.ride, canopy: u.canopy },
		seed: u.seed >>> 0,
		...( u.motorCount > 1 ? { motorCount: u.motorCount | 0 } : {} )
	};

}

const num = ( v ) => typeof v === 'number' && Number.isFinite( v );

/** returns a list of problems with the object, empty when it matches the contract */
export function validateLaunch( l ) {

	const bad = [];
	const need = ( ok, what ) => { if ( ! ok ) bad.push( what ); };
	need( l && typeof l.motorId === 'string' && l.motorId.length > 0, 'motorId' );
	need( num( l.delay ) && l.delay >= 0, 'delay' );
	need( l.deploy === 'ejection' || l.deploy === 'apogee', 'deploy' );
	need( l.parachute && num( l.parachute.diameter ) && num( l.parachute.cd ) && num( l.parachute.mass ), 'parachute' );
	need( l.rail && num( l.rail.length ) && num( l.rail.angle ) && num( l.rail.heading ), 'rail' );
	const e = l.env;
	need( e && [ 'altitude', 'temperature', 'pressure', 'humidity', 'windSpeed', 'windFrom', 'gustiness', 'cloud', 'rain' ].every( ( k ) => num( e[ k ] ) ), 'env' );
	need( e && e.sun && num( e.sun.latitude ) && num( e.sun.dayOfYear ) && num( e.sun.hour ), 'env.sun' );
	need( l.monkey && typeof l.monkey.ride === 'boolean' && ( l.monkey.canopy === 'umbrella' || l.monkey.canopy === 'parachute' ), 'monkey' );
	need( Number.isInteger( l.seed ) && l.seed >= 0 && l.seed <= 0xFFFFFFFF, 'seed' );
	need( l.motorCount === undefined || ( Number.isInteger( l.motorCount ) && l.motorCount >= 1 ), 'motorCount' );
	const allowed = [ 'motorId', 'delay', 'deploy', 'parachute', 'rail', 'env', 'monkey', 'seed', 'motorCount' ];
	for ( const k of Object.keys( l ) ) if ( ! allowed.includes( k ) ) bad.push( 'extra key ' + k );
	return bad;

}
