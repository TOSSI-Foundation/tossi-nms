#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""newman_v2.py - Newman Library: v1's measured levels, smoothed, with a true arc and a finished facade.

From v1 (2017 USGS LiDAR, heights above 629.75 m NAVD88): roof levels main 12.72, curved block 21.21,
south-west block 13.75, raised central block 17.22, penthouses 23.23 / 22.96; parapets from the
measured edge chunks (median per level); rooftop units as detected.
v2: the curved east face is a circle fitted to the surveyed curve; level edges opened/closed by 0.75 m
(mitred); every outer wall a stone skin with real openings (gablekit.Wall): on the curved block,
ribbon windows on each floor between stone bands and a recessed ground floor behind round columns;
on the stone block, tall mullioned windows between buttress strips; on the south-west block's west
face the entrance (user's photograph): a tall arched window over double doors, steps, rails.

    newman_v2.py <out_dir>
"""
import math
import sys

import numpy as np
from shapely.geometry import box, Point, Polygon, LineString
from shapely.ops import unary_union

sys.path.insert(0, "/home/master/realsite/lod2")
import gablekit as K
from lod2lib import Model, ROOF, LIME, UNIT, STONE

OUT = sys.argv[1]
M = Model("/home/master/realsite/lod2/work/newman_library")
ZB = -7.5
K.M, K.ZB = M, ZB                             # gablekit: walls, windows, ground
LEVELS = M.seg_levels({7: 12.72, 9: 21.21, 2: 13.75, 17: 17.22, 12: 23.23, 43: 22.96})
PARAPETS = M.measured_parapets(M.outline)
PAR_ALL = unary_union([p for p, _, _ in PARAPETS])
UNITS = []
for z, poly in LEVELS.items():
    UNITS += M.detect_units(poly.buffer(-0.8, join_style="mitre"), z, exclude=PAR_ALL.buffer(0.3), hmin=0.45, shape="cells", min_cells=3)

# ---- the curved face: a smoothing spline through the LiDAR's roof edge (outermost hard return above
#      20 m per 4 deg of bearing), resampled every 1.2 m; it replaces the survey's 10-point polyline ----
from scipy.interpolate import splprep, splev
_k = M.hard & (M.z > 20) & (M.z < 23.5)
_c0 = (1.7, 0.4)
_ang = np.degrees(np.arctan2(M.v[_k] - _c0[1], M.u[_k] - _c0[0])); _r = np.hypot(M.u[_k] - _c0[0], M.v[_k] - _c0[1])
EDGE_PTS = []
for a in range(84, -64, -4):                                   # north tip round to the south end
    s_ = (_ang >= a) & (_ang < a + 4)
    if s_.sum() > 3:
        i_ = np.argmax(_r[s_]); EDGE_PTS.append((M.u[_k][s_][i_], M.v[_k][s_][i_]))
EDGE_PTS = np.array(EDGE_PTS)
EDGE_PTS = EDGE_PTS[(EDGE_PTS[:, 0] > 7.0)]                   # beyond the north tip the edge turns back west
_tck, _ = splprep([EDGE_PTS[:, 0], EDGE_PTS[:, 1]], s=len(EDGE_PTS) * 0.12)
_fine = np.array(splev(np.linspace(0, 1, 2000), _tck)).T
_len = np.r_[0, np.cumsum(np.hypot(*np.diff(_fine, axis=0).T))]
CURVE = np.array([_fine[np.searchsorted(_len, d)] for d in np.linspace(0, _len[-1], int(round(_len[-1] / 2.6)) + 1)[:-1]] + [_fine[-1]])
CRES = np.array([np.min(np.hypot(*(CURVE - p).T)) for p in EDGE_PTS])
_rest = [(19.4, -32.7), (-22.3, -32.0), (-22.2, -34.0), (-40.7, -34.0), (-40.4, -15.4), (-30.0, -15.7), (-29.6, 34.2),
         (-23.4, 33.8), (-23.3, 36.5), (-4.3, 33.8)]
OUTL = Polygon([tuple(p) for p in CURVE] + _rest).buffer(0)
OUTL = max(getattr(OUTL, "geoms", [OUTL]), key=lambda g: g.area)
CURVE_LINE = LineString(CURVE)


def smooth(p, r=0.75):
    return p.buffer(r, join_style="mitre").buffer(-2 * r, join_style="mitre").buffer(r, join_style="mitre")


order = sorted(LEVELS, key=lambda z: -LEVELS[z].area)
new, taken = {}, Polygon()
for z in order:
    q = smooth(LEVELS[z]).intersection(OUTL).difference(taken)
    new[z] = q; taken = taken.union(q)
left = OUTL.difference(taken)
for piece in getattr(left, "geoms", [left]):
    if piece.geom_type == "Polygon" and piece.area > 1e-4:
        best = max(order, key=lambda z: piece.buffer(0.05).intersection(new[z]).area)
        new[best] = new[best].union(piece)
LEVELS = {z: p.buffer(0) for z, p in new.items()}
CURVED = 21.21


def par_top(z):
    """median measured parapet top along the edges of level z (v1's 2 m chunks)"""
    tops = [t for p, t, r in PARAPETS if p.intersects(LEVELS[z].buffer(0.3)) and abs(r - z) < 1.0]
    return float(np.median(tops)) if tops else z + 0.8


PTOP = {z: par_top(z) for z in LEVELS}
SKIN = 0.30
EDGE = OUTL.difference(OUTL.buffer(-0.4, join_style="mitre"))


def level_at(p, n):
    q = Point(p[0] - n[0] * 1.0, p[1] - n[1] * 1.0)
    for z, poly in LEVELS.items():
        if poly.buffer(0.05).contains(q):
            return z
    return 12.72


# ---- walls along the outline ----
def walls():
    ring = list(OUTL.exterior.coords)[:-1]
    if not OUTL.exterior.is_ccw:
        ring = ring[::-1]
    out = []
    for a, b in zip(ring, ring[1:] + ring[:1]):
        d = np.subtract(b, a); L = float(np.hypot(*d))
        if L < 0.4:
            continue
        t = d / L; n = np.array([t[1], -t[0]])
        z = level_at(((a[0] + b[0]) / 2, (a[1] + b[1]) / 2), n)
        top = PTOP[z]
        w = K.Wall(a, t, n, [(0, ZB), (L, ZB), (L, top), (0, top)])
        w.z, w.L = z, L
        w.curved = CURVE_LINE.distance(Point((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)) < 0.05 and L < 3.2
        out.append(w)
    return out


WALLS = walls()
for w in WALLS:
    w.gz = K.ground_near(w.P(w.L / 2, 0)[:2], w.n)


WOOD_C, PAVE_C = (176, 108, 56), (206, 204, 198)


def entrance(w):
    """the entrance as photographed: at grade, two wooden double doors split by a stone pier under a
    carved stone balcony, buttress piers with pinnacles either side, a two-tier five-light window above"""
    L, gz = w.L, w.gz
    c = L / 2

    def slab(m, s0, s1, d0, d1, z0, z1, col=LIME, wall=None):
        a = w.a + w.t * s0; b = w.a + w.t * s1
        m.prism(Polygon([tuple(a + w.n * d0), tuple(b + w.n * d0), tuple(b + w.n * d1), tuple(a + w.n * d1)]), z1, z0,
                roof=col, wall=wall or col)

    for s0, s1 in ((c - 2.15, c - 0.25), (c + 0.25, c + 2.15)):                  # the two door pairs
        w.opening(s0, s1, gz + 0.05, gz + 3.0, depth=0.35, col=(150, 90, 44))
    w.opening(c - 2.0, c + 2.0, gz + 4.7, gz + 8.3, depth=0.25)                   # lower five lights
    w.opening(c - 2.0, c + 2.0, gz + 9.1, gz + 12.4, head=0.55, depth=0.25)      # upper five lights

    def det(m, ww):
        n3 = (float(ww.n[0]), float(ww.n[1]), 0.0)

        def face(s0, s1, z0, z1, d, col):
            m.quad(ww.P(s0, z0, d), ww.P(s1, z0, d), ww.P(s1, z1, d), ww.P(s0, z1, d), col, out=n3)
        for p0, p1 in ((c - 2.15, c - 0.25), (c + 0.25, c + 2.15)):
            mid = (p0 + p1) / 2
            for q0, q1 in ((p0 + 0.12, mid - 0.04), (mid + 0.04, p1 - 0.12)):    # each leaf: two raised panels
                face(q0, q1, gz + 0.35, gz + 1.45, 0.30, (190, 122, 66))
                face(q0, q1, gz + 1.65, gz + 2.75, 0.30, (190, 122, 66))
            face(mid - 0.025, mid + 0.025, gz + 0.05, gz + 3.0, 0.29, (70, 40, 20))   # the meeting line
            for z in (gz + 0.95, gz + 2.2):                                       # black iron strap hinges
                face(p0 + 0.05, mid - 0.15, z, z + 0.09, 0.28, (28, 26, 26))
                face(mid + 0.15, p1 - 0.05, z, z + 0.09, 0.28, (28, 26, 26))
            for sg in (-1, 1):                                                    # ring handles
                face(mid + sg * 0.12 - 0.04, mid + sg * 0.12 + 0.04, gz + 1.4, gz + 1.6, 0.27, (28, 26, 26))
        for s in (c - 2.85, c + 2.85):                                            # wall lanterns
            slab(m, s - 0.13, s + 0.13, 0.55, 0.85, gz + 2.1, gz + 2.55, col=(40, 38, 36))
            slab(m, s - 0.10, s + 0.10, 0.58, 0.82, gz + 2.15, gz + 2.5, col=(236, 220, 170))
        slab(m, c - 2.6, c + 2.6, 0.0, 0.25, gz + 3.0, gz + 3.35)                 # lintel
        slab(m, c - 2.6, c - 2.15, 0.0, 0.25, gz, gz + 3.0)                       # jambs and the middle pier
        slab(m, c + 2.15, c + 2.6, 0.0, 0.25, gz, gz + 3.0)
        slab(m, c - 0.25, c + 0.25, 0.0, 0.35, gz, gz + 4.6)
        slab(m, c - 2.7, c + 2.7, 0.0, 0.75, gz + 3.35, gz + 3.65)                # balcony floor
        slab(m, c - 2.7, c + 2.7, 0.6, 0.75, gz + 3.65, gz + 4.45)                # its carved front
        for s in np.arange(c - 2.5, c + 2.5, 0.42):                               # tracery uprights
            slab(m, s, s + 0.12, 0.75, 0.82, gz + 3.7, gz + 4.4)
        for sg in (-1, 1):                                                        # balcony ends
            s = c + sg * 2.7
            slab(m, min(s, s - sg * 0.1), max(s, s - sg * 0.1), 0.0, 0.75, gz + 3.65, gz + 4.45)
        for k in range(1, 5):                                                     # mullions of both tiers
            s = c - 2.0 + 4.0 * k / 5
            ww.bar(m, s, gz + 4.7, gz + 8.3)
            ww.bar(m, s, gz + 9.1, gz + 12.8)
        ww.bar(m, c, gz + 11.2, gz + 11.3, w=4.0) if False else None
        slab(m, c - 2.2, c + 2.2, 0.0, 0.12, gz + 8.3, gz + 9.1)                  # carved band between the tiers
        slab(m, c - 2.35, c + 2.35, 0.0, 0.2, gz + 12.95, gz + 13.3)              # hood over the arch
        for sg in (-1, 1):                                                        # buttresses with pinnacles
            s = c + sg * 3.05
            slab(m, s - 0.35, s + 0.35, 0.0, 0.55, ZB, gz + 14.0, col=LIME, wall=STONE)
            slab(m, s - 0.42, s + 0.42, 0.0, 0.62, gz + 3.0, gz + 3.5)
            slab(m, s - 0.25, s + 0.25, 0.1, 0.45, gz + 3.5, gz + 4.6)
        # the walk to the doors, flush with the ground
        slab(m, c - 2.2, c + 2.2, 0.0, 9.0, ZB, gz + 0.05, col=PAVE_C)
    w.extras.append(det)


def dress():
    cols = []
    ent = min((w for w in WALLS if w.n[0] < -0.9 and w.z == 13.75), key=lambda w: w.a[0], default=None)
    for w in WALLS:
        gz, L = w.gz, w.L
        if w.curved:
            w.opening(0.3, L - 0.3, gz + 0.3, gz + 3.9, depth=2.2, col=(52, 56, 62))            # recessed ground floor
            z0 = gz + 4.9
            while z0 + 1.5 < w.z - 0.8:
                K.window(w, L / 2, 1.6, z0, z0 + 1.5, lights=2)                              # one window per bay
                z0 += 3.4
            cols.append(w)
            continue
        if L < 2.6:
            continue
        k = max(1, int(L // 4.2)); bay = L / k
        for i in range(k):
            c = bay * (i + 0.5)
            if w is ent and abs(c - L / 2) < 3.6:
                continue
            K.window(w, c, 1.5, gz + 1.4, gz + 4.6, lights=3, head=0.35)
            if w.z - 1.2 > gz + 9.0:
                K.window(w, c, 1.5, gz + 6.2, w.z - 1.6, lights=3, head=0.35)
        for i in range(1, k):                                                                # buttress strips
            s = bay * i
            w.extras.append(lambda m, ww, s=s: ww.block(m, s - 0.3, s + 0.3, ZB, ww.z - 0.6, 0.25, col=LIME, wall=STONE))
    if ent is not None:
        entrance(ent)
    return cols, ent


CURVE_WALLS, ENTRANCE = dress()


def build(m):
    inner = OUTL.buffer(-SKIN, join_style="mitre")
    for z, poly in LEVELS.items():
        m.prism(poly.intersection(inner), z, ZB, roof=ROOF)
    for z, poly in LEVELS.items():                                              # parapets on the outer edges
        m.prism(poly.intersection(EDGE), PTOP[z], z - 0.05, roof=LIME, wall=STONE)
    for w in WALLS:
        w.build(m)
        if w.curved:                                                            # stone bands under each ribbon
            z0 = w.gz + 4.9
            while z0 + 1.5 < w.z - 0.8:
                w.block(m, 0, w.L, z0 - 0.25, z0, 0.06, col=LIME)
                z0 += 3.4
        else:
            w.block(m, 0, w.L, ZB, w.gz + 0.9, 0.10, col=K.PLINTH_C)
    for i, w in enumerate(CURVE_WALLS):                                         # columns in front of the recess
        if i % 2 == 0:
            p = w.a - w.n * 0.6
            m.prism(Point(p).buffer(0.35, 12), w.gz + 4.0, ZB, roof=LIME, wall=LIME)
    for p, top, base in UNITS:
        m.prism(p, top, base - 0.05, roof=UNIT, wall=UNIT)


if __name__ == "__main__":
    print("curve: LiDAR edge points", len(EDGE_PTS), "spline residual max", round(float(CRES.max()), 2), "median", round(float(np.median(CRES)), 2))
    print("parapets", {z: round(t, 2) for z, t in PTOP.items()}, "walls", len(WALLS), "curved", len(CURVE_WALLS),
          "entrance", ENTRANCE is not None and (ENTRANCE.a.round(1), round(ENTRANCE.L, 1), round(ENTRANCE.gz, 2)))
    lows = [w.gz for w in WALLS]
    base = M.G                                       # the ground at the entrance (0.14 m measured); the map is flat
    st = M.write(OUT, "newman", build, base=base, check_region=OUTL)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m",
                              "points_off_by_over_1m_pct", "height_max_m_above_base", "base_navd88_m")})
