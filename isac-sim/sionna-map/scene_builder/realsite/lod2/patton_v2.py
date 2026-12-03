#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""patton_v2.py - Patton Hall: v1's measured roofs (patton_v1.py, unchanged) with a clean outline and a
finished facade after the user's photographs (front and back alike).

Outline: the survey's, squared - its two slanted edges are the projecting bays and the back pavilion
drawn diagonally; they are made orthogonal and symmetric to the opposite side (within the LiDAR's
0.5 m agreement); the front pavilion face at v -8.6 (survey -8.2 / -9.0).
Parapets (v1, measured): 15.9 on the ranges, 16.5 on the projecting end bays, 17.4 on the entrance
pavilions; the bays and pavilions crenellated (photographs).
Facade: every wall a stone skin with real openings (gablekit.Wall): three-light windows with a transom
in four storeys and a basement row, limestone bands at 4.9 and 11.3 m, a plinth; stepped buttresses at
the corners of the projecting bays; on each pavilion a corbelled three-sided oriel (5.6-9.4 m) over an
arched doorway with wooden doors and a fanlight, single lights either side, two short steps.

    patton_v2.py <out_dir>
"""
import math
import runpy
import sys

import numpy as np
from shapely.geometry import box, Point, Polygon, LineString

sys.path.insert(0, "/home/master/realsite/lod2")
import gablekit as K
from lod2lib import STONE, ROOF, LIME, UNIT, GLASS

OUT = sys.argv[1]
V1 = runpy.run_path("/home/master/realsite/lod2/patton_v1.py", run_name="v1")
M = V1["M"]
ZB = -2.0
K.M, K.ZB = M, ZB
OUTL = Polygon([(31.3, -10.7), (26.8, -10.7), (26.8, -11.75), (21.0, -11.75), (21.0, -10.4), (16.4, -10.4), (16.4, -7.0),
                (5.6, -7.0), (5.6, -8.6), (-5.6, -8.6), (-5.6, -7.0), (-16.3, -7.0), (-16.3, -10.4), (-21.0, -10.4),
                (-21.0, -11.75), (-26.8, -11.75), (-26.8, -10.7), (-31.4, -10.7), (-31.4, -3.8), (-32.2, -3.8),
                (-32.2, 2.2), (-31.4, 2.2), (-31.4, 9.4), (-27.4, 9.4), (-27.4, 10.65), (-20.7, 10.65), (-20.7, 9.4),
                (-16.3, 9.4), (-16.3, 8.3), (-5.6, 8.3), (-5.6, 9.4), (5.6, 9.4), (5.6, 8.3), (16.4, 8.3), (16.4, 9.4),
                (20.9, 9.4), (20.9, 10.65), (27.1, 10.65), (27.1, 9.4), (31.5, 9.4), (31.5, 2.1), (32.3, 2.1),
                (32.3, -3.4), (31.4, -3.4)])
SKIN = 0.30
INNER = OUTL.buffer(-SKIN, join_style="mitre")
WEST = OUTL.intersection(box(-40, -20, -16.3, 20)); EAST = OUTL.intersection(box(16.45, -20, 40, 20))
CENTRE = OUTL.difference(WEST).difference(EAST)
GZ = 0.0
PAV_TOP, BAY_TOP, RANGE_TOP = 17.4, 16.5, 15.9


def top_of(mid, n):
    u, v = mid
    if abs(u) < 5.7 and abs(v) > 8.0:
        return PAV_TOP, True
    if 20.5 < abs(u) < 27.5 and abs(v) > 10.0 or abs(u) > 31.0:
        return BAY_TOP, True
    return RANGE_TOP, False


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
        top, cren = top_of(((a[0] + b[0]) / 2, (a[1] + b[1]) / 2), n)
        w = K.Wall(a, t, n, [(0, ZB), (L, ZB), (L, top - (0.35 if cren else 0)), (0, top - (0.35 if cren else 0))])
        w.L, w.top, w.cren = L, top, cren
        w.pav = abs((a[0] + b[0]) / 2) < 5.7 and abs((a[1] + b[1]) / 2) > 8.0 and L > 10
        out.append(w)
    return out


WALLS = walls()
ROWS = [(2.3, 4.1), (5.5, 7.3), (8.7, 10.5), (11.9, 13.7)]
GLASS_W = (232, 234, 236)                                        # white sashes read from the photographs


def win3(w, c, width, z0, z1, lights=3):
    if not w.opening(c - width / 2, c + width / 2, z0, z1, depth=0.25):
        return

    def det(m, ww):
        for k in range(1, lights):
            ww.bar(m, c - width / 2 + width * k / lights, z0, z1, w=0.09, col=GLASS_W)
        zt = z0 + (z1 - z0) * 0.68
        n3 = (float(ww.n[0]), float(ww.n[1]), 0.0)
        m.quad(ww.P(c - width / 2, zt - 0.04, 0.17), ww.P(c + width / 2, zt - 0.04, 0.17), ww.P(c + width / 2, zt + 0.04, 0.17),
               ww.P(c - width / 2, zt + 0.04, 0.17), GLASS_W, out=n3)
        ww.block(m, c - width / 2 - 0.12, c + width / 2 + 0.12, z0 - 0.16, z0, 0.10)           # sill
        ww.block(m, c - width / 2 - 0.12, c + width / 2 + 0.12, z1, z1 + 0.18, 0.06)           # head
    w.extras.append(det)


def slab(m, w, s0, s1, d0, d1, z0, z1, col=LIME, wall=None):
    a = w.a + w.t * s0; b = w.a + w.t * s1
    m.prism(Polygon([tuple(a + w.n * d0), tuple(b + w.n * d0), tuple(b + w.n * d1), tuple(a + w.n * d1)]), z1, z0,
            roof=col, wall=wall or col)


DOOR_O, DOOR_FRAME = (204, 112, 48), (150, 80, 36)


def gate(w, c):
    """every Patton doorway (user's photograph): orange double doors, each with a small dark light, under
    a segmental fanlight with a glazing grid, in a moulded limestone arch; a lettered panel with a carved
    shield above; limestone pilasters with a niche either side; the walk runs flush to the threshold"""
    hw, zd, zf = 0.95, GZ + 2.45, GZ + 3.25
    w.opening(c - hw, c + hw, GZ + 0.03, zd, depth=0.45, col=DOOR_O)
    w.opening(c - hw, c + hw, zd + 0.16, zf - 0.35, head=0.35, depth=0.42, col=(60, 72, 80))

    def det(m, ww):
        n3 = (float(ww.n[0]), float(ww.n[1]), 0.0)

        def face(s0, s1, z0, z1, d, col):
            m.quad(ww.P(s0, z0, d), ww.P(s1, z0, d), ww.P(s1, z1, d), ww.P(s0, z1, d), col, out=n3)
        face(c - 0.025, c + 0.025, GZ + 0.03, zd, 0.43, DOOR_FRAME)                          # meeting stile
        for sg in (-1, 1):
            m0 = c + sg * hw / 2
            face(m0 - 0.17, m0 + 0.17, GZ + 1.5, GZ + 1.95, 0.43, (26, 26, 28))              # door lights
            face(c + sg * 0.09 - 0.02, c + sg * 0.09 + 0.02, GZ + 1.0, GZ + 1.25, 0.42, (40, 40, 42))   # pulls
        face(c - hw, c + hw, zd - 0.02, zd + 0.18, -0.02, LIME)                              # transom bar
        for k in range(1, 6):                                                                # fanlight grid
            ww.bar(m, c - hw + 2 * hw * k / 6, zd + 0.08, zf, w=0.04, d=0.38, col=GLASS_W)
        face(c - hw, c + hw, zd + 0.42, zd + 0.46, 0.38, GLASS_W)
        # the arch: moulded limestone, deep reveals
        for s0, s1 in ((c - hw - 0.3, c - hw), (c + hw, c + hw + 0.3)):
            slab(m, ww, s0, s1, 0.0, 0.18, GZ, zf - 0.35)
        segs = 9
        for i in range(segs):
            a0, a1 = math.pi * i / segs, math.pi * (i + 1) / segs
            for r_in, r_out, dd in ((hw, hw + 0.3, 0.18), (hw + 0.3, hw + 0.42, 0.10)):
                p = [(c - r_out * math.cos(a0), zf - 0.35 + 0.35 / hw * r_out * math.sin(a0)), (c - r_out * math.cos(a1), zf - 0.35 + 0.35 / hw * r_out * math.sin(a1)),
                     (c - r_in * math.cos(a1), zf - 0.35 + 0.35 / hw * r_in * math.sin(a1)), (c - r_in * math.cos(a0), zf - 0.35 + 0.35 / hw * r_in * math.sin(a0))]
                m.quad(*[ww.P(s, z, -dd) for s, z in p], LIME, out=n3)
        slab(m, ww, c - 1.55, c + 1.55, 0.0, 0.14, zf + 0.25, zf + 1.05)                    # lettered panel
        slab(m, ww, c - 1.7, c + 1.7, 0.0, 0.2, zf + 1.05, zf + 1.2)
        for sg in (-1, 1):
            s = c + sg * 1.85                                                                # pilasters with a niche
            slab(m, ww, s - 0.3, s + 0.3, 0.0, 0.22, GZ, zf + 1.6)
            face(s - 0.16, s + 0.16, GZ + 0.9, GZ + 2.6, -0.23, (196, 190, 176))
            slab(m, ww, s - 0.36, s + 0.36, 0.0, 0.28, GZ, GZ + 0.45)
        slab(m, ww, c - 1.55, c - 1.0, 0.0, 0.18, zf + 1.2, zf + 1.9)                        # carved shield
        slab(m, ww, c - 1.3, c + 1.3, 0.0, 6.0, ZB, GZ + 0.03, col=(206, 204, 198))         # the walk, flush
        for s0, s1 in ((c - 1.7, c - 1.3), (c + 1.3, c + 1.7)):                              # low curbs along it
            slab(m, ww, s0, s1, 0.6, 6.0, ZB, GZ + 0.18, col=(214, 210, 200))
    w.extras.append(det)


def pavilion(w):
    L, c = w.L, w.L / 2
    gate(w, c)
    for d in (-3.3, 3.3):
        for z0, z1 in ROWS:
            win3(w, c + d, 0.95, z0, z1, lights=2)
        win3(w, c + d, 0.95, 0.5, 1.4, lights=2)
    win3(w, c, 1.2, 11.9, 13.7, lights=2)
    win3(w, c, 1.2, 3.6, 4.6, lights=2) if False else None

    def det(m, ww):
        n3 = (float(ww.n[0]), float(ww.n[1]), 0.0)
        # oriel: three-sided, on a stepped corbel, glazed on all faces, parapet on top
        Q = lambda s, dd: tuple(ww.a + ww.t * s + ww.n * dd)
        z0, z1 = 5.6, 9.4
        plan = Polygon([Q(c - 1.5, -0.02), Q(c + 1.5, -0.02), Q(c + 1.0, 0.9), Q(c - 1.0, 0.9)])
        m.prism(plan, z1, z0, roof=LIME, wall=LIME)
        for i, (hw, dd) in enumerate(((1.3, 0.7), (1.0, 0.45), (0.6, 0.2))):
            zz = z0 - 0.35 * (i + 1)
            m.prism(Polygon([Q(c - hw, -0.02), Q(c + hw, -0.02), Q(c + hw * 0.7, dd), Q(c - hw * 0.7, dd)]), zz + 0.35, zz, roof=LIME, wall=LIME)
        faces = [(Q(c - 1.5, 0), Q(c - 1.0, 0.9)), (Q(c - 1.0, 0.9), Q(c + 1.0, 0.9)), (Q(c + 1.0, 0.9), Q(c + 1.5, 0))]
        for p0, p1 in faces:
            p0, p1 = np.array(p0), np.array(p1); dv = p1 - p0; Lf = np.hypot(*dv); tt = dv / Lf; nn = np.array([tt[1], -tt[0]])
            if np.dot(nn, ww.n) < 0:
                nn = -nn
            a = p0 + tt * 0.12 + nn * 0.03; b = p1 - tt * 0.12 + nn * 0.03
            m.quad((*a, z0 + 0.6), (*b, z0 + 0.6), (*b, z1 - 0.7), (*a, z1 - 0.7), K.GLASS_C, out=(float(nn[0]), float(nn[1]), 0))
            for f in (1 / 3, 2 / 3) if Lf > 1.5 else ():
                q = a + (b - a) * f; e = q + tt * 0.08
                m.quad((*q, z0 + 0.6), (*e, z0 + 0.6), (*e, z1 - 0.7), (*q, z1 - 0.7), GLASS_W, out=(float(nn[0]), float(nn[1]), 0))
        m.prism(plan.buffer(0.06, join_style="mitre"), z1 + 0.5, z1, roof=LIME, wall=LIME)
    w.extras.append(det)


def end_entrance(w):
    """the end bay (user's side photograph): wooden doors under a carved balcony, a five-light window
    and an arched five-light window above, pinnacled buttresses either side"""
    L, c = w.L, w.L / 2
    gate(w, c)
    w.opening(c - 1.45, c + 1.45, GZ + 6.5, GZ + 8.2, depth=0.25)
    w.opening(c - 1.45, c + 1.45, GZ + 8.9, GZ + 10.9, head=0.7, depth=0.25)

    def det(m, ww):
        n3 = (float(ww.n[0]), float(ww.n[1]), 0.0)
        for k in range(1, 5):
            s = c - 1.45 + 2.9 * k / 5
            ww.bar(m, s, GZ + 6.5, GZ + 8.2, w=0.09, col=GLASS_W); ww.bar(m, s, GZ + 8.9, GZ + 11.6, w=0.09, col=GLASS_W)
        m.quad(ww.P(c - 1.45, GZ + 10.0, 0.17), ww.P(c + 1.45, GZ + 10.0, 0.17), ww.P(c + 1.45, GZ + 10.1, 0.17), ww.P(c - 1.45, GZ + 10.1, 0.17), GLASS_W, out=n3)
        for s0, s1 in ((c - 1.85, c - 1.45), (c + 1.45, c + 1.85)):                    # limestone bay frame
            slab(m, ww, s0, s1, 0.0, 0.2, GZ + 5.4, GZ + 11.3)
        slab(m, ww, c - 1.45, c + 1.45, 0.0, 0.1, GZ + 8.2, GZ + 8.9)
        slab(m, ww, c - 1.95, c + 1.95, 0.0, 0.25, GZ + 11.3, GZ + 11.6)                # hood
        slab(m, ww, c - 1.9, c + 1.9, 0.0, 0.7, GZ + 5.4, GZ + 5.65)                    # balcony floor
        slab(m, ww, c - 1.9, c + 1.9, 0.55, 0.7, GZ + 5.65, GZ + 6.35)                  # its carved front
        for s in np.arange(c - 1.75, c + 1.75, 0.38):
            slab(m, ww, s, s + 0.1, 0.7, 0.77, GZ + 5.7, GZ + 6.3)
        for s in (c - 2.35, c + 2.35):                                                  # buttresses with pinnacles
            slab(m, ww, s - 0.3, s + 0.3, 0.0, 0.45, ZB, GZ + 14.2, col=LIME, wall=STONE)
            slab(m, ww, s - 0.12, s + 0.12, 0.1, 0.35, GZ + 14.2, GZ + 15.2)
            slab(m, ww, s - 0.12, s + 0.12, 0.45, 0.6, GZ + 5.4, GZ + 6.6)
    w.extras.append(det)


def dress():
    for w in WALLS:
        L = w.L
        if w.pav:
            pavilion(w)
            continue
        if abs(w.a[0]) > 32.0 and abs(w.n[0]) > 0.9 and L > 5:
            end_entrance(w)
            continue
        if L < 2.2:
            continue
        bay_end = w.cren and L > 4                                       # projecting end bays: paired groups
        k = max(1, int(round(L / (3.0 if not bay_end else 2.9))))
        width = min(1.9, L / k - 0.7)
        for i in range(k):
            c = L * (i + 0.5) / k
            for z0, z1 in ROWS:
                win3(w, c, width, z0, z1)
            win3(w, c, width, 0.45, 1.45)                                # basement


dress()


def build(m):
    # roofs (v1's measured profiles) inside the skin
    m.prism_profile(WEST.intersection(INNER), "v", V1["PROF_W"], ZB)
    m.prism_profile(EAST.intersection(INNER), "v", V1["PROF_E"], ZB)
    m.prism(CENTRE.intersection(INNER).difference(V1["SKY"]), V1["CENTRE_Z"], ZB)
    m.prism(V1["SKY"], V1["CENTRE_Z"], ZB, roof=GLASS)
    m.prism_profile(V1["SHED"], "u", V1["SHED_PROF"], ZB)
    for b in V1["PAV_SIDES"]:
        m.prism(b, 17.13, V1["CENTRE_Z"] - 0.05, roof=LIME)
    for b, top, base in V1["UNITS"]:
        m.prism(b, top, base - 0.05, roof=UNIT, wall=UNIT)
    band = OUTL.buffer(-0.03, join_style="mitre").difference(OUTL.buffer(-0.45, join_style="mitre"))
    for w in WALLS:
        w.build(m)
        L = w.L
        slab(m, w, 0, L, 0.0, 0.10, ZB, GZ + 1.75, col=K.PLINTH_C)                               # plinth
        for z in (4.9, 11.3):                                                                    # limestone bands
            slab(m, w, 0, L, 0.0, 0.08, z, z + 0.22)
        a = w.a + w.t * 0.0
        back = Polygon([tuple(w.a), tuple(w.a + w.t * L), tuple(w.a + w.t * L - w.n * 0.42), tuple(w.a - w.n * 0.42)])
        ztop = w.top - (0.35 if w.cren else 0)
        m.prism(back, ztop, 14.6, roof=LIME, wall=STONE)                                         # parapet thickness
        if w.cren:                                                                               # merlons
            n_ = max(1, int((L + 0.55) // 1.4)); pad = (L - (n_ * 0.85 + (n_ - 1) * 0.55)) / 2
            for i in range(n_):
                s0 = pad + i * 1.4
                slab(m, w, s0, s0 + 0.85, -0.42, 0.04, ztop, w.top, col=LIME, wall=STONE)
        else:
            slab(m, w, 0, L, -0.42, 0.06, ztop - 0.18, ztop + 0.04)                              # coping
    # stepped buttresses at the corners of the projecting end bays (photographs)
    for su in (-1, 1):
        for sv, vf in ((-1, -11.75), (1, 10.65)):
            for uc in (21.0, 26.8 if sv < 0 else 27.1):
                uu = su * uc if not (su < 0 and sv > 0) else su * (20.7 if uc == 21.0 else 27.4)
                for (dd, z1) in ((0.75, 6.0), (0.5, 11.0), (0.28, 15.2)):
                    m.prism(box(uu - 0.35, min(vf, vf + sv * dd), uu + 0.35, max(vf, vf + sv * dd)), z1, ZB, roof=LIME, wall=STONE)


if __name__ == "__main__":
    print("walls", len(WALLS), "pavilions", sum(w.pav for w in WALLS), "openings", sum(len(w.holes) for w in WALLS))
    st = M.write(OUT, "patton", build, base=M.G, check_region=OUTL)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m",
                              "points_off_by_over_1m_pct", "height_max_m_above_base")})
