"""True-pixel legibility test: rasterise each mark at 16/32 px, upscale with
nearest-neighbour, and tile into one contact sheet."""
import os
import subprocess
import tempfile
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
TMP = tempfile.mkdtemp(prefix="kerf-saw-px-")
CHROME = r"C:\Program Files\Google\Chrome\Application\chrome.exe"

VARIANTS = ["01", "02-cube", "03-small", "04-mono", "05-micro"]
SIZES = [16, 24, 32]
SCALE = 8


def shoot(svg, px, dark, dst):
    bg = "#0a0a0a" if dark else "#ffffff"
    src = "file:///" + os.path.join(HERE, svg).replace("\\", "/")
    tmp = os.path.join(TMP, "px.html")
    with open(tmp, "w", encoding="utf-8") as fh:
        fh.write('<!doctype html><meta charset="utf-8"><style>html,body{margin:0;padding:0;'
                 'width:%dpx;height:%dpx;overflow:hidden;background:%s}'
                 'img{display:block;width:%dpx;height:%dpx}</style>'
                 '<img src="%s">' % (px, px, bg, px, px, src))
    subprocess.run([CHROME, "--headless", "--disable-gpu", "--hide-scrollbars",
                    "--force-device-scale-factor=1", "--allow-file-access-from-files",
                    "--window-size=%d,%d" % (px, px),
                    "--screenshot=" + dst,
                    "file:///" + os.path.abspath(tmp).replace("\\", "/")],
                   capture_output=True)
    return dst


def main():
    rows = []
    for dark in (False, True):
        cells = []
        for size in SIZES:
            strip = Image.new("RGB", (len(VARIANTS) * size * SCALE + (len(VARIANTS) - 1) * 8 * SCALE,
                                      size * SCALE), "#0a0a0a" if dark else "#ffffff")
            for i, v in enumerate(VARIANTS):
                svg = "kerf-saw-%s%s.svg" % (v, "-white" if dark else "")
                png = os.path.join(TMP, "shot.png")
                shoot(svg, size, dark, png)
                im = Image.open(png).convert("RGB").resize((size * SCALE, size * SCALE), Image.NEAREST)
                strip.paste(im, (i * (size * SCALE + 8 * SCALE), 0))
            cells.append(strip)
        w = max(c.width for c in cells)
        block = Image.new("RGB", (w, sum(c.height for c in cells) + 16 * len(cells)),
                          "#0a0a0a" if dark else "#ffffff")
        y = 0
        for c in cells:
            block.paste(c, (0, y))
            y += c.height + 16
        rows.append(block)
    total = Image.new("RGB", (max(r.width for r in rows), sum(r.height for r in rows) + 24), "#888888")
    y = 0
    for r in rows:
        total.paste(r, (0, y))
        y += r.height + 24
    total.save(os.path.join(HERE, "pixels.png"))
    print("pixels.png", total.size)


main()
