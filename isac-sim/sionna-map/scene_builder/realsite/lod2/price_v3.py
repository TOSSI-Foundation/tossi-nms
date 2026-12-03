#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""price_v3.py - Price Hall (VT 0102, OSM way 32953605, 1907), clean measured geometry.

v1 drew the roof as a 0.5 m height grid and the dormers as grown LiDAR cells: right on average
but bumpy and blocky. v2 builds the same measured shapes from exact planes. Every number is from
the 2017 USGS LiDAR in the building's axes (work/price_hall, work/price_wide: price_units.py,
price_more.py); the user's oblique photographs were used only to read the forms (hipped dormers,
horseshoe stair, deck with ventilators), never for sizes. Heights: metres above 621.73 m NAVD88.

  plan          body u +-26.17 x v +-9.54; end pavilions u 12.07..26.17 widen it to v +-11.14
                (survey outline, symmetric to 0.2 m; the four notch corners averaged)
  roof          one pitch on every side, i.e. the L-infinity straight skeleton of the plan:
                15.68 at the wall, bellcast to 16.17 at 1.25 m in, then 0.473 (25.3 deg) up to the
                flat deck at 19.17. Residual against the LiDAR by distance band: -0.01..+0.06 m.
                Built from cells cut by every line where the skeleton can bend, so each face is planar.
  dormers       13 hipped dormers (pooled): 2.8 m wide, face 1.6 m in from the wall, eaves 18.10,
                hips at the roof's own pitch to a ridge at 18.76 that runs back into the roof.
                Centres from each dormer's own returns.
  roof units    ventilators and vents above the deck/upper slope: hard returns > 19.45 m, one box each
                at its own extent and height.
  portico       u -2.49..2.48, out to v -12.52, flat top 8.22.
  front stair   landing 3.40 (v -12.5..-13.9); two quarter-circle flights round a centre at
                (0, -18.6), radii 3.6-5.0, down to the pavement (-0.38); planter core 1.60.
  west link     the roofed link toward the next building, top from its returns, clipped to where no
                other building of the site stands.
  fire escape   steel landings at its measured levels (east end).
Not modelled (the scan cannot show them): eave overhang and gutters, windows, wall relief, the
fire escape below its top landings, the arch under the stair.

  v3 finish (from the user's photographs, not measurable in the scan): window grid (4 floors
  + basement, ~2 m bays), pale eave cornice 0.45 m, dormer windows, portico cap and arched door,
  stair balustrades (top 0.6 m above the steps, as measured at the landing), fire escape to the ground.

    price_v3.py <out_dir>
"""
import json
import math
import sys

import numpy as np
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import polygonize, unary_union
import mapbox_earcut as earcut

sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model, SLATE, STONE, LIME

M = Model("/home/master/realsite/lod2/work/price_hall")
W_ = Model("/home/master/realsite/lod2/work/price_wide")       # 14 m surroundings, same axes
OUT = sys.argv[1]
ZB = -1.6
DECK_C = (70, 72, 78); RIM_C = (146, 112, 84); VENT_C = (150, 176, 160); DORMER_C = (118, 122, 130)
STEEL_C = (60, 62, 66)

# ---------------------------------------------------------------- plan and roof profile ---
L, PV, W, w = 26.17, 12.07, 11.14, 9.54
OUTL = Polygon([(L, -W), (PV, -W), (PV, -w), (-PV, -w), (-PV, -W), (-L, -W), (-L, W), (-PV, W), (-PV, w),
                (PV, w), (PV, W), (L, W)])
EAVE, BELL_D, BELL_Z, PITCH, DECK = 15.68, 1.25, 16.17, 0.473, 19.17
D_FLAT = BELL_D + (DECK - BELL_Z) / PITCH                     # 7.59 m in from the wall


def prof(d):
    if d < BELL_D:
        return EAVE + d * (BELL_Z - EAVE) / BELL_D
    return min(BELL_Z + PITCH * (d - BELL_D), DECK)


SEGS = list(zip(list(OUTL.exterior.coords)[:-1], list(OUTL.exterior.coords)[1:]))


def dinf(u, v):
    """L-infinity distance from (u, v) to the outline (exact: min over its axis-parallel walls)"""
    best = 1e9
    for (a0, b0), (a1, b1) in SEGS:
        if abs(b0 - b1) < 1e-9:                                # wall along u at v = b0
            dx = max(min(a0, a1) - u, 0.0, u - max(a0, a1)); dd = max(dx, abs(v - b0))
        else:                                                  # wall along v at u = a0
            dy = max(min(b0, b1) - v, 0.0, v - max(b0, b1)); dd = max(dy, abs(u - a0))
        best = min(best, dd)
    return best


def roof_cells():
    """cells inside which the roof is one plane: cut by every wall line, its offsets at the
    profile breaks, the 45-degree lines through every corner and the midlines between walls"""
    xs = sorted({round(p[0], 4) for p in OUTL.exterior.coords}); ys = sorted({round(p[1], 4) for p in OUTL.exterior.coords})
    R = 40.0
    lines = []
    for x in xs:
        for o in (0.0, BELL_D, -BELL_D, D_FLAT, -D_FLAT):
            lines.append(LineString([(x + o, -R), (x + o, R)]))
    for y in ys:
        for o in (0.0, BELL_D, -BELL_D, D_FLAT, -D_FLAT):
            lines.append(LineString([(-R, y + o), (R, y + o)]))
    for i in range(len(xs)):
        for j in range(i + 1, len(xs)):
            lines.append(LineString([((xs[i] + xs[j]) / 2, -R), ((xs[i] + xs[j]) / 2, R)]))
    for i in range(len(ys)):
        for j in range(i + 1, len(ys)):
            lines.append(LineString([(-R, (ys[i] + ys[j]) / 2), (R, (ys[i] + ys[j]) / 2)]))
    for x, y in OUTL.exterior.coords:
        lines.append(LineString([(x - R, y - R), (x + R, y + R)]))
        lines.append(LineString([(x - R, y + R), (x + R, y - R)]))
    for it in range(4):
        cells = [c for c in polygonize(unary_union(lines + [OUTL.exterior])) if OUTL.contains(c.representative_point())]
        bad = [c for c in cells if cell_error(c) > 1e-4]
        if not bad:
            break
        # skeleton lines can also start at interior nodes: cut the bent cells through their corners
        for c in bad:
            for x, y in list(c.exterior.coords)[:-1]:
                lines += [LineString([(x - R, y - R), (x + R, y + R)]), LineString([(x - R, y + R), (x + R, y - R)]),
                          LineString([(x, -R), (x, R)]), LineString([(-R, y), (R, y)])]
    return cells


def cell_error(c):
    """how far the roof inside a cell is from the plane through its corners (m)"""
    pts = np.array(c.exterior.coords)[:-1]
    z = np.array([prof(dinf(*p)) for p in pts])
    A = np.c_[np.ones(len(pts)), pts]
    coef = np.linalg.lstsq(A, z, rcond=None)[0]
    worst = float(np.abs(A @ coef - z).max())
    tri = earcut.triangulate_float64(pts, np.array([len(pts)], np.uint32)).reshape(-1, 3)
    for i, j, k in tri:
        for wts in ((1 / 3, 1 / 3, 1 / 3), (0.6, 0.2, 0.2), (0.2, 0.6, 0.2), (0.2, 0.2, 0.6)):
            q = wts[0] * pts[i] + wts[1] * pts[j] + wts[2] * pts[k]
            worst = max(worst, abs(prof(dinf(*q)) - (coef[0] + coef[1] * q[0] + coef[2] * q[1])))
    return worst


CELLS = roof_cells()


def check_planar():
    return max(cell_error(c) for c in CELLS)


# ---------------------------------------------------------------- measured pieces ---
G = M.G
uu, vv, zz = W_.u, W_.v, W_.z
hard = (W_.cls == 1) & (W_.nr == 1)
DINF = np.array([dinf(a, b) if OUTL.contains(Point(a, b)) else -1.0 for a, b in zip(uu, vv)])
RESID = zz - np.array([prof(d) if d >= 0 else 0 for d in DINF])

DW, DFACE, DEAVE, DRIDGE = 1.4, 1.6, 18.10, 18.10 + 1.4 * PITCH     # dormer half width, face, eave, ridge
DORM_APPROX = [("v", -1, -19.3, W), ("v", -1, -8.9, w), ("v", -1, -0.1, w), ("v", -1, 8.5, w), ("v", -1, 18.9, W),
               ("v", +1, -19.3, W), ("v", +1, -5.4, w), ("v", +1, 5.8, w), ("v", +1, 18.95, W),
               ("u", -1, -3.0, L), ("u", -1, 3.1, L), ("u", +1, -3.2, L), ("u", +1, 3.3, L)]


def dormer_centre(axis, sgn, a0, face):
    """middle of the dormer's own returns across its width (above the roof, below the deck units)"""
    if axis == "v":
        lat, n = uu, face - sgn * vv
    else:
        lat, n = vv, face - sgn * uu
    k = hard & (np.abs(lat - a0) < 2.2) & (n > 1.2) & (n < 6) & (RESID > 0.4) & (zz < 18.95)
    if k.sum() < 8:
        return a0
    return float((np.percentile(lat[k], 2) + np.percentile(lat[k], 98)) / 2)


DORMERS = [(ax, s, dormer_centre(ax, s, a, f), f) for ax, s, a, f in DORM_APPROX]


def deck_units():
    """boxes for everything standing above 19.45 m on the roof"""
    from scipy.cluster.hierarchy import fcluster, linkage
    k = hard & (DINF > 4.0) & (zz > 19.45) & (zz < 22)
    lab = fcluster(linkage(np.c_[uu[k], vv[k]], "single"), 0.8, "distance")
    out = []
    for i in range(1, lab.max() + 1):
        q = lab == i
        if q.sum() < 3:
            continue
        U, V, Z = uu[k][q], vv[k][q], zz[k][q]
        pad = 0.15                                              # half a sample spacing
        u0, u1 = U.min() - pad, U.max() + pad; v0, v1 = V.min() - pad, V.max() + pad
        if u1 - u0 < 0.5: u0, u1 = (u0 + u1) / 2 - 0.25, (u0 + u1) / 2 + 0.25
        if v1 - v0 < 0.5: v0, v1 = (v0 + v1) / 2 - 0.25, (v0 + v1) / 2 + 0.25
        out.append((box(u0, v0, u1, v1), float(np.median(Z[Z >= np.median(Z)]))))
    return out


UNITS = deck_units()


def other_buildings():
    """footprints of the site's other buildings, in these axes (so attachments stop at them)"""
    from pyproj import Transformer
    from shapely.geometry import shape
    from shapely.affinity import rotate, translate
    from shapely.ops import transform as stx
    site = "/home/master/madhav/sionna_platform/skyline/backend/work/_sites/virginia-tech/buildings.geojson"
    fwd = Transformer.from_crs(4326, 32617, always_xy=True)
    out = []
    zone = box(M.cx - 80, M.cy - 80, M.cx + 80, M.cy + 80)
    for f in json.load(open(site))["features"]:
        if f["properties"].get("bid") == "w32953605":
            continue
        g = stx(lambda x, y, z=None: fwd.transform(x, y), shape(f["geometry"]))
        if g.intersects(zone):
            out.append(rotate(translate(g, -M.cx, -M.cy), -M.A["angle_deg"], origin=(0, 0)))
    return unary_union(out) if out else Polygon()


OTHERS = other_buildings()


def west_link():
    k = hard & (uu < -26.4) & (uu > -42) & (vv > -3.2) & (vv < 4.6) & (zz > 5.5) & (zz < 8.0)
    if k.sum() < 8:
        return None
    pad = 0.15
    poly = box(uu[k].min() - pad, vv[k].min() - pad, -L, vv[k].max() + pad).difference(OTHERS.buffer(0.05))
    return poly, float(np.median(zz[k]))


LINK = west_link()


def fire_escape():
    k = hard & (uu > 26.4) & (uu < 30) & (np.abs(vv) < 4) & (zz > 10)
    if k.sum() < 10:
        return None
    h, e = np.histogram(zz[k], bins=np.arange(10, 17.01, 0.5))
    levels = [float(np.median(zz[k][(zz[k] >= e[i]) & (zz[k] < e[i + 1] + 0.5)])) for i in range(len(h))
              if h[i] >= 10 and (i == 0 or h[i] >= h[i - 1]) and (i == len(h) - 1 or h[i] >= h[i + 1])]
    return box(L + 0.05, vv[k].min() - 0.15, uu[k].max() + 0.15, vv[k].max() + 0.15), levels


ESCAPE = fire_escape()


# ---------------------------------------------------------------- geometry ---
def roof(m):
    for c in CELLS:
        pts = np.array(c.exterior.coords)[:-1]
        if c.exterior.is_ccw is False:
            pts = pts[::-1]
        zs = [prof(dinf(*p)) for p in pts]
        flat = all(abs(z - DECK) < 1e-6 for z in zs)
        col = DECK_C if flat else SLATE
        if flat:
            q = c.representative_point()
            if dinf(q.x, q.y) < D_FLAT + 0.25:
                col = RIM_C                                     # the deck's rim (colour only)
        for i, j, k in earcut.triangulate_float64(pts, np.array([len(pts)], np.uint32)).reshape(-1, 3):
            m.tri((*pts[i], zs[i]), (*pts[j], zs[j]), (*pts[k], zs[k]), col, out=(0, 0, 1))
    # walls up to the eave
    ring = list(OUTL.exterior.coords)[:-1]
    if not OUTL.exterior.is_ccw:
        ring = ring[::-1]
    for (ua, va), (ub, vb) in zip(ring, ring[1:] + ring[:1]):
        z0 = max(ZB, m.zclip)
        m.quad((ua, va, z0), (ub, vb, z0), (ub, vb, EAVE), (ua, va, EAVE), STONE, out=(vb - va, -(ub - ua), 0.0))


def dormer(m, axis, sgn, a0, face):
    """hipped dormer: walls to the eave, a front hip and two side planes to the ridge, all buried
    at the back in the main roof"""
    def P(lat, n, z):                                           # dormer frame -> building axes
        return (lat, sgn * (face - n), z) if axis == "v" else (sgn * (face - n), lat, z)
    nb = D_FLAT - 0.6                                           # back end, inside the main roof
    zlow = prof(DFACE) - 0.3
    out_front = P(0, -1, 0); out_front = tuple(np.subtract(out_front, P(0, 0, 0)))
    a, b = a0 - DW, a0 + DW
    # front wall and side walls
    m.quad(P(a, DFACE, zlow), P(b, DFACE, zlow), P(b, DFACE, DEAVE), P(a, DFACE, DEAVE), DORMER_C, out=out_front)
    for lat, s in ((a, -1), (b, +1)):
        o = tuple(np.subtract(P(lat + s, DFACE, 0), P(lat, DFACE, 0)))
        m.quad(P(lat, DFACE, zlow), P(lat, nb, zlow), P(lat, nb, DEAVE), P(lat, DFACE, DEAVE), DORMER_C, out=o)
    # roof: front hip triangle and two side planes
    nr = DFACE + DW                                             # ridge starts where the hips meet
    m.tri(P(a, DFACE, DEAVE), P(b, DFACE, DEAVE), P(a0, nr, DRIDGE), SLATE, out=(0, 0, 1))
    m.quad(P(a, DFACE, DEAVE), P(a0, nr, DRIDGE), P(a0, nb, DRIDGE), P(a, nb, DEAVE), SLATE, out=(0, 0, 1))
    m.quad(P(b, DFACE, DEAVE), P(b, nb, DEAVE), P(a0, nb, DRIDGE), P(a0, nr, DRIDGE), SLATE, out=(0, 0, 1))


GLASS_C = (44, 52, 62); CORNICE_C = (204, 196, 180); RAIL_C = (232, 230, 224); DOOR_C = (52, 46, 42)

# ---- finishing: from the user's photographs (forms and counts), sized against the LiDAR heights ----
# floors: four storeys over a raised basement between the ground (-0.4) and the eave (15.68): window
# rows (sill, head) below; windows 1.0 m wide on a ~2.0 m bay, evenly spaced along every wall.
ROWS = [(0.35, 1.35), (3.5, 5.4), (6.7, 8.6), (9.9, 11.8), (13.0, 14.9)]
WIN_W, BAY = 1.0, 2.0
CORNICE_OUT, CORNICE_LOW = 0.45, 15.30


def panel(m, pa, pb, z0, z1, col, off=0.10):
    """a flat panel on a wall face from pa to pb (2D, on the wall line), set off its outer side"""
    du, dv = pb[0] - pa[0], pb[1] - pa[1]; ln = math.hypot(du, dv)
    nu, nv = dv / ln, -du / ln                                   # outward for a CCW ring
    a = (pa[0] + nu * off, pa[1] + nv * off); b = (pb[0] + nu * off, pb[1] + nv * off)
    m.quad((*a, z0), (*b, z0), (*b, z1), (*a, z1), col, out=(nu, nv, 0.0))


def windows(m):
    ring = list(OUTL.exterior.coords)[:-1]
    if not OUTL.exterior.is_ccw:
        ring = ring[::-1]
    for pa, pb in zip(ring, ring[1:] + ring[:1]):
        du, dv = pb[0] - pa[0], pb[1] - pa[1]; ln = math.hypot(du, dv)
        n = int(round((ln - 1.6) / BAY))
        if n < 1:
            continue
        for k in range(n):
            c = (k + 0.5) / n * ln
            if c - WIN_W / 2 < 0.8 or c + WIN_W / 2 > ln - 0.8:
                continue
            p0 = (pa[0] + du / ln * (c - WIN_W / 2), pa[1] + dv / ln * (c - WIN_W / 2))
            p1 = (pa[0] + du / ln * (c + WIN_W / 2), pa[1] + dv / ln * (c + WIN_W / 2))
            mid = ((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2)
            for s0, s1 in ROWS:
                if abs(mid[1] + w) < 0.01 and abs(mid[0]) < 3.0:
                    continue                                    # behind the portico
                if LINK and LINK[0].buffer(0.5).contains(Point(mid)) and s1 < LINK[1]:
                    continue                                    # behind the west link
                panel(m, p0, p1, s0, s1, GLASS_C)


def cornice(m):
    ring = OUTL.buffer(CORNICE_OUT, join_style="mitre").difference(OUTL)
    m.prism(ring, EAVE, CORNICE_LOW, roof=CORNICE_C, wall=CORNICE_C)


def dormer_window(m, axis, sgn, a0, face):
    def P(lat, n, z):
        return (lat, sgn * (face - n), z) if axis == "v" else (sgn * (face - n), lat, z)
    o = tuple(np.subtract(P(0, -1, 0), P(0, 0, 0)))
    f = DFACE - 0.04
    m.quad(P(a0 - 0.55, f, 16.65), P(a0 + 0.55, f, 16.65), P(a0 + 0.55, f, 17.75), P(a0 - 0.55, f, 17.75), GLASS_C, out=o)


def portico(m):
    u0, u1, v0, v1 = -2.49, 2.48, -12.52, -w + 0.05
    m.prism(box(u0, v0, u1, v1), 7.95, ZB, roof=STONE, wall=STONE)
    # cap: a low hip from 7.95 to the measured top 8.32, 0.12 m proud of the walls
    a0, a1, b0, b1, ez, rz = u0 - 0.12, u1 + 0.12, v0 - 0.12, v1, 7.95, 8.32
    vm = (b0 + b1) / 2; h = (b1 - b0) / 2
    r0, r1 = (a0 + h, vm, rz), (a1 - h, vm, rz)
    m.quad((a0, b0, ez), (a1, b0, ez), r1, r0, SLATE, out=(0, -1, 1))
    m.quad((a1, b1, ez), (a0, b1, ez), r0, r1, SLATE, out=(0, 1, 1))
    m.tri((a0, b0, ez), r0, (a0, b1, ez), SLATE, out=(-1, 0, 1))
    m.tri((a1, b1, ez), r1, (a1, b0, ez), SLATE, out=(1, 0, 1))
    # the arched entrance on the landing, and a window over it
    panel(m, (1.0, v0), (-1.0, v0), 3.40, 6.40, DOOR_C)


def stair(m):
    m.prism(box(-2.2, -13.9, 2.2, -12.52), 3.40, ZB, roof=LIME, wall=LIME)          # landing
    for x0, x1 in ((-2.2, -2.0), (2.0, 2.2)):                                     # landing rails (top 4.0 measured)
        m.prism(box(x0, -13.9, x1, -12.52), 4.0, 3.40, roof=RAIL_C, wall=RAIL_C)
    C = (0.0, -18.6)
    core = Point(C).buffer(3.6, 64).intersection(box(-4, C[1], 4, C[1] + 4)).difference(box(-3, -13.9, 3, -12))
    m.prism(core, 1.60, ZB, roof=LIME, wall=LIME)
    n = 18
    for side in (-1, 1):
        for k in range(n):
            t0, t1 = math.pi / 2 + side * math.pi / 2 * k / n, math.pi / 2 + side * math.pi / 2 * (k + 1) / n
            arc = lambda r, t: (C[0] + r * math.cos(t), C[1] + r * math.sin(t))
            ts = np.linspace(t0, t1, 4)
            seg = lambda r0, r1: Polygon([arc(r1, t) for t in ts] + [arc(r0, t) for t in ts[::-1]]).buffer(0)
            top = 3.40 * (1 - (k + 1) / (n + 1)) + -0.38 * ((k + 1) / (n + 1))
            m.prism(seg(3.6, 5.0), top, ZB, roof=LIME, wall=LIME)
            m.prism(seg(4.85, 5.0), top + 0.6, top, roof=RAIL_C, wall=RAIL_C)      # outer balustrade
            m.prism(seg(3.6, 3.75), top + 0.6, top, roof=RAIL_C, wall=RAIL_C)      # inner balustrade


def fire_escape(m):
    if not ESCAPE:
        return
    fp, lv = ESCAPE
    levels = sorted(lv)
    step = levels[1] - levels[0] if len(levels) > 1 else 2.0
    z = levels[0] - step
    while z > 1.0:                                              # it runs to the ground (photographs)
        levels.insert(0, z); z -= step
    for z in levels:
        m.prism(fp, z, z - 0.12, roof=STEEL_C, wall=STEEL_C)
    u0, v0, u1, v1 = fp.bounds
    for vv_ in (v0, v1):
        m.prism(box(u1 - 0.12, vv_ - 0.06, u1, vv_ + 0.06), levels[-1] + 1.0, ZB, roof=STEEL_C, wall=STEEL_C)
        m.prism(box(u0, vv_ - 0.06, u1, vv_ + 0.06).intersection(box(u0, -99, u1, 99)), levels[-1] + 1.0,
                levels[-1], roof=STEEL_C, wall=STEEL_C)


def build(m):
    roof(m)
    cornice(m)
    windows(m)
    for d in DORMERS:
        dormer(m, *d)
        dormer_window(m, *d)
    for p, top in UNITS:
        m.prism(p, top, 18.4, roof=VENT_C, wall=VENT_C)
    portico(m)
    stair(m)
    if LINK:
        m.prism(LINK[0], LINK[1], ZB, roof=SLATE, wall=STONE)
    fire_escape(m)


if __name__ == "__main__":
    print("roof cells", len(CELLS), "worst non-planarity (m)", round(check_planar(), 6))
    print("dormer centres", [(a, s, round(c, 2)) for a, s, c, _ in DORMERS])
    print("roof units", [(tuple(round(q, 2) for q in p.bounds), round(t, 2)) for p, t in UNITS])
    print("link", LINK and (tuple(round(q, 2) for q in LINK[0].bounds), round(LINK[1], 2)), "escape", ESCAPE and [round(z, 2) for z in ESCAPE[1]])
    st = M.write(OUT, "price", build, check_region=OUTL)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m",
                              "points_off_by_over_0.3m_pct", "points_off_by_over_1m_pct", "height_max_m_above_base")})
