#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""newman_v1.py - Newman Library (VT 0177, OSM relation 548450, 1980), modelled from measurements.

Read from the 2017 USGS LiDAR in the building's axes (work/newman_library: survey.sh, bldg_seg.py);
heights in metres above 629.75 m NAVD88, the median ground round it (the ground falls ~6 m to the
south-west; wall feet run below its lowest point).

  walls          the surveyed outline - the LiDAR puts its walls within 1 m of it, the curved east
                 face included (a polyline in the survey, followed as is)
  roof levels    flat, the roof regions' robust medians: main 12.72, curved east block 21.21,
                 south-west block 13.75, raised central block 17.22, the two penthouses 23.23
                 (south-east) and 22.96 (north tip)
  parapets       measured along every outline edge in 2 m chunks: ~13.5 on the low roof, ~16.1 round
                 the south-west block, 21.5-23.0 on the curved block
  on the roof    units, hatches: hard returns 0.45-6 m above the roof under them, own cells
Not observable: windows, doors, facade relief, materials.

    newman_v1.py <out_dir>
"""
import sys
from shapely.ops import unary_union
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model, ROOF, LIME, UNIT

M = Model("/home/master/realsite/lod2/work/newman_library")
OUT = sys.argv[1]
ZB = -7.5                                     # wall feet: 1 m under the lowest ground round it (623.33)
OUTL = M.outline
LEVELS = M.seg_levels({7: 12.72, 9: 21.21, 2: 13.75, 17: 17.22, 12: 23.23, 43: 22.96})
PARAPETS = M.measured_parapets(OUTL)
PAR_ALL = unary_union([p for p, _, _ in PARAPETS])
UNITS = []
for z, poly in LEVELS.items():
    UNITS += M.detect_units(poly.buffer(-0.8, join_style="mitre"), z, exclude=PAR_ALL.buffer(0.3), hmin=0.45, shape="cells", min_cells=3)


def build(m):
    for z, poly in LEVELS.items():
        m.prism(poly, z, ZB)
    for strip, top, roof in PARAPETS:
        m.prism(strip, top, roof - 0.05, roof=LIME)
    for p, top, base in UNITS:
        m.prism(p, top, base - 0.05, roof=UNIT, wall=UNIT)


if __name__ == "__main__":
    st = M.write(OUT, "newman", build)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m", "points_off_by_over_0.3m_pct", "points_off_by_over_1m_pct", "height_max_m_above_base")})
    print("levels", {z: round(p.area, 1) for z, p in LEVELS.items()}, "units", len(UNITS), "parapet runs", len(PARAPETS))
