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
UP = 2  # gait clips are keyed at FPS * UP so the 30 fps-style linear joint interpolation keeps planted feet planted; the scene runs at FPS * UP and every other action is stretched to match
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


def apply_pose(pose, loc=None, ploc=None):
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
    if ploc is not None:
        PB["pelvis"].location = REST["pelvis"].inverted() @ Vector(ploc)
    if loc is not None:
        Rb = REST["root"]
        b = PB["root"]
        b.location = Rb.inverted() @ Vector(loc)


def key(frame):
    for b in PB:
        b.keyframe_insert("rotation_quaternion", frame=frame)
        if b.name in ("root", "pelvis"):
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
        res = fn(ph)
        apply_pose(res[0], res[1], res[2] if len(res) > 2 else None)
        key(f + 1)
    finish(act, n + 1)


def keyed(name, keys, interp_frames=None):
    """keys: list of (frame, pose, loc)."""
    act = new_action(name)
    for f, pose, loc, *pl in keys:
        apply_pose(pose, loc, pl[0] if pl else None)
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


# per-bone resting increments (degrees, accumulated down the chain) of a capuchin tail carried in a loose arc: the root
# lifts a little, the middle follows the back line and the distal third bends down into a curled tip
TAIL_ARC = (8.0, 2.0, -2.0, -6.0, -9.0, -12.0)


def tail_carry(ph, cycles=1, pitch=4.0, yaw=6.0, lift=0.0, curl=1.0, phase=0.0):
    """Semi-prehensile tail carriage with secondary sway: a travelling wave that lags more toward the tip and is
    damped by the stiff root, pitch at `cycles` per cycle (trunk bob) and yaw at one per cycle (trunk roll)."""
    pose = {}
    for i, t in enumerate(TAIL):
        g = 0.35 + 0.65 * i / 5.0  # amplitude grows toward the free tip
        base = TAIL_ARC[i] * (curl if i >= 3 else 1.0) + (lift if i < 2 else 0.0)
        pit = pitch * g * math.sin(2 * math.pi * cycles * ph - 0.6 * i + phase)
        yw = yaw * g * math.sin(2 * math.pi * ph - 0.55 * i - 0.8 + phase)
        pose[t] = (base + pit, 0, yw)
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
    p.update(tail_carry(ph, 1, 3.0, 7.0, phase=math.pi))
    return p, (0, 0, 0.0015 * s)


cyc(90, idle, "idle")


# 2 walk and 3 run: foot-placement gaits solved by gait.py (diagonal-sequence walk, half-bound run)
sys.path.insert(0, HERE)
import json  # noqa: E402
import gait  # noqa: E402

GAITS = {}


def cyc_gait(name, n, params):
    n *= UP
    act = new_action(name)
    dump = []
    for f in range(n + 1):
        ph = (f % n) / n
        pose, ploc, info, sp = gait.build_pose(ph, params)
        pose.update(params["extra"](ph, pose))
        apply_pose(pose, (0, 0, 0), ploc)
        key(f + 1)
        dump.append(info)
    finish(act, n + 1)
    GAITS[name] = {"n": n, "params": params, "info": dump, "act": act}


def sw(x):
    return math.sin(2 * math.pi * x)


def walk_extra(ph, pose):
    out = {}
    out.update(tail_carry(ph, 2, 5.0, 8.0, lift=2.0, phase=math.pi))
    return out


def run_extra(ph, pose):
    out = {}
    out.update(tail_carry(ph, 1, 8.0, 5.0, lift=6.0, curl=0.8, phase=0.5))
    return out


# Real capuchin ground gaits (Wallace and Demes 2008; Demes and O'Neill 2013). Speed = stride / cycle (cycle = frames / 30):
#   walk   0.70 m/s  diagonal-sequence walk, duty 0.65, limb phase 0.7
#   run    1.80 m/s  amble, duty 0.45, limb phase 0.7, no aerial phase
#   gallop 3.20 m/s  transverse gallop, duty 0.30, aerial phase, spine flexion and extension
# All three share phase 0 = left hind touchdown so a cross-fade between them stays in step.
def gallop_extra(ph, pose):
    out = {}
    out.update(tail_carry(ph, 1, 7.0, 4.0, lift=12.0, curl=0.7, phase=2.6))
    return out


WALK_TD = {"foot_L": 0.0, "hand_R": 0.20, "foot_R": 0.5, "hand_L": 0.70}
WALK = {
    "stride": 0.42,
    "dip": -0.030,
    "limbs": gait.make_limbs(WALK_TD, 0.65, 0.032, 0.036),
    "bob": lambda ph: 0.005 * math.cos(4 * math.pi * (ph - 0.05)),
    "pelvis": lambda ph: (1.0 * sw(2 * ph), 0.6 * sw(ph), 0.6 * sw(ph + 0.25)),
    "spine1": lambda ph: (0.8 * sw(2 * ph + 0.2), 0, -0.6 * sw(ph + 0.25)),
    "spine2": lambda ph: (0.0, 0, -0.4 * sw(ph + 0.25)),
    "clavicle": lambda ph: (0, 0.3 * sw(ph + 0.5), 0),
    "extra": walk_extra,
}
cyc_gait("walk", 18, WALK)

RUN_TD = {"foot_L": 0.0, "hand_R": 0.20, "foot_R": 0.5, "hand_L": 0.70}
RUN = {
    "stride": 0.60,
    "dip": -0.035,
    "limbs": gait.make_limbs(RUN_TD, 0.45, 0.045, 0.050, yc_h=-0.150, yc_f=0.105),
    "bob": lambda ph: 0.012 * (0.5 + 0.5 * math.cos(4 * math.pi * (ph - 0.47))),
    "pelvis": lambda ph: (-3.0 * sw(2 * ph - 0.5), 0.6 * sw(ph), 0.6 * sw(ph)),
    "spine1": lambda ph: (4.0 * sw(2 * ph - 0.55), 0, -0.5 * sw(ph + 0.25)),
    "spine2": lambda ph: (3.5 * sw(2 * ph - 0.55), 0, -0.4 * sw(ph + 0.25)),
    "clavicle": lambda ph: (0, 0.3 * sw(ph + 0.5), 0),
    "extra": run_extra,
}
cyc_gait("run", 10, RUN)


def gallop_bob(ph):
    # the body rises through the aerial phase (0.78 to 1.0) and is down on the ground while a limb carries it
    k = (ph - 0.78) % 1.0
    return 0.034 * math.sin(math.pi * k / 0.22) if k < 0.22 else 0.0


GALLOP_TD = {"foot_L": 0.0, "foot_R": 0.10, "hand_L": 0.38, "hand_R": 0.48}
GALLOP = {
    "stride": 0.96,
    "dip": -0.030,
    "limbs": gait.make_limbs(GALLOP_TD, 0.30, 0.055, 0.060, yc_h=-0.140, yc_f=0.110),
    "bob": gallop_bob,
    "pelvis": lambda ph: (-6.0 * sw(ph - 0.20), 0.4 * sw(ph), 0.5 * sw(ph)),
    "spine1": lambda ph: (12.0 * sw(ph - 0.20), 0, -0.5 * sw(ph + 0.25)),
    "spine2": lambda ph: (10.0 * sw(ph - 0.20), 0, -0.3 * sw(ph + 0.25)),
    "clavicle": lambda ph: (0, 0, 0),
    "extra": gallop_extra,
}
cyc_gait("gallop", 9, GALLOP)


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


# ---- idle repertoire: forage, sit-look, scratch, stand-tall, startle -------------------------------------------
def stand_pose(dip=0.0, spread=0.0):
    """All four limbs planted at mid-stance (the gait solver at a fixed phase): a standing quadruped."""
    td = {"foot_L": 0.0, "hand_R": 0.0, "foot_R": 0.0, "hand_L": 0.0}
    P = dict(WALK)
    P["dip"] = WALK["dip"] + dip
    P["limbs"] = gait.make_limbs(td, 0.99, 0.0, 0.0)
    P["bob"] = lambda ph: 0.0  # noqa: E731
    P["pelvis"] = lambda ph: (0, 0, 0)  # noqa: E731
    P["spine1"] = lambda ph: (0, 0, 0)  # noqa: E731
    P["spine2"] = lambda ph: (0, 0, 0)  # noqa: E731
    pose, ploc, _info, _sp = gait.build_pose(0.495, P)
    pose = dict(pose)
    for s_, sg in (("L", 1), ("R", -1)):
        pose[S(s_, "clavicle")] = (0, 0, 0)
    return pose, ploc


def add(pose, bone, d):
    a = pose.get(bone, (0, 0, 0))
    pose[bone] = (a[0] + d[0], a[1] + d[1], a[2] + d[2])


def grounded(fn):
    """Wrap a pose function: lower the root so the lowest foot or toe point rests on the ground."""
    names = [b.name for b in PB if b.name.startswith(("foot_", "toes_", "hallux_"))]

    def g(ph):
        p, loc = fn(ph)
        apply_pose(p, loc)
        bpy.context.view_layer.update()
        low = min((arm.matrix_world @ PB[n].tail).z for n in names)
        return p, (loc[0], loc[1], loc[2] - low + 0.004)

    return g


# 8 forage: head down, sniffing the grass, one hand picks and brings food to the mouth
def forage(ph):
    a = 2 * math.pi * ph
    pose, ploc = stand_pose(-0.004)
    sn = max(0.0, math.sin(a * 6))
    add(pose, "spine1", (4, 0, 0))
    add(pose, "spine2", (6, 0, 0))
    add(pose, "neck", (24 + 3 * sn, 0, 6 * math.sin(a * 2)))
    add(pose, "head", (32 + 5 * sn, 0, 8 * math.sin(a * 2 + 1)))
    pick = max(0.0, math.sin(a))  # right hand lifts to the mouth once per loop
    add(pose, "upperarm_R", (-30 * pick, 0, -8 * pick))
    add(pose, "forearm_R", (-85 * pick, 0, 0))
    add(pose, "hand_R", (-25 * pick, 0, 0))
    pose["fingers_R"] = (30 * pick, 0, 0)
    pose["thumb_R"] = (18 * pick, 0, 0)
    pose.update(tail_carry(ph, 1, 3.0, 6.0, lift=2.0, phase=math.pi))
    return pose, (0, 0, 0), ploc


cyc(120, forage, "forage")


# 9 sit-look: sat on the haunches, hands resting, head sweeps the horizon in a slow arc
def sit_look(ph):
    a = 2 * math.pi * ph
    p = sit_base(1.5 * math.sin(a * 2))
    for s_, sg in (("L", 1), ("R", -1)):
        p[S(s_, "clavicle")] = (0, 0, -4 * sg)
        p[S(s_, "upperarm")] = (-8, 0, 6 * sg)
        p[S(s_, "forearm")] = (-34, 0, 0)
        p[S(s_, "hand")] = (-10, 0, 0)
    fingers(p, 26)
    sweep = math.sin(a) + 0.35 * math.sin(a * 3 + 1)
    p["neck"] = (14, 0, 10 * sweep)
    p["head"] = (28 + 4 * math.sin(a * 2), 0, 24 * sweep)
    p["spine2"] = (10 + 0.8 * math.sin(a * 2), 0, 3 * sweep)
    p.update(tail_carry(ph, 1, 2.0, 4.0))
    return p, (0, -0.03, 0.045)


cyc(150, grounded(sit_look), "sit-look")


# 10 scratch: sat up, right hand rakes the flank in quick strokes, head tilts to it, left hand steadies
def scratch(ph):
    a = 2 * math.pi * ph
    p = sit_base(2.0)
    rake = math.sin(a * 6)
    p["upperarm_R"] = (-4, 0, -28 + 3 * rake)
    p["forearm_R"] = (-62 + 14 * rake, 0, 0)
    p["hand_R"] = (-20, 0, 16 * rake)
    p["upperarm_L"] = (-12, 0, 8)
    p["forearm_L"] = (-40, 0, 0)
    p["hand_L"] = (-10, 0, 0)
    fingers(p, 50)
    p["spine2"] = (10, 0, -7)
    p["neck"] = (14, 0, -8 + 2 * math.sin(a * 3))
    p["head"] = (30, 0, -16 + 3 * rake)
    p.update(tail_carry(ph, 2, 3.0, 5.0, lift=2.0))
    return p, (0, -0.03, 0.045)


cyc(60, grounded(scratch), "scratch")


# 11 stand-tall: bipedal, tail up, forearms held at the chest, head scanning (a lookout, not a cheer)
def stand_tall(ph):
    a = 2 * math.pi * ph
    p, loc = cheer(0.0)
    p = dict(p)
    for s_, sg in (("L", 1), ("R", -1)):
        p[S(s_, "clavicle")] = (0, 0, -4 * sg)
        p[S(s_, "upperarm")] = (-16, 0, 8 * sg)
        p[S(s_, "forearm")] = (-70, 0, 0)
        p[S(s_, "hand")] = (-10, 0, 0)
    fingers(p, 30)
    sw_ = math.sin(a) + 0.3 * math.sin(a * 2.3)
    p["neck"] = (6, 0, 12 * sw_)
    p["head"] = (10 + 3 * math.sin(a * 2), 0, 22 * sw_)
    p.update(tail_wave(ph, 5, -50, -26, axis="x"))
    return p, loc


cyc(100, grounded(stand_tall), "stand-tall")


# 12 startle: from standing to a flinch (shoulders up, spine arched, limbs gathered) and a low wary crouch, held
def startle_pose(u, look=0.0):
    """u 0 stand, 1 crouch. look: head yaw degrees toward the noise."""
    pose, ploc = stand_pose(-0.030 * u)
    flinch = math.sin(math.pi * min(1.0, u * 1.6)) ** 0.8 if u < 0.625 else 0.0
    add(pose, "spine1", (-8 * flinch + 4 * u, 0, 0))
    add(pose, "spine2", (-10 * flinch + 6 * u, 0, 0))
    add(pose, "neck", (-12 * flinch + 6 * u, 0, 0.5 * look))
    add(pose, "head", (-10 * flinch - 6 * u, 0, 0.8 * look))
    for s_, sg in (("L", 1), ("R", -1)):
        add(pose, S(s_, "clavicle"), (-6 * flinch, 0, 0))
        add(pose, S(s_, "upperarm"), (-6 * flinch, 0, 0))
    tw = tail_carry(0.0, 1, 0.0, 0.0, lift=4.0 * u, curl=1.0 + 0.6 * u)
    pose.update(tw)
    return pose, (0, 0, 0), (0, ploc[1], ploc[2] - 0.006 * flinch)


keyed(
    "startle",
    [
        (f, *startle_pose(u))
        for f, u in ((1, 0.0), (3, 0.35), (6, 0.8), (10, 1.0), (22, 1.0), (30, 0.9))
    ],
)


# ---- gait measurement: sample the keyed actions, find stance, stride length and cycle time ------------------------
def measure_gait():
    report = {}
    scn = bpy.context.scene
    names = {"hand_L": "hand", "hand_R": "hand", "foot_L": "foot", "foot_R": "foot"}
    for name, G in GAITS.items():
        arm.animation_data.action = G["act"]
        n = G["n"]
        T = n / (FPS * UP)
        frames = []
        for f in range(n):
            scn.frame_set(f + 1)
            bpy.context.view_layer.update()
            fr = {}
            for b in arm.pose.bones:
                h = arm.matrix_world @ b.head
                t = arm.matrix_world @ b.tail
                fr[b.name] = [
                    round(h.y, 5),
                    round(h.z, 5),
                    round(t.y, 5),
                    round(t.z, 5),
                    round(h.x, 5),
                ]
            frames.append(fr)
        limbs = {}
        speeds = []
        for ln in names:
            tipy = [fr[ln][2] for fr in frames]
            tipz = [fr[ln][3] for fr in frames]
            st = [z < 0.0165 for z in tipz]
            idx = [i for i, s_ in enumerate(st) if s_]
            duty = len(idx) / n
            # stance runs may wrap around the cycle: unroll so they are contiguous
            if idx and 0 in idx and (n - 1) in idx:
                shift = max(i for i in range(n) if not st[i]) + 1
                order = [(shift + k) % n for k in range(n)]
            else:
                order = list(range(n))
            run = [i for i in order if st[i]]
            tipx = [
                fr[ln][4] for fr in frames
            ]  # head x; the tail x is nearly the same for these bones
            ys = [tipy[i] for i in run]
            ts = [k / (FPS * UP) for k in range(len(run))]
            if len(run) >= 3:
                # least squares line y = y0 + v t over the stance
                mt, my = sum(ts) / len(ts), sum(ys) / len(ys)
                v = sum((t_ - mt) * (y_ - my) for t_, y_ in zip(ts, ys)) / sum(
                    (t_ - mt) ** 2 for t_ in ts
                )
                resid = max(abs(y_ - (my + v * (t_ - mt))) for t_, y_ in zip(ts, ys))
            else:
                v, resid = 0.0, 0.0
            speeds.append(v)
            td = (run[0] / n) if run else 0.0
            limbs[ln] = {
                "duty": round(duty, 3),
                "touchdown_phase": round(td, 3),
                "stance_speed_mps": round(v, 4),
                "stance_line_residual_mm": round(resid * 1000, 2),
                "stance_x_range_mm": round(
                    (max(tipx[i] for i in run) - min(tipx[i] for i in run)) * 1000, 2
                )
                if run
                else 0,
                "stance_z_range_mm": round(
                    (max(tipz[i] for i in run) - min(tipz[i] for i in run)) * 1000, 2
                )
                if run
                else 0,
                "stance_frames": [i + 1 for i in run],
            }
        v_mean = sum(speeds) / len(speeds)
        # speed vs stride: the root-space stance speed equals the ground speed of a foot-locked body
        stride = v_mean * T
        report[name] = {
            "cycle_s": round(T, 4),
            "frames": n,
            "fps": FPS * UP,
            "stride_m": round(stride, 4),
            "speed_mps": round(v_mean, 4),
            "limbs": limbs,
            "pelvis_z_range_mm": round(
                (
                    max(fr["pelvis"][1] for fr in frames)
                    - min(fr["pelvis"][1] for fr in frames)
                )
                * 1000,
                1,
            ),
            "head_pitch_range_deg": None,
            "skeleton": frames,
            "stance_flags": [
                {k: v for k, v in info["stance"].items()} for info in G["info"][:n]
            ],
            "reach": [
                {k: round(v, 3) for k, v in info["reach"].items()}
                for info in G["info"][:n]
            ],
        }
        lb_ = G["params"]["limbs"]
        samples = 600
        aer = sum(
            1
            for i in range(samples)
            if not any(
                lb.state(i / samples, G["params"]["stride"])[2] for lb in lb_.values()
            )
        )
        report[name]["design"] = {k: [lb.td, lb.duty] for k, lb in lb_.items()}
        report[name]["aerial_fraction"] = round(aer / samples, 3)
        act = G["act"]
        act["stride_m"] = report[name]["stride_m"]
        act["cycle_s"] = report[name]["cycle_s"]
        act["speed_mps"] = report[name]["speed_mps"]
        act["duty_factor"] = round(sum(l_["duty"] for l_ in limbs.values()) / 4, 3)
    arm.animation_data.action = bpy.data.actions["idle"]
    scn.frame_set(1)
    with open(os.path.join(HERE, "work", "gait_report.json"), "w") as fh:
        json.dump(report, fh)
    for name, r in report.items():
        print("AERIAL", name, report[name]["aerial_fraction"])
        print(
            "GAIT",
            name,
            "T",
            r["cycle_s"],
            "stride",
            r["stride_m"],
            "speed",
            r["speed_mps"],
            "pelvis_z_mm",
            r["pelvis_z_range_mm"],
        )
        for ln, l_ in r["limbs"].items():
            print(
                "  ",
                ln,
                "duty",
                l_["duty"],
                "td",
                l_["touchdown_phase"],
                "v",
                l_["stance_speed_mps"],
                "resid_mm",
                l_["stance_line_residual_mm"],
                "x_mm",
                l_["stance_x_range_mm"],
                "zrange_mm",
                l_["stance_z_range_mm"],
            )
    return report


GAIT_REPORT = measure_gait()


# the scene now runs at FPS * UP: stretch every non-gait action by UP so its duration in seconds is unchanged
def _fcurves(act):
    if hasattr(act, "fcurves"):
        return list(act.fcurves)
    out = []
    for layer in act.layers:
        for strip in layer.strips:
            for cb in strip.channelbags:
                out.extend(cb.fcurves)
    return out


for _act in bpy.data.actions:
    if _act.name in GAITS:
        continue
    for _fc in _fcurves(_act):
        for _kp in _fc.keyframe_points:
            for _pt in (_kp.co, _kp.handle_left, _kp.handle_right):
                _pt.x = (_pt.x - 1) * UP + 1
        _fc.update()
    _lo, _hi = _act.frame_range
    _act.frame_range = (1, (_hi - 1) * UP + 1)
bpy.context.scene.render.fps = FPS * UP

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
    # animation extras: measured stride and cycle time per gait clip (Blender does not write action properties)
    import struct

    blob = open(OUT, "rb").read()
    jl, _ = struct.unpack("<II", blob[12:20])
    js = json.loads(blob[20 : 20 + jl])
    for an in js.get("animations", []):
        r = GAIT_REPORT.get(an["name"])
        if r:
            an["extras"] = {
                "stride_m": r["stride_m"],
                "cycle_s": r["cycle_s"],
                "speed_mps": r["speed_mps"],
                "duty_factor": round(
                    sum(x["duty"] for x in r["limbs"].values()) / 4, 3
                ),
                "touchdown_phase": {
                    k: x["touchdown_phase"] for k, x in r["limbs"].items()
                },
            }
    jb = json.dumps(js, separators=(",", ":")).encode()
    jb += b" " * (-len(jb) % 4)
    rest = blob[20 + jl :]
    out = (
        blob[:8]
        + struct.pack("<I", 12 + 8 + len(jb) + len(rest))
        + struct.pack("<II", len(jb), 0x4E4F534A)
        + jb
        + rest
    )
    open(OUT, "wb").write(out)
    print("EXPORTED", OUT, os.path.getsize(OUT))
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, "work", "capuchin_anim.blend"))
