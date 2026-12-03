#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""hutcheson_v1.py - Hutcheson Hall (VT 0103, OSM way 55760103, 1940), modelled from measurements.

Read from the 2017 USGS LiDAR in the building's axes (work/hutcheson_hall: survey.sh, bldg_seg.py at
0.3 m steps, bldg_sect.py, a histogram of the returns at 17.8-20 m); heights in metres above
625.47 m NAVD88, the median ground round it.

  walls          the surveyed outline - the LiDAR puts every wall within 0.5 m of it (one edge 1 m)
  roof levels    flat, from the roof regions: main 15.54, west block 16.05, north-west wing 15.50,
                 north-east wing end 12.25 (each a robust median of single returns)
  parapets       measured along every outline edge in 2 m chunks: ~16.1 on most, ~16.5 on the long
                 south side, ~12.8 round the low north-east end
  step wall      between the main roof and the low north-east end (section across it at u 13..20):
                 main roof to v 22.0, a wall v 22.0..22.45 topped at 17.40, low roof from 22.45
  south-east     a screen round the roof of the south-east block, the thin peaks of the returns at
  screen         17.8-20 m: u 11.35 / 22.2, v -16.0 / -5.1, top 18.68 (median). Its thickness is
                 under the scan's resolution: drawn 0.3 m
  on the roof    units, hatches: hard returns 0.45-6 m above the roof under them, own cells
Not observable: windows, doors, facade relief, materials; roof ribs ~0.3 m high are left out.

    hutcheson_v1.py <out_dir>
"""
import sys
from shapely.ops import unary_union
from shapely.geometry import box
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model, ROOF, LIME, UNIT

M = Model("/home/master/realsite/lod2/work/hutcheson_hall")
OUT = sys.argv[1]
ZB = -2.0
OUTL = M.outline
LEVELS = M.seg_levels({3: 15.54, 10: 16.05, 38: 16.05, 32: 15.50, 65: 12.25})
STEP_WALL = box(11.6, 22.0, 21.9, 22.45).intersection(OUTL)
_low = LEVELS[12.25]
LEVELS[12.25] = _low.intersection(box(-99, 22.45, 99, 99))
LEVELS[15.54] = unary_union([LEVELS[15.54], _low.intersection(box(-99, -99, 99, 22.0))])
SCREEN = M.screen(11.35, 22.2, -16.0, -5.1)
PARAPETS = M.measured_parapets(OUTL)
PAR_ALL = unary_union([p for p, _, _ in PARAPETS])
UNITS = []
for z, poly in LEVELS.items():
    UNITS += M.detect_units(poly.buffer(-0.8, join_style="mitre"), z, exclude=unary_union([PAR_ALL.buffer(0.3), SCREEN.buffer(0.4)]),
                            hmin=0.45, shape="cells", min_cells=3)


def build(m):
    for z, poly in LEVELS.items():
        m.prism(poly, z, ZB)
    for strip, top, roof in PARAPETS:
        m.prism(strip, top, roof - 0.05, roof=LIME)
    m.prism(SCREEN, 18.68, 15.6, roof=UNIT, wall=UNIT)
    m.prism(STEP_WALL, 17.40, ZB, roof=LIME)
    for p, top, base in UNITS:
        m.prism(p, top, base - 0.05, roof=UNIT, wall=UNIT)


if __name__ == "__main__":
    st = M.write(OUT, "hutcheson", build)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m", "points_off_by_over_0.3m_pct", "points_off_by_over_1m_pct", "height_max_m_above_base")})
    print("levels", {z: round(p.area, 1) for z, p in LEVELS.items()}, "units", len(UNITS), "parapet runs", len(PARAPETS), sorted({t for _, t, _ in PARAPETS}))
