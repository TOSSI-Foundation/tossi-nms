#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""davidson_v2.py - Davidson Hall as clean measured volumes + finish (v1 drew raw LiDAR roof regions).

All heights from the 2017 USGS LiDAR (above 619.78 m NAVD88; sections and gable fits in this script's
history, see the session notes):
  front range     u -35..-23.6, v -18.2..20.9: slate gable, ridge along v at u -29.8, 17.46, pitch ~0.95
  end pavilions   v -23.9..-18.2 and 20.9..27.6: cross gables facing the street, ridges 17.57 / 17.73
  tower           u -35.1..-26.5, v -4.3..7.6: flat 17.5, crenellated parapet to 18.6
  back wing       u -23.6..-17.7, v 3..20: flat 13.82, parapet 15.1
  hall            u -23.6..13.8, v -18.4..2.5: slate slopes rising from the long walls to crests 18.4
                  (v -14) and 17.4 (v -0.5) round a sunken flat roof at 13.87
  rear block      u 15.6..40, v -11.8..2.5: flat 13.9 inside parapets 16.7-17.6
  curved block    u 15.6..40, v 2.5..25.7 (curved face from the survey): flat 11.5, parapet 12.0
Finish (user photographs): stone skin walls with recessed mullioned windows in storey rows, gable
copings and dormers/chimneys (gablekit), the tower's oriel over an arched entrance, tall windows on
the hall's courtyard face, limestone panels between buttress piers on the curved block, plinths.

    davidson_v2.py <out_dir>
"""
import math
import sys

import numpy as np
from shapely.geometry import box, Point, Polygon
from shapely.ops import unary_union

sys.path.insert(0, "/home/master/realsite/lod2")
import gablekit as K
from lod2lib import Model, ROOF, LIME, UNIT, STONE, SLATE

OUT = sys.argv[1]
M = Model("/home/master/realsite/lod2/work/davidson_hall")
ZB = -2.0
GSTREET = -0.77
Gb = K.Gable
FRONT = Gb("front", (-35.0, -18.2, -27.0, 20.9), "v", {"c0": -30.4, "zr": 17.5, "s1": 0.8, "s2": 1.15}, ends=())
GUTTER = box(-27.0, -18.2, -23.6, 20.9)                       # the flat valley behind it (12.7 measured)
END_S = Gb("end_s", (-35.0, -23.9, -23.6, -18.2), "u", {"c0": -20.61, "zr": 17.57, "s1": 0.99, "s2": 0.91}, ends=("lo",))
END_N = Gb("end_n", (-35.0, 20.9, -22.5, 27.6), "u", {"c0": 24.69, "zr": 17.73, "s1": 0.91, "s2": 1.0}, ends=("lo",))
TOWER = box(-35.4, -4.3, -26.5, 7.6)
TOWER_Z, TOWER_TOP = 17.5, 18.6
BACK = box(-23.6, 3.0, -17.7, 20.0); BACK_Z, BACK_P = 13.82, 15.1
HALL = box(-19.5, -18.4, 13.8, 2.5)
LINK = box(-23.6, -18.4, -19.5, 3.0)
HALL_PROF = [(-18.4, 13.2), (-14.0, 18.4), (-13.75, 18.4), (-13.7, 13.87), (-0.75, 13.87), (-0.7, 17.4), (-0.5, 17.4), (2.5, 14.2)]
REAR = box(15.6, -11.8, 40.0, 2.5); REAR_Z, REAR_P = 13.9, 17.2
CURVED = M.outline.intersection(box(15.6, 2.5, 45, 30)).buffer(0)
CURVED = max(getattr(CURVED, "geoms", [CURVED]), key=lambda g: g.area)
CURVED_Z, CURVED_P = 11.5, 12.0
FLATS = [(GUTTER.difference(box(-40, 3.0, -17, 20.9)), 12.7, 13.1, "gutter"), (LINK, 13.8, 14.6, "link"), (TOWER, TOWER_Z, TOWER_TOP, "tower"), (BACK, BACK_Z, BACK_P, "back"), (REAR, REAR_Z, REAR_P, "rear"),
         (CURVED, CURVED_Z, CURVED_P, "curved")]
K.configure(M, [FRONT, END_S, END_N], ZB, (-1, 0), extra_solids=[TOWER, BACK, HALL, LINK, REAR, CURVED, GUTTER],
            skip_objects=TOWER.buffer(0.6), gmin=GSTREET)
ALL = unary_union([G.poly for G in (FRONT, END_S, END_N)] + [TOWER, BACK, HALL, LINK, REAR, CURVED, GUTTER])
PIPE_C = (34, 34, 38)
# rooftop equipment, penthouses and screens on the flat roofs: hard returns > 0.45 m above them
UNITS = []
for reg, lvl in ((box(-23.0, -13.6, 13.4, -1.0), 13.87), (REAR.buffer(-0.6, join_style="mitre"), REAR_Z),
                 (BACK.buffer(-0.6, join_style="mitre"), BACK_Z), (CURVED.buffer(-0.6, join_style="mitre"), CURVED_Z)):
    UNITS += [(b.envelope, t_, b_) for b, t_, b_ in M.detect_units(reg, lvl, hmin=0.6, shape="box", min_cells=6) if b.area >= 1.5]


def slab(m, w, s0, s1, d0, d1, z0, z1, col=LIME, wall=None):
    a = w.a + w.t * s0; b = w.a + w.t * s1
    m.prism(Polygon([tuple(a + w.n * d0), tuple(b + w.n * d0), tuple(b + w.n * d1), tuple(a + w.n * d1)]), z1, z0,
            roof=col, wall=wall or col)


def outer_walls(poly, top, kind):
    """walls on the edges of poly that face open air (not another volume)"""
    ring = list(poly.exterior.coords)[:-1]
    if not poly.exterior.is_ccw:
        ring = ring[::-1]
    out = []
    for a, b in zip(ring, ring[1:] + ring[:1]):
        d = np.subtract(b, a); L = float(np.hypot(*d))
        if L < 0.6:
            continue
        t = d / L; n = np.array([t[1], -t[0]])
        mid = np.add(a, b) / 2
        if ALL.contains(Point(*(mid + n * 0.3))):
            continue
        w = K.Wall(tuple(a), tuple(t), tuple(n), [(0, ZB), (L, ZB), (L, top), (0, top)])
        w.L, w.kind, w.top = L, kind, top
        w.gz = max(K.ground_near(tuple(mid), n), GSTREET)
        out.append(w)
    return out


WALLS = []
for poly, z, ptop, kind in FLATS:
    WALLS += outer_walls(poly, ptop, kind)
HALL_WALLS = []
for vf, sgn in ((-18.4, -1), (2.5, 1)):
    zt = 13.2 if sgn < 0 else 14.2
    a, t, n = ((13.8, vf), (-1, 0), (0, -1)) if sgn < 0 else ((-19.5, vf), (1, 0), (0, 1))
    L = 33.3
    w = K.Wall(a, t, n, [(0, ZB), (L, ZB), (L, zt), (0, zt)]); w.L, w.kind, w.top = L, "hall", zt
    w.gz = max(K.ground_near((-5.0, vf + sgn * 1.0), n), GSTREET)
    if not ALL.contains(Point(-5.0, vf + sgn * 0.4)):
        HALL_WALLS.append(w)
for ue in (13.8,):                                                    # hall's east gable end above the rear block
    pass
WALLS += HALL_WALLS


def win(w, c, width, z0, z1, lights=3, head=0.0):
    if not w.opening(c - width / 2, c + width / 2, z0, z1, head=head, depth=0.25):
        return False

    def det(mm, ww):
        for k in range(1, lights):
            ww.bar(mm, c - width / 2 + width * k / lights, z0, z1 + head * 0.6, w=0.09, col=LIME)
        if z1 - z0 > 1.6:
            n3 = (float(ww.n[0]), float(ww.n[1]), 0.0); zt = z0 + (z1 - z0) * 0.72
            mm.quad(ww.P(c - width / 2, zt - 0.04, 0.17), ww.P(c + width / 2, zt - 0.04, 0.17), ww.P(c + width / 2, zt + 0.04, 0.17),
                    ww.P(c - width / 2, zt + 0.04, 0.17), LIME, out=n3)
        ww.block(mm, c - width / 2 - 0.15, c + width / 2 + 0.15, z0 - 0.16, z0, 0.10)
        ww.block(mm, c - width / 2 - 0.15, c + width / 2 + 0.15, z1 + head, z1 + head + 0.18, 0.06)
    w.extras.append(det)
    return True


TOWER_FRONT = None
for w in WALLS:
    L, gz = w.L, w.gz
    if w.kind == "tower" and w.n[0] < -0.9:
        TOWER_FRONT = w
        continue
    if w.kind == "curved":                                           # limestone panels between stone piers
        k = max(1, int(L // 5.0))
        for i in range(k):
            c = L * (i + 0.5) / k
            w.extras.append(lambda mm, ww, c=c, gz=gz: ww.block(mm, c - 1.7, c + 1.7, gz + 3.2, CURVED_P - 1.2, 0.04,
                                                               col=(208, 200, 182)))
            if w.L > 3.5:
                win(w, c, 1.2, gz + 4.0, gz + 6.6, lights=1)
            win(w, c, 1.4, gz + 0.8, gz + 2.4, lights=2)
        for i in range(k + 1):
            s = L * i / k
            w.extras.append(lambda mm, ww, s=s: ww.block(mm, s - 0.35, s + 0.35, ZB, CURVED_P + 0.3, 0.35, col=LIME, wall=STONE))
        continue
    if w.kind == "hall" and w.n[1] > 0.9:                            # courtyard face: three tall windows
        for c in (L * 0.3, L * 0.5, L * 0.7):
            win(w, c, 2.6, gz + 4.2, w.top - 1.6, lights=4)
            for d in (-1.0, 1.0):
                win(w, c + d, 1.0, gz + 0.8, gz + 2.6, lights=2)
        for c in (L * 0.1, L * 0.9):
            for z0 in (gz + 1.0, gz + 4.6, gz + 8.2):
                win(w, c, 1.1, z0, z0 + 1.6, lights=2)
        continue
    k = max(1, int((L - 1.0) // 3.2))
    rows = [(gz + 1.0, gz + 2.6), (gz + 4.4, gz + 6.0), (gz + 7.8, gz + 9.4), (gz + 11.2, gz + 12.6)]
    for i in range(k):
        c = L * (i + 0.5) / k
        for z0, z1 in rows:
            if z1 < w.top - 0.7:
                win(w, c, min(1.6, L / k - 0.8), z0, z1, lights=2 if L / k < 3 else 3)

if TOWER_FRONT is not None:
    w = TOWER_FRONT; L = w.L; c = L / 2; gz = GSTREET
    # entrance (street photographs): a four-centred arched doorway in a moulded limestone surround, a
    # wooden door with glazed panels and a side light under a glazed fanlight, the lettered panel above,
    # a lantern; the walk at grade
    zt = gz + 2.55
    w.opening(c - 1.05, c + 1.05, gz + 0.12, zt, depth=0.27, col=(150, 70, 40))
    w.opening(c - 1.05, c + 1.05, zt + 0.12, zt + 0.25, head=0.55, depth=0.26, col=(40, 47, 56))
    for z0, z1 in ((gz + 3.6, gz + 5.2), (gz + 6.9, gz + 8.5), (gz + 10.2, gz + 11.8), (gz + 13.5, gz + 15.1)):
        for d in (-3.0, 3.0):
            win(w, c + d, 0.9, z0, z1, lights=2)

    def tower_det(mm, ww, c=c, gz=gz, zt=zt):
        n3 = (float(ww.n[0]), float(ww.n[1]), 0.0)

        def face(s0, s1, z0, z1, d, col):
            mm.quad(ww.P(s0, z0, d), ww.P(s1, z0, d), ww.P(s1, z1, d), ww.P(s0, z1, d), col, out=n3)
        face(c - 0.95, c + 0.25, gz + 0.2, zt - 0.05, 0.25, (176, 84, 46))            # the door leaf
        for z0, z1 in ((gz + 1.5, gz + 2.3),):                                       # its glazed panels
            face(c - 0.8, c - 0.4, z0, z1, 0.24, (36, 42, 50)); face(c - 0.2, c + 0.1, z0, z1, 0.24, (36, 42, 50))
        for z0, z1 in ((gz + 0.4, gz + 1.25),):
            face(c - 0.8, c - 0.4, z0, z1, 0.24, (190, 96, 54)); face(c - 0.2, c + 0.1, z0, z1, 0.24, (190, 96, 54))
        face(c + 0.3, c + 0.95, gz + 0.2, zt - 0.05, 0.25, (40, 47, 56))             # side light
        ww.bar(mm, c + 0.28, gz + 0.12, zt, w=0.06, d=0.24, col=(232, 232, 228))
        ww.bar(mm, c - 1.05, zt, zt + 0.12, w=2.1, d=0.24, col=(214, 206, 186)) if False else None
        face(c - 1.05, c + 1.05, zt, zt + 0.12, 0.24, (232, 232, 228))               # transom bar
        for dd in (-0.5, 0.0, 0.5):                                                  # fanlight glazing bars
            ww.bar(mm, c + dd, zt + 0.12, zt + 0.8, w=0.04, d=0.23, col=(232, 232, 228))
        import math as _m
        for i in range(10):                                                          # moulded arch
            a0, a1 = _m.pi * i / 10, _m.pi * (i + 1) / 10
            for r0, r1, dd in ((1.05, 1.45, 0.22), (1.45, 1.6, 0.12)):
                p = [(c - r1 * _m.cos(a0), zt + 0.25 + 0.55 / 1.05 * r1 * _m.sin(a0)), (c - r1 * _m.cos(a1), zt + 0.25 + 0.55 / 1.05 * r1 * _m.sin(a1)),
                     (c - r0 * _m.cos(a1), zt + 0.25 + 0.55 / 1.05 * r0 * _m.sin(a1)), (c - r0 * _m.cos(a0), zt + 0.25 + 0.55 / 1.05 * r0 * _m.sin(a0))]
                mm.quad(*[ww.P(s, z, -dd) for s, z in p], (214, 206, 186), out=n3)
        slab(mm, ww, c - 1.6, c - 1.05, 0.0, 0.22, gz, zt + 0.25)                    # jambs
        slab(mm, ww, c + 1.05, c + 1.6, 0.0, 0.22, gz, zt + 0.25)
        slab(mm, ww, c - 1.7, c + 1.7, 0.0, 0.18, zt + 1.15, zt + 1.85)              # lettered panel
        slab(mm, ww, c - 1.8, c + 1.8, 0.0, 0.25, zt + 1.85, zt + 2.0)
        slab(mm, ww, c - 1.85, c - 1.65, 0.0, 0.22, gz, zt + 2.0)                    # outer pilasters
        slab(mm, ww, c + 1.65, c + 1.85, 0.0, 0.22, gz, zt + 2.0)
        slab(mm, ww, c - 2.25, c - 2.05, 0.15, 0.45, gz + 2.0, gz + 2.5, col=(36, 36, 38))   # lantern
        slab(mm, ww, c - 2.22, c - 2.08, 0.18, 0.42, gz + 2.05, gz + 2.42, col=(236, 220, 170))
        K.canted_bay(mm, ww.a, ww.t, ww.n, c, gz + 5.2, gz + 11.5, crenel=False, half=1.7, front=1.1, depth=0.85)
        slab(mm, ww, c - 1.2, c + 1.2, 0.0, 0.12, gz + 13.0, gz + 15.6)
        slab(mm, ww, c - 1.4, c + 1.4, 0.0, 2.0, ZB, gz + 0.12, col=(214, 210, 200))   # threshold step
        slab(mm, ww, c - 1.3, c + 1.3, 2.0, 7.0, ZB, gz + 0.04, col=(206, 204, 198))   # the walk
    w.extras.append(tower_det)


def merlons(m, poly, z, top, t=0.45, merlon=0.9, crenel=0.5):
    band = poly.difference(poly.buffer(-t, join_style="mitre"))
    m.prism(band, z, z - 1.0, roof=LIME, wall=STONE)
    ext = list(poly.exterior.coords)
    from shapely.geometry import LineString
    for a, b in zip(ext[:-1], ext[1:]):
        seg = LineString([a, b]); Ls = seg.length
        n = max(1, int((Ls + crenel) // (merlon + crenel))); pad = (Ls - (n * merlon + (n - 1) * crenel)) / 2
        for i in range(n):
            s0 = pad + i * (merlon + crenel)
            mer = LineString([seg.interpolate(s0), seg.interpolate(s0 + merlon)]).buffer(t, cap_style=2).intersection(band.buffer(0.001))
            if mer.area > 0.01:
                m.prism(mer, top, z, roof=LIME, wall=STONE)


def build(m):
    K.build(m)
    inner = ALL.buffer(-0.3, join_style="mitre")
    MEMB = (226, 228, 226)                                      # the white membrane of the flat roofs (photographs)
    for poly, z, ptop, kind in FLATS:
        m.prism(poly.intersection(inner), z, ZB, roof=MEMB)
        if kind == "tower":                                     # its two skylights
            x0, y0, x1, y1 = poly.bounds
            for yc in (y0 + (y1 - y0) * 0.33, y0 + (y1 - y0) * 0.67):
                m.prism(box(x0 + 3.0, yc - 1.0, x0 + 5.0, yc + 1.0), z + 0.5, z - 0.05, roof=(150, 180, 196), wall=(200, 200, 196))
        if kind == "tower":
            merlons(m, poly, ptop - 0.5, ptop + 0.1)
            for cx, cy in [(poly.bounds[0], poly.bounds[1]), (poly.bounds[0], poly.bounds[3])]:
                m.prism(box(cx, cy - 0.6 if cy > 0 else cy, cx + 1.2, cy if cy > 0 else cy + 0.6), ptop + 0.6, ZB, roof=LIME, wall=STONE)
        else:
            band = poly.difference(poly.buffer(-0.4, join_style="mitre"))
            m.prism(band, ptop, z - 0.05, roof=LIME, wall=STONE)
    hp = HALL.intersection(inner)
    m.prism_profile(hp.intersection(box(-99, -13.72, 99, -0.72)), "v", HALL_PROF, ZB, roof=MEMB)      # flat well: membrane
    m.prism_profile(hp.difference(box(-99, -13.72, 99, -0.72)), "v", HALL_PROF, ZB, roof=SLATE)       # the slate slopes
    m.prism(box(-19.5, -14.0, 13.8, -13.4), 18.55, 13.8, roof=LIME, wall=STONE)        # crest copings
    m.prism(box(-19.5, -1.0, 13.8, -0.45), 17.55, 13.8, roof=LIME, wall=STONE)
    for p, top, base in UNITS:
        m.prism(p, top, base - 0.05, roof=(214, 216, 214), wall=(196, 198, 196))
    for w in WALLS:
        w.build(m)
        w.block(m, 0, w.L, ZB, w.gz + 0.8, 0.10, col=K.PLINTH_C)
        if w.kind != "curved":
            for zb in (w.gz + 3.6, w.gz + 7.0, w.gz + 10.4):
                if zb + 0.2 < w.top - 0.5:
                    w.block(m, 0, w.L, zb, zb + 0.2, 0.07)


if __name__ == "__main__":
    print("walls", len(WALLS), "openings", sum(len(w.holes) for w in WALLS), "tower front", TOWER_FRONT is not None,
          "units", len(UNITS), "dormers", len(K.DORMERS), "chimneys", len(K.CHIMNEYS))
    st = M.write(OUT, "davidson", build, base=M.G + GSTREET, check_region=ALL)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m",
                              "points_off_by_over_1m_pct", "height_max_m_above_base")})
