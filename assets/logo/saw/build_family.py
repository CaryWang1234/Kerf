"""Build the shipped Kerf icon family from one saw-blade geometry.

One source of truth: every vector and raster brand asset is emitted from the
same numbers components/brand/KerfMark.tsx carries, so the desktop icon cannot
drift from the in-page mark again.

  kerf-mark{,-white}.svg            full-colour / white medallion
  kerf-mark-small{,-white}.svg      two-tooth micro medallion
  kerf-app-icon{,-white}.svg        medallion app icon
  kerf-app-icon-small{,-white}.svg  micro medallion app icon
  kerf-logo{,-white}.svg            medallion + wordmark
  kerf-logo-icon{,-white}.svg       icon lockup, same composition as the logo
  kerf-logo-stacked{,-white}.svg    medallion over wordmark
  assets/icon.svg, assets/kerf.png, assets/kerf.ico, app/icon.png

Run:  python assets/logo/saw/build_family.py
"""
from __future__ import annotations

import io
import os
import re
import subprocess
import tempfile
from pathlib import Path

from PIL import Image

import gen

CHROME = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
SAW = Path(os.path.dirname(os.path.abspath(__file__)))
LOGO = SAW.parent                    # assets/logo
ASSETS = LOGO.parent                 # assets
ROOT = ASSETS.parent                 # repo
TMP = Path(tempfile.mkdtemp(prefix="kerf-family-"))

BLACK, WHITE, ACCENT = "#000000", "#FFFFFF", gen.ACCENT
DISC_R = 120.0
MARK_SCALE = 0.84

# The wordmark is unchanged from the approved lockup, so read it straight out
# of the shipped file. A hand-copied path literal silently corrupts itself when
# two numbers end up adjacent ("304.79 14.08" -> "304.7914.08").
_wm_src = (LOGO / "kerf-wordmark.svg").read_text(encoding="utf-8")
WM = re.search(r'<path[^>]*\sd="([^"]+)"', _wm_src).group(1)
_vb = [float(v) for v in re.search(r'viewBox="([^"]+)"', _wm_src).group(1).split()]
WM_W, WM_H, WM_S = _vb[2], _vb[3], 1.12


# ------------------------------------------------------------------ geometry
# Four-tooth blade fitted to 20..236 on the 256 grid. The medallion scales it
# 0.84 so the yellow sun stays a true circular field rather than a tight crop.
MAIN_BLADE = (
    "M 20.00 140.38 L 217.36 68.55 L 236.00 96.15 L 233.93 114.09 "
    "L 222.99 146.01 L 195.98 127.90 L 185.03 159.83 L 158.03 141.72 "
    "L 147.08 173.64 L 120.07 155.53 L 109.13 187.45 L 82.12 169.35 "
    "L 36.58 185.92 Z"
)

# <=24px: two deep teeth and a heavier spine survive a 16px frame.
MICRO_BLADE = (
    "M 20.00 137.40 L 214.77 66.51 L 236.00 96.24 L 234.17 119.80 "
    "L 219.31 164.74 L 172.19 138.19 L 151.33 189.49 L 102.37 163.61 "
    "L 38.06 187.02 Z"
)


# ------------------------------------------------------------------ builders
def mark_svg(blade: str, disc_fill: str, blade_fill: str) -> str:
    """Inner markup for one mark on the 256 grid (no <svg> wrapper)."""
    return (
        '  <circle cx="128" cy="128" r="%.2f" fill="%s"/>\n'
        '  <g transform="translate(128 128) scale(%.2f) translate(-128 -128)">\n'
        '    <path fill="%s" d="%s"/>\n'
        "  </g>"
        % (DISC_R, disc_fill, MARK_SCALE, blade_fill, blade)
    )


def standalone(blade: str, disc_fill: str, blade_fill: str) -> str:
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">\n'
            "%s\n</svg>\n" % mark_svg(blade, disc_fill, blade_fill))


def wordmark(x, y, ink) -> str:
    return ('  <g transform="translate(%.2f %s) scale(%s)">\n    <path fill="%s" d="%s"/>\n  </g>'
            % (x, y, WM_S, ink, WM))


def wm_w() -> float:
    return WM_W * WM_S


def lockup(blade: str, disc_fill: str, blade_fill: str, wm_ink: str) -> str:
    """Circular mark + wordmark, mark column 160 tall."""
    gap = 36.0
    total = 160.0 + gap + wm_w()
    inner = mark_svg(blade, disc_fill, blade_fill).replace("\n", "\n    ")
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="%.2f" height="160" '
            'viewBox="0 0 %.2f 160">\n'
            '  <svg x="0" y="0" width="160" height="160" viewBox="0 0 256 256">\n    %s\n  </svg>\n%s\n</svg>\n'
            % (total, total, inner, wordmark(160 + gap, 24, wm_ink)))


def lockup_stacked(blade: str, disc_fill: str, blade_fill: str, wm_ink: str) -> str:
    total = wm_w()
    inner = mark_svg(blade, disc_fill, blade_fill).replace("\n", "\n    ")
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="%.2f" height="304" '
            'viewBox="0 0 %.2f 304">\n'
            '  <svg x="%.2f" y="0" width="160" height="160" viewBox="0 0 256 256">\n    %s\n  </svg>\n%s\n</svg>\n'
            % (total, total, (total - 160) / 2, inner, wordmark(0, 192, wm_ink)))


def save(path: Path, body: str) -> None:
    path.write_text(body, encoding="utf-8", newline="\n")
    print("wrote", path.relative_to(ROOT))


# ------------------------------------------------------------------ drift guard
def norm_points(d: str) -> list[tuple[float, float]]:
    """Absolute M/L/H/V/Z only -- enough for the paths this family uses."""
    if re.search(r"[mlhvz]", d):
        raise AssertionError("relative path commands are not supported here")
    pts: list[tuple[float, float]] = []
    cur = (0.0, 0.0)
    toks = re.findall(r"[A-Za-z]|-?\d+\.?\d*", d)
    i = 0
    cmd = ""
    while i < len(toks):
        t = toks[i]
        if t.isalpha():
            cmd = t
            i += 1
            continue
        if cmd == "M":
            cur = (float(t), float(toks[i + 1]))
            pts.append(cur)
            cmd = "L"
            i += 2
        elif cmd == "L":
            cur = (float(t), float(toks[i + 1]))
            pts.append(cur)
            i += 2
        elif cmd == "H":
            cur = (float(t), cur[1])
            pts.append(cur)
            i += 1
        elif cmd == "V":
            cur = (cur[0], float(t))
            pts.append(cur)
            i += 1
        else:
            raise AssertionError(f"unexpected token {t!r} after {cmd!r}")
    return pts


def same_shape(a: str, b: str) -> bool:
    pa, pb = norm_points(a), norm_points(b)
    return len(pa) == len(pb) and all(
        abs(x - u) < 0.02 and abs(y - v) < 0.02 for (x, y), (u, v) in zip(pa, pb))


def verify_component() -> None:
    """components/brand/KerfMark.tsx must carry the same geometry this builds.

    The in-page mark and the shipped icon drifted apart once already, and
    nothing failed -- so compare them here rather than trusting both to be
    edited in step.
    """
    tsx = (ROOT / "components" / "brand" / "KerfMark.tsx").read_text(encoding="utf-8")

    def const(name: str) -> str:
        m = re.search(r'const %s = "([^"]+)"' % name, tsx)
        assert m, f"KerfMark.tsx lost its {name} constant"
        return m.group(1)

    blade = const("BLADE")
    bad = [] if same_shape(blade, MAIN_BLADE) else ["BLADE"]
    disc = re.search(r'<circle cx="128" cy="128" r="([\d.]+)"', tsx)
    if not disc or float(disc.group(1)) != DISC_R:
        bad.append("DISC radius")
    scale = re.search(r'scale\(([\d.]+)\)', tsx)
    if not scale or float(scale.group(1)) != MARK_SCALE:
        bad.append("MARK scale")
    if bad:
        raise SystemExit("KerfMark.tsx no longer matches the built family: " + ", ".join(bad))
    print("guard ok  KerfMark.tsx matches the built geometry")


# ------------------------------------------------------------------ vectors
verify_component()
if os.environ.get("KERF_BRAND_CHECK"):       # guard only, write nothing
    raise SystemExit(0)

save(LOGO / "kerf-app-icon.svg", standalone(MAIN_BLADE, ACCENT, BLACK))
save(LOGO / "kerf-app-icon-white.svg", standalone(MAIN_BLADE, WHITE, BLACK))
save(LOGO / "kerf-app-icon-small.svg", standalone(MICRO_BLADE, ACCENT, BLACK))
save(LOGO / "kerf-app-icon-small-white.svg", standalone(MICRO_BLADE, WHITE, BLACK))
save(LOGO / "kerf-logo-icon.svg", lockup(MAIN_BLADE, ACCENT, BLACK, BLACK))
save(LOGO / "kerf-logo-icon-white.svg", lockup(MAIN_BLADE, WHITE, BLACK, WHITE))
save(LOGO / "kerf-logo-stacked.svg", lockup_stacked(MAIN_BLADE, ACCENT, BLACK, BLACK))
save(LOGO / "kerf-logo-stacked-white.svg", lockup_stacked(MAIN_BLADE, WHITE, BLACK, WHITE))

for suffix, disc_fill, wm_ink in (
    ("", ACCENT, BLACK),
    ("-white", WHITE, WHITE),
):
    save(LOGO / f"kerf-mark{suffix}.svg", standalone(MAIN_BLADE, disc_fill, BLACK))
    save(LOGO / f"kerf-mark-small{suffix}.svg", standalone(MICRO_BLADE, disc_fill, BLACK))
    save(LOGO / f"kerf-logo{suffix}.svg", lockup(MAIN_BLADE, disc_fill, BLACK, wm_ink))

save(ASSETS / "icon.svg", standalone(MAIN_BLADE, ACCENT, BLACK))


# ------------------------------------------------------------------ rasters
def raster(svg_text: str, px: int) -> Image.Image:
    """Render at exactly px. The root <svg> must be resized: a 256-wide SVG in
    a 16px window is *cropped*, not scaled, which silently yields corner-only
    icon frames."""
    sized = re.sub(
        r"<svg([^>]*)>",
        lambda m: "<svg%s width=\"%d\" height=\"%d\">" % (
            re.sub(r'\s(width|height)="[\d.]+"', "", m.group(1)), px, px),
        svg_text, count=1)
    page = TMP / "r.html"
    page.write_text('<!doctype html><meta charset="utf-8"><style>html,body{margin:0;padding:0;'
                    "width:%dpx;height:%dpx;overflow:hidden}svg{display:block}"
                    "</style>%s" % (px, px, sized),
                    encoding="utf-8")
    out = TMP / "r.png"
    subprocess.run([CHROME, "--headless", "--disable-gpu", "--hide-scrollbars",
                    "--default-background-color=00000000", "--force-device-scale-factor=1",
                    "--window-size=%d,%d" % (px, px), "--screenshot=" + str(out),
                    "file:///" + str(page).replace("\\", "/")], capture_output=True)
    img = Image.open(out).convert("RGBA")
    if img.size != (px, px):
        img = img.resize((px, px), Image.LANCZOS)
    # the icon must fill the frame -- a crop would leave a corner-sized bbox.
    # The circular badge loses a pixel to antialiasing at 16px, hence 0.84.
    box = img.getchannel("A").point(lambda v: 255 if v > 128 else 0).getbbox()
    span_w, span_h = (box[2] - box[0]) / px, (box[3] - box[1]) / px
    if min(span_w, span_h) < 0.84:
        raise SystemExit(f"raster({px}) fills only {span_w:.2f}x{span_h:.2f} of the frame")
    return img


def write_ico(path: Path, frames: list[tuple[int, Image.Image]]) -> None:
    """ICONDIR + one PNG-compressed entry per size.

    Pillow's ICO save has no append_images support (it silently writes one
    frame) and its `sizes` kwarg resamples a single master, which would blur
    the <=24px art that is deliberately drawn from the micro mark.
    """
    import struct

    blobs = []
    for _size, img in frames:
        buf = io.BytesIO()
        img.save(buf, "PNG", optimize=True)
        blobs.append(buf.getvalue())

    header = struct.pack("<HHH", 0, 1, len(frames))
    offset = 6 + 16 * len(frames)
    entries = []
    for (size, _img), blob in zip(frames, blobs):
        wh = 0 if size >= 256 else size          # 0 means 256 in the ICO header
        entries.append(struct.pack("<BBBBHHII", wh, wh, 0, 0, 1, 32, len(blob), offset))
        offset += len(blob)
    path.write_bytes(header + b"".join(entries) + b"".join(blobs))


COLOUR_ICON = standalone(MAIN_BLADE, ACCENT, BLACK)
MICRO_ICON = standalone(MICRO_BLADE, ACCENT, BLACK)

frames = []
for size in (16, 20, 24, 32, 40, 48, 64, 128, 256):
    src = MICRO_ICON if size <= 24 else COLOUR_ICON
    frame = raster(src, size)
    frames.append((size, frame))
    frame.save(LOGO / f"kerf-app-icon-{size}.png")
    print("frame", size)

write_ico(ASSETS / "kerf.ico", frames)
print("wrote assets/kerf.ico", [f[0] for f in frames],
      (ASSETS / "kerf.ico").stat().st_size, "bytes")
raster(COLOUR_ICON, 512).save(LOGO / "kerf-app-icon-512.png")
raster(COLOUR_ICON, 1024).save(ASSETS / "kerf.png")
raster(COLOUR_ICON, 1024).save(LOGO / "kerf-app-icon-1024.png")
print("wrote assets/kerf.png 1024")
raster(COLOUR_ICON, 512).save(ROOT / "app" / "icon.png")
print("wrote app/icon.png 512")
