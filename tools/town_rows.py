# Orchard row direction, spacing and phase read off the z17 aerial.
#   python3 -I tools/town_rows.py <z17.jpg> <lat0> <lon0> <mLat> <mLon> <bbox-json W,E,S,N>
# stdin:  { "rings": [ [[x, y], ...] | null ], "scan": true | false }   rings in local meters
# stdout: { "rings": [ null | [angle_mrad, row_dm, phase_dm, step_dm] ], "cells": [ [angle, row, phase, step, x0, y0, x1, y1] ] }
# "cells" are 96 m windows of the aerial where a strong orchard row pattern shows (OSM maps few orchards here).
import sys, json, math
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import map_coordinates, gaussian_filter

img = sys.argv[1]
lat0, lon0, mlat, mlon = map(float, sys.argv[2:6])
W, E, S, N = json.loads(sys.argv[6])
im = np.asarray(Image.open(img).convert('L'), dtype=np.float32)
H, Wd = im.shape
merc = lambda la: math.log(math.tan(math.pi / 4 + math.radians(la) / 2))
ys, yn = merc(S), merc(N)
inp = json.load(sys.stdin)
rings, scan = inp['rings'], inp.get('scan')
STEP = 0.5


def analyze(x0, y0, x1, y1, ring, strict):
    st = STEP
    nx, ny = int((x1 - x0) / st) + 1, int((y1 - y0) / st) + 1
    if nx * ny > 4_000_000:
        st = math.sqrt((x1 - x0) * (y1 - y0) / 4_000_000)
        nx, ny = int((x1 - x0) / st) + 1, int((y1 - y0) / st) + 1
    X, Y = np.meshgrid(x0 + np.arange(nx) * st, y0 + np.arange(ny) * st)
    lon = lon0 + X / mlon
    lat = lat0 + Y / mlat
    px = (lon - W) / (E - W) * Wd
    py = (yn - np.log(np.tan(np.pi / 4 + np.radians(lat) / 2))) / (yn - ys) * H
    cov = (px >= 0) & (px < Wd - 1) & (py >= 0) & (py < H - 1)
    g = map_coordinates(im, [py, px], order=1, mode='nearest')
    if ring is not None:
        m = Image.new('L', (nx, ny), 0)
        ImageDraw.Draw(m).polygon([((p[0] - x0) / st, (p[1] - y0) / st) for p in ring], fill=1)
        mask = (np.asarray(m) > 0) & cov
    else:
        mask = cov
    if mask.sum() * st * st < 4000:
        return None
    hp = g - gaussian_filter(g, 4.0 / st)
    hp = gaussian_filter(hp, 0.6 / st)
    hp = np.where(mask, hp, 0.0) * gaussian_filter(mask.astype(np.float32), 8.0 / st)
    n = min(1 << int(math.ceil(math.log2(max(nx, ny) * 1.5))), 4096)
    F = np.abs(np.fft.fftshift(np.fft.fft2(hp, s=(n, n)))) ** 2
    fx = np.fft.fftshift(np.fft.fftfreq(n, st))
    FX, FY = np.meshgrid(fx, fx)
    fr = np.hypot(FX, FY)
    ann = (fr > 1 / 9.0) & (fr < 1 / 4.2)
    Fa = np.where(ann, F, 0)
    k = np.unravel_index(np.argmax(Fa), Fa.shape)
    fxv, fyv = FX[k], FY[k]
    f = math.hypot(fxv, fyv)
    if Fa[k] < (14 if strict else 6) * np.median(F[ann]):
        return None
    nrm = np.array([fxv, fyv]) / f
    ang = math.atan2(nrm[0], -nrm[1]) % math.pi  # direction of the rows
    nrm = np.array([math.sin(ang), -math.cos(ang)])  # the normal of the folded angle: the phase below is measured on it
    spacing = 1 / f
    u = X * nrm[0] + Y * nrm[1]
    dark = np.where(mask, -hp, 0.0)
    best = None
    for s in np.linspace(spacing * 0.96, spacing * 1.04, 17):
        z = (dark * np.exp(-2j * math.pi * u / s)).sum()
        if best is None or abs(z) > best[0]:
            best = (abs(z), s, z)
    _, spacing, z = best
    phase = (math.atan2(z.imag, z.real) / (2 * math.pi) * spacing) % spacing
    t = np.array([-nrm[1], nrm[0]])
    ft = FX * t[0] + FY * t[1]
    fn = FX * nrm[0] + FY * nrm[1]
    sel = (np.abs(fn) < 0.02) & (np.abs(ft) > 1 / 9.0) & (np.abs(ft) < 1 / 3.5)
    step = 0
    if sel.any():
        Fs = np.where(sel, F, 0)
        q = np.unravel_index(np.argmax(Fs), Fs.shape)
        if Fs[q] > 8 * np.median(F[ann]):
            step = 1 / abs(ft[q])
    return [round(ang * 1000), round(spacing * 10), round(phase * 10), round(step * 10)]


out = []
for ring in rings:
    if not ring:
        out.append(None)
        continue
    a = np.array(ring)
    x0, y0 = a.min(0)
    x1, y1 = a.max(0)
    out.append(None if (x1 - x0) < 30 or (y1 - y0) < 30 else analyze(x0, y0, x1, y1, ring, False))

cells = []
if scan:
    WIN = 96
    xs0, xs1 = (W - lon0) * mlon, (E - lon0) * mlon
    ys0, ys1 = (S - lat0) * mlat, (N - lat0) * mlat
    for cx in np.arange(math.ceil(xs0 / WIN) * WIN, xs1 - WIN, WIN):
        for cy in np.arange(math.ceil(ys0 / WIN) * WIN, ys1 - WIN, WIN):
            r = analyze(cx, cy, cx + WIN, cy + WIN, None, True)
            if r and 40 <= r[1] <= 90:
                cells.append(r + [round(cx * 10), round(cy * 10), round((cx + WIN) * 10), round((cy + WIN) * 10)])
print(json.dumps({'rings': out, 'cells': cells}))
