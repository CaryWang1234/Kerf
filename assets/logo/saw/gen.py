"""Kerf saw-mark generator. Parametric geometry on the 256 grid.

House rules (from assets/logo): 256 viewBox, flat ink, the kerf is
transparent negative space, one accent, no gradients. 1 kerf = 12/256.
"""
import math
import os

OUT = os.path.dirname(os.path.abspath(__file__))
os.makedirs(OUT, exist_ok=True)

INK = "#000000"
ACCENT = "#F2C14E"          # = --kerf-warn, the one accent
HOLE = "#000"               # mask cut-outs (3-digit: never re-coloured)
KERF = 12                   # clearance the saw leaves around itself
SEAM = 12                   # 1 kerf = 12/256, same weight as the cube seams


# ------------------------------------------------------------------ vectors
def sub(a, b): return (a[0] - b[0], a[1] - b[1])
def add(a, b): return (a[0] + b[0], a[1] + b[1])
def mul(a, k): return (a[0] * k, a[1] * k)
def unit(a):
    l = math.hypot(*a) or 1.0
    return (a[0] / l, a[1] / l)
def perp(a): return (a[1], -a[0])            # 90deg CCW in y-down space
def f(p): return "%.2f %.2f" % (p[0], p[1])


# ------------------------------------------------------------------ blade
def blade(a, b, band, depth, teeth, rake=0.34):
    """Closed blade. `band` = spine-side thickness, or a (butt, tip) pair for
    a tapered hand-saw profile. `depth` = tooth height on the cutting side,
    `rake` = set-back of the tooth face (0 = isoceles mountain)."""
    d = unit(sub(b, a))
    n = perp(d)                                     # cutting side
    butt, tip = (band, band) if isinstance(band, (int, float)) else band
    pitch = math.hypot(*sub(b, a)) / teeth
    seg = ["M %s" % f(add(a, mul(n, -butt))), "L %s" % f(a)]
    for i in range(teeth):
        s = add(a, mul(d, pitch * i))
        e = add(a, mul(d, pitch * (i + 1)))
        t = add(add(s, mul(d, pitch * (0.5 + rake))), mul(n, depth))
        seg += ["L %s" % f(s), "L %s" % f(t), "L %s" % f(e)]
    seg += ["L %s" % f(add(b, mul(n, -tip))), "Z"]
    return " ".join(seg)


def clearance(a, b, band, depth, gap):
    """The stripe of material this saw removes -- the kerf itself."""
    d = unit(sub(b, a))
    n = perp(d)
    butt, tip = (band, band) if isinstance(band, (int, float)) else band
    a2, b2 = sub(a, mul(d, gap)), add(b, mul(d, gap))
    o1, o2 = add(a2, mul(n, depth + gap)), add(b2, mul(n, depth + gap))
    i1, i2 = add(a2, mul(n, -(butt + gap))), add(b2, mul(n, -(tip + gap)))
    return "M %s L %s L %s L %s Z" % (f(o1), f(o2), f(i2), f(i1))


def cut_above(a, b, half, reach=320):
    """The kerf plus everything on the cutting side of it -- the sawn-off
    piece does not stay in the frame, so no sliver floats above the slit."""
    d = unit(sub(b, a))
    n = perp(d)
    a2, b2 = sub(a, mul(d, KERF)), add(b, mul(d, KERF))
    o1, o2 = add(a2, mul(n, reach)), add(b2, mul(n, reach))
    i1, i2 = add(a2, mul(n, -half)), add(b2, mul(n, -half))
    return "M %s L %s L %s L %s Z" % (f(o1), f(o2), f(i2), f(i1))


def cube(cx, cy, hw, hh):
    t = (cx, cy - 2 * hh)
    ur = (cx + hw, cy - hh)
    lr = (cx + hw, cy + hh)
    bo = (cx, cy + 2 * hh)
    ll = (cx - hw, cy + hh)
    ul = (cx - hw, cy - hh)
    c = (cx, cy)
    body = "M %s L %s L %s L %s L %s L %s Z" % (
        f(t), f(ur), f(lr), f(bo), f(ll), f(ul))
    seams = "M %s L %s M %s L %s M %s L %s" % (f(ul), f(c), f(ur), f(c), f(bo), f(c))
    return body, seams


# ------------------------------------------------------------------ output
def wrap(inner):
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" '
            'viewBox="0 0 256 256">\n%s\n</svg>\n' % inner)


def disc(c, fill=ACCENT):
    return '  <circle cx="%.2f" cy="%.2f" r="%.2f" fill="%s"/>' % (c[0], c[1], c[2], fill)


def ink(p, mask=None, color=INK):
    return '  <path d="%s" fill="%s"%s/>' % (
        p, color, ' mask="url(#%s)"' % mask if mask else "")


def kerf_mask(mask_id, holes, strokes=()):
    """Negative space only -- everything cut away is a mask hole, never paint."""
    body = ["    <path d=\"%s\" fill=\"%s\"/>" % (h, HOLE) for h in holes]
    body += ['    <path d="%s" fill="none" stroke="%s" stroke-width="%s"/>'
             % (s, HOLE, SEAM) for s in strokes]
    return ("<defs>\n  <mask id=\"%s\" maskUnits=\"userSpaceOnUse\" x=\"0\" y=\"0\" "
            "width=\"256\" height=\"256\">\n    <rect width=\"256\" height=\"256\" fill=\"#fff\"/>\n"
            "%s\n  </mask>\n</defs>" % (mask_id, "\n".join(body)))


def reverse(body):
    return (body.replace(INK, "#FFFFFF").replace(ACCENT, "#FFFFFF")
            .replace('stroke="#FFFFFF"', 'stroke="#000000"'))


# ---- shared geometry -------------------------------------------------------
A, B = (20.0, 186.0), (226.0, 58.0)     # cutting edge: butt low-left -> tip high-right
TAPER = (58, 12)
DEPTH, TEETH = 16, 7
SUN = (196.0, 46.0, 38.0)


# ---- 00: the user's original, redrawn on the grid --------------------------
def original():
    a, b = (30.0, 30.0), (256.0, 256.0)
    d = unit(sub(b, a)); n = perp(d)
    pitch = math.hypot(*sub(b, a)) / 8
    seg = ["M %s" % f(a)]
    for i in range(8):
        s = add(a, mul(d, pitch * i)); e = add(a, mul(d, pitch * (i + 1)))
        t = add(add(s, mul(d, pitch * 0.5)), mul(n, 26))
        seg += ["L %s" % f(s), "L %s" % f(t), "L %s" % f(e)]
    seg += ["L %s" % f((256, 256)), "L %s" % f((0, 256)), "Z"]
    return wrap('  <circle cx="131" cy="108" r="34" fill="%s"/>\n%s'
                % (ACCENT, ink(" ".join(seg))))


# ---- 01: tapered saw + sun, the teeth biting the light ---------------------
v01 = wrap("\n".join([disc(SUN), ink(blade(A, B, TAPER, DEPTH, TEETH))]))


# ---- 02: the cube sawn through -- a clean straight kerf, no tooth imprint --
# Cut at exactly 2:1 so it is parallel to the cube's own top-face edges, and
# only the front vertical seam survives below it: kerf + 3 seams shatters the
# silhouette into islands.
C2A, C2B = (18.0, 150.0), (238.0, 40.0)
SUN2 = (166.0, 80.0, 34.0)
CU = cube(112, 150, 84, 42)
FRONT = "M %.2f %.2f L %.2f %.2f" % (112, 150, 112, 234)
KERF_HOLE = cut_above(C2A, C2B, 15 + KERF)
M2 = kerf_mask("kerf", [KERF_HOLE], [FRONT])
v02 = wrap("\n".join([M2, disc(SUN2), ink(CU[0], "kerf")]))


# ---- 03: optical variant for 16-32px (3 teeth, heavy band, big sun) --------
v03 = wrap("\n".join([
    disc((198.0, 48.0, 46.0)),
    ink(blade((18.0, 198.0), (226.0, 62.0), (88, 26), 26, 3)),
]))


# ---- 04: one-ink build of 02 -- reverses with no other change --------------
v04 = wrap("\n".join([M2, disc(SUN2, INK), ink(CU[0], "kerf")]))


# ---- 05: micro mark for <=20px -- 2 teeth, fills the frame -----------------
v05 = wrap("\n".join([
    disc((184.0, 66.0, 56.0)),
    ink(blade((16.0, 220.0), (240.0, 46.0), (104, 38), 30, 2)),
]))


files = {
    "kerf-saw-00-original.svg": original(),
    "kerf-saw-01.svg": v01,
    "kerf-saw-01-white.svg": reverse(v01),
    "kerf-saw-02-cube.svg": v02,
    "kerf-saw-02-cube-white.svg": reverse(v02),
    "kerf-saw-03-small.svg": v03,
    "kerf-saw-03-small-white.svg": reverse(v03),
    "kerf-saw-04-mono.svg": v04,
    "kerf-saw-04-mono-white.svg": reverse(v04),
    "kerf-saw-05-micro.svg": v05,
    "kerf-saw-05-micro-white.svg": reverse(v05),
}
for name, body in files.items():
    with open(os.path.join(OUT, name), "w", encoding="utf-8", newline="\n") as fh:
        fh.write(body)
print(" ".join(files))
