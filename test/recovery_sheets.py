"""Contact sheets of a recovery strip folder: python3 test/recovery_sheets.py <folder> <ej|td> [step] [cols] [rows]
Writes <folder>/sheet_<kind>_NN.jpg, each cols x rows frames in time order, labelled with the frame time."""
import sys, glob, os
from PIL import Image, ImageDraw

folder, kind = sys.argv[1], sys.argv[2]
step = int(sys.argv[3]) if len(sys.argv) > 3 else 1
cols = int(sys.argv[4]) if len(sys.argv) > 4 else 4
rows = int(sys.argv[5]) if len(sys.argv) > 5 else 3
files = sorted(glob.glob(os.path.join(folder, kind + '_*.jpg')))[::step]
tw, th = 480, 270
per = cols * rows
for n in range(0, len(files), per):
    sheet = Image.new('RGB', (cols * tw, rows * th), (20, 20, 20))
    for k, f in enumerate(files[n:n + per]):
        im = Image.open(f).convert('RGB').resize((tw, th))
        d = ImageDraw.Draw(im)
        t = int(os.path.basename(f).split('_')[1].split('.')[0]) / 100
        d.rectangle((0, 0, 70, 14), fill=(0, 0, 0))
        d.text((3, 2), f't {t:.2f}', fill=(255, 255, 255))
        sheet.paste(im, ((k % cols) * tw, (k // cols) * th))
    out = os.path.join(folder, f'sheet_{kind}_{n // per:02d}.jpg')
    sheet.save(out, quality=85)
    print(out)
