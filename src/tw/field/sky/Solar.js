import { Vector3 } from '../../engine/math/index.js';

// Sun position from latitude, day of year and local solar clock hour: the NOAA general solar
// position equations (fractional year, equation of time, declination, hour angle). The hour is
// local solar time (12 = the sun on the meridian after the equation-of-time shift is removed).
// Returns a world direction toward the sun: x east, y up, z south (so north is -z).
export function solarPosition( latitudeDeg, dayOfYear, hour, out = new Vector3() ) {

	const rad = Math.PI / 180;
	const g = 2 * Math.PI / 365 * ( dayOfYear - 1 + ( hour - 12 ) / 24 );
	const eqtime = 229.18 * ( 0.000075 + 0.001868 * Math.cos( g ) - 0.032077 * Math.sin( g ) - 0.014615 * Math.cos( 2 * g ) - 0.040849 * Math.sin( 2 * g ) );
	const decl = 0.006918 - 0.399912 * Math.cos( g ) + 0.070257 * Math.sin( g ) - 0.006758 * Math.cos( 2 * g ) + 0.000907 * Math.sin( 2 * g ) - 0.002697 * Math.cos( 3 * g ) + 0.00148 * Math.sin( 3 * g );
	// the clock is local solar time, so the equation of time shifts the hour angle by eqtime minutes
	const tst = hour * 60 + eqtime;
	const ha = ( tst / 4 - 180 ) * rad;
	const lat = latitudeDeg * rad;
	const sinEl = Math.sin( lat ) * Math.sin( decl ) + Math.cos( lat ) * Math.cos( decl ) * Math.cos( ha );
	const el = Math.asin( Math.max( - 1, Math.min( 1, sinEl ) ) );
	const cosEl = Math.cos( el );
	// azimuth clockwise from north
	const cosAz = ( Math.sin( decl ) - Math.sin( el ) * Math.sin( lat ) ) / Math.max( 1e-6, cosEl * Math.cos( lat ) );
	let az = Math.acos( Math.max( - 1, Math.min( 1, cosAz ) ) );
	if ( ha > 0 ) az = 2 * Math.PI - az; // afternoon: west of south
	return out.set( Math.sin( az ) * cosEl, Math.sin( el ), - Math.cos( az ) * cosEl ).normalize();

}
