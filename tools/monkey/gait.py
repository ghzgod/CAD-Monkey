# Sagittal gait solver for the capuchin rig (pure Python, no bpy). Poses come from foot-placement data:
# every limb tip follows a stance (constant backward speed in root space, on the ground) and a swing arc, and a
# two-link analytic solve finds the shoulder/elbow or hip/knee angles that put the tip there while the trunk
# (pelvis bob, pitch, spine flexion) moves. Angles are world-axis X rotations in degrees, accumulated down the
# chain, exactly the convention of author_actions.apply_pose. Y is forward-negative, Z up.
import math
import rig_def

BONES = {n: (p, h, t) for n, p, h, t in rig_def.bones()}


def rot(v, deg):
    a = math.radians(deg)
    c, s = math.cos(a), math.sin(a)
    return (v[0] * c - v[1] * s, v[0] * s + v[1] * c)


def sub(a, b):
    return (a[0] - b[0], a[1] - b[1])


def add(a, b):
    return (a[0] + b[0], a[1] + b[1])


def H0(b):
    return BONES[b][1][1:]


def T0(b):
    return BONES[b][2][1:]


class FK:
    """Head, tail and cumulative angle of any bone for x-angles `ang` and a pelvis translation `ploc` (y, z)."""

    def __init__(self, ang, ploc):
        self.ang = ang
        self.ploc = ploc
        self._c = {}
        self._h = {}

    def cum(self, b):
        if b is None:
            return 0.0
        if b not in self._c:
            self._c[b] = self.cum(BONES[b][0]) + self.ang.get(b, 0.0)
        return self._c[b]

    def head(self, b):
        if b not in self._h:
            p = BONES[b][0]
            if p is None:
                h = H0(b)
            else:
                h = add(self.head(p), rot(sub(H0(b), H0(p)), self.cum(p)))
            if b == "pelvis":
                h = add(h, self.ploc)
            self._h[b] = h
        return self._h[b]

    def tail(self, b):
        return add(self.head(b), rot(sub(T0(b), H0(b)), self.cum(b)))


def limb_names(kind, s):
    if kind == "arm":
        return "upperarm_" + s, "forearm_" + s, "hand_" + s
    return "thigh_" + s, "shin_" + s, "foot_" + s


def reach_info(kind, s):
    up, lo, en = limb_names(kind, s)
    return math.dist(H0(up), H0(lo)) + math.dist(H0(lo), H0(en))


def solve_limb(fk, kind, s, tip, psi):
    """Return (a_up, a_lo, a_end, ratio) putting the end bone's tail at `tip` with the end bone at world angle psi."""
    up, lo, en = limb_names(kind, s)
    c = fk.cum(BONES[up][0])
    S = fk.head(up)
    u0 = sub(H0(lo), H0(up))
    l0 = sub(H0(en), H0(lo))
    e0 = sub(T0(en), H0(en))
    wrist = sub(tip, rot(e0, psi))
    L1, L2 = math.hypot(*u0), math.hypot(*l0)
    d_vec = sub(wrist, S)
    d = math.hypot(*d_vec)
    ratio = d / (L1 + L2)
    d = min(L1 + L2 - 1e-5, max(abs(L1 - L2) + 1e-5, d))
    base = math.atan2(d_vec[1], d_vec[0])
    cosA = (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)
    A = math.acos(max(-1.0, min(1.0, cosA)))
    best = None
    for sg in (1, -1):
        th1 = base + sg * A
        el = add(S, (L1 * math.cos(th1), L1 * math.sin(th1)))
        # arms bend with the elbow behind (+Y), legs with the knee ahead (-Y)
        score = el[0] if kind == "arm" else -el[0]
        if best is None or score > best[0]:
            best = (score, th1, el)
    th1, el = best[1], best[2]
    th2 = math.atan2(wrist[1] - el[1], wrist[0] - el[0])
    b1 = math.atan2(u0[1], u0[0])
    b2 = math.atan2(l0[1], l0[0])
    wrap = lambda x: (x + 180.0) % 360.0 - 180.0  # noqa: E731
    a1 = wrap(math.degrees(th1 - b1) - c)
    a2 = wrap(math.degrees(th2 - b2) - c - a1)
    a3 = wrap(psi - (c + a1 + a2))
    return a1, a2, a3, ratio


def smooth(w):
    w = max(0.0, min(1.0, w))
    return w * w * (3 - 2 * w)


class Limb:
    def __init__(self, kind, s, td, duty, yc, zg, rise, p_td, p_lo, p_sw):
        self.kind, self.s, self.td, self.duty = kind, s, td, duty
        self.yc, self.zg, self.rise = yc, zg, rise
        self.p_td, self.p_lo, self.p_sw = p_td, p_lo, p_sw

    def state(self, ph, stride):
        """(tip (y, z), end-bone world angle psi, in_stance)."""
        k = (ph - self.td) % 1.0
        half = 0.5 * self.duty * stride
        y_td, y_lo = self.yc - half, self.yc + half
        if k < self.duty:
            u = k / self.duty
            y = y_td + (y_lo - y_td) * u
            psi = self.p_td + (self.p_lo - self.p_td) * u * u
            return (y, self.zg), psi, True
        w = (k - self.duty) / (1.0 - self.duty)
        y = y_lo + (y_td - y_lo) * smooth(w)
        z = self.zg + self.rise * math.sin(math.pi * w) ** 1.2
        psi = (
            self.p_lo + (self.p_sw - self.p_lo) * smooth(w * 2.0)
            if w < 0.5
            else (self.p_sw + (self.p_td - self.p_sw) * smooth(w * 2.0 - 1.0))
        )
        return (y, z), psi, False


def make_limbs(td, duty, rise_h, rise_f, yc_h=-0.150, yc_f=0.110):
    """td: dict limb name -> touchdown phase. Hand pitch in psi is a rest-relative X rotation (see notes)."""
    out = {}
    for s in "LR":
        out["hand_" + s] = Limb(
            "arm", s, td["hand_" + s], duty, yc_h, 0.012, rise_h, -22.0, 4.0, 10.0
        )
        out["foot_" + s] = Limb(
            "leg", s, td["foot_" + s], duty, yc_f, 0.012, rise_f, -15.0, 12.0, 6.0
        )
    return out


def build_pose(ph, p):
    """p: gait parameter dict. Returns (pose, pelvis_loc, info) for phase ph."""
    stride = p["stride"]
    limbs = p["limbs"]
    sp = 2 * math.pi * ph
    # trunk angles (x = pitch, y = roll, z = yaw), degrees
    pel = p["pelvis"](ph)
    s1 = p["spine1"](ph)
    s2 = p["spine2"](ph)
    cl = p["clavicle"](ph)
    ploc = [0.0, p["dip"] + p["bob"](ph)]
    tr = {"pelvis": pel, "spine1": s1, "spine2": s2}
    cumx = pel[0] + s1[0] + s2[0]
    ang = {"pelvis": pel[0], "spine1": s1[0], "spine2": s2[0]}
    # neck and head cancel the trunk pitch so the head stays level
    ang["neck"] = -0.45 * cumx
    ang["head"] = -0.55 * cumx
    states = {n: lb.state(ph, stride) for n, lb in limbs.items()}
    # lower the hips until every stance limb can reach the ground
    worst = 0.0
    for _ in range(40):
        fk = FK(ang, tuple(ploc))
        worst = 0.0
        for n, lb in limbs.items():
            tip, psi, st = states[n]
            if st:
                worst = max(worst, solve_limb(fk, lb.kind, lb.s, tip, psi)[3] / 0.985)
        if worst <= 1.0:
            break
        ploc[1] -= 0.0015
    fk = FK(ang, tuple(ploc))
    pose = {}
    info = {"reach": {}, "stance": {}, "tip": {}}
    for n, lb in limbs.items():
        tip, psi, st = states[n]
        a1, a2, a3, ratio = solve_limb(fk, lb.kind, lb.s, tip, psi)
        up, lo, en = limb_names(lb.kind, lb.s)
        pose[up] = (a1, 0, 0)
        pose[lo] = (a2, 0, 0)
        pose[en] = (a3, 0, 0)
        info["reach"][n] = ratio
        info["stance"][n] = st
        info["tip"][n] = tip
    for b, a in tr.items():
        pose[b] = (a[0], a[1], a[2])
    pose["clavicle_L"] = (0, cl[1], 0)
    pose["clavicle_R"] = (0, -cl[1], 0)
    yaw = pel[2] + s1[2] + s2[2]
    pose["neck"] = (ang["neck"], 0, -0.4 * yaw)
    pose["head"] = (ang["head"], -0.5 * (pel[1] + cl[1]), -0.5 * yaw)
    return pose, (0.0, ploc[0], ploc[1]), info, sp
