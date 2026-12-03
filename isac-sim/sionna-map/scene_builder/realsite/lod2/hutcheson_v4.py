#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""hutcheson_v4.py - Hutcheson Hall with real window openings.

The measured massing, roof levels, parapets, tower, units and entrance stair are v3's
(hutcheson_v2.py / hutcheson_v3.py, unchanged). What changes is the walls: v3 stuck flat window panels
on the wall face. v4 builds every outer wall as a 0.3 m stone skin on the measured wall line with the
openings cut through it: glass set 0.25 m back, reveals on all sides, mullions as bars in the opening,
stone sills projecting from the wall. On the front each bay is one recess (round head, glass, limestone
spandrel, glass) between stone piers; the door sits in a projecting limestone frame. Layout and sizes
of the openings are read from the user's street photographs against the measured heights.

    hutcheson_v4.py <out_dir>
"""
import math
import sys

import numpy as np
import mapbox_earcut as earcut
from shapely.geometry import box, LineString, Polygon

sys.path.insert(0, "/home/master/realsite/lod2")
import hutcheson_v2 as H
import hutcheson_v3 as H3
from lod2lib import LIME, STONE, ROOF, UNIT

SKIN, RECESS = 0.30, 0.25
GLASS_C, DOOR_C, REVEAL_C = (40, 47, 56), (58, 44, 34), (170, 168, 162)
OUTL_IN = H.OUTL.buffer(-SKIN, join_style="mitre")


def arc_pts(s0, s1, z, rise, k=8):
    """a segmental head from s1 back to s0 (the ring runs s0 -> s1 -> head -> s0)"""
    if rise <= 0:
        return [(s1, z), (s0, z)]
    w = s1 - s0; c = (s0 + s1) / 2
    R = (w * w / 4 + rise * rise) / (2 * rise); zc = z + rise - R
    return [(s1 - w * i / k, zc + math.sqrt(max(R * R - (s1 - w * i / k - c) ** 2, 0.0))) for i in range(k + 1)]


def pointed_pts(s0, s1, z, rise):
    return [(s1, z), ((s0 + s1) / 2, z + rise), (s0, z)]


class Wall:
    """one straight outer wall: a -> b on the measured line, outward normal n"""
    def __init__(self, a, b, zlo, zhi):
        self.a = np.array(a, float); d = np.array(b, float) - self.a
        self.L = float(np.hypot(*d)); self.t = d / self.L; self.n = np.array([self.t[1], -self.t[0]])
        self.zlo, self.zhi = zlo, zhi
        self.holes = []          # (ring [(s, z)...] counter-clockwise, recess depth, glass colour)
        self.extras = []         # callables(m, wall)

    def P(self, s, z, d=0.0):
        p = self.a + self.t * s - self.n * d
        return (float(p[0]), float(p[1]), float(z))

    def opening(self, s0, s1, z0, z1, head=0.0, pointed=False, depth=RECESS, col=GLASS_C):
        if s0 < 0.3 or s1 > self.L - 0.3 or z0 < self.zlo + 0.2 or z1 + head > self.zhi - 0.2:
            return False
        top = pointed_pts(s0, s1, z1, head) if pointed else arc_pts(s0, s1, z1, head)
        ring = [(s0, z0), (s1, z0)] + top
        self.holes.append((ring, depth, col))
        return True

    def build(self, m):
        n3 = (float(self.n[0]), float(self.n[1]), 0.0)
        zl = max(self.zlo, m.zclip)
        outer = [(0.0, zl), (self.L, zl), (self.L, self.zhi), (0.0, self.zhi)]
        rings = [outer] + [h[0][::-1] for h in self.holes]
        verts = np.array([p for r in rings for p in r], float)
        ends = np.cumsum([len(r) for r in rings]).astype(np.uint32)
        for i, j, k in earcut.triangulate_float64(verts, ends).reshape(-1, 3):
            m.tri(self.P(*verts[i]), self.P(*verts[j]), self.P(*verts[k]), STONE, out=n3)
        # top of the skin (under the parapet)
        m.quad(self.P(0, self.zhi), self.P(self.L, self.zhi), self.P(self.L, self.zhi, SKIN), self.P(0, self.zhi, SKIN),
               STONE, out=(0, 0, 1))
        for ring, depth, col in self.holes:
            k = len(ring)
            for q in range(k):
                (s0, z0), (s1, z1) = ring[q], ring[(q + 1) % k]
                # reveal faces look into the opening: for a CCW ring that is the left of each edge
                ds, dz = s1 - s0, z1 - z0; ln = math.hypot(ds, dz) or 1
                ns, nz = -dz / ln, ds / ln
                out = (float(self.t[0] * ns), float(self.t[1] * ns), float(nz))
                m.quad(self.P(s0, z0), self.P(s1, z1), self.P(s1, z1, depth), self.P(s0, z0, depth), REVEAL_C, out=out)
            arr = np.array(ring, float)
            for i, j, kk in earcut.triangulate_float64(arr, np.array([len(arr)], np.uint32)).reshape(-1, 3):
                m.tri(self.P(*arr[i], depth), self.P(*arr[j], depth), self.P(*arr[kk], depth), col, out=n3)
        for f in self.extras:
            f(m, self)

    # details placed in front of the glass / wall ------------------------------------------------
    def bar(self, m, s, z0, z1, w=0.1, d=RECESS - 0.08, col=LIME):
        n3 = (float(self.n[0]), float(self.n[1]), 0.0)
        m.quad(self.P(s - w / 2, z0, d), self.P(s + w / 2, z0, d), self.P(s + w / 2, z1, d), self.P(s - w / 2, z1, d), col, out=n3)

    def hbar(self, m, s0, s1, z, w=0.1, d=RECESS - 0.08, col=LIME):
        n3 = (float(self.n[0]), float(self.n[1]), 0.0)
        m.quad(self.P(s0, z - w / 2, d), self.P(s1, z - w / 2, d), self.P(s1, z + w / 2, d), self.P(s0, z + w / 2, d), col, out=n3)

    def block(self, m, s0, s1, z0, z1, proud, col=LIME, wall=None):
        """a box standing proud of the wall face (sill, frame, pier, band)"""
        a, b = self.a + self.t * s0, self.a + self.t * s1
        n = self.n * proud
        poly = Polygon([tuple(a), tuple(b), tuple(b + n), tuple(a + n)])
        m.prism(poly, z1, z0, roof=col, wall=wall or col)


def window(w, m_list, c, width, z0, z1, lights=2, head=0.0, pointed=False, sill=True):
    s0, s1 = c - width / 2, c + width / 2
    if not w.opening(s0, s1, z0, z1, head, pointed):
        return

    def det(m, wall, s0=s0, s1=s1, z0=z0, z1=z1, lights=lights, head=head):
        for k in range(1, lights):
            wall.bar(m, s0 + (s1 - s0) * k / lights, z0, z1 + head * 0.7)
        if sill:
            wall.block(m, s0 - 0.08, s1 + 0.08, z0 - 0.14, z0, 0.10)
    w.extras.append(det)


def bay(w, c, width=2.4):
    """the front's two-storey bay: one recess, round head, glass - limestone spandrel - glass"""
    s0, s1 = c - width / 2, c + width / 2
    if not w.opening(s0, s1, 5.4, 11.2, 0.6):
        return

    def det(m, wall):
        n3 = (float(wall.n[0]), float(wall.n[1]), 0.0)
        d = RECESS - 0.02
        m.quad(wall.P(s0, 7.6, d), wall.P(s1, 7.6, d), wall.P(s1, 8.8, d), wall.P(s0, 8.8, d), LIME, out=n3)
        for k in (1, 2):
            wall.bar(m, s0 + width * k / 3, 5.4, 11.6)
        wall.hbar(m, s0, s1, 10.3)
        wall.block(m, s0 - 0.1, s1 + 0.1, 5.24, 5.4, 0.12)
    w.extras.append(det)


def door(w, c):
    s0, s1 = c - 0.9, c + 0.9
    w.opening(s0, s1, 1.25, 3.85, 0.0, depth=0.45, col=DOOR_C)

    def det(m, wall):
        for a, b in ((c - 1.5, c - 0.9), (c + 0.9, c + 1.5)):
            wall.block(m, a, b, 1.25, 4.4, 0.18)
        wall.block(m, c - 0.9, c + 0.9, 3.85, 4.4, 0.18)
        wall.bar(m, c, 1.25, 3.85, w=0.06, d=0.40, col=(40, 30, 24))
    w.extras.append(det)


# ---------------------------------------------------------------- walls ---
def walls():
    out = []
    ring = list(H.OUTL.exterior.coords)[:-1]
    if not H.OUTL.exterior.is_ccw:
        ring = ring[::-1]
    for a, b in zip(ring, ring[1:] + ring[:1]):
        seg = LineString([a, b])
        for p, z in H.BLOCKS + [(H.STEPW, 17.40)]:
            piece = seg.intersection(p.buffer(0.02))
            for g in getattr(piece, "geoms", [piece]):
                if g.geom_type != "LineString" or g.length < 0.5:
                    continue
                c = list(g.coords)
                # keep the ring's direction
                if np.dot(np.subtract(c[-1], c[0]), np.subtract(b, a)) < 0:
                    c = c[::-1]
                out.append(Wall(c[0], c[-1], H.ZB, z))
    return out


FRONT_V, SE_V = H.SOUTH_V, -15.82
ROWS = [(4.2, 5.8), (7.8, 9.4), (11.4, 13.0)]


def dress(ws):
    for w in ws:
        on_front = abs(w.n[1] + 1) < 1e-3 and abs(w.a[1] - FRONT_V) < 0.05
        on_se = abs(w.n[1] + 1) < 1e-3 and abs(w.a[1] - SE_V) < 0.05
        if on_front:
            for k in range(-5, 4):
                cu = H.ENTRANCE_U + H.BAY * k
                s = (cu - w.a[0]) / w.t[0]
                if not (1.6 < s < w.L - 1.6):
                    continue
                bay(w, s)
                for dd in (-0.65, 0.65):
                    window(w, None, s + dd, 0.8, 12.9, 14.2, lights=2)
                if k == 0:
                    door(w, s)
                else:
                    window(w, None, s, 2.0, 2.0, 4.4, lights=4)
        elif on_se:
            c = w.L / 2
            for dd in (-0.55, 0.55):
                window(w, None, c + dd, 0.6, 4.5, 13.0, lights=1, head=0.6, pointed=True)
        else:
            k = int((w.L - 1.6) // 2.8)
            for i in range(max(k, 0)):
                c = w.L * (i + 0.5) / k
                for z0, z1 in ROWS:
                    window(w, None, c, 1.2, z0, z1, lights=2)


WALLS = walls()
dress(WALLS)


def build(m):
    for p, z in H.BLOCKS:
        m.prism(p.intersection(OUTL_IN), z, H.ZB, roof=ROOF, wall=STONE)
    m.prism(H.STEPW.intersection(OUTL_IN), 17.40, H.ZB, roof=LIME, wall=STONE)
    for w in WALLS:
        w.build(m)
    # parapets (measured), tower, units, as v3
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
    se = H.SE; band = se.difference(se.buffer(-H.T, join_style="mitre"))
    m.prism(band, 18.50, 15.6, roof=LIME, wall=STONE)
    x0, y0, x1, y1 = se.bounds
    for cx, cy in ((x0, y0), (x1, y0), (x0, y1), (x1, y1)):
        m.prism(box(cx - 0.6, cy - 0.6, cx + 0.6, cy + 0.6).intersection(se), 18.90, 15.6, roof=LIME, wall=STONE)
    for cx, s in ((x0, 1), (x1, -1)):
        u_a, u_b = sorted((cx, cx + s * 0.9))
        m.prism(box(u_a, y0 - 0.8, u_b, y0), 6.0, H.ZB, roof=LIME, wall=STONE)
        m.prism(box(u_a, y0 - 0.5, u_b, y0), 12.0, 6.0, roof=LIME, wall=STONE)
    for p, top, z in H.UNITS:
        m.prism(p, top, z - 0.05, roof=UNIT, wall=UNIT)
    # front: plinth, string course, cornice, piers between the bays
    SV = H.SOUTH_V; u0, u1 = -32.38, 11.58
    m.prism(box(u0, SV - 0.12, u1, SV), 1.2, H.ZB, roof=H3.PLINTH_C, wall=H3.PLINTH_C)
    for z0, z1, d in ((12.4, 12.65, 0.10), (14.6, 14.9, 0.14)):
        m.prism(box(u0, SV - d, u1, SV), z1, z0, roof=LIME, wall=LIME)
    for k in range(-5, 5):
        e = H.ENTRANCE_U + H.BAY * (k - 0.5)
        if e < -32.0 or e > 11.2:
            continue
        m.prism(box(e - 0.55, SV - 0.20, e + 0.55, SV), 12.4, 1.2, roof=LIME, wall=STONE)
        m.prism(box(e - 0.65, SV - 0.28, e + 0.65, SV), 12.4, 12.0, roof=LIME, wall=LIME)
    stair(m)


def stair(m):
    """v3's stair, landing and low walls (without v3's flat door panel)"""
    c, SV = H.ENTRANCE_U, H.SOUTH_V
    for i in range(4):
        z = 1.25 - (i + 1) * 0.16
        m.prism(box(c - 1.4, SV - 0.18 - 0.32 * (i + 1), c + 1.4, SV - 0.18), z + 0.16, -0.6, roof=LIME, wall=LIME)
    land_v = SV - 0.18 - 1.28
    m.prism(box(c - 2.3, land_v - 0.8, c + 2.3, land_v), 0.6, -0.6, roof=LIME, wall=LIME)
    for i in range(4):
        z = 0.6 - (i + 1) * 0.21; v1 = land_v - 0.8 - 0.32 * i
        m.prism(box(c - 2.3, v1 - 0.32, c + 2.3, v1), max(z, -0.15), -0.6, roof=LIME, wall=LIME)
    from shapely.geometry import Point
    v_end = land_v - 0.8 - 1.28
    for s in (-1, 1):
        x_in = c + s * 2.65
        m.prism(box(min(x_in, x_in + s * 0.35), v_end, max(x_in, x_in + s * 0.35), SV - 0.12), 0.95, -0.6, roof=LIME, wall=STONE)
        cc = x_in + s * 2.55
        ring = Point(cc, v_end).buffer(2.55, 32).difference(Point(cc, v_end).buffer(2.2, 32))
        m.prism(ring.intersection(box(min(x_in, cc), v_end - 2.7, max(x_in, cc), v_end)), 0.95, -0.6, roof=LIME, wall=STONE)
        m.prism(box(cc - 0.4, v_end - 2.78, cc + 0.4, v_end - 1.98), 1.25, -0.6, roof=LIME, wall=STONE)


if __name__ == "__main__":
    st = H.M.write(sys.argv[1], "hutcheson", build, check_region=H.OUTL)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m",
                              "points_off_by_over_1m_pct", "height_max_m_above_base")})
    print("walls", len(WALLS), "openings", sum(len(w.holes) for w in WALLS))
