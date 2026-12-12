// Aerodynamics: Barrowman normal force and centre of pressure per component, body lift (crossflow), pitch and roll
// damping, fin cant and misalignment, full drag build-up with skin-friction roughness, base drag power on and off,
// and compressibility. Legs and grid fins arrive as FinSets or Protuberances.
//
// Equations are ported from the published method, not from any program's source:
//   Barrowman 1967 (NASA NTRS 20010047838), Barrowman 1966 "Theoretical prediction of CP";
//   OpenRocket Technical Documentation (Niskanen 2013): 3.2 normal force and CP, 3.2.3 pitch damping, 3.3 roll,
//   3.4 drag (skin friction with Re and roughness, pressure drag, base drag, parasitic, compressibility).
// Stations are measured from the nose tip, aft positive (s = length - y).

const PI = Math.PI;

// ---------- geometry ----------

const smooth = (x, a, b) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** nose profile fraction r/R at xi = x/L */
function noseShape(shape, xi) {
  switch (shape) {
    case 'cone': return xi;
    case 'parabolic': return 2 * xi - xi * xi * 1; // K = 1 parabola (tangent), r = R(2 xi - xi^2)
    case 'elliptical': return Math.sqrt(Math.max(0, 1 - (1 - xi) * (1 - xi)));
    case 'haack': { const th = Math.acos(1 - 2 * xi); return Math.sqrt(Math.max(0, (th - Math.sin(2 * th) / 2) / PI)); } // Von Karman
    case 'ogive': default: {
      // tangent ogive, nose length L and base radius R: rho = (R^2 + L^2)/(2R) ; handled by caller through ogiveRadius
      return null;
    }
  }
}

function ogiveR(R, L, x) {
  if (R <= 0) return 0;
  const rho = (R * R + L * L) / (2 * R);
  return Math.sqrt(Math.max(0, rho * rho - (L - x) * (L - x))) + R - rho;
}

/** radius of a segment at distance x from its start */
export function segRadius(seg, x) {
  const L = seg.length;
  if (seg.shape === 'profile' && seg.profile && seg.profile.length > 1) {
    const s = seg.s0 + x, p = seg.profile;
    if (s <= p[0][0]) return p[0][1];
    for (let i = 1; i < p.length; i++) if (s <= p[i][0]) { const f = (s - p[i - 1][0]) / Math.max(p[i][0] - p[i - 1][0], 1e-12); return p[i - 1][1] + f * (p[i][1] - p[i - 1][1]); }
    return p[p.length - 1][1];
  }
  if (seg.type === 'nose') {
    const R = Math.max(seg.r1, seg.r0);
    const xi = x / L;
    if (seg.shape === 'ogive') return ogiveR(R, L, x);
    const f = noseShape(seg.shape, xi);
    return R * (f === null ? xi : f);
  }
  return seg.r0 + (seg.r1 - seg.r0) * (x / L);
}

/** numeric integrals per segment: wet area, volume, planform area and its first moment, base radius */
function segIntegrals(seg, n = 48) {
  const L = seg.length;
  let wet = 0, vol = 0, plan = 0, planM = 0;
  let rPrev = segRadius(seg, 0);
  for (let i = 1; i <= n; i++) {
    const x1 = (L * i) / n, x0 = (L * (i - 1)) / n;
    const r1 = segRadius(seg, x1), rm = 0.5 * (rPrev + r1), dx = x1 - x0, dr = r1 - rPrev;
    wet += 2 * PI * rm * Math.sqrt(dx * dx + dr * dr);
    vol += PI * rm * rm * dx;
    plan += 2 * rm * dx;
    planM += 2 * rm * dx * (seg.s0 + 0.5 * (x0 + x1));
    rPrev = r1;
  }
  return { wet, vol, plan, planM };
}

// ---------- Barrowman components ----------

/**
 * Barrowman fin set normal-force slope (per rad, referenced to d_ref) and CP.
 * Uses K_fb = 1 + R/(s+R) body-interference and the compressible generalisation (beta) from the OpenRocket documentation.
 * @param {{n:number,span:number,rootChord:number,tipChord:number,sweep:number,bodyRadius:number,s0:number,Lf?:number}} f
 * @param {number} dRef reference diameter
 * @param {number} M Mach number
 */
export function finCNalpha(f, dRef, M = 0) {
  const s = f.span, cr = f.rootChord, ct = f.tipChord;
  const Af = 0.5 * s * (cr + ct);
  const Lf = f.Lf ?? Math.sqrt(s * s + Math.pow(f.sweep + (ct - cr) / 2, 2));
  const R = f.bodyRadius;
  const Kfb = 1 + R / (s + R);
  const m = Math.min(M, 0.95);
  const beta = Math.sqrt(1 - m * m);
  let cna = (Kfb * 4 * f.n * Math.pow(s / dRef, 2)) / (1 + Math.sqrt(1 + Math.pow((beta * 2 * Lf) / (cr + ct), 2)));
  if (M > 1.05) {
    // supersonic: flat-plate (Ackeret) slope per fin area, Af/Aref, N/2 effective
    const b = Math.sqrt(M * M - 1);
    const Aref = PI * dRef * dRef / 4;
    cna = Math.min(cna, Kfb * (f.n / 2) * 2 * (4 / b) * (Af / Aref) * 0.5);
  } else if (M > 0.95) {
    // blend through the transonic range to avoid the beta singularity
    const Aref = PI * dRef * dRef / 4, b = Math.sqrt(1.05 * 1.05 - 1);
    const sup = Math.min(cna, Kfb * (f.n / 2) * 2 * (4 / b) * (Af / Aref) * 0.5);
    cna = cna + (sup - cna) * smooth(M, 0.95, 1.05);
  }
  const xm = f.sweep;
  const xcp = f.s0 + (xm * (cr + 2 * ct)) / (3 * (cr + ct)) + (cr + ct - (cr * ct) / (cr + ct)) / 6;
  return { cna, xcp, Af, Lf };
}

/** Barrowman conical transition: slope per rad and CP station. rf, ra radii of fore and aft ends. */
export function transitionCN(s0, L, rf, ra, rRef) {
  const cna = (2 * (ra * ra - rf * rf)) / (rRef * rRef);
  const rr = ra > 1e-9 ? rf / ra : 0;
  const xcp = s0 + (L / 3) * (1 + (1 - rr) / (1 - rr * rr + 1e-12));
  return { cna, xcp };
}

// ---------- skin friction ----------

export function skinFriction(Re, rough, L, M) {
  if (!(Re > 0)) return 0;
  const Rs = rough || 0;
  let Cf;
  const Recrit = Rs > 0 ? 51 * Math.pow(Rs / L, -1.039) : Infinity;
  if (Re < 1e4) Cf = 0.0148;
  else if (Re < 5e5) Cf = 1.328 / Math.sqrt(Re);
  else {
    Cf = 1 / Math.pow(1.5 * Math.log(Re) - 5.6, 2);
    if (Re < 5e6) Cf = Math.max(Cf, 0) - 1700 / Re > 0 ? Cf - 1700 / Re * (1 - smooth(Re, 5e5, 5e6)) : Cf;
    if (Re > Recrit) Cf = Math.max(Cf, 0.032 * Math.pow(Rs / L, 0.2));
  }
  const fsub = 1 - 0.1 * M * M, fsup = 1 / Math.pow(1 + 0.15 * M * M, 0.58);
  const w = smooth(M, 0.9, 1.1);
  return Cf * (fsub * (1 - w) + fsup * w);
}

const cdStag = (M) => (M < 1 ? 1 + (M * M) / 4 + Math.pow(M, 4) / 40 : 1.84 - 0.76 / (M * M) + 0.166 / Math.pow(M, 4) + 0.035 / Math.pow(M, 6));
const cdBaseOff = (M) => (M < 1 ? 0.12 + 0.13 * M * M : 0.25 / M);

// ---------- aerodynamic model ----------

/**
 * @param {import('../contracts.js').RocketSpec} spec
 * @param {{rng?:import('./rng.js').Rng}} [opts] rng draws per-fin misalignment for this flight
 */
export function makeAero(spec, opts = {}) {
  const rRef = spec.refRadius;
  const dRef = 2 * rRef;
  const Aref = PI * rRef * rRef;
  const L = spec.length;
  const segs = spec.body.map((b) => ({ ...b }));
  const rough = spec.roughness ?? 50e-6;

  let wetBody = 0, planArea = 0, planMoment = 0;
  const lin = []; // linear Barrowman parts without Mach dependence: {cna, x}
  for (const s of segs) {
    const I = segIntegrals(s);
    wetBody += I.wet; planArea += I.plan; planMoment += I.planM;
    if (s.type === 'nose') {
      const R = Math.max(s.r0, s.r1);
      const xcp = s.s0 + s.length - I.vol / (PI * R * R); // Barrowman: x_cp = L - V / A_base, from the true profile
      lin.push({ name: 'nose', cna: 2 * (R * R) / (rRef * rRef), x: xcp });
    } else if (s.type === 'transition') {
      const t = transitionCN(s.s0, s.length, s.r0, s.r1, rRef);
      if (Math.abs(t.cna) > 1e-9) lin.push({ name: 'transition', cna: t.cna, x: t.xcp });
    }
  }
  const aftR = segs.length ? segRadius(segs[segs.length - 1], segs[segs.length - 1].length) : rRef;
  const finSets = (spec.finSets || []).map((f) => ({ ...f }));
  const protus = spec.protuberances || [];
  const xPlan = planArea > 0 ? planMoment / planArea : L / 2;
  const fineness = L / dRef;

  // per-flight fin misalignment draws (rad)
  const finAngles = finSets.map((f) => Array.from({ length: f.n }, (_, i) => (2 * PI * i) / f.n));
  const finMis = finSets.map((f) => Array.from({ length: f.n }, () => (opts.rng ? opts.rng.normal(0, f.misalignment || 0) : 0)));

  // fin geometry constants
  const fg = finSets.map((f) => {
    const s = f.span, cr = f.rootChord, ct = f.tipChord;
    const Af = 0.5 * s * (cr + ct);
    const rbar = f.bodyRadius + (s / 3) * (cr + 2 * ct) / (cr + ct);
    // roll damping integral: int c(y) (R + y)^2 dy
    let I2 = 0;
    const m = 24;
    for (let i = 0; i < m; i++) { const y = ((i + 0.5) / m) * s; const c = cr + (ct - cr) * (y / s); I2 += c * Math.pow(f.bodyRadius + y, 2) * (s / m); }
    const lam = Math.atan2(f.sweep, s);
    const cres = f.crossSection || 'square';
    return { Af, rbar, I2, cosLE2: Math.pow(Math.cos(lam), 2), t: f.thickness, cmean: 0.5 * (cr + ct), cres };
  });
  const finArea = fg.reduce((a, g, i) => a + g.Af * finSets[i].n, 0);
  const finCross = finSets.reduce((a, f, i) => a + (2 / PI) * f.n * fg[i].Af, 0);
  const xFinMean = finSets.length ? finSets.reduce((a, f, i) => a + finCNalpha(f, dRef, 0).xcp * f.n * fg[i].Af, 0) / Math.max(finArea, 1e-12) : L;

  /** linear slope and CP at Mach M, small angle */
  function slopes(M) {
    let c = 0, cx = 0;
    const parts = [];
    for (const p of lin) { c += p.cna; cx += p.cna * p.x; parts.push(p); }
    const fins = finSets.map((f) => finCNalpha(f, dRef, M));
    for (const q of fins) { c += q.cna; cx += q.cna * q.xcp; parts.push({ name: 'fins', cna: q.cna, x: q.xcp }); }
    return { cna: c, cp: c > 0 ? cx / c : L, parts, fins };
  }

  const Kcross = 0.9; // eta * Cd_c: crossflow drag coefficient of a finite cylinder (Jorgensen)
  const Kfin = 1.17; // flat plate normal force at 90 deg

  /** total normal force coefficient and its CP station at angle of attack alpha (0..pi) */
  function normal(M, alpha) {
    const sl = slopes(M);
    const sa = Math.sin(alpha), ca = Math.cos(alpha);
    const g = sa * ca;
    const stall = smooth(Math.abs(alpha), 0.28, 0.6);
    const finLin = sl.fins.reduce((a, q) => a + q.cna, 0);
    const finLinX = sl.fins.reduce((a, q) => a + q.cna * q.xcp, 0);
    const bodyLin = sl.cna - finLin;
    const bodyLinX = sl.cna * sl.cp - finLinX;
    const sat = Math.abs(sa);
    const cnBodyLin = bodyLin * g, xBodyLin = bodyLinX;
    const cnCross = (Kcross * planArea / Aref) * sa * sat;
    const cnFinLin = finLin * g * (1 - stall);
    const cnFinCross = (Kfin * finCross / Aref) * sa * sat * stall;
    const CN = cnBodyLin + cnCross + cnFinLin + cnFinCross;
    const num = cnBodyLin * (bodyLin !== 0 ? bodyLinX / bodyLin : xPlan) + cnCross * xPlan + cnFinLin * (finLin ? finLinX / finLin : xFinMean) + cnFinCross * xFinMean;
    const x = Math.abs(CN) > 1e-9 ? num / CN : sl.cp;
    return { CN, x, cna: sl.cna, cp0: sl.cp };
  }

  /** pitch damping sum: sum CNalpha_i (x_i - x_cg)^2, plus the body crossflow contribution */
  function dampingSum(M, xcg) {
    const sl = slopes(M);
    let D = 0;
    for (const p of sl.parts) D += Math.max(p.cna, 0) * Math.pow(p.x - xcg, 2);
    // distributed body: planform strip (OpenRocket 3.2.3 body term), Cdc scaled
    D += (Kcross * 0.35 * planArea / Aref) * (Math.pow(xPlan - xcg, 2) + L * L / 12);
    return D;
  }

  /** fin cant and misalignment forces and torques (coefficients multiply q*Aref) */
  function finForces(M, cantExtra = 0) {
    let roll = 0, fx = 0, fz = 0, my = 0, mx = 0, mz = 0;
    finSets.forEach((f, k) => {
      const q = finCNalpha(f, dRef, M);
      const cn1 = q.cna / f.n;
      for (let i = 0; i < f.n; i++) {
        const d = (f.cant || 0) + cantExtra + finMis[k][i];
        const F = cn1 * d;
        const phi = finAngles[k][i];
        const nx = -Math.sin(phi), nz = Math.cos(phi);
        fx += F * nx; fz += F * nz;
        roll += -F * fg[k].rbar; // torque about +y
        my += 0;
        // lateral force acts at the fin CP station: moment arm handled by the caller via q.xcp
      }
      // lateral moment arms need the cg: return per-set cp and the force vector separately
    });
    return { roll, fx, fz, xcp: xFinMean };
  }

  /** roll damping coefficient: moment = -c * q Aref * omega / V  (c has units m^2/ Aref... see sixdof) */
  function rollDamp(M) {
    let c = 0;
    finSets.forEach((f, k) => {
      const q = finCNalpha(f, dRef, M);
      const cn1 = q.cna / f.n;
      const aSlope = (cn1 * Aref) / fg[k].Af; // lift slope per fin planform area
      c += f.n * aSlope * fg[k].I2;
    });
    return c; // M_roll = -(rho V / 2) * c * omega
  }

  // ---------- drag ----------
  const noseSeg = segs.find((s) => s.type === 'nose');
  const noseTheta = noseSeg ? Math.atan2(Math.max(noseSeg.r0, noseSeg.r1), noseSeg.length) : 0.2;
  const baseArea = PI * aftR * aftR;
  const prot = opts.protrusion || null; // { radius, length } of the motor case behind the body base
  const mountOut = spec.mount ? PI * Math.pow(spec.mount.innerDiameter / 2, 2) : 0;

  /**
   * zero-incidence drag coefficient (referenced to Aref).
   * @param {number} M Mach
   * @param {number} rho kg/m3
   * @param {number} mu Pa s
   * @param {number} V m/s
   * @param {boolean} burning power on
   */
  function cd0(M, rho, mu, V, burning) {
    const Vs = Math.max(V, 0.1);
    const ReL = (rho * Vs * L) / mu;
    const cfBody = skinFriction(ReL, rough, L, M);
    let cd = (cfBody * (1 + 1 / (2 * fineness)) * wetBody) / Aref;
    // fins: friction on both faces with the mean-chord Reynolds number, thickness correction
    finSets.forEach((f, k) => {
      const g = fg[k];
      const cf = skinFriction((rho * Vs * g.cmean) / mu, rough, g.cmean, M);
      cd += (cf * (1 + (2 * g.t) / g.cmean) * 2 * f.n * g.Af) / Aref;
      // pressure drag of the thickness: leading edge stagnation and trailing edge base
      const edgeArea = (f.n * g.t * f.span) / Aref;
      let le = 0, te = 0;
      if (g.cres === 'square') { le = cdStag(M) * g.cosLE2; te = cdBaseOff(M); }
      else if (g.cres === 'rounded') { le = 0.12 * cdStag(M) * g.cosLE2; te = 0.5 * cdBaseOff(M); }
      cd += edgeArea * (le + te);
    });
    // nose and transitions: wave drag rise, shoulder pressure drag
    const wave = smooth(M, 0.85, 1.3) * (1 + 0.4 / (M * M + 0.5));
    cd += 2.0 * Math.pow(Math.sin(noseTheta), 2) * wave * (noseSeg ? Math.pow(Math.max(noseSeg.r0, noseSeg.r1) / rRef, 2) : 1);
    for (const s of segs) {
      if (s.type !== 'transition') continue;
      const dA = PI * (s.r1 * s.r1 - s.r0 * s.r0);
      const phi = Math.atan2(Math.abs(s.r1 - s.r0), s.length);
      if (dA > 0) cd += (dA / Aref) * 0.8 * Math.pow(Math.sin(phi), 2) * (1 + wave);
      else cd += (-dA / Aref) * 2.0 * Math.pow(Math.sin(phi), 2) * wave;
    }
    // base drag; power on the plume fills the wake (OpenRocket 3.4.6 treats the burning base as reduced)
    const baseEff = burning ? 0.3 : 1;
    const nozzleCover = burning && mountOut > 0 ? Math.min(mountOut, baseArea) : 0;
    cd += (cdBaseOff(M) * baseEff * Math.max(baseArea - 0.5 * nozzleCover, 0)) / Aref;
    // a motor case hanging out behind the body base: skin friction on its wetted cylinder. The base drag above already covers the
    // step, because the annulus of the body base plus the end of the case add up to the same base area the wake closes on.
    if (prot) {
      const cfP = skinFriction((rho * Vs * prot.length) / mu, rough, prot.length, M);
      cd += (cfP * 2 * PI * prot.radius * prot.length) / Aref;
    }
    // protuberances
    for (const p of protus) {
      const len = Math.max(p.length || 0.01, 1e-3);
      const cf = skinFriction((rho * Vs * len) / mu, rough, len, M);
      cd += (0.8 * p.frontalArea * cdStag(M) + cf * p.wetArea) / Aref;
    }
    return cd;
  }

  // ---------- Mach tables for the inner loop of the 6-DOF ----------
  const NM = 81, DM = 0.05;
  const tb = { cnaB: new Float64Array(NM), xnB: new Float64Array(NM), cnaF: new Float64Array(NM), xnF: new Float64Array(NM),
    S0: new Float64Array(NM), S1: new Float64Array(NM), S2: new Float64Array(NM), rd: new Float64Array(NM),
    fx: new Float64Array(NM), fz: new Float64Array(NM), fr: new Float64Array(NM) };
  for (let i = 0; i < NM; i++) {
    const M = i * DM;
    const sl = slopes(M);
    let cb = 0, xb = 0, cf = 0, xf = 0, s0 = 0, s1 = 0, s2 = 0;
    for (const p of sl.parts) {
      if (p.name === 'fins') { cf += p.cna; xf += p.cna * p.x; } else { cb += p.cna; xb += p.cna * p.x; }
      const c = Math.max(p.cna, 0);
      s0 += c * p.x * p.x; s1 += c * p.x; s2 += c;
    }
    tb.cnaB[i] = cb; tb.xnB[i] = xb; tb.cnaF[i] = cf; tb.xnF[i] = xf; tb.S0[i] = s0; tb.S1[i] = s1; tb.S2[i] = s2;
    tb.rd[i] = rollDamp(M);
    const ff = finForces(M);
    tb.fx[i] = ff.fx; tb.fz[i] = ff.fz; tb.fr[i] = ff.roll;
  }
  const co = { cnaB: 0, xnB: 0, cnaF: 0, xnF: 0, S0: 0, S1: 0, S2: 0, rd: 0, fx: 0, fz: 0, fr: 0, M: 0 };
  const keys = Object.keys(tb);
  /** coefficient set at Mach M, written into one reused object (do not hold on to it) */
  function coefs(M) {
    const x = Math.min(Math.max(M, 0), (NM - 1) * DM - 1e-9) / DM;
    const i = Math.floor(x), f = x - i;
    for (let k = 0; k < keys.length; k++) { const a = tb[keys[k]]; co[keys[k]] = a[i] + f * (a[i + 1] - a[i]); }
    co.M = M;
    return co;
  }
  const scratch = { CN: 0, x: 0 };
  /** fast normal force coefficient and CP station at angle of attack alpha, from the coefficient set */
  function normalFast(c, alpha) {
    const sa = Math.sin(alpha), ca = Math.cos(alpha);
    const g = sa * ca, sat = Math.abs(sa);
    const stall = smooth(Math.abs(alpha), 0.28, 0.6);
    const bx = c.cnaB !== 0 ? c.xnB / c.cnaB : xPlan, fxs = c.cnaF !== 0 ? c.xnF / c.cnaF : xFinMean;
    const cnB = c.cnaB * g, cnC = (Kcross * planArea / Aref) * sa * sat;
    const cnF = c.cnaF * g * (1 - stall), cnFC = (Kfin * finCross / Aref) * sa * sat * stall;
    const CN = cnB + cnC + cnF + cnFC;
    scratch.CN = CN;
    scratch.x = Math.abs(CN) > 1e-9 ? (cnB * bx + cnC * xPlan + cnF * fxs + cnFC * xFinMean) / CN : (c.cnaB + c.cnaF > 0 ? (c.xnB + c.xnF) / (c.cnaB + c.cnaF) : L);
    return scratch;
  }

  return {
    Aref, dRef, rRef, length: L, protrusion: prot, fineness, wetBody, planArea, xPlan, finArea, finSets, finMis, finAngles,
    slopes, normal, dampingSum, finForces, rollDamp, cd0, fg, coefs, normalFast,
  };
}
