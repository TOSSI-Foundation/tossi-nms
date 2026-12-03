#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""eggleston_main_v1.py - Eggleston Hall, Main Wing (VT 0021, OSM relation 1360469, 1935), from measurements.

Read from the 2017 USGS LiDAR in the building's axes (work/eggleston_main: survey.sh, bldg_sect.py,
lod2lib.fit_gable); heights in metres above 623.65 m NAVD88, the median ground round it. A slate
gable roof returns little (1.6 returns per m2), so every surface below is a fit to many returns.

  main gable    ridge along u at v -0.17, 17.25; pitch ~1.0 (46 deg) to eaves at ~10.5 on both sides;
                gable-end walls at u -46.6 and 50.3 rising to the ridge (ridge section: 17.2 constant
                from u -47 to 49.5). Fitted over the stretches clear of the cross gables.
  cross gables  two, ridges across the building over the outline's bays (u -31.1..-21.1 and
                24.35..34.6): each side of each ridge its own pitch (fit_gable2), fitted to the
                returns more than 2.5 m from the main ridge line, where the cross roof is the surface:
                west ridge u -26.9 at 16.42, pitch 1.01 / 0.81; east ridge u 29.05 at 16.41, 1.00 / 0.83.
                Where a cross gable is lower than the main roof the main roof shows: the valleys form
                where the two meet.
  west end      u < -46.6: a lower, shallow gable along u (section across it at u -53..-47):
                ridge ~12.25, sides ~11.3
  porches etc.  structures against the outline it leaves out: hard returns within 4 m outside it,
                own cells and heights (the ~5 m porches either side of the west end)
  dormers       hard returns 0.45-6 m above the roof surface, own cells and heights (flat-topped:
                the scan is too sparse for their own little gables)
Not observable: windows, doors, chimney detail, facade relief, the slate itself.

    eggleston_main_v1.py <out_dir>
"""
import sys
import numpy as np
from shapely.geometry import box
from shapely.ops import unary_union
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model, SLATE, UNIT, STONE, ROOF

M = Model("/home/master/realsite/lod2/work/eggleston_main")
OUT = sys.argv[1]
ZB = -1.7                                     # wall feet: 1 m under the lowest ground round it
OUTL = M.outline
CROSS_W = OUTL.intersection(box(-31.1, -9, -21.1, 9))
CROSS_E = OUTL.intersection(box(24.35, -9, 34.6, 9))
MAIN = OUTL.intersection(box(-46.6, -9, 60, 9))
WEST = OUTL.difference(box(-46.6, -9, 60, 9))
G_MAIN = M.fit_gable((-46.0, -7.0, 49.5, 7.0), "u", exclude=unary_union([CROSS_W.buffer(1.0), CROSS_E.buffer(1.0)]))
_mid = box(-99, -2.5, 99, 2.5)                # round the main ridge the main roof is the surface
G_W = M.fit_gable2((-31.5, -7.6, -20.5, 7.8), "v", exclude=_mid)
G_E = M.fit_gable2((23.5, -7.7, 35.5, 7.8), "v", exclude=_mid)
G_WEST = M.fit_gable((-53.3, -3.6, -46.6, 3.9), "u")


def roof_z(u, v):
    from shapely.geometry import Point
    pt = Point(u, v)
    if MAIN.buffer(0.01).contains(pt):
        z = G_MAIN["zr"] - G_MAIN["s"] * abs(v - G_MAIN["c0"])
    else:
        z = G_WEST["zr"] - G_WEST["s"] * abs(v - G_WEST["c0"])
    for g, P in ((G_W, CROSS_W), (G_E, CROSS_E)):
        if P.buffer(0.01).contains(pt):
            z = max(z, g["zr"] - (g["s1"] * (g["c0"] - u) if u < g["c0"] else g["s2"] * (u - g["c0"])))
    return z


ATTACH = [(p, t, b) for p, t, b in M.attachments(OUTL) if t < 9.0]       # the low porches; eave overhang returns are higher
DORMERS = M.detect_units(OUTL.buffer(-0.6, join_style="mitre"), roof_z, hmin=0.45, shape="cells", min_cells=3)


def build(m):
    m.gable(MAIN, "u", G_MAIN, ZB)
    m.gable(CROSS_W, "v", G_W, ZB)
    m.gable(CROSS_E, "v", G_E, ZB)
    m.gable(WEST, "u", G_WEST, ZB)
    for p, top, base in ATTACH:
        m.prism(p, top, ZB, roof=ROOF)
    for p, top, base in DORMERS:
        m.prism(p, top, base - 1.5, roof=SLATE, wall=STONE)


if __name__ == "__main__":
    st = M.write(OUT, "eggleston_main", build)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m", "points_off_by_over_0.3m_pct", "points_off_by_over_1m_pct", "height_max_m_above_base")})
    print("main", G_MAIN, "\nwest cross", G_W, "\neast cross", G_E, "\nwest end", G_WEST)
    print("attached", [(tuple(round(q, 1) for q in p.bounds), t) for p, t, _ in ATTACH], "\ndormers", len(DORMERS))
