// Edge-aware a-trous denoiser ( albedo and normal guides, variance guided luminance weight ) and the display pass
// ( upsample, denoiser fade, exposure, tonemap, highlight rim, CG / CP symbols ).

export const DENOISE = /* wgsl */`
struct DP {
	camPos: vec4f,
	camRight: vec4f,   // xyz, w = pixel angle
	camUp: vec4f,
	camFwd: vec4f,
	res: vec4f,        // w, h, 1/w, 1/h
	info: vec4f,       // x step, y sigmaL, z normal power, w plane tolerance in pixels
};
@group(0) @binding(0) var<uniform> D: DP;
@group(0) @binding(1) var<storage, read> src: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> dst: array<vec4f>;
@group(0) @binding(3) var<storage, read> accum: array<vec4f>;
@group(0) @binding(4) var<storage, read> gAlb: array<vec4f>;
@group(0) @binding(5) var<storage, read> gNrm: array<vec4f>;

fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn albOf(i: u32) -> vec3f { return max(gAlb[i].rgb, vec3f(0.03)); }

fn rayDir(x: u32, y: u32) -> vec3f {
	let ndc = vec2f((f32(x) + 0.5) * D.res.z * 2.0 - 1.0, 1.0 - (f32(y) + 0.5) * D.res.w * 2.0);
	return normalize(D.camFwd.xyz + D.camRight.xyz * ndc.x + D.camUp.xyz * ndc.y);
}

// demodulate by albedo and estimate the spatial variance of the luminance ( 5x5, similar surface only )
@compute @workgroup_size(8, 8)
fn prep(@builtin(global_invocation_id) gid: vec3u) {
	let W = u32(D.res.x); let H = u32(D.res.y);
	if (gid.x >= W || gid.y >= H) { return; }
	let i = gid.y * W + gid.x;
	let n0 = gNrm[i].xyz; let z0 = gNrm[i].w;
	let c0 = accum[i].rgb / albOf(i);
	var m1 = 0.0; var m2 = 0.0; var cnt = 0.0;
	for (var dy = -2; dy <= 2; dy = dy + 1) {
		for (var dx = -2; dx <= 2; dx = dx + 1) {
			let x = i32(gid.x) + dx; let y = i32(gid.y) + dy;
			if (x < 0 || y < 0 || x >= i32(W) || y >= i32(H)) { continue; }
			let j = u32(y) * W + u32(x);
			if (dot(n0, gNrm[j].xyz) < 0.8 || abs(z0 - gNrm[j].w) > 0.05 * z0 + 1e-4) { continue; }
			let l = luma(accum[j].rgb / albOf(j));
			m1 = m1 + l; m2 = m2 + l * l; cnt = cnt + 1.0;
		}
	}
	let mean = m1 / max(cnt, 1.0);
	let v = max(m2 / max(cnt, 1.0) - mean * mean, 0.0);
	dst[i] = vec4f(c0, v);
}

@compute @workgroup_size(8, 8)
fn atrous(@builtin(global_invocation_id) gid: vec3u) {
	let W = u32(D.res.x); let H = u32(D.res.y);
	if (gid.x >= W || gid.y >= H) { return; }
	let i = gid.y * W + gid.x;
	let step = i32(D.info.x);
	let n0 = gNrm[i].xyz; let z0 = gNrm[i].w;
	let a0 = albOf(i);
	let s0 = src[i];
	let sky = dot(n0, n0) < 0.25;
	let dir0 = rayDir(gid.x, gid.y);
	let p0 = D.camPos.xyz + dir0 * z0;
	let pixW = D.camRight.w * z0;
	let tol = pixW * D.info.w * (1.0 + 0.5 * f32(step));
	// filtered variance at the centre
	var vf = 0.0; var vw = 0.0;
	for (var dy = -1; dy <= 1; dy = dy + 1) {
		for (var dx = -1; dx <= 1; dx = dx + 1) {
			let x = i32(gid.x) + dx; let y = i32(gid.y) + dy;
			if (x < 0 || y < 0 || x >= i32(W) || y >= i32(H)) { continue; }
			let k = select(select(1.0, 0.5, abs(dx) + abs(dy) == 1), 0.25, abs(dx) + abs(dy) == 0);
			let w = select(select(0.25, 0.125, abs(dx) + abs(dy) == 1), 0.0625 * 4.0, abs(dx) + abs(dy) == 0);
			vf = vf + src[u32(y) * W + u32(x)].a * w; vw = vw + w;
			let _u = k;
		}
	}
	vf = vf / max(vw, 1e-6);
	let l0 = luma(s0.rgb);
	let sigL = D.info.y * sqrt(max(vf, 0.0)) + 1e-3;
	var kern = array<f32, 3>(0.375, 0.25, 0.0625);
	var sum = vec3f(0.0); var sumV = 0.0; var sumW = 0.0;
	for (var dy = -2; dy <= 2; dy = dy + 1) {
		for (var dx = -2; dx <= 2; dx = dx + 1) {
			let x = i32(gid.x) + dx * step; let y = i32(gid.y) + dy * step;
			if (x < 0 || y < 0 || x >= i32(W) || y >= i32(H)) { continue; }
			let j = u32(y) * W + u32(x);
			let h = kern[u32(abs(dx))] * kern[u32(abs(dy))];
			var w = h;
			if (j != i) {
				let n1 = gNrm[j].xyz; let z1 = gNrm[j].w;
				let sky1 = dot(n1, n1) < 0.25;
				if (sky != sky1) { continue; }
				if (!sky) {
					let wn = pow(max(dot(n0, n1), 0.0), D.info.z);
					let p1 = D.camPos.xyz + rayDir(u32(x), u32(y)) * z1;
					let wz = exp(-abs(dot(n0, p1 - p0)) / max(tol, 1e-6));
					let wa = exp(-dot(abs(a0 - albOf(j)), vec3f(1.0)) * 5.0);
					let s1 = src[j];
					let wl = exp(-abs(l0 - luma(s1.rgb)) / sigL);
					w = h * wn * wz * wa * wl;
				} else {
					w = h * exp(-abs(l0 - luma(src[j].rgb)) / sigL);
				}
			}
			let s1 = src[j];
			sum = sum + w * s1.rgb; sumV = sumV + w * w * s1.a; sumW = sumW + w;
		}
	}
	let inv = 1.0 / max(sumW, 1e-6);
	dst[i] = vec4f(sum * inv, sumV * inv * inv);
}
`;

export const DISPLAY = /* wgsl */`
struct DispP {
	size: vec4f,       // output w, h, internal w, internal h
	grade: vec4f,      // exposure ( linear multiplier ), denoise weight, tonemap ( 0 AgX, 1 ACES, 2 none ), time
	hl: vec4f,         // rim colour rgb, pulse 0..1
	mk0: vec4f,        // x, y ( output pixels ), visible, type ( 0 CG, 1 CP )
	mk1: vec4f,
	misc: vec4f,       // x marker radius px, y rim width px, z highlight active, w vignette
};
@group(0) @binding(0) var<uniform> U: DispP;
@group(0) @binding(1) var<storage, read> accum: array<vec4f>;
@group(0) @binding(2) var<storage, read> den: array<vec4f>;
@group(0) @binding(3) var<storage, read> gAlb: array<vec4f>;
@group(0) @binding(4) var<storage, read> hlMask: array<u32>;

struct VOut { @builtin(position) pos: vec4f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> VOut {
	var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
	var o: VOut;
	o.pos = vec4f(p[vi], 0.0, 1.0);
	return o;
}

fn agxContrast(x: vec3f) -> vec3f {
	let x2 = x * x; let x4 = x2 * x2;
	return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
fn agx(c0: vec3f) -> vec3f {
	let toRec2020 = mat3x3f(vec3f(0.6274, 0.0691, 0.0164), vec3f(0.3293, 0.9195, 0.0880), vec3f(0.0433, 0.0113, 0.8956));
	let fromRec2020 = mat3x3f(vec3f(1.6605, -0.1246, -0.0182), vec3f(-0.5876, 1.1329, -0.1006), vec3f(-0.0728, -0.0083, 1.1187));
	let inset = mat3x3f(vec3f(0.856627153315983, 0.137318972929847, 0.11189821299995), vec3f(0.0951212405381588, 0.761241990602591, 0.0767994186031903), vec3f(0.0482516061458583, 0.101439036467562, 0.811302368396859));
	let outset = mat3x3f(vec3f(1.1271005818144368, -0.1413297634984383, -0.14132976349843826), vec3f(-0.11060664309660323, 1.157823702216272, -0.11060664309660294), vec3f(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405));
	var c = inset * (toRec2020 * c0);
	c = max(c, vec3f(1e-10));
	c = log2(c);
	c = (c - (-12.47393)) / (4.026069 - (-12.47393));
	c = clamp(c, vec3f(0.0), vec3f(1.0));
	c = agxContrast(c);
	c = outset * c;
	c = pow(max(c, vec3f(0.0)), vec3f(2.2));
	c = fromRec2020 * c;
	return clamp(c, vec3f(0.0), vec3f(1.0));
}
fn aces(c: vec3f) -> vec3f {
	let a = mat3x3f(vec3f(0.59719, 0.07600, 0.02840), vec3f(0.35458, 0.90834, 0.13383), vec3f(0.04823, 0.01566, 0.83777));
	let b = mat3x3f(vec3f(1.60475, -0.10208, -0.00327), vec3f(-0.53108, 1.10813, -0.07276), vec3f(-0.07367, -0.00605, 1.07602));
	let v = a * c;
	let r = (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081);
	return clamp(b * r, vec3f(0.0), vec3f(1.0));
}
fn srgb(c: vec3f) -> vec3f {
	let lo = c * 12.92;
	let hi = 1.055 * pow(max(c, vec3f(0.0)), vec3f(1.0 / 2.4)) - 0.055;
	return select(hi, lo, c <= vec3f(0.0031308));
}

fn iw() -> u32 { return u32(U.size.z); }
fn ih() -> u32 { return u32(U.size.w); }

fn sampleBuf(useDen: bool, q: vec2f, albCl: bool) -> vec3f {
	let W = iw(); let H = ih();
	let f = floor(q);
	let t = q - f;
	var r = vec3f(0.0);
	for (var k = 0u; k < 4u; k = k + 1u) {
		let ox = i32(k & 1u); let oy = i32(k >> 1u);
		let x = clamp(i32(f.x) + ox, 0, i32(W) - 1);
		let y = clamp(i32(f.y) + oy, 0, i32(H) - 1);
		let w = select(1.0 - t.x, t.x, ox == 1) * select(1.0 - t.y, t.y, oy == 1);
		let i = u32(y) * W + u32(x);
		if (useDen) { r = r + w * den[i].rgb * max(gAlb[i].rgb, vec3f(0.03)); } else { r = r + w * accum[i].rgb; }
	}
	return r;
}

fn idAt(x: i32, y: i32) -> u32 {
	let W = i32(iw()); let H = i32(ih());
	if (x < 0 || y < 0 || x >= W || y >= H) { return 0u; }
	return bitcast<u32>(gAlb[u32(y) * iw() + u32(x)].w);
}
fn isHl(id: u32) -> bool { return id != 0u && hlMask[id] != 0u; }

fn marker(frag: vec2f, mk: vec4f, base: vec3f) -> vec3f {
	if (mk.z < 0.5) { return base; }
	let d = frag - mk.xy;
	let R = U.misc.x;
	let r = length(d);
	if (r > R + 3.0) { return base; }
	var c = base;
	let halo = smoothstep(R + 3.0, R + 1.0, r);
	c = mix(c, vec3f(1.0), halo * 0.85);
	if (r <= R) {
		if (mk.w < 0.5) {
			// CG: quartered disc, opposite quadrants black
			let black = (d.x * d.y) > 0.0;
			c = select(vec3f(0.97), vec3f(0.02), black);
		} else {
			// CP: orange disc with a cross
			c = vec3f(0.95, 0.36, 0.08);
			let arm = max(abs(d.x), abs(d.y));
			let line = min(abs(d.x), abs(d.y));
			if (line < 1.2 && arm < R * 0.86) { c = vec3f(0.03); }
		}
		let ring = smoothstep(R - 1.6, R - 0.4, r);
		c = mix(c, vec3f(0.02), ring);
	}
	return c;
}

@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
	let scale = vec2f(U.size.z / U.size.x, U.size.w / U.size.y);
	let q = (pos.xy) * scale - vec2f(0.5);
	var c = sampleBuf(false, q, false);
	let wd = U.grade.y;
	if (wd > 0.001) {
		let d = sampleBuf(true, q, true);
		c = mix(c, d, wd);
	}
	c = c * U.grade.x;
	var o: vec3f;
	if (U.grade.z < 0.5) { o = agx(c); } else if (U.grade.z < 1.5) { o = aces(c); } else { o = clamp(c, vec3f(0.0), vec3f(1.0)); }
	o = srgb(o);

	// vignette
	let uv = pos.xy / U.size.xy * 2.0 - 1.0;
	o = o * (1.0 - U.misc.w * dot(uv, uv) * 0.5);

	// highlight rim, from the part id buffer
	if (U.misc.z > 0.5) {
		let ix = i32(floor(pos.x * scale.x)); let iy = i32(floor(pos.y * scale.y));
		let here = isHl(idAt(ix, iy));
		let rr = max(1, i32(round(U.misc.y * scale.x)));
		var edge = false;
		for (var k = 0; k < 8; k = k + 1) {
			let a = f32(k) * 0.785398;
			let nx = ix + i32(round(cos(a) * f32(rr))); let ny = iy + i32(round(sin(a) * f32(rr)));
			let nid = idAt(nx, ny);
			if (isHl(nid) != here) { edge = true; }
		}
		let pulse = 0.55 + 0.45 * U.hl.w;
		if (here && edge) { o = mix(o, U.hl.rgb, 0.9 * pulse); }
		else if (!here && edge) { o = mix(o, U.hl.rgb, 0.35 * pulse); }
		else if (here) { o = mix(o, U.hl.rgb, 0.07 * pulse); }
	}

	o = marker(pos.xy, U.mk0, o);
	o = marker(pos.xy, U.mk1, o);

	// 8 bit dither
	let n = fract(52.9829189 * fract(dot(pos.xy, vec2f(0.06711056, 0.00583715))));
	o = o + (n - 0.5) / 255.0;
	return vec4f(o, 1.0);
}
`;
