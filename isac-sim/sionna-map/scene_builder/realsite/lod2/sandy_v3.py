#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""sandy_v3.py - Sandy Hall: v2's measured geometry (sandy_v2.py, unchanged) plus the finish read
from the user's street photograph of the south front, scaled against the measured wall height:

  windows       triple-light groups 2.1 m wide with limestone surrounds and two mullions, on a
                ~3.8 m bay; rows 2.0-4.5, 6.2-8.5, 10.0-12.1 m and small basement lights 0.45-1.2 m.
                The other faces have no photograph: they repeat the front's bay and rows.
  tower         arched entrance (limestone surround) on the terrace, a corbelled oriel 2.2 m wide and
                0.6 m deep at 6.6-9.2 m, a single narrow light at 10.2-11.9 m
  terrace       the measured 1.2 m terrace in front of the tower (u -7..-1.5), steps down at its
                east end (the LiDAR's 1.0/0.6 m returns there)

    sandy_v3.py <out_dir>
"""
import math
import sys
import numpy as np
from shapely.geometry import box
sys.path.insert(0, "/home/master/realsite/lod2")
import sandy_v2 as S2
from lod2lib import STONE, LIME, ROOF

GLASS_C, DOOR_C = (44, 52, 62), (58, 44, 34)
ROWS = [(2.0, 4.5), (6.2, 8.5), (10.0, 12.1)]
BASEMENT = (0.45, 1.2)
GW, BAY = 2.1, 3.8
TOWER_U = (-5.0, -0.25)


def panel(m, a, b, z0, z1, col, n, off):
    """quad on a wall face: a, b are 2D points on the wall line, n its outward unit normal"""
    pa = (a[0] + n[0] * off, a[1] + n[1] * off); pb = (b[0] + n[0] * off, b[1] + n[1] * off)
    m.quad((*pa, z0), (*pb, z0), (*pb, z1), (*pa, z1), col, out=(n[0], n[1], 0.0))


def window(m, p, t, n, c, width, z0, z1, mullions=2):
    """window group centred at distance c along a wall from p in direction t"""
    at = lambda s: (p[0] + t[0] * s, p[1] + t[1] * s)
    panel(m, at(c - width / 2 - 0.15), at(c + width / 2 + 0.15), z0 - 0.15, z1 + 0.15, LIME, n, 0.06)
    panel(m, at(c - width / 2), at(c + width / 2), z0, z1, GLASS_C, n, 0.10)
    for k in range(1, mullions + 1):
        s = c - width / 2 + width * k / (mullions + 1)
        panel(m, at(s - 0.05), at(s + 0.05), z0, z1, LIME, n, 0.14)


def facade_windows(m):
    ring = list(S2.BODY.exterior.coords)[:-1]
    if not S2.BODY.exterior.is_ccw:
        ring = ring[::-1]
    for a, b in zip(ring, ring[1:] + ring[:1]):
        du, dv = b[0] - a[0], b[1] - a[1]; L = math.hypot(du, dv)
        t = (du / L, dv / L); n = (dv / L, -du / L)
        # stretches of this wall free of the tower
        spans = [(0.0, L)]
        if abs(a[1] - b[1]) < 1e-6 and abs(a[1] - (-5.2)) < 1e-6:
            s_t = sorted(((TOWER_U[0] - 0.3 - a[0]) / t[0], (TOWER_U[1] + 0.3 - a[0]) / t[0]))
            spans = [(0.0, max(0.0, s_t[0])), (min(L, s_t[1]), L)]
        for s0, s1 in spans:
            span = s1 - s0
            if span < 1.6:
                continue
            k = max(1, int(round((span - 1.0) / BAY)))
            w = min(GW, span - 0.6)
            for i in range(k):
                c = s0 + span * (i + 0.5) / k
                mid = (a[0] + t[0] * c, a[1] + t[1] * c)
                behind_wing = mid[0] > 11.0 and -1.9 < mid[1] < 6.8          # the low east wing
                for z0, z1 in ROWS:
                    if behind_wing and z0 < 6.6:
                        continue
                    window(m, a, t, n, c, w, z0, z1)
                if not behind_wing:
                    window(m, a, t, n, c, min(1.2, w), *BASEMENT, mullions=1)


def tower_front(m):
    v = -5.9; n = (0.0, -1.0); a = (TOWER_U[1], v); t = (-1.0, 0.0)          # walk west along the face
    cu = (TOWER_U[0] + TOWER_U[1]) / 2
    s = lambda u: TOWER_U[1] - u
    # entrance: limestone surround, dark door with a pointed head
    panel(m, (cu - 1.25, v), (cu + 1.25, v), 1.2, 4.9, LIME, n, 0.03) if False else None
    at = lambda u: (u, v)
    for (u0, u1, z0, z1, col, off) in ((cu - 1.25, cu + 1.25, 1.2, 4.9, LIME, 0.03), (cu - 0.8, cu + 0.8, 1.2, 4.3, DOOR_C, 0.05)):
        m.quad((u1, v - off, z0), (u0, v - off, z0), (u0, v - off, z1), (u1, v - off, z1), col, out=(0, -1, 0))
    m.tri((cu + 0.8, v - 0.05, 4.3), (cu - 0.8, v - 0.05, 4.3), (cu, v - 0.05, 4.6), DOOR_C, out=(0, -1, 0))
    # corbelled oriel
    m.prism(box(cu - 0.8, v - 0.35, cu + 0.8, v + 0.01), 6.6, 5.9, roof=LIME, wall=LIME)
    m.prism(box(cu - 1.1, v - 0.6, cu + 1.1, v + 0.01), 9.2, 6.6, roof=LIME, wall=LIME)
    window(m, (cu + 1.1, v - 0.6), (-1.0, 0.0), (0.0, -1.0), 1.1, 1.8, 6.9, 8.7)
    for su in (-1, 1):
        m.quad((cu + su * 1.1 + su * 0.05, v - 0.5, 6.9), (cu + su * 1.1 + su * 0.05, v - 0.1, 6.9),
               (cu + su * 1.1 + su * 0.05, v - 0.1, 8.7), (cu + su * 1.1 + su * 0.05, v - 0.5, 8.7), GLASS_C, out=(su, 0, 0))
    # top light
    window(m, (cu + 0.35, v), (-1.0, 0.0), (0.0, -1.0), 0.35, 0.7, 10.2, 11.9, mullions=0)


def terrace(m):
    m.prism(box(-7.0, -8.3, -1.5, -5.9), 1.2, -0.6, roof=STONE, wall=STONE)
    for i, z in enumerate((1.0, 0.8, 0.6)):
        m.prism(box(-1.5 + 0.4 * i, -8.3, -1.1 + 0.4 * i, -6.4), z, -0.6, roof=LIME, wall=LIME)


def build(m):
    S2.build(m)
    facade_windows(m)
    tower_front(m)
    terrace(m)


if __name__ == "__main__":
    st = S2.M.write(sys.argv[1], "sandy", build, check_region=S2.unary_union([S2.BODY, S2.CON]))
    print({k_: st[k_] for k_ in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m",
                                 "points_off_by_over_1m_pct", "height_max_m_above_base")})
