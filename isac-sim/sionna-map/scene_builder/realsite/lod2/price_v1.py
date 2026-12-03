#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""price_v1.py - Price Hall (VT 0102, OSM way 32953605, 1907), modelled from measurements.

Read from the 2017 USGS LiDAR in the building's axes (work/price_hall: survey.sh, roof_vs_dist.py):
u along the long side, v across; heights in metres above 621.73 m NAVD88, the median ground round it.

  walls         the surveyed outline; the eaves meet it on every side (d = 0 bins all 15.79)
  roof          a hip, the same pitch on all four sides (roof_vs_dist.py: the four sides agree to a
                few cm) - height against distance in from the outline, from the LiDAR:
                15.68 at the wall, 16.17 at 1.25 m (a bellcast eave), 17.93 at 4.75 m, 19.01 at
                7.25 m, then a near-flat top rising to 19.25. Built as a field over the outline, so
                hips and valleys form where the distances from neighbouring walls meet.
  on the roof   chimneys and dormers: hard returns 0.45-6 m above the hip (3+ cells), grown into regions of one
                height and kept to their own cells
  against it    structures the survey outline leaves out - the south porch (roof 8.24), the west
                porch, the stepped structures off the east end: hard returns within 4 m outside the
                outline, 2.5 m above the ground, each at its own height. Returns at eave height
                within 1 m of the outline are the eave overhang, not structures, and are left out.
Not modelled: the eave overhang itself (~0.5 m), windows, doors, facade relief, roof material.

    price_v1.py <out_dir>
"""
import sys
from shapely.ops import unary_union
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model, SLATE, UNIT, STONE

M = Model("/home/master/realsite/lod2/work/price_hall")
OUT = sys.argv[1]
ZB = -1.6                                  # wall feet: 1 m under the lowest ground round it (621.16)
OUTL = M.outline
PROF = M.dist_profile(OUTL, 0.5, 0.05)
FZ = M.hip_fz(OUTL, PROF)
EAVE = PROF[0][1]
ON_ROOF = M.detect_units(OUTL.buffer(-0.8, join_style="mitre"), FZ, hmin=0.45, shape="cells", min_cells=3)
near = OUTL.buffer(1.0, join_style="mitre")
ATTACH = [(p, t, b) for p, t, b in M.attachments(OUTL)
          if not (p.difference(near).area < 0.05 and abs(t - EAVE) < 0.6)]


def build(m):
    m.roof_field(OUTL, FZ, ZB, roof=SLATE)
    for p, top, base in ON_ROOF:
        m.prism(p, top, base - 1.0, roof=UNIT, wall=STONE)
    for p, top, base in ATTACH:
        m.prism(p, top, ZB, roof=SLATE, wall=STONE)


if __name__ == "__main__":
    st = M.write(OUT, "price", build)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m", "points_off_by_over_0.3m_pct", "points_off_by_over_1m_pct", "height_max_m_above_base")})
    print("profile", PROF)
    print("on roof", len(ON_ROOF), sorted(((round(p.area, 1), t) for p, t, _ in ON_ROOF), reverse=True)[:10])
    print("attached", [(tuple(round(q, 1) for q in p.bounds), t) for p, t, _ in ATTACH])
