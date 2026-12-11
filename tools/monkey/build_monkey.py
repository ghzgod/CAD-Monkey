# Builds the capuchin: skin-modifier body from a joint graph, armature, heat weights, UVs, baked maps.
#   Blender -b -P tools/monkey/build_monkey.py
# Output: tools/monkey/work/capuchin_base.blend, textures in tools/monkey/work/ (albedo, normal, orm,
# fur, furdir). author_actions.py adds the actions and exports the glb.
import bpy
import bmesh
import math
import os
import sys
from mathutils import Vector
import numpy as np
import json

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import rig_def  # noqa: E402 (Blender runs this file directly; the path insert must come first)

WORK = os.path.join(HERE, "work")
os.makedirs(WORK, exist_ok=True)
TEX = 2048
FURTEX = 1024

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

# ------------------------------------------------------------------ joint graph -> skin mesh
G = {}  # name -> (pos, radius)
E = []  # edges
SMALL = ("hd", "ft", "wr", "an")


def v(name, pos, r):
    if name[:2] in SMALL:
        r *= 1.15
    elif name.startswith("tail"):
        r *= 1.1
    else:
        r *= 1.28
    G[name] = (pos, r)


def e(a, b):
    E.append((a, b))


v("rump", (0, 0.175, 0.215), 0.050)
v("lumbar", (0, 0.085, 0.222), 0.047)
v("belly", (0, -0.02, 0.228), 0.048)
v("chest", (0, -0.10, 0.238), 0.052)
v("neck", (0, -0.158, 0.262), 0.036)
v("nape", (0, -0.192, 0.278), 0.030)
e("rump", "lumbar")
e("lumbar", "belly")
e("belly", "chest")
e("chest", "neck")
e("neck", "nape")
for s, sx in (("L", 1), ("R", -1)):
    v("sh" + s, (0.052 * sx, -0.108, 0.214), 0.027)
    v("el" + s, (0.070 * sx, -0.100, 0.125), 0.018)
    v("wr" + s, (0.070 * sx, -0.124, 0.036), 0.0125)
    v("hd" + s, (0.070 * sx, -0.150, 0.014), 0.012)
    e("chest", "sh" + s)
    e("sh" + s, "el" + s)
    e("el" + s, "wr" + s)
    e("wr" + s, "hd" + s)
    v("hip" + s, (0.050 * sx, 0.165, 0.200), 0.031)
    v("kn" + s, (0.065 * sx, 0.125, 0.115), 0.022)
    v("an" + s, (0.065 * sx, 0.170, 0.040), 0.0135)
    v("ft" + s, (0.065 * sx, 0.125, 0.012), 0.012)
    e("rump", "hip" + s)
    e("hip" + s, "kn" + s)
    e("kn" + s, "an" + s)
    e("an" + s, "ft" + s)
TR = [0.021, 0.019, 0.0165, 0.0145, 0.013, 0.0115, 0.0095]
for i, p in enumerate(rig_def.TAIL_PTS):
    v("tail%d" % i, p, TR[i])
    e("rump" if i == 0 else "tail%d" % (i - 1), "tail%d" % i)

GROUPS = {"main": [], "tail": [], "digits": []}


def grp(n):
    if n.startswith("tail"):
        return "tail"
    return "main"


def build_skin(names, edges, root, label, levels=2):
    bm = bmesh.new()
    skin = bm.verts.layers.skin.verify()
    bv = {}
    for n in names:
        p, r = G[n]
        x = bm.verts.new(p)
        x[skin].radius = (r, r)
        bv[n] = x
    bv[root][skin].use_root = True
    for a_, b_ in edges:
        bm.edges.new((bv[a_], bv[b_]))
    me_ = bpy.data.meshes.new(label)
    bm.to_mesh(me_)
    bm.free()
    ob = bpy.data.objects.new(label, me_)
    scene.collection.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    sk_ = ob.modifiers.new("Skin", "SKIN")
    sk_.branch_smoothing = 0.55
    sk_.use_smooth_shade = True
    su_ = ob.modifiers.new("Sub", "SUBSURF")
    su_.levels = levels
    su_.render_levels = levels
    for m_ in ("Skin", "Sub"):
        bpy.ops.object.modifier_apply(modifier=m_)
    ob.select_set(False)
    return ob


digit_names = {n for n in G if n[:2] in ("fi", "th", "to", "ha")}
main_names = [n for n in G if not n.startswith("tail") and n not in digit_names]
main_edges = [(a_, b_) for a_, b_ in E if a_ in main_names and b_ in main_names]
body = build_skin(main_names, main_edges, "rump", "Capuchin")
v("tailroot", (0, 0.150, 0.224), 0.0275 * 1.1)
tail_names = ["tailroot"] + [n for n in G if n.startswith("tail") and n != "tailroot"]
tail_edges = [("tailroot", "tail0")] + [
    (a_, b_) for a_, b_ in E if a_.startswith("tail") and b_.startswith("tail")
]
tl = build_skin(tail_names, tail_edges, "tailroot", "Tail")


def build_chain(label, pts, radii):
    """A tapered digit: skin-modifier tube along pts (first point inside the palm or sole)."""
    names = []
    for i, (pp, rr) in enumerate(zip(pts, radii)):
        G["%s_%d" % (label, i)] = (pp, rr)
        names.append("%s_%d" % (label, i))
    return build_skin(names, list(zip(names[:-1], names[1:])), names[0], label, 1)


extra = [tl]
PALMS = []
for s_, sx in (("L", 1), ("R", -1)):
    # four fingers: base inside the palm, knuckle, middle joint, tip
    for k, x in enumerate((0.0585, 0.0680, 0.0775, 0.0870)):
        ln = (0.94, 1.08, 1.0, 0.82)[k]
        ys = [-0.146, -0.158, -0.158 - 0.014 * ln, -0.158 - 0.030 * ln]
        pts = [
            (x * sx, ys[0], 0.0080),
            (x * sx, ys[1], 0.0072),
            (x * sx, ys[2], 0.0062),
            (x * sx, ys[3], 0.0046),
        ]
        extra.append(
            build_chain("Fing%d%s" % (k, s_), pts, [0.0044, 0.0049, 0.0042, 0.0032])
        )
    thumb = [
        (0.056 * sx, -0.136, 0.0125),
        (0.050 * sx, -0.148, 0.0105),
        (0.044 * sx, -0.160, 0.0085),
        (0.038 * sx, -0.172, 0.0065),
    ]
    extra.append(build_chain("Thumb" + s_, thumb, [0.0056, 0.0058, 0.0048, 0.0036]))
    PALMS.append(("Palm" + s_, (0.0725 * sx, -0.138, 0.0105), 0.010, (1.5, 1.9, 0.72)))
    # four toes and an opposable hallux, longer than the old stubs
    for k, x in enumerate((0.0560, 0.0640, 0.0720, 0.0800)):
        ln = (0.95, 1.08, 1.0, 0.8)[k]
        ys = [0.124, 0.114, 0.114 - 0.013 * ln, 0.114 - 0.028 * ln]
        pts = [
            (x * sx, ys[0], 0.0082),
            (x * sx, ys[1], 0.0070),
            (x * sx, ys[2], 0.0060),
            (x * sx, ys[3], 0.0046),
        ]
        extra.append(
            build_chain("Toe%d%s" % (k, s_), pts, [0.0046, 0.0051, 0.0044, 0.0034])
        )
    hall = [
        (0.052 * sx, 0.120, 0.0125),
        (0.047 * sx, 0.108, 0.0105),
        (0.042 * sx, 0.096, 0.0085),
        (0.038 * sx, 0.084, 0.0068),
    ]
    extra.append(build_chain("Hallux" + s_, hall, [0.0062, 0.0064, 0.0052, 0.0040]))
    PALMS.append(("Sole" + s_, (0.0675 * sx, 0.1235, 0.0090), 0.010, (1.7, 2.0, 0.72)))
bpy.context.view_layer.objects.active = body
body.select_set(True)
bpy.ops.object.shade_smooth()

# ------------------------------------------------------------------ head: a real UV-sphere mesh sculpted to a capuchin face
# Head frame: centre HC, the face looks toward -Y (Blender), up is +Z. Round cranium, short flat face, the muzzle
# protruding about 15 percent of head length, brow ridge over forward-facing eyes in shallow sockets.
HC = Vector((0.0, -0.222, 0.295))
EYE_X, EYE_Z = 0.0135, 0.006
EYES_ON = False
HR = (0.040, 0.046, 0.044)  # cranium radii x, y, z


def gauss(x, c, w):
    return math.exp(-(((x - c) / w) ** 2))


def sstep_(a, b, x):
    if a == b:
        return 0.0 if x < a else 1.0
    t = max(0.0, min(1.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def head_point(d):
    """Surface point (relative to HC) for the unit direction d of the base sphere."""
    dx, dy, dz = d
    front = sstep_(0.15, 0.85, -dy)  # 0 back .. 1 face
    x = HR[0] * dx
    y = HR[1] * dy
    z = HR[2] * dz
    # lower face: a short flat muzzle block rather than a tube
    mz = gauss(dz, -0.42, 0.34) * gauss(dx, 0.0, 0.42) * front
    y -= 0.0145 * mz
    x *= 1.0 - 0.18 * mz
    z -= 0.004 * mz
    # chin and jaw tuck
    z += 0.003 * sstep_(-0.55, -0.95, dz) * front
    # cheeks swell sideways
    ch = gauss(dz, -0.25, 0.4) * sstep_(0.2, 0.7, abs(dx)) * (1.0 - 0.5 * front)
    x *= 1.0 + 0.10 * ch
    # flatten the face plane between the eyes and the mouth
    y += 0.003 * front * gauss(dx, 0.0, 0.5) * gauss(dz, 0.0, 0.5)
    # brow ridge
    br = gauss(dz, 0.30, 0.11) * front * gauss(dx, 0.0, 0.62)
    y -= 0.0045 * br
    z += 0.001 * br
    # eye sockets
    for sx_ in (-1, 1):
        eg = gauss(dx, 0.33 * sx_, 0.17) * gauss(dz, 0.10, 0.17) * front
        y += 0.0042 * eg
    # eyelids: a soft opening pushed back, ringed by raised upper and lower lids that overlap the eyeball edge
    if EYES_ON:
        for sx_ in (-1, 1):
            rx = (x - EYE_X * sx_) / 1.3
            rz = z - EYE_Z
            r = math.hypot(rx, rz)
            y += 0.0034 * sstep_(0.0062, 0.0036, r) * front
            y -= gauss(r, 0.0066, 0.0019) * (0.0019 if rz > 0 else 0.0012) * front
    # nose bridge ridge, small and flat
    nb = gauss(dx, 0.0, 0.16) * gauss(dz, -0.12, 0.2) * front
    y -= 0.0025 * nb
    return Vector((x, y, z))


EYE_R = 0.0058
# surface depth where the eye sits (lids off), found by sampling the sphere around the eye position
_best = None
for _a in range(0, 400):
    for _b in range(0, 200):
        _dx = 0.2 + 0.0015 * _a
        _dz = -0.1 + 0.0025 * _b
        _q = 1 - _dx * _dx - _dz * _dz
        if _q <= 0.1:
            continue
        _p = head_point((_dx, -math.sqrt(_q), _dz))
        _d = math.hypot(_p.x - EYE_X, _p.z - EYE_Z)
        if _best is None or _d < _best[0]:
            _best = (_d, _p.y)
EYE_Y0 = _best[1]
EYES_ON = True
bmh = bmesh.new()
bmesh.ops.create_uvsphere(bmh, u_segments=72, v_segments=44, radius=1.0)
_zone = [
    f
    for f in bmh.faces
    if f.calc_center_median().normalized().y < -0.55
    and abs(f.calc_center_median().normalized().z) < 0.8
]
_ed = list({e_ for f in _zone for e_ in f.edges})
bmesh.ops.subdivide_edges(bmh, edges=_ed, cuts=1, use_grid_fill=True)
for vv in bmh.verts:
    d = vv.co.normalized()
    vv.co = HC + head_point((d.x, d.y, d.z))
meh = bpy.data.meshes.new("Head")
bmh.to_mesh(meh)
bmh.free()
head = bpy.data.objects.new("Head", meh)
scene.collection.objects.link(head)
head.select_set(False)
hv = [vv.co.copy() for vv in meh.vertices]
HBOX = (
    Vector((min(c.x for c in hv), min(c.y for c in hv), min(c.z for c in hv))),
    Vector((max(c.x for c in hv), max(c.y for c in hv), max(c.z for c in hv))),
)
EYE_C = [
    Vector((EYE_X * sx_, HC.y + EYE_Y0 - 0.0020 + EYE_R, HC.z + EYE_Z))
    for sx_ in (1, -1)
]
EAR_C = [Vector((0.0385 * sx_, HC.y + 0.006, HC.z - 0.004)) for sx_ in (1, -1)]


def blob(name, loc, rad, scale=(1, 1, 1), seg=16):
    bpy.ops.mesh.primitive_uv_sphere_add(
        segments=seg, ring_count=seg // 2 + 1, radius=rad, location=loc
    )
    o = bpy.context.active_object
    o.name = name
    o.scale = scale
    bpy.ops.object.transform_apply(scale=True)
    bpy.ops.object.shade_smooth()
    return o


parts = [head]
eyes = []
for c in EYE_C:
    eyes.append(blob("eye", c, EYE_R, seg=40))
for c in EAR_C:
    parts.append(blob("ear", c, 0.0115, (0.38, 0.85, 1.0), seg=18))
# every eye vertex must sit inside the head bounds (no floating eyeballs)
for o in eyes:
    for vv in o.data.vertices:
        w = o.matrix_world @ vv.co
        assert all(HBOX[0][i] - 1e-6 <= w[i] <= HBOX[1][i] + 1e-6 for i in range(3)), (
            "eye vertex outside head",
            tuple(w),
        )
parts += eyes
for nm, loc, rad, sc in PALMS:
    parts.append(blob(nm, loc, rad, sc, seg=20))
for p in parts + extra:
    p.select_set(True)
body.select_set(True)
bpy.context.view_layer.objects.active = body
bpy.ops.object.join()
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.mesh.remove_doubles(threshold=0.0002)
bpy.ops.object.mode_set(mode="OBJECT")
me = body.data
me.update()
_g = [(c.x, c.z, -c.y) for c in (HBOX[0], HBOX[1])]
META = {
    "headBox": [[min(a[k], b[k]) for k in range(3)] for a, b in [(_g[0], _g[1])]]
    + [[max(a[k], b[k]) for k in range(3)] for a, b in [(_g[0], _g[1])]],
    "eyes": [{"center": [c.x, c.z, -c.y], "radius": EYE_R} for c in EYE_C],
    "note": "glTF space (x, up, forward)",
}
for d_ in (WORK, os.path.join(HERE, "..", "..", "public", "models", "monkey")):
    with open(os.path.join(d_, "head_check.json"), "w") as fh:
        json.dump(META, fh)

# ------------------------------------------------------------------ armature
arm_data = bpy.data.armatures.new("CapuchinRig")
arm = bpy.data.objects.new("CapuchinRig", arm_data)
scene.collection.objects.link(arm)
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode="EDIT")
B = rig_def.bones()
for name, parent, h, t in B:
    eb = arm_data.edit_bones.new(name)
    eb.head = h
    eb.tail = t
for name, parent, h, t in B:
    if parent:
        arm_data.edit_bones[name].parent = arm_data.edit_bones[parent]
bpy.ops.object.mode_set(mode="OBJECT")

# ------------------------------------------------------------------ weights (heat), then cleanup
bpy.ops.object.select_all(action="DESELECT")
body.select_set(True)
arm.select_set(True)
bpy.context.view_layer.objects.active = arm
bpy.ops.object.parent_set(type="ARMATURE_AUTO")
bpy.context.view_layer.objects.active = body
bpy.ops.object.select_all(action="DESELECT")
body.select_set(True)
bpy.ops.object.vertex_group_limit_total(group_select_mode="ALL", limit=4)
bpy.ops.object.vertex_group_normalize_all(group_select_mode="ALL", lock_active=False)

bone_seg = {n: (Vector(h), Vector(t)) for n, p, h, t in B}


def seg_dist(p, a, b):
    ab = b - a
    k = max(0.0, min(1.0, (p - a).dot(ab) / max(ab.length_squared, 1e-9)))
    return (p - (a + ab * k)).length


vg_idx = {g.index: g.name for g in body.vertex_groups}
empty = 0
for vert in me.vertices:
    tot = sum(g.weight for g in vert.groups)
    if tot < 0.5:
        empty += 1
        best = min(bone_seg, key=lambda n: seg_dist(vert.co, *bone_seg[n]))
        body.vertex_groups[best].add([vert.index], 1.0, "REPLACE")
print("WEIGHT_FALLBACK", empty, "of", len(me.vertices))


# ------------------------------------------------------------------ per-vertex material data
def sstep(a, b, x):
    if a == b:
        return 0.0 if x < a else 1.0
    t = max(0.0, min(1.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def lerp3(a, b, t):
    return tuple(a[i] + (b[i] - a[i]) * t for i in range(3))


def s2l(c):
    return tuple(
        (x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4) for x in c
    )


def hash3(x, y, z):
    h = math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453
    return h - math.floor(h)


def vnoise(p, f):
    x, y, z = p[0] * f, p[1] * f, p[2] * f
    xi, yi, zi = math.floor(x), math.floor(y), math.floor(z)
    fx, fy, fz = x - xi, y - yi, z - zi
    fx, fy, fz = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy), fz * fz * (3 - 2 * fz)

    def c(i, j, k):
        return hash3(xi + i, yi + j, zi + k)

    a = c(0, 0, 0) * (1 - fx) + c(1, 0, 0) * fx
    b = c(0, 1, 0) * (1 - fx) + c(1, 1, 0) * fx
    cc = c(0, 0, 1) * (1 - fx) + c(1, 0, 1) * fx
    d = c(0, 1, 1) * (1 - fx) + c(1, 1, 1) * fx
    return (a * (1 - fy) + b * fy) * (1 - fz) + (cc * (1 - fy) + d * fy) * fz


BROWN = (0.30, 0.19, 0.10)
DARK = (0.13, 0.09, 0.06)
CREAM = (0.80, 0.70, 0.53)
CAP = (0.06, 0.045, 0.035)
PEACH = (0.72, 0.55, 0.45)
DSKIN = (0.20, 0.135, 0.115)
PALM = (0.44, 0.31, 0.27)
TAILC = (0.15, 0.10, 0.065)


def fam(name):
    return name.rsplit("_", 1)[0]


albedo = me.color_attributes.new("albedo", "FLOAT_COLOR", "POINT")
furp = me.color_attributes.new("furp", "FLOAT_COLOR", "POINT")
furd = me.color_attributes.new("furdir", "FLOAT_COLOR", "POINT")
rough = me.color_attributes.new("rough", "FLOAT_COLOR", "POINT")
FUR_MAX = 0.045
stats = {}
for vert in me.vertices:
    p = vert.co
    ws = sorted(((g.weight, vg_idx[g.group]) for g in vert.groups), reverse=True)
    dom = ws[0][1]
    f = fam(dom)
    arm_or_leg_w = sum(w for w, n in ws if fam(n) in ("upperarm", "clavicle"))
    n_ = (p[0], p[1], p[2])
    nz = vnoise(n_, 90) * 0.5 + vnoise(n_, 330) * 0.5
    # base colour
    col = BROWN
    if f.startswith("tail"):
        col = lerp3(TAILC, BROWN, 0.25 + 0.2 * sstep(0.5, 0.55, p[1]))
    elif f in ("forearm", "thigh", "shin"):
        col = DARK
    # pale shoulders and chest: cream mantle
    mantle = sstep(-0.075, -0.125, p[1]) * sstep(0.12, 0.18, p[2])
    if f in ("upperarm", "clavicle"):
        mantle = max(mantle, 0.9 * sstep(0.15, 0.19, p[2]))
    if f in ("neck",):
        mantle = 1.0
    cream_amt = mantle
    if f in ("forearm", "hand", "fingers", "thumb"):
        cream_amt *= 0.0 if p[2] < 0.07 else 0.5
    col = lerp3(col, CREAM, cream_amt)
    furlen, dens, rgh = 0.55, 1.0, 0.82
    if f in ("thigh", "shin"):
        furlen = 0.5
    if f.startswith("tail"):
        furlen = 0.34
    if f in ("upperarm", "clavicle", "neck"):
        furlen = 0.65
    # head, in head-local coordinates (u): cap, bare face disc, eyes, nostrils, mouth, ears
    u = p - HC
    face = 0.0
    hd_e = (u.x / 0.052) ** 2 + (u.y / 0.058) ** 2 + (u.z / 0.054) ** 2
    if hd_e < 1.0 and p[1] < -0.178:
        hx = abs(u.x)
        # hood: dark cap from the brow back over the crown, dipping to a widow's peak on the forehead
        bz = 0.020 - 0.013 * math.exp(-((hx / 0.011) ** 2))
        bz = bz + (-0.016 - bz) * sstep(-0.016, 0.004, u.y)
        cap = sstep(bz - 0.003, bz + 0.003, u.z)
        col = lerp3(CREAM, CAP, cap)
        furlen = 0.30 + 0.25 * (1 - cap)
        # bare peach-tan face disc around the eyes, nose and mouth
        face = (
            sstep(-0.026, -0.0295, u.y)
            * (1 - cap)
            * (1 - sstep(0.0215, 0.0245, hx))
            * sstep(-0.0455, -0.0425, u.z)
        )
        col = lerp3(col, PEACH, face)
        # fur fades out over about 3 mm, leaving a few short sparse hairs at the edge
        furlen = furlen * (1 - face) * 0.7
        dens = (1.0 - face) * 0.8
        rgh = 0.82 - 0.22 * face
        # darker lids ring the eyes
        for ec in EYE_C:
            de = (p - ec).length
            lid = sstep(EYE_R * 3.4, EYE_R * 1.3, de) * sstep(-0.026, -0.036, u.y)
            col = lerp3(col, (0.60, 0.45, 0.37), 0.35 * lid)
        # nostrils: small, wide-set, facing sideways
        dn = math.hypot(hx - 0.0085, (u.y + 0.0455) * 0.9, (u.z + 0.0185) * 1.25)
        if dn < 0.0042 and u.y < -0.036:
            col = (0.055, 0.035, 0.03)
            furlen, dens, rgh = 0.0, 0.0, 0.5
        # mouth line
        if (
            u.y < -0.034
            and hx < 0.016
            and abs(u.z + 0.0285 + 0.0012 * (hx / 0.016) ** 2) < 0.0013
        ):
            col = lerp3(col, (0.16, 0.08, 0.07), 0.85)
            furlen = 0.0
    for ec in EYE_C:
        rel = p - ec
        if abs(rel.length - EYE_R) < 0.0004:
            # iris, pupil and sclera by the angle from the gaze axis (straight ahead, -Y)
            cs = -rel.y / rel.length
            if cs > 0.965:
                col = (0.012, 0.008, 0.006)
            elif cs > 0.74:
                t_ = (cs - 0.74) / 0.225
                col = lerp3(
                    (0.11, 0.05, 0.02), (0.42, 0.22, 0.07), math.sin(t_ * 2.6) ** 2
                )
            else:
                col = (0.60, 0.53, 0.44)
            furlen, dens, rgh = 0.0, 0.0, 0.04
    for ec in EAR_C:
        de = math.hypot((p[0] - ec.x) * 2.4, (p[1] - ec.y) * 1.1, p[2] - ec.z)
        if de < 0.0125:
            col = lerp3(col, (0.42, 0.30, 0.26), 0.7)
            furlen = min(furlen, 0.16)
            dens = 0.7
    # five dark digits on every hand and foot
    in_hand = p[1] < -0.128 and p[2] < 0.030 and abs(p[0]) > 0.035
    in_foot = 0.082 < p[1] < 0.140 and p[2] < 0.030 and abs(p[0]) > 0.030
    if (
        in_hand
        or in_foot
        or f in ("fingers", "thumb", "toes", "hallux", "hand", "foot")
    ):
        col = lerp3(col, DSKIN, 0.9)
        col = lerp3(col, PALM, 0.85 * sstep(0.0085, 0.0055, p[2]))
        furlen, dens, rgh = 0.05, 0.3, 0.6
    # tail tip fades pale-brown
    mot = 0.88 + 0.24 * nz
    if face > 0.5:
        mot = 1.0
    col = tuple(max(0.0, min(1.0, c * mot)) for c in col)
    albedo.data[vert.index].color = (*s2l(col), 1.0)
    # fur direction
    pr = [(bone_seg[n]) for _, n in ws[:1]][0]
    base = (pr[1] - pr[0]).normalized()
    if f in rig_def.FUR_SIGN or dom in rig_def.FUR_SIGN:
        base = -base
    d = (base + Vector((0, 0, -0.35))).normalized()
    nrm = vert.normal
    d = d - nrm * d.dot(nrm)
    if d.length < 1e-4:
        d = base
    d.normalize()
    furd.data[vert.index].color = (
        d.x * 0.5 + 0.5,
        d.y * 0.5 + 0.5,
        d.z * 0.5 + 0.5,
        1.0,
    )
    clump = 0.85 + 0.3 * vnoise(n_, 140)
    furp.data[vert.index].color = (
        max(0, min(1, furlen * clump)),
        dens,
        0.5 + 0.5 * (0.6 + 0.4 * nz),
        1.0,
    )
    rough.data[vert.index].color = (rgh, rgh, rgh, 1.0)

# ------------------------------------------------------------------ UVs
bpy.context.view_layer.objects.active = body
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.uv.smart_project(angle_limit=math.radians(70), island_margin=0.004)
bpy.ops.uv.average_islands_scale()
bpy.ops.uv.pack_islands(margin=0.004)
bpy.ops.object.mode_set(mode="OBJECT")
me.calc_loop_triangles()
print("TRIS", len(me.loop_triangles), "VERTS", len(me.vertices))

# ------------------------------------------------------------------ bake
scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = 1
scene.cycles.use_denoising = False
scene.cycles.bake_type = "EMIT"


def new_image(name, size, noncolor):
    img = bpy.data.images.new(name, size, size, alpha=False)
    img.colorspace_settings.name = "Non-Color" if noncolor else "sRGB"
    return img


def bake_attr(attr, name, size, noncolor):
    mat = bpy.data.materials.new("bake_" + name)
    mat.use_nodes = True
    nt = mat.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    ca = nt.nodes.new("ShaderNodeVertexColor")
    ca.layer_name = attr
    tn = nt.nodes.new("ShaderNodeTexImage")
    img = new_image(name, size, noncolor)
    tn.image = img
    nt.links.new(ca.outputs["Color"], em.inputs["Color"])
    nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
    nt.nodes.active = tn
    body.data.materials.clear()
    body.data.materials.append(mat)
    bpy.ops.object.bake(type="EMIT", margin=10, margin_type="EXTEND", use_clear=True)
    return img


body.select_set(True)
imgs = {}
imgs["albedo"] = bake_attr("albedo", "albedo", TEX, False)
imgs["rough"] = bake_attr("rough", "rough", TEX, True)
imgs["fur"] = bake_attr("furp", "fur", FURTEX, True)
imgs["furdir"] = bake_attr("furdir", "furdir", FURTEX, True)

# normal map: skin / fur grain bump baked as tangent-space normals
mat = bpy.data.materials.new("bake_normal")
mat.use_nodes = True
nt = mat.node_tree
bsdf = nt.nodes["Principled BSDF"]
nz = nt.nodes.new("ShaderNodeTexNoise")
nz.inputs["Scale"].default_value = 900
nz.inputs["Detail"].default_value = 6
nz.inputs["Roughness"].default_value = 0.62
tc = nt.nodes.new("ShaderNodeTexCoord")
nt.links.new(tc.outputs["Object"], nz.inputs["Vector"])
bump = nt.nodes.new("ShaderNodeBump")
bump.inputs["Strength"].default_value = 0.5
bump.inputs["Distance"].default_value = 0.002
nt.links.new(nz.outputs["Fac"], bump.inputs["Height"])
nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
tn = nt.nodes.new("ShaderNodeTexImage")
nimg = new_image("normal", TEX, True)
tn.image = nimg
nt.nodes.active = tn
body.data.materials.clear()
body.data.materials.append(mat)
bpy.ops.object.bake(type="NORMAL", margin=10, margin_type="EXTEND", use_clear=True)
imgs["normal"] = nimg

# pack ORM: R occlusion (1), G roughness, B metalness (0)

rpx = np.array(imgs["rough"].pixels[:], dtype=np.float32).reshape(-1, 4)
orm = bpy.data.images.new("orm", TEX, TEX, alpha=False)
orm.colorspace_settings.name = "Non-Color"
o = np.ones_like(rpx)
o[:, 0] = 1.0
o[:, 1] = rpx[:, 0]
o[:, 2] = 0.0
o[:, 3] = 1.0
orm.pixels.foreach_set(o.ravel())
imgs["orm"] = orm

for k in ("albedo", "normal", "orm", "fur", "furdir"):
    im = imgs[k]
    im.filepath_raw = os.path.join(WORK, "capuchin_%s.png" % k)
    im.file_format = "PNG"
    im.save()

# final material for export
fm = bpy.data.materials.new("Capuchin")
fm.use_nodes = True
nt = fm.node_tree
bsdf = nt.nodes["Principled BSDF"]


def timg(img, nc):
    t = nt.nodes.new("ShaderNodeTexImage")
    t.image = img
    t.image.colorspace_settings.name = "Non-Color" if nc else "sRGB"
    return t


ta = timg(imgs["albedo"], False)
nt.links.new(ta.outputs["Color"], bsdf.inputs["Base Color"])
tnn = timg(imgs["normal"], True)
nm = nt.nodes.new("ShaderNodeNormalMap")
nt.links.new(tnn.outputs["Color"], nm.inputs["Color"])
nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
to = timg(imgs["orm"], True)
sp = nt.nodes.new("ShaderNodeSeparateColor")
nt.links.new(to.outputs["Color"], sp.inputs["Color"])
nt.links.new(sp.outputs["Green"], bsdf.inputs["Roughness"])
nt.links.new(sp.outputs["Blue"], bsdf.inputs["Metallic"])
body.data.materials.clear()
body.data.materials.append(fm)
for k in list(me.color_attributes.keys()) if False else []:
    pass
# the vertex-colour layers are bake inputs; drop them so they do not ride into the glb
for nm_ in ("albedo", "furp", "furdir", "rough"):
    me.color_attributes.remove(me.color_attributes[nm_])
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(WORK, "capuchin_base.blend"))
print("BUILD_DONE")
