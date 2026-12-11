# Authors the 14 actions on the capuchin rig and exports public/models/monkey/capuchin.glb.
#   Blender -b tools/monkey/work/capuchin_base.blend -P tools/monkey/author_actions.py
# Poses are world-axis deltas (degrees, XYZ) per bone, accumulated down the chain. Blender space: Z up, the
# monkey faces -Y, left is +X. For a limb hanging down, +X rotation swings it back; -X swings it forward.
import bpy
import os
import sys
import math
from mathutils import Euler, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
OUT = os.path.join(ROOT, "public", "models", "monkey", "capuchin.glb")
FPS = 30
arm = bpy.data.objects["CapuchinRig"]
body = bpy.data.objects["Capuchin"]
bpy.context.scene.render.fps = FPS
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode="POSE")
PB = arm.pose.bones
REST = {b.name: b.matrix_local.to_3x3() for b in arm.data.bones}
for b in PB:
    b.rotation_mode = "QUATERNION"


def D(x=0, y=0, z=0):
    return Euler((math.radians(x), math.radians(y), math.radians(z)), "XYZ").to_matrix()


def apply_pose(pose, loc=None):
    """pose: bone -> (rx, ry, rz) deg. Missing bones return to rest. loc: root translation in armature space."""
    for b in PB:
        r = pose.get(b.name)
        if r is None:
            b.rotation_quaternion = (1, 0, 0, 0)
        else:
            Rb = REST[b.name]
            m = Rb.inverted() @ D(*r) @ Rb
            b.rotation_quaternion = m.to_quaternion()
        b.location = (0, 0, 0)
    if loc is not None:
        Rb = REST["root"]
        b = PB["root"]
        b.location = Rb.inverted() @ Vector(loc)


def key(frame):
    for b in PB:
        b.keyframe_insert("rotation_quaternion", frame=frame)
        if b.name == "root":
            b.keyframe_insert("location", frame=frame)


def new_action(name):
    act = bpy.data.actions.new(name)
    act.use_fake_user = True
    if arm.animation_data is None:
        arm.animation_data_create()
    arm.animation_data.action = act
    return act


def finish(act, frame_end):
    act.frame_range = (1, frame_end)
    act.use_frame_range = True
    for fc in act.fcurves if hasattr(act, "fcurves") else []:
        pass


def S(side, bone):
    return bone + "_" + side


def lerp(a, b, t):
    return a + (b - a) * t


def mix(p, q, t):
    out = {}
    for k in set(p) | set(q):
        a = p.get(k, (0, 0, 0))
        c = q.get(k, (0, 0, 0))
        out[k] = tuple(lerp(a[i], c[i], t) for i in range(3))
    return out


def cyc(n, fn, name, loop=True):
    """n frames, fn(phase 0..1) -> (pose, loc)."""
    act = new_action(name)
    for f in range(n + 1):
        ph = (f % n) / n if loop else f / n
        pose, loc = fn(ph)
        apply_pose(pose, loc)
        key(f + 1)
    finish(act, n + 1)


def keyed(name, keys, interp_frames=None):
    """keys: list of (frame, pose, loc)."""
    act = new_action(name)
    for f, pose, loc in keys:
        apply_pose(pose, loc)
        key(f)
    finish(act, keys[-1][0])


TAIL = ["tail%d" % i for i in range(1, 7)]


def tail_wave(ph, amp=8, base_up=0, curl=0, phase=0.0, axis="z"):
    pose = {}
    for i, t in enumerate(TAIL):
        a = amp * math.sin(2 * math.pi * ph - i * 0.7 + phase) * (0.4 + i * 0.2)
        up = base_up if i < 3 else base_up * 0.5
        pose[t] = (
            (up + (curl if i >= 3 else 0), 0, a) if axis == "z" else (a + up, 0, 0)
        )
    return pose


LS = ("L", "R")


def fingers(pose, curl, thumb=None):
    for s in LS:
        pose[S(s, "fingers")] = (curl, 0, 0)
        pose[S(s, "thumb")] = (thumb if thumb is not None else curl * 0.6, 0, 0)
        pose[S(s, "toes")] = (-curl * 0.7, 0, 0)
        pose[S(s, "hallux")] = (-curl * 0.5, 0, 0)
    return pose


# ---- shared stance: all fours, rest ------------------------------------------------------------------
def quad_idle(extra=None):
    p = {}
    if extra:
        p.update(extra)
    return p


# 1 idle: breathing, head look-around, tail sway
def idle(ph):
    s = math.sin(2 * math.pi * ph)
    c = math.cos(2 * math.pi * ph)
    p = {
        "spine2": (1.2 * s, 0, 0),
        "neck": (-1.5 * s, 0, 8 * math.sin(2 * math.pi * ph * 2)),
        "head": (2 * c, 0, 14 * math.sin(2 * math.pi * ph)),
        "upperarm_L": (0, 0, 0),
        "pelvis": (0, 0, 1.2 * s),
    }
    p.update(tail_wave(ph, 7, 4, 10))
    return p, (0, 0, 0.0015 * s)


cyc(90, idle, "idle")


# 2 walk: diagonal gait
def gait(ph, amp, lift, bob, spread=0.5):
    p = {}
    for s, off in (("L", 0.0), ("R", 0.5)):
        a = 2 * math.pi * (ph + off)
        # front limb pairs with the opposite hind limb: hind runs half a cycle after its own side's fore
        p[S(s, "upperarm")] = (amp * math.sin(a), 0, 0)
        p[S(s, "forearm")] = (-lift * max(0, math.cos(a)) - 4, 0, 0)
        p[S(s, "hand")] = (lift * 0.4 * max(0, math.cos(a)), 0, 0)
        ah = a + math.pi
        p[S(s, "thigh")] = (amp * 0.9 * math.sin(ah), 0, 0)
        p[S(s, "shin")] = (lift * 0.9 * max(0, -math.sin(ah + 0.6)), 0, 0)
        p[S(s, "foot")] = (-lift * 0.5 * max(0, -math.sin(ah + 0.6)), 0, 0)
    sp = 2 * math.pi * ph
    p["spine1"] = (2.5 * math.sin(2 * sp), 0, 4 * math.sin(sp))
    p["spine2"] = (0, 0, -5 * math.sin(sp))
    p["head"] = (3 * math.sin(2 * sp + 1), 0, 4 * math.sin(sp))
    p.update(tail_wave(ph, 9, 8, 14))
    return p, (0, 0, bob * abs(math.sin(sp)))


cyc(24, lambda ph: gait(ph, 24, 35, 0.006), "walk")


# 3 run: quadrupedal bound, fore pair and hind pair, spine flexion, airborne phase
def bound(ph):
    a = 2 * math.pi * ph
    p = {}
    for s in LS:
        p[S(s, "upperarm")] = (-38 * math.sin(a), 0, 0)
        p[S(s, "forearm")] = (-28 * max(0, -math.sin(a)) - 6, 0, 0)
        p[S(s, "hand")] = (14 * max(0, -math.sin(a)), 0, 0)
        p[S(s, "thigh")] = (-46 * math.sin(a - 1.3), 0, 0)
        p[S(s, "shin")] = (34 * max(0, math.sin(a - 1.3)), 0, 0)
        p[S(s, "foot")] = (-18 * max(0, math.sin(a - 1.3)), 0, 0)
    p["spine1"] = (9 * math.sin(a - 0.6), 0, 0)
    p["spine2"] = (9 * math.sin(a - 0.6), 0, 0)
    p["neck"] = (-8 * math.sin(a - 0.6), 0, 0)
    p["pelvis"] = (-5 * math.sin(a - 0.6), 0, 0)
    p["head"] = (-6 * math.sin(a), 0, 0)
    p.update(tail_wave(ph, 10, 22, 16, phase=0.5))
    return p, (0, 0, 0.035 * max(0, math.sin(a - 0.3)) + 0.004)


cyc(16, bound, "run")


# 4 crouch-work: sat up on the haunches, hands busy in front, small working motion
def sit_base(lean=0):
    p = {
        "pelvis": (-50 + lean, 0, 0),
        "thigh_L": (-20, 0, 8),
        "thigh_R": (-20, 0, -8),
        "shin_L": (85, 0, 0),
        "shin_R": (85, 0, 0),
        "foot_L": (-20, 0, 0),
        "foot_R": (-20, 0, 0),
        "spine1": (6, 0, 0),
        "spine2": (10, 0, 0),
        "neck": (14, 0, 0),
        "head": (28, 0, 0),
        "tail1": (-20, 0, 0),
        "tail2": (-18, 0, 0),
        "tail3": (-14, 0, 0),
        "tail4": (6, 0, 0),
        "tail5": (16, 0, 0),
        "tail6": (20, 0, 0),
    }
    return p


def work(ph):
    a = 2 * math.pi * ph
    p = sit_base(3 * math.sin(a))
    for s, sg in (("L", 1), ("R", -1)):
        p[S(s, "clavicle")] = (0, 0, -6 * sg)
        p[S(s, "upperarm")] = (-12 + 6 * math.sin(a * 2 + sg), 0, 10 * sg)
        p[S(s, "forearm")] = (-48 + 8 * math.sin(a * 2 + 1 + sg), 0, 0)
        p[S(s, "hand")] = (-12 + 6 * math.sin(a * 3 + sg), 0, 18 * sg * math.sin(a * 2))
    fingers(p, 38)
    p["head"] = (28 + 3 * math.sin(a), 0, 6 * math.sin(a * 0.5))
    return p, (0, -0.03, 0.045)


cyc(60, work, "crouch-work")


# 5 key-turn: sat up, right hand reaches out and twists the key a quarter turn
def keyturn_pose(reach, twist, pinch):
    p = sit_base()
    p["spine2"] = (10 - 6 * reach, 0, -6 * reach)
    p["head"] = (34, 0, -8 * reach)
    # left arm tucks, right (-X) arm reaches
    p["upperarm_L"] = (6, 0, 10)
    p["forearm_L"] = (-60, 0, 0)
    p["hand_L"] = (-10, 0, 0)
    p["upperarm_R"] = (-6 - 50 * reach, 0, -6 * reach)
    p["forearm_R"] = (-35 - 10 * reach, 0, 0)
    p["hand_R"] = (-20 * reach, 0, twist)
    fingers(p, 20 + 28 * pinch)
    return p


keyed(
    "key-turn",
    [
        (1, keyturn_pose(0, 0, 0), (0, -0.03, 0.045)),
        (10, keyturn_pose(1, 0, 0), (0, -0.03, 0.045)),
        (14, keyturn_pose(1, 0, 1), (0, -0.03, 0.045)),
        (30, keyturn_pose(1, -85, 1), (0, -0.03, 0.045)),
        (36, keyturn_pose(1, -85, 0), (0, -0.03, 0.045)),
        (48, keyturn_pose(0, 0, 0), (0, -0.03, 0.045)),
    ],
)


# 6 press-button: crouch, hop, emphatic slap down, hold
def slap(raise_, hop=0.0):
    p = sit_base()
    p["pelvis"] = (-35, 0, 0)
    p["thigh_L"] = (-25, 0, 8)
    p["thigh_R"] = (-25, 0, -8)
    p["spine2"] = (-8 * raise_ + 8 * (1 - raise_), 0, 0)
    for s, sg in (("L", 1), ("R", -1)):
        p[S(s, "upperarm")] = (6 - 130 * raise_, 0, 8 * sg)
        p[S(s, "forearm")] = (-40 * raise_ - 10, 0, 0)
        p[S(s, "hand")] = (0, 0, 0)
    fingers(p, 10)
    return p, (0, -0.02, 0.04 + hop)


keyed(
    "press-button",
    [
        (1, slap(0), None),
        (10, slap(1), (0, -0.02, 0.05)),
        (14, slap(1, 0.07), (0, -0.02, 0.11)),
        (18, slap(1, 0.09), (0, -0.04, 0.12)),
        (21, slap(-0.15), (0, -0.06, 0.03)),
        (24, slap(-0.25), (0, -0.06, 0.02)),
        (40, slap(0.0), (0, -0.03, 0.04)),
        (46, slap(0), (0, -0.03, 0.04)),
    ]
    if False
    else [
        (1, slap(0)[0], slap(0)[1]),
        (10, slap(1)[0], slap(1)[1]),
        (14, slap(1, 0.07)[0], slap(1, 0.07)[1]),
        (18, slap(1, 0.09)[0], slap(1, 0.09)[1]),
        (21, slap(-0.15)[0], slap(-0.15)[1]),
        (24, slap(-0.25)[0], slap(-0.25)[1]),
        (40, slap(0)[0], slap(0)[1]),
    ],
)


# 7 cheer: up on the hind legs, both arms overhead, hopping, tail curled
def cheer(ph):
    a = 2 * math.pi * ph
    hop = max(0, math.sin(a * 2))
    p = {
        "pelvis": (-78, 0, 0),
        "thigh_L": (55 + 10 * hop, 0, 6),
        "thigh_R": (55 + 10 * hop, 0, -6),
        "shin_L": (25 - 20 * hop, 0, 0),
        "shin_R": (25 - 20 * hop, 0, 0),
        "foot_L": (10, 0, 0),
        "foot_R": (10, 0, 0),
        "spine2": (6, 0, 0),
        "neck": (6, 0, 0),
        "head": (10 * math.sin(a * 2), 0, 8 * math.sin(a)),
    }
    for s, sg in (("L", 1), ("R", -1)):
        p[S(s, "clavicle")] = (-10, 0, -10 * sg)
        p[S(s, "upperarm")] = (
            -85 + 14 * math.sin(a * 2 + sg),
            0,
            20 * sg + 12 * math.sin(a * 2 + sg),
        )
        p[S(s, "forearm")] = (-20, 0, 0)
        p[S(s, "hand")] = (10 * math.sin(a * 4), 0, 0)
    fingers(p, -10)
    p.update(tail_wave(ph, 12, -50, -30, axis="x"))
    return p, (0, -0.02, 0.09 * hop + 0.06)


cyc(40, cheer, "cheer")


# ---- vertical-cylinder poses. The body axis is vertical (pelvis pitched 90 deg up); the cylinder is at +Y
# in front of the chest in these poses. Monkey.js places hands and feet with IK for the real radius.
def cling(t=0.0, wrap=1.0):
    p = {
        "pelvis": (-90, 0, 0),
        "spine1": (0, 0, 0),
        "spine2": (0, 0, 0),
        "neck": (14, 0, 0),
        "head": (22, 0, 0),
    }
    for s, sg in (("L", 1), ("R", -1)):
        p[S(s, "clavicle")] = (-8, 0, -6 * sg)
        p[S(s, "upperarm")] = (-95 + 5 * t, 0, 14 * sg)
        p[S(s, "forearm")] = (-28 * wrap, 0, 0)
        p[S(s, "hand")] = (-15, 0, 0)
        p[S(s, "thigh")] = (10 - 4 * t, 0, 22 * sg)
        p[S(s, "shin")] = (60, 0, 0)
        p[S(s, "foot")] = (-30, 0, 0)
    fingers(p, 58 * wrap, 50 * wrap)
    p["tail1"] = (-30, 0, 0)
    p["tail2"] = (-20, 0, 0)
    for i in range(3, 7):
        p["tail%d" % i] = (-26, 0, 8)
    return p


def ride(ph):
    a = 2 * math.pi * ph
    return cling(math.sin(a)), (0, -0.05, 0.12 + 0.0015 * math.sin(a * 3))


cyc(30, ride, "grip-ride")

# 8 climb-on: crouch, spring, arms reach and clamp on
keyed(
    "climb-on",
    [
        (1, {}, None),
        (
            8,
            mix({}, sit_base(), 0.55)
            | {"upperarm_L": (-20, 0, 0), "upperarm_R": (-20, 0, 0)},
            (0, 0, 0.0),
        ),
        (14, mix(cling(0, 0.2), {}, 0.4), (0, -0.06, 0.15)),
        (20, cling(0, 0.4), (0, -0.05, 0.13)),
        (26, cling(0, 1.0), (0, -0.05, 0.12)),
        (32, cling(0, 1.0), (0, -0.05, 0.12)),
    ]
    if False
    else [
        (1, {}, (0, 0, 0)),
        (
            8,
            dict(
                mix({}, sit_base(), 0.5), upperarm_L=(-20, 0, 0), upperarm_R=(-20, 0, 0)
            ),
            (0, 0, 0.0),
        ),
        (14, mix(cling(0, 0.2), {}, 0.4), (0, -0.06, 0.15)),
        (20, cling(0, 0.4), (0, -0.05, 0.13)),
        (26, cling(0, 1.0), (0, -0.05, 0.12)),
        (32, cling(0, 1.0), (0, -0.05, 0.12)),
    ],
)


# 10 jump-off: kick away from the cylinder, arms and legs spread
def spread(k):
    p = cling(0, 1.0 - k)
    for s, sg in (("L", 1), ("R", -1)):
        p[S(s, "upperarm")] = (lerp(-95, -60, k), 0, lerp(14, 70, k) * sg)
        p[S(s, "forearm")] = (-10 * k, 0, 0)
        p[S(s, "thigh")] = (lerp(10, -20, k), 0, lerp(22, 45, k) * sg)
        p[S(s, "shin")] = (lerp(60, 25, k), 0, 0)
    p["pelvis"] = (lerp(-90, -50, k), 0, 0)
    return p


keyed(
    "jump-off",
    [
        (1, spread(0), (0, -0.05, 0.12)),
        (5, spread(0.5), (0, -0.04, 0.12)),
        (10, spread(1), (0, -0.02, 0.13)),
        (16, spread(1), (0, -0.02, 0.13)),
    ],
)


# 11 freefall-tumble: limbs flung out, flailing, tail streaming
def tumble(ph):
    a = 2 * math.pi * ph
    p = {
        "pelvis": (-30, 0, 0),
        "spine2": (8 * math.sin(a), 0, 8 * math.cos(a)),
        "neck": (-14, 0, 10 * math.sin(a * 2)),
        "head": (-10, 0, 14 * math.sin(a + 1)),
    }
    for s, sg in (("L", 1), ("R", -1)):
        p[S(s, "upperarm")] = (
            -110 + 25 * math.sin(a * 2 + sg),
            0,
            55 * sg + 20 * math.sin(a + sg),
        )
        p[S(s, "forearm")] = (-30 + 20 * math.sin(a * 2 + 2 * sg), 0, 0)
        p[S(s, "thigh")] = (-40 + 30 * math.sin(a * 2 - sg), 0, 40 * sg)
        p[S(s, "shin")] = (30 + 25 * math.sin(a * 2 - sg + 1), 0, 0)
    fingers(p, -12)
    p.update(tail_wave(ph, 25, 30, 10, phase=1.0))
    return p, (0, 0, 0.1)


cyc(40, tumble, "freefall-tumble")


# 12 canopy-hang: hanging by both hands from a handle overhead, legs dangling, tail curled
def hang(ph, pull_l=0.0, pull_r=0.0):
    a = 2 * math.pi * ph
    p = {
        "pelvis": (-90, 0, 0),
        "neck": (12, 0, 0),
        "head": (8, 0, 4 * math.sin(a)),
        "spine1": (4 * math.sin(a), 0, 0),
    }
    for s, sg, pl in (("L", 1, pull_l), ("R", -1, pull_r)):
        p[S(s, "clavicle")] = (-12, 0, -4 * sg)
        p[S(s, "upperarm")] = (-85 + 25 * pl, 0, 10 * sg)
        p[S(s, "forearm")] = (-8 - 80 * pl, 0, 0)
        p[S(s, "hand")] = (-10, 0, 0)
        p[S(s, "thigh")] = (82 + 6 * math.sin(a + sg), 0, 8 * sg)
        p[S(s, "shin")] = (12 + 8 * math.sin(a + sg + 1), 0, 0)
        p[S(s, "foot")] = (-10, 0, 0)
    fingers(p, 70, 60)
    p["tail1"] = (0, 0, 0)
    for i in range(2, 7):
        p["tail%d" % i] = (-18, 0, 0)
    return p, (0, 0, 0.0)


cyc(
    60,
    lambda ph: (lambda r: (r, (0.005 * math.sin(2 * math.pi * ph), 0, 0)))(hang(ph)[0]),
    "canopy-hang",
)


# 13 steer: alternating pulls on the lines; loop of left pull then right pull
def steer(ph):
    a = 2 * math.pi * ph
    pl = max(0.0, math.sin(a))
    pr = max(0.0, -math.sin(a))
    p = hang(ph, pl, pr)[0]
    p["spine2"] = (0, 0, 8 * math.sin(a))
    p["head"] = (8, 0, -14 * math.sin(a))
    return p, (0, 0, 0)


cyc(48, steer, "steer")


# 14 land-roll: stand, brace, tuck and roll forward through 360 deg, come up on all fours
def roll_pose(u):
    # u 0..1. body pitch about the belly centre, limbs tucked mid-roll
    tuck = math.sin(math.pi * min(1, max(0, u))) ** 0.7
    p = {
        "spine1": (-18 * tuck, 0, 0),
        "spine2": (-24 * tuck, 0, 0),
        "neck": (-26 * tuck, 0, 0),
        "head": (-20 * tuck, 0, 0),
    }
    for s, sg in (("L", 1), ("R", -1)):
        p[S(s, "upperarm")] = (lerp(-30, -80, tuck), 0, 10 * sg * tuck)
        p[S(s, "forearm")] = (-70 * tuck, 0, 0)
        p[S(s, "thigh")] = (lerp(0, -70, tuck), 0, 0)
        p[S(s, "shin")] = (80 * tuck, 0, 0)
    fingers(p, 40 * tuck)
    p.update(tail_wave(0, 0, -40 * tuck, 0))
    return p


def roll_keys():
    ks = []
    c = Vector((0, 0.05, 0.2))  # belly centre
    for f in range(1, 37):
        u = (f - 1) / 35.0
        ang = 360.0 * min(1, max(0, (u - 0.12) / 0.7))
        # root pitch about the belly centre: forward roll = negative X for a -Y facing body... forward is -Y, nose dips: +X
        R = D(ang, 0, 0)
        loc = c - R @ c
        loc.z += 0.0
        if u < 0.12:
            loc = Vector((0, 0, -0.03 * u / 0.12))
        ks.append((f, roll_pose(u), (loc.x, loc.y - 0.0 + 0.0, loc.z)))
        ks[-1] = (f, dict(roll_pose(u), root=(ang, 0, 0)), tuple(loc))
    return ks


keyed("land-roll", roll_keys())

# ---- check and export --------------------------------------------------------------------------------
bpy.ops.object.mode_set(mode="OBJECT")
arm.animation_data.action = bpy.data.actions["idle"]
print("ACTIONS", sorted(a.name for a in bpy.data.actions))
if "--no-export" not in sys.argv:
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    body.select_set(True)
    arm.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=OUT,
        export_format="GLB",
        use_selection=True,
        export_animations=True,
        export_animation_mode="ACTIONS",
        export_skins=True,
        export_influence_nb=4,
        export_image_format="JPEG",
        export_jpeg_quality=90,
        export_yup=True,
        export_apply=False,
        export_force_sampling=True,
        export_frame_step=1,
        export_optimize_animation_size=False,
        export_texcoords=True,
        export_normals=True,
        export_morph=False,
        export_lights=False,
        export_cameras=False,
    )
    print("EXPORTED", OUT, os.path.getsize(OUT))
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, "work", "capuchin_anim.blend"))
