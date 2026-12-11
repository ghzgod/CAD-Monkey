"""Crop the buddy-size renders around the monkey and lay them out zoomed, with an actual-size copy beside each.

python3 -I tools/monkey/small_sheet.py out_name shot [shot ...]
"""

import os
import sys

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
D = os.path.join(HERE, "..", "..", "test", ".shots", "monkey")
name, shots = sys.argv[1], sys.argv[2:]
tiles = []
for s in shots:
    im = Image.open(os.path.join(D, s + "_1280.png")).convert("RGB")
    cx, cy = im.size[0] // 2, im.size[1] // 2
    crop = im.crop((cx - 160, cy - 120, cx + 160, cy + 120))
    z = crop.resize((crop.width * 3, crop.height * 3), Image.NEAREST)
    tile = Image.new("RGB", (z.width + crop.width + 8, z.height), (128, 128, 128))
    tile.paste(z, (0, 0))
    tile.paste(crop, (z.width + 8, 0))
    tiles.append(tile)
w = max(t.width for t in tiles)
sheet = Image.new("RGB", (w, sum(t.height for t in tiles)), (128, 128, 128))
y = 0
for t in tiles:
    sheet.paste(t, (0, y))
    y += t.height
path = os.path.join(D, name + ".png")
sheet.save(path)
print(os.path.abspath(path))
