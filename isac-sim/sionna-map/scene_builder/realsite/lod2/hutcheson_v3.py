#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""hutcheson_v3.py - Hutcheson Hall: v2's measured blocks (hutcheson_v2.py, unchanged) with the front,
entrance and south-east tower redone after the user's street photographs (Nov 2024):

  front bays    9 bays of 4.4 m centred on the entrance (u -6.0), separated by stone piers 1.3 m wide
                standing 0.3 m proud from the plinth to the string course; each bay: ground-floor window
                2.0-4.4 m, second-floor window 5.4-7.6 m, a limestone spandrel, third-floor window
                8.8-11.2 m under a segmental (round) head to 11.8 m; paired top-floor windows 12.9-14.2 m
  bands         plinth 0.12 m proud up to 1.2 m; string course 12.4 m; cornice 14.6-14.9 m
  entrance      door 1.8 x 2.6 m in a limestone frame at 1.25 m; upper flight (4 steps) to it, landing
                0.6 m, lower flight (4 steps) to the pavement (-0.25); the low walls either side (tops
                0.95 m measured) run out from the landing and sweep round to square stone piers
  SE tower      plain parapet (18.50 measured) with corner piers 0.4 m higher, stepped buttresses at its
                two front corners, tall paired lancets on its front
Sizes are read from the photographs against the measured parapet heights; positions of the
entrance and its walls are the LiDAR's.

    hutcheson_v3.py <out_dir>
"""
import math
import sys

import numpy as np
from shapely.geometry import box, Point, Polygon

sys.path.insert(0, "/home/master/realsite/lod2")
import hutcheson_v2 as H
from lod2lib import LIME, STONE, ROOF, UNIT

PLINTH_C = (150, 148, 142)
SV, EU, BAY = H.SOUTH_V, H.ENTRANCE_U, H.BAY
N = (0.0, -1.0)
at = lambda s, v=SV: (s, v)


def panel(m, a, b, z0, z1, col, off, n=N):
    H.panel(m, a, b, z0, z1, col, n, off)


def seg_arch(m, c, w, z0, rise, col, off, v=SV):
    """segmental head: a fan of triangles over [c-w/2, c+w/2] from z0 up to z0+rise"""
    k = 10
    R = (w * w / 4 + rise * rise) / (2 * rise); zc = z0 + rise - R
    pts = []
    for i in range(k + 1):
        x = c - w / 2 + w * i / k
        pts.append((x, zc + math.sqrt(max(R * R - (x - c) ** 2, 0))))
    for (x0, z0_), (x1, z1_) in zip(pts[:-1], pts[1:]):
        m.quad((x0, v - off, z0), (x1, v - off, z0), (x1, v - off, z1_), (x0, v - off, z0_), col, out=(0, -1, 0))


def glass(m, c, w, z0, z1, lights=3, off=0.10, v=SV):
    panel(m, at(c - w / 2, v), at(c + w / 2, v), z0, z1, H.GLASS_C, off)
    for k in range(1, lights):
        s = c - w / 2 + w * k / lights
        panel(m, at(s - 0.05, v), at(s + 0.05, v), z0, z1, LIME, off + 0.04)


def front(m):
    # plinth and bands along the whole front (main + west block)
    u0, u1 = -32.38, 11.58
    m.prism(box(u0, SV - 0.12, u1, SV), 1.2, H.ZB, roof=PLINTH_C, wall=PLINTH_C)
    for z0, z1, d in ((12.4, 12.65, 0.10), (14.6, 14.9, 0.14)):
        m.prism(box(u0, SV - d, u1, SV), z1, z0, roof=LIME, wall=LIME)
    for k in range(-5, 4):
        c = EU + BAY * k
        if c < -31.3 or c > 10.6:
            continue
        w = 2.4
        # recessed-looking bay: dark-framed glass, limestone spandrel, round head
        glass(m, c, w, 5.4, 7.6, lights=3)
        panel(m, at(c - w / 2), at(c + w / 2), 7.6, 8.8, LIME, 0.08)
        glass(m, c, w, 8.8, 11.2, lights=3)
        seg_arch(m, c, w, 11.2, 0.6, H.GLASS_C, 0.10)
        panel(m, at(c - w / 2 - 0.15), at(c + w / 2 + 0.15), 5.25, 5.4, LIME, 0.08)        # sill
        for d in (-0.65, 0.65):
            glass(m, c + d, 0.8, 12.9, 14.2, lights=2)
        if k != 0:
            glass(m, c, 2.0, 2.0, 4.4, lights=4)
            panel(m, at(c - 1.15), at(c + 1.15), 1.85, 2.0, LIME, 0.08)
    # piers between the bays
    for k in range(-5, 5):
        e = EU + BAY * (k - 0.5)
        if e < -32.0 or e > 11.2:
            continue
        m.prism(box(e - 0.65, SV - 0.30, e + 0.65, SV), 12.4, 1.2, roof=LIME, wall=STONE)
        m.prism(box(e - 0.75, SV - 0.40, e + 0.75, SV), 12.4, 11.9, roof=LIME, wall=LIME)   # corbel cap


def entrance(m):
    c = EU
    # door in a limestone frame
    m.prism(box(c - 1.5, SV - 0.18, c + 1.5, SV), 4.4, 1.25, roof=LIME, wall=LIME)
    panel(m, at(c - 0.9), at(c + 0.9), 1.25, 3.85, H.DOOR_C, 0.20)
    # upper flight to the door, landing, lower flight to the pavement
    for i in range(4):
        z = 1.25 - (i + 1) * 0.16
        m.prism(box(c - 1.4, SV - 0.18 - 0.32 * (i + 1), c + 1.4, SV - 0.18), z + 0.16, -0.6, roof=LIME, wall=LIME)
    land_v = SV - 0.18 - 1.28
    m.prism(box(c - 2.3, land_v - 0.8, c + 2.3, land_v), 0.6, -0.6, roof=LIME, wall=LIME)
    for i in range(4):
        z = 0.6 - (i + 1) * 0.21
        v1 = land_v - 0.8 - 0.32 * i
        m.prism(box(c - 2.3, v1 - 0.32, c + 2.3, v1), max(z, -0.15), -0.6, roof=LIME, wall=LIME)
    # low walls (tops 0.95 measured at u -9..-8.3 and -3.7..-3.0) sweeping out to square piers
    v_end = land_v - 0.8 - 1.28
    for s in (-1, 1):
        x_in = c + s * 2.65
        m.prism(box(min(x_in, x_in + s * 0.35), v_end, max(x_in, x_in + s * 0.35), SV - 0.12), 0.95, -0.6, roof=LIME, wall=STONE)
        cc = x_in + s * 2.55
        ring = Point(cc, v_end).buffer(2.55, 32).difference(Point(cc, v_end).buffer(2.2, 32))
        quarter = ring.intersection(box(min(x_in, cc), v_end - 2.7, max(x_in, cc), v_end))
        m.prism(quarter, 0.95, -0.6, roof=LIME, wall=STONE)
        px = cc
        m.prism(box(px - 0.4, v_end - 2.78, px + 0.4, v_end - 1.98), 1.25, -0.6, roof=LIME, wall=STONE)


def se_tower(m):
    se = H.SE
    band = se.difference(se.buffer(-H.T, join_style="mitre"))
    m.prism(band, 18.50, 15.6, roof=LIME, wall=STONE)
    x0, y0, x1, y1 = se.bounds
    for cx, cy in ((x0, y0), (x1, y0), (x0, y1), (x1, y1)):
        m.prism(box(cx - 0.6, cy - 0.6, cx + 0.6, cy + 0.6).intersection(se), 18.90, 15.6, roof=LIME, wall=STONE)
    # stepped buttresses at the two front corners
    for cx, s in ((x0, 1), (x1, -1)):
        u_a, u_b = sorted((cx, cx + s * 0.9))
        m.prism(box(u_a, y0 - 0.8, u_b, y0), 6.0, H.ZB, roof=LIME, wall=STONE)
        m.prism(box(u_a, y0 - 0.5, u_b, y0), 12.0, 6.0, roof=LIME, wall=STONE)
    # tall paired lancets on the front
    c = (x0 + x1) / 2
    for d in (-0.55, 0.55):
        panel(m, at(c + d - 0.3, y0), at(c + d + 0.3, y0), 4.5, 13.0, H.GLASS_C, 0.10)
        m.tri((c + d - 0.3, y0 - 0.10, 13.0), (c + d + 0.3, y0 - 0.10, 13.0), (c + d, y0 - 0.10, 13.6), H.GLASS_C, out=(0, -1, 0))


def build(m):
    for p, z in H.BLOCKS:
        m.prism(p, z, H.ZB, roof=ROOF, wall=STONE)
    m.prism(H.STEPW, 17.40, H.ZB, roof=LIME, wall=STONE)
    m.prism(H.W.intersection(H.EDGE), 16.50, 16.0, roof=LIME, wall=STONE)
    m.prism(box(-32.38, -9.2, -31.9, -4.9).intersection(H.EDGE), 16.96, 16.0, roof=LIME, wall=STONE)
    m.prism(H.NW.intersection(H.EDGE), 16.10, 15.45, roof=LIME, wall=STONE)
    me = H.MAIN.intersection(H.EDGE); south = box(-99, -13.5, 99, -13.0)
    m.prism(me.difference(south).difference(box(21.0, -5.1, 22.0, -3.0)).difference(box(21.0, 19.0, 22.0, 22.0)),
            16.09, 15.45, roof=LIME, wall=STONE)
    for u0, u1, z in ((-16.75, 5.6, 16.49), (5.6, 9.6, 16.75), (9.6, 11.6, 17.54)):
        m.prism(me.intersection(south).intersection(box(u0, -99, u1, 99)), z, 15.45, roof=LIME, wall=STONE)
    m.prism(me.intersection(box(21.0, -5.1, 22.0, -3.0)), 17.77, 15.45, roof=LIME, wall=STONE)
    m.prism(me.intersection(box(21.0, 19.0, 22.0, 22.0)), 17.42, 15.45, roof=LIME, wall=STONE)
    m.prism(H.LOW.intersection(H.EDGE), 12.73, 12.2, roof=LIME, wall=STONE)
    se_tower(m)
    for p, top, z in H.UNITS:
        m.prism(p, top, z - 0.05, roof=UNIT, wall=UNIT)
    front(m)
    entrance(m)
    H.other_faces(m)


if __name__ == "__main__":
    st = H.M.write(sys.argv[1], "hutcheson", build, check_region=H.OUTL)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m",
                              "points_off_by_over_1m_pct", "height_max_m_above_base")})
