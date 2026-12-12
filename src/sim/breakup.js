// Crash breakup of a printed rocket: what breaks when it hits meadow ground, and where the pieces end up.
//
// Pure JS, no DOM, runs in Node and in the physics worker. The rocket is built from the RocketSpec as a chain of
// rigid bodies joined by 6-DOF elastic joints (a lumped beam model, one body per print-layer zone of every printed
// tube, one per nose, one per fin). Each joint carries a capacity taken from the filament data, drawn per seeded
// weak layer (Weibull, as in structure.js). Soil is a plastic Winkler bed on a height grid (cone index yield,
// Walton-Braun hysteresis for restitution, Coulomb friction, Poncelet inertial term). Joints that exceed their
// capacity soften along a cohesive law whose area is the fracture energy (toughness x crack area). When the chain
// has released its elastic energy the intact groups are rigid bodies and fly, bounce and tumble until rest.
// Energy is booked every step: initial KE + PE = fracture + soil + friction + damping + fragment contact +
// structural (vibration released on merging) + final KE + PE + stored soil elastic energy.
//
// Frames: world y up, ground at y = 0 (the caller shifts by terrain height). Model frame: +Y toward the nose,
// origin at the aft end (contracts.js). Every body frame is model-aligned: a point p of the model sits at
// x_i + R(q_i) (p - c_i) where c_i is the body's centre of mass in model coordinates.

import { Rng } from './rng.js';
import { segRadius } from './aero.js';
import { tubeCapacity, couplerCapacity, wallThickness } from './structure.js';

const G = 9.80665;

/**
 * Meadow soil with grass. Every constant has a source or is flagged as an assumption.
 */
export const SOIL = {
  // Cone index of moist meadow topsoil, ASABE S313.3 / EP542 (30 degree cone, 30 mm/s); values near field
  // capacity run 0.5 to 2 MPa: https://www.ars.usda.gov/ARSUserFiles/50701000/cswq-0008-143155.pdf
  coneIndex: 1.0e6,
  // Topsoil bulk density 1.1 to 1.4 g/cm3, NRCS Soil Quality Indicators:
  // https://www.nrcs.usda.gov/sites/default/files/2023-01/Soil%20Quality-Indicators-Bulk%20Density.pdf
  density: 1300,
  // Elastic yield depth of turf plus topsoil before the cone index is reached, 6 mm. ASSUMPTION fitted so the
  // plastic limit is reached within the compliance of a grass mat (tennis court turf compresses a few mm,
  // https://acsess.onlinelibrary.wiley.com/doi/full/10.1002/csc2.20277).
  yieldDepth: 6.0e-3,
  // Normal restitution of a hard plastic body on turf, 0.20 to 0.45 (golf ball on fairway, R&A:
  // https://assets.randa.org/c42c7bf4-dca7-00ea-4f2e-373223f80f76/2887f275-0659-4812-a1be-30ab00a8472c/R04%20-%20An%20Investigation%20into%20Ball-Turf%20Impact%20Characteristics%20_Master%20Copy_%20_5.pdf
  // and 0.33 for a hockey ball on turf: https://www.researchgate.net/publication/233149640). Mid value 0.28.
  restitution: 0.28,
  // Coulomb friction of a smooth ball on grass, about 0.60 (tennis, grass court):
  // https://acsess.onlinelibrary.wiley.com/doi/full/10.1002/csc2.20277
  friction: 0.6,
  // Poncelet law, soil resistance = strength + 1/2 rho v^2 (inertial term on the normal velocity), see the
  // penetration review https://apps.dtic.mil/sti/tr/pdf/ADA396047.pdf
  poncelet: 0.5,
  // Viscous pressure per unit normal velocity, Pa s/m. ASSUMPTION, 3 percent of the cone index at 1 m/s; it only
  // damps contact ringing at rest.
  viscous: 3.0e4,
  // Rolling resistance coefficient of a hard ball or tube on mown turf, 0.05 to 0.1 (rolling distances of golf balls
  // on fairway grass, see the R&A ball-turf report cited above). ASSUMPTION inside that band: 0.07.
  rolling: 0.07,
  // Soil plug fraction of an open tube end pushed into soil. ASSUMPTION (plugging of open-ended piles is partial).
  plug: 0.6,
  // Friction speed regularisation, m/s. ASSUMPTION (numerical).
  slipSpeed: 0.01,
};

/** Walton and Braun (1986) bilinear hysteresis: unloading stiffness is loading stiffness / e^2. https://doi.org/10.1122/1.549893 */
const K_LOAD = SOIL.coneIndex / SOIL.yieldDepth;
const K_UNLOAD = K_LOAD / (SOIL.restitution * SOIL.restitution);

const FIT = {
  // Pull-off force of a friction-fit nose shoulder per metre of shoulder circumference, N/m. ASSUMPTION: a hobby
  // nose cone must come off by hand and by the ejection charge (a few newtons to some tens of newtons).
  shoulderPull: 480,
  // Glued butt joint strength relative to the layer bond. ASSUMPTION (cyanoacrylate on PLA butt joints reach 40 to
  // 60 percent of the part's layer strength).
  glue: 0.5,
  // Structural damping ratio of printed polymer. ASSUMPTION (0.02 to 0.08 is typical for thermoplastics).
  zeta: 0.05,
  // Layer bond, axial stiffness knock-down along the build axis (as structure.js).
  ezKnock: 0.85,
  // Capsule penalty stiffness between fragments, N/m. ASSUMPTION (numerical, stiff against the loads involved).
  capsuleK: 4.0e5,
};

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// ------------------------------------------------------------------------------------------ small linear algebra

const rotOf = (q, R) => {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  R[0] = 1 - 2 * (y * y + z * z); R[1] = 2 * (x * y - z * w); R[2] = 2 * (x * z + y * w);
  R[3] = 2 * (x * y + z * w); R[4] = 1 - 2 * (x * x + z * z); R[5] = 2 * (y * z - x * w);
  R[6] = 2 * (x * z - y * w); R[7] = 2 * (y * z + x * w); R[8] = 1 - 2 * (x * x + y * y);
};
const inv3 = (m) => {
  const a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5], g = m[6], h = m[7], i = m[8];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const s = 1 / det;
  return [A * s, -(b * i - c * h) * s, (b * f - c * e) * s, B * s, (a * i - c * g) * s, -(a * f - c * d) * s, C * s, -(a * h - b * g) * s, (a * e - b * d) * s];
};
const mv = (m, x, y, z) => [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
const mtv = (m, x, y, z) => [m[0] * x + m[3] * y + m[6] * z, m[1] * x + m[4] * y + m[7] * z, m[2] * x + m[5] * y + m[8] * z];
const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qnorm = (q) => { const n = 1 / Math.hypot(q[0], q[1], q[2], q[3]); q[0] *= n; q[1] *= n; q[2] *= n; q[3] *= n; };

// ------------------------------------------------------------------------------------------ layout from the spec

/** weak layer in a zone: the minimum of a Weibull draw per layer, as many layers as the zone holds */
function weakestLayer(rng, mat, i0, i1) {
  let best = Infinity, at = i0;
  for (let i = i0; i <= i1; i++) {
    const w = rng.weibullMedian1(mat.weibull);
    if (w < best) { best = w; at = i; }
  }
  return { w: clamp(best, 0.25, 1.3), layer: at };
}

function radiusFn(spec) {
  const L = spec.length;
  return (y) => {
    const s = clamp(L - y, 0, L);
    for (const seg of spec.body) {
      if (s <= seg.s0 + seg.length + 1e-9) return Math.max(0, segRadius(seg, clamp(s - seg.s0, 0, seg.length)));
    }
    const last = spec.body[spec.body.length - 1];
    return last ? last.r1 : spec.refRadius;
  };
}

/** one point mass cloud item -> mass, centre, inertia about the centre (model axes, row major) */
function finalizeItems(items) {
  let m = 0, cx = 0, cy = 0, cz = 0;
  for (const it of items) { m += it.m; cx += it.m * it.c[0]; cy += it.m * it.c[1]; cz += it.m * it.c[2]; }
  const c = [cx / m, cy / m, cz / m];
  const I = new Array(9).fill(0);
  for (const it of items) {
    const r = [it.c[0] - c[0], it.c[1] - c[1], it.c[2] - c[2]], r2 = r[0] * r[0] + r[1] * r[1] + r[2] * r[2];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) I[i * 3 + j] += (it.I ? it.I[i * 3 + j] : 0) + it.m * ((i === j ? r2 : 0) - r[i] * r[j]);
  }
  return { m, c, I };
}

/** inertia of point masses about the given centre */
function cloudInertia(pts) {
  const I = new Array(9).fill(0);
  for (const p of pts) {
    const r = p.r, r2 = r[0] * r[0] + r[1] * r[1] + r[2] * r[2];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) I[i * 3 + j] += p.m * ((i === j ? r2 : 0) - r[i] * r[j]);
  }
  return I;
}

/**
 * Build the body and joint chain from the spec.
 * @param {object} spec RocketSpec
 * @param {object} mat filament entry
 * @param {{mass:number, cgStation:number, seed:number}} o landing mass and cg station
 */
export function buildLayout(spec, mat, o) {
  const rng = new Rng((o.seed ^ 0x5bd1e995) >>> 0);
  const L = spec.length, lh = spec.print.layerHeight || 2e-4;
  const rAt = radiusFn(spec);
  const R = spec.refRadius;
  const bay = spec.recoveryBay;
  const wall = bay && R - bay.bayDiameter / 2 > 0.0005 && R - bay.bayDiameter / 2 < 0.01 ? R - bay.bayDiameter / 2 : wallThickness(spec);
  const rho = mat.density;
  const Ez = mat.youngsModulus * FIT.ezKnock;

  // stack parts, aft first, with the overlapped shoulder clipped
  let stack = (spec.stack && spec.stack.length ? spec.stack : spec.body.slice().reverse().map((s, i) => ({ id: s.type + i, role: s.type, y0: L - (s.s0 + s.length), y1: L - s.s0 }))).map((s) => ({ ...s }));
  stack = stack.filter((s) => s.y1 - s.y0 > 0.004);
  for (let i = 1; i < stack.length; i++) if (stack[i].y0 < stack[i - 1].y1) stack[i].y0 = stack[i - 1].y1;
  stack = stack.filter((s) => s.y1 - s.y0 > 0.004);

  const bodies = [], joints = [], layers = [];
  const D = 2 * R;
  const lt = clamp(2.2 * D, 0.04, 0.08);
  const shellItems = (y0, y1) => {
    const n = Math.max(6, Math.ceil((y1 - y0) / 0.003)), dl = (y1 - y0) / n, items = [];
    for (let i = 0; i < n; i++) {
      const y = y0 + (i + 0.5) * dl, r = rAt(y), r2 = rAt(y + 1e-4) - rAt(y - 1e-4);
      const t = Math.min(wall, Math.max(r, 1e-4));
      const m = 2 * Math.PI * r * t * Math.sqrt(1 + (r2 / 2e-4) ** 2) * dl * rho;
      items.push({ m, c: [0, y, 0], I: [m * (r * r / 2 + dl * dl / 12), 0, 0, 0, m * r * r, 0, 0, 0, m * (r * r / 2 + dl * dl / 12)] });
    }
    return items;
  };

  stack.forEach((part, pi) => {
    const nz = Math.max(1, Math.round((part.y1 - part.y0) / lt));
    const cuts = [part.y0];
    for (let j = 1; j < nz; j++) {
      const yc = part.y0 + (j * (part.y1 - part.y0)) / nz, zh = 0.35 * ((part.y1 - part.y0) / nz);
      const i0 = Math.floor((yc - zh - part.y0) / lh), i1 = Math.ceil((yc + zh - part.y0) / lh);
      const wk = weakestLayer(rng, mat, i0, i1);
      cuts.push(part.y0 + wk.layer * lh);
      layers.push({ part: pi, layer: wk.layer, w: wk.w, y: part.y0 + wk.layer * lh });
    }
    cuts.push(part.y1);
    for (let s = 0; s < nz; s++) {
      bodies.push({ kind: part.role === 'nose' ? 'nose' : 'seg', part: pi, partId: part.id, role: part.role, y0: cuts[s], y1: cuts[s + 1], items: shellItems(cuts[s], cuts[s + 1]), lump: 0 });
    }
  });

  // joints between consecutive tube or nose bodies
  const tubeFor = (r, w) => {
    const t = Math.min(wall, Math.max(r, 1e-4));
    const tc = tubeCapacity({ refRadius: r, length: spec.length, print: spec.print }, mat, w);
    const A = 2 * Math.PI * r * t, Aw = 2 * Math.PI * r * wallThickness({ print: spec.print });
    return { r, t, A, I: Math.PI * r * r * r * t, J: 2 * Math.PI * r * r * r * t, sigmaC: Math.min(tc.shell * w, tc.crush) / Aw };
  };
  const addStackJoint = (a, b, y, type, w, layer) => {
    const r = Math.max(rAt(y), 5e-4);
    const sec = tubeFor(r, w);
    const ba = bodies[a], bb = bodies[b];
    const lenE = Math.max(1e-3, 0.5 * ((ba.y1 - ba.y0) + (bb.y1 - bb.y0)));
    let sigT = mat.tensileZ * w, tauC = 0.55 * mat.tensileZ * w, fitPull = Infinity;
    let A = sec.A, I = sec.I, J = sec.J;
    if (type === 'glue') { sigT *= FIT.glue; tauC *= FIT.glue; }
    if (type === 'shoulder') {
      // the shoulder sits inside the tube: two walls carry shear and bending, the fit holds the pull
      A *= 2; I *= 2; J *= 2;
      fitPull = FIT.shoulderPull * 2 * Math.PI * Math.max(r - wall, 1e-3);
      tauC = couplerCapacity({ ...spec, recoveryBay: { bayDiameter: 2 * r } }, mat, w) / (Math.PI * r * wallThickness({ print: spec.print }));
    }
    const Nt = Math.min(sigT * A, fitPull);
    joints.push({
      type, a, b, y, w, layer, r, anchor: [0, y, 0], e: [0, 1, 0, 1, 0, 0, 0, 0, 1], lenE,
      k: [Ez * A / lenE, mat.shearModulus * A * 0.5 / lenE, mat.shearModulus * A * 0.5 / lenE, Ez * I / lenE, Ez * I / lenE, mat.shearModulus * J / lenE],
      cap: { Nt, Nc: sec.sigmaC * (type === 'shoulder' ? 2 * sec.A : sec.A), Vc: tauC * A * 0.5, V3c: tauC * A * 0.5, M2c: sigT * I / r, M3c: sigT * I / r, Mcc: sec.sigmaC * I / r, Tc: tauC * J / r },
      crackArea: A, rj: r, mode: '', s: 1, pl: 0, umax: 0, u0: 0, onset: false, broken: false, tBreak: -1, tOnset: -1, stroke: 0, diss: 0, U: 0, ratioMax: 0,
    });
  };
  stack.forEach((part, pi) => {
    const own = bodies.filter((b) => b.part === pi);
    own.forEach((b, k) => {
      if (k > 0) {
        const lyr = layers.find((l) => l.part === pi && Math.abs(l.y - b.y0) < 1e-9);
        addStackJoint(bodies.indexOf(own[k - 1]), bodies.indexOf(b), b.y0, 'layer', lyr.w, lyr.layer);
      }
    });
    if (pi > 0) {
      const prevLast = bodies.indexOf(bodies.filter((b) => b.part === pi - 1).pop());
      const first = bodies.indexOf(own[0]);
      const type = part.role === 'nose' ? 'shoulder' : part.role === 'coupler' ? 'coupler' : 'glue';
      addStackJoint(prevLast, first, part.y0, type, clamp(rng.weibullMedian1(mat.weibull), 0.5, 1.2), 0);
      joints[joints.length - 1].boundary = true;
      joints[joints.length - 1].partIdA = stack[pi - 1].id;
      joints[joints.length - 1].partIdB = part.id;
    }
  });
  joints.forEach((j) => { j.partId = j.partIdB || bodies[j.a].partId; });

  // fins: one body per fin, joined at a seeded stub height above the can
  const fins = [];
  for (const fs of spec.finSets || []) {
    if (fs.leg) continue;
    const n = fs.n, t = fs.thickness, rb = fs.bodyRadius || R;
    for (let k = 0; k < n; k++) {
      const phi = (fs.phase ?? -Math.PI / 2) + (2 * Math.PI * k) / n;
      const hs = rng.range(0.003, Math.max(0.0035, Math.min(0.008, 0.15 * fs.span)));
      const yLE = L - fs.s0;
      const chordAt = (h) => fs.rootChord + (fs.tipChord - fs.rootChord) * (h / fs.span);
      const leAt = (h) => yLE - (fs.sweep * h) / fs.span;
      const cphi = Math.cos(phi), sphi = Math.sin(phi);
      const pts = [], N = 28, M = 5;
      const shell = Math.min(1, (2 * (spec.print.walls || 2) * (spec.print.lineWidth || 0.0004)) / Math.max(t, 1e-4));
      const fill = Math.min(1, Math.max(0, spec.print.infill ?? 0.2));
      const eff = shell + (1 - shell) * fill;
      for (let i = 0; i < N; i++) {
        const h = hs + ((i + 0.5) * (fs.span - hs)) / N, dh = (fs.span - hs) / N, c = chordAt(h);
        for (let jx = 0; jx < M; jx++) {
          const y = leAt(h) - ((jx + 0.5) * c) / M;
          const m = (rho * eff * t * c * dh) / M;
          pts.push({ m, c: [cphi * (rb + h), y, sphi * (rb + h)] });
        }
      }
      const it = finalizeItems(pts);
      const items = [{ m: it.m, c: it.c, I: cloudInertiaAbout(pts, it.c, t) }];
      const cs = chordAt(hs);
      const anchor = [cphi * (rb + hs), leAt(hs) - cs / 2, sphi * (rb + hs)];
      const bIdx = bodies.length;
      bodies.push({ kind: 'fin', part: -1, partId: fs.partId || 'fin', role: 'fin', finIndex: fins.length, phi, y0: leAt(hs) - cs, y1: leAt(hs), items, hs, rb, fs, t, chordAt, leAt, eff });
      // host: the can segment holding the root
      let host = 0, bestD = Infinity;
      bodies.forEach((b, i) => { if (b.kind === 'seg') { const d = anchor[1] >= b.y0 && anchor[1] <= b.y1 ? 0 : Math.min(Math.abs(anchor[1] - b.y0), Math.abs(anchor[1] - b.y1)); if (d < bestD) { bestD = d; host = i; } } });
      const hCom = Math.max(1e-3, Math.hypot(it.c[0] - anchor[0], it.c[2] - anchor[2]));
      const I2 = cs * t * t * t / 12, I3 = t * cs * cs * cs / 12;
      const Gs = mat.shearModulus * (shell + (1 - shell) * fill * fill);
      const E = mat.youngsModulus * eff, wFin = clamp(rng.weibullMedian1(mat.weibull), 0.4, 1.3);
      const orient = spec.print.finOrientation || 'flat';
      const sig = (orient === 'edge' ? mat.tensileZ : mat.tensileXY) * wFin * (0.4 + 0.6 * eff);
      const A = cs * t;
      // a fin loaded edge-on along its span is a cantilever column: Euler buckling, K = 2 (fixed-free), on the weak axis
      const Lc = Math.max(fs.span - hs, 1e-3), Pcr = (Math.PI * Math.PI * E * I2) / ((2 * Lc) * (2 * Lc));
      joints.push({
        type: 'fin', a: host, b: bIdx, y: anchor[1], w: wFin, layer: 0, r: rb, anchor, finIndex: fins.length, partId: fs.partId || 'fin',
        e: [cphi, 0, sphi, 0, 1, 0, -sphi, 0, cphi], lenE: hCom,
        k: [E * A / hCom, Gs * A / hCom, Gs * A / hCom, E * I2 / hCom, E * I3 / hCom, Gs * (cs * t * t * t / 3) / hCom],
        cap: { Nt: sig * A, Nc: Math.min(sig * 1.5 * A, Pcr), Vc: 0.55 * sig * A, V3c: 0.55 * sig * A, M2c: sig * I2 / (t / 2), M3c: sig * I3 / (cs / 2), Mcc: sig * 1.5 * I2 / (t / 2), Tc: 0.55 * sig * (cs * t * t / 3) },
        crackArea: A, rj: Math.max(hCom, 1e-3), mode: '', s: 1, pl: 0, umax: 0, u0: 0, onset: false, broken: false, tBreak: -1, tOnset: -1, stroke: 0, diss: 0, U: 0, ratioMax: 0,
      });
      fins.push({ body: bIdx, joint: joints.length - 1, phi, hs, setIndex: spec.finSets.indexOf(fs), k });
    }
  }

  // lump: motor, recovery gear and internals that the landing mass carries beyond the printed shell
  let M0 = 0, my = 0;
  for (const b of bodies) for (const it of b.items) { M0 += it.m; my += it.m * it.c[1]; }
  const yCg = L - o.cgStation, mLump = o.mass - M0;
  let lumpY = null;
  if (mLump > 0.0015) {
    lumpY = clamp((o.mass * yCg - my) / mLump, 0.02 * L, 0.9 * L);
    let host = 0, bestD = Infinity;
    bodies.forEach((b, i) => { if (b.kind === 'seg') { const d = lumpY >= b.y0 && lumpY <= b.y1 ? 0 : Math.min(Math.abs(lumpY - b.y0), Math.abs(lumpY - b.y1)); if (d < bestD) { bestD = d; host = i; } } });
    const r = Math.max(rAt(lumpY) * 0.6, 0.003);
    bodies[host].items.push({ m: mLump, c: [0, lumpY, 0], I: [mLump * r * r / 4, 0, 0, 0, mLump * r * r / 2, 0, 0, 0, mLump * r * r / 4] });
    bodies[host].lump = mLump;
  } else {
    const sc = o.mass / M0;
    for (const b of bodies) for (const it of b.items) { it.m *= sc; if (it.I) it.I = it.I.map((v) => v * sc); }
  }
  for (const b of bodies) {
    const f = finalizeItems(b.items);
    b.m = f.m; b.c = f.c; b.I = f.I;
  }
  for (const b of bodies) b.samples = makeSamples(b, bodies, joints, spec, rAt, wall, R);
  for (const b of bodies) makeCapsule(b, rAt);
  // joint anchor offsets
  for (const j of joints) {
    j.rA = [j.anchor[0] - bodies[j.a].c[0], j.anchor[1] - bodies[j.a].c[1], j.anchor[2] - bodies[j.a].c[2]];
    j.rB = [j.anchor[0] - bodies[j.b].c[0], j.anchor[1] - bodies[j.b].c[1], j.anchor[2] - bodies[j.b].c[2]];
    // cohesive law: area under the softening curve = fracture energy = toughness x crack area; a friction fit has no
    // material crack, its pull-out stroke is bounded by the shoulder engagement
    const Dm = (2 * (mat.toughness || 2500) * j.crackArea) / Math.max(j.cap.Nt, 1e-6);
    j.Delta = j.type === 'shoulder' ? Math.min(Dm, 0.012) : Dm;
    j.fracE = 0.5 * j.cap.Nt * j.Delta;
  }
  return { bodies, joints, fins, layers, stack, L, R, wall, lh, rAt, lumpY, lumpMass: mLump > 0.0015 ? mLump : 0, yCg, mat, spec };
}

function cloudInertiaAbout(pts, c, t) {
  const I = new Array(9).fill(0);
  for (const p of pts) {
    const r = [p.c[0] - c[0], p.c[1] - c[1], p.c[2] - c[2]], r2 = r[0] * r[0] + r[1] * r[1] + r[2] * r[2];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) I[i * 3 + j] += p.m * ((i === j ? r2 : 0) - r[i] * r[j]);
  }
  return I;
}

// surface samples: position (relative to the body centre), outward normal, tributary area, cap joint (or -1)
function makeSamples(b, bodies, joints, spec, rAt, wall, R) {
  const P = [], N = [], A = [], C = [];
  const push = (p, n, a, cap) => { P.push(p[0] - b.c[0], p[1] - b.c[1], p[2] - b.c[2]); N.push(n[0], n[1], n[2]); A.push(a); C.push(cap); };
  const idx = bodies.indexOf(b);
  if (b.kind !== 'fin') {
    const na = 28, nr = Math.max(3, Math.ceil((b.y1 - b.y0) / 0.004)), dl = (b.y1 - b.y0) / nr;
    for (let i = 0; i < nr; i++) {
      const y = b.y0 + (i + 0.5) * dl, r = rAt(y);
      if (r < 4e-4) continue;
      const rp = (rAt(y + 2e-4) - rAt(y - 2e-4)) / 4e-4, sq = Math.sqrt(1 + rp * rp);
      const a = (r * (2 * Math.PI / na) * dl * sq);
      for (let k = 0; k < na; k++) {
        const th = ((k + 0.5) * 2 * Math.PI) / na, c = Math.cos(th), s = Math.sin(th);
        push([r * c, y, r * s], [c / sq, -rp / sq, s / sq], a, -1);
      }
    }
    const jBelow = joints.findIndex((j) => j.b === idx && j.type !== 'fin'), jAbove = joints.findIndex((j) => j.a === idx && j.type !== 'fin');
    const rimAt = (y, ny, cap) => {
      const r = rAt(y), t = Math.min(wall, r);
      if (r < 6e-4) return;
      const a = (Math.PI * (r * r - (r - t) * (r - t))) / na;
      for (let k = 0; k < na; k++) { const th = ((k + 0.5) * 2 * Math.PI) / na; push([(r - t / 2) * Math.cos(th), y, (r - t / 2) * Math.sin(th)], [0, ny, 0], a, cap); }
    };
    if (b.role !== 'nose' || jBelow >= 0) rimAt(b.y0, -1, jBelow);
    if (jAbove >= 0) rimAt(b.y1, 1, jAbove);
    if (b.y0 < 1e-6 && b.role !== 'nose') {
      const rin = Math.max(rAt(b.y0) - wall, 1e-3), plug = SOIL.plug;
      const rings = [[6, 0.25, 0, 0.45], [12, 0.6, 0.45, 0.8], [18, 0.9, 0.8, 1]];
      for (const [n, f, e0, e1] of rings) {
        const a = (Math.PI * rin * rin * (e1 * e1 - e0 * e0) * plug) / n;
        for (let k = 0; k < n; k++) { const th = ((k + 0.5) * 2 * Math.PI) / n; push([f * rin * Math.cos(th), b.y0, f * rin * Math.sin(th)], [0, -1, 0], a, -1); }
      }
    }
  } else {
    const { rb, hs, fs, t, chordAt, leAt, phi } = b;
    const cphi = Math.cos(phi), sphi = Math.sin(phi), e3 = [-sphi, 0, cphi];
    const nh = 14, nc = 8, span = fs.span;
    for (let i = 0; i < nh; i++) {
      const h = hs + ((i + 0.5) * (span - hs)) / nh, dh = (span - hs) / nh, c = chordAt(h);
      for (let k = 0; k < nc; k++) {
        const y = leAt(h) - ((k + 0.5) * c) / nc, a = (c / nc) * dh;
        for (const sg of [-1, 1]) push([cphi * (rb + h) + sg * e3[0] * t / 2, y, sphi * (rb + h) + sg * e3[2] * t / 2], [sg * e3[0], 0, sg * e3[2]], a, -1);
      }
      // leading and trailing edges
      const sl = Math.hypot(fs.sweep / span, 1);
      push([cphi * (rb + h), leAt(h), sphi * (rb + h)], [0, 1, 0], t * dh * sl, -1);
      push([cphi * (rb + h), leAt(h) - c, sphi * (rb + h)], [0, -1, 0], t * dh * sl, -1);
    }
    for (let k = 0; k < nc; k++) {
      const c = chordAt(span), y = leAt(span) - ((k + 0.5) * c) / nc;
      push([cphi * (rb + span), y, sphi * (rb + span)], [cphi, 0, sphi], (c / nc) * t, -1);
    }
    const jf = joints.findIndex((j) => j.b === idx), cs = chordAt(hs);
    for (let k = 0; k < nc; k++) push([cphi * (rb + hs), leAt(hs) - ((k + 0.5) * cs) / nc, sphi * (rb + hs)], [-cphi, 0, -sphi], (cs / nc) * t, jf);
  }
  const n = A.length;
  return { n, px: Float64Array.from(P.filter((_, i) => i % 3 === 0)), py: Float64Array.from(P.filter((_, i) => i % 3 === 1)), pz: Float64Array.from(P.filter((_, i) => i % 3 === 2)), nx: Float64Array.from(N.filter((_, i) => i % 3 === 0)), ny: Float64Array.from(N.filter((_, i) => i % 3 === 1)), nz: Float64Array.from(N.filter((_, i) => i % 3 === 2)), area: Float64Array.from(A), cap: Int16Array.from(C) };
}

function makeCapsule(b, rAt) {
  if (b.kind === 'fin') {
    const { rb, hs, fs, phi, chordAt, leAt } = b;
    const cphi = Math.cos(phi), sphi = Math.sin(phi);
    const rad = Math.max(b.t / 2, 0.002);
    const mk = (h) => [cphi * (rb + h), leAt(h) - chordAt(h) / 2, sphi * (rb + h)];
    b.cap = { a: mk(hs + 0.05 * fs.span), b: mk(fs.span * 0.95), r: rad };
  } else {
    const ym = 0.5 * (b.y0 + b.y1), r = Math.max(rAt(ym), 1e-3), len = b.y1 - b.y0;
    const h = Math.max(0, len / 2 - r);
    b.cap = { a: [0, ym - h, 0], b: [0, ym + h, 0], r: Math.min(r, len / 2) };
  }
}

// ------------------------------------------------------------------------------------------ the simulation

function segSegClosest(p1, q1, p2, q2, out) {
  const d1 = [q1[0] - p1[0], q1[1] - p1[1], q1[2] - p1[2]], d2 = [q2[0] - p2[0], q2[1] - p2[1], q2[2] - p2[2]], r = [p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]];
  const a = d1[0] * d1[0] + d1[1] * d1[1] + d1[2] * d1[2], e = d2[0] * d2[0] + d2[1] * d2[1] + d2[2] * d2[2];
  const f = d2[0] * r[0] + d2[1] * r[1] + d2[2] * r[2];
  let s, t;
  if (a < 1e-12 && e < 1e-12) { s = 0; t = 0; } else if (a < 1e-12) { s = 0; t = clamp(f / e, 0, 1); } else {
    const c = d1[0] * r[0] + d1[1] * r[1] + d1[2] * r[2];
    if (e < 1e-12) { t = 0; s = clamp(-c / a, 0, 1); } else {
      const b = d1[0] * d2[0] + d1[1] * d2[1] + d1[2] * d2[2], den = a * e - b * b;
      s = den > 1e-14 ? clamp((b * f - c * e) / den, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp(-c / a, 0, 1); } else if (t > 1) { t = 1; s = clamp((b - c) / a, 0, 1); }
    }
  }
  out[0] = p1[0] + d1[0] * s; out[1] = p1[1] + d1[1] * s; out[2] = p1[2] + d1[2] * s;
  out[3] = p2[0] + d2[0] * t; out[4] = p2[1] + d2[1] * t; out[5] = p2[2] + d2[2] * t;
}

/**
 * Run the crash. Everything is deterministic in `seed`.
 * @param {object} spec RocketSpec (with stack and fin phase from the importer; an analytic fallback otherwise)
 * @param {object} mat filament entry
 * @param {{pos:number[], vel:number[], q:number[], w:number[], mass:number, cgStation:number, seed:number, tMax?:number, trackDt?:number}} st
 *        pos model origin, vel origin velocity (world), q model to world xyzw, w angular rate in the model frame
 */
export function simulateBreakup(spec, mat, st) {
  const lay = buildLayout(spec, mat, { mass: st.mass, cgStation: st.cgStation, seed: st.seed });
  const { bodies, joints } = lay;
  const nb = bodies.length;
  const q0 = st.q.slice(); qnorm(q0);
  const R0 = new Array(9); rotOf(q0, R0);
  const wW0 = mv(R0, st.w[0], st.w[1], st.w[2]);
  const O = st.pos.slice();

  // state per static body
  const S = bodies.map((b) => {
    const rc = mv(R0, b.c[0], b.c[1], b.c[2]);
    const x = [O[0] + rc[0], O[1] + rc[1], O[2] + rc[2]];
    const v = [st.vel[0] + wW0[1] * rc[2] - wW0[2] * rc[1], st.vel[1] + wW0[2] * rc[0] - wW0[0] * rc[2], st.vel[2] + wW0[0] * rc[1] - wW0[1] * rc[0]];
    return { x, v, q: q0.slice(), wb: st.w.slice() };
  });

  // rewind the state to the instant of first ground contact (the flight grid overshoots by up to a step)
  const lowestOf = (o, q) => {
    const Rm = new Array(9); rotOf(q, Rm);
    let lo = Infinity;
    for (const b of bodies) {
      const rc = mv(Rm, b.c[0], b.c[1], b.c[2]);
      const sm = b.samples;
      for (let i = 0; i < sm.n; i++) {
        if (sm.cap[i] >= 0) continue;
        const p = mv(Rm, sm.px[i], sm.py[i], sm.pz[i]);
        const y = o[1] + rc[1] + p[1];
        if (y < lo) lo = y;
      }
    }
    return lo;
  };
  const rotStep = (q, wb, dt) => {
    const dq = qmul(q, [wb[0] * dt * 0.5, wb[1] * dt * 0.5, wb[2] * dt * 0.5, 0]);
    const o = [q[0] + dq[0], q[1] + dq[1], q[2] + dq[2], q[3] + dq[3]]; qnorm(o); return o;
  };
  let lo0 = lowestOf(O, q0), rewound = 0;
  if (lo0 < 0) {
    // bisect the time before the given state at which the lowest point crosses y = 0 (constant velocity, spin)
    let a = 0, b2 = 0.2;
    const at = (tau) => {
      const o = [O[0] - st.vel[0] * tau, O[1] - st.vel[1] * tau + 0.5 * G * tau * tau * 0, O[2] - st.vel[2] * tau];
      let q = q0.slice();
      const n = Math.max(1, Math.ceil(tau / 1e-3));
      for (let i = 0; i < n; i++) q = rotStep(q, st.w, -tau / n);
      return [o, q];
    };
    for (let i = 0; i < 40; i++) {
      const m = 0.5 * (a + b2), [o, q] = at(m);
      if (lowestOf(o, q) < 0) a = m; else b2 = m;
    }
    rewound = b2;
    const [o, q] = at(b2);
    // gravity during the rewound interval
    O[0] = o[0]; O[1] = o[1]; O[2] = o[2];
    const Rn = new Array(9); rotOf(q, Rn);
    const vO = [st.vel[0], st.vel[1] + G * b2 * 0, st.vel[2]];
    for (let i = 0; i < nb; i++) {
      const rc = mv(Rn, bodies[i].c[0], bodies[i].c[1], bodies[i].c[2]);
      const wW = mv(Rn, st.w[0], st.w[1], st.w[2]);
      S[i].x = [O[0] + rc[0], O[1] + rc[1], O[2] + rc[2]];
      S[i].v = [vO[0] + wW[1] * rc[2] - wW[2] * rc[1], vO[1] + wW[2] * rc[0] - wW[0] * rc[2], vO[2] + wW[0] * rc[1] - wW[1] * rc[0]];
      S[i].q = q.slice();
    }
  }

  // soil height grid
  // per surface sample memory of the soil it pushes on: deepest depth and the pressure there (hysteresis branch)
  for (const b of bodies) { b.samples.dPk = new Float64Array(b.samples.n); b.samples.pPk = new Float64Array(b.samples.n); }

  // dynamic bodies: singletons (flexible chain) or intact groups (rigid)
  let dyn = [];
  let rigid = false;
  // offs: centre of every member in the group frame (the true, possibly crushed, arrangement); null = the rest arrangement
  const mkDyn = (members, offs = null) => {
    const items = members.map((i, k) => ({ m: bodies[i].m, c: offs ? offs[k] : bodies[i].c, I: bodies[i].I }));
    const f = offs ? { ...finalizeItems(items), c: [0, 0, 0] } : finalizeItems(items);
    if (offs) { // shift to the mass centre of the arrangement
      const g = finalizeItems(items).c;
      for (const it of items) it.c = [it.c[0] - g[0], it.c[1] - g[1], it.c[2] - g[2]];
      offs = items.map((it) => it.c);
      Object.assign(f, finalizeItems(items), { c: [0, 0, 0] });
    }
    const memOffs = members.map((i, k) => (offs ? offs[k] : [bodies[i].c[0] - f.c[0], bodies[i].c[1] - f.c[1], bodies[i].c[2] - f.c[2]]));
    const n = members.reduce((s, i) => s + bodies[i].samples.n, 0);
    const d = {
      members, m: f.m, c: f.c, Ib: f.I, Ibi: inv3(f.I), n,
      px: new Float64Array(n), py: new Float64Array(n), pz: new Float64Array(n), nx: new Float64Array(n), ny: new Float64Array(n), nz: new Float64Array(n),
      area: new Float64Array(n), cap: new Int16Array(n), mem: [], x: [0, 0, 0], v: [0, 0, 0], q: [0, 0, 0, 1], wb: [0, 0, 0], R: new Array(9), F: [0, 0, 0], T: [0, 0, 0],
      rBound: 0, Atot: 0, Acon: 0, caps: [], off: memOffs, gn: [0, 0, 0, 0, 0, 0], gf: [0, 0, 0, 0, 0, 0], jf: [0, 0, 0, 0, 0, 0], cf: [0, 0, 0, 0, 0, 0], af: [0, 0, 0, 0, 0, 0],
    };
    let o = 0;
    for (const [mk, i] of members.entries()) {
      d.mem.push({ sm: bodies[i].samples, o });
      const sm = bodies[i].samples, off = memOffs[mk];
      for (let k = 0; k < sm.n; k++, o++) {
        d.px[o] = sm.px[k] + off[0]; d.py[o] = sm.py[k] + off[1]; d.pz[o] = sm.pz[k] + off[2];
        d.nx[o] = sm.nx[k]; d.ny[o] = sm.ny[k]; d.nz[o] = sm.nz[k]; d.area[o] = sm.area[k]; d.cap[o] = sm.cap[k];
        d.rBound = Math.max(d.rBound, Math.hypot(d.px[o], d.py[o], d.pz[o]));
        d.Atot += sm.area[k];
      }
      const cp = bodies[i].cap;
      const bc = bodies[i].c;
      d.caps.push({ a: [cp.a[0] - bc[0] + off[0], cp.a[1] - bc[1] + off[1], cp.a[2] - bc[2] + off[2]], b: [cp.b[0] - bc[0] + off[0], cp.b[1] - bc[1] + off[1], cp.b[2] - bc[2] + off[2]], r: cp.r });
    }
    d.Acon = 0.1 * d.Atot;
    return d;
  };
  const groupsNow = () => {
    const par = bodies.map((_, i) => i);
    const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
    for (const j of joints) if (!j.broken) par[find(j.a)] = find(j.b);
    const map = new Map();
    bodies.forEach((_, i) => { const r = find(i); if (!map.has(r)) map.set(r, []); map.get(r).push(i); });
    return [...map.values()];
  };
  const dynOf = new Int32Array(nb);
  const setDyn = (list) => {
    dyn = list;
    dyn.forEach((d, k) => d.members.forEach((i) => { dynOf[i] = k; }));
  };
  // flexible start
  setDyn(bodies.map((_, i) => { const d = mkDyn([i]); d.x = S[i].x.slice(); d.v = S[i].v.slice(); d.q = S[i].q.slice(); d.wb = S[i].wb.slice(); return d; }));

  // energies
  const E = { fracture: 0, soil: 0, friction: 0, damping: 0, frag: 0, structural: 0, Wn: 0, Wf: 0, Wj: 0, Wc: 0, Wa: 0, Urel: 0 };
  const keOf = (d) => 0.5 * d.m * (d.v[0] * d.v[0] + d.v[1] * d.v[1] + d.v[2] * d.v[2]) + 0.5 * (d.wb[0] * (d.Ib[0] * d.wb[0] + d.Ib[1] * d.wb[1] + d.Ib[2] * d.wb[2]) + d.wb[1] * (d.Ib[3] * d.wb[0] + d.Ib[4] * d.wb[1] + d.Ib[5] * d.wb[2]) + d.wb[2] * (d.Ib[6] * d.wb[0] + d.Ib[7] * d.wb[1] + d.Ib[8] * d.wb[2]));
  const peOf = (d) => d.m * G * d.x[1];
  const totalKE = () => dyn.reduce((s, d) => s + keOf(d), 0);
  const totalPE = () => dyn.reduce((s, d) => s + peOf(d), 0);
  const E0 = totalKE() + totalPE(), KE0 = totalKE();

  // contact and impact bookkeeping
  const ev = { stepF: 0, contactStart: null, peakForce: 0, peakDecel: 0, maxDepth: 0, depthAt: null, spray: [] };
  const firstContact = { t: null, pos: null, bodyIndex: -1 };
  const breaks = [];
  let grpId = new Int32Array(nb);
  const refreshGroups = () => { grpId = new Int32Array(nb); groupsNow().forEach((m, gi) => m.forEach((i) => { grpId[i] = gi; })); };
  const shards = [];
  const tmpCap = [0, 0, 0, 0, 0, 0];
  const dtFlexMax = (() => {
    let w2 = 0;
    for (const j of joints) {
      const ba = bodies[j.a], bb = bodies[j.b];
      const ia = 1 / ba.m + 1 / bb.m;
      const arm2 = (j.rA[0] ** 2 + j.rA[1] ** 2 + j.rA[2] ** 2) / Math.max(Math.min(ba.I[0], ba.I[4], ba.I[8]), 1e-12) + (j.rB[0] ** 2 + j.rB[1] ** 2 + j.rB[2] ** 2) / Math.max(Math.min(bb.I[0], bb.I[4], bb.I[8]), 1e-12);
      w2 = Math.max(w2, j.k[0] * ia, j.k[1] * (ia + arm2), j.k[3] * (1 / Math.max(Math.min(ba.I[0], ba.I[4], ba.I[8]), 1e-12) + 1 / Math.max(Math.min(bb.I[0], bb.I[4], bb.I[8]), 1e-12)));
    }
    return 0.15 / Math.sqrt(Math.max(w2, 1));
  })();

  const rec = { dt: st.trackDt || 1e-3, t: [], data: [] };
  const record = (t) => {
    const row = new Float32Array(nb * 7);
    for (let i = 0; i < nb; i++) {
      const d = dyn[dynOf[i]], b = bodies[i];
      let x, q = d.q;
      if (d.members.length === 1) x = d.x; else {
        const off = mv(d.R, ...d.off[d.members.indexOf(i)]);
        x = [d.x[0] + off[0], d.x[1] + off[1], d.x[2] + off[2]];
      }
      row.set([x[0], x[1], x[2], q[0], q[1], q[2], q[3]], i * 7);
    }
    rec.t.push(t); rec.data.push(row);
  };

  const rigidify = (t) => {
    const groups = groupsNow();
    // every dynamic body's current state -> group state (momentum conserving)
    const ke0 = totalKE();
    let uj = 0;
    for (const j of joints) { uj += j.U; E.Urel += j.U; j.U = 0; }
    const nd = groups.map((members) => {
      let M = 0;
      const p = [0, 0, 0], com = [0, 0, 0];
      for (const i of members) { const e = dyn[dynOf[i]]; M += bodies[i].m; for (let k = 0; k < 3; k++) { p[k] += bodies[i].m * e.v[k]; com[k] += bodies[i].m * e.x[k]; } }
      com[0] /= M; com[1] /= M; com[2] /= M;
      // the group takes the heaviest member's attitude; every member keeps its true place relative to the mass centre
      let big = members[0];
      for (const i of members) if (bodies[i].m > bodies[big].m) big = i;
      const qg = dyn[dynOf[big]].q.slice(), Rg = new Array(9);
      rotOf(qg, Rg);
      const offs = members.map((i) => { const e = dyn[dynOf[i]]; return mtv(Rg, e.x[0] - com[0], e.x[1] - com[1], e.x[2] - com[2]); });
      const d = mkDyn(members, offs);
      d.q = qg; d.R = Rg; d.x = com;
      d.v = [p[0] / M, p[1] / M, p[2] / M];
      // angular momentum about the mass centre, world frame
      const L = [0, 0, 0];
      for (const i of members) {
        const e = dyn[dynOf[i]], Rm = e.R;
        const Iw = mv(Rm, ...mv(e.Ib, e.wb[0], e.wb[1], e.wb[2]));
        const r = [e.x[0] - com[0], e.x[1] - com[1], e.x[2] - com[2]];
        L[0] += Iw[0] + bodies[i].m * (r[1] * e.v[2] - r[2] * e.v[1]);
        L[1] += Iw[1] + bodies[i].m * (r[2] * e.v[0] - r[0] * e.v[2]);
        L[2] += Iw[2] + bodies[i].m * (r[0] * e.v[1] - r[1] * e.v[0]);
      }
      const Lb = mtv(d.R, L[0], L[1], L[2]);
      d.wb = mv(d.Ibi, Lb[0], Lb[1], Lb[2]);
      return d;
    });
    for (const d of nd) rotOf(d.q, d.R);
    // update the old dyn array before swapping so recordings in between stay valid
    setDyn(nd);
    const ke1 = totalKE();
    E.structural += uj + (ke0 - ke1);
    rigid = true;
  };
  const flexify = () => {
    const nl = [];
    for (const d of dyn) {
      for (const i of d.members) {
        const e = mkDyn([i]);
        const off = mv(d.R, ...d.off[d.members.indexOf(i)]);
        const wW = mv(d.R, d.wb[0], d.wb[1], d.wb[2]);
        e.x = [d.x[0] + off[0], d.x[1] + off[1], d.x[2] + off[2]];
        e.v = [d.v[0] + wW[1] * off[2] - wW[2] * off[1], d.v[1] + wW[2] * off[0] - wW[0] * off[2], d.v[2] + wW[0] * off[1] - wW[1] * off[0]];
        e.q = d.q.slice(); e.wb = d.wb.slice(); rotOf(e.q, e.R);
        nl[i] = e;
      }
    }
    setDyn(nl);
    refreshGroups();
    rigid = false;
  };

  // ------------------------------------------------------------------ joint forces
  const wA = [0, 0, 0], wB = [0, 0, 0];
  function jointStep(j, t, dt) {
    if (j.broken) return;
    const A = dyn[j.a], B = dyn[j.b];
    const RA = A.R, RB = B.R;
    const aA = mv(RA, j.rA[0], j.rA[1], j.rA[2]), aB = mv(RB, j.rB[0], j.rB[1], j.rB[2]);
    const pA = [A.x[0] + aA[0], A.x[1] + aA[1], A.x[2] + aA[2]], pB = [B.x[0] + aB[0], B.x[1] + aB[1], B.x[2] + aB[2]];
    const wAw = mv(RA, A.wb[0], A.wb[1], A.wb[2]), wBw = mv(RB, B.wb[0], B.wb[1], B.wb[2]);
    const vA = [A.v[0] + wAw[1] * aA[2] - wAw[2] * aA[1], A.v[1] + wAw[2] * aA[0] - wAw[0] * aA[2], A.v[2] + wAw[0] * aA[1] - wAw[1] * aA[0]];
    const vB = [B.v[0] + wBw[1] * aB[2] - wBw[2] * aB[1], B.v[1] + wBw[2] * aB[0] - wBw[0] * aB[2], B.v[2] + wBw[0] * aB[1] - wBw[1] * aB[0]];
    const d = [pB[0] - pA[0], pB[1] - pA[1], pB[2] - pA[2]], vr = [vB[0] - vA[0], vB[1] - vA[1], vB[2] - vA[2]];
    // joint axes in the world, through body A
    const ax = [mv(RA, j.e[0], j.e[1], j.e[2]), mv(RA, j.e[3], j.e[4], j.e[5]), mv(RA, j.e[6], j.e[7], j.e[8])];
    const dk = ax.map((a) => a[0] * d[0] + a[1] * d[1] + a[2] * d[2]), vk = ax.map((a) => a[0] * vr[0] + a[1] * vr[1] + a[2] * vr[2]);
    // relative rotation vector in A's frame (model aligned)
    const qa = A.q, qb = B.q;
    const qr = qmul([-qa[0], -qa[1], -qa[2], qa[3]], qb);
    const sg = qr[3] < 0 ? -1 : 1;
    const th = [2 * sg * qr[0], 2 * sg * qr[1], 2 * sg * qr[2]];
    const thk = [j.e[0] * th[0] + j.e[1] * th[1] + j.e[2] * th[2], j.e[3] * th[0] + j.e[4] * th[1] + j.e[5] * th[2], j.e[6] * th[0] + j.e[7] * th[1] + j.e[8] * th[2]];
    const wrelW = [wBw[0] - wAw[0], wBw[1] - wAw[1], wBw[2] - wAw[2]];
    const wrk = ax.map((a) => a[0] * wrelW[0] + a[1] * wrelW[1] + a[2] * wrelW[2]);
    const k = j.k, cp = j.cap;
    // raw elastic loads (s = 1)
    const N = k[0] * (dk[0] - j.pl), V2 = k[1] * dk[1], V3 = k[2] * dk[2], M2 = k[3] * thk[1], M3 = k[4] * thk[2], T = k[5] * thk[0];
    const M = Math.hypot(M2 / cp.M2c, M3 / cp.M3c); // bending utilisation
    const rT = Math.max(N, 0) / cp.Nt + M + (Math.hypot(V2 / cp.Vc, V3 / cp.V3c)) ** 2 + (T / cp.Tc) ** 2;
    const rC = Math.max(-N, 0) / cp.Nc + (cp.Mcc ? Math.hypot(M2, M3) / cp.Mcc : 0);
    const ratio = j.type === 'fin' ? Math.max(rT, rC) : Math.max(rT, 0); // a buckled fin snaps at the root
    if (ratio > j.ratioMax) j.ratioMax = ratio;
    j.ratioNow = ratio;
    if (!j.onset && ratio >= 1) {
      j.onset = true; j.tOnset = t;
      const parts = { tension: Math.max(N, 0) / cp.Nt, buckling: j.type === 'fin' ? rC : 0, bending: M, shear: Math.hypot(V2 / cp.Vc, V3 / cp.V3c) ** 2, torsion: (T / cp.Tc) ** 2 };
      j.mode = Object.keys(parts).reduce((a, b) => (parts[a] >= parts[b] ? a : b));
      j.u0 = Math.hypot(...dk) + j.rj * Math.hypot(...thk);
      j.umax = j.u0;
    }
    if (j.onset) {
      const u = Math.hypot(...dk) + j.rj * Math.hypot(...thk);
      if (u > j.umax) j.umax = u;
      j.s = Math.max(0, 1 - (j.umax - j.u0) / j.Delta);
      if (j.s <= 0) {
        j.s = 0; j.broken = true; j.tBreak = t;
        breaks.push({ joint: j, t, pos: [(pA[0] + pB[0]) / 2, (pA[1] + pB[1]) / 2, (pA[2] + pB[2]) / 2], v: [(vA[0] + vB[0]) / 2, (vA[1] + vB[1]) / 2, (vA[2] + vB[2]) / 2], axisN: ax });
        // release: the stored elastic energy is gone with the force; book the final dissipation
        return;
      }
    }
    const s = j.s;
    // plateau: axial crush
    let Nf = N;
    let crush = false;
    if (N < 0 && rC >= 1 && j.type !== 'fin') {
      crush = true;
      const lim = cp.Nc * Math.max(0.15, 1 - (cp.Mcc ? Math.hypot(M2, M3) / cp.Mcc : 0));
      if (-N > lim && j.pl > -j.lenE * 0.55) {
        // plastic crush: the force holds at the crush limit and the shortening stays after the load goes
        j.pl = Math.max(-j.lenE * 0.55, dk[0] + lim / k[0]);
        Nf = Math.max(-lim, k[0] * (dk[0] - j.pl));
        j.stroke = -j.pl;
      }
    }
    const Fk = [s * Nf, s * V2, s * V3];
    const Mk = [s * T, s * M2, s * M3];
    // stored energy (secant for softening, elastic part for the plateau)
    let U = 0;
    if (s > 1e-9) {
      U = 0.5 * (Fk[0] * Fk[0] / (crush ? k[0] : s * k[0]) + Fk[1] * Fk[1] / (s * k[1]) + Fk[2] * Fk[2] / (s * k[2]) + Mk[0] * Mk[0] / (s * k[5]) + Mk[1] * Mk[1] / (s * k[3]) + Mk[2] * Mk[2] / (s * k[4]));
    }
    // damping
    const meff = (A.m * B.m) / (A.m + B.m);
    const z = FIT.zeta;
    const cN = 2 * z * Math.sqrt(k[0] * meff), cS = 2 * z * Math.sqrt(k[1] * meff);
    const Ie = Math.max(Math.min(A.Ib[0], A.Ib[4], A.Ib[8]) * Math.min(B.Ib[0], B.Ib[4], B.Ib[8]) / (Math.min(A.Ib[0], A.Ib[4], A.Ib[8]) + Math.min(B.Ib[0], B.Ib[4], B.Ib[8])), 1e-12);
    const cB = 2 * z * Math.sqrt(Math.max(k[3], k[4]) * Ie);
    // structural damping only rings down vibration: it is bounded to a tenth of the joint capacity so it cannot act as a brake on a crash
    const lim1 = (c, m) => Math.max(-m, Math.min(m, c));
    const dmpF = [lim1(cN * vk[0], 0.1 * cp.Nt), lim1(cS * vk[1], 0.1 * cp.Vc), lim1(cS * vk[2], 0.1 * cp.V3c)];
    const dmpM = [lim1(cB * wrk[0] * 0.3, 0.1 * cp.Tc), lim1(cB * wrk[1], 0.1 * cp.M2c), lim1(cB * wrk[2], 0.1 * cp.M3c)];
    // force on B (world): -(F + damp) along axes; on A the opposite
    const F = [0, 0, 0], Mw = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const f = -(Fk[c] + dmpF[c]), m = -(Mk[c] + dmpM[c]);
      F[0] += f * ax[c][0]; F[1] += f * ax[c][1]; F[2] += f * ax[c][2];
      Mw[0] += m * ax[c][0]; Mw[1] += m * ax[c][1]; Mw[2] += m * ax[c][2];
    }
    const jb = B.jf, ja = A.jf;
    jb[0] += F[0]; jb[1] += F[1]; jb[2] += F[2]; ja[0] -= F[0]; ja[1] -= F[1]; ja[2] -= F[2];
    jb[3] += Mw[0] + aB[1] * F[2] - aB[2] * F[1]; jb[4] += Mw[1] + aB[2] * F[0] - aB[0] * F[2]; jb[5] += Mw[2] + aB[0] * F[1] - aB[1] * F[0];
    ja[3] += -Mw[0] - (aA[1] * F[2] - aA[2] * F[1]); ja[4] += -Mw[1] - (aA[2] * F[0] - aA[0] * F[2]); ja[5] += -Mw[2] - (aA[0] * F[1] - aA[1] * F[0]);
    B.F[0] += F[0]; B.F[1] += F[1]; B.F[2] += F[2];
    A.F[0] -= F[0]; A.F[1] -= F[1]; A.F[2] -= F[2];
    // torque: moment pair plus the force at the anchor offset
    B.T[0] += Mw[0] + aB[1] * F[2] - aB[2] * F[1]; B.T[1] += Mw[1] + aB[2] * F[0] - aB[0] * F[2]; B.T[2] += Mw[2] + aB[0] * F[1] - aB[1] * F[0];
    A.T[0] += -Mw[0] - (aA[1] * F[2] - aA[2] * F[1]); A.T[1] += -Mw[1] - (aA[2] * F[0] - aA[0] * F[2]); A.T[2] += -Mw[2] - (aA[0] * F[1] - aA[1] * F[0]);
    // energy: elastic power into the joint (tension times extension rate ...), dissipated = work - change of stored
    const P = Fk[0] * vk[0] + Fk[1] * vk[1] + Fk[2] * vk[2] + Mk[0] * wrk[0] + Mk[1] * wrk[1] + Mk[2] * wrk[2];
    j.diss += P * dt - (U - j.U);
    j.U = U;
    void P; E.damping += (dmpF[0] * vk[0] + dmpF[1] * vk[1] + dmpF[2] * vk[2] + dmpM[0] * wrk[0] + dmpM[1] * wrk[1] + dmpM[2] * wrk[2]) * dt;
  }

  // ------------------------------------------------------------------ ground
  function groundStep(d, dt, t) {
    if (d.x[1] - d.rBound > 0.003) { d.Acon *= 0.9; return; }
    const R = d.R;
    const wW = mv(R, d.wb[0], d.wb[1], d.wb[2]);
    let Acon = 0, fz = 0;
    const cap = joints;
    let Fx = 0, Fy = 0, Fz = 0, Tx = 0, Ty = 0, Tz = 0, Wn = 0, Wf = 0;
    for (let i = 0; i < d.n; i++) {
      const ci = d.cap[i];
      if (ci >= 0 && !cap[ci].broken) continue;
      const rx = R[0] * d.px[i] + R[1] * d.py[i] + R[2] * d.pz[i];
      const ry = R[3] * d.px[i] + R[4] * d.py[i] + R[5] * d.pz[i];
      const yw = d.x[1] + ry;
      if (yw >= 0) continue;
      const rz = R[6] * d.px[i] + R[7] * d.py[i] + R[8] * d.pz[i];
      const nx = R[0] * d.nx[i] + R[1] * d.ny[i] + R[2] * d.nz[i], ny = R[3] * d.nx[i] + R[4] * d.ny[i] + R[5] * d.nz[i], nz = R[6] * d.nx[i] + R[7] * d.ny[i] + R[8] * d.nz[i];
      const vx = d.v[0] + wW[1] * rz - wW[2] * ry, vy = d.v[1] + wW[2] * rx - wW[0] * rz, vz = d.v[2] + wW[0] * ry - wW[1] * rx;
      const depth = -yw;
      const vin = vx * nx + vy * ny + vz * nz; // speed into the soil (the outward normal points into it)
      let mi = 0;
      while (mi + 1 < d.mem.length && d.mem[mi + 1].o <= i) mi++;
      const sm = d.mem[mi].sm, si = i - d.mem[mi].o;
      let p;
      const dPk = sm.dPk[si], pPk = sm.pPk[si];
      if (depth >= dPk && vin > 0) {
        p = Math.min(SOIL.coneIndex, pPk + K_LOAD * (depth - dPk));
        sm.dPk[si] = depth; sm.pPk[si] = p;
      } else p = depth >= dPk ? pPk : Math.max(0, pPk - K_UNLOAD * (dPk - depth));
      let pt = p + (vin > 0 ? SOIL.viscous * vin + SOIL.poncelet * SOIL.density * vin * vin : 0);
      if (pt <= 0) continue;
      const a = d.area[i], Fn = pt * a;
      const fx = -Fn * nx, fy = -Fn * ny, fz2 = -Fn * nz;
      // friction on the tangential speed
      const vdn = vx * nx + vy * ny + vz * nz;
      const tx = vx - vdn * nx, ty = vy - vdn * ny, tz = vz - vdn * nz, tv = Math.hypot(tx, ty, tz);
      let gx = 0, gy = 0, gz = 0;
      if (tv > 1e-9) {
        const mag = (SOIL.friction * Fn * Math.tanh(tv / SOIL.slipSpeed)) / tv;
        gx = -mag * tx; gy = -mag * ty; gz = -mag * tz;
      }
      const FXt = fx + gx, FYt = fy + gy, FZt = fz2 + gz;
      Fx += FXt; Fy += FYt; Fz += FZt;
      Tx += ry * FZt - rz * FYt; Ty += rz * FXt - rx * FZt; Tz += rx * FYt - ry * FXt;
      const gn = d.gn, gf = d.gf;
      gn[0] += fx; gn[1] += fy; gn[2] += fz2; gn[3] += ry * fz2 - rz * fy; gn[4] += rz * fx - rx * fz2; gn[5] += rx * fy - ry * fx;
      gf[0] += gx; gf[1] += gy; gf[2] += gz; gf[3] += ry * gz - rz * gy; gf[4] += rz * gx - rx * gz; gf[5] += rx * gy - ry * gx;
      Acon += a;
      fz += Fn;
      if (firstContact.t === null) { firstContact.t = t; firstContact.pos = [d.x[0] + rx, 0, d.x[2] + rz]; }
      const depthTot = -yw;
      if (depthTot > ev.maxDepth) { ev.maxDepth = depthTot; ev.depthAt = t; }
    }
    if (fz > 0) {
      // rolling resistance: the turf rises ahead of a rolling body; torque opposes the horizontal part of the spin
      const wh = Math.hypot(wW[0], wW[2]);
      if (wh > 1e-9) {
        const tq = SOIL.rolling * fz * lay.R * Math.tanh(wh / 0.3), k = tq / wh;
        const rx2 = -k * wW[0], rz2 = -k * wW[2];
        Tx += rx2; Tz += rz2;
        d.gf[3] += rx2; d.gf[5] += rz2;
      }
    }
    d.F[0] += Fx; d.F[1] += Fy; d.F[2] += Fz; d.T[0] += Tx; d.T[1] += Ty; d.T[2] += Tz;
    d.Acon = Math.max(Acon, d.Acon * 0.5);
    ev.stepF += fz;
  }

  // ------------------------------------------------------------------ fragment contact (capsules)
  // fragments that were joined are ignored for a short time after the break: they leave each other's contact zone
  // along the crack, and the crushed overlap of the model must not turn into an impulse
  const pairQuiet = (A, B, tNow) => {
    for (const j of joints) {
      if (!j.broken || tNow - j.tBreak > 0.02) continue;
      if ((A.members.includes(j.a) && B.members.includes(j.b)) || (A.members.includes(j.b) && B.members.includes(j.a))) return true;
    }
    return false;
  };
  const pa = [0, 0, 0], pb = [0, 0, 0], qa4 = [0, 0, 0], qb4 = [0, 0, 0];
  function capsuleStep(dt, tNow) {
    for (let i = 0; i < dyn.length; i++) {
      const A = dyn[i];
      if (!A) continue;
      for (let j = i + 1; j < dyn.length; j++) {
        const B = dyn[j];
        if (!B) continue;
        if (!rigid && grpId[i] === grpId[j]) continue;
        if (pairQuiet(A, B, tNow)) continue;
        const dxs = A.x[0] - B.x[0], dys = A.x[1] - B.x[1], dzs = A.x[2] - B.x[2];
        const rr = A.rBound + B.rBound + 0.01;
        if (dxs * dxs + dys * dys + dzs * dzs > rr * rr) continue;
        for (const ca of A.caps) {
          const a0 = mv(A.R, ca.a[0], ca.a[1], ca.a[2]), a1 = mv(A.R, ca.b[0], ca.b[1], ca.b[2]);
          for (const cb of B.caps) {
            const b0 = mv(B.R, cb.a[0], cb.a[1], cb.a[2]), b1 = mv(B.R, cb.b[0], cb.b[1], cb.b[2]);
            pa[0] = A.x[0] + a0[0]; pa[1] = A.x[1] + a0[1]; pa[2] = A.x[2] + a0[2]; qa4[0] = A.x[0] + a1[0]; qa4[1] = A.x[1] + a1[1]; qa4[2] = A.x[2] + a1[2];
            pb[0] = B.x[0] + b0[0]; pb[1] = B.x[1] + b0[1]; pb[2] = B.x[2] + b0[2]; qb4[0] = B.x[0] + b1[0]; qb4[1] = B.x[1] + b1[1]; qb4[2] = B.x[2] + b1[2];
            segSegClosest(pa, qa4, pb, qb4, tmpCap);
            const nx = tmpCap[0] - tmpCap[3], ny = tmpCap[1] - tmpCap[4], nz = tmpCap[2] - tmpCap[5];
            const dist = Math.hypot(nx, ny, nz), pen = ca.r + cb.r - dist;
            if (pen <= 0 || dist < 1e-9) continue;
            if (pen > 0.5 * Math.min(ca.r, cb.r)) { /* freshly separated neighbours overlap by the crush; push out gently */ }
            const ux = nx / dist, uy = ny / dist, uz = nz / dist;
            const rA = [tmpCap[0] - A.x[0], tmpCap[1] - A.x[1], tmpCap[2] - A.x[2]], rB = [tmpCap[3] - B.x[0], tmpCap[4] - B.x[1], tmpCap[5] - B.x[2]];
            const wAw = mv(A.R, A.wb[0], A.wb[1], A.wb[2]), wBw = mv(B.R, B.wb[0], B.wb[1], B.wb[2]);
            const vA = [A.v[0] + wAw[1] * rA[2] - wAw[2] * rA[1], A.v[1] + wAw[2] * rA[0] - wAw[0] * rA[2], A.v[2] + wAw[0] * rA[1] - wAw[1] * rA[0]];
            const vB = [B.v[0] + wBw[1] * rB[2] - wBw[2] * rB[1], B.v[1] + wBw[2] * rB[0] - wBw[0] * rB[2], B.v[2] + wBw[0] * rB[1] - wBw[1] * rB[0]];
            const vn = (vA[0] - vB[0]) * ux + (vA[1] - vB[1]) * uy + (vA[2] - vB[2]) * uz;
            const meff = (A.m * B.m) / (A.m + B.m);
            const kc = FIT.capsuleK, cc = 2 * 0.4 * Math.sqrt(kc * meff);
            const f = Math.max(0, kc * Math.min(pen, 0.5 * Math.min(ca.r, cb.r)) - cc * vn);
            const fx = f * ux, fy = f * uy, fz = f * uz;
            A.F[0] += fx; A.F[1] += fy; A.F[2] += fz; B.F[0] -= fx; B.F[1] -= fy; B.F[2] -= fz;
            A.cf[0] += fx; A.cf[1] += fy; A.cf[2] += fz; B.cf[0] -= fx; B.cf[1] -= fy; B.cf[2] -= fz;
            A.cf[3] += rA[1] * fz - rA[2] * fy; A.cf[4] += rA[2] * fx - rA[0] * fz; A.cf[5] += rA[0] * fy - rA[1] * fx;
            B.cf[3] -= rB[1] * fz - rB[2] * fy; B.cf[4] -= rB[2] * fx - rB[0] * fz; B.cf[5] -= rB[0] * fy - rB[1] * fx;
            A.T[0] += rA[1] * fz - rA[2] * fy; A.T[1] += rA[2] * fx - rA[0] * fz; A.T[2] += rA[0] * fy - rA[1] * fx;
            B.T[0] -= rB[1] * fz - rB[2] * fy; B.T[1] -= rB[2] * fx - rB[0] * fz; B.T[2] -= rB[0] * fy - rB[1] * fx;
          }
        }
      }
    }
  }

  // ------------------------------------------------------------------ integration
  function integrate(d, dt) {
    const v0x = d.v[0], v0y = d.v[1], v0z = d.v[2];
    const w0 = mv(d.R, d.wb[0], d.wb[1], d.wb[2]);
    d.F[1] -= d.m * G;
    // air drag on a tumbling bluff body: F = 0.5 rho Cd A |v| v, Cd 1.0 to 1.2 for a cylinder in cross flow (Hoerner, Fluid-Dynamic
    // Drag, 1965, ch. 3 fig. 21; https://archive.org/details/FluidDynamicDragHoerner), rho 1.225 kg/m3 (ISA sea level,
    // https://www.grc.nasa.gov/www/k-12/airplane/atmosmet.html), A taken as a quarter of the bounding-circle area
    {
      const sp = Math.hypot(d.v[0], d.v[1], d.v[2]);
      const k = 0.5 * 1.225 * 1.1 * (0.25 * Math.PI * d.rBound * d.rBound) * sp;
      d.F[0] -= k * d.v[0]; d.F[1] -= k * d.v[1]; d.F[2] -= k * d.v[2];
      d.af[0] = -k * d.v[0]; d.af[1] = -k * d.v[1]; d.af[2] = -k * d.v[2];
    }
    const im = 1 / d.m;
    d.v[0] += d.F[0] * im * dt; d.v[1] += d.F[1] * im * dt; d.v[2] += d.F[2] * im * dt;
    const tb = mtv(d.R, d.T[0], d.T[1], d.T[2]);
    const Iw = mv(d.Ib, d.wb[0], d.wb[1], d.wb[2]);
    const gy = [d.wb[1] * Iw[2] - d.wb[2] * Iw[1], d.wb[2] * Iw[0] - d.wb[0] * Iw[2], d.wb[0] * Iw[1] - d.wb[1] * Iw[0]];
    const al = mv(d.Ibi, tb[0] - gy[0], tb[1] - gy[1], tb[2] - gy[2]);
    d.wb[0] += al[0] * dt; d.wb[1] += al[1] * dt; d.wb[2] += al[2] * dt;
    d.x[0] += d.v[0] * dt; d.x[1] += d.v[1] * dt; d.x[2] += d.v[2] * dt;
    d.q = rotStep(d.q, d.wb, dt);
    rotOf(d.q, d.R);
    // work of each force family over this step, taken with the new velocity (the position update uses it)
    const w1 = mv(d.R, d.wb[0], d.wb[1], d.wb[2]);
    const mx = 0.5 * (v0x + d.v[0]), my = 0.5 * (v0y + d.v[1]), mz = 0.5 * (v0z + d.v[2]);
    const wx = 0.5 * (w0[0] + w1[0]), wy = 0.5 * (w0[1] + w1[1]), wz = 0.5 * (w0[2] + w1[2]);
    const wk = (g) => (g[0] * mx + g[1] * my + g[2] * mz + g[3] * wx + g[4] * wy + g[5] * wz) * dt;
    E.Wn += wk(d.gn); E.Wf += wk(d.gf); E.Wj += wk(d.jf); E.Wc += wk(d.cf); E.Wa += wk(d.af);
    d.gn.fill(0); d.gf.fill(0); d.jf.fill(0); d.cf.fill(0); d.af.fill(0);
    d.F[0] = d.F[1] = d.F[2] = 0; d.T[0] = d.T[1] = d.T[2] = 0;
  }

  const lowestWorld = (d) => {
    let lo = Infinity;
    for (let i = 0; i < d.n; i++) {
      const ci = d.cap[i];
      if (ci >= 0 && !joints[ci].broken) continue;
      const y = d.x[1] + d.R[3] * d.px[i] + d.R[4] * d.py[i] + d.R[5] * d.pz[i];
      if (y < lo) lo = y;
    }
    return lo;
  };

  // ------------------------------------------------------------------ main loop
  for (const d of dyn) rotOf(d.q, d.R);
  const rng2 = new Rng((st.seed ^ 0x9e3779b1) >>> 0);
  let t = 0, nextRec = 0;
  const tMax = st.tMax || 14;
  let calm = 0, lastFracture = -1, atRest = false, stepsFlex = 0, stepsRigid = 0;
  let steps = 0;
  const kePrev = { v: 0 };
  while (t < tMax && !atRest && steps < 4e6) {
    steps++;
    // time step
    let dt;
    if (!rigid) {
      let dm = dtFlexMax;
      for (const d of dyn) dm = Math.min(dm, 0.3 / Math.sqrt((K_UNLOAD * Math.max(d.Acon, 0.02 * d.Atot)) / d.m));
      dt = Math.max(dm, 5e-7);
    } else {
      let dm = 1e-3;
      for (const d of dyn) {
        const lo = d.x[1] - d.rBound;
        const sp = Math.hypot(d.v[0], d.v[1], d.v[2]) + Math.hypot(...d.wb) * d.rBound + 0.5;
        if (lo > 0.05) dm = Math.min(dm, Math.max(5e-5, 0.4 * lo / sp));
        else dm = Math.min(dm, 0.3 / Math.sqrt((K_UNLOAD * Math.max(d.Acon, 0.05 * d.Atot)) / d.m));
      }
      dt = Math.max(dm, 5e-7);
    }
    if (!rigid) stepsFlex++; else stepsRigid++;
    // forces
    if (!rigid) for (const j of joints) jointStep(j, t, dt);
    ev.stepF = 0;
    for (const d of dyn) groundStep(d, dt, t);
    if (ev.stepF > ev.peakForce) ev.peakForce = ev.stepF;
    if (dyn.length > 1) capsuleStep(dt, t);
    // work of external forces for the energy book is taken from the same forces: use the pre-step KE change instead
    const ke0 = totalKE(), pe0 = totalPE();
    for (const d of dyn) integrate(d, dt);
    void ke0; void pe0;
    t += dt;
    // fractures: spawn shards, regroup
    if (breaks.length) {
      for (const b of breaks.splice(0)) {
        lastFracture = t;
        refreshGroups();
        spawnShards(b);
        // the joint's remaining stored energy is released: its dissipation is final
        b.joint.U = 0;
      }
    }
    if (t >= nextRec) { record(t); nextRec += rec.dt; }
    // mode switching
    if ((steps & 7) === 0) {
      if (!rigid) {
        let quiet = t - lastFracture > 4e-3 && t > 1e-3;
        if (quiet) for (const j of joints) if (!j.broken && (j.s < 0.999 || j.ratioNow > 0.5)) { quiet = false; break; }
        if (quiet) for (const d of dyn) { if (lowestWorld(d) < 0.004) { quiet = false; break; } }
        if (quiet && firstContact.t !== null && t - firstContact.t > 2e-3) {
          // airborne after the bounce, all joints calm: merge into rigid fragments
          rigidify(t);
        }
        if (!rigid && t - (firstContact.t ?? t) > 0.08) {
          // the contact is over for practical purposes: whatever is still joined is one rigid piece from here
          rigidify(t);
        }
      }
      // rest
      if (rigid) {
        let still = true;
        for (const d of dyn) if (Math.hypot(d.v[0], d.v[1], d.v[2]) > 0.05 || Math.hypot(...d.wb) > 1.0) { still = false; break; }
        calm = still ? calm + dt : 0;
        if (calm > 0.15) atRest = true;
      }
    }
  }
  if (!rigid) rigidify(t);
  // final accounting
  const KEf = totalKE(), PEf = totalPE();
  let Usoil = 0;
  for (const d of dyn) {
    const R = d.R;
    for (let i = 0; i < d.n; i++) {
      const ci = d.cap[i];
      if (ci >= 0 && !joints[ci].broken) continue;
      const rx = R[0] * d.px[i] + R[1] * d.py[i] + R[2] * d.pz[i], ry = R[3] * d.px[i] + R[4] * d.py[i] + R[5] * d.pz[i], rz = R[6] * d.px[i] + R[7] * d.py[i] + R[8] * d.pz[i];
      const yw = d.x[1] + ry;
      if (yw >= 0) continue;
      let mi = 0;
      while (mi + 1 < d.mem.length && d.mem[mi + 1].o <= i) mi++;
      const sm = d.mem[mi].sm, si = i - d.mem[mi].o;
      const dd = -yw, p = dd >= sm.dPk[si] ? sm.pPk[si] : Math.max(0, sm.pPk[si] - K_UNLOAD * (sm.dPk[si] - dd));
      Usoil += (p * p / (2 * K_UNLOAD)) * d.area[i];
    }
  }
  // joint work: everything the joints took from the bodies is stored (still elastic), released at the merge, or dissipated
  let Ujoint = 0;
  for (const j of joints) Ujoint += j.U;
  const jointDissipated = -E.Wj - Ujoint - E.Urel;
  const frac = Math.max(0, jointDissipated - E.damping);
  E.fracture = frac;
  // energy bucket derivation from work: soil = -(normal work) - stored; friction = -(friction work)
  const soil = -E.Wn - Usoil, friction = -E.Wf, frag = -E.Wc, air = -E.Wa;
  const Ef = KEf + PEf + Usoil;
  const booked = frac + soil + friction + E.damping + frag + air + E.structural;
  const energy = {
    E0, KE0, fracture: frac, soil, friction, damping: E.damping, fragmentContact: frag, air, structural: E.structural, KEfinal: KEf, PEfinal: PEf, soilElastic: Usoil,
    residual: E0 - (booked + KEf + PEf), closure: Math.abs(E0 - (booked + KEf + PEf)) / Math.max(E0, 1e-9),
  };

  // shards and result
  function spawnShards(b) {
    const j = b.joint;
    const nS = j.type === 'fin' ? 4 + Math.floor(rng2.uniform() * 5) : 2 + Math.floor(rng2.uniform() * 4);
    for (let i = 0; i < nS; i++) {
      const size = lay.lh * (2 + rng2.uniform() * 13); // 0.4 to 3 mm at 0.2 mm layers
      const m = mat.density * 0.45 * size * size * size;
      const ang = rng2.uniform() * Math.PI * 2, rr = j.type === 'fin' ? rng2.uniform() * 0.01 : j.r * 0.95;
      const e1 = b.axisN[1], e2 = b.axisN[2];
      const off = [e1[0] * Math.cos(ang) * rr + e2[0] * Math.sin(ang) * rr, e1[1] * Math.cos(ang) * rr + e2[1] * Math.sin(ang) * rr, e1[2] * Math.cos(ang) * rr + e2[2] * Math.sin(ang) * rr];
      const sp = 0.5 + rng2.uniform() * 3.5, dirA = rng2.uniform() * Math.PI * 2, dirE = (rng2.uniform() - 0.3) * 1.2;
      shards.push({
        t: b.t, m, size, joint: joints.indexOf(j), pos: [b.pos[0] + off[0], b.pos[1] + off[1], b.pos[2] + off[2]],
        vel: [b.v[0] + sp * Math.cos(dirA) * Math.cos(dirE), b.v[1] + sp * Math.sin(dirE), b.v[2] + sp * Math.sin(dirA) * Math.cos(dirE)],
        spin: [(rng2.uniform() - 0.5) * 60, (rng2.uniform() - 0.5) * 60, (rng2.uniform() - 0.5) * 60],
      });
      // the shard mass comes out of the parent bodies
      const share = m / 2;
      for (const bi of [j.a, j.b]) { bodies[bi].m -= share; const dd = dyn[dynOf[bi]]; if (dd && !rigid) dd.m -= share; }
    }
  }
  return finalize();

  function finalize() {
    const groupsEnd = groupsNow();
    const finalPoses = bodies.map((_, i) => {
      const d = dyn[dynOf[i]];
      const off = mv(d.R, ...d.off[d.members.indexOf(i)]);
      return { x: [d.x[0] + off[0], d.x[1] + off[1], d.x[2] + off[2]], q: d.q.slice() };
    });
    // the track ends at rest
    record(t);
    const n = rec.t.length;
    const track = new Float32Array(n * nb * 7);
    rec.data.forEach((r, i) => track.set(r, i * nb * 7));
    // shards on the ground
    const shardTracks = simulateShards(shards, st.seed, rec.dt, t);
    const impact = describeImpact(lay, st, S, q0, O, firstContact);
    const broken = joints.filter((j) => j.broken);
    // lowest and highest point of every fragment at rest for the checks
    const frags = groupsEnd.map((members) => {
      const d = dyn[dynOf[members[0]]];
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < d.n; i++) { const y = d.x[1] + d.R[3] * d.px[i] + d.R[4] * d.py[i] + d.R[5] * d.pz[i]; if (y < lo) lo = y; if (y > hi) hi = y; }
      return { members, mass: d.m, com: d.x.slice(), lowest: lo, highest: hi, speed: Math.hypot(d.v[0], d.v[1], d.v[2]), spin: Math.hypot(d.wb[0], d.wb[1], d.wb[2]) };
    });
    return {
      seed: st.seed, tEnd: t, atRest, steps, stepsFlex, stepsRigid, rewound,
      bodies: bodies.map((b, i) => ({ kind: b.kind, part: b.part, partId: b.partId, role: b.role, y0: b.y0, y1: b.y1, mass: b.m, com: b.c, finIndex: b.finIndex ?? -1, phi: b.phi, hs: b.hs, rb: b.rb, t: b.t })),
      joints: joints.map((j, i) => ({ id: i, type: j.type, a: j.a, b: j.b, y: j.y, layer: j.layer, w: j.w, broken: j.broken, tBreak: j.tBreak, tOnset: j.tOnset, mode: j.mode, partId: j.partId, anchor: j.anchor, ratioMax: j.ratioMax, finIndex: j.finIndex ?? -1, fracture: j.fracE, boundary: !!j.boundary, stroke: j.stroke })),
      fins: lay.fins.map((f) => ({ ...f, snapped: joints[f.joint].broken, tBreak: joints[f.joint].tBreak })),
      layers: lay.layers,
      fragments: frags, fragmentCount: frags.length, brokenCount: broken.length,
      track: { dt: rec.dt, n, nb, data: track },
      shards: shards.map((s, i) => ({ ...s, track: shardTracks[i] })),
      finalPoses, energy, impact,
      soil: { peakForce: ev.peakForce, maxDepth: ev.maxDepth, firstContactT: firstContact.t, contactPoint: firstContact.pos },
      layout: { lh: lay.lh, L: lay.L, R: lay.R, wall: lay.wall, lumpMass: lay.lumpMass, lumpY: lay.lumpY },
    };
  }
}

// ------------------------------------------------------------------------------------------ impact description

function describeImpact(lay, st, S, q0, O, fc) {
  const R = new Array(9); rotOf(q0, R);
  const ax = mv(R, 0, 1, 0);
  const vcg = S.reduce((s, b, i) => [s[0] + b.v[0] * lay.bodies[i].m, s[1] + b.v[1] * lay.bodies[i].m, s[2] + b.v[2] * lay.bodies[i].m], [0, 0, 0]);
  const M = lay.bodies.reduce((s, b) => s + b.m, 0);
  const v = [vcg[0] / M, vcg[1] / M, vcg[2] / M];
  const speed = Math.hypot(v[0], v[1], v[2]);
  // which end touches: the axis angle to the horizontal and the end that points down
  const down = -ax[1]; // + when the nose points down
  const angleFromHorizontal = Math.asin(clamp(Math.abs(ax[1]), 0, 1));
  let mode;
  if (angleFromHorizontal < (35 * Math.PI) / 180) mode = 'side';
  else mode = down > 0 ? 'nose' : 'tail';
  return { speed, vel: v, mass: M, vertical: -v[1], horizontal: Math.hypot(v[0], v[2]), mode, axis: ax, angleDeg: (angleFromHorizontal * 180) / Math.PI, pos: O.slice() };
}

// ------------------------------------------------------------------------------------------ shards

function simulateShards(shards, seed, dt, tEnd) {
  const rng = new Rng((seed ^ 0x2545f491) >>> 0);
  const out = [];
  for (const s of shards) {
    const r = Math.max(s.size / 2, 2e-4);
    const x = s.pos.slice(), v = s.vel.slice();
    const tr = [];
    let t = s.t, rest = false;
    // below the ground at the break: the shard stays where the soil took it
    if (x[1] < r) { x[1] = Math.max(x[1], 0); v[0] = v[1] = v[2] = 0; rest = true; }
    const n = Math.ceil((tEnd - s.t) / dt) + 1;
    for (let i = 0; i < n; i++) {
      tr.push(x[0], x[1], x[2]);
      if (rest) continue;
      v[1] -= G * dt;
      x[0] += v[0] * dt; x[1] += v[1] * dt; x[2] += v[2] * dt;
      if (x[1] < r) {
        x[1] = r;
        const vn = -v[1];
        if (vn > 0) {
          const e = SOIL.restitution * (0.8 + 0.4 * rng.uniform());
          v[1] = e * vn;
          const vt = Math.hypot(v[0], v[2]);
          if (vt > 1e-9) { const dv = Math.min(vt, SOIL.friction * (1 + e) * vn); v[0] *= 1 - dv / vt; v[2] *= 1 - dv / vt; }
        }
        if (Math.abs(v[1]) < 0.15) { v[1] = 0; const f = Math.exp(-SOIL.friction * 25 * dt * 4); v[0] *= f; v[2] *= f; if (Math.hypot(v[0], v[2]) < 0.02) { rest = true; } }
      }
    }
    out.push(Float32Array.from(tr));
  }
  return out;
}

// ------------------------------------------------------------------------------------------ words

/**
 * Plain words for what broke: "Nose-first at 38 m/s: fins snapped, body cracked at layer 212, nose separated."
 * @returns {{text:string, items:string[], partIds:string[], broke:boolean}}
 */
export function describeBreakup(res) {
  const items = [], partIds = [];
  const imp = res.impact;
  const lead = imp.mode === 'nose' ? 'Nose-first' : imp.mode === 'tail' ? 'Tail-first' : 'Side-on';
  const fins = res.fins.filter((f) => f.snapped);
  if (fins.length) { items.push(fins.length === res.fins.length ? 'fins snapped' : `${fins.length} of ${res.fins.length} fins snapped`); partIds.push(...new Set(res.joints.filter((j) => j.type === 'fin' && j.broken).map((j) => j.partId))); }
  const cracks = res.joints.filter((j) => j.broken && j.type === 'layer');
  for (const c of cracks.sort((a, b) => a.tBreak - b.tBreak)) {
    items.push(`${res.bodies[c.a].role === 'nose' ? 'nose' : 'body'} cracked at layer ${c.layer}`);
    partIds.push(res.bodies[c.a].partId);
  }
  for (const c of res.joints.filter((j) => j.broken && j.type === 'shoulder')) { items.push('nose separated'); partIds.push(c.partId); }
  for (const c of res.joints.filter((j) => j.broken && j.type === 'glue')) { items.push('glued joint pulled apart'); partIds.push(c.partId); }
  for (const c of res.joints.filter((j) => j.broken && j.type === 'coupler')) { items.push('coupler sheared'); partIds.push(c.partId); }
  const crushed = res.joints.filter((j) => !j.broken && j.stroke > 0.002);
  if (crushed.length) items.push('tube crumpled');
  const broke = items.length > 0;
  const text = `${lead} at ${imp.speed.toFixed(0)} m/s: ${broke ? items.join(', ') : 'no breakage'}.`;
  return { text: text.replace(/\.\.$/, '.'), items, partIds: [...new Set(partIds)], broke };
}
