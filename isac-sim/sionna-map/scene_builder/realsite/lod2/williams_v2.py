#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""williams_v2.py - Williams Hall: v1's measurements (williams_v1.py: roof 11.07, measured parapets,
roof screens, units) on a squared outline, with a finished facade after the user's photographs.

Outline: the survey's, with the east front end block squared to mirror the west one (u 28.9..36.6 to
v -10.0; the survey runs that corner straight). Front (v-): crenellated parapet at the measured height,
buttresses between the bays, two- and three-light windows with limestone surrounds in three storeys;
the entrance pavilion (u -6.3..6.4): a limestone oriel bay (two glazed tiers, carved spandrels,
pinnacles, a traceried crest), wooden doors under it, lanterns, and two flights of steps down to the
ground in front (site DEM). End blocks: tall narrow multi-light windows. Map base: the ground in front.

    williams_v2.py <out_dir>
"""
import math
import runpy
import sys

import numpy as np
from shapely.geometry import box, Point, Polygon

sys.path.insert(0, "/home/master/realsite/lod2")
import gablekit as K
from lod2lib import STONE, ROOF, LIME, UNIT

OUT = sys.argv[1]
V1 = runpy.run_path("/home/master/realsite/lod2/williams_v1.py", run_name="v1")
M = V1["M"]
ZB = -3.5
K.M, K.ZB = M, ZB
OUTL = Polygon([(-29.7, 12.3), (-26.4, 12.3), (-26.4, 13.4), (-20.2, 13.4), (-20.2, 4.7), (20.6, 4.7), (20.6, 13.0),
                (29.9, 13.0), (29.9, 13.4), (37.2, 13.4), (37.2, 10.3), (36.6, 10.3), (36.6, -10.0), (28.9, -10.0),
                (28.9, -9.0), (6.4, -9.0), (6.4, -10.4), (-6.3, -10.4), (-6.3, -9.0), (-28.9, -9.0), (-28.9, -10.0),
                (-36.5, -10.0), (-36.5, 10.0), (-37.1, 10.0), (-37.1, 12.9), (-29.7, 12.9)])
SKIN = 0.30
INNER = OUTL.buffer(-SKIN, join_style="mitre")
MAIN_Z = V1["MAIN_Z"]
PARS = V1["PARAPETS"]
GLASS_W = (232, 232, 228)

# the ground in front of the entrance, from the site DEM (8-10 m out), against the building's 626.86
from pyproj import Transformer
_D = np.load("/home/master/madhav/sionna_platform/skyline/backend/work/_sites/virginia-tech/dem.npz")
_inv = Transformer.from_crs(32617, 4326, always_xy=True); _a = M.ang; _vals = []
for vv in (-18.0, -19.0, -20.0):
    for uu in (-1.0, 0.0, 1.0):
        x = M.cx + uu * math.cos(_a) - vv * math.sin(_a); y = M.cy + uu * math.sin(_a) + vv * math.cos(_a)
        lo, la = _inv.transform(x, y)
        _vals.append(float(_D["z"][np.searchsorted(_D["lats"], la) - 1, np.searchsorted(_D["lons"], lo) - 1]))
GFRONT = min(0.0, float(np.median(_vals)) - M.G)


def ptop_near(p):
    best = None
    for strip, top, roof in PARS:
        d = strip.distance(Point(p))
        if best is None or d < best[0]:
            best = (d, top)
    return best[1] if best and best[0] < 2.0 else MAIN_Z + 0.9


def walls():
    ring = list(OUTL.exterior.coords)[:-1]
    if not OUTL.exterior.is_ccw:
        ring = ring[::-1]
    out = []
    for a, b in zip(ring, ring[1:] + ring[:1]):
        d = np.subtract(b, a); L = float(np.hypot(*d))
        if L < 0.3:
            continue
        t = d / L; n = np.array([t[1], -t[0]])
        mid = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
        top = ptop_near(mid)
        w = K.Wall(a, t, n, [(0, ZB), (L, ZB), (L, top - 0.3), (0, top - 0.3)])
        w.L, w.top, w.mid = L, top, mid
        w.front = n[1] < -0.9
        w.pav = w.front and abs(mid[0]) < 1.0 and mid[1] < -10.2
        w.endblk = abs(mid[0]) > 28.5
        out.append(w)
    return out


WALLS = walls()
ROWS = [(1.3, 3.1), (4.5, 6.5), (7.7, 9.7)]


def win(w, c, width, z0, z1, lights=3, color=None):
    if not w.opening(c - width / 2, c + width / 2, z0, z1, depth=0.25):
        return False

    def det(mm, ww):
        for k in range(1, lights):
            ww.bar(mm, c - width / 2 + width * k / lights, z0, z1, w=0.09, col=LIME)
        n3 = (float(ww.n[0]), float(ww.n[1]), 0.0)
        zt = z0 + (z1 - z0) * 0.72
        mm.quad(ww.P(c - width / 2, zt - 0.04, 0.17), ww.P(c + width / 2, zt - 0.04, 0.17), ww.P(c + width / 2, zt + 0.04, 0.17),
                ww.P(c - width / 2, zt + 0.04, 0.17), LIME, out=n3)
        ww.block(mm, c - width / 2 - 0.18, c + width / 2 + 0.18, z0 - 0.18, z0, 0.10)
        ww.block(mm, c - width / 2 - 0.18, c - width / 2, z0, z1, 0.05)
        ww.block(mm, c + width / 2, c + width / 2 + 0.18, z0, z1, 0.05)
        ww.block(mm, c - width / 2 - 0.18, c + width / 2 + 0.18, z1, z1 + 0.2, 0.07)
    w.extras.append(det)
    return True


def slab(m, w, s0, s1, d0, d1, z0, z1, col=LIME, wall=None):
    a = w.a + w.t * s0; b = w.a + w.t * s1
    m.prism(Polygon([tuple(a + w.n * d0), tuple(b + w.n * d0), tuple(b + w.n * d1), tuple(a + w.n * d1)]), z1, z0,
            roof=col, wall=wall or col)


BUTTS = []
for w in WALLS:
    L = w.L
    if w.pav or L < 2.2:
        continue
    if w.endblk:
        k = max(1, int(L // 3.4))
        for i in range(k):
            c = L * (i + 0.5) / k
            for z0, z1 in ROWS:
                win(w, c, 1.9, z0, z1 + 0.3, lights=6)
        continue
    k = max(1, int(round(L / 3.6)))
    for i in range(k):
        c = L * (i + 0.5) / k
        for z0, z1 in ROWS:
            win(w, c, 1.6 if L / k > 2.6 else L / k - 0.9, z0, z1, lights=3 if L / k > 3.0 else 2)
    if (w.front or w.n[1] > 0.9) and L > 12:
        BUTTS += [(w, L * i / k) for i in range(1, k)]

PAV = next(w for w in WALLS if w.pav)


def pipe(m, p0, p1, r=0.025, col=(34, 34, 38)):
    p0, p1 = np.array(p0, float), np.array(p1, float); dv = p1 - p0; dv /= np.linalg.norm(dv)
    ref = np.array([0, 0, 1.0]) if abs(dv[2]) < 0.9 else np.array([1.0, 0, 0])
    a_ = np.cross(dv, ref); a_ = a_ / np.linalg.norm(a_) * r; b_ = np.cross(dv, a_); b_ = b_ / np.linalg.norm(b_) * r
    A = [p0 + a_ + b_, p0 - a_ + b_, p0 - a_ - b_, p0 + a_ - b_]; B = [p1 + a_ + b_, p1 - a_ + b_, p1 - a_ - b_, p1 + a_ - b_]
    for k in range(4):
        m.quad(tuple(A[k]), tuple(A[(k + 1) % 4]), tuple(B[(k + 1) % 4]), tuple(B[k]), col, out=tuple((A[k] + A[(k + 1) % 4]) / 2 - p0))


WOOD, WOOD_D, STEP_C, NOSE_C = (176, 104, 50), (120, 66, 30), (214, 210, 200), (186, 182, 172)


def pavilion(w):
    """the entrance (user photographs): panelled wooden double doors with small lights under a transom,
    in a limestone frame with a carved band, lanterns; the oriel bay above; two flights of steps with a
    landing, stone cheek walls stepping down, square stone piers at the top, a central pipe handrail"""
    L, c = w.L, w.L / 2
    w.opening(c - 1.0, c + 1.0, 0.02, 2.5, depth=0.32, col=WOOD_D)
    w.opening(c - 1.0, c + 1.0, 2.68, 3.15, depth=0.3)
    w.opening(c - 1.9, c + 1.9, 3.9, 10.3, depth=0.05, col=LIME)
    for d in (-4.6, 4.6):
        for z0, z1 in ROWS:
            win(w, c + d, 1.3, z0, z1, lights=2)

    def det(m, ww):
        n3 = (float(ww.n[0]), float(ww.n[1]), 0.0)

        def face(s0, s1, z0, z1, d, col):
            m.quad(ww.P(s0, z0, d), ww.P(s1, z0, d), ww.P(s1, z1, d), ww.P(s0, z1, d), col, out=n3)
        for p0, p1 in ((c - 1.0, c - 0.02), (c + 0.02, c + 1.0)):
            face(p0 + 0.06, p1 - 0.06, 0.12, 2.42, 0.30, WOOD)
            for z0, z1 in ((0.3, 1.1), (1.25, 1.6)):
                face(p0 + 0.18, p1 - 0.18, z0, z1, 0.28, (190, 118, 60))
            face(p0 + 0.25, p1 - 0.25, 1.78, 2.25, 0.28, (30, 34, 40))
        face(c - 1.0, c + 1.0, 2.5, 2.68, 0.0, LIME)
        for s in (c - 0.5, c, c + 0.5):
            ww.bar(m, s, 2.68, 3.15, w=0.05, d=0.26, col=(232, 232, 228))
        slab(m, ww, c - 1.45, c - 1.0, 0.0, 0.28, 0.0, 3.35)
        slab(m, ww, c + 1.0, c + 1.45, 0.0, 0.28, 0.0, 3.35)
        slab(m, ww, c - 1.55, c + 1.55, 0.0, 0.34, 3.15, 3.35)
        for k in range(6):
            s0 = c - 1.5 + 3.0 * k / 6
            slab(m, ww, s0 + 0.06, s0 + 0.44, 0.0, 0.38, 3.35, 3.75)
        for sg in (-1, 1):
            s = c + sg * 1.85
            slab(m, ww, s - 0.04, s + 0.04, 0.0, 0.35, 2.55, 2.62, col=(30, 30, 32))
            slab(m, ww, s - 0.13, s + 0.13, 0.25, 0.5, 2.1, 2.55, col=(30, 30, 32))
            slab(m, ww, s - 0.1, s + 0.1, 0.27, 0.48, 2.15, 2.5, col=(236, 220, 170))
        Q = lambda s, d: tuple(ww.a + ww.t * s + ww.n * d)
        m.prism(Polygon([Q(c - 2.1, 0), Q(c + 2.1, 0), Q(c + 2.1, 0.6), Q(c - 2.1, 0.6)]), 10.6, 3.75, roof=LIME, wall=LIME)
        f = ww.n * 0.62
        for z0, z1 in ((4.3, 6.4), (7.5, 9.8)):
            a = ww.a + ww.t * (c - 1.8) + f; b = ww.a + ww.t * (c + 1.8) + f
            m.quad((*a, z0), (*b, z0), (*b, z1), (*a, z1), K.GLASS_C, out=n3)
            for k in range(1, 5):
                p = ww.a + ww.t * (c - 1.8 + 3.6 * k / 5) + ww.n * 0.64; q = p + ww.t * 0.1
                m.quad((*p, z0), (*q, z0), (*q, z1), (*p, z1), LIME, out=n3)
        for z0, z1 in ((3.75, 4.3), (6.4, 7.5)):
            for k in range(5):
                s0 = c - 1.8 + 3.6 * k / 5
                slab(m, ww, s0 + 0.1, s0 + 0.62, 0.6, 0.68, z0 + 0.1, z1 - 0.1)
        for k in range(6):
            s0 = c - 2.0 + 4.0 * k / 6
            slab(m, ww, s0 + 0.08, s0 + 0.55, 0.3, 0.6, 10.6, 11.6 + (0.4 if k in (2, 3) else 0.0))
        for sg in (-1, 1):
            s = c + sg * 2.3
            slab(m, ww, s - 0.2, s + 0.2, 0.0, 0.5, 3.75, 11.9)
            slab(m, ww, s - 0.1, s + 0.1, 0.1, 0.4, 11.9, 12.6)
        drop = -GFRONT
        nst = max(4, int(round(drop / 0.16))); n1 = nst // 2; rise = drop / nst; tread = 0.33
        hw = 1.7
        slab(m, ww, c - hw, c + hw, 0.0, 1.5, ZB, 0.0, col=STEP_C, wall=STONE)
        d = 1.5; profile = [(0.0, 0.0), (1.5, 0.0)]
        for i in range(1, nst + 1):
            z = -rise * i
            slab(m, ww, c - hw, c + hw, d, d + tread, ZB, z, col=STEP_C, wall=STEP_C)
            slab(m, ww, c - hw, c + hw, d - 0.03, d, z + rise - 0.04, z + rise, col=NOSE_C)
            d += tread; profile.append((d, z))
            if i == n1:
                slab(m, ww, c - hw, c + hw, d, d + 1.3, ZB, z, col=STEP_C, wall=STEP_C); d += 1.3; profile.append((d, z))
        slab(m, ww, c - hw, c + hw, d, d + 5.0, ZB, -drop + 0.03, col=(206, 204, 198))
        for s0, s1 in ((c - hw - 0.45, c - hw), (c + hw, c + hw + 0.45)):
            for (da, za), (db, zb_) in zip(profile[:-1], profile[1:]):
                slab(m, ww, s0, s1, da, db, ZB, max(za, zb_) + 0.5, col=LIME, wall=STONE)
            slab(m, ww, s0 - 0.1, s1 + 0.1, 0.0, 0.7, ZB, 1.05, col=LIME, wall=STONE)
            slab(m, ww, s0 - 0.15, s1 + 0.15, -0.05, 0.75, 1.05, 1.15, col=LIME)
        P3 = lambda dd, zz: (*(ww.a + ww.t * c + ww.n * dd), zz)
        pts = [(0.4, 0.95)] + [(dd, zz + 0.95) for dd, zz in profile[2:]] + [(d + 0.3, -drop + 0.95)]
        for (da, za), (db, zb_) in zip(pts[:-1], pts[1:]):
            pipe(m, P3(da, za), P3(db, zb_))
            pipe(m, P3(da, za - 0.45), P3(db, zb_ - 0.45), r=0.018)
        for dd, zz in pts[::2] + [pts[-1]]:
            pipe(m, P3(dd, zz - 0.95), P3(dd, zz), r=0.03)
    w.extras.append(det)


pavilion(PAV)


def build(m):
    MEMB, SCR_C, EQUIP = (58, 62, 70), (200, 200, 196), (226, 228, 226)
    m.prism(INNER, MAIN_Z, ZB, roof=MEMB)
    m.prism(V1["SCR_W"], 13.70, MAIN_Z - 0.05, roof=LIME, wall=SCR_C)                 # penthouse screens
    m.prism(V1["SCR_E"], 13.65, MAIN_Z - 0.05, roof=LIME, wall=SCR_C)
    # equipment as clean boxes (the cell-shaped detections looked like noise): inside each enclosure the
    # long white unit, measured as one box over its returns; outside, only units of 2 m2 or more
    for scr in (V1["SCR_W"], V1["SCR_E"]):
        inner = scr.envelope.buffer(-0.5, join_style="mitre")
        for b, top, base in M.detect_units(inner, MAIN_Z, hmin=0.6, shape="box", min_cells=6):
            m.prism(b, min(top, 13.4), MAIN_Z - 0.05, roof=EQUIP, wall=EQUIP)
    for b, top, base in V1["UNITS"]:
        if b.area >= 2.0 and not V1["SCR_W"].envelope.union(V1["SCR_E"].envelope).buffer(0.5).intersects(b):
            m.prism(b.envelope, top, base - 0.05, roof=UNIT, wall=UNIT)
    # the low curb across the roof with its notch (user's aerial photograph; returns 0.3 m above the roof)
    from shapely.geometry import LineString as _LS
    curb = _LS([(-24.4, 1.6), (-7.8, 1.6), (-7.8, -4.6), (-1.4, -4.6), (-1.4, 1.6), (24.5, 1.6)]).buffer(0.15, cap_style=2, join_style=2)
    m.prism(curb, MAIN_Z + 0.32, MAIN_Z - 0.05, roof=(214, 210, 200), wall=(190, 188, 182))
    for w in WALLS:
        w.build(m)
        L = w.L; zt = w.top - 0.3
        back = Polygon([tuple(w.a), tuple(w.a + w.t * L), tuple(w.a + w.t * L - w.n * 0.4), tuple(w.a - w.n * 0.4)])
        m.prism(back, zt, MAIN_Z - 0.1, roof=LIME, wall=STONE)                   # parapet thickness
        n_ = max(1, int((L + 0.5) // 2.1)); pad = (L - (n_ * 1.6 + (n_ - 1) * 0.5)) / 2
        for i in range(n_):                                                      # low crenellations
            s0 = pad + i * 2.1
            slab(m, w, s0, s0 + 1.6, -0.4, 0.04, zt, w.top, col=LIME, wall=STONE)
        slab(m, w, 0, L, 0.0, 0.10, ZB, 0.8, col=K.PLINTH_C)                     # plinth
        slab(m, w, 0, L, 0.0, 0.07, 3.75, 3.95)                                  # string courses
        slab(m, w, 0, L, 0.0, 0.07, 6.95, 7.15)
    for w, s in BUTTS:                                                           # buttresses with set-offs
        slab(m, w, s - 0.3, s + 0.3, 0.0, 0.45, ZB, 6.0, col=LIME, wall=STONE)
        slab(m, w, s - 0.3, s + 0.3, 0.0, 0.3, 6.0, 9.6, col=LIME, wall=STONE)
        slab(m, w, s - 0.3, s + 0.3, 0.0, 0.15, 9.6, 10.6, col=LIME, wall=STONE)


if __name__ == "__main__":
    print("walls", len(WALLS), "openings", sum(len(w.holes) for w in WALLS), "buttresses", len(BUTTS), "ground in front", round(GFRONT, 2))
    st = M.write(OUT, "williams", build, base=M.G + GFRONT, check_region=OUTL)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m",
                              "points_off_by_over_1m_pct", "height_max_m_above_base")})
