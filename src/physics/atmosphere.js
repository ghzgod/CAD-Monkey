// Atmosphere: USSA 1976 to 86 km with ground offsets taken from the Environment, CIPM-2007 moist air density,
// Sutherland viscosity, speed of sound, oxygen partial pressure.
// USSA 1976: NOAA/NASA/USAF, NASA-TM-X-74335. CIPM-2007: Picard et al., Metrologia 45 (2008) 149.

export const G0 = 9.80665;
export const R_AIR = 287.05287; // J/(kg K), dry air, USSA 1976
export const R_UNIV = 8.314472;
export const R_EARTH = 6356766; // USSA 1976 geopotential radius
export const SEA_LEVEL_P = 101325;
export const SEA_LEVEL_T = 288.15;
export const O2_FRACTION = 0.20946;
export const O2_SEA_LEVEL = SEA_LEVEL_P * O2_FRACTION; // Pa, standard sea level partial pressure

const MA = 28.96546e-3; // kg/mol dry air, CIPM-2007 (400 ppm CO2)
const MV = 18.01528e-3;

// geopotential base heights (m) and lapse rates (K/m) of the USSA 1976 layers to 86 km
const HB = [0, 11000, 20000, 32000, 47000, 51000, 71000, 84852];
const LB = [-0.0065, 0, 0.001, 0.0028, 0, -0.0028, -0.002];

export const geopotential = (h) => (R_EARTH * h) / (R_EARTH + h);
export const gravityAt = (h) => G0 * Math.pow(R_EARTH / (R_EARTH + h), 2);

/** Saturation vapour pressure of water, Pa (CIPM-2007), T in K. */
export function saturationPressure(T) {
  const A = 1.2378847e-5, B = -1.9121316e-2, C = 33.93711047, D = -6.3431645e3;
  return Math.exp(A * T * T + B * T + C + D / T);
}

/** Moist air density by CIPM-2007. T K, P Pa, rh 0..1. */
export function moistDensity(T, P, rh) {
  const t = T - 273.15;
  const f = 1.00062 + 3.14e-8 * P + 5.6e-7 * t * t;
  const xv = Math.min(1, (rh * f * saturationPressure(T)) / P);
  const a0 = 1.58123e-6, a1 = -2.9331e-8, a2 = 1.1043e-10;
  const b0 = 5.707e-6, b1 = -2.051e-8, c0 = 1.9898e-4, c1 = -2.376e-6, d = 1.83e-11, e = -0.765e-8;
  const pt = P / T;
  const Z = 1 - pt * (a0 + a1 * t + a2 * t * t + (b0 + b1 * t) * xv + (c0 + c1 * t) * xv * xv) + pt * pt * (d + e * xv * xv);
  return (P * MA) / (Z * R_UNIV * T) * (1 - xv * (1 - MV / MA));
}

/** Sutherland viscosity, Pa s. */
export const viscosity = (T) => (1.458e-6 * Math.pow(T, 1.5)) / (T + 110.4);

/**
 * Build an atmosphere from the Environment. Layer lapse rates are the standard ones; the temperature and pressure
 * at the field are the Environment's (so a hot day or a low-pressure day shifts the whole column), and the column is
 * integrated hydrostatically upward from there. With altitude 0, 288.15 K, 101325 Pa it is exactly USSA 1976.
 * @param {{altitude:number,temperature:number,pressure:number,humidity:number}} env
 */
export function makeAtmosphere(env) {
  const alt = env.altitude || 0;
  const H0 = geopotential(alt);
  const layers = [];
  let T = env.temperature, P = env.pressure;
  let Hcur = H0;
  for (let i = 0; i < LB.length; i++) {
    if (H0 >= HB[i + 1]) continue;
    const Hs = Math.max(H0, HB[i]);
    const He = HB[i + 1];
    layers.push({ H0: Hs, H1: He, T0: T, P0: P, L: LB[i] });
    const dH = He - Hs;
    if (LB[i] === 0) P *= Math.exp((-G0 * dH) / (R_AIR * T));
    else {
      const Tn = T + LB[i] * dH;
      P *= Math.pow(Tn / T, -G0 / (R_AIR * LB[i]));
      T = Tn;
    }
    Hcur = He;
  }
  const rh0 = Math.min(1, Math.max(0, env.humidity || 0));
  const last = layers[layers.length - 1];

  /** state at height y above the pad (m) */
  function at(y) {
    const h = Math.max(alt + y, -400);
    const H = geopotential(h);
    let ly = last;
    for (let i = 0; i < layers.length; i++) if (H < layers[i].H1) { ly = layers[i]; break; }
    const dH = Math.min(H, 86000) - ly.H0;
    let Tl, Pl;
    if (ly.L === 0) { Tl = ly.T0; Pl = ly.P0 * Math.exp((-G0 * dH) / (R_AIR * ly.T0)); }
    else { Tl = ly.T0 + ly.L * dH; Pl = ly.P0 * Math.pow(Tl / ly.T0, -G0 / (R_AIR * ly.L)); }
    // humidity decays with height, gone above the troposphere
    const rh = rh0 * Math.exp(-Math.max(y, 0) / 2000) * (H < 11000 ? 1 : 0);
    const rho = rh > 1e-4 ? moistDensity(Tl, Pl, rh) : Pl / (R_AIR * Tl);
    return {
      T: Tl, P: Pl, rho, rh,
      mu: viscosity(Tl),
      a: Math.sqrt(1.4 * R_AIR * Tl),
      pO2: Pl * O2_FRACTION,
      g: gravityAt(h),
    };
  }
  return { at, altitude: alt, layers };
}

/** Standard atmosphere (dry) at geometric altitude h m, for the reference tables. */
export function ussa76(h) {
  return makeAtmosphere({ altitude: 0, temperature: SEA_LEVEL_T, pressure: SEA_LEVEL_P, humidity: 0 }).at(h);
}

/** Descent through an atmosphere with the same ground state: helper for tests. */
export const envDefault = () => ({ altitude: 0, temperature: SEA_LEVEL_T, pressure: SEA_LEVEL_P, humidity: 0.5 });
