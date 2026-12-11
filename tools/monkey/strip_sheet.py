"""Join strips/<scene>/fNN.png into strips/<scene>_strip.png (5 columns) and delete the single frames.

python3 -I tools/monkey/strip_sheet.py scene [scene ...]
"""

import os
import shutil
import sys

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "..", "test", ".shots", "monkey", "strips")

for name in sys.argv[1:]:
    d = os.path.join(OUT, name)
    files = sorted(f for f in os.listdir(d) if f.endswith(".png"))
    ims = [Image.open(os.path.join(d, f)).convert("RGB") for f in files]
    w, h = ims[0].size
    cols = 5
    sheet = Image.new("RGB", (cols * w, ((len(ims) + cols - 1) // cols) * h))
    for i, im in enumerate(ims):
        sheet.paste(im, ((i % cols) * w, (i // cols) * h))
    path = os.path.join(OUT, name + "_strip.png")
    sheet.save(path)
    shutil.rmtree(d)
    print(os.path.abspath(path))
