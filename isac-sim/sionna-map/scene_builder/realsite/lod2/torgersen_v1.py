#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""torgersen_v1.py - Torgersen Hall (VT 0174, OSM relation 1074689, 2000), modelled from measurements.

Read from the 2017 USGS LiDAR in the building's axes (work/torgersen_hall: survey.sh, bldg_seg.py);
heights in metres above 630.31 m NAVD88, the median ground round it. Well sampled (7.2 returns/m2).

  walls          the surveyed outline - the LiDAR puts its walls within 0.75 m of it (one short edge
                 at the west end, 2 m)
  roof levels    flat, the roof regions' robust medians - every region over 10 m2: 9.32 to 20.53
                 (main roofs ~13.0-13.1, west wing 15.99 with its end blocks ~14.2, central block 20.53,
                 the north-east block 19.39, others between)
  parapets       measured along every outline edge in 2 m chunks: ~13.6 on the low roofs, ~16.1 on the
                 north-west block, ~18.3 round the west wing (2.3 m above its roof), ~12.9 at its far end
  on the roof    units, hatches: hard returns 0.45-6 m above the roof under them, own cells
Not observable: windows, doors, facade relief, materials, and whether anything is open beneath a
roof (a first-return scan sees the roof only) - every part stands on the ground.

    torgersen_v1.py <out_dir>
"""
import sys
from shapely.ops import unary_union
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model, ROOF, LIME, UNIT

M = Model("/home/master/realsite/lod2/work/torgersen_hall")
OUT = sys.argv[1]
ZB = -3.8                                     # wall feet: 1 m under the lowest ground round it (627.56)
OUTL = M.outline
LEVELS = M.seg_levels({37: 13.02, 2: 15.99, 187: 13.08, 119: 16.09, 27: 13.08, 118: 20.53, 163: 15.38, 131: 13.78,
                       23: 16.07, 9: 14.21, 14: 14.19, 150: 19.39, 124: 9.32, 3: 17.74, 1: 17.74, 169: 16.13,
                       32: 12.21, 42: 14.33, 162: 16.13, 6: 18.22})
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
    st = M.write(OUT, "torgersen", build)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m", "points_off_by_over_0.3m_pct", "points_off_by_over_1m_pct", "height_max_m_above_base")})
    print("levels", len(LEVELS), "units", len(UNITS), "parapet runs", len(PARAPETS))
