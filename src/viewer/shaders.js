// WGSL for the slicer viewport: one forward pass ( plate, parts, ghosts ) into a 4x MSAA colour target plus a
// normal and linear depth target, a mask pass for the outlines, an id pass for picking, and one post pass that draws
// the background, the screen space edge lines, the outlines and the CG / CP badges. Everything is in sRGB at the end.
// No random numbers move between frames: two renders at one camera are identical.

const COMMON = /* wgsl */`
struct Frame {
	viewProj: mat4x4f,
	view: mat4x4f,
	camPos: vec4f,     // xyz
	plane: vec4f,      // section plane: keep n.p <= d
	size: vec4f,       // w, h, 1/w, 1/h
	theme: vec4f,      // x light theme, y dpr, z plate half size, w plate y
	hl: vec4f,         // highlight outline rgb
	bgTop: vec4f,
	bgBot: vec4f,
	edgeCol: vec4f,    // rgb, strength
	plateCol: vec4f,   // rgb base, w minor grid strength
	gridCol: vec4f,    // x major strength, y border strength, z ghost alpha boost
	mk0: vec4f,        // x, y ( px ), visible, type ( 0 CG, 1 CP )
	mk1: vec4f,
	misc: vec4f,       // x marker radius, y selected width, z hover width, w highlight width ( device px )
};
struct Part {
	model: mat4x4f,
	color: vec4f,      // linear rgb
	flags: vec4f,      // x selection tint, y alpha
	mask: vec4f,       // r selected, g hover, b highlight
};
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<storage, read> parts: array<Part>;

fn enc(c0: vec3f) -> vec3f {
	let c = clamp(c0, vec3f(0.0), vec3f(1.0));
	return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308));
}
`;

const PART_VS = /* wgsl */`
struct VOut {
	@builtin(position) pos: vec4f,
	@location(0) wpos: vec3f,
	@location(1) wn: vec3f,
	@location(2) @interpolate(flat) pid: u32,
};
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @builtin(instance_index) pid: u32) -> VOut {
	let m = parts[pid].model;
	let w = m * vec4f(p, 1.0);
	var o: VOut;
	o.pos = F.viewProj * w;
	o.wpos = w.xyz;
	o.wn = (m * vec4f(n, 0.0)).xyz;
	o.pid = pid;
	return o;
}
override SECTION: bool = false;
`;

// slicer lighting: a key light from the camera's upper left, a weak fill from the lower right, a hemispheric ambient
const LIGHT = /* wgsl */`
fn lit(base: vec3f, nW: vec3f, wpos: vec3f, specAmt: f32) -> vec3f {
	let nV = normalize((F.view * vec4f(nW, 0.0)).xyz);
	let vp = (F.view * vec4f(wpos, 1.0)).xyz;
	let V = normalize(-vp);
	let key = normalize(vec3f(-0.55, 0.62, 0.56));
	let fill = normalize(vec3f(0.78, -0.25, 0.42));
	let kd = max(dot(nV, key), 0.0);
	let fd = max(dot(nV, fill), 0.0);
	let hemi = mix(vec3f(0.30, 0.29, 0.285), vec3f(0.60, 0.62, 0.66), nW.y * 0.5 + 0.5);
	let H = normalize(key + V);
	let ks = pow(max(dot(nV, H), 0.0), 38.0) * 0.14 * specAmt * select(0.0, 1.0, kd > 0.0);
	return base * (hemi * 0.80 + vec3f(1.0, 0.985, 0.96) * kd * 0.60 + vec3f(0.82, 0.88, 1.0) * fd * 0.17) + vec3f(ks);
}
// smooth where the mesh is smooth, faceted where it creases ( a slicer shows STL facets on flat faces, not on a tube )
fn pickNormal(wn: vec3f, wpos: vec3f, nf0: vec3f, V: vec3f) -> vec3f {
	var ns = normalize(wn);
	if (dot(ns, V) < 0.0) { ns = -ns; }
	var nf = nf0;
	if (dot(nf, V) < 0.0) { nf = -nf; }
	if (dot(ns, nf) < 0.80) { return nf; }
	return ns;
}
`;

export const PART_WGSL = COMMON + PART_VS + LIGHT + /* wgsl */`
struct FOut {
	@location(0) col: vec4f,
	@location(1) nd: vec4f,
};

@fragment fn fs(in: VOut, @builtin(front_facing) ff: bool) -> FOut {
	let dx = dpdx(in.wpos); let dy = dpdy(in.wpos);
	if (SECTION && dot(in.wpos, F.plane.xyz) > F.plane.w) { discard; }
	let part = parts[in.pid];
	let V = normalize(F.camPos.xyz - in.wpos);
	var n = pickNormal(in.wn, in.wpos, normalize(cross(dx, dy)), V);
	var base = part.color.rgb;
	base = mix(base, vec3f(1.0, 0.105, 0.0137), part.flags.x * 0.20);
	var rgb: vec3f;
	if (SECTION && !ff) {
		// the cut face: a flat shaded cap in a warm tint, lit by the plane's own normal
		n = F.plane.xyz;
		rgb = lit(mix(base, vec3f(0.93, 0.46, 0.14), 0.30) * 1.04, n, in.wpos, 0.0);
	} else {
		rgb = lit(base, n, in.wpos, 1.0);
	}
	var o: FOut;
	o.col = vec4f(enc(rgb), 1.0);
	let vn = normalize((F.view * vec4f(n, 0.0)).xyz);
	o.nd = vec4f(vn, -(F.view * vec4f(in.wpos, 1.0)).z);
	return o;
}

// ghosted and virtual parts: premultiplied translucent colour, a rim that keeps the form readable, no depth or edge writes
@fragment fn fsGhost(in: VOut, @builtin(front_facing) ff: bool) -> FOut {
	let dx = dpdx(in.wpos); let dy = dpdy(in.wpos);
	if (SECTION && dot(in.wpos, F.plane.xyz) > F.plane.w) { discard; }
	let part = parts[in.pid];
	let V = normalize(F.camPos.xyz - in.wpos);
	let n = pickNormal(in.wn, in.wpos, normalize(cross(dx, dy)), V);
	let rim = smoothstep(0.45, 0.92, 1.0 - abs(dot(n, V)));
	let nfw = length(fwidth(n));
	let crease = smoothstep(0.25, 0.7, nfw);
	var rgb = lit(part.color.rgb, n, in.wpos, 0.5);
	rgb = mix(rgb, part.color.rgb * 0.45, max(rim, crease) * 0.6);
	let a = clamp(part.flags.y + F.gridCol.z * max(rim, crease), 0.0, 0.85);
	var o: FOut;
	o.col = vec4f(enc(rgb) * a, a);
	o.nd = vec4f(0.0);
	return o;
}

@fragment fn fsMask(in: VOut) -> @location(0) vec4f {
	if (SECTION && dot(in.wpos, F.plane.xyz) > F.plane.w) { discard; }
	return parts[in.pid].mask;
}

@fragment fn fsId(in: VOut) -> @location(0) u32 {
	if (SECTION && dot(in.wpos, F.plane.xyz) > F.plane.w) { discard; }
	return in.pid + 1u;
}
`;

export const PLATE_WGSL = COMMON + /* wgsl */`
struct PV { @builtin(position) pos: vec4f, @location(0) w: vec3f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> PV {
	var c = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0));
	let h = F.theme.z;
	let w = vec3f(c[vi].x * h, F.theme.w, c[vi].y * h);
	var o: PV;
	o.pos = F.viewProj * vec4f(w, 1.0);
	o.w = w;
	return o;
}
fn hash2(p: vec2f) -> f32 {
	var q = fract(p * vec2f(0.1031, 0.1030));
	q = q + dot(q, q.yx + 33.33);
	return fract((q.x + q.y) * q.x);
}
fn gridLine(p: vec2f, fw: vec2f, spacing: f32, px: f32) -> f32 {
	let g = abs(fract(p / spacing + 0.5) - 0.5) * spacing;
	let d = g / fw;
	let l = 1.0 - clamp(min(d.x, d.y) - px * 0.5 + 0.5, 0.0, 1.0);
	let fade = clamp((spacing / max(fw.x, fw.y) - 4.0) / 6.0, 0.0, 1.0);
	return l * fade;
}
struct FOut {
	@location(0) col: vec4f,
	@location(1) nd: vec4f,
};
@fragment fn fs(in: PV) -> FOut {
	let p = in.w.xz;
	let fw = max(fwidth(p), vec2f(1e-9));
	let px = max(fw.x, fw.y);
	let light = F.theme.x;
	var c = F.plateCol.rgb;
	// PEI texture: fine speckle plus a slower mottle, both fade out once a pixel spans more than a cell
	let s1 = hash2(floor(p / 0.0007)) - 0.5;
	let s2 = hash2(floor(p / 0.0035) + 17.0) - 0.5;
	let f1 = clamp(1.6 - px / 0.0007, 0.0, 1.0);
	let f2 = clamp(1.6 - px / 0.0035, 0.0, 1.0);
	c = c * (1.0 + s1 * 0.075 * f1 + s2 * 0.035 * f2);
	// grid: 10 mm minor, 50 mm major, and the 256 mm bed cells when the finer lines have faded
	let minor = gridLine(p, fw, 0.010, 1.0);
	let major = gridLine(p, fw, 0.050, 1.4);
	let bed = gridLine(p, fw, 0.256, 1.2) * (1.0 - clamp((0.050 / px - 4.0) / 6.0, 0.0, 1.0));
	let lineTo = select(c * 1.5 + 0.03, c * 0.6, light > 0.5);
	c = mix(c, lineTo, minor * F.plateCol.w);
	c = mix(c, lineTo, max(major, bed) * F.gridCol.x);
	// thin border
	let h = F.theme.z;
	let e = (h - max(abs(p.x), abs(p.y))) / px;
	let border = 1.0 - clamp(abs(e - 1.2) - 0.9, 0.0, 1.0);
	c = mix(c, select(vec3f(0.62, 0.60, 0.58), vec3f(0.38, 0.40, 0.43), light > 0.5), border * F.gridCol.y);
	var o: FOut;
	o.col = vec4f(clamp(c, vec3f(0.0), vec3f(1.0)), 1.0);
	let vn = normalize((F.view * vec4f(0.0, 1.0, 0.0, 0.0)).xyz);
	o.nd = vec4f(2.0, vn.y, vn.z, -(F.view * vec4f(in.w, 1.0)).z);
	return o;
}
`;

export const POST_WGSL = COMMON + /* wgsl */`
@group(1) @binding(0) var colorTex: texture_2d<f32>;
@group(1) @binding(1) var ndTex: texture_2d<f32>;
@group(1) @binding(2) var maskTex: texture_2d<f32>;

struct VOut { @builtin(position) pos: vec4f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> VOut {
	var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
	var o: VOut;
	o.pos = vec4f(p[vi], 0.0, 1.0);
	return o;
}

fn nb(ip: vec2i) -> vec4f {
	let d = vec2i(textureDimensions(ndTex));
	return textureLoad(ndTex, clamp(ip, vec2i(0), d - vec2i(1)), 0);
}
fn mk(ip: vec2i) -> vec3f {
	let d = vec2i(textureDimensions(maskTex));
	if (any(ip < vec2i(0)) || any(ip >= d)) { return vec3f(0.0); }
	return textureLoad(maskTex, ip, 0).rgb;
}
fn ringCov(ip: vec2i, r: f32) -> vec3f {
	var s = vec3f(0.0);
	for (var k = 0; k < 16; k = k + 1) {
		let a = f32(k) * 0.39269908;
		s = s + mk(ip + vec2i(round(vec2f(cos(a), sin(a)) * r)));
	}
	return s / 16.0;
}
fn outline(o: vec3f, cov: f32, own: f32, col: vec3f) -> vec3f {
	let a = smoothstep(0.03, 0.34, cov) * (1.0 - own);
	return mix(o, col, a);
}

// 1 when q is a surface clearly farther away than d0 ( or the background )
fn edgeFar(q: vec4f, d0: f32) -> f32 {
	if (q.x >= 1.5) { return 0.0; }
	if (q.w >= 2000.0) { return 1.0; }
	return smoothstep(0.018, 0.04, (q.w - d0) / d0);
}
// 1 when q is about as far as d0 but faces another way
fn edgeTurn(q: vec4f, nn: vec3f, d0: f32) -> f32 {
	if (q.x >= 1.5 || q.w >= 2000.0 || abs(q.w - d0) > 0.03 * d0) { return 0.0; }
	let l = length(q.xyz);
	if (l < 0.5) { return 0.0; }
	return smoothstep(0.18, 0.4, 1.0 - dot(nn, q.xyz / l));
}

fn marker(frag: vec2f, m: vec4f, base: vec3f) -> vec3f {
	if (m.z < 0.5) { return base; }
	let d = frag - m.xy;
	let R = F.misc.x;
	let r = length(d);
	if (r > R + 3.0) { return base; }
	var c = base;
	c = mix(c, vec3f(1.0), smoothstep(R + 3.0, R + 1.0, r) * 0.85);
	if (r <= R) {
		if (m.w < 0.5) {
			c = select(vec3f(0.97), vec3f(0.02), (d.x * d.y) > 0.0);
		} else {
			c = vec3f(0.95, 0.36, 0.08);
			let arm = max(abs(d.x), abs(d.y));
			let line = min(abs(d.x), abs(d.y));
			if (line < 1.2 && arm < R * 0.86) { c = vec3f(0.03); }
		}
		c = mix(c, vec3f(0.02), smoothstep(R - 1.6, R - 0.4, r));
	}
	return c;
}

// edge strength at a pixel. A line must be two pixels long across its normal: the next pixel and the one after both
// differ while the other side matches, so a lone sub-pixel facet or a speck of far geometry never draws.
fn edgeAt(ip: vec2i) -> f32 {
	let n0 = nb(ip);
	if (n0.w >= 2000.0 || n0.x >= 1.5 || n0.w <= 0.0) { return 0.0; }
	let d0 = n0.w;
	let nn = normalize(n0.xyz);
	var best = 0.0;
	for (var ax = 0; ax < 2; ax = ax + 1) {
		let st = select(vec2i(0, 1), vec2i(1, 0), ax == 0);
		let a1 = nb(ip + st); let a2 = nb(ip + st * 2);
		let b1 = nb(ip - st); let b2 = nb(ip - st * 2);
		let f1 = edgeFar(a1, d0); let f2 = edgeFar(a2, d0); let g1 = edgeFar(b1, d0); let g2 = edgeFar(b2, d0);
		let dep = max(min(f1, f2) * (1.0 - g1), min(g1, g2) * (1.0 - f1));
		let c1 = edgeTurn(a1, nn, d0); let c2 = edgeTurn(a2, nn, d0); let h1 = edgeTurn(b1, nn, d0);
		best = max(best, max(dep, min(c1, c2) * (1.0 - h1)));
	}
	return best;
}

@fragment fn fs(@builtin(position) fp: vec4f) -> @location(0) vec4f {
	let ip = vec2i(fp.xy);
	let c = textureLoad(colorTex, ip, 0);
	let bg = mix(F.bgTop.rgb, F.bgBot.rgb, clamp(fp.y * F.size.w, 0.0, 1.0));
	var o = c.rgb + (1.0 - c.a) * bg;

	// edge lines: real part boundaries, silhouettes and big creases only. Clutter ( dense greebles, vent grids ) draws nothing.
	let e0 = edgeAt(ip);
	if (e0 > 0.01) {
		var conn = 0.0; var crowd = 0.0;
		for (var yy = -2; yy <= 2; yy = yy + 1) {
			for (var xx = -2; xx <= 2; xx = xx + 1) {
				if (xx == 0 && yy == 0) { continue; }
				let on = select(0.0, 1.0, edgeAt(ip + vec2i(xx, yy)) > 0.5);
				crowd = crowd + on;
				if (abs(xx) <= 1 && abs(yy) <= 1) { conn = conn + on; }
			}
		}
		let keep = smoothstep(1.5, 2.5, conn) * (1.0 - smoothstep(9.0, 12.0, crowd));
		o = mix(o, F.edgeCol.rgb, e0 * keep * F.edgeCol.a);
	}

	// outlines: highlight ( problem ), hover, selected on top
	let m0 = mk(ip);
	o = outline(o, ringCov(ip, F.misc.w).b, m0.b, F.hl.rgb);
	o = outline(o, ringCov(ip, F.misc.z).g, m0.g, vec3f(1.0, 0.78, 0.62));
	o = outline(o, ringCov(ip, F.misc.y).r, m0.r, vec3f(1.0, 0.357, 0.122));

	o = marker(fp.xy, F.mk0, o);
	o = marker(fp.xy, F.mk1, o);
	// a fixed pattern ( not a moving one ) hides banding in the background gradient
	let nz = fract(52.9829189 * fract(dot(fp.xy, vec2f(0.06711056, 0.00583715))));
	o = o + (nz - 0.5) / 255.0;
	return vec4f(o, 1.0);
}
`;
