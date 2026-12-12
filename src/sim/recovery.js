// Recovery: parachute CdS ramps in after an inflation lag, opening shock F = Cx q S Cd with Cx drawn per flight,
// shock cord and coupler loads. OpenRocket technical documentation 4.2.5 (recovery devices); Knacke (Parachute
// Recovery Systems Design Manual) for the fill distance.

/** Cx opening-force factor, 1.2 to 2.0 depending on the packing and the speed at deployment. */
export const drawCx = (rng) => (rng ? rng.range(1.2, 2.0) : 1.6);

export function makeChute(launch, rng) {
  const d = launch.parachute.diameter || 0;
  const area = (Math.PI * d * d) / 4;
  const cdFlight = launch.parachute.cd * (rng ? rng.normal(1, 0.05) : 1);
  const CdS = Math.max(cdFlight, 0) * area;
  return {
    diameter: d, area, CdS, mass: launch.parachute.mass || 0, Cx: drawCx(rng),
    lag: 0.15, // ejection charge to canopy leaving the tube, s
    tDeploy: null, tFill: 0.5, vDeploy: 0, qDeploy: 0, shock: 0,
  };
}

/** Start inflation at time t with air-relative speed v and density rho. */
export function openChute(ch, t, v, rho) {
  ch.tDeploy = t;
  ch.vDeploy = v;
  ch.qDeploy = 0.5 * rho * v * v;
  // fill distance about 8 canopy diameters (Knacke), bounded for very slow or very fast deployment
  ch.tFill = Math.min(2.0, Math.max(0.1, (8 * ch.diameter) / Math.max(v, 1)));
  ch.shock = ch.Cx * ch.qDeploy * ch.CdS;
}

/** inflation 0..1 at time t */
export function inflation(ch, t) {
  if (ch.tDeploy === null || t < ch.tDeploy) return 0;
  const r = Math.min(1, (t - ch.tDeploy) / ch.tFill);
  return r * r * (3 - 2 * r);
}

/** CdS in effect at time t. */
export const chuteCdS = (ch, t) => ch.CdS * inflation(ch, t);

/** opening shock force, N: F = Cx q S Cd */
export const openingShock = (ch) => ch.shock;

/** Shock cord load is the opening shock plus the inertia of the nose and the cord (small): the cord sees the full F. */
export const cordLoad = (ch) => ch.shock;

/** Printed lug or coupler rating helper: cross-section area and strength give a load, N. */
export const sectionLoad = (area, strength) => area * strength;
