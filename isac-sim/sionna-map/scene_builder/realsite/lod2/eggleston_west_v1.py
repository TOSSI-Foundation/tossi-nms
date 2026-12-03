#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""eggleston_west_v1.py - Eggleston Hall, West Wing (VT 0022, OSM relation 1360466, 1940), from measurements.

Read from the 2017 USGS LiDAR in the building's axes (work/eggleston_west: survey.sh, bldg_sect.py,
lod2lib.fit_gable / fit_gable2); heights in metres above 623.20 m NAVD88, the median ground round it.
Slate returns little (1.7 per m2): every surface is a fit to many returns.

  main gable    ridge along u at v -0.1; fitted 16.29 (the ridge section reads 16.17 end to end -
                the fit's apex is the planes' meeting point), pitch 1.00 (45 deg), eaves ~9.6;
                gable-end walls at u -43.7 and 44.0 rising to the ridge. 85 % of returns within 0.35 m.
  cross gables  over the outline's bays (u -25.4..-15.5 and 15.85..26.0), ridges across the building,
                each side its own pitch, fitted more than 2.5 m from the main ridge line:
                west u -20.85 at 15.48, pitch 0.98 / 0.77; east u 20.75 at 15.18, 0.80 / 0.77.
                Valleys form where they meet the main roof.
  porches etc.  structures against the outline it leaves out, lower than 9 m, own cells and heights
  dormers       hard returns 0.45-6 m above the roof surface, own cells and heights
Not observable: windows, doors, chimney detail, facade relief, the slate itself.

    eggleston_west_v1.py <out_dir>
"""
import sys
from shapely.geometry import box, Point
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model, SLATE, STONE, ROOF

M = Model("/home/master/realsite/lod2/work/eggleston_west")
OUT = sys.argv[1]
ZB = -1.5                                     # wall feet: 1 m under the lowest ground round it (622.72)
OUTL = M.outline
CROSS_W = OUTL.intersection(box(-25.4, -9, -15.5, 9))
CROSS_E = OUTL.intersection(box(15.85, -9, 26.0, 9))
_mid = box(-99, -2.5, 99, 2.5)
G_MAIN = M.fit_gable((-43, -7, 43, 7), "u", exclude=box(-26, -9, -14, 9).union(box(15, -9, 27, 9)))
G_W = M.fit_gable2((-26, -8, -14, 8), "v", exclude=_mid)
G_E = M.fit_gable2((15, -8, 27, 8), "v", exclude=_mid)


def roof_z(u, v):
    pt = Point(u, v)
    z = G_MAIN["zr"] - G_MAIN["s"] * abs(v - G_MAIN["c0"])
    for g, P in ((G_W, CROSS_W), (G_E, CROSS_E)):
        if P.buffer(0.01).contains(pt):
            z = max(z, g["zr"] - (g["s1"] * (g["c0"] - u) if u < g["c0"] else g["s2"] * (u - g["c0"])))
    return z


ATTACH = [(p, t, b) for p, t, b in M.attachments(OUTL) if t < 9.0]
DORMERS = M.detect_units(OUTL.buffer(-0.6, join_style="mitre"), roof_z, hmin=0.45, shape="cells", min_cells=3)


def build(m):
    m.gable(OUTL, "u", G_MAIN, ZB)
    m.gable(CROSS_W, "v", G_W, ZB)
    m.gable(CROSS_E, "v", G_E, ZB)
    for p, top, base in ATTACH:
        m.prism(p, top, ZB, roof=ROOF)
    for p, top, base in DORMERS:
        m.prism(p, top, base - 1.5, roof=SLATE, wall=STONE)


if __name__ == "__main__":
    st = M.write(OUT, "eggleston_west", build)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m", "points_off_by_over_0.3m_pct", "points_off_by_over_1m_pct", "height_max_m_above_base")})
    print("attached", [(tuple(round(q, 1) for q in p.bounds), t) for p, t, _ in ATTACH], "dormers", len(DORMERS))
