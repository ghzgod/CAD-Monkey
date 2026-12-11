# Builds the capuchin: skin-modifier body from a joint graph, armature, heat weights, UVs, baked maps.
#   Blender -b -P tools/monkey/build_monkey.py
# Output: tools/monkey/work/capuchin_base.blend, textures in tools/monkey/work/ (albedo, normal, orm,
# fur, furdir). author_actions.py adds the actions and exports the glb.
import bpy
import bmesh
import math
import os
import sys
from mathutils import Vector, kdtree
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


v("rump", (0, 0.175, 0.222), 0.050)
v("lumbar", (0, 0.085, 0.222), 0.047)
v("belly", (0, -0.02, 0.227), 0.048)
v("chest", (0, -0.10, 0.232), 0.052)
v("neck", (0, -0.158, 0.262), 0.036)
v("nape", (0, -0.192, 0.278), 0.030)
e("rump", "lumbar")
e("lumbar", "belly")
e("belly", "chest")
e("chest", "neck")
e("neck", "nape")
for s, sx in (("L", 1), ("R", -1)):
    v("sh" + s, (0.052 * sx, -0.108, 0.208), 0.027)
    v("el" + s, (0.066 * sx, -0.100, 0.130), 0.018)
    v("wr" + s, (0.070 * sx, -0.122, 0.050), 0.0125)
    v("hd" + s, (0.070 * sx, -0.150, 0.014), 0.012)
    e("chest", "sh" + s)
    e("sh" + s, "el" + s)
    e("el" + s, "wr" + s)
    e("wr" + s, "hd" + s)
    v("hip" + s, (0.050 * sx, 0.165, 0.206), 0.031)
    v("kn" + s, (0.065 * sx, 0.115, 0.105), 0.022)
    v("an" + s, (0.065 * sx, 0.175, 0.040), 0.0135)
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
EYE_X, EYE_Z = 0.0115, 0.006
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
    # lower face: a gentle taper toward the muzzle (the dome below carries the protrusion)
    mz = gauss(dz, -0.40, 0.34) * gauss(dx, 0.0, 0.50) * front
    y -= 0.0030 * mz
    x *= 1.0 - 0.16 * mz
    z -= 0.002 * mz
    # chin and jaw tuck, face narrowing toward the chin (heart shape)
    z += 0.003 * sstep_(-0.55, -0.95, dz) * front
    x *= 1.0 - 0.10 * sstep_(-0.25, -0.90, dz) * front
    # cheeks swell sideways
    ch = gauss(dz, -0.25, 0.4) * sstep_(0.2, 0.7, abs(dx)) * (1.0 - 0.5 * front)
    x *= 1.0 + 0.14 * ch
    # flatten the face plane between the eyes and the mouth
    y += 0.003 * front * gauss(dx, 0.0, 0.5) * gauss(dz, 0.0, 0.5)
    # muzzle as a tapered dome: narrow bridge from between the eyes, rounded nose tip, convex upper lip, rounded chin
    y -= (
        0.0016
        * front
        * gauss(x, 0.0, 0.0045)
        * sstep_(0.008, -0.010, z)
        * sstep_(-0.026, -0.018, z)
    )
    y -= 0.0042 * front * math.exp(-((x / 0.0062) ** 2 + ((z + 0.0185) / 0.0068) ** 2))
    y -= 0.0058 * front * math.exp(-((x / 0.0105) ** 2 + ((z + 0.0270) / 0.0100) ** 2))
    y -= 0.0020 * front * math.exp(-((x / 0.0080) ** 2 + ((z + 0.0405) / 0.0050) ** 2))
    # lips: small mouth, groove with raised corners, convex upper lip, fuller lower lip
    mw = (1.0 - sstep_(0.0065, 0.0100, abs(x))) * front
    gz = z + 0.0275 - 0.0010 * (x / 0.008) ** 2
    y += 0.0008 * gauss(gz, 0.0, 0.0016) * mw
    y -= 0.0008 * gauss(gz, 0.0030, 0.0022) * mw
    y -= 0.0007 * gauss(gz, -0.0045, 0.0026) * mw
    # brow: no ridge, just a soft crease above each eye (below)
    for sx_ in (-1, 1):
        eg = gauss(dx, 0.29 * sx_, 0.17) * gauss(dz, 0.10, 0.17) * front
        y += 0.0016 * eg
    # eyelids: eye opening pushed back so the ball sits recessed, a hooded upper lid and a thinner lower lid
    if EYES_ON:
        for sx_ in (-1, 1):
            rx = (x - EYE_X * sx_) / 1.25
            rz = z - EYE_Z
            r = math.hypot(rx, rz)
            y += 0.0040 * sstep_(0.0125, 0.0055, r) * front
            y -= (
                gauss(r, 0.0090 if rz > 0 else 0.0098, 0.0030)
                * (0.0018 if rz > 0 else 0.0008)
                * front
            )
            if rz > 0:
                y += 0.0004 * gauss(r, 0.0132, 0.0018) * front
    return Vector((x, y, z))


EYE_R = 0.0094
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
    Vector((EYE_X * sx_, HC.y + EYE_Y0 + 0.0005 + EYE_R, HC.z + EYE_Z))
    for sx_ in (1, -1)
]
EAR_C = [Vector((0.0425 * sx_, HC.y + 0.012, HC.z + 0.002)) for sx_ in (1, -1)]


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
    parts.append(blob("ear", c, 0.0135, (0.42, 0.78, 1.0), seg=20))
# every eye vertex must sit inside the head bounds (no floating eyeballs)
for o in eyes:
    for vv in o.data.vertices:
        w = o.matrix_world @ vv.co
        assert all(HBOX[0][i] - 1e-6 <= w[i] <= HBOX[1][i] + 1e-6 for i in range(3)), (
            "eye vertex outside head",
            tuple(w),
        )
# exact keys of the eyeball vertices, so skin vertices that happen to lie near the sphere radius are never mistaken for eye
_pts = [o.matrix_world @ vv.co for o in eyes for vv in o.data.vertices]
EYE_TREE = kdtree.KDTree(len(_pts))
for _i, _p in enumerate(_pts):
    EYE_TREE.insert(_p, _i)
EYE_TREE.balance()


def eye_key(co):
    return EYE_TREE.find(co)[2] < 2e-5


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
# the head and eyeballs were built as raw meshes (flat shaded); smooth-shade the joined mesh so the lids and cheeks do not facet
me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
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


BROWN = (0.353, 0.227, 0.149)
DARK = (0.227, 0.153, 0.106)
CREAM = (0.804, 0.710, 0.557)
CAP = (0.06, 0.045, 0.035)
PEACH = (0.750, 0.580, 0.490)
MUZC = (0.715, 0.530, 0.450)
NOSTRIL = (0.20, 0.12, 0.10)
LIDC = (0.769, 0.604, 0.525)
NOSEC = (0.620, 0.440, 0.370)
LIPC = (0.66, 0.45, 0.40)
FRAME = (0.95, 0.84, 0.64)
DSKIN = (0.20, 0.135, 0.115)
PALM = (0.44, 0.31, 0.27)
TAILC = (0.227, 0.153, 0.106)


def head_masks(u):
    """Cap, bare-skin and wisp masks for a head-local point u: dark cap with a tufted peak, one continuous oval heart of
    bare skin (wide at the eyes, narrow at the mouth) that blends into cream fur over about 4 mm."""
    hx = abs(u.x)
    bz = 0.032 - 0.009 * math.exp(-((hx / 0.010) ** 2))
    bz = bz + (-0.016 - bz) * sstep(-0.016, 0.004, u.y)
    cap = sstep(bz - 0.003, bz + 0.003, u.z)
    w = 0.0235 - 0.0070 * sstep(0.006, 0.030, u.z)
    w -= 0.0130 * sstep(0.006, -0.030, u.z)
    inside = 1 - sstep(w - 0.0040, w, hx)
    front_ok = sstep(-0.026, -0.0295, u.y) * sstep(-0.0445, -0.0385, u.z)
    face = inside * (1 - cap) * front_ok
    wisp = (
        gauss(hx, 0.031, 0.007)
        * sstep(-0.004, -0.020, u.y)
        * sstep(-0.040, -0.028, u.z)
        * sstep(0.024, 0.012, u.z)
    )
    return cap, face, wisp


def head_bare(u):
    """Lip band and nostril masks (no fur there). Nostrils are commas opening down and outwards."""
    hx = abs(u.x)
    gz = u.z + 0.0275 - 0.0010 * (hx / 0.008) ** 2
    lip = (1 - sstep(0.0065, 0.0100, hx)) * sstep(0.0050, 0.0028, abs(gz - 0.0004))
    lip *= sstep(-0.034, -0.038, u.y)
    a = hx - 0.0036
    b = u.z + 0.0182
    along = a * 0.55 - b * 0.83
    across = a * 0.83 + b * 0.55
    dn = math.hypot(along / 0.0028, across / 0.0012)
    nos = sstep(1.0, 0.55, dn) * sstep(-0.036, -0.040, u.y)
    return lip, nos


def head_colour(p):
    """Head skin and hood colour at a surface point, evaluated per texel (vertex spacing is too coarse for lids, nostrils, lips)."""
    u = p - HC
    hx = abs(u.x)
    cap, face, _ = head_masks(u)
    col = lerp3(FRAME, CAP, cap)
    skin = lerp3(PEACH, MUZC, sstep(-0.004, -0.018, u.z))
    col = lerp3(col, skin, face)
    for ec in EYE_C:
        d_ = math.hypot(u.x - (ec.x - HC.x), u.z - (ec.z - HC.z))
        rz = u.z - (ec.z - HC.z)
        # soft crease shadow right above each eye, a faint lower-lid line
        up = sstep(0.0, 0.004, rz)
        crease = math.exp(-(((d_ - EYE_R * 1.45) / (EYE_R * 0.32)) ** 2)) * face
        socket = math.exp(-(((d_ - EYE_R * 1.2) / (EYE_R * 0.9)) ** 2)) * face
        # the same skin tone, a little darker (about -10 percent value), never grey
        k_ = 1.0 - 0.10 * socket - 0.05 * crease * up
        col = tuple(c_ * k_ for c_ in col)
    # darker nose tip pad that ends the narrow bridge
    tip = math.exp(-((hx / 0.0060) ** 2 + ((u.z + 0.0185) / 0.0068) ** 2)) * face
    col = lerp3(col, NOSEC, 0.5 * tip)
    lip, nos = head_bare(u)
    gz = u.z + 0.0275 - 0.0010 * (hx / 0.008) ** 2
    col = lerp3(col, LIPC, 0.55 * lip * face)
    col = lerp3(col, (0.42, 0.26, 0.22), 0.5 * sstep(0.0013, 0.0004, abs(gz)) * lip)
    col = lerp3(col, NOSTRIL, nos)
    return col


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
    # buff-cream collar only: throat, upper chest and shoulder caps, ending about a third of the way down the torso
    # and fading over about 18 mm through a mottled noise edge; belly and everything below is brown
    m1 = vnoise(n_, 45)
    m2 = vnoise(n_, 130)
    jy = (m1 - 0.5) * 0.050 + (m2 - 0.5) * 0.024
    jz = (m2 - 0.5) * 0.040 + (m1 - 0.5) * 0.016
    mantle = sstep(-0.020 + jy, -0.062 + jy, p[1]) * sstep(0.205 + jz, 0.245 + jz, p[2])
    if f in ("upperarm", "clavicle"):
        mantle = max(mantle, 0.9 * sstep(0.190 + jz, 0.222 + jz, p[2]))
    if f in ("neck",):
        mantle = 1.0
    cream_amt = mantle
    if f in ("forearm", "hand", "fingers", "thumb"):
        cream_amt = 0.0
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
    wisp_v = 0.0
    in_head_v = False
    lift = 0.0
    hd_e = 9.0
    hd_e = (u.x / 0.056) ** 2 + (u.y / 0.070) ** 2 + (u.z / 0.058) ** 2
    if hd_e < 1.0 and p[1] < -0.178:
        hx = abs(u.x)
        cap, face, wisp = head_masks(u)
        col = head_colour(p)
        in_head_v = True
        lift = cap * sstep(-0.006, -0.026, u.y) * sstep(0.040, 0.026, u.z)
        furlen = 0.22 + 0.40 * cap * (1 + 0.15 * lift) + 0.30 * wisp
        furlen = furlen * (1 - face)
        dens = 1.0 - 0.85 * face
        rgh = 0.82 - 0.22 * face
        lip, nos = head_bare(u)
        if lip > 0.3 or nos > 0.3:
            furlen, dens = 0.0, 0.0
        wisp_v = wisp
    for ec in EYE_C:
        rel = p - ec
        if eye_key(p):
            col = (0.10, 0.045, 0.02)  # replaced per texel by iris_colour
            furlen, dens, rgh = 0.0, 0.0, 0.5
    for ec in EAR_C:
        de = math.hypot((p[0] - ec.x) * 2.4, (p[1] - ec.y) * 1.1, p[2] - ec.z)
        if de < 0.0150:
            col = lerp3(col, (0.74, 0.55, 0.48), 0.9)
            furlen = min(furlen, 0.03)
            dens = 0.3
            rgh = 0.6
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
    mot = 1.0 + 0.16 * (0.65 * vnoise(n_, 50) + 0.35 * vnoise(n_, 140) - 0.5)
    if hd_e < 1.0 and p[1] < -0.178:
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
    if lift > 0.0:
        d = (d + Vector((0, -0.2, 1.0)) * 1.5 * lift).normalized()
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
        0.49 * max(0.0, min(1.0, wisp_v)) if in_head_v else 0.5 + 0.5 * cream_amt,
        1.0,
    )
    rough.data[vert.index].color = (rgh, rgh, rgh, 1.0)


# ------------------------------------------------------------------ UVs
bpy.context.view_layer.objects.active = body
bpy.ops.object.mode_set(mode="EDIT")
bm_ = bmesh.from_edit_mesh(me)
bm_.faces.ensure_lookup_table()


def in_head(co):
    u_ = co - HC
    return (u_.x / 0.056) ** 2 + (u_.y / 0.070) ** 2 + (
        u_.z / 0.058
    ) ** 2 < 1.0 and co.y < -0.178


def is_eye(co):
    return eye_key(co)


def is_ear(co):
    return any(
        math.hypot((co.x - ec_.x) * 2.4, (co.y - ec_.y) * 1.1, co.z - ec_.z) < 0.0150
        for ec_ in EAR_C
    )


# eyeballs and ears keep their own islands (a shared chart would overlap the skin texels around the eyes)
head_faces = [
    f_
    for f_ in bm_.faces
    if all(in_head(vv_.co) for vv_ in f_.verts)
    and not all(is_eye(vv_.co) for vv_ in f_.verts)
    and not all(is_ear(vv_.co) for vv_ in f_.verts)
]
head_set = set(f_.index for f_ in head_faces)
eye_set = set(f_.index for f_ in bm_.faces if all(is_eye(vv_.co) for vv_ in f_.verts))
bpy.ops.mesh.select_all(action="DESELECT")
for f_ in bm_.faces:
    f_.select_set(f_.index not in head_set and f_.index not in eye_set)
bm_.select_flush(True)
bmesh.update_edit_mesh(me)
# body: smart project and pack into the lower 62 percent of the atlas
bpy.ops.uv.smart_project(angle_limit=math.radians(70), island_margin=0.004)
bpy.ops.uv.average_islands_scale()
bpy.ops.uv.pack_islands(margin=0.004)
bm_ = bmesh.from_edit_mesh(me)
bm_.faces.ensure_lookup_table()
uvl = bm_.loops.layers.uv.verify()
zlo = min(vv_.co.z for f_ in bm_.faces if f_.index in head_set for vv_ in f_.verts)
zhi = max(vv_.co.z for f_ in bm_.faces if f_.index in head_set for vv_ in f_.verts)
for f_ in bm_.faces:
    if f_.index in eye_set:
        k_ = min(range(2), key=lambda i_: (f_.calc_center_median() - EYE_C[i_]).length)
        for lp_ in f_.loops:
            rel_ = lp_.vert.co - EYE_C[k_]
            lp_[uvl].uv = (
                0.83 + 0.05 + 0.047 * rel_.x / EYE_R,
                0.70 + 0.14 * k_ + 0.047 * rel_.z / EYE_R,
            )
        continue
    if f_.index not in head_set:
        for lp_ in f_.loops:
            lp_[uvl].uv = (lp_[uvl].uv.x * 0.99 + 0.005, lp_[uvl].uv.y * 0.62)
        continue
    # head: one continuous cylindrical chart around the head axis (face at the middle), 8 px per mm
    th = [math.atan2(lp_.vert.co.x - HC.x, -(lp_.vert.co.y - HC.y)) for lp_ in f_.loops]
    if max(th) - min(th) > math.pi:
        th = [t_ + 2 * math.pi if t_ < -math.pi / 2 else t_ for t_ in th]
    for lp_, t_ in zip(f_.loops, th):
        uu = (t_ + math.pi) / (2 * math.pi + 0.5) * 0.80 + 0.01
        vv = 0.64 + (lp_.vert.co.z - zlo) / (zhi - zlo) * 0.35
        lp_[uvl].uv = (uu, vv)
bmesh.update_edit_mesh(me)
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


def iris_colour(p):
    """Eyeball texel: near-black pupil, dark brown streaked iris, limbal ring, no sclera. Uses only the (x, z) offset
    from the eye centre so front and back faces of the ball paint the same texel identically."""
    k_ = min(range(2), key=lambda i_: abs(p.x - EYE_C[i_].x))
    rel = p - EYE_C[k_]
    r = math.hypot(rel.x, rel.z) / EYE_R
    ang = math.atan2(rel.z, rel.x)
    streak = hash3(int(ang * 22.0 + 50), int(r * 6.0), 3)
    streak2 = hash3(int(ang * 55.0 + 90), int(r * 10.0), 7)
    col = lerp3((0.17, 0.10, 0.065), (0.227, 0.141, 0.094), sstep(0.30, 0.55, r))
    ring = math.exp(-(((r - 0.66) / 0.14) ** 2))
    col = lerp3(col, (0.42, 0.24, 0.10), 0.7 * ring * (0.5 + 0.5 * streak))
    col = lerp3(col, (0.30, 0.18, 0.09), 0.3 * streak2 * sstep(0.3, 0.5, r))
    col = lerp3(col, (0.012, 0.008, 0.006), sstep(0.34, 0.26, r))
    col = lerp3(col, (0.05, 0.03, 0.02), sstep(0.78, 0.92, r))
    # small warm catch-light, upper left of the pupil
    cd = math.hypot(rel.x / EYE_R + 0.30, rel.z / EYE_R - 0.34)
    col = lerp3(col, (0.95, 0.88, 0.78), 0.9 * sstep(0.10, 0.05, cd))
    return col


def raster_head(img, size):
    """Overwrite the head chart texels of a baked albedo with the per-texel head colour."""
    px = np.array(img.pixels[:], dtype=np.float32).reshape(size, size, 4)
    uvd = me.uv_layers.active.data
    tex = []
    for tri in me.loop_triangles:
        in_eye = tri.polygon_index in eye_set
        if tri.polygon_index not in head_set and not in_eye:
            continue
        uv3 = [uvd[li].uv for li in tri.loops]
        co3 = [me.vertices[vi].co for vi in tri.vertices]
        xs = [q.x * size for q in uv3]
        ys = [q.y * size for q in uv3]
        x0, x1 = int(math.floor(min(xs))) - 1, int(math.ceil(max(xs))) + 1
        y0, y1 = int(math.floor(min(ys))) - 1, int(math.ceil(max(ys))) + 1
        d = (ys[1] - ys[2]) * (xs[0] - xs[2]) + (xs[2] - xs[1]) * (ys[0] - ys[2])
        if abs(d) < 1e-9:
            continue
        for yy in range(max(y0, 0), min(y1, size - 1) + 1):
            for xx in range(max(x0, 0), min(x1, size - 1) + 1):
                cx, cy = xx + 0.5, yy + 0.5
                l0 = (
                    (ys[1] - ys[2]) * (cx - xs[2]) + (xs[2] - xs[1]) * (cy - ys[2])
                ) / d
                l1 = (
                    (ys[2] - ys[0]) * (cx - xs[2]) + (xs[0] - xs[2]) * (cy - ys[2])
                ) / d
                l2 = 1.0 - l0 - l1
                if min(l0, l1, l2) < -0.02:
                    continue
                pos = co3[0] * l0 + co3[1] * l1 + co3[2] * l2
                tex.append((yy, xx, iris_colour(pos) if in_eye else head_colour(pos)))
    # the stored values may be display-encoded or linear: pick the encoding closest to the baked pixels
    ys_ = np.array([t[0] for t in tex])
    xs_ = np.array([t[1] for t in tex])
    cols = np.array([t[2] for t in tex], dtype=np.float32)
    old = px[ys_, xs_, :3]
    lin = np.array(
        [s2l(c) for c in cols[:: max(1, len(cols) // 400)]], dtype=np.float32
    )
    sub = old[:: max(1, len(cols) // 400)]
    sel = (
        np.abs(sub - cols[:: max(1, len(cols) // 400)]).mean()
        <= np.abs(sub - lin).mean()
    )
    print("RASTER_HEAD texels", len(tex), "encoded" if sel else "linear")
    if not sel:
        cols = np.array([s2l(c) for c in cols], dtype=np.float32)
    px[ys_, xs_, :3] = cols
    img.pixels = px.ravel().tolist()


body.select_set(True)
imgs = {}
imgs["albedo"] = bake_attr("albedo", "albedo", TEX, False)
raster_head(imgs["albedo"], TEX)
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
bump.inputs["Strength"].default_value = 0.16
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
# ------------------------------------------------------------------ space helmet (part of the asset, one rigid piece on the head bone)
# A glass dome centred on the skull (sphere over the head, a straight skirt below the equator) with a white/silver ring at
# its lower rim. Dome and ring are one rigid object weighted 100 percent to the head bone, so they turn with the head. The
# ring plane is fitted to the jawline: tilted so it passes under the chin and behind the ears with the least skirt. The
# neck passes through the ring's open centre, bare fur against the ring. The dome centre and radius come
# from the head vertices and the ear volumes (5 to 8 mm of clearance); Fur.js and test/monkey.js use the printed numbers.
EAR_EXT = Vector((0.0057, 0.0105, 0.0135))
head_pts = list(hv)
for ec_ in EAR_C:
    for sx_ in (-1, 1):
        for sy_ in (-1, 1):
            for sz_ in (-1, 1):
                head_pts.append(
                    ec_ + Vector((sx_ * EAR_EXT.x, sy_ * EAR_EXT.y, sz_ * EAR_EXT.z))
                )
CLR = 0.006  # glass clearance
TUBE_R = 0.0075
RING_GAP = 0.012  # ring centre below the lowest head vertex along the dome axis


def fit_axis(tilt_deg):
    """Dome axis tilted from up toward the back by tilt_deg (positive: the chin end of the ring sits lower)."""
    a = math.radians(tilt_deg)
    return Vector((0.0, math.sin(a), math.cos(a)))


def fit(cen, nrm):
    """(radius, depth of the lowest head point below the equator plane) for a dome centre and axis."""
    r = 0.0
    low = 0.0
    for p_ in head_pts:
        d_ = p_ - cen
        h_ = d_.dot(nrm)
        rad = math.sqrt(max(0.0, d_.length_squared - h_ * h_))
        r = max(r, d_.length if h_ > 0 else rad)
        low = min(low, h_)
    return r + CLR, -low


best = None
for tilt in range(-40, 1, 5):
    nrm_ = fit_axis(tilt)
    for dy_ in range(-8, 9):
        for dz_ in range(-8, 9):
            cen_ = Vector((0.0, HC.y + dy_ * 0.0015, HC.z + dz_ * 0.0015))
            r_, dp_ = fit(cen_, nrm_)
            score = r_ + 0.15 * dp_
            if best is None or score < best[0]:
                best = (score, r_, dp_, cen_, nrm_, tilt)
_s, HELM_R, HELM_DEPTH, HELM_CE, HELM_NORM, HELM_TILT = best
HELM_H = HELM_DEPTH + RING_GAP  # ring plane below the dome centre
HELM_RC = HELM_CE - HELM_NORM * HELM_H
print(
    "HELM_FIT R %.4f H %.4f tilt %d centre %s axis %s"
    % (
        HELM_R,
        HELM_H,
        HELM_TILT,
        tuple(round(c_, 4) for c_ in HELM_CE),
        tuple(round(c_, 4) for c_ in HELM_NORM),
    )
)
assert HELM_R <= 0.065, HELM_R


def helm_group(ob, bone):
    vg = ob.vertex_groups.new(name=bone)
    vg.add(list(range(len(ob.data.vertices))), 1.0, "REPLACE")


def helm_mat(name, col, metal, rough, alpha=1.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bs = m.node_tree.nodes["Principled BSDF"]
    bs.inputs["Base Color"].default_value = (*col, 1.0)
    bs.inputs["Metallic"].default_value = metal
    bs.inputs["Roughness"].default_value = rough
    if alpha < 1.0:
        bs.inputs["Alpha"].default_value = alpha
        m.surface_render_method = "BLENDED"
    return m


bpy.ops.object.select_all(action="DESELECT")
e1 = Vector((1, 0, 0))
e2 = HELM_NORM.cross(e1).normalized()
SEG, TUBE = 48, 12
profile = []  # (axial height above the ring plane, radius)
NSK = 5
for k in range(NSK):
    profile.append((HELM_H * k / NSK, HELM_R))
for k in range(0, 11):
    ph = 0.5 * math.pi * k / 10
    profile.append((HELM_H + HELM_R * math.sin(ph), HELM_R * math.cos(ph)))
bm_ = bmesh.new()
rows = []
for ax_, rr_ in profile:
    row = []
    for i in range(SEG):
        a = 2 * math.pi * i / SEG
        row.append(
            bm_.verts.new(
                HELM_RC + HELM_NORM * ax_ + (e1 * math.cos(a) + e2 * math.sin(a)) * rr_
            )
        )
    rows.append(row)
RIM = [v_.co.copy() for v_ in rows[0]]
for r_ in range(len(rows) - 1):
    for i in range(SEG):
        bm_.faces.new(
            (
                rows[r_][i],
                rows[r_][(i + 1) % SEG],
                rows[r_ + 1][(i + 1) % SEG],
                rows[r_ + 1][i],
            )
        )
bmesh.ops.remove_doubles(bm_, verts=list(bm_.verts), dist=1e-6)
bmesh.ops.recalc_face_normals(bm_, faces=bm_.faces)
bm_.normal_update()
vis_me = bpy.data.meshes.new("HelmetVisor")
bm_.to_mesh(vis_me)
bm_.free()
vis = bpy.data.objects.new("HelmetVisor", vis_me)
scene.collection.objects.link(vis)
vis_me.polygons.foreach_set("use_smooth", [True] * len(vis_me.polygons))
vis_me.materials.append(helm_mat("Visor", (0.85, 0.92, 1.0), 0.0, 0.05, 0.12))
helm_group(vis, "head")

# the ring: a tube along the dome rim
bm_ = bmesh.new()
rings = []
for c in RIM:
    out_ = (c - HELM_RC).normalized()
    loop = []
    for j in range(TUBE):
        b = 2 * math.pi * j / TUBE
        loop.append(
            bm_.verts.new(
                c
                + out_ * (TUBE_R * math.cos(b))
                + HELM_NORM * (TUBE_R * 1.3 * math.sin(b))
            )
        )
    rings.append(loop)
for i in range(SEG):
    for j in range(TUBE):
        bm_.faces.new(
            (
                rings[i][j],
                rings[(i + 1) % SEG][j],
                rings[(i + 1) % SEG][(j + 1) % TUBE],
                rings[i][(j + 1) % TUBE],
            )
        )
bmesh.ops.recalc_face_normals(bm_, faces=bm_.faces)
ring_me = bpy.data.meshes.new("HelmetRing")
bm_.to_mesh(ring_me)
bm_.free()
ring_ob = bpy.data.objects.new("HelmetRing", ring_me)
scene.collection.objects.link(ring_ob)
ring_me.polygons.foreach_set("use_smooth", [True] * len(ring_me.polygons))
ring_me.materials.append(helm_mat("HelmetRing", (0.86, 0.87, 0.9), 0.7, 0.3))
helm_group(ring_ob, "head")

# the ring rests on the furry neck like a collar: body skin that the ring's tube would touch is eased away from it by a
# margin, so skin and fur stay out of the tube in every pose
RING_MARGIN = 0.013
for v_ in body.data.vertices:
    w_ = v_.co - HELM_RC
    ax_ = w_.dot(HELM_NORM)
    pl_ = w_ - HELM_NORM * ax_
    if pl_.length < 1e-6:
        continue
    cp_ = HELM_RC + pl_.normalized() * HELM_R
    dv_ = v_.co - cp_
    if dv_.length < TUBE_R + RING_MARGIN:
        v_.co = cp_ + dv_.normalized() * (TUBE_R + RING_MARGIN)
vis.select_set(True)
ring_ob.select_set(True)
body.select_set(True)
bpy.context.view_layer.objects.active = body
bpy.ops.object.join()
body.data.update()
print(
    "HELMET", len(body.data.vertices), "verts", [m_.name for m_ in body.data.materials]
)

bpy.ops.wm.save_as_mainfile(filepath=os.path.join(WORK, "capuchin_base.blend"))
print("BUILD_DONE")
