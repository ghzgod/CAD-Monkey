# Skeleton of the capuchin, shared by the build and the animation scripts.
# Blender space, metres, Z up. The monkey faces -Y (glTF export turns that into +Z, the engine's forward).
# Left is +X. Rest pose: standing on all fours, shoulder height about 0.25 m, tail 0.45 m.


def mx(v):
    return (-v[0], v[1], v[2])


def _side(name, parent, head, tail, s):
    sx = 1 if s == "L" else -1
    return (
        name + "_" + s,
        (parent + "_" + s) if parent not in ("spine2", "pelvis", "root") else parent,
        (head[0] * sx, head[1], head[2]),
        (tail[0] * sx, tail[1], tail[2]),
    )


CORE = [
    ("root", None, (0, 0.10, 0.00), (0, 0.10, 0.05)),
    ("pelvis", "root", (0, 0.20, 0.215), (0, 0.10, 0.218)),
    ("spine1", "pelvis", (0, 0.10, 0.218), (0, -0.02, 0.224)),
    ("spine2", "spine1", (0, -0.02, 0.224), (0, -0.12, 0.238)),
    ("neck", "spine2", (0, -0.12, 0.238), (0, -0.17, 0.27)),
    ("head", "neck", (0, -0.17, 0.27), (0, -0.275, 0.295)),
]

TAIL_PTS = [
    (0, 0.19, 0.225),
    (0, 0.265, 0.25),
    (0, 0.335, 0.268),
    (0, 0.405, 0.265),
    (0, 0.47, 0.245),
    (0, 0.525, 0.205),
    (0, 0.55, 0.15),
]

ARM = [  # name, parent, head, tail  (left side coordinates)
    ("clavicle", "spine2", (0.02, -0.11, 0.225), (0.055, -0.113, 0.21)),
    ("upperarm", "clavicle", (0.055, -0.113, 0.21), (0.066, -0.10, 0.13)),
    ("forearm", "upperarm", (0.066, -0.10, 0.13), (0.07, -0.122, 0.05)),
    ("hand", "forearm", (0.07, -0.122, 0.05), (0.07, -0.15, 0.012)),
    ("fingers", "hand", (0.07, -0.15, 0.012), (0.07, -0.18, 0.008)),
    ("thumb", "hand", (0.06, -0.14, 0.02), (0.05, -0.165, 0.012)),
]
LEG = [
    ("thigh", "pelvis", (0.05, 0.16, 0.205), (0.065, 0.115, 0.105)),
    ("shin", "thigh", (0.065, 0.115, 0.105), (0.065, 0.175, 0.04)),
    ("foot", "shin", (0.065, 0.175, 0.04), (0.065, 0.12, 0.012)),
    ("toes", "foot", (0.065, 0.12, 0.012), (0.065, 0.085, 0.008)),
    ("hallux", "foot", (0.055, 0.125, 0.018), (0.045, 0.095, 0.01)),
]


def bones():
    out = list(CORE)
    for i in range(6):
        out.append(
            (
                "tail%d" % (i + 1),
                "pelvis" if i == 0 else "tail%d" % i,
                TAIL_PTS[i],
                TAIL_PTS[i + 1],
            )
        )
    for s in "LR":
        for b in ARM + LEG:
            nm, par, h, t = b
            sx = 1 if s == "L" else -1
            parent = par if par in ("spine2", "pelvis") else par + "_" + s
            out.append(
                (nm + "_" + s, parent, (h[0] * sx, h[1], h[2]), (t[0] * sx, t[1], t[2]))
            )
    return out


# direction fur lies along each bone: +1 = along head->tail, -1 = against it (spine/neck/head fur flows back)
FUR_SIGN = {"pelvis": -1, "spine1": -1, "spine2": -1, "neck": -1, "head": -1}
BARE_BONES = ("hand_", "fingers_", "thumb_", "toes_", "hallux_", "foot_")
