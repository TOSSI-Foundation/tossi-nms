#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""torgersen_v3.py - Torgersen Hall and its bridge: v2 (torgersen_v2.py) with the arch under the bridge an
open passage at the proportions of the user's oblique photograph.

v3 changes only the bridge opening: v2 drew it as a recess closed by a dark panel on both faces (it read
as solid) at springing 3.2 / crown 6.4 m. Read off the user's oblique photograph, scaled from the
measured parapet top (17.0) to the road (0.0-0.2 m, LiDAR ground either side of the span): springing
~5.2 m at both piers, crown ~8.5 m, a ~1 m deck band to the window sills; +-1 m from an oblique view.
The passage is open right through (gablekit opening with no back panel); its soffit and pier faces are
the opening's reveals, the full width of the span.

v2 as it was:

From torgersen_v1.py (2017 USGS LiDAR, heights above 630.31 m NAVD88): the roof levels (bldg_seg
regions, robust medians), parapets (measured edge chunks, median per level), rooftop units.
v2: level edges opened/closed by 0.75 m (mitred); the curved south-west wall a spline through the
survey's curve; the bridge span over Alumni Mall (u -80..-38, roof 16.0 measured, towers 14.2 at both
ends) given its segmental arch from the user's photographs (springing 3.2 m, crown 6.4 m over the road
at 0.0) with its deck fascia, round-headed windows and carved panel band; every other outer wall a
stone skin with real openings (gablekit.Wall): two-light windows in limestone panels in two or three
tiers between buttress strips, lunettes at the base of the long faces; the east entrance (user's
photograph): two wooden double doors at grade under a transom row, a seven-light arched window, a
carved shield, lanterns; the low annex's garage door.

    torgersen_v3.py <out_dir>
"""
import math
import sys

import numpy as np
from shapely.geometry import box, Point, Polygon, LineString
from shapely.ops import unary_union
from scipy.interpolate import splprep, splev

sys.path.insert(0, "/home/master/realsite/lod2")
import gablekit as K
from lod2lib import Model, ROOF, LIME, UNIT, STONE

OUT = sys.argv[1]
M = Model("/home/master/realsite/lod2/work/torgersen_hall")
ZB = -3.8
K.M, K.ZB = M, ZB
LEVELS = M.seg_levels({37: 13.02, 2: 15.99, 187: 13.08, 119: 16.09, 27: 13.08, 118: 20.53, 163: 15.38, 131: 13.78,
                       23: 16.07, 9: 14.21, 14: 14.19, 150: 19.39, 124: 9.32, 3: 17.74, 1: 17.74, 169: 16.13,
                       32: 12.21, 42: 14.33, 162: 16.13, 6: 18.22})
PARAPETS = M.measured_parapets(M.outline)
PAR_ALL = unary_union([p for p, _, _ in PARAPETS])
UNITS = []
for z, poly in LEVELS.items():
    UNITS += M.detect_units(poly.buffer(-0.8, join_style="mitre"), z, exclude=PAR_ALL.buffer(0.3), hmin=0.45, shape="cells", min_cells=3)

# ---- outline: the curved south-west wall as a spline through the survey's curve ----
_ring = [tuple(p) for p in list(M.outline.exterior.coords)[:-1]]
_i0 = _ring.index((22.5, -0.4)) if (22.5, -0.4) in _ring else min(range(len(_ring)), key=lambda i: math.dist(_ring[i], (22.5, -0.4)))
_i1 = min(range(len(_ring)), key=lambda i: math.dist(_ring[i], (4.1, -24.2)))
_cp = np.array(_ring[_i0:_i1 + 1])
_tck, _ = splprep([_cp[:, 0], _cp[:, 1]], s=0.5, k=3)
_f = np.array(splev(np.linspace(0, 1, 400), _tck)).T
_L = np.r_[0, np.cumsum(np.hypot(*np.diff(_f, axis=0).T))]
CURVE = np.array([_f[np.searchsorted(_L, d)] for d in np.linspace(0, _L[-1], max(2, int(_L[-1] / 2.0)) + 1)])
OUTL = Polygon(_ring[:_i0] + [tuple(p) for p in CURVE] + _ring[_i1 + 1:]).buffer(0)
CURVE_LINE = LineString(CURVE)

# ---- the bridge span ----
SPAN_U = (-80.0, -38.0)
SPAN = box(SPAN_U[0], -36.9, SPAN_U[1], -20.0).intersection(OUTL)
SPAN_ROOF, ROAD, SPRING, CROWN = 16.0, 0.0, 5.2, 8.5      # v2: 3.2 / 6.4
ARCH_U = (-76.5, -41.5)


def smooth(p, r=0.75):
    return p.buffer(r, join_style="mitre").buffer(-2 * r, join_style="mitre").buffer(r, join_style="mitre")


BODY = OUTL.difference(SPAN)
order = sorted(LEVELS, key=lambda z: -LEVELS[z].area)
new, taken = {}, Polygon()
for z in order:
    q = smooth(LEVELS[z]).intersection(BODY).difference(taken)
    new[z] = q; taken = taken.union(q)
left = BODY.difference(taken)
for piece in getattr(left, "geoms", [left]):
    if piece.geom_type == "Polygon" and piece.area > 1e-4:
        best = max(order, key=lambda z: piece.buffer(0.05).intersection(new[z]).area)
        new[best] = new[best].union(piece)
LEVELS = {z: p.buffer(0) for z, p in new.items() if not p.is_empty and p.area > 1.0}


def par_top(z):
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
    return None


def walls():
    ring = list(OUTL.exterior.coords)[:-1]
    if not OUTL.exterior.is_ccw:
        ring = ring[::-1]
    out = []
    for a, b in zip(ring, ring[1:] + ring[:1]):
        pieces = [(np.array(a, float), np.array(b, float))]
        if abs(a[1] - b[1]) < 0.3 and (abs(a[1] + 36.9) < 0.6 or abs(a[1] + 20.0) < 0.6):   # cut the span out
            lo, hi = sorted((a[0], b[0]))
            if lo < SPAN_U[1] and hi > SPAN_U[0]:
                pa, pb = np.array(a, float), np.array(b, float); d = pb - pa
                f0, f1 = sorted(((SPAN_U[0] - a[0]) / d[0], (SPAN_U[1] - a[0]) / d[0]))
                pieces = [(pa, pa + d * max(f0, 0))] if f0 > 0 else []
                if f1 < 1:
                    pieces.append((pa + d * f1, pb))
        for pa, pb in pieces:
            d = pb - pa; L = float(np.hypot(*d))
            if L < 0.4:
                continue
            t = d / L; n = np.array([t[1], -t[0]])
            z = level_at(tuple((pa + pb) / 2), n)
            if z is None:
                continue
            w = K.Wall(tuple(pa), t, n, [(0, ZB), (L, ZB), (L, PTOP[z]), (0, PTOP[z])])
            w.z, w.L = z, L
            w.curved = CURVE_LINE.distance(Point(*((pa + pb) / 2))) < 0.05
            out.append(w)
    return out


WALLS = walls()
for w in WALLS:
    w.gz = K.ground_near(w.P(w.L / 2, 0)[:2], w.n)
WOOD_C, PAVE_C = (176, 108, 56), (206, 204, 198)


def slab(m, w, s0, s1, d0, d1, z0, z1, col=LIME, wall=None):
    a = w.a + w.t * s0; b = w.a + w.t * s1
    m.prism(Polygon([tuple(a + w.n * d0), tuple(b + w.n * d0), tuple(b + w.n * d1), tuple(a + w.n * d1)]), z1, z0,
            roof=col, wall=wall or col)


def bay_windows(w, c, gz, top, lunette):
    """two-light windows in a limestone panel, two or three tiers, a lunette at the base"""
    tiers = [(gz + 3.2, gz + 5.6), (gz + 6.6, gz + 9.2), (gz + 10.2, gz + 12.6)]
    tiers = [t for t in tiers if t[1] < top - 1.3]
    for z0, z1 in tiers:
        K.window(w, c, 1.7, z0, z1, lights=2)
    for (a0, a1), (b0, b1) in zip(tiers[:-1], tiers[1:]):                          # limestone spandrels between tiers
        w.extras.append(lambda m, ww, c=c, z0=a1 + 0.02, z1=b0 - 0.16: ww.block(m, c - 0.95, c + 0.95, z0, z1, 0.04))
    for z0, z1 in tiers:                                                            # and narrow side margins
        for s0, s1 in ((c - 1.1, c - 0.87), (c + 0.87, c + 1.1)):
            w.extras.append(lambda m, ww, s0=s0, s1=s1, z0=z0, z1=z1: ww.block(m, s0, s1, z0 - 0.15, z1 + 0.15, 0.04))
    if lunette:
        w.opening(c - 1.1, c + 1.1, gz + 0.35, gz + 1.25, head=1.1, depth=0.25)


def entrance(w):
    L, gz = w.L, w.gz
    c = L / 2
    for s0, s1 in ((c - 2.1, c - 0.2), (c + 0.2, c + 2.1)):
        w.opening(s0, s1, gz + 0.05, gz + 2.9, depth=0.35, col=(150, 90, 44))
    w.opening(c - 2.1, c + 2.1, gz + 3.05, gz + 3.7, depth=0.3)                  # transom row
    w.opening(c - 2.3, c + 2.3, gz + 6.4, gz + 9.6, head=1.2, depth=0.3)         # seven-light arched window

    def det(m, ww):
        n3 = (float(ww.n[0]), float(ww.n[1]), 0.0)

        def face(s0, s1, z0, z1, d, col):
            m.quad(ww.P(s0, z0, d), ww.P(s1, z0, d), ww.P(s1, z1, d), ww.P(s0, z1, d), col, out=n3)
        for p0, p1 in ((c - 2.1, c - 0.2), (c + 0.2, c + 2.1)):
            mid = (p0 + p1) / 2
            for q0, q1 in ((p0 + 0.12, mid - 0.04), (mid + 0.04, p1 - 0.12)):
                face(q0, q1, gz + 0.35, gz + 1.4, 0.30, (190, 122, 66)); face(q0, q1, gz + 1.6, gz + 2.65, 0.30, (190, 122, 66))
            face(mid - 0.025, mid + 0.025, gz + 0.05, gz + 2.9, 0.29, (70, 40, 20))
        for k in range(1, 7):
            s = c - 2.1 + 4.2 * k / 7
            ww.bar(m, s, gz + 3.05, gz + 3.7)
            s2 = c - 2.3 + 4.6 * k / 7
            ww.bar(m, s2, gz + 6.4, gz + 10.5)
        face(c - 2.3, c + 2.3, gz + 8.0, gz + 8.12, 0.2, LIME)                    # window transom
        for s0, s1 in ((c - 2.9, c - 2.1), (c + 2.1, c + 2.9)):                   # limestone frame
            slab(m, ww, s0, s1, 0.0, 0.18, gz, gz + 6.0)
        slab(m, ww, c - 2.1, c + 2.1, 0.0, 0.1, gz + 3.9, gz + 6.4)
        slab(m, ww, c - 2.9, c + 2.9, 0.0, 0.3, gz + 2.9, gz + 3.05)
        slab(m, ww, c - 2.9, c + 2.9, 0.0, 0.3, gz + 3.7, gz + 3.9)
        slab(m, ww, c - 3.0, c + 3.0, 0.0, 0.25, gz + 10.8, gz + 11.1)            # hood
        slab(m, ww, c - 0.8, c + 0.8, 0.0, 0.15, gz + 11.6, gz + 13.2)            # carved shield panel
        for s in (c - 3.4, c + 3.4):
            slab(m, ww, s - 0.13, s + 0.13, 0.0, 0.3, gz + 2.2, gz + 2.65, col=(40, 38, 36))
        slab(m, ww, c - 4.0, c + 4.0, 0.0, 10.0, ZB, gz + 0.05, col=PAVE_C)       # forecourt
    w.extras.append(det)


TERR_Z, TERR_D = 1.0, 4.0


def north_entrance(w):
    """the bridge-end entrance (user's photograph): wooden doors on a raised terrace, a two-tier
    five-light window with an arched head over them, two-light windows either side, lanterns"""
    L, gz = w.L, w.gz
    c = L / 2
    tz = gz + TERR_Z
    for s0, s1 in ((c - 1.9, c - 0.15), (c + 0.15, c + 1.9)):
        w.opening(s0, s1, tz + 0.02, tz + 2.8, depth=0.35, col=(150, 90, 44))
    w.opening(c - 2.0, c + 2.0, tz + 4.2, tz + 6.8, depth=0.3)
    w.opening(c - 2.0, c + 2.0, tz + 7.6, tz + 10.0, head=1.0, depth=0.3)
    for d in (-5.6, 5.6):
        for z0, z1 in ((tz + 1.0, tz + 3.6), (tz + 4.6, tz + 7.0), (tz + 8.6, tz + 10.8)):
            K.window(w, c + d, 1.6, z0, z1, lights=2)

    def det(m, ww):
        n3 = (float(ww.n[0]), float(ww.n[1]), 0.0)

        def face(s0, s1, z0, z1, d, col):
            m.quad(ww.P(s0, z0, d), ww.P(s1, z0, d), ww.P(s1, z1, d), ww.P(s0, z1, d), col, out=n3)
        for p0, p1 in ((c - 1.9, c - 0.15), (c + 0.15, c + 1.9)):
            mid = (p0 + p1) / 2
            for q0, q1 in ((p0 + 0.1, mid - 0.04), (mid + 0.04, p1 - 0.1)):
                for z0, z1 in ((tz + 0.3, tz + 1.3), (tz + 1.5, tz + 2.6)):
                    face(q0, q1, z0, z1, 0.30, (190, 122, 66))
        for k in range(1, 5):
            s = c - 2.0 + 4.0 * k / 5
            ww.bar(m, s, tz + 4.2, tz + 6.8); ww.bar(m, s, tz + 7.6, tz + 10.8)
        for s0, s1 in ((c - 2.6, c - 2.05), (c + 2.05, c + 2.6)):                 # the tall limestone bay: a frame
            slab(m, ww, s0, s1, 0.0, 0.15, tz, tz + 11.4)
        slab(m, ww, c - 2.05, c + 2.05, 0.0, 0.1, tz + 2.8, tz + 4.2)             # spandrels
        slab(m, ww, c - 2.05, c + 2.05, 0.0, 0.1, tz + 6.8, tz + 7.6)
        for s in (c - 3.15, c + 3.15):                                            # buttresses with carved finials
            slab(m, ww, s - 0.4, s + 0.4, 0.0, 0.35, ZB, tz + 12.2, col=STONE)
            slab(m, ww, s - 0.3, s + 0.3, 0.35, 0.5, tz + 9.4, tz + 11.4)
            slab(m, ww, s - 0.15, s + 0.15, 0.35, 0.5, tz + 11.4, tz + 11.9)
        slab(m, ww, c - 2.7, c + 2.7, 0.0, 0.3, tz + 3.4, tz + 3.7)               # band over the doors
        slab(m, ww, c - 2.7, c + 2.7, 0.0, 0.25, tz + 11.4, tz + 11.7)            # hood
        for s in (c - 3.3, c + 3.3):
            slab(m, ww, s - 0.13, s + 0.13, 0.0, 0.3, tz + 2.0, tz + 2.45, col=(40, 38, 36))
        for z in (tz + 4.0, tz + 8.0):                                            # string courses
            ww.block(m, 0, L, z, z + 0.2, 0.08)
        # terrace: paved, a low stone wall on its front, steps down at the left end (+u)
        slab(m, ww, 0.0, L, 0.0, TERR_D, ZB, tz, col=(206, 204, 198), wall=STONE)
        slab(m, ww, 0.0, L, TERR_D - 0.4, TERR_D, tz, tz + 0.75, col=LIME, wall=STONE)
        for s in (2.2, L - 2.2):                                                  # carved finials on the buttresses
            pass
    w.extras.append(det)


def lunette(w, s, gz):
    """the wide arched window at the base of the lower block, beside the steps"""
    w.opening(s - 2.6, s + 2.6, gz + 0.35, gz + 1.5, head=1.9, depth=0.3)
    w.extras.append(lambda m, ww: ([ww.bar(m, s + d, gz + 0.35, gz + 3.2) for d in (-1.95, -1.3, -0.65, 0.0, 0.65, 1.3, 1.95)]
                                   + [slab(m, ww, s - 2.9, s + 2.9, 0.0, 0.15, gz + 0.2, gz + 0.35)]))


def link_entrance(w):
    """the narrow link between the blocks (user's photograph): glass double doors with a transom at the
    top of five steps, a landing level with the terrace, small two-light windows stacked above"""
    L, gz = w.L, w.gz
    c = L / 2
    tz = gz + TERR_Z
    w.opening(c - 0.95, c + 0.95, tz + 0.02, tz + 2.4, depth=0.35, col=(36, 40, 46))
    w.opening(c - 0.95, c + 0.95, tz + 2.55, tz + 3.0, depth=0.3)
    for z0, z1 in ((tz + 4.4, tz + 6.2), (tz + 7.4, tz + 9.2), (tz + 10.3, tz + 11.8)):
        if z1 < w.z - 1.0:
            K.window(w, c, 1.3, z0, z1, lights=2)

    def det(m, ww):
        ww.bar(m, c, tz + 0.02, tz + 2.4, w=0.06, d=0.32, col=(20, 20, 22))
        for s0, s1 in ((c - 1.25, c - 0.95), (c + 0.95, c + 1.25)):               # limestone door surround: a frame
            slab(m, ww, s0, s1, 0.0, 0.2, tz, tz + 3.25)
        slab(m, ww, c - 0.95, c + 0.95, 0.0, 0.12, tz + 2.4, tz + 2.55)
        slab(m, ww, c - 1.35, c + 1.35, 0.0, 0.28, tz + 3.25, tz + 3.5)
        n_ = 6; rise = TERR_Z / n_; tread = 0.33; land = 2.6
        STEP_C, NOSE_C = (214, 210, 200), (186, 182, 172)
        slab(m, ww, -0.3, L + 0.3, 0.0, land, ZB, tz, col=STEP_C, wall=STONE)           # landing
        for i in range(1, n_):                                                    # treads with a 3 cm nosing
            top = tz - rise * i
            slab(m, ww, -0.3, L + 0.3, land + tread * (i - 1), land + tread * i, ZB, top, col=STEP_C, wall=STEP_C)
            slab(m, ww, -0.3, L + 0.3, land + tread * (i - 1) - 0.03, land + tread * (i - 1), top - 0.04, top, col=NOSE_C)
        slab(m, ww, -0.3, L + 0.3, land - 0.03, land, tz - 0.04, tz, col=NOSE_C)
        run = land + tread * (n_ - 1)
        slab(m, ww, -0.3, L + 0.3, run, run + 5.0, ZB, gz + 0.03, col=(206, 204, 198))   # walk
        for s0, s1 in ((-0.75, -0.3), (L + 0.3, L + 0.75)):                        # cheek walls stepping down
            slab(m, ww, s0, s1, 0.0, land, ZB, tz + 0.45, col=LIME, wall=STONE)
            for i in range(1, n_):
                slab(m, ww, s0, s1, land + tread * (i - 1), land + tread * i, ZB, tz - rise * i + 0.45, col=LIME, wall=STONE)
            slab(m, ww, s0, s1, run, run + 0.4, ZB, gz + 0.5, col=LIME, wall=STONE)
        RC = (34, 34, 38)

        def pipe(p0, p1, r=0.025):
            p0, p1 = np.array(p0, float), np.array(p1, float); dv = p1 - p0; dv /= np.linalg.norm(dv)
            ref = np.array([0, 0, 1.0]) if abs(dv[2]) < 0.9 else np.array([1.0, 0, 0])
            a_ = np.cross(dv, ref); a_ = a_ / np.linalg.norm(a_) * r; b_ = np.cross(dv, a_); b_ = b_ / np.linalg.norm(b_) * r
            A = [p0 + a_ + b_, p0 - a_ + b_, p0 - a_ - b_, p0 + a_ - b_]; B = [p1 + a_ + b_, p1 - a_ + b_, p1 - a_ - b_, p1 + a_ - b_]
            for k in range(4):
                m.quad(tuple(A[k]), tuple(A[(k + 1) % 4]), tuple(B[(k + 1) % 4]), tuple(B[k]), RC, out=tuple((A[k] + A[(k + 1) % 4]) / 2 - p0))

        def P3(s, d, z):
            q = ww.a + ww.t * s + ww.n * d
            return (float(q[0]), float(q[1]), float(z))

        zfoot = max(gz, 0.0) + 0.03
        for s in (0.25, L / 2, L - 0.25):                                         # three handrails
            d_top, d_bot = land - 0.05, run - 0.05
            h = 0.9
            path = [(d_top - 0.3, tz + h), (d_top, tz + h), (d_bot, zfoot + rise + h), (d_bot + 0.3, zfoot + rise + h)]
            for (da, za), (db, zb_) in zip(path[:-1], path[1:]):
                pipe(P3(s, da, za), P3(s, db, zb_))                               # top rail with level ends
                pipe(P3(s, da, za - 0.45), P3(s, db, zb_ - 0.45), r=0.018)        # lower rail
            pipe(P3(s, path[0][0], tz + h), P3(s, path[0][0], tz), r=0.025)        # returns to the ground
            pipe(P3(s, path[-1][0], zfoot + rise + h), P3(s, path[-1][0], zfoot), r=0.025)
            for f in (0.0, 0.5, 1.0):                                             # posts
                d = d_top + (d_bot - d_top) * f; zb = tz + (zfoot + rise - tz) * f
                pipe(P3(s, d, zb), P3(s, d, zb + h), r=0.03)
    w.extras.append(det)


def dress():
    ent = max((w for w in WALLS if w.n[0] > 0.9 and w.a[0] > 70), key=lambda w: w.L, default=None)
    garage = max((w for w in WALLS if w.n[0] > 0.9 and w.z == 9.32), key=lambda w: w.L, default=None)
    # the second entrance: the north face of the west block (v 35.3), steps at its east end beside the
    # long north face of the main block, which has the big lunette there (user's photograph and marking)
    nent = max((w for w in WALLS if w.n[1] > 0.9 and w.a[1] > 34.5 and -8 < w.a[0] < -4), key=lambda w: w.L, default=None)
    mainw = max((w for w in WALLS if w.n[1] > 0.9 and w.a[1] > 30 and w.a[0] > 60), key=lambda w: w.L, default=None)
    linkw = max((w for w in WALLS if w.n[1] > 0.9 and 31 < w.a[1] < 33 and -2 < w.a[0] < 0), key=lambda w: w.L, default=None)
    for w in WALLS:
        gz, L = w.gz, w.L
        if w is ent:
            w.gz = 0.0                     # the real ground here is +4.1; on the flat map the doors stand at its grade
            entrance(w)
            for c in (2.0, L - 2.0):
                bay_windows(w, c, gz, PTOP[w.z], False)
            continue
        if w is linkw:
            link_entrance(w)
            continue
        if w is nent:
            north_entrance(w)
            continue
        if w is mainw:                                                    # the same bays all along
            k = max(1, int(w.L // 4.6)); bay = w.L / k
            for i in range(k):
                bay_windows(w, bay * (i + 0.5), gz, PTOP[w.z], True)
            continue
        if w is garage:
            w.gz = gz = 0.0
            w.opening(L / 2 - 1.6, L / 2 + 1.6, gz + 0.05, gz + 3.4, depth=0.6, col=(70, 70, 72))
            continue
        if w.curved or L < 3.0:
            continue
        k = max(1, int(L // 4.6)); bay = L / k
        lun = L > 20 and w.z < 17
        for i in range(k):
            bay_windows(w, bay * (i + 0.5), gz, PTOP[w.z], lun)
        for i in range(1, k):
            s = bay * i
            w.extras.append(lambda m, ww, s=s: ww.block(m, s - 0.3, s + 0.3, ZB, ww.z - 0.4, 0.3, col=LIME, wall=STONE))
    print("link", linkw is not None and (linkw.a.round(1), round(linkw.L, 1), round(linkw.gz, 2)), "north entrance", nent is not None and (nent.a.round(1), round(nent.L, 1)), "main west", mainw is not None and (mainw.a.round(1), round(mainw.L, 1)))
    return ent


ENTRANCE = dress()


def bridge(m):
    """the span: arched passage through it along v, the deck above with its windows and panel band"""
    u0, u1 = SPAN_U; v0, v1 = -36.9, -20.0
    a0, a1 = ARCH_U
    body = box(u0, v0 + SKIN, u1, v1 - SKIN)
    m.prism(body, SPAN_ROOF, CROWN + 0.6, roof=ROOF, wall=STONE)
    for p0, p1 in ((u0, a0), (a1, u1)):
        m.prism(box(p0, v0 + SKIN, p1, v1 - SKIN), CROWN + 0.6, ZB, roof=ROOF, wall=STONE)
    for vf, n in ((v0, (0, -1)), (v1, (0, 1))):
        L = u1 - u0
        a, t = ((u1, vf), (-1, 0)) if n[1] < 0 else ((u0, vf), (1, 0))
        top = 17.0
        w = K.Wall(a, t, n, [(0, ZB), (L, ZB), (L, top), (0, top)])
        sa = (a[0] - a1) if t[0] < 0 else (a0 - a[0])
        sb = sa + (a1 - a0)
        # open passage: the reveals run through the span from the north face only, so the soffit is one surface
        w.opening(sa, sb, ROAD, SPRING, head=CROWN - SPRING, depth=(v1 - v0) if n[1] > 0 else 0.02, col=None)
        nwin = 12
        for i in range(nwin):
            c = sa + (sb - sa) * (i + 0.5) / nwin
            K.window(w, c, 1.5, 9.4, 12.3, lights=2, head=0.6)
        w.build(m)
        w.block(m, sa - 0.4, sb + 0.4, CROWN + 0.15, CROWN + 0.75, 0.25)                    # deck fascia over the arch
        w.block(m, sa, sb, 13.4, 15.2, 0.12)                                                 # carved panel band
        for i in range(nwin + 1):
            s = sa + (sb - sa) * i / nwin
            w.block(m, s - 0.12, s + 0.12, 13.4, 15.2, 0.2)
            w.block(m, s - 0.25, s + 0.25, CROWN + 0.75, 13.4, 0.12)                          # pilasters
        w.block(m, 0, L, 15.2, 15.5, 0.2)                                                    # cornice
        for s in (sa - 1.6, sb + 0.1):                                                       # piers at the arch ends
            w.block(m, s, s + 1.5, ZB, SPRING + 0.4, 0.5, col=LIME, wall=LIME)
    m.prism(box(u0, v0, u1, v1).difference(box(u0, v0 + 0.4, u1, v1 - 0.4)), 17.0, SPAN_ROOF - 0.05, roof=LIME, wall=STONE)


def build(m):
    inner = OUTL.buffer(-SKIN, join_style="mitre")
    for z, poly in LEVELS.items():
        m.prism(poly.intersection(inner), z, ZB, roof=ROOF)
    for z, poly in LEVELS.items():
        m.prism(poly.intersection(EDGE), PTOP[z], z - 0.05, roof=LIME, wall=STONE)
    for w in WALLS:
        w.build(m)
        w.block(m, 0, w.L, ZB, w.gz + 0.6, 0.10, col=K.PLINTH_C)
        w.block(m, 0, w.L, PTOP[w.z] - 0.25, PTOP[w.z], 0.12, col=LIME)                       # coping
    bridge(m)
    for p, top, base in UNITS:
        if not p.intersects(SPAN):
            m.prism(p, top, base - 0.05, roof=UNIT, wall=UNIT)


if __name__ == "__main__":
    print("levels", {z: round(p.area) for z, p in LEVELS.items()}, "walls", len(WALLS),
          "entrance", ENTRANCE is not None and (ENTRANCE.a.round(1), round(ENTRANCE.L, 1), round(ENTRANCE.gz, 2)))
    st = M.write(OUT, "torgersen", build, base=M.G, check_region=OUTL)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m",
                              "points_off_by_over_1m_pct", "height_max_m_above_base")})
