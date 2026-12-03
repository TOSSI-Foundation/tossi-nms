#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""eggleston_east_v1.py - Eggleston Hall, East Wing (VT 0023, OSM relation 1360465, 1940), from measurements.

Read from the 2017 USGS LiDAR in the building's axes (work/eggleston_east: survey.sh, bldg_sect.py,
lod2lib.fit_gable / fit_gable2); heights in metres above 623.07 m NAVD88, the median ground round it.
The slate returned very little here (1.3 per m2) - surfaces are fits to many returns, and where the
returns were too few for a fit (the north side of the west-end bay) nothing is invented.

  main gable    u < 17.5: ridge along u at v -0.1, 17.41, pitch 1.18 (50 deg) to eaves ~9.6 - fitted
                over u -12..16 (86 % of 152 returns within 0.35 m); gable-end wall at u -22.8
  south cross   over the south bay at the west end (u -22.8..-13.9): ridge across the building at
  gable         u -18.1, 14.21, pitch 0.85 (fitted to the bay alone; the per-side fit agrees within
                0.4 m and 0.3 m). On the north side the 41 returns give no consistent gable: none drawn
  east block    u > 17.5: flat roof 17.87 (section across it), parapets measured edge by edge (~18.7)
  porches etc.  structures against the outline lower than 9 m (the north canopy ~4.6), own cells
  dormers       hard returns 0.45-6 m above the roof surface, own cells and heights
Not observable: windows, doors, chimney detail, facade relief, the slate itself.

    eggleston_east_v1.py <out_dir>
"""
import sys
from shapely.geometry import box, Point
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model, SLATE, STONE, ROOF, LIME

M = Model("/home/master/realsite/lod2/work/eggleston_east")
OUT = sys.argv[1]
ZB = -1.5
OUTL = M.outline
GABLED = OUTL.intersection(box(-40, -9, 17.5, 9))
TOWER = OUTL.intersection(box(17.5, -9, 40, 9))
CROSS_S = OUTL.intersection(box(-22.8, -9, -13.9, 0))
G_MAIN = M.fit_gable((-12, -7.5, 16, 7), "u")
G_X = M.fit_gable((-23, -7.6, -13.5, -3.0), "v")
TOWER_Z = 17.87
PARAPETS = M.measured_parapets(TOWER)


def roof_z(u, v):
    if u > 17.5:
        return TOWER_Z
    z = G_MAIN["zr"] - G_MAIN["s"] * abs(v - G_MAIN["c0"])
    if CROSS_S.buffer(0.01).contains(Point(u, v)):
        z = max(z, G_X["zr"] - G_X["s"] * abs(u - G_X["c0"]))
    return z


ATTACH = [(p, t, b) for p, t, b in M.attachments(OUTL) if t < 9.0]
DORMERS = M.detect_units(GABLED.buffer(-0.6, join_style="mitre"), roof_z, hmin=0.45, shape="cells", min_cells=3)


def build(m):
    m.gable(GABLED, "u", G_MAIN, ZB)
    m.gable(CROSS_S, "v", G_X, ZB)
    m.prism(TOWER, TOWER_Z, ZB, roof=ROOF)
    for strip, top, roof in PARAPETS:
        m.prism(strip, top, roof - 0.05, roof=LIME)
    for p, top, base in ATTACH:
        m.prism(p, top, ZB, roof=ROOF)
    for p, top, base in DORMERS:
        m.prism(p, top, base - 1.5, roof=SLATE, wall=STONE)


if __name__ == "__main__":
    st = M.write(OUT, "eggleston_east", build)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m", "points_off_by_over_0.3m_pct", "points_off_by_over_1m_pct", "height_max_m_above_base")})
    print("main", G_MAIN, "cross", G_X, "parapets", sorted({t for _, t, _ in PARAPETS}))
    print("attached", [(tuple(round(q, 1) for q in p.bounds), t) for p, t, _ in ATTACH], "dormers", len(DORMERS))
