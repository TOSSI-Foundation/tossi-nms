#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""eggleston_v2.py - Eggleston Hall (main, west, east wings): measured gables + finish (gablekit).

    eggleston_v2.py main|west|east <out_dir>

Roofs: lod2lib.fit_gable2 on the 2017 USGS LiDAR (each side its own pitch) over the rectangles of the
surveyed outlines (as eggleston_*_v1.py measured them): the main range with its ridge along u, two
cross wings through it with ridges along v. The east wing's square tower: flat 17.87 m with
crenellated parapets at the measured top, an arched passage through it (user's photographs).
Finish (gablekit): eaves, fascias, ridge caps, stone copings, gabled dormers and chimneys from the
LiDAR residual, walls as stone skins with recessed windows, a canted oriel over an arched door with
steps on each cross wing's street gable (user's street photographs), plinth.
Street side (away from the courtyard): main +v, west -v, east -v.
"""
import sys
import numpy as np
from shapely.geometry import box, Polygon, LineString
from shapely.ops import unary_union

sys.path.insert(0, "/home/master/realsite/lod2")
import gablekit as K
from lod2lib import Model, LIME, STONE, ROOF

WING, OUT = sys.argv[1], sys.argv[2]
M = Model(f"/home/master/realsite/lod2/work/eggleston_{WING}")
Gb = K.Gable
EXTRA = []
TOWER = None

if WING == "main":
    ZB, STREET, P5 = -1.7, (0, 1), -0.54
    cx = unary_union([box(-31.1, -9, -21.1, 9).buffer(1), box(24.35, -9, 34.6, 9).buffer(1)])
    VOLS = [Gb("main", (-46.6, -6.8, 50.4, 6.8), "u", M.fit_gable2((-46.0, -6.5, 49.5, 6.5), "u", exclude=cx), ends=("hi",)),
            Gb("west_end", (-53.3, -3.6, -46.6, 3.9), "u", M.fit_gable((-53.3, -3.6, -46.6, 3.9), "u"), ends=("lo",)),
            Gb("cross_w", (-31.1, -7.6, -21.1, 7.8), "v", M.fit_gable2((-31.5, -7.6, -20.5, 7.8), "v", exclude=box(-99, -2.5, 99, 2.5))),
            Gb("cross_e", (24.35, -7.7, 34.6, 7.8), "v", M.fit_gable2((23.5, -7.7, 35.5, 7.8), "v", exclude=box(-99, -2.5, 99, 2.5)))]
elif WING == "west":
    ZB, STREET, P5 = -1.5, (0, -1), -0.33
    cx = box(-26, -9, -14, 9).union(box(15, -9, 27, 9))
    VOLS = [Gb("main", (-43.7, -6.85, 44.0, 6.7), "u", M.fit_gable2((-43, -6.5, 43, 6.5), "u", exclude=cx)),
            Gb("cross_w", (-25.4, -7.8, -15.5, 8.1), "v", M.fit_gable2((-26, -8, -14, 8), "v", exclude=box(-99, -2.5, 99, 2.5))),
            Gb("cross_e", (15.85, -7.8, 26.0, 7.9), "v", M.fit_gable2((15, -8, 27, 8), "v", exclude=box(-99, -2.5, 99, 2.5)))]
else:
    ZB, STREET, P5 = -1.5, (0, -1), -0.39
    gx = M.fit_gable((-23, -7.6, -13.5, -3.0), "v")             # the north half has too few returns: one pitch
    VOLS = [Gb("main", (-13.9, -7.3, 17.5, 6.5), "u", M.fit_gable2((-12, -7.0, 16, 6.2), "u")),
            Gb("cross_w", (-22.8, -7.6, -13.9, 6.6), "v", gx, ends=("lo", "hi"))]
    TOWER = box(17.5, -1.9, 25.9, 6.5)
    TOWER_Z = 17.87
    _k = M.hard & (M.u > 17.3) & (M.u < 26.1) & (M.v > -2.1) & (M.v < 6.7) & (M.z > TOWER_Z + 0.2) & (M.z < TOWER_Z + 2.5)
    TOWER_TOP = float(np.percentile(M.z[_k], 90)) if _k.sum() > 5 else TOWER_Z + 0.9
    EXTRA = [TOWER]
for G in VOLS:
    if G.name.startswith("cross"):
        G.pav = True
K.configure(M, VOLS, ZB, STREET, EXTRA, skip_objects=TOWER.buffer(0.5) if TOWER is not None else None, gmin=P5)


def merlons(m, ring, z, top, t=0.45, merlon=1.0, crenel=0.6):
    band = ring.difference(ring.buffer(-t, join_style="mitre"))
    m.prism(band, z, ZB if False else z - 1.2, roof=LIME, wall=STONE)
    ext = list(ring.exterior.coords)
    for a, b in zip(ext[:-1], ext[1:]):
        seg = LineString([a, b]); L = seg.length
        n = max(1, int((L + crenel) // (merlon + crenel))); pad = (L - (n * merlon + (n - 1) * crenel)) / 2
        for i in range(n):
            s0 = pad + i * (merlon + crenel)
            mer = LineString([seg.interpolate(s0), seg.interpolate(s0 + merlon)]).buffer(t, cap_style=2).intersection(band.buffer(0.001))
            if mer.area > 0.01:
                m.prism(mer, top, z, roof=LIME, wall=STONE)


def tower(m):
    """the east wing's tower: flat roof, crenellated parapet, an arched passage through it along v"""
    u0, v0, u1, v1 = TOWER.bounds
    cu, hw, spring, rise = (u0 + u1) / 2, 1.9, 3.2, 1.9
    arch_top = spring + rise
    m.prism(TOWER, TOWER_Z, arch_top, roof=K.ROOF, wall=STONE)
    m.prism(TOWER.difference(box(cu - hw, v0 - 1, cu + hw, v1 + 1)), arch_top, ZB, roof=K.ROOF, wall=STONE)
    par = TOWER_TOP - 0.45
    merlons(m, TOWER, par, TOWER_TOP)
    for vf, n in ((v0, (0, -1)), (v1, (0, 1))):                          # both faces of the passage
        L = u1 - u0
        a, t = ((u1, vf), (-1, 0)) if n[1] < 0 else ((u0, vf), (1, 0))
        w = K.Wall(a, t, n, [(0, ZB), (L, ZB), (L, par), (0, par)])
        s = (a[0] - cu) if t[0] < 0 else (cu - a[0])
        w.opening(s - hw, s + hw, 0.0, spring, head=rise, depth=v1 - v0, col=(46, 44, 42))
        for z0, z1 in ((7.0, 8.8), (10.4, 12.2), (13.8, 15.6)):
            K.window(w, s, 1.4, z0, z1, lights=2, head=0.3)
        w.build(m)
        w.block(m, s - hw - 0.4, s + hw + 0.4, spring + rise, spring + rise + 0.35, 0.15)
        w.block(m, s - hw - 0.45, s - hw, 0.0, spring + rise, 0.2)
        w.block(m, s + hw, s + hw + 0.45, 0.0, spring + rise, 0.2)
        for z0, z1 in ((6.2, 6.45), (16.3, 16.55)):
            w.block(m, 0, L, z0, z1, 0.08)
        w.block(m, 0, L, ZB, 0.9, 0.10, col=K.PLINTH_C)
    for cx_, cy_ in ((u0, v0), (u1, v0), (u0, v1), (u1, v1)):             # corner piers
        m.prism(box(cx_ - 0.5, cy_ - 0.5, cx_ + 0.5, cy_ + 0.5), TOWER_TOP + 0.4, ZB, roof=LIME, wall=STONE)


def build(m):
    K.build(m)
    if TOWER is not None:
        tower(m)


if __name__ == "__main__":
    for G in VOLS:
        print(G.name, G.g)
    print("dormers", len(K.DORMERS), "chimneys", len(K.CHIMNEYS), "tower top", TOWER is not None and round(TOWER_TOP, 2))
    st = M.write(OUT, f"eggleston_{WING}", build, base=M.G + P5, check_region=K.SOLIDS)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m",
                              "points_off_by_over_1m_pct", "height_max_m_above_base")})
