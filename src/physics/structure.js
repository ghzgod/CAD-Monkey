// Structure: fin flutter boundary (NACA TN 4197, Martin 1958, as corrected in Bennett 2023), tube buckling and
// compression at peak thrust with Z-layer derating, coupler shear at opening shock, landing energy.
//
// Flutter (Martin 1958, NACA TN 4197 summary form):
//   Vf = a sqrt( G_E / ( DN * A^3 / (t/c)^3 * (lambda + 1) / (2 (A + 2)) * (p / p0) ) )
//   A = b^2 / S (b semi-span, S fin area), t/c root thickness ratio, lambda tip/root, DN = 39.3 psi (2.67 p0) default.
// Source worked example: Bennett, "Fin Flutter Analysis Revisited (Again)", Peak of Flight 615 (2023).

const P0 = 101325;
const DN_DEFAULT = (39.294 / 14.696) * P0; // 2.6738 p0 for epsilon = 0.25

/**
 * @param {{span:number,rootChord:number,tipChord:number,thickness:number}} f
 * @param {number} G effective shear modulus, Pa
 * @param {number} a speed of sound, m/s
 * @param {number} P air pressure, Pa
 * @param {number} [DN] denominator constant, Pa
 */
export function flutterVelocity(f, G, a, P, DN = DN_DEFAULT) {
  const area = 0.5 * f.span * (f.rootChord + f.tipChord);
  const A = (f.span * f.span) / area;
  const tc = f.thickness / f.rootChord;
  const lam = f.tipChord / f.rootChord;
  const den = ((DN * Math.pow(A, 3)) / Math.pow(tc, 3)) * ((lam + 1) / (2 * (A + 2))) * (P / P0);
  return a * Math.sqrt(G / den);
}

/** Effective in-plane shear modulus of a printed fin: shell fraction carries full G, infill carries infill^2 of it
 *  (stretch-dominated lattices scale roughly with density squared under shear), edge-printed fins lose to the layer bond. */
export function effectiveShear(mat, print, thickness, orientation = 'flat') {
  const shell = Math.min(1, (2 * (print.walls || 2) * (print.lineWidth || 0.0004)) / Math.max(thickness, 1e-4));
  const fill = Math.min(1, Math.max(0, print.infill ?? 0.2));
  let G = mat.shearModulus * (shell + (1 - shell) * fill * fill);
  if (orientation === 'edge') G *= Math.min(1, (mat.tensileZ / mat.tensileXY) * 0.9);
  return G;
}

const wallOf = (spec) => Math.max(0.0008, (spec.print.walls || 2) * (spec.print.lineWidth || 0.0004));

/** tube capacity under axial compression, N. Z-layer derated: the axis is the build axis. */
export function tubeCapacity(spec, mat, weib = 1) {
  const r = spec.refRadius, t = wallOf(spec);
  const Ez = mat.youngsModulus * 0.85;
  const I = Math.PI * r * r * r * t;
  const L = spec.length;
  const euler = (Math.PI * Math.PI * Ez * I) / (L * L); // pinned-pinned
  const shell = 2 * Math.PI * r * t * 0.6 * 0.25 * ((Ez * t) / r); // classical 0.6 E t/R with 0.25 knockdown
  const crush = 2 * Math.PI * r * t * 1.05 * mat.tensileZ * weib;
  return { euler, shell, crush, capacity: Math.min(euler, shell * weib, crush), wall: t };
}

/** coupler shear capacity, N: ring of the coupler wall in shear, Z-derated strength tau = 0.55 sigma_z */
export function couplerCapacity(spec, mat, weib = 1) {
  const d = spec.recoveryBay ? spec.recoveryBay.bayDiameter : 2 * spec.refRadius;
  const t = wallOf(spec);
  return 0.5 * Math.PI * d * t * 0.55 * mat.tensileZ * weib;
}

/** energy the nose and tube junction can crush before cracking, J: u = 0.5 sigma eps over a ring of length D/2 */
export function landingCapacity(spec, mat, weib = 1) {
  const r = spec.refRadius, t = wallOf(spec);
  const u = 0.5 * mat.tensileXY * Math.min(mat.elongation, 0.12);
  return u * 2 * Math.PI * r * t * r * weib;
}

export const wallThickness = wallOf;
