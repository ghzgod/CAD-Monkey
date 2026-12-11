// WGSL for the hangar path tracer: shared scene traversal ( TRAVERSE ), the megakernel ( TRACE ), and a bare
// ray query kernel ( QUERY ) used by the tests to compare the GPU hierarchy against brute force.

export const PARAMS = /* wgsl */`
struct Params {
	camPos: vec4f,      // xyz, tan( fov / 2 )
	camRight: vec4f,    // xyz = right * tanHalf * aspect, w = pixel angle ( rad )
	camUp: vec4f,       // xyz = up * tanHalf
	camFwd: vec4f,
	res: vec4f,         // w, h, 1/w, 1/h of the internal buffers
	ints: vec4u,        // x frame seed, y max bounces, z spp this dispatch, w flags ( 1 section, 2 motion, 4 write ids )
	ints2: vec4u,       // x env width, y env height, z sample base ( samples already accumulated ), w unused
	env: vec4f,         // x rotation ( rad ), y intensity, z ground y, w ground albedo
	scene: vec4f,       // xyz centre, w radius
	backdrop: vec4f,    // rgb sweep radiance, w ground fade start ( scene radii )
	section: vec4f,     // plane normal xyz, d ( a point p is cut when dot( n, p ) > d )
	misc: vec4f,        // x ray epsilon, y firefly clamp, z ground fade end ( scene radii ), w unused
};
`;

export const TRAVERSE = /* wgsl */`
const PI = 3.14159265359;
const INF = 1e30;
const LEAF = 0x80000000u;
const NO_TRI = 0xffffffffu;

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> nodes: array<vec4u>;   // two per node
@group(0) @binding(2) var<storage, read> tris: array<vec4u>;    // three per triangle, xyz float bits + packed normal
@group(0) @binding(3) var<storage, read> insts: array<vec4u>;   // nine per instance

struct Hit {
	t: f32,
	inst: u32,
	tri: u32,
	u: f32,
	v: f32,
	kind: u32,  // 0 none, 1 mesh, 2 ground
};

fn fvec(v: vec4u) -> vec3f { return bitcast<vec3f>(v.xyz); }

fn safeInv(d: vec3f) -> vec3f {
	let s = select(vec3f(-1.0), vec3f(1.0), d >= vec3f(0.0));
	let a = max(abs(d), vec3f(1e-20));
	return s / a;
}

fn instRow(i: u32, k: u32) -> vec4f { return bitcast<vec4f>(insts[i * 9u + k]); }
fn xform(i: u32, base: u32, p: vec3f, w: f32) -> vec3f {
	let r0 = instRow(i, base); let r1 = instRow(i, base + 1u); let r2 = instRow(i, base + 2u);
	return vec3f(dot(r0.xyz, p) + r0.w * w, dot(r1.xyz, p) + r1.w * w, dot(r2.xyz, p) + r2.w * w);
}

fn clipped(inst: u32, pObj: vec3f) -> bool {
	if ((P.ints.w & 1u) == 0u) { return false; }
	let w = xform(inst, 3u, pObj, 1.0);
	return dot(P.section.xyz, w) > P.section.w;
}

// closest ( or any ) hit inside one part's BVH, object space. Returns ( t, u, v, tri bits ).
fn blasTrace(o: vec3f, d: vec3f, tmaxIn: f32, nodeBase: u32, triBase: u32, inst: u32, anyHit: bool) -> vec4f {
	var stack: array<u32, 64>;
	var sp = 0u;
	var tmax = tmaxIn;
	var bestTri = NO_TRI;
	var bu = 0.0;
	var bv = 0.0;
	let inv = safeInv(d);
	var node = 0u;
	loop {
		let ni = (nodeBase + node) * 2u;
		let a = nodes[ni];
		let b = nodes[ni + 1u];
		let t0 = (fvec(a) - o) * inv;
		let t1 = (fvec(b) - o) * inv;
		let tn = min(t0, t1);
		let tf = max(t0, t1);
		let enter = max(max(tn.x, tn.y), max(tn.z, 0.0));
		let leave = min(min(tf.x, tf.y), min(tf.z, tmax));
		if (enter <= leave) {
			if ((b.w & LEAF) != 0u) {
				let first = a.w;
				let cnt = b.w & 0x7fffffffu;
				for (var k = 0u; k < cnt; k = k + 1u) {
					let ti = (triBase + first + k) * 3u;
					let v0 = fvec(tris[ti]);
					let e1 = fvec(tris[ti + 1u]) - v0;
					let e2 = fvec(tris[ti + 2u]) - v0;
					let pv = cross(d, e2);
					let det = dot(e1, pv);
					if (abs(det) < 1e-30) { continue; }
					let idet = 1.0 / det;
					let s = o - v0;
					let u = dot(s, pv) * idet;
					if (u < 0.0 || u > 1.0) { continue; }
					let qv = cross(s, e1);
					let v = dot(d, qv) * idet;
					if (v < 0.0 || u + v > 1.0) { continue; }
					let t = dot(e2, qv) * idet;
					if (t > 1e-7 && t < tmax) {
						if (clipped(inst, o + d * t)) { continue; }
						tmax = t; bestTri = first + k; bu = u; bv = v;
						if (anyHit) { return vec4f(t, u, v, bitcast<f32>(bestTri)); }
					}
				}
			} else {
				let left = a.w;
				let axis = b.w;
				var dn = d.z;
				if (axis == 0u) { dn = d.x; } else if (axis == 1u) { dn = d.y; }
				let nearC = select(left + 1u, left, dn >= 0.0);
				let farC = select(left, left + 1u, dn >= 0.0);
				if (sp < 64u) { stack[sp] = farC; sp = sp + 1u; }
				node = nearC;
				continue;
			}
		}
		if (sp == 0u) { break; }
		sp = sp - 1u;
		node = stack[sp];
	}
	return vec4f(tmax, bu, bv, bitcast<f32>(bestTri));
}

// scene: TLAS at node 0, instances transform the ray into the part
fn sceneTrace(o: vec3f, d: vec3f, tmaxIn: f32, anyHit: bool, withGround: bool) -> Hit {
	var h: Hit;
	h.t = tmaxIn; h.inst = 0u; h.tri = NO_TRI; h.u = 0.0; h.v = 0.0; h.kind = 0u;
	var stack: array<u32, 32>;
	var sp = 0u;
	let inv = safeInv(d);
	var node = 0u;
	loop {
		let ni = node * 2u;
		let a = nodes[ni];
		let b = nodes[ni + 1u];
		let t0 = (fvec(a) - o) * inv;
		let t1 = (fvec(b) - o) * inv;
		let tn = min(t0, t1);
		let tf = max(t0, t1);
		let enter = max(max(tn.x, tn.y), max(tn.z, 0.0));
		let leave = min(min(tf.x, tf.y), min(tf.z, h.t));
		if (enter <= leave) {
			if ((b.w & LEAF) != 0u) {
				let slot = a.w;
				let lo = xform(slot, 0u, o, 1.0);
				let ld = xform(slot, 0u, d, 0.0);
				let imeta = insts[slot * 9u + 6u];
				let r = blasTrace(lo, ld, h.t, imeta.x, imeta.y, slot, anyHit);
				let tri = bitcast<u32>(r.w);
				if (tri != NO_TRI) {
					h.t = r.x; h.u = r.y; h.v = r.z; h.tri = imeta.y + tri; h.inst = slot; h.kind = 1u;
					if (anyHit) { return h; }
				}
			} else {
				let left = a.w;
				let axis = b.w;
				var dn = d.z;
				if (axis == 0u) { dn = d.x; } else if (axis == 1u) { dn = d.y; }
				let nearC = select(left + 1u, left, dn >= 0.0);
				let farC = select(left, left + 1u, dn >= 0.0);
				if (sp < 32u) { stack[sp] = farC; sp = sp + 1u; }
				node = nearC;
				continue;
			}
		}
		if (sp == 0u) { break; }
		sp = sp - 1u;
		node = stack[sp];
	}
	if (withGround && d.y < 0.0 && o.y > P.env.z) {
		let tg = (P.env.z - o.y) / d.y;
		if (tg < h.t) { h.t = tg; h.kind = 2u; h.tri = NO_TRI; if (anyHit) { return h; } }
	}
	return h;
}
`;

export const QUERY = /* wgsl */`
@group(0) @binding(4) var<storage, read> qrays: array<vec4f>;          // two per ray: origin, tmax / direction, 0
@group(0) @binding(5) var<storage, read_write> qout: array<vec4f>;     // t, inst bits, tri bits, kind bits

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
	let i = gid.x;
	if (i >= P.ints.x) { return; }
	let a = qrays[i * 2u];
	let b = qrays[i * 2u + 1u];
	let h = sceneTrace(a.xyz, b.xyz, a.w, false, false);
	qout[i] = vec4f(h.t, bitcast<f32>(h.inst), bitcast<f32>(h.tri), bitcast<f32>(h.kind));
}
`;

export const TRACE = /* wgsl */`
@group(0) @binding(4) var<storage, read> mats: array<vec4f>;            // five per part
@group(0) @binding(5) var<storage, read> envTab: array<f32>;
@group(0) @binding(6) var envTex: texture_2d<f32>;
@group(0) @binding(7) var envSmp: sampler;
@group(0) @binding(8) var<storage, read_write> accum: array<vec4f>;
@group(0) @binding(9) var<storage, read_write> gAlb: array<vec4f>;      // rgb guide albedo, w = id + 1 ( bits )
@group(0) @binding(10) var<storage, read_write> gNrm: array<vec4f>;     // xyz normal, w depth

// ---------------- random ----------------
var<private> rngState: u32;
fn pcg(v: u32) -> u32 {
	let s = v * 747796405u + 2891336453u;
	let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
	return (w >> 22u) ^ w;
}
fn rnd() -> f32 {
	rngState = pcg(rngState);
	return f32(rngState >> 8u) * (1.0 / 16777216.0);
}
fn hash1(x: u32) -> f32 { return f32(pcg(x) >> 8u) * (1.0 / 16777216.0); }
fn hash2(p: vec2f) -> f32 {
	return hash1((bitcast<u32>(i32(floor(p.x))) * 73856093u) ^ (bitcast<u32>(i32(floor(p.y))) * 19349663u));
}
fn vnoise(p: vec2f) -> f32 {
	let i = floor(p);
	let f = fract(p);
	let u = f * f * (3.0 - 2.0 * f);
	return mix(mix(hash2(i), hash2(i + vec2f(1.0, 0.0)), u.x), mix(hash2(i + vec2f(0.0, 1.0)), hash2(i + vec2f(1.0, 1.0)), u.x), u.y);
}

fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn sq(x: f32) -> f32 { return x * x; }

// ---------------- environment ----------------
fn rotY(d: vec3f, a: f32) -> vec3f {
	let c = cos(a); let s = sin(a);
	return vec3f(c * d.x + s * d.z, d.y, -s * d.x + c * d.z);
}
fn dirToUv(d: vec3f) -> vec2f {
	return vec2f(atan2(d.x, -d.z) / (2.0 * PI) + 0.5, acos(clamp(d.y, -1.0, 1.0)) / PI);
}
fn uvToDir(uv: vec2f) -> vec3f {
	let ph = (uv.x - 0.5) * 2.0 * PI;
	let th = uv.y * PI;
	let s = sin(th);
	return vec3f(s * sin(ph), cos(th), -s * cos(ph));
}
fn envAt(uv: vec2f) -> vec3f {
	return textureSampleLevel(envTex, envSmp, uv, 0.0).rgb * P.env.y;
}
fn envRadiance(dw: vec3f) -> vec3f {
	return envAt(dirToUv(rotY(dw, -P.env.x)));
}
fn envPdf(dw: vec3f) -> f32 {
	let uv = dirToUv(rotY(dw, -P.env.x));
	let W = P.ints2.x; let H = P.ints2.y;
	let x = min(u32(uv.x * f32(W)), W - 1u);
	let y = min(u32(uv.y * f32(H)), H - 1u);
	return envTab[H + W * H + y * W + x];
}
struct EnvSample { dir: vec3f, rad: vec3f, pdf: f32 };
fn sampleEnv(u: vec4f) -> EnvSample {
	let W = P.ints2.x; let H = P.ints2.y;
	var lo = 0u; var hi = H - 1u;
	while (lo < hi) {
		let m = (lo + hi) >> 1u;
		if (envTab[m] >= u.x) { hi = m; } else { lo = m + 1u; }
	}
	let y = lo;
	let row = H + y * W;
	lo = 0u; hi = W - 1u;
	while (lo < hi) {
		let m = (lo + hi) >> 1u;
		if (envTab[row + m] >= u.y) { hi = m; } else { lo = m + 1u; }
	}
	let x = lo;
	let uv = vec2f((f32(x) + u.z) / f32(W), (f32(y) + u.w) / f32(H));
	var s: EnvSample;
	s.dir = rotY(uvToDir(uv), P.env.x);
	s.rad = envAt(uv);
	s.pdf = envTab[H + W * H + y * W + x];
	return s;
}

// ---------------- BSDF ----------------
struct MatS {
	base: vec3f, metal: f32,
	rough: f32, coat: f32, coatRough: f32, sss: f32,
};

fn schlick1(f0: f32, c: f32) -> f32 { return f0 + (1.0 - f0) * pow(1.0 - clamp(c, 0.0, 1.0), 5.0); }
fn schlick3(f0: vec3f, c: f32) -> vec3f { return f0 + (vec3f(1.0) - f0) * pow(1.0 - clamp(c, 0.0, 1.0), 5.0); }
fn ggxD(NoH: f32, a2: f32) -> f32 { let d = NoH * NoH * (a2 - 1.0) + 1.0; return a2 / (PI * d * d); }
fn smithG1(NoX: f32, a2: f32) -> f32 { return 2.0 * NoX / (NoX + sqrt(a2 + (1.0 - a2) * NoX * NoX)); }
fn smithV(NoV: f32, NoL: f32, a2: f32) -> f32 {
	let gv = NoL * sqrt(NoV * NoV * (1.0 - a2) + a2);
	let gl = NoV * sqrt(NoL * NoL * (1.0 - a2) + a2);
	return 0.5 / max(gv + gl, 1e-6);
}

fn alphaOf(r: f32) -> f32 { return max(r * r, 0.004); }

fn lobeProbs(m: MatS, NoV: f32) -> vec3f {
	let hasC = m.coat > 0.001;
	let hasD = m.metal < 0.999;
	let sc = select(0.0, m.coat * schlick1(0.04, NoV), hasC);
	let f0 = mix(vec3f(0.04), m.base, m.metal);
	let fs = luma(schlick3(f0, NoV));
	let ss = (1.0 - sc) * fs;
	let sd = select(0.0, (1.0 - sc) * (1.0 - m.metal) * (1.0 - schlick1(0.04, NoV)) * max(luma(m.base), 0.02), hasD);
	var w = vec3f(sc, ss, sd);
	w = w / max(w.x + w.y + w.z, 1e-6);
	w = max(w, vec3f(select(0.0, 0.1, hasC), 0.12, select(0.0, 0.1, hasD)));
	return w / (w.x + w.y + w.z);
}

struct Bsdf { f: vec3f, pdf: f32 };

// f * cos( L ) and the mixture pdf
fn bsdfEval(m: MatS, N: vec3f, V: vec3f, L: vec3f) -> Bsdf {
	var r: Bsdf;
	r.f = vec3f(0.0); r.pdf = 0.0;
	let NoV = dot(N, V);
	let NoL = dot(N, L);
	if (NoV <= 1e-4 || NoL <= 1e-4) { return r; }
	let H = normalize(V + L);
	let NoH = clamp(dot(N, H), 0.0, 1.0);
	let VoH = clamp(dot(V, H), 0.0, 1.0);
	let p = lobeProbs(m, NoV);
	var f = vec3f(0.0);
	var pdf = 0.0;
	var atten = 1.0;
	if (m.coat > 0.001) {
		let a = alphaOf(m.coatRough); let a2 = a * a;
		let D = ggxD(NoH, a2);
		let Fc = 0.04 + 0.96 * pow(1.0 - VoH, 5.0);
		f = f + vec3f(m.coat * D * smithV(NoV, NoL, a2) * Fc);
		pdf = pdf + p.x * smithG1(NoV, a2) * D / (4.0 * NoV);
		atten = (1.0 - m.coat * schlick1(0.04, NoV)) * (1.0 - m.coat * schlick1(0.04, NoL));
	}
	{
		let a = alphaOf(m.rough); let a2 = a * a;
		let D = ggxD(NoH, a2);
		let F = schlick3(mix(vec3f(0.04), m.base, m.metal), VoH);
		f = f + atten * F * D * smithV(NoV, NoL, a2);
		pdf = pdf + p.y * smithG1(NoV, a2) * D / (4.0 * NoV);
	}
	if (m.metal < 0.999) {
		let kd = (1.0 - m.metal) * (1.0 - schlick1(0.04, NoV)) * (1.0 - schlick1(0.04, NoL));
		let tint = clamp(m.base / max(max(m.base.r, max(m.base.g, m.base.b)), 1e-3), vec3f(0.0), vec3f(1.0));
		let sss = vec3f(1.0) + m.sss * pow(1.0 - NoL, 2.0) * tint * 1.5;
		f = f + atten * m.base * (kd / PI) * sss;
		pdf = pdf + p.z * NoL / PI;
	}
	r.f = f * NoL;
	r.pdf = pdf;
	return r;
}

fn onb(n: vec3f) -> mat3x3f {
	let s = select(-1.0, 1.0, n.z >= 0.0);
	let a = -1.0 / (s + n.z);
	let b = n.x * n.y * a;
	let t = vec3f(1.0 + s * n.x * n.x * a, s * b, -s * n.x);
	let bt = vec3f(b, s + n.y * n.y * a, -n.y);
	return mat3x3f(t, bt, n);
}

fn sampleVndf(Ve: vec3f, alpha: f32, u1: f32, u2: f32) -> vec3f {
	let Vh = normalize(vec3f(alpha * Ve.x, alpha * Ve.y, Ve.z));
	let lensq = Vh.x * Vh.x + Vh.y * Vh.y;
	var T1 = vec3f(1.0, 0.0, 0.0);
	if (lensq > 1e-8) { T1 = vec3f(-Vh.y, Vh.x, 0.0) * inverseSqrt(lensq); }
	let T2 = cross(Vh, T1);
	let r = sqrt(u1);
	let phi = 2.0 * PI * u2;
	let t1 = r * cos(phi);
	var t2 = r * sin(phi);
	let s = 0.5 * (1.0 + Vh.z);
	t2 = (1.0 - s) * sqrt(max(0.0, 1.0 - t1 * t1)) + s * t2;
	let Nh = t1 * T1 + t2 * T2 + sqrt(max(0.0, 1.0 - t1 * t1 - t2 * t2)) * Vh;
	return normalize(vec3f(alpha * Nh.x, alpha * Nh.y, max(0.0, Nh.z)));
}

// direction for the next bounce; zero when the sample is below the surface
fn bsdfSample(m: MatS, N: vec3f, V: vec3f) -> vec3f {
	let NoV = max(dot(N, V), 1e-4);
	let p = lobeProbs(m, NoV);
	let T = onb(N);
	let Vl = vec3f(dot(V, T[0]), dot(V, T[1]), dot(V, T[2]));
	let r = rnd();
	let u1 = rnd(); let u2 = rnd();
	var Ll: vec3f;
	if (r < p.x) {
		let H = sampleVndf(Vl, alphaOf(m.coatRough), u1, u2);
		Ll = reflect(-Vl, H);
	} else if (r < p.x + p.y) {
		let H = sampleVndf(Vl, alphaOf(m.rough), u1, u2);
		Ll = reflect(-Vl, H);
	} else {
		let rr = sqrt(u1); let ph = 2.0 * PI * u2;
		Ll = vec3f(rr * cos(ph), rr * sin(ph), sqrt(max(0.0, 1.0 - u1)));
	}
	if (Ll.z <= 1e-4) { return vec3f(0.0); }
	return T * Ll;
}

// ---------------- surface ----------------
fn unpackN(w: u32) -> vec3f {
	let e = unpack2x16snorm(w);
	var f = vec3f(e.x, e.y, 1.0 - abs(e.x) - abs(e.y));
	if (f.z < 0.0) {
		let ox = (1.0 - abs(f.y)) * select(-1.0, 1.0, f.x >= 0.0);
		let oy = (1.0 - abs(f.x)) * select(-1.0, 1.0, f.y >= 0.0);
		f = vec3f(ox, oy, f.z);
	}
	return normalize(f);
}

struct Surf {
	p: vec3f, ng: vec3f, ns: vec3f,
	m: MatS,
	albG: vec3f,
	id: u32,
};

fn angleWrap(a: f32) -> f32 { return a - 2.0 * PI * floor((a + PI) / (2.0 * PI)); }

fn heatRamp(t: f32) -> vec3f {
	let c0 = vec3f(0.10, 0.075, 0.06);   // dark bronze at the exit
	let c1 = vec3f(0.62, 0.45, 0.16);    // straw gold
	let c2 = vec3f(0.10, 0.14, 0.36);    // blue oxide
	let c3 = vec3f(0.24, 0.24, 0.26);    // bare steel near the chamber
	var c = mix(c0, c1, smoothstep(0.12, 0.38, t));
	c = mix(c, c2, smoothstep(0.45, 0.68, t));
	c = mix(c, c3, smoothstep(0.78, 0.95, t));
	return c;
}

// printed layer lines, seam, heat tint and carbon weave: all in the part's own frame ( metres )
fn applyDetail(m: ptr<function, MatS>, nObj: ptr<function, vec3f>, pObj: vec3f, m2: vec4f, m3: vec4f, m4: vec4f, bmin: vec3f, bmax: vec3f, footprint: f32, inst: u32) {
	let a = m3.xyz;
	let motion = (P.ints.w & 2u) != 0u;
	let z = dot(pObj, a);
	let n = *nObj;
	let at = a - dot(a, n) * n;
	let c = 0.5 * (bmin + bmax);
	var rel = pObj - c;
	rel = rel - dot(rel, a) * a;
	let radius = length(rel);
	let tmp = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(a.x) > 0.5);
	let e1 = normalize(cross(a, tmp));
	let e2 = cross(a, e1);
	let phi = atan2(dot(rel, e2), dot(rel, e1));
	let tang = normalize(cross(a, rel) + vec3f(1e-9));

	var nn = n;
	let layer = m2.x;
	if (layer > 0.0) {
		let lo = select(2.5, 0.6, motion);
		let hi = select(8.0, 1.4, motion);
		let fade = 1.0 - smoothstep(lo * layer, hi * layer, footprint);
		let k = z / layer;
		let fr = fract(k);
		let li = floor(k);
		let u = 2.0 * fr - 1.0;
		let slope = clamp(-u / sqrt(max(1.0 - u * u, 0.02)), -3.0, 3.0);
		nn = nn - m2.y * 0.3 * fade * slope * at;
		let variation = 1.0 + 0.045 * (hash1(bitcast<u32>(i32(li)) * 2654435761u + inst * 40503u) - 0.5) * 2.0;
		(*m).base = (*m).base * mix(1.0, variation, fade);
		(*m).rough = clamp((*m).rough + 0.05 * (1.0 - fade) , 0.0, 1.0);
	}
	if (m2.z > 0.0 && radius > 1e-5) {
		let wS = max(layer, 1e-4) * 3.0;
		let ds = angleWrap(phi - m3.w) * radius;
		let fade = 1.0 - smoothstep(2.0 * wS, 6.0 * wS, footprint);
		let g = exp(-sq(ds / wS));
		let slope = -2.0 * ds / wS * g;
		nn = nn - m2.z * 0.35 * fade * slope * tang;
		(*m).base = (*m).base * (1.0 - 0.06 * m2.z * g * fade);
		(*m).rough = clamp((*m).rough + 0.12 * m2.z * g * fade, 0.0, 1.0);
	}
	if (m2.w > 0.0) {
		let lo = dot(bmin, a); let hi = dot(bmax, a);
		let t = clamp((z - lo) / max(hi - lo, 1e-6), 0.0, 1.0);
		let streak = vnoise(vec2f(phi * 7.0, t * 5.0)) * 0.7 + vnoise(vec2f(phi * 23.0, t * 17.0)) * 0.3;
		let tt = clamp(t + (streak - 0.5) * 0.22, 0.0, 1.0);
		let tint = heatRamp(tt);
		(*m).base = mix((*m).base, tint * 1.6, m2.w * 0.85);
		(*m).rough = clamp((*m).rough + (streak - 0.5) * 0.25 * m2.w, 0.05, 1.0);
	}
	if (m4.x > 0.5 && radius > 1e-5) {
		// 2x2 twill: warp and weft tows on a 1.6 mm pitch
		let pitch = 0.0016;
		let fade = 1.0 - smoothstep(0.8 * pitch, 3.0 * pitch, footprint);
		let uu = z / pitch;
		let vv = angleWrap(phi) * radius / pitch;
		let cu = floor(uu); let cv = floor(vv);
		let over = ((i32(cu) + i32(cv)) & 3) < 2;
		let fu = fract(uu); let fv = fract(vv);
		let tow = select(sin(PI * fv), sin(PI * fu), over);
		let shade = mix(0.55, 1.35, tow) * select(1.0, 0.85, over);
		(*m).base = (*m).base * mix(1.0, shade, fade);
		let ridge = select(cos(PI * fv) * 0.5, cos(PI * fu) * 0.5, over);
		nn = nn - 0.25 * fade * ridge * select(tang, at / max(length(at), 1e-4), over);
	}
	*nObj = normalize(nn);
}

fn matOf(idx: u32) -> array<vec4f, 5> {
	let b = idx * 5u;
	return array<vec4f, 5>(mats[b], mats[b + 1u], mats[b + 2u], mats[b + 3u], mats[b + 4u]);
}

fn surfaceAt(o: vec3f, d: vec3f, h: Hit, footprint: f32) -> Surf {
	var s: Surf;
	s.p = o + d * h.t;
	if (h.kind == 2u) {
		s.ng = vec3f(0.0, 1.0, 0.0);
		s.ns = s.ng;
		s.m = MatS(vec3f(P.env.w), 0.0, 0.62, 0.0, 0.2, 0.0);
		s.albG = vec3f(P.env.w) + vec3f(0.04);
		s.id = 0u;
		return s;
	}
	let inst = h.inst;
	let imeta = insts[inst * 9u + 6u];
	let ti = h.tri * 3u;
	let t0 = tris[ti]; let t1 = tris[ti + 1u]; let t2 = tris[ti + 2u];
	let v0 = fvec(t0); let v1 = fvec(t1); let v2 = fvec(t2);
	let w = 1.0 - h.u - h.v;
	var nObj = normalize(unpackN(t0.w) * w + unpackN(t1.w) * h.u + unpackN(t2.w) * h.v);
	var ngObj = normalize(cross(v1 - v0, v2 - v0));
	let dObj = xform(inst, 0u, d, 0.0);
	if (dot(ngObj, nObj) < 0.0) { ngObj = -ngObj; }
	if (dot(ngObj, dObj) > 0.0) { ngObj = -ngObj; nObj = -nObj; }
	let pObj = v0 * w + v1 * h.u + v2 * h.v;

	let mm = matOf(imeta.z);
	var m = MatS(mm[0].xyz, mm[0].w, mm[1].x, mm[1].y, mm[1].z, mm[1].w);
	let bmin = bitcast<vec4f>(insts[inst * 9u + 7u]).xyz;
	let bmax = bitcast<vec4f>(insts[inst * 9u + 8u]).xyz;
	applyDetail(&m, &nObj, pObj, mm[2], mm[3], mm[4], bmin, bmax, footprint, inst);
	m.rough = clamp(m.rough, 0.03, 1.0);

	let r0 = instRow(inst, 0u).xyz; let r1 = instRow(inst, 1u).xyz; let r2 = instRow(inst, 2u).xyz;
	s.ns = normalize(r0 * nObj.x + r1 * nObj.y + r2 * nObj.z);
	s.ng = normalize(r0 * ngObj.x + r1 * ngObj.y + r2 * ngObj.z);
	if (dot(s.ns, s.ng) < 0.05) { s.ns = normalize(s.ns + s.ng * 0.5); }
	s.m = m;
	s.albG = m.base * (1.0 - m.metal) + mix(vec3f(0.04), m.base, m.metal);
	s.id = inst + 1u;
	return s;
}

fn powerH(a: f32, b: f32) -> f32 { let a2 = a * a; return a2 / max(a2 + b * b, 1e-20); }

fn occluded(o: vec3f, d: vec3f) -> bool {
	if (d.y < 0.0 && o.y > P.env.z - 1e-4) { return true; }
	let h = sceneTrace(o, d, INF, true, false);
	return h.kind != 0u;
}

struct PathOut { rad: vec3f, alb: vec3f, nrm: vec3f, depth: f32, id: u32 };

fn tracePath(o0: vec3f, d0: vec3f) -> PathOut {
	var o = o0; var d = d0;
	var thr = vec3f(1.0);
	var L = vec3f(0.0);
	var prevPdf = 1.0;
	var pathLen = 0.0;
	var spread = 0.0;
	var out: PathOut;
	out.alb = vec3f(1.0); out.nrm = vec3f(0.0); out.depth = P.scene.w * 12.0; out.id = 0u;
	let maxB = P.ints.y;
	var fade = 0.0;
	for (var b = 0u; b < maxB; b = b + 1u) {
		let h = sceneTrace(o, d, INF, false, true);
		pathLen = pathLen + select(0.0, h.t, h.kind != 0u);
		if (h.kind == 0u) {
			if (b == 0u) {
				L = L + thr * P.backdrop.rgb;
			} else {
				let rad = envRadiance(d);
				var wgt = 1.0;
				if (b > 0u) { wgt = powerH(prevPdf, envPdf(d)); }
				var c = thr * rad * wgt;
				if (b >= 2u) { let l = luma(c); if (l > P.misc.y) { c = c * (P.misc.y / l); } }
				L = L + c;
			}
			break;
		}
		let footprint = (P.camRight.w + spread) * (pathLen + 1e-4);
		let sf = surfaceAt(o, d, h, footprint);
		if (b == 0u) {
			out.alb = sf.albG;
			out.nrm = sf.ns;
			out.depth = min(h.t, P.scene.w * 12.0);
			out.id = sf.id;
			if (h.kind == 2u) {
				let dist = length(sf.p.xz - P.scene.xz) / P.scene.w;
				fade = smoothstep(P.backdrop.w, P.misc.z, dist);
			}
		}
		let V = -d;
		let eps = max(P.misc.x, 2e-6 * pathLen);
		let orig = sf.p + sf.ng * eps;

		// next event: environment
		{
			let es = sampleEnv(vec4f(rnd(), rnd(), rnd(), rnd()));
			if (dot(es.dir, sf.ng) > 0.0 && es.pdf > 0.0) {
				let bs = bsdfEval(sf.m, sf.ns, V, es.dir);
				if (bs.pdf > 0.0 && luma(bs.f) > 0.0) {
					if (!occluded(orig, es.dir)) {
						var c = thr * bs.f * es.rad * (powerH(es.pdf, bs.pdf) / es.pdf);
						if (b >= 2u) { let l = luma(c); if (l > P.misc.y) { c = c * (P.misc.y / l); } }
						L = L + c;
					}
				}
			}
		}

		// continue along the BSDF
		let nd = bsdfSample(sf.m, sf.ns, V);
		if (dot(nd, nd) < 0.5 || dot(nd, sf.ng) <= 0.0) { break; }
		let bs = bsdfEval(sf.m, sf.ns, V, nd);
		if (bs.pdf <= 1e-8) { break; }
		thr = thr * bs.f / bs.pdf;
		prevPdf = bs.pdf;
		spread = spread + 0.35 * sf.m.rough;
		o = orig; d = nd;
		if (b >= 2u) {
			let q = clamp(max(thr.r, max(thr.g, thr.b)), 0.05, 0.95);
			if (rnd() > q) { break; }
			thr = thr / q;
		}
	}
	if (fade > 0.0) { L = mix(L, P.backdrop.rgb, fade); }
	out.rad = L;
	return out;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
	let W = u32(P.res.x); let H = u32(P.res.y);
	if (gid.x >= W || gid.y >= H) { return; }
	let idx = gid.y * W + gid.x;
	rngState = pcg(gid.x * 1973u + gid.y * 9277u + P.ints.x * 26699u + 1u);
	rngState = pcg(rngState ^ (P.ints.x * 747796405u));
	let spp = P.ints.z;
	let motion = (P.ints.w & 2u) != 0u;
	var sum = vec3f(0.0);
	var gA = vec3f(0.0);
	var gN = vec3f(0.0);
	var gD = 0.0;
	var id = 0u;
	for (var s = 0u; s < spp; s = s + 1u) {
		var jit = vec2f(0.5);
		if (!motion) { jit = vec2f(rnd(), rnd()); }
		let ndc = vec2f((f32(gid.x) + jit.x) * P.res.z * 2.0 - 1.0, 1.0 - (f32(gid.y) + jit.y) * P.res.w * 2.0);
		let d = normalize(P.camFwd.xyz + P.camRight.xyz * ndc.x + P.camUp.xyz * ndc.y);
		let po = tracePath(P.camPos.xyz, d);
		var r = po.rad;
		if (!(r.x == r.x && r.y == r.y && r.z == r.z) || r.x > 1e12) { r = vec3f(0.0); }
		sum = sum + r;
		gA = gA + po.alb; gN = gN + po.nrm; gD = gD + po.depth;
		if (s == 0u) { id = po.id; }
	}
	let fs = f32(spp);
	let wNew = fs / (f32(P.ints2.z) + fs);
	let old = accum[idx];
	accum[idx] = vec4f(select(mix(old.rgb, sum / fs, wNew), sum / fs, P.ints2.z == 0u), 1.0);
	let oa = gAlb[idx]; let on = gNrm[idx];
	var idOut = bitcast<u32>(oa.w);
	if ((P.ints.w & 4u) != 0u) { idOut = id; }
	let first = P.ints2.z == 0u;
	gAlb[idx] = vec4f(select(mix(oa.rgb, gA / fs, wNew), gA / fs, first), bitcast<f32>(idOut));
	gNrm[idx] = vec4f(select(mix(on.xyz, gN / fs, wNew), gN / fs, first), select(mix(on.w, gD / fs, wNew), gD / fs, first));
}
`;
