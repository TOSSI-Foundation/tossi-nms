#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""davidson_v1.py - Davidson Hall (VT 0156, OSM way 26210244, 2014), modelled from measurements.

Read from the 2017 USGS LiDAR in the building's axes (work/davidson_hall: survey.sh, bldg_seg.py,
bldg_plan.py); heights in metres above 619.78 m NAVD88, the median ground round it (the ground falls
~6 m across the site; wall feet run below its lowest point).

The roof is too varied for a few hand-read features - flat decks at 9.8, 11.5, 13.9, 17.1 and 17.5,
raised plant and screens, and sloped surfaces in the west part - so it is built region by region:
  roof           every roof region of at least 8 m2 (bldg_seg.py) as a robust plane fitted to its own
                 returns (lod2lib.seg_planes): flat at its median where the fitted slope is under 3 %,
                 tilted as fitted where it is not, when the slope is under 0.6 and 60 % of its returns
                 lie on it (else flat - thin strips along steps fool a plane fit); smaller regions
                 belong to the nearest kept one
  parapets       measured along every outline edge in 2 m chunks
  on the roof    units: hard returns 0.45-6 m above the surface under them, own cells
  walls          the surveyed outline (the LiDAR agrees within 0.5 m on most edges; on the north-east
                 block it reads the wall up to 2 m outside - left as surveyed, see the fit)
Not observable: windows, doors, facade relief, materials, glazing.
Limits of this one: the fit is the weakest of the Drillfield set (median 0.07 m, but ~13 % of returns
off by more than 1 m). Much of that is returns well below any roof surface - consistent with glazed
roof areas the laser passed through (a TIN refined to 0.25 m on the cell maxima, lod2.py, does worse
against the points: p95 2.8 m) - and the rest is the many narrow, tall rooftop screens and plant
walls, whose edges a 0.5 m grid cannot place. Segmented at 0.4 m steps with a 3-cell median
(bldg_seg.py <dir> 0.4 2 3) to keep those narrow features as regions of their own.

    davidson_v1.py <out_dir>
"""
import sys
from shapely.ops import unary_union
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model, ROOF, LIME, UNIT

M = Model("/home/master/realsite/lod2/work/davidson_hall")
OUT = sys.argv[1]
ZB = -2.0                                     # wall feet: 1 m under the lowest ground round it (618.80)
OUTL = M.outline
PLANES = M.seg_planes(min_area=3.0)
PARAPETS = M.measured_parapets(OUTL)
PAR_ALL = unary_union([p for p, _, _ in PARAPETS])
UNITS = []
for poly, fz, _ in PLANES:
    UNITS += M.detect_units(poly.buffer(-0.6, join_style="mitre"), fz, exclude=PAR_ALL.buffer(0.3), hmin=0.45, shape="cells", min_cells=3)


def build(m):
    for poly, fz, _ in PLANES:
        m.prism_fz(poly, fz, ZB, roof=ROOF)
    for strip, top, roof in PARAPETS:
        m.prism(strip, top, roof - 0.05, roof=LIME)
    for p, top, base in UNITS:
        m.prism(p, top, base - 0.05, roof=UNIT, wall=UNIT)


if __name__ == "__main__":
    st = M.write(OUT, "davidson", build)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m", "points_off_by_over_0.3m_pct", "points_off_by_over_1m_pct", "height_max_m_above_base")})
    print("regions", len(PLANES), [d for _, _, d in PLANES][:30])
    print("units", len(UNITS), "parapet runs", len(PARAPETS))
