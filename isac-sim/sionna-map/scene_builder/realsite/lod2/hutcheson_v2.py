#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""hutcheson_v2.py - Hutcheson Hall (VT 0103, OSM way 55760103, 1940): clean measured blocks + finish.

v1 drew each roof level as a segmented LiDAR region (ragged edges) and the parapets in 2 m chunks.
v2 uses the same measurements on clean blocks cut from the surveyed outline (LiDAR puts every wall
within 0.5 m of it). Heights in metres above 625.47 m NAVD88 (hutch_meas.py, hutcheson_v1.py):

  west block        u -32.38..-16.75 (roof step measured at u -16.75), roof 16.05, parapet 16.50,
                    raised to 16.96 on the west face v -9.2..-4.9
  main + NE wing    roof 15.54; south parapet 16.49 (16.75 at u 5.6..9.6, 17.54 at u 9.6..11.6),
                    elsewhere 16.09; east face 17.77 at v -5..-3 and 17.42 at v 19..22
  north-west wing   roof 15.50, parapet 16.10
  south-east block  roof 15.63 sunk inside walls to 18.50 (returns 18.44-18.54), crenellated as the
                    user's photographs show
  north-east end    step wall v 22.0..22.45 to 17.40; low roof 12.25, parapet 12.73
  roof units        hard returns > 0.45 m above their roof: one box each at its own extent and height
  entrance          steps between two low walls (tops 0.95) centred at u -6.0 on the south front
Finish from the user's photographs (not measurable in the scan): south front in 9 bays of 4.4 m
centred on the entrance - tall pointed two-storey windows (6.2-11.8 m) with mullions and a transom,
ground-floor and basement windows below, paired small top-floor windows, a string course at 12.4 m;
one tall pointed window on the south-east block; plain windows in four rows on the other faces.

    hutcheson_v2.py <out_dir>
"""
import math
import sys

import numpy as np
from scipy.cluster.hierarchy import fcluster, linkage
from shapely.geometry import box, LineString, Polygon
from shapely.ops import unary_union
import shapely

sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model, ROOF, LIME, UNIT, STONE

M = Model("/home/master/realsite/lod2/work/hutcheson_hall")
OUT = sys.argv[1]
ZB = -2.0
T = 0.45
GLASS_C, DOOR_C = (44, 52, 62), (58, 44, 34)

OUTL = Polygon([(11.7, 28.97), (21.82, 28.97), (21.84, -5.03), (23.14, -5.03), (23.14, -15.82), (11.59, -15.82),
                (11.58, -13.5), (-32.37, -13.49), (-32.38, -0.56), (-29.97, -0.56), (-29.98, 9.03), (-18.82, 9.02),
                (-18.81, -0.62), (11.46, -0.61), (11.45, 4.17), (8.67, 4.16), (8.66, 22.18), (11.7, 22.18)])
W = box(-32.38, -13.5, -16.75, -0.56).intersection(OUTL)
NW = box(-29.98, -0.56, -18.81, 9.03).intersection(OUTL)
SE = box(11.59, -15.82, 23.14, -5.03).intersection(OUTL)
LOW = OUTL.intersection(box(-99, 22.45, 99, 99))
STEPW = OUTL.intersection(box(-99, 22.0, 99, 22.45))
MAIN = OUTL.difference(unary_union([W, NW, SE, LOW, STEPW]))
BLOCKS = [(W, 16.05), (NW, 15.50), (MAIN, 15.54), (SE, 15.63), (LOW, 12.25)]
EDGE = OUTL.difference(OUTL.buffer(-T, join_style="mitre"))            # band along the outer walls


def roof_at(u, v):
    for p, z in BLOCKS:
        if p.buffer(0.05).contains(shapely.geometry.Point(u, v)):
            return z
    return 15.54


def units():
    out = []
    for p, z in BLOCKS:
        if p is SE:
            continue
        reg = p.buffer(-0.7, join_style="mitre").difference(EDGE.buffer(0.4))
        k = M.hard & shapely.contains_xy(reg, M.u, M.v) & (M.z > z + 0.45) & (M.z < z + 6)
        if k.sum() < 3:
            continue
        lab = fcluster(linkage(np.c_[M.u[k], M.v[k]], "single"), 0.8, "distance")
        for i in range(1, lab.max() + 1):
            q = lab == i
            if q.sum() < 3:
                continue
            U, V, Z = M.u[k][q], M.v[k][q], M.z[k][q]
            b = box(U.min() - 0.15, V.min() - 0.15, U.max() + 0.15, V.max() + 0.15)
            out.append((b, float(np.median(Z[Z >= np.median(Z)])), z))
    return out


UNITS = units()


def crenellate(m, ring_poly, t, base, top, depth, merlon, crenel):
    ext = list(ring_poly.exterior.coords)
    band = ring_poly.difference(ring_poly.buffer(-t, join_style="mitre"))
    m.prism(band, top - depth, base, roof=LIME, wall=STONE)
    for a, b in zip(ext[:-1], ext[1:]):
        seg = LineString([a, b]); L = seg.length
        n = max(1, int((L + crenel) // (merlon + crenel)))
        pad = (L - (n * merlon + (n - 1) * crenel)) / 2
        for i in range(n):
            s0 = pad + i * (merlon + crenel)
            st = LineString([seg.interpolate(s0), seg.interpolate(s0 + merlon)]).buffer(t, cap_style=2)
            mer = st.intersection(band.buffer(0.001))
            if mer.area > 0.01:
                m.prism(mer, top, top - depth, roof=LIME, wall=STONE)


# ---------------------------------------------------------------- facade finish ---
def panel(m, a, b, z0, z1, col, n, off):
    pa = (a[0] + n[0] * off, a[1] + n[1] * off); pb = (b[0] + n[0] * off, b[1] + n[1] * off)
    m.quad((*pa, z0), (*pb, z0), (*pb, z1), (*pa, z1), col, out=(n[0], n[1], 0.0))


def window(m, at, n, c, w, z0, z1, mullions=2, arch=0.0, transom=None):
    """window at distance c along a wall (at(s) -> point), limestone frame, glass, mullions"""
    for (pad, col, off) in ((0.15, LIME, 0.06), (0.0, GLASS_C, 0.10)):
        a, b = at(c - w / 2 - pad), at(c + w / 2 + pad)
        panel(m, a, b, z0 - pad, z1, col, n, off)
        if arch > 0:
            top = at(c); pa = (a[0] + n[0] * off, a[1] + n[1] * off); pb = (b[0] + n[0] * off, b[1] + n[1] * off)
            m.tri((*pa, z1), (*pb, z1), (top[0] + n[0] * off, top[1] + n[1] * off, z1 + arch + pad), col, out=(n[0], n[1], 0))
        elif pad:
            panel(m, a, b, z1, z1 + pad, col, n, off)
    for k in range(1, mullions + 1):
        s = c - w / 2 + w * k / (mullions + 1)
        panel(m, at(s - 0.05), at(s + 0.05), z0, z1 + arch * 0.6, LIME, n, 0.14)
    if transom:
        panel(m, at(c - w / 2), at(c + w / 2), transom - 0.06, transom + 0.06, LIME, n, 0.14)


SOUTH_V, ENTRANCE_U, BAY = -13.5, -6.0, 4.4


def south_front(m):
    n = (0.0, -1.0); at = lambda s: (s, SOUTH_V)                 # distance along = u itself
    for k in range(-5, 4):
        c = ENTRANCE_U + BAY * k
        if c < -31.3 or c > 10.6:
            continue
        window(m, at, n, c, 1.9, 6.2, 11.2, mullions=2, arch=0.6, transom=8.7)       # two-storey pointed
        for d in (-0.6, 0.6):
            window(m, at, n, c + d, 0.7, 12.9, 14.2, mullions=0)                       # top floor pair
        if k == 0:
            panel(m, at(c - 1.3), at(c + 1.3), 0.6, 4.9, LIME, n, 0.06)               # entrance
            panel(m, at(c - 0.9), at(c + 0.9), 0.6, 4.3, DOOR_C, n, 0.10)
            continue
        window(m, at, n, c, 1.9, 3.4, 5.4, mullions=2)
        window(m, at, n, c, 1.2, 0.4, 1.4, mullions=1)
    panel(m, at(-32.38), at(11.58), 12.4, 12.65, LIME, n, 0.08)                       # string course
    # south-east block: one tall pointed window and a top pair
    v = -15.82; at2 = lambda s: (s, v); c = (11.59 + 23.14) / 2
    window(m, at2, n, c, 1.9, 6.2, 11.2, mullions=2, arch=0.6, transom=8.7)
    for d in (-0.6, 0.6):
        window(m, at2, n, c + d, 0.7, 12.9, 14.2, mullions=0)


ROWS = [(0.8, 2.0), (4.2, 5.8), (7.8, 9.4), (11.4, 13.0)]


def other_faces(m):
    ring = list(OUTL.exterior.coords)[:-1]
    if not OUTL.exterior.is_ccw:
        ring = ring[::-1]
    for a, b in zip(ring, ring[1:] + ring[:1]):
        du, dv = b[0] - a[0], b[1] - a[1]; L = math.hypot(du, dv)
        t = (du / L, dv / L); n = (dv / L, -du / L)
        if abs(dv) < 1e-3 and (abs(a[1] - SOUTH_V) < 0.05 or abs(a[1] + 15.82) < 0.05):
            continue                                            # the south fronts, done above
        k = int((L - 1.6) // 2.8)
        if k < 1:
            continue
        at = lambda s, a=a, t=t: (a[0] + t[0] * s, a[1] + t[1] * s)
        for i in range(k):
            c = L * (i + 0.5) / k
            p = at(c); zr = roof_at(p[0] - n[0] * 0.6, p[1] - n[1] * 0.6)
            for z0, z1 in ROWS:
                if z1 < zr - 1.0:
                    window(m, at, n, c, 1.2, z0, z1, mullions=1)


def entrance(m):
    for u0, u1 in ((-9.0, -8.3), (-3.7, -3.0)):
        m.prism(box(u0, -16.5, u1, -13.5), 0.95, -0.6, roof=LIME, wall=STONE)
    for i, (z, v0) in enumerate(((0.6, -14.3), (0.35, -15.1), (0.1, -15.9))):
        m.prism(box(-8.3, v0, -3.7, -13.5), z, -0.6, roof=LIME, wall=LIME)


# ---------------------------------------------------------------- build ---
def build(m):
    for p, z in BLOCKS:
        m.prism(p, z, ZB, roof=ROOF, wall=STONE)
    m.prism(STEPW, 17.40, ZB, roof=LIME, wall=STONE)
    # parapets on the outer walls, at their measured heights
    m.prism(W.intersection(EDGE), 16.50, 16.0, roof=LIME, wall=STONE)
    m.prism(box(-32.38, -9.2, -31.9, -4.9).intersection(EDGE), 16.96, 16.0, roof=LIME, wall=STONE)
    m.prism(NW.intersection(EDGE), 16.10, 15.45, roof=LIME, wall=STONE)
    me = MAIN.intersection(EDGE)
    south = box(-99, -13.5, 99, -13.0)
    m.prism(me.difference(south).difference(box(21.0, -5.1, 22.0, -3.0)).difference(box(21.0, 19.0, 22.0, 22.0)),
            16.09, 15.45, roof=LIME, wall=STONE)
    for u0, u1, z in ((-16.75, 5.6, 16.49), (5.6, 9.6, 16.75), (9.6, 11.6, 17.54)):
        m.prism(me.intersection(south).intersection(box(u0, -99, u1, 99)), z, 15.45, roof=LIME, wall=STONE)
    m.prism(me.intersection(box(21.0, -5.1, 22.0, -3.0)), 17.77, 15.45, roof=LIME, wall=STONE)
    m.prism(me.intersection(box(21.0, 19.0, 22.0, 22.0)), 17.42, 15.45, roof=LIME, wall=STONE)
    m.prism(LOW.intersection(EDGE), 12.73, 12.2, roof=LIME, wall=STONE)
    crenellate(m, SE, T, 15.6, 18.50, 0.35, 1.2, 0.6)
    for p, top, z in UNITS:
        m.prism(p, top, z - 0.05, roof=UNIT, wall=UNIT)
    south_front(m)
    other_faces(m)
    entrance(m)


if __name__ == "__main__":
    st = M.write(OUT, "hutcheson", build, check_region=OUTL)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m",
                              "points_off_by_over_0.3m_pct", "points_off_by_over_1m_pct", "height_max_m_above_base")})
    print("units", len(UNITS), [(tuple(round(q, 1) for q in p.bounds), round(t, 2)) for p, t, _ in UNITS][:12])
