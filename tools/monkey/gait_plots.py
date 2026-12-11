# Gait diagram (footfall timing per limb) and a 10-frame side-view skeleton strip per gait clip, from work/gait_report.json.
#   python3 -I tools/monkey/gait_plots.py
import json
import os
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "..", "test", ".shots", "monkey", "gait")
os.makedirs(OUT, exist_ok=True)
R = json.load(open(os.path.join(HERE, "work", "gait_report.json")))
LIMBS = ["hand_L", "hand_R", "foot_L", "foot_R"]
COL = {
    "hand_L": (230, 90, 60),
    "hand_R": (240, 170, 60),
    "foot_L": (60, 140, 230),
    "foot_R": (80, 200, 200),
}
GROUPS = {
    "arm_L": ["clavicle_L", "upperarm_L", "forearm_L", "hand_L"],
    "arm_R": ["clavicle_R", "upperarm_R", "forearm_R", "hand_R"],
    "leg_L": ["thigh_L", "shin_L", "foot_L", "toes_L"],
    "leg_R": ["thigh_R", "shin_R", "foot_R", "toes_R"],
    "spine": ["pelvis", "spine1", "spine2", "neck", "head"],
    "tail": ["tail1", "tail2", "tail3", "tail4", "tail5", "tail6"],
}


def diagram(name, r):
    W, H, ml, mt = 900, 330, 90, 50
    im = Image.new("RGB", (W, H), (24, 26, 30))
    d = ImageDraw.Draw(im)
    cw = (W - ml - 20) / 2.0  # two cycles shown
    d.text(
        (10, 8),
        "%s  cycle %.3f s  stride %.3f m  speed %.3f m/s  duty %.2f"
        % (
            name,
            r["cycle_s"],
            r["stride_m"],
            r["speed_mps"],
            sum(r["limbs"][k]["duty"] for k in LIMBS) / 4,
        ),
        fill=(235, 235, 235),
    )
    for i, ln in enumerate(LIMBS):
        y = mt + i * 62
        d.text((8, y + 14), ln, fill=COL[ln])
        d.rectangle([ml, y, W - 20, y + 40], outline=(70, 74, 80))
        td, du = r["design"][ln]
        for rep in range(-1, 3):
            x0 = ml + (rep + td) * cw
            x1 = x0 + du * cw
            lo, hi = max(x0, ml), min(x1, ml + 2 * cw)
            if hi > lo:
                d.rectangle([lo, y + 2, hi, y + 38], fill=COL[ln])
    for rep in range(3):
        x = ml + rep * cw
        d.line([x, mt - 6, x, mt + 4 * 62 - 14], fill=(110, 114, 120))
        d.text((x + 3, mt + 4 * 62 - 14), "cycle %d" % rep, fill=(170, 170, 170))
    aer = r["aerial_fraction"]
    d.text(
        (ml, H - 22),
        "aerial fraction %.2f   filled = stance, empty = swing" % aer,
        fill=(200, 200, 200),
    )
    im.save(os.path.join(OUT, name + "_gait_diagram.png"))


def strip(name, r):
    n = r["frames"]
    picks = [round(i * n / 10) % n for i in range(10)]
    sc, pw, ph_ = 400, 330, 300
    im = Image.new("RGB", (pw * 5, ph_ * 2), (30, 32, 36))
    d = ImageDraw.Draw(im)
    for k, f in enumerate(picks):
        ox, oy = (k % 5) * pw, (k // 5) * ph_
        sk = r["skeleton"][f]
        gy = oy + ph_ - 40
        d.line([ox, gy, ox + pw, gy], fill=(90, 120, 80), width=2)

        def P(y, z):
            return (ox + pw * 0.5 + y * sc * -1.0 + 0.0, gy - z * sc)

        for g, names in GROUPS.items():
            for b in names:
                h = sk[b]
                a, c = P(h[0] - 0.13, h[1]), P(h[2] - 0.13, h[3])
                colr = (
                    COL.get(b[:4] + "_" + b[-1], (220, 220, 220))
                    if g.startswith(("arm", "leg"))
                    else (220, 220, 220)
                )
                if g.startswith(("arm", "leg")):
                    colr = COL[
                        GROUPS[g][-1]
                        if GROUPS[g][-1] in COL
                        else ("hand_" if g.startswith("arm") else "foot_") + g[-1]
                    ]
                d.line([a, c], fill=colr, width=4)
        d.text(
            (ox + 6, oy + 4),
            "%s frame %d/%d  phase %.2f" % (name, f + 1, n, f / n),
            fill=(230, 230, 230),
        )
        for ln in LIMBS:
            if r["stance_flags"][f][ln]:
                t = sk[ln]
                p = P(t[2] - 0.13, t[3])
                d.ellipse(
                    [p[0] - 5, p[1] - 5, p[0] + 5, p[1] + 5],
                    outline=(255, 255, 255),
                    width=2,
                )
    im.save(os.path.join(OUT, name + "_strip.png"))


for nm, rr in R.items():
    if nm in ("walk", "run"):
        diagram(nm, rr)
        strip(nm, rr)
print("ok")
