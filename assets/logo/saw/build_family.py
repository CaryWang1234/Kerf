"""Build the shipped Kerf icon family from the saw geometry in gen.py.

One source of truth: every vector and raster brand asset is emitted from the
same numbers components/brand/KerfMark.tsx carries, so the desktop icon cannot
drift from the in-page mark again.

  kerf-mark{,-white}.svg            one-ink mark, for stamps and mono UI
  kerf-mark-small{,-white}.svg      micro mark, the <=24px optical variant
  kerf-app-icon{,-white}.svg        tile + colour mark
  kerf-app-icon-small{,-white}.svg  tile + micro mark, tighter corner
  kerf-logo{,-white}.svg            mark + wordmark
  kerf-logo-icon{,-white}.svg       tile + wordmark
  kerf-logo-stacked{,-white}.svg    tile over wordmark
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

# The wordmark is unchanged from the approved lockup, so read it straight out
# of the shipped file. A hand-copied path literal silently corrupts itself when
# two numbers end up adjacent ("304.79 14.08" -> "304.7914.08").
_wm_src = (LOGO / "kerf-wordmark.svg").read_text(encoding="utf-8")
WM = re.search(r'<path[^>]*\sd="([^"]+)"', _wm_src).group(1)
_vb = [float(v) for v in re.search(r'viewBox="([^"]+)"', _wm_src).group(1).split()]
WM_W, WM_H, WM_S = _vb[2], _vb[3], 1.12


# ------------------------------------------------------------------ geometry
def bbox_of(d: str) -> tuple[float, float, float, float]:
    nums = [float(n) for n in re.findall(r"-?\d+\.?\d*", d)]
    xs, ys = nums[0::2], nums[1::2]
    return min(xs), min(ys), max(xs), max(ys)


def circle_box(c) -> tuple[float, float, float, float]:
    return c[0] - c[2], c[1] - c[2], c[0] + c[2], c[1] + c[2]


def union(*boxes):
    return (min(b[0] for b in boxes), min(b[1] for b in boxes),
            max(b[2] for b in boxes), max(b[3] for b in boxes))


def vb(box, pad=4.0) -> str:
    return "%.2f %.2f %.2f %.2f" % (box[0] - pad, box[1] - pad,
                                     box[2] - box[0] + 2 * pad, box[3] - box[1] + 2 * pad)


# the cube mark: sawn block + sun, kerf and front seam are transparent holes
CUBE = dict(hole=gen.KERF_HOLE, seam=gen.FRONT, body=gen.CU[0], sun=gen.SUN2)
CUBE_BOX = union(bbox_of(CUBE["body"]), circle_box(CUBE["sun"]))

# the micro mark: 2 teeth, heavy band, big sun, no kerf holes
MICRO_D = gen.blade((16.0, 220.0), (240.0, 46.0), (104, 38), 30, 2)
MICRO_SUN = (184.0, 66.0, 56.0)
MICRO = dict(hole=None, seam=None, body=MICRO_D, sun=MICRO_SUN)
MICRO_BOX = union(bbox_of(MICRO_D), circle_box(MICRO_SUN))


# ------------------------------------------------------------------ builders
def mark_svg(m, ink, sun_fill) -> str:
    """Inner markup for one mark on the 256 grid (no <svg> wrapper)."""
    parts = []
    if m["hole"]:
        parts.append("<defs>\n"
                     '  <mask id="kerf" maskUnits="userSpaceOnUse" x="0" y="0" width="256" height="256">\n'
                     '    <rect width="256" height="256" fill="#fff"/>\n'
                     '    <path fill="#000" d="%s"/>\n'
                     '    <path fill="none" stroke="#000" stroke-width="%s" d="%s"/>\n'
                     "  </mask>\n</defs>" % (m["hole"], gen.SEAM, m["seam"]))
    parts.append('<circle cx="%.2f" cy="%.2f" r="%.2f" fill="%s"/>'
                 % (m["sun"][0], m["sun"][1], m["sun"][2], sun_fill))
    mask = ' mask="url(#kerf)"' if m["hole"] else ""
    parts.append('<path fill="%s"%s d="%s"/>' % (ink, mask, m["body"]))
    return "\n".join(parts)


def standalone(m, ink, sun_fill) -> str:
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="%s">\n'
            "%s\n</svg>\n" % (vb(union(bbox_of(m["body"]), circle_box(m["sun"]))),
                              mark_svg(m, ink, sun_fill)))


def tile(m, tile_fill, mark_fill, sun_fill, rx, box_wh=(184.18, 195.0)) -> str:
    """Rounded tile with the mark fitted to a centred content box."""
    box = union(bbox_of(m["body"]), circle_box(m["sun"]))
    w, h = box[2] - box[0], box[3] - box[1]
    s = min(box_wh[0] / w, box_wh[1] / h)
    dw, dh = w * s, h * s
    x, y = (256 - dw) / 2, (256 - dh) / 2
    inner = mark_svg(m, mark_fill, sun_fill).replace("\n", "\n    ")
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">\n'
            '  <rect width="256" height="256" rx="%s" fill="%s"/>\n'
            '  <svg x="%.2f" y="%.2f" width="%.2f" height="%.2f" viewBox="%s">\n    %s\n  </svg>\n'
            "</svg>\n" % (rx, tile_fill, x, y, dw, dh, vb(box), inner))


def wordmark(x, y, ink) -> str:
    return ('  <g transform="translate(%.2f %s) scale(%s)">\n    <path fill="%s" d="%s"/>\n  </g>'
            % (x, y, WM_S, ink, WM))


def wm_w() -> float:
    return WM_W * WM_S


def lockup_mark(m, ink, sun_fill) -> str:
    """Bare mark + wordmark, mark column 160 tall."""
    box = union(bbox_of(m["body"]), circle_box(m["sun"]))
    mw = 160.0 * (box[2] - box[0]) / (box[3] - box[1])
    gap = 32.0
    total = mw + gap + wm_w()
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="%.2f" height="160" '
            'viewBox="0 0 %.2f 160">\n'
            '  <svg x="0" y="0" width="%.2f" height="160" viewBox="%s">\n    %s\n  </svg>\n%s\n</svg>\n'
            % (total, total, mw, vb(box),
               mark_svg(m, ink, sun_fill).replace("\n", "\n    "),
               wordmark(mw + gap, 24, ink)))


def lockup_tile(m, wm_ink) -> str:
    """Black tile + colour mark, plus the wordmark in wm_ink."""
    gap = 36.0
    total = 160 + gap + wm_w()
    inner = tile(m, BLACK, WHITE, ACCENT, 56).split("\n", 1)[1].rsplit("</svg>", 1)[0].rstrip()
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="%.2f" height="160" '
            'viewBox="0 0 %.2f 160">\n'
            '  <svg x="0" y="0" width="160" height="160" viewBox="0 0 256 256">\n%s\n  </svg>\n%s\n</svg>\n'
            % (total, total, inner, wordmark(160 + gap, 24, wm_ink)))


def lockup_stacked(m, wm_ink) -> str:
    total = wm_w()
    inner = tile(m, BLACK, WHITE, ACCENT, 56).split("\n", 1)[1].rsplit("</svg>", 1)[0].rstrip()
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="%.2f" height="304" '
            'viewBox="0 0 %.2f 304">\n'
            '  <svg x="%.2f" y="0" width="160" height="160" viewBox="0 0 256 256">\n%s\n  </svg>\n%s\n</svg>\n'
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

    pairs = {"BODY": CUBE["body"], "KERF": CUBE["hole"], "SEAM": CUBE["seam"]}
    bad = [n for n, want in pairs.items() if not same_shape(const(n), want)]
    sun = re.search(r'<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"', tsx)
    assert sun, "KerfMark.tsx lost its sun circle"
    if tuple(float(v) for v in sun.groups()) != (CUBE["sun"][0], CUBE["sun"][1], CUBE["sun"][2]):
        bad.append("SUN")
    # stroke width is not part of the path data, so compare it by hand -- a
    # seam left at the old weight is exactly the silent drift this guards.
    stroke = re.search(r'strokeWidth="([\d.]+)"', tsx)
    if not stroke or float(stroke.group(1)) != gen.SEAM:
        bad.append("SEAM width")
    if bad:
        raise SystemExit("KerfMark.tsx no longer matches the built family: " + ", ".join(bad))
    print("guard ok  KerfMark.tsx matches the built geometry")


# ------------------------------------------------------------------ vectors
verify_component()
if os.environ.get("KERF_BRAND_CHECK"):       # guard only, write nothing
    raise SystemExit(0)

save(LOGO / "kerf-app-icon.svg", tile(CUBE, BLACK, WHITE, ACCENT, 56))
save(LOGO / "kerf-app-icon-white.svg", tile(CUBE, WHITE, BLACK, ACCENT, 56))
save(LOGO / "kerf-app-icon-small.svg", tile(MICRO, BLACK, WHITE, ACCENT, 40, (224.0, 234.0)))
save(LOGO / "kerf-app-icon-small-white.svg",
     tile(MICRO, WHITE, BLACK, ACCENT, 40, (224.0, 234.0)))
save(LOGO / "kerf-logo-icon.svg", lockup_tile(CUBE, BLACK))
save(LOGO / "kerf-logo-icon-white.svg", lockup_tile(CUBE, WHITE))
save(LOGO / "kerf-logo-stacked.svg", lockup_stacked(CUBE, BLACK))
save(LOGO / "kerf-logo-stacked-white.svg", lockup_stacked(CUBE, WHITE))

for suffix, ink in {"": BLACK, "-white": WHITE}.items():
    save(LOGO / f"kerf-mark{suffix}.svg", standalone(CUBE, ink, ink))
    save(LOGO / f"kerf-mark-small{suffix}.svg", standalone(MICRO, ink, ink))
    save(LOGO / f"kerf-logo{suffix}.svg", lockup_mark(CUBE, ink, ink))

save(ASSETS / "icon.svg", tile(CUBE, BLACK, WHITE, ACCENT, 56))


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
    # the tile must fill the frame -- a crop would leave a corner-sized bbox
    box = img.getchannel("A").point(lambda v: 255 if v > 128 else 0).getbbox()
    span_w, span_h = (box[2] - box[0]) / px, (box[3] - box[1]) / px
    if min(span_w, span_h) < 0.9:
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


COLOUR_TILE = tile(CUBE, BLACK, WHITE, ACCENT, 56)
MICRO_TILE = tile(MICRO, BLACK, WHITE, ACCENT, 40, (224.0, 234.0))

frames = []
for size in (16, 20, 24, 32, 40, 48, 64, 128, 256):
    src = MICRO_TILE if size <= 24 else COLOUR_TILE
    frames.append((size, raster(src, size)))
    print("frame", size)

write_ico(ASSETS / "kerf.ico", frames)
print("wrote assets/kerf.ico", [f[0] for f in frames],
      (ASSETS / "kerf.ico").stat().st_size, "bytes")
raster(COLOUR_TILE, 1024).save(ASSETS / "kerf.png")
print("wrote assets/kerf.png 1024")
raster(COLOUR_TILE, 512).save(ROOT / "app" / "icon.png")
print("wrote app/icon.png 512")
