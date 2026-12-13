// Whether the capuchin can ride a rocket, from its real size. Meters throughout; `size` is the game scale.
//
// A capuchin's hand spans about 6.5 cm and he weighs about 3 kg. Hugging a tube, each hand must wrap at least a quarter of
// its circumference (pi * d / 4 <= span), which caps the diameter near 8 cm. Under 2 cm the tube is thinner than his
// fingers are long and cannot take his weight. Hanging from his hands his body needs about half a meter of tube below the
// nose cone shoulder for his feet, so a rocket with less airframe than that is too short to ride.

export const HAND_SPAN = 0.065;
export const RIDE = { dMin: 0.02, dMax: 0.08, tube: 0.5, hand: 0.15, feet: 0.36 };

// the station, up the rocket, where the nose cone's shoulder sits: the shock cord hook is here too
export function shoulderOf( L, noseLen ) {

	const top = Number.isFinite( noseLen ) && noseLen > 0 ? L - noseLen * 0.001 : L;
	return Math.min( Math.max( top, 0.51 * L ), 0.97 * L );

}

// where the grip frame (his chest) sits on the axis, given the shoulder station: the hands just under the shoulder, so the
// chest is a hand length below that, and never so low that his feet end up in the pad plate
export function gripHeight( shoulder, plateTop = 0 ) {

	return Math.max( shoulder - 0.03 - RIDE.hand, RIDE.feet + 0.03 + plateTop );

}

// { ok, why, notice }: why is the short reason beside the switch, notice the one line shown at launch
export function rideFit( { L, d, noseLen = 0, size = 1 } ) {

	const k = size || 1, dia = d * k, tube = shoulderOf( L, noseLen ) * k;
	if ( dia > RIDE.dMax ) return { ok: false, why: 'Too wide to grip', notice: 'Too wide to grip: he\'ll watch from the ground.' };
	if ( dia < RIDE.dMin ) return { ok: false, why: 'Too thin to hold', notice: 'Too thin to hold: he\'ll watch from the ground.' };
	if ( tube < RIDE.tube ) return { ok: false, why: 'Too short to hang from', notice: 'Too short to hang from: he\'ll watch from the ground.' };
	return { ok: true, why: '', notice: '' };

}
