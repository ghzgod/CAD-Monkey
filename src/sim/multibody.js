// Recovery multibody: after the ejection charge fires the rocket is three coupled bodies.
//
//   airframe  rigid body, 6 DOF, mass and inertia from the import mass model less the nose cone and the canopy
//   nose cone rigid body, 6 DOF, its own mass and inertia from the import mass model, own drag by attitude
//   knot      point mass at the canopy attachment on the shock cord: the canopy's mass, the cord's mass and the canopy drag
//
// The shock cord is two tension-only elastic segments, airframe to knot and knot to nose cone. Each is a spring with
// stiffness EA / l0 and a dashpot, and carries no load while slack:  T = max( 0, k (l - l0) + c dl/dt )  for l > l0, else 0.
// Drag on the two rigid bodies is strip theory: the crossflow drag of every strip along the axis is integrated with the
// strip's own velocity (v + omega x r), so a swinging body feels the damping of its own rotation, plus an axial term
// whose coefficient depends on which end faces the flow. Everything integrates together in the flight's RK45.
//
// Touchdown uses the soil model of the crash breakup (breakup.js SOIL): a plastic Winkler bed with Walton-Braun
// hysteresis, Poncelet and viscous terms, regularised Coulomb friction and rolling resistance, on skin points of each body.
// The canopy is a drag area whose fill follows the relative wind: it stays full in a wind that holds the fabric up, and
// collapses and drapes when the dynamic pressure no longer carries its weight.
//
// State (37): airframe cg (x y z, vx vy vz, quaternion xyzw model to world, omega in the body frame) at 0,
// nose cone the same layout at 13, knot (x y z, vx vy vz) at 26, then four energy accumulators (work of the air on the
// system, cord damping, friction, work done on the soil) and the canopy fill. The body frame has +Y along the axis to the tip.

import { SOIL } from './breakup.js';

const PI = Math.PI;
export const N_STATE = 45;
const OB = 0, ON = 13, OK = 26, OW = 32, OI = 36, OP = 37, OC = 39; // OP, OP + 1: twist angle of cord A and cord B, rad; OC..OC+5: canopy point mass (x y z vx vy vz)
const AM_LAT = 0.41, AM_AX = 1.07; // apparent mass coefficients, geometric means of the published ranges (see rhs)
const K_LOAD = SOIL.coneIndex / SOIL.yieldDepth;
const K_UNLOAD = K_LOAD / (SOIL.restitution * SOIL.restitution);
// Coulomb friction is regularised as tanh(v / SLIP). The breakup solver, which takes tiny fixed steps, uses 0.01 m/s; the
// adaptive recovery integrator takes 0.05 m/s (a 5 cm/s creep under a sticking contact) so a resting body is not stiff.
const SLIP = 0.05;

// ---------------------------------------------------------------------------------------------- constants

// Drag of a finite cylinder in crossflow against its length to diameter ratio: Hoerner, Fluid-Dynamic Drag, section 3
// (l/d 1: 0.63, 2: 0.68, 5: 0.74, 10: 0.82, 20: 0.91, 40: 0.98, infinite: 1.20).
// https://archive.org/details/FluidDynamicDragHoerner
const CYL_CDN = [[1, 0.63], [2, 0.68], [5, 0.74], [10, 0.82], [20, 0.91], [40, 0.98], [1e6, 1.2]];
export function cylinderCdN(ld) {
  if (ld <= CYL_CDN[0][0]) return CYL_CDN[0][1];
  for (let i = 1; i < CYL_CDN.length; i++) {
    if (ld <= CYL_CDN[i][0]) {
      const [x0, y0] = CYL_CDN[i - 1], [x1, y1] = CYL_CDN[i];
      const f = (Math.log(ld) - Math.log(x0)) / (Math.log(x1) - Math.log(x0));
      return y0 + (y1 - y0) * f;
    }
  }
  return 1.2;
}

// Axial drag coefficients on the frontal area pi R^2 (Hoerner, same book: a blunt-ended cylinder face-on 0.8 to 1.2, an
// open hollow cone or cup facing the flow 1.2 to 1.4, a streamlined forebody with an open base about 0.4):
//   airframe  flow arriving at its forward (open tube) end 1.0, at its aft end (motor, fins) 0.9
//   nose cone flow arriving at the tip 0.45, at the open shoulder 1.2
// https://archive.org/details/FluidDynamicDragHoerner
export const CD_AX = { bodyFwd: 1.0, bodyAft: 0.9, noseFwd: 0.45, noseAft: 1.2 };

// Shock cord. 3 mm braided nylon: breaking load 2.90 kN (https://prorope.eu/blogs/news/3-mm-nylon-braided-cord-breaking-strength-test),
// relative density 1.14 and 9.2 % elongation at 20 % of the break load for double-braid nylon
// (https://shop.marlowropes.com/content/files/datasheets/defence/datasheets%20with%20iso%2014001/braidline%20nylon%20.pdf).
// Secant stiffness EA = 0.20 MBL / 0.092 = 6.3 kN for 3 mm; scaled with the cross-section (d^2). Linear mass: the 1140 kg/m3 fibre
// density times 0.8 fill of the braid (assumed). Damping ratio of the axial mode: 0.5 of critical (zetaAxial), so a snatch
// returns exp(-pi z / sqrt(1 - z^2)) = 0.21 of its closing speed, not the 0.62 of a lightly damped spring. The sourced fact is
// qualitative: a textile cord is a "soft spring" with "hysteresis large and the rebound slight because the elastic recovery is
// relatively small", and nylon cord absorbs a lot of energy (Irvin Industries, Recovery Systems Design Guide, AFFDL-TR-78-151,
// ch. 6 Deployment Forces (Snatch) and ch. 7 Effective Spring Constant, https://archive.org/details/DTIC_ADA070251;
// Newlands, Parachute recovery system design for large rocket vehicles, names the riser's energy absorption as the main snatch
// load control, https://www.aspirespace.org.uk/downloads/Parachute%20recovery%20system%20design%20for%20large%20rocket%20vehicles.pdf).
// No published figure for a hobby cord was found, so 0.5 is an assumption inside that "rebound slight" bound (0.15 left 7+
// snatches). The torsional mode keeps zeta 0.15.
//
// Torsion. A cord anchored at the canopy resists the roll of the body it hangs: torque = (GJ / l) twist. Solid nylon rod:
// G = E / (2 (1 + nu)) with E 2.6 to 3.0 GPa and nu 0.39 (Goodfellow nylon 6/66 datasheet,
// https://www.goodfellow.com/usa/technical_data/pdf/download?sku=1000026388), E = 2.8 GPa gives G = 1.0 GPa; a round section has
// J = pi d^4 / 32. No braid reduction factor could be sourced as a number: the measured torsional stiffness of a braided nylon
// parachute line rises with tension and is read as an effective GJ (Barry et al. 2024, https://doi.org/10.1177/15589250241291167;
// the mesomechanical model of Dacron line gives GJ in a figure only, https://www.mdpi.com/2673-7248/5/2/10). So GJ here is the
// solid-rod value times the 0.8 fill of the braid: an UPPER BOUND, the real braid at the 0.1 to 0.5 N a hanging cone carries is
// softer. A softer cord winds up more turns before it stops the roll, it does not change what the roll ends at. Damping ratio
// 0.15 of critical, as for the axial mode (assumed, same reasoning).
export function nylonCord(d = 3e-3) {
  const s = (d / 3e-3) * (d / 3e-3);
  const mbl = 2900 * s;
  return { GJ: 0.8 * (2.8e9 / (2 * 1.39)) * (PI * d ** 4) / 32, diameter: d, breakLoad: mbl, EA: (0.2 * mbl) / 0.092, linearMass: 1140 * 0.8 * (PI * d * d) / 4, zeta: 0.15, zetaAxial: 0.5 };
}

// Ejection charge: a gas pressure p acting on the nose shoulder bore pushes the nose cone and canopy out of the tube over the
// shoulder length (one calibre). Pressure for a typical charge 10 to 15 psi, halved for leaks and the falling pressure as the
// volume grows (the same 50 % derating the Apogee Peak of Flight newsletter applies):
// https://www.apogeerockets.com/Peak-of-Flight/Newsletter678  and  https://www.rocketryforum.com/rocket-calculators/ejection-charge/
export const CHARGE = { pressure: 0.5 * 15 * 6894.757, strokeCalibres: 1.0 };

// ---------------------------------------------------------------------------------------------- quaternion helpers

function rotate(q, x, y, z, out) {
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  out[0] = x + qw * tx + (qy * tz - qz * ty);
  out[1] = y + qw * ty + (qz * tx - qx * tz);
  out[2] = z + qw * tz + (qx * ty - qy * tx);
}
const _iq = [0, 0, 0, 1];
function unrotate(q, x, y, z, out) {
  _iq[0] = -q[0]; _iq[1] = -q[1]; _iq[2] = -q[2]; _iq[3] = q[3];
  rotate(_iq, x, y, z, out);
}

// ---------------------------------------------------------------------------------------------- descriptors

/**
 * A rigid body: mass, axisymmetric inertia, drag strips and the cord attachment, all in its own frame (y along the axis).
 * frame: y of its geometry in the frame it is described in; cgY is the cg in that frame.
 */
function makeBody({ m, It, Ia, cgY, y0, y1, width, cdn, A, cdFwd, cdAft, attachY, nStrips = 8, pts = [], radius = 0.02 }) {
  const strips = [], dl = (y1 - y0) / nStrips;
  for (let i = 0; i < nStrips; i++) {
    const y = y0 + (i + 0.5) * dl;
    strips.push({ y: y - cgY, dl, w: width(y) });
  }
  // contact skin points: [y, x, z, nx, ny, nz, area] in the geometry frame; stored cg-relative with the hysteresis state
  const n = pts.length;
  const c = { n, px: new Float64Array(n), py: new Float64Array(n), pz: new Float64Array(n), nx: new Float64Array(n), ny: new Float64Array(n), nz: new Float64Array(n), area: new Float64Array(n), dPk: new Float64Array(n), pPk: new Float64Array(n) };
  pts.forEach((p, i) => { c.py[i] = p[0] - cgY; c.px[i] = p[1]; c.pz[i] = p[2]; c.nx[i] = p[3]; c.ny[i] = p[4]; c.nz[i] = p[5]; c.area[i] = p[6]; });
  let reach = 0;
  for (let i = 0; i < n; i++) reach = Math.max(reach, Math.hypot(c.px[i], c.py[i], c.pz[i]));
  return { m, It, Ia, strips, cdn, A, cdFwd, cdAft, ya: attachY - cgY, xa: 0, cgY, contact: c, radius, reach };
}

/** Skin points of a body of revolution: rings along the axis at radius r(y), plus end caps. */
function revolutionPoints(rings, rOf, drOf, y0, y1, nAround, caps) {
  const pts = [], dl = (y1 - y0) / rings;
  for (let i = 0; i < rings; i++) {
    const y = y0 + (i + 0.5) * dl, r = rOf(y), dr = drOf(y), sl = Math.sqrt(1 + dr * dr);
    for (let k = 0; k < nAround; k++) {
      const th = (2 * PI * (k + 0.5)) / nAround, cx = Math.cos(th), cz = Math.sin(th);
      pts.push([y, r * cx, r * cz, cx / sl, -dr / sl, cz / sl, (2 * PI * r * dl * sl) / nAround]);
    }
  }
  for (const c of caps) {
    for (let k = 0; k < c.n; k++) {
      const th = (2 * PI * (k + 0.5)) / c.n;
      pts.push([c.y, c.r * Math.cos(th), c.r * Math.sin(th), 0, c.ny, 0, c.area / c.n]);
    }
    if (c.centre) pts.push([c.y, 0, 0, 0, c.ny, 0, c.centre]);
  }
  return pts;
}

/** Estimated nose cone when the spec carries no part mass: a thin shell of the printed wall. */
export function noseProps(spec, mat) {
  const nose = spec.body && spec.body[0] && spec.body[0].type === 'nose' ? spec.body[0] : null;
  const ln = nose ? nose.length : 0.15 * spec.length;
  const Rn = nose ? Math.max(nose.r0, nose.r1) : spec.refRadius;
  if (spec.noseCone && spec.noseCone.mass > 0) return { ...spec.noseCone, length: ln, R: Rn, estimated: false };
  const wall = Math.max(0.0008, (spec.print.walls || 2) * (spec.print.lineWidth || 0.0004));
  const area = PI * Rn * Math.sqrt(Rn * Rn + ln * ln) * 0.9; // a cone-like shell
  const mass = area * wall * (mat && mat.density ? mat.density : 1240) * 1.1;
  const cg = ln * 0.62; // station from the tip: a shell cone's centroid sits two thirds of the way to the base
  const Ia = 0.5 * mass * Rn * Rn;
  const It = mass * (Rn * Rn / 4 + (ln * ln) / 18);
  return { mass, cg, Ia, It, length: ln, R: Rn, estimated: true };
}

/**
 * Build the three body system from the whole rocket's mass properties at the ejection instant.
 * ctx: { spec, mat, pp: {m, cg, It, Ia} whole rocket incl. motor and canopy, chute: {mass, CdS, Cx, diameter},
 *        sChute (canopy station from the tip), finsLost, g }
 */
export function buildRecovery(ctx) {
  const { spec, pp, chute, finsLost } = ctx;
  const L = spec.length;
  const nose = noseProps(spec, ctx.mat);
  const yBase = L - nose.length; // the shoulder plane, model frame
  const R = spec.refRadius;
  const mn = Math.min(nose.mass, 0.6 * pp.m), mc = chute.mass || 0;
  const mb = pp.m - mn - mc;
  const sn = nose.cg, sc = ctx.sChute;
  // airframe less the nose cone and the canopy: cg, then the transverse inertia about the new cg (parallel axis)
  const cgB = (pp.m * pp.cg - mn * sn - mc * sc) / mb; // station from the tip
  const ItAbout = pp.It + pp.m * (pp.cg - cgB) * (pp.cg - cgB);
  const Itb = Math.max(1e-9, ItAbout - (nose.It + mn * (sn - cgB) * (sn - cgB)) - mc * (sc - cgB) * (sc - cgB));
  const Iab = Math.max(1e-9, pp.Ia - nose.Ia);
  const ycgB = L - cgB; // model frame y of the airframe cg

  // crossflow width along the airframe: the tube plus the fins' mean projected width over their chord
  const fins = finsLost ? [] : (spec.finSets || []);
  const bodyWidth = (y) => {
    let w = 2 * R;
    for (const f of fins) {
      const yTop = L - f.s0, yBot = L - f.s0 - f.rootChord;
      if (y >= yBot && y <= yTop) w += ((2 / PI) * f.n * 0.5 * (f.rootChord + f.tipChord) * f.span) / f.rootChord;
    }
    return w;
  };
  const lb = yBase;
  const wallT = Math.max(0.0008, (spec.print.walls || 2) * (spec.print.lineWidth || 0.0004));
  const bodyPts = revolutionPoints(12, () => R, () => 0, 0, yBase, 12, [
    { y: 0, r: 0.6 * R, n: 6, ny: -1, area: PI * R * R * 6 / 7, centre: PI * R * R / 7 }, // the closed aft end
    { y: yBase, r: R * 0.97, n: 12, ny: 1, area: SOIL.plug * PI * R * R }, // the open forward end: a partial soil plug
  ]);
  const B = makeBody({
    m: mb, It: Itb, Ia: Iab, cgY: ycgB, y0: 0, y1: yBase, width: bodyWidth,
    cdn: cylinderCdN(lb / (2 * R)), A: PI * R * R, cdFwd: CD_AX.bodyFwd, cdAft: CD_AX.bodyAft, attachY: yBase, nStrips: 10, pts: bodyPts, radius: R,
  });
  // nose cone frame: origin at the base plane, +Y toward the tip
  const ln = nose.length, Rn = nose.R, cgNy = ln - sn;
  const nrOf = (y) => Rn * Math.sqrt(Math.max(1e-4, 1 - y / ln));
  const ndrOf = (y) => -Rn / (2 * ln * Math.sqrt(Math.max(1e-4, 1 - y / ln)));
  const nosePts = revolutionPoints(8, nrOf, ndrOf, 0, 0.96 * ln, 10, [
    { y: 0, r: Rn, n: 12, ny: -1, area: 2 * PI * Rn * wallT }, // the rim of the open shoulder end
    { y: ln, r: 0, n: 1, ny: 1, area: PI * (0.03 * Rn) ** 2 }, // the tip
  ]);
  const N = makeBody({
    m: mn, It: nose.It, Ia: nose.Ia, cgY: cgNy, y0: 0, y1: ln, width: (y) => 2 * Rn * Math.sqrt(Math.max(0, 1 - y / ln)),
    cdn: cylinderCdN(ln / (2 * Rn)), A: PI * Rn * Rn, cdFwd: CD_AX.noseFwd, cdAft: CD_AX.noseAft, attachY: 0, nStrips: 6, pts: nosePts, radius: Rn,
  });

  // The eyelet the cord is tied to is never exactly on the axis: a 1 mm offset (assumed: a printed eye or a bolt hole sits within
  // a millimetre or so of the centre). Without it a cone that leaves the tube tip first would hang inverted for ever, balanced
  // on its cord like a pencil on its point; the offset makes the first cord snatch twist it over and hang tip down.
  N.xa = 1e-3;

  // the cord: 3 x the airframe length unless the spec says otherwise; the canopy joins it a quarter of the way from the nose
  const rec = spec.recovery || {};
  const cord = nylonCord(rec.cordDiameter || 3e-3);
  const Lc = rec.cordLength || 3 * lb;
  const fN = rec.chuteFromNose !== undefined ? rec.chuteFromNose : 0.25;
  const l0B = Lc * fN, l0A = Lc * (1 - fN);
  const mk = mc + cord.linearMass * Lc;
  const kA = cord.EA / l0A, kB = cord.EA / l0B;
  // Critical damping of a segment is 2 sqrt(k m_red), m_red the reduced mass of what hangs on its two ends. The knot is not
  // a free end: it is tied to the other segment and its body, so the far side of cord A is the knot plus the nose cone, of
  // cord B the knot plus the airframe. Reducing against the bare knot understated the critical damping.
  const mFarA = mk + mn, mFarB = mk + mb;
  const cA = 2 * cord.zetaAxial * Math.sqrt(kA * ((mb * mFarA) / (mb + mFarA)));
  const cB = 2 * cord.zetaAxial * Math.sqrt(kB * ((mn * mFarB) / (mn + mFarB)));

  const ktA = cord.GJ / l0A, ktB = cord.GJ / l0B;
  const ctA = 2 * cord.zeta * Math.sqrt(ktA * B.Ia), ctB = 2 * cord.zeta * Math.sqrt(ktB * N.Ia);
  const sys = makeSystem({ B, N, mk, mc, lineEA: 2 * cord.EA, A: { l0: l0A, k: kA, c: cA, kt: ktA, ct: ctA, diameter: cord.diameter }, Bc: { l0: l0B, k: kB, c: cB, kt: ktB, ct: ctB, diameter: cord.diameter }, g: ctx.g ?? 9.80665 });
  sys.info = {
    mass: { airframe: mb, nose: mn, knot: mk, canopy: mc, cord: cord.linearMass * Lc },
    noseEstimated: nose.estimated, cordLength: Lc, chuteFromNose: fN, cord: { ...cord, l0A, l0B, kA, kB, cA, cB, ktA, ktB, ctA, ctB },
    yBase, ycgB, cgNy, noseLength: ln, airframeLength: lb,
  };
  return sys;
}

// ---------------------------------------------------------------------------------------------- dynamics

export function makeSystem(cfg) {
  const { B, N, mk, A: cA, Bc: cB } = cfg;
  const cord0Zeta = 0.15; // as the cord (nylonCord.zeta)
  const mcan = cfg.mc || 0; // the canopy's own (fabric and line) mass, carried by the canopy point when flags.canopyOn
  const g = cfg.g;
  const sys = {
    cfg, B, N, mk, cordA: cA, cordB: cB, g,
    // frozen environment per integration interval: density and wind at each body
    env: { rhoB: 1.2, rhoN: 1.2, rhoK: 1.2, wB: [0, 0, 0], wN: [0, 0, 0], wK: [0, 0, 0] },
    flags: { aero: true, damp: true, twist: true, eyelet: true, canopyOn: false, shed: true, noseAero: true, pinKnot: false, noNose: false, bodies: true, ground: true, dynCanopy: false },
    cds: (t) => 0, // effective canopy CdS at time t while the canopy is scripted (the inflation curve)
    canopy: { CdS: 0, mass: 0, diameter: 0, phase: 0 }, // full canopy; its fill is state OI once flags.dynCanopy is set
    wc: { x: 0 },
    knotC: { dPk: 0, pPk: 0, area: 2e-3 }, canC: { dPk: 0, pPk: 0, area: 6e-3 }, ma: { lat: 0, ax: 0 }, line: { l0: 0, k: 0, c: 0 }, // the packed fabric and cord bundle: an assumed 2000 mm2 footprint on the turf
    acc: { air: 0, cord: 0, fric: 0, soil: 0 },
  };
  const qa = [0, 0, 0, 1], qb = [0, 0, 0, 1];
  const t3 = [0, 0, 0], t4 = [0, 0, 0], u3 = [0, 0, 0];
  const FB = [0, 0, 0], FN = [0, 0, 0], FK = [0, 0, 0], FC = [0, 0, 0];
  sys.pAir = 0;
  const TB = [0, 0, 0], TN = [0, 0, 0];
  const pa = [0, 0, 0], pn = [0, 0, 0], va = [0, 0, 0], vn = [0, 0, 0];

  // world position and velocity of the attach point of a body whose state starts at o
  function attach(s, o, ya, qq, p, v, xa = 0) {
    qq[0] = s[o + 6]; qq[1] = s[o + 7]; qq[2] = s[o + 8]; qq[3] = s[o + 9];
    const inv = 1 / Math.sqrt(qq[0] * qq[0] + qq[1] * qq[1] + qq[2] * qq[2] + qq[3] * qq[3]);
    qq[0] *= inv; qq[1] *= inv; qq[2] *= inv; qq[3] *= inv;
    rotate(qq, xa, ya, 0, t3);
    p[0] = s[o] + t3[0]; p[1] = s[o + 1] + t3[1]; p[2] = s[o + 2] + t3[2];
    const ox = s[o + 10], oy = s[o + 11], oz = s[o + 12];
    rotate(qq, -oz * ya, oz * xa, ox * ya - oy * xa, t4);
    v[0] = s[o + 3] + t4[0]; v[1] = s[o + 4] + t4[1]; v[2] = s[o + 5] + t4[2];
  }

  // cord tension from the end points: returns tension, writes unit vector from the body end toward the knot
  const U = [0, 0, 0];
  function tension(cord, p, v, kx, kv, out) {
    const dx = kx[0] - p[0], dy = kx[1] - p[1], dz = kx[2] - p[2];
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-12;
    U[0] = dx / l; U[1] = dy / l; U[2] = dz / l;
    out.l = l; out.D = 0;
    if (l <= cord.l0) return 0;
    const ld = (kv[0] - v[0]) * U[0] + (kv[1] - v[1]) * U[1] + (kv[2] - v[2]) * U[2];
    const ks = cord.k * (l - cord.l0), T = Math.max(0, ks + (sys.flags.damp ? cord.c * ld : 0));
    // power the cord takes out of the system: ld (T - k x), the dashpot's c ld^2 while it carries load (and the spring's own
    // return when the clamp keeps the damper from pulling)
    out.D = ld * (T - ks);
    return T;
  }

  function bodyAero(b, s, o, rho, w, fw, tb) {
    const qq = qa;
    qq[0] = s[o + 6]; qq[1] = s[o + 7]; qq[2] = s[o + 8]; qq[3] = s[o + 9];
    const inv = 1 / Math.sqrt(qq[0] * qq[0] + qq[1] * qq[1] + qq[2] * qq[2] + qq[3] * qq[3]);
    qq[0] *= inv; qq[1] *= inv; qq[2] *= inv; qq[3] *= inv;
    unrotate(qq, s[o + 3] - w[0], s[o + 4] - w[1], s[o + 5] - w[2], u3);
    const ox = s[o + 10], oz = s[o + 12];
    let fx = 0, fy = 0, fz = 0, tx = 0, tz = 0;
    for (const st of b.strips) {
      const ux = u3[0] - oz * st.y, uz = u3[2] + ox * st.y;
      const un = Math.sqrt(ux * ux + uz * uz);
      const k = -0.5 * rho * b.cdn * st.w * st.dl * un;
      const Fx = k * ux, Fz = k * uz;
      fx += Fx; fz += Fz;
      tx += st.y * Fz; tz += -st.y * Fx;
    }
    const uy = u3[1];
    fy = -0.5 * rho * (uy > 0 ? b.cdFwd : b.cdAft) * b.A * Math.abs(uy) * uy;
    // work of the air on the body: strip forces against the strip velocities over the ground, axial force against the cg's
    unrotate(qq, s[o + 3], s[o + 4], s[o + 5], t3);
    let pw = fy * t3[1];
    for (const st of b.strips) {
      const ux = u3[0] - oz * st.y, uz = u3[2] + ox * st.y;
      const un = Math.sqrt(ux * ux + uz * uz), k = -0.5 * rho * b.cdn * st.w * st.dl * un;
      pw += k * ux * (t3[0] - oz * st.y) + k * uz * (t3[2] + ox * st.y);
    }
    sys.pAir += pw;
    rotate(qq, fx, fy, fz, t4);
    fw[0] += t4[0]; fw[1] += t4[1]; fw[2] += t4[2];
    tb[0] += tx; tb[2] += tz;
  }

  function bodyDeriv(b, s, o, d, f, tb) {
    const qx = s[o + 6], qy = s[o + 7], qz = s[o + 8], qw = s[o + 9];
    const ox = s[o + 10], oy = s[o + 11], oz = s[o + 12];
    d[o] = s[o + 3]; d[o + 1] = s[o + 4]; d[o + 2] = s[o + 5];
    d[o + 3] = f[0] / b.m; d[o + 4] = f[1] / b.m - g; d[o + 5] = f[2] / b.m;
    d[o + 6] = 0.5 * (qw * ox + qy * oz - qz * oy);
    d[o + 7] = 0.5 * (qw * oy + qz * ox - qx * oz);
    d[o + 8] = 0.5 * (qw * oz + qx * oy - qy * ox);
    d[o + 9] = -0.5 * (qx * ox + qy * oy + qz * oz);
    d[o + 10] = (tb[0] - (b.It - b.Ia) * oy * oz) / b.It;
    d[o + 11] = tb[1] / b.Ia;
    d[o + 12] = (tb[2] - (b.Ia - b.It) * ox * oy) / b.It;
  }

  // ---- contact with the ground (y = 0), the breakup soil model on skin points. commit = true updates the hysteresis memory.
  const Rm = new Float64Array(9);
  function bodyContact(b, s, o, commit, fw, tb) {
    const c = b.contact;
    if (!c.n || s[o + 1] - b.reach > 0) return 0; // every skin point is above the soil: nothing to load, commit or sum
    const qx = s[o + 6], qy = s[o + 7], qz = s[o + 8], qw = s[o + 9];
    const inv = 1 / Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw), x = qx * inv, y = qy * inv, z = qz * inv, w = qw * inv;
    Rm[0] = 1 - 2 * (y * y + z * z); Rm[1] = 2 * (x * y - z * w); Rm[2] = 2 * (x * z + y * w);
    Rm[3] = 2 * (x * y + z * w); Rm[4] = 1 - 2 * (x * x + z * z); Rm[5] = 2 * (y * z - x * w);
    Rm[6] = 2 * (x * z - y * w); Rm[7] = 2 * (y * z + x * w); Rm[8] = 1 - 2 * (x * x + y * y);
    const cy = s[o + 1];
    const wb = [s[o + 10], s[o + 11], s[o + 12]];
    const wx = Rm[0] * wb[0] + Rm[1] * wb[1] + Rm[2] * wb[2], wy = Rm[3] * wb[0] + Rm[4] * wb[1] + Rm[5] * wb[2], wz = Rm[6] * wb[0] + Rm[7] * wb[1] + Rm[8] * wb[2];
    let Fx = 0, Fy = 0, Fz = 0, Tx = 0, Ty = 0, Tz = 0, fnTot = 0, dn = 0, df = 0;
    for (let i = 0; i < c.n; i++) {
      const rx = Rm[0] * c.px[i] + Rm[1] * c.py[i] + Rm[2] * c.pz[i], ry = Rm[3] * c.px[i] + Rm[4] * c.py[i] + Rm[5] * c.pz[i], rz = Rm[6] * c.px[i] + Rm[7] * c.py[i] + Rm[8] * c.pz[i];
      const yw = cy + ry;
      if (yw >= 0) continue;
      // The turf is a flat bed: its pressure acts along the ground normal, not along the skin normal (a force along a tilted
      // skin normal at constant depth pushes a sliding or rolling body sideways for free, a perpetual motion machine).
      const nx = 0, ny = -1, nz = 0;      const vx = s[o + 3] + wy * rz - wz * ry, vy = s[o + 4] + wz * rx - wx * rz, vz = s[o + 5] + wx * ry - wy * rx;
      const depth = -yw, vin = vx * nx + vy * ny + vz * nz;
      const dPk = c.dPk[i], pPk = c.pPk[i];
      let p;
      if (depth >= dPk && vin > 0) {
        p = Math.min(SOIL.coneIndex, pPk + K_LOAD * (depth - dPk));
        if (commit) { c.dPk[i] = depth; c.pPk[i] = p; }
      } else p = depth >= dPk ? pPk : Math.max(0, pPk - K_UNLOAD * (dPk - depth));
      if (commit) continue;
      const pt = p + (vin > 0 ? SOIL.viscous * vin + SOIL.poncelet * SOIL.density * vin * vin : 0);
      if (pt <= 0) continue;
      const Fn = pt * c.area[i];
      const fx = -Fn * nx, fy = -Fn * ny, fz2 = -Fn * nz;
      const tx = vx - vin * nx, ty = vy - vin * ny, tz = vz - vin * nz, tv = Math.sqrt(tx * tx + ty * ty + tz * tz);
      let gx = 0, gy = 0, gz = 0;
      if (tv > 1e-9) {
        const mag = (SOIL.friction * Fn * Math.tanh(tv / SLIP)) / tv;
        gx = -mag * tx; gy = -mag * ty; gz = -mag * tz;
        df += mag * tv * tv;
      }
      const FXt = fx + gx, FYt = fy + gy, FZt = fz2 + gz;
      Fx += FXt; Fy += FYt; Fz += FZt;
      Tx += ry * FZt - rz * FYt; Ty += rz * FXt - rx * FZt; Tz += rx * FYt - ry * FXt;
      fnTot += Fn; dn += Fn * vin;
    }
    if (commit) return 0;
    if (fnTot > 0) {
      // rolling resistance: the turf rises ahead of a rolling body, a torque against the horizontal part of the spin
      const wh = Math.hypot(wx, wz);
      if (wh > 1e-9) {
        const tq = SOIL.rolling * fnTot * b.radius * Math.tanh(wh / 0.3), k = tq / wh;
        Tx += -k * wx; Tz += -k * wz; df += tq * wh;
      }
    }
    fw[0] += Fx; fw[1] += Fy; fw[2] += Fz;
    unrotate([qx * inv, qy * inv, qz * inv, qw * inv], Tx, Ty, Tz, t3);
    tb[0] += t3[0]; tb[1] += t3[1]; tb[2] += t3[2];
    sys.pSoil += dn; sys.pFric += df;
    return fnTot;
  }
  sys.pSoil = 0; sys.pFric = 0;
  // the knot on the ground: one point, normal down
  function knotContact(s, commit, fk, o = OK, k = sys.knotC) {
    const yw = s[o + 1];
    if (yw >= 0) return;
    const depth = -yw, vin = -s[o + 4];
    let p;
    if (depth >= k.dPk && vin > 0) {
      p = Math.min(SOIL.coneIndex, k.pPk + K_LOAD * (depth - k.dPk));
      if (commit) { k.dPk = depth; k.pPk = p; }
    } else p = depth >= k.dPk ? k.pPk : Math.max(0, k.pPk - K_UNLOAD * (k.dPk - depth));
    if (commit) return;
    const pt = p + (vin > 0 ? SOIL.viscous * vin + SOIL.poncelet * SOIL.density * vin * vin : 0);
    if (pt <= 0) return;
    const Fn = pt * k.area;
    fk[1] += Fn;
    const tx = s[o + 3], tz = s[o + 5], tv = Math.hypot(tx, tz);
    if (tv > 1e-9) {
      const mag = (SOIL.friction * Fn * Math.tanh(tv / SLIP)) / tv;
      fk[0] -= mag * tx; fk[2] -= mag * tz; sys.pFric += mag * tv * tv;
    }
    sys.pSoil += Fn * vin;
  }


  // ---- nose cone against the airframe's forward end. The cone's shoulder rim (12 points) and the tube's end ring (12 points,
  // offset half a step in angle, so a cone seated on the tube starts clear) repel each other as point-point penalty springs
  // inside a 2 mm range. A tumbling cone can then never tunnel through a contact plane, and the pair has a potential, so
  // the energy bookkeeping closes. Stiffness is set by the integrator, not the plastic: the wall stiffness (E A / t, about
  // 1e7 N/m a point for a printed shell) would need microsecond steps, so the penalty is 5e5 N/m per pair, which lets a 15 g
  // cone arriving at 1 m/s sink 0.4 mm. Damping from a restitution of 0.5 (hard plastic on plastic):
  // zeta = -ln e / sqrt(pi^2 + ln^2 e) = 0.22, https://en.wikipedia.org/wiki/Coefficient_of_restitution
  const BB_K = 5e5, BB_ZETA = 0.22, BB_D0 = 0.002;
  const ringN = [], ringB = [];
  for (let k = 0; k < 12; k++) {
    const th = (2 * PI * k) / 12, th2 = (2 * PI * (k + 0.5)) / 12;
    ringN.push([N.radius * Math.cos(th), N.ya, N.radius * Math.sin(th)]);
    ringB.push([0.97 * B.radius * Math.cos(th2), B.ya, 0.97 * B.radius * Math.sin(th2)]);
  }
  const RB = new Float64Array(9), RN = new Float64Array(9);
  function rotMat(s, o, M) {
    const inv = 1 / Math.hypot(s[o + 6], s[o + 7], s[o + 8], s[o + 9]), x = s[o + 6] * inv, y = s[o + 7] * inv, z = s[o + 8] * inv, w = s[o + 9] * inv;
    M[0] = 1 - 2 * (y * y + z * z); M[1] = 2 * (x * y - z * w); M[2] = 2 * (x * z + y * w);
    M[3] = 2 * (x * y + z * w); M[4] = 1 - 2 * (x * x + z * z); M[5] = 2 * (y * z - x * w);
    M[6] = 2 * (x * z - y * w); M[7] = 2 * (y * z + x * w); M[8] = 1 - 2 * (x * x + y * y);
  }
  const cBB = 2 * BB_ZETA * Math.sqrt(BB_K * (B.m * N.m) / (B.m + N.m));
  const pN = ringN.map(() => [0, 0, 0, 0, 0, 0]), pB = ringB.map(() => [0, 0, 0, 0, 0, 0]);
  /** returns the elastic energy when energyOnly; otherwise adds forces and torques (torques in body frames) */
  function bodyBody(s, energyOnly, fB, tB, fN, tN) {
    const dx0 = s[ON] - s[OB], dy0 = s[ON + 1] - s[OB + 1], dz0 = s[ON + 2] - s[OB + 2];
    if (Math.hypot(dx0, dy0, dz0) > N.reach + B.reach + BB_D0) return 0;
    rotMat(s, OB, RB); rotMat(s, ON, RN);
    // rim points: offset from the body centre in the world, and velocity
    const fill = (ring, out, R, o) => {
      const wx0 = s[o + 10], wy0 = s[o + 11], wz0 = s[o + 12];
      const wx = R[0] * wx0 + R[1] * wy0 + R[2] * wz0, wy = R[3] * wx0 + R[4] * wy0 + R[5] * wz0, wz = R[6] * wx0 + R[7] * wy0 + R[8] * wz0;
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = out[i];
        const rx = R[0] * p[0] + R[1] * p[1] + R[2] * p[2], ry = R[3] * p[0] + R[4] * p[1] + R[5] * p[2], rz = R[6] * p[0] + R[7] * p[1] + R[8] * p[2];
        q[0] = rx; q[1] = ry; q[2] = rz;
        q[3] = s[o + 3] + wy * rz - wz * ry; q[4] = s[o + 4] + wz * rx - wx * rz; q[5] = s[o + 5] + wx * ry - wy * rx;
      }
    };
    fill(ringN, pN, RN, ON); fill(ringB, pB, RB, OB);
    let U = 0;
    for (let i = 0; i < pN.length; i++) {
      const a = pN[i];
      for (let j = 0; j < pB.length; j++) {
        const b = pB[j];
        const dx = dx0 + a[0] - b[0], dy = dy0 + a[1] - b[1], dz = dz0 + a[2] - b[2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= BB_D0 * BB_D0) continue;
        const d = Math.sqrt(d2) || 1e-9, pen = BB_D0 - d;
        if (energyOnly) { U += 0.5 * BB_K * pen * pen; continue; }
        const nx = dx / d, ny = dy / d, nz = dz / d; // from the airframe point toward the cone point
        const vn = (a[3] - b[3]) * nx + (a[4] - b[4]) * ny + (a[5] - b[5]) * nz;
        const Fn = Math.max(0, BB_K * pen - cBB * vn);
        sys.pFric += vn * (BB_K * pen - Fn); // power the clamp and the damper take out of the spring
        if (Fn <= 0) continue;
        const fx = Fn * nx, fy = Fn * ny, fz = Fn * nz;
        fN[0] += fx; fN[1] += fy; fN[2] += fz;
        fB[0] -= fx; fB[1] -= fy; fB[2] -= fz;
        // torque r x F of each force about its own body centre, rotated into that body's frame
        let tx = a[1] * fz - a[2] * fy, ty = a[2] * fx - a[0] * fz, tz = a[0] * fy - a[1] * fx;
        tN[0] += RN[0] * tx + RN[3] * ty + RN[6] * tz; tN[1] += RN[1] * tx + RN[4] * ty + RN[7] * tz; tN[2] += RN[2] * tx + RN[5] * ty + RN[8] * tz;
        tx = b[1] * -fz - b[2] * -fy; ty = b[2] * -fx - b[0] * -fz; tz = b[0] * -fy - b[1] * -fx;
        tB[0] += RB[0] * tx + RB[3] * ty + RB[6] * tz; tB[1] += RB[1] * tx + RB[4] * ty + RB[7] * tz; tB[2] += RB[2] * tx + RB[5] * ty + RB[8] * tz;
      }
    }
    return U;
  }
  sys.bodyElastic = (s) => bodyBody(s, true);
  const outA = { l: 0, D: 0 }, outB = { l: 0, D: 0 };
  // twist of a taut cord about its own line (U, the unit vector from the body end to the knot): the canopy end holds its
  // heading, the body end rolls with the body. The couple acts on the body (the canopy takes the reaction). Writes the twist
  // rate into d[phiIdx]; returns the power the torsional dashpot takes out.  rhsD is set by rhs.
  let rhsD = null;
  function twist(s, o, phiIdx, cord, b, Tb) {
    rotate(qb, s[o + 10], s[o + 11], s[o + 12], t4);
    const rate = t4[0] * U[0] + t4[1] * U[1] + t4[2] * U[2];
    const tau = cord.kt * s[phiIdx] + (sys.flags.damp ? cord.ct * rate : 0);
    rhsD[phiIdx] = rate;
    unrotate(qb, -tau * U[0], -tau * U[1], -tau * U[2], t3);
    Tb[0] += t3[0]; Tb[1] += t3[1]; Tb[2] += t3[2];
    return sys.flags.damp ? cord.ct * rate * rate : 0;
  }
  // Friction where the cord is tied to the body. The cord is knotted round an eyelet or bolt; when the body tilts relative to
  // the cord line the loop slides round the eye and rubs: Coulomb torque mu T r opposing the relative tilt rate (the roll about
  // the cord is the torsion's job). mu = 0.24: the kinetic coefficient of nylon 6 sliding on a printed polymer (pin on disk,
  // https://www.mdpi.com/2504-477X/9/4/155); r = the cord diameter (the bore of the tied loop, assumed: the spec has no eyelet).
  // Regularised below W0 rad/s so a body locked to the cord does not chatter. The reaction on the cord is a lateral force couple
  // on the knot and the attach point (massless cord: torque balance), so momentum and angular momentum close. Returns the power
  // it dissipates.
  const EYE_MU = 0.24, EYE_W0 = 0.05, vrel = [0, 0, 0], wc = [0, 0, 0], tauW = [0, 0, 0], fcl = [0, 0, 0];
  function eyelet(s, o, v, kv, l, T, cord, Fb, Tb, ya, xa) {
    vrel[0] = kv[0] - v[0]; vrel[1] = kv[1] - v[1]; vrel[2] = kv[2] - v[2];
    const al = vrel[0] * U[0] + vrel[1] * U[1] + vrel[2] * U[2];
    // angular rate of the cord line: U x (lateral relative velocity) / l
    const lx = vrel[0] - al * U[0], ly = vrel[1] - al * U[1], lz = vrel[2] - al * U[2];
    wc[0] = (U[1] * lz - U[2] * ly) / l; wc[1] = (U[2] * lx - U[0] * lz) / l; wc[2] = (U[0] * ly - U[1] * lx) / l;
    rotate(qb, s[o + 10], s[o + 11], s[o + 12], t4);
    let dx = t4[0] - wc[0], dy = t4[1] - wc[1], dz = t4[2] - wc[2];
    const ar = dx * U[0] + dy * U[1] + dz * U[2];
    dx -= ar * U[0]; dy -= ar * U[1]; dz -= ar * U[2];
    const dm = Math.sqrt(dx * dx + dy * dy + dz * dz), k = -EYE_MU * T * cord.diameter / (dm + EYE_W0);
    tauW[0] = k * dx; tauW[1] = k * dy; tauW[2] = k * dz;
    // force of the cord on the body at the attach point: -(U x tau) / l; on the knot the opposite
    fcl[0] = (U[1] * tauW[2] - U[2] * tauW[1]) / l; fcl[1] = (U[2] * tauW[0] - U[0] * tauW[2]) / l; fcl[2] = (U[0] * tauW[1] - U[1] * tauW[0]) / l;
    FK[0] += fcl[0]; FK[1] += fcl[1]; FK[2] += fcl[2];
    Fb[0] -= fcl[0]; Fb[1] -= fcl[1]; Fb[2] -= fcl[2];
    unrotate(qb, tauW[0] - 0, tauW[1], tauW[2], t3);
    Tb[0] += t3[0]; Tb[1] += t3[1]; Tb[2] += t3[2];
    unrotate(qb, -fcl[0], -fcl[1], -fcl[2], t3);
    Tb[0] += ya * t3[2]; Tb[1] += -xa * t3[2]; Tb[2] += xa * t3[1] - ya * t3[0];
    return k * -(dx * dx + dy * dy + dz * dz);
  }
  sys.rhs = (t, s, d) => {
    rhsD = d; d[OP] = 0; d[OP + 1] = 0;
    FB[0] = FB[1] = FB[2] = 0; FN[0] = FN[1] = FN[2] = 0; FK[0] = FK[1] = FK[2] = 0;
    TB[0] = TB[1] = TB[2] = 0; TN[0] = TN[1] = TN[2] = 0;
    sys.pAir = 0; sys.pSoil = 0; sys.pFric = 0;
    const kx = [s[OK], s[OK + 1], s[OK + 2]], kv = [s[OK + 3], s[OK + 4], s[OK + 5]];
    const on = sys.flags.canopyOn, cx = [s[OC], s[OC + 1], s[OC + 2]], cvv = [s[OC + 3], s[OC + 4], s[OC + 5]];
    const Fa = on ? FC : FK, ap = on ? cx : kx, av = on ? cvv : kv; // where the canopy's air loads act: its own point, or the knot
    FC[0] = FC[1] = FC[2] = 0; sys.ma.lat = 0; sys.ma.ax = 0;
    const e = sys.env, cp = sys.canopy;
    if (on) {
      // suspension lines: one canopy diameter long (a hobby canopy's lines run 1 to 1.5 D, Knacke section 5; assumed), eight of
      // them at half the diameter of the shock cord, so EA = 8 x EA_cord / 4; damping 0.15 of critical, as for the cord
      sys.line.l0 = Math.max(cp.diameter, 0.05);
      sys.line.k = cfg.lineEA / sys.line.l0;
      sys.line.c = 2 * cord0Zeta * Math.sqrt(sys.line.k * ((mcan + 0.01) * (mk - mcan)) / (mk + 0.01));
    }
    let dI = 0;
    // aero
    if (sys.flags.aero) {
      bodyAero(B, s, OB, e.rhoB, e.wB, FB, TB);
      if (!sys.flags.noNose && sys.flags.noseAero) bodyAero(N, s, ON, e.rhoN, e.wN, FN, TN);
      const ux = av[0] - e.wK[0], uy = av[1] - e.wK[1], uz = av[2] - e.wK[2], ua = Math.sqrt(ux * ux + uy * uy + uz * uz);
      let cds;
      if (sys.flags.dynCanopy) {
        // the fill follows the dynamic pressure against the fabric's weight per projected area, over a fill length of 2 diameters;
        // a collapsed canopy still drags a little as a draped sheet (CdS x 0.08, assumed)
        const fill = Math.min(1, Math.max(0, s[OI]));
        const qc = (cp.mass * g) / (PI * cp.diameter * cp.diameter / 4);
        const x = (0.5 * e.rhoK * ua * ua) / Math.max(qc, 1e-6);
        const sx = Math.min(1, Math.max(0, x - 0.5)), eq = sx * sx * (3 - 2 * sx);
        const tau = Math.max(0.25, (2 * cp.diameter) / Math.max(ua, 1));
        dI = (eq - fill) / tau;
        cds = cp.CdS * (fill + 0.08 * (1 - fill));
      } else cds = sys.cds(t);
      if (on) {
        // apparent (added) mass: the air the canopy drags along. Coefficients on the basis of a hemisphere of the inflated
        // diameter, V = pi D^3 / 12: published values scatter tenfold, 0.36 to 3.2 along the axis and 0.13 to 1.3 across it
        // (Ibrahim 1965 for cup-shaped canopies in ideal flow; Knacke, Parachute Recovery Systems Design Manual, section 5; the
        // range is tabulated in the review https://github.com/nrdptel/fusionspace-eridanus/pull/770). The geometric mean of each
        // range is used: 1.07 axial, 0.41 lateral (lateral runs a fifth to a tenth of axial on round canopies). It is the
        // inertia of a collapsed canopy that is nil, so it follows the inflation, and drops out when the canopy lands.
        const scl = sys.flags.dynCanopy ? 0 : Math.min(1, cp.CdS > 0 ? cds / cp.CdS : 0);
        const m0 = e.rhoK * (PI * Math.pow(Math.max(cp.diameter, 0.05), 3) / 12) * scl;
        sys.ma.lat = AM_LAT * m0; sys.ma.ax = AM_AX * m0;
      }
      if (cds > 0) {
        const k = -0.5 * e.rhoK * cds * ua;
        Fa[0] += k * ux; Fa[1] += k * uy; Fa[2] += k * uz;
        sys.pAir += k * (ux * av[0] + uy * av[1] + uz * av[2]);
        // vortex shedding off a flat-ish canopy pushes it sideways, rotating about the flow at the bluff-body Strouhal
        // frequency (a disc normal to the flow sheds at St 0.13, Hoerner, Fluid-Dynamic Drag, ch. 3). Amplitude 0.1 of the
        // drag, from the 5 to 10 degree coning of descending canopies (Knacke, Parachute Recovery Systems Design Manual,
        // https://apps.dtic.mil/sti/pdfs/ADA247666.pdf) read quasi-statically (tan of the swing angle). The swing that follows from
        // the dynamics is smaller, 1 to 2 degrees (the forcing at St V / D, about 1 Hz, is above the system's own swing), so the
        // amplitude is the source's, not tuned to the answer. It dies out as the canopy settles on the ground.
        if (ua > 0.3 && sys.flags.shed) {
          const rx = Math.abs(uy) < 0.9 * ua ? 0 : 1, ry = rx ? 0 : 1;
          let n1x = uy * 0 - uz * ry, n1y = uz * rx - ux * 0, n1z = ux * ry - uy * rx;
          const l1 = Math.hypot(n1x, n1y, n1z) || 1; n1x /= l1; n1y /= l1; n1z /= l1;
          const n2x = (uy * n1z - uz * n1y) / ua, n2y = (uz * n1x - ux * n1z) / ua, n2z = (ux * n1y - uy * n1x) / ua;
          const ph = sys.canopy.phase + 2 * PI * 0.13 * (ua / Math.max(cp.diameter, 0.05)) * t;
          const aboveGround = Math.min(1, Math.max(0, ap[1] / Math.max(cp.diameter, 0.1)));
          const fs = 0.1 * 0.5 * e.rhoK * cds * ua * ua * aboveGround, c1 = Math.cos(ph) * fs, c2 = Math.sin(ph) * fs;
          Fa[0] += c1 * n1x + c2 * n2x; Fa[1] += c1 * n1y + c2 * n2y; Fa[2] += c1 * n1z + c2 * n2z;
        }
      }
    }
    // cord A: airframe forward end to the knot
    attach(s, OB, B.ya, qb, pa, va);
    const TA = tension(cA, pa, va, kx, kv, outA);
    let dCord = outA.D;
    if (TA > 0) {
      const fx = TA * U[0], fy = TA * U[1], fz = TA * U[2];
      FB[0] += fx; FB[1] += fy; FB[2] += fz;
      FK[0] -= fx; FK[1] -= fy; FK[2] -= fz;
      unrotate(qb, fx, fy, fz, t3);
      TB[0] += B.ya * t3[2]; TB[2] += -B.ya * t3[0];
      if (sys.flags.twist) dCord += twist(s, OB, OP, cA, B, TB);
      if (sys.flags.eyelet) dCord += eyelet(s, OB, va, kv, outA.l, TA, cA, FB, TB, B.ya, 0);
    } else d[OP] = 0;
    // cord B: nose cone base to the knot
    if (!sys.flags.noNose) {
      attach(s, ON, N.ya, qb, pn, vn, N.xa);
      const TB2 = tension(cB, pn, vn, kx, kv, outB);
      dCord += outB.D;
      if (TB2 > 0) {
        const fx = TB2 * U[0], fy = TB2 * U[1], fz = TB2 * U[2];
        FN[0] += fx; FN[1] += fy; FN[2] += fz;
        FK[0] -= fx; FK[1] -= fy; FK[2] -= fz;
        unrotate(qb, fx, fy, fz, t3);
        TN[0] += N.ya * t3[2]; TN[1] += -N.xa * t3[2]; TN[2] += N.xa * t3[1] - N.ya * t3[0];
        if (sys.flags.twist) dCord += twist(s, ON, OP + 1, cB, N, TN);
        if (sys.flags.eyelet) dCord += eyelet(s, ON, vn, kv, outB.l, TB2, cB, FN, TN, N.ya, N.xa);
      } else d[OP + 1] = 0;
    }
    // the suspension lines: knot to canopy, tension only (a spring-damper once longer than their length)
    let dLine = 0;
    if (on) {
      const L0 = sys.line.l0, dx = cx[0] - kx[0], dy = cx[1] - kx[1], dz = cx[2] - kx[2], l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-12;
      if (l > L0) {
        const ux = dx / l, uy = dy / l, uz = dz / l, ld = (cvv[0] - kv[0]) * ux + (cvv[1] - kv[1]) * uy + (cvv[2] - kv[2]) * uz;
        const ks = sys.line.k * (l - L0), T = Math.max(0, ks + (sys.flags.damp ? sys.line.c * ld : 0));
        FC[0] -= T * ux; FC[1] -= T * uy; FC[2] -= T * uz;
        FK[0] += T * ux; FK[1] += T * uy; FK[2] += T * uz;
        dLine = ld * (T - ks);
      }
    }
    dCord += dLine;
    if (sys.flags.ground) {
      bodyContact(B, s, OB, false, FB, TB);
      if (!sys.flags.noNose) bodyContact(N, s, ON, false, FN, TN);
      if (!sys.flags.pinKnot) knotContact(s, false, FK);
      if (on) knotContact(s, false, FC, OC, sys.canC);
    }
    if (sys.flags.bodies && !sys.flags.noNose) bodyBody(s, false, FB, TB, FN, TN);
    bodyDeriv(B, s, OB, d, FB, TB);
    bodyDeriv(N, s, ON, d, FN, TN);
    if (sys.flags.pinKnot) { for (let i = 0; i < 6; i++) d[OK + i] = 0; } else {
      d[OK] = s[OK + 3]; d[OK + 1] = s[OK + 4]; d[OK + 2] = s[OK + 5];
      const mkv = on ? mk - mcan : mk;
      d[OK + 3] = FK[0] / mkv; d[OK + 4] = FK[1] / mkv - g; d[OK + 5] = FK[2] / mkv;
    }
    if (on) {
      const mx = mcan + sys.ma.lat, my = mcan + sys.ma.ax;
      d[OC] = cvv[0]; d[OC + 1] = cvv[1]; d[OC + 2] = cvv[2];
      d[OC + 3] = FC[0] / mx; d[OC + 4] = (FC[1] - mcan * g) / my; d[OC + 5] = FC[2] / mx;
    } else for (let i = 0; i < 6; i++) d[OC + i] = 0;
    d[OW] = sys.pAir; d[OW + 1] = dCord; d[OW + 2] = sys.pFric; d[OW + 3] = sys.pSoil;
    d[OI] = dI;
  };

  /** accepted step: update the soil hysteresis memory of every contact point from the new state */
  sys.commit = (s) => {
    if (!sys.flags.ground) return;
    const z = [0, 0, 0];
    bodyContact(B, s, OB, true, z, z);
    if (!sys.flags.noNose) bodyContact(N, s, ON, true, z, z);
    if (!sys.flags.pinKnot) knotContact(s, true, z);
    if (sys.flags.canopyOn) knotContact(s, true, z, OC, sys.canC);
  };
  /** height of the lowest point any body could reach above the ground (the bounding sphere of each skin, the knot), m */
  sys.clearance = (s) => Math.min(s[OB + 1] - B.reach, s[ON + 1] - N.reach, s[OK + 1]);
  /** deepest skin point of the airframe below the ground, m (positive when something is under it) */
  sys.airframeDepth = (s) => {
    const o = OB, c = B.contact;
    const qx = s[o + 6], qy = s[o + 7], qz = s[o + 8], qw = s[o + 9], inv = 1 / Math.hypot(qx, qy, qz, qw), x = qx * inv, y = qy * inv, z = qz * inv, w = qw * inv;
    const r0 = 2 * (x * y + z * w), r1 = 1 - 2 * (x * x + z * z), r2 = 2 * (y * z - x * w);
    let dm = -Infinity;
    for (let i = 0; i < c.n; i++) dm = Math.max(dm, -(s[o + 1] + r0 * c.px[i] + r1 * c.py[i] + r2 * c.pz[i]));
    return dm;
  };

  /** elastic energy stored in the soil under every contact right now: p^2 / (2 K_unload) x area on the unloading branch, J */
  sys.soilElastic = (s) => {
    let U = 0;
    for (const [b, o] of [[B, OB], [N, ON]]) {
      const c = b.contact;
      const qx = s[o + 6], qy = s[o + 7], qz = s[o + 8], qw = s[o + 9], inv = 1 / Math.hypot(qx, qy, qz, qw), x = qx * inv, y = qy * inv, z = qz * inv, w = qw * inv;
      const r3 = [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], r4 = [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)];
      for (let i = 0; i < c.n; i++) {
        const ry = r4[0] * c.px[i] + r4[1] * c.py[i] + r4[2] * c.pz[i], depth = -(s[o + 1] + ry);
        if (depth <= 0 || c.pPk[i] <= 0) continue;
        const p = depth >= c.dPk[i] ? c.pPk[i] : Math.max(0, c.pPk[i] - K_UNLOAD * (c.dPk[i] - depth));
        U += ((p * p) / (2 * K_UNLOAD)) * c.area[i];
      }
      void r3;
    }
    return U;
  };

  /** tension and length of both cord segments, and the attach points, for a state */
  sys.cordState = (s) => {
    const kx = [s[OK], s[OK + 1], s[OK + 2]], kv = [s[OK + 3], s[OK + 4], s[OK + 5]];
    attach(s, OB, B.ya, qb, pa, va);
    const TA = tension(cA, pa, va, kx, kv, outA);
    attach(s, ON, N.ya, qb, pn, vn, N.xa);
    const TB2 = tension(cB, pn, vn, kx, kv, outB);
    return { TA, TB: TB2, lA: outA.l, lB: outB.l, pa: pa.slice(), pn: pn.slice() };
  };

  const bodyEnergy = (b, s, o) => {
    const ox = s[o + 10], oy = s[o + 11], oz = s[o + 12];
    return 0.5 * b.m * (s[o + 3] ** 2 + s[o + 4] ** 2 + s[o + 5] ** 2) + 0.5 * (b.It * (ox * ox + oz * oz) + b.Ia * oy * oy) + b.m * g * s[o + 1];
  };
  const mkv = () => (sys.flags.canopyOn ? mk - mcan : mk); // the knot's own mass: the cord, plus the canopy unless it is its own point
  const canopyEnergy = (s) => {
    if (!sys.flags.canopyOn) return 0;
    const dx = s[OC] - s[OK], dy = s[OC + 1] - s[OK + 1], dz = s[OC + 2] - s[OK + 2], l = Math.sqrt(dx * dx + dy * dy + dz * dz), e = Math.max(0, l - sys.line.l0);
    return 0.5 * (mcan + sys.ma.lat) * (s[OC + 3] ** 2 + s[OC + 5] ** 2) + 0.5 * (mcan + sys.ma.ax) * s[OC + 4] ** 2 + mcan * g * s[OC + 1] + 0.5 * sys.line.k * e * e;
  };
  /** total mechanical energy: kinetic (translation and rotation), gravity, and the elastic energy of the cord, J */
  sys.energy = (s) => {
    const cs = sys.cordState(s);
    const eA = Math.max(0, cs.lA - cA.l0), eB = Math.max(0, cs.lB - cB.l0);
    return bodyEnergy(B, s, OB) + bodyEnergy(N, s, ON) + 0.5 * mkv() * (s[OK + 3] ** 2 + s[OK + 4] ** 2 + s[OK + 5] ** 2) + mkv() * g * s[OK + 1] + canopyEnergy(s) + 0.5 * cA.k * eA * eA + 0.5 * cB.k * eB * eB + (sys.flags.twist ? 0.5 * cA.kt * s[OP] ** 2 + 0.5 * cB.kt * s[OP + 1] ** 2 : 0) + (sys.flags.bodies && !sys.flags.noNose ? bodyBody(s, true) : 0);
  };
  sys.mass = () => B.m + N.m + mk; // the canopy fabric is inside mk either way
  sys.momentum = (s) => {
    const M = sys.mass();
    return [0, 1, 2].map((i) => B.m * s[OB + 3 + i] + N.m * s[ON + 3 + i] + mkv() * s[OK + 3 + i] + (sys.flags.canopyOn ? (mcan + (i === 1 ? sys.ma.ax : sys.ma.lat)) * s[OC + 3 + i] : 0)).concat([M]);
  };
  /** kinetic energy of the two rigid bodies and the knot (translation and spin), J */
  sys.kinetic = (s) => {
    let ke = 0;
    for (const [b, o] of [[B, OB], [N, ON]]) {
      ke += 0.5 * b.m * (s[o + 3] * s[o + 3] + s[o + 4] * s[o + 4] + s[o + 5] * s[o + 5]);
      ke += 0.5 * (b.It * (s[o + 10] * s[o + 10] + s[o + 12] * s[o + 12]) + b.Ia * s[o + 11] * s[o + 11]);
    }
    ke += 0.5 * mkv() * (s[OK + 3] * s[OK + 3] + s[OK + 4] * s[OK + 4] + s[OK + 5] * s[OK + 5]);
    if (sys.flags.canopyOn) ke += 0.5 * (mcan + sys.ma.lat) * (s[OC + 3] ** 2 + s[OC + 5] ** 2) + 0.5 * (mcan + sys.ma.ax) * s[OC + 4] ** 2;
    return ke;
  };
  /** angular momentum about the system's centre of mass (spin of the two rigid bodies included), world frame */
  sys.angularMomentum = (s) => {
    const M = sys.mass();
    const cm = [0, 1, 2].map((i) => (B.m * s[OB + i] + N.m * s[ON + i] + mkv() * s[OK + i] + (sys.flags.canopyOn ? mcan * s[OC + i] : 0)) / M);
    const vm = [0, 1, 2].map((i) => (B.m * s[OB + 3 + i] + N.m * s[ON + 3 + i] + mkv() * s[OK + 3 + i] + (sys.flags.canopyOn ? mcan * s[OC + 3 + i] : 0)) / M);
    const out = [0, 0, 0];
    const orb = (m, p, v) => {
      const rx = p[0] - cm[0], ry = p[1] - cm[1], rz = p[2] - cm[2], vx = v[0] - vm[0], vy = v[1] - vm[1], vz = v[2] - vm[2];
      out[0] += m * (ry * vz - rz * vy); out[1] += m * (rz * vx - rx * vz); out[2] += m * (rx * vy - ry * vx);
    };
    for (const [b, o] of [[B, OB], [N, ON]]) {
      orb(b.m, [s[o], s[o + 1], s[o + 2]], [s[o + 3], s[o + 4], s[o + 5]]);
      const q = [s[o + 6], s[o + 7], s[o + 8], s[o + 9]];
      const inv = 1 / Math.hypot(q[0], q[1], q[2], q[3]);
      for (let i = 0; i < 4; i++) q[i] *= inv;
      rotate(q, b.It * s[o + 10], b.Ia * s[o + 11], b.It * s[o + 12], t3);
      out[0] += t3[0]; out[1] += t3[1]; out[2] += t3[2];
    }
    orb(mkv(), [s[OK], s[OK + 1], s[OK + 2]], [s[OK + 3], s[OK + 4], s[OK + 5]]);
    if (sys.flags.canopyOn) orb(mcan, [s[OC], s[OC + 1], s[OC + 2]], [s[OC + 3], s[OC + 4], s[OC + 5]]);
    return out;
  };
  return sys;
}

/**
 * The ejection: gas pressure over the shoulder bore, acting on the nose cone and canopy against the airframe through the
 * shoulder stroke. Work W = p A s, shared by the two sides by momentum conservation: the relative speed is
 * sqrt(2 W / mu) with mu the reduced mass, the impulse J = mu v_rel along the axis.
 */
export function ejectionImpulse(sys, boreRadius, calibres = CHARGE.strokeCalibres, pressure = CHARGE.pressure) {
  const mE = sys.N.m + sys.mk, mA = sys.B.m;
  const mu = (mE * mA) / (mE + mA);
  const F = pressure * PI * boreRadius * boreRadius, stroke = calibres * 2 * boreRadius;
  const W = F * stroke;
  const vRel = Math.sqrt((2 * W) / mu);
  return { J: mu * vRel, vRel, force: F, stroke, work: W, pressure, mu };
}

/**
 * Split the whole rocket's 6-DOF state into the three bodies at the ejection instant and apply the impulse.
 * whole: { y: Float64Array(13) cg state of the whole rocket, ycg: model frame y of its cg }
 * Returns the 32 state.
 */
export function separate(sys, whole, ycgWhole, bore, opts = {}) {
  const { B, N } = sys;
  const info = sys.info;
  const s = new Float64Array(N_STATE);
  const y = whole;
  const q = [y[6], y[7], y[8], y[9]];
  const inv = 1 / Math.hypot(q[0], q[1], q[2], q[3]);
  for (let i = 0; i < 4; i++) q[i] *= inv;
  const w = [y[10], y[11], y[12]];
  const ww = [0, 0, 0];
  rotate(q, w[0], w[1], w[2], ww); // world angular velocity
  const place = (o, mdl, bm) => {
    // the point at model frame height mdl: world position and velocity
    const r = [0, 0, 0];
    rotate(q, 0, mdl - ycgWhole, 0, r);
    s[o] = y[0] + r[0]; s[o + 1] = y[1] + r[1]; s[o + 2] = y[2] + r[2];
    s[o + 3] = y[3] + ww[1] * r[2] - ww[2] * r[1];
    s[o + 4] = y[4] + ww[2] * r[0] - ww[0] * r[2];
    s[o + 5] = y[5] + ww[0] * r[1] - ww[1] * r[0];
    for (let i = 0; i < 4; i++) s[o + 6 + i] = q[i];
    for (let i = 0; i < 3; i++) s[o + 10 + i] = w[i];
  };
  place(OB, info.ycgB);
  // the nose cone sits on the shoulder plane with its cg a distance cgNy above it
  place(ON, info.yBase + info.cgNy);
  // the packed canopy starts inside the bay, half a calibre below the shoulder plane, and leaves with the nose
  const yk = Math.max(0.05 * (info.yBase), info.yBase - 2 * bore);
  const r = [0, 0, 0];
  rotate(q, 0, yk - ycgWhole, 0, r);
  s[OK] = y[0] + r[0]; s[OK + 1] = y[1] + r[1]; s[OK + 2] = y[2] + r[2];
  s[OK + 3] = y[3] + ww[1] * r[2] - ww[2] * r[1];
  s[OK + 4] = y[4] + ww[2] * r[0] - ww[0] * r[2];
  s[OK + 5] = y[5] + ww[0] * r[1] - ww[1] * r[0];
  for (let i = 0; i < 6; i++) s[OC + i] = s[OK + i]; // the packed canopy rides with the knot until the lines pay out
  // the charge
  const imp = ejectionImpulse(sys, bore, opts.calibres, opts.pressure);
  const ax = [0, 0, 0];
  rotate(q, 0, 1, 0, ax);
  const mE = N.m + sys.mk, mA = B.m;
  for (let i = 0; i < 3; i++) {
    s[OB + 3 + i] -= (imp.J / mA) * ax[i];
    s[ON + 3 + i] += (imp.J / mE) * ax[i];
    s[OK + 3 + i] += (imp.J / mE) * ax[i]; s[OC + 3 + i] += (imp.J / mE) * ax[i];
  }
  sys.impulse = imp;
  return s;
}

export function normalizeQuats(s) {
  for (const o of [OB, ON]) {
    const inv = 1 / Math.hypot(s[o + 6], s[o + 7], s[o + 8], s[o + 9]);
    s[o + 6] *= inv; s[o + 7] *= inv; s[o + 8] *= inv; s[o + 9] *= inv;
  }
}

// ---------------------------------------------------------------------------------------------- the recorded track

/** floats per row of the recovery track */
export const REC_STRIDE = 24;
export const R = {
  t: 0, ox: 1, oy: 2, oz: 3, qx: 4, qy: 5, qz: 6, qw: 7, kx: 8, ky: 9, kz: 10, ax: 11, ay: 12, az: 13, nx: 14, ny: 15, nz: 16,
  TA: 17, TB: 18, lA: 19, lB: 20, cx: 21, cy: 22, cz: 23,
};

/**
 * One row of the track for state s at time t. The nose cone's pose is given as the pose of the model frame carried by it:
 * its origin o_n and quaternion, so the nose part's assembled matrix applies unchanged (T(o_n, q_n) * assembled).
 */
export function recordRow(sys, s, t, out, base) {
  const info = sys.info;
  const q = [s[ON + 6], s[ON + 7], s[ON + 8], s[ON + 9]];
  const inv = 1 / Math.hypot(q[0], q[1], q[2], q[3]);
  for (let i = 0; i < 4; i++) q[i] *= inv;
  // the nose's frame origin is its base centre; the model frame carried by the nose has its origin yBase below that
  const b = [0, 0, 0], r = [0, 0, 0];
  rotate(q, 0, -sys.N.cgY, 0, r);
  b[0] = s[ON] + r[0]; b[1] = s[ON + 1] + r[1]; b[2] = s[ON + 2] + r[2];
  rotate(q, 0, -info.yBase, 0, r);
  const cs = sys.cordState(s);
  out[base] = t;
  out[base + 1] = b[0] + r[0]; out[base + 2] = b[1] + r[1]; out[base + 3] = b[2] + r[2];
  out[base + 4] = q[0]; out[base + 5] = q[1]; out[base + 6] = q[2]; out[base + 7] = q[3];
  out[base + 8] = s[OK]; out[base + 9] = s[OK + 1]; out[base + 10] = s[OK + 2];
  out[base + 11] = cs.pa[0]; out[base + 12] = cs.pa[1]; out[base + 13] = cs.pa[2];
  out[base + 14] = cs.pn[0]; out[base + 15] = cs.pn[1]; out[base + 16] = cs.pn[2];
  out[base + 17] = cs.TA; out[base + 18] = cs.TB; out[base + 19] = cs.lA; out[base + 20] = cs.lB;
  out[base + 21] = sys.flags.canopyOn ? s[OC] : s[OK]; out[base + 22] = sys.flags.canopyOn ? s[OC + 1] : s[OK + 1]; out[base + 23] = sys.flags.canopyOn ? s[OC + 2] : s[OK + 2];
  return cs;
}
