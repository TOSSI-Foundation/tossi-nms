#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""patton_v1.py - Patton Hall (VT 0127, OSM way 60193996, 1929), modelled from measurements.

Everything is read from the 2017 USGS LiDAR in the building's axes (work/patton_hall:
extract_bldg.py, sections.py, bldg_levels.py, bldg_seg.py, bldg_sect.py, bldg_plan.py,
edge_parapets.py): u along the long side, v across; heights in metres above 626.77 m NAVD88, the
median ground round the building (also the map's ground for it).

  walls          the surveyed outline - the LiDAR puts every wall within 0.5 m of it
  wings          u < -16.3 and u > 16.45: a ridge along u at 15.47-15.49 from v -3.75 to 3.25,
                 falling to the eaves at 15.03 (v -9.75 and 8.75) - read off the averaged profile
  centre block   flat, 15.04
  parapets       measured along every outline edge in 2 m chunks: ~15.9 on most of it, ~16.5 on
                 the projecting bays, ~17.4 on the entrance pavilion fronts (u -6..6)
  pavilion sides short parapet walls at u = -6 and 6 (plan view), top 17.13
  skylight       the block of cells with no return at all in the centre (glass returns nothing):
                 drawn flush with the roof in glass colour - its real height cannot be measured
  shed roof      u 16.75..20.0, v -3.9..2.9 where the centre meets the east wing: 16.04 falling
                 to 15.73 along u (sections at v -1 and u 18.5)
  rooftop units  detected: hard returns 0.7-6 m above the roof under them, boxed
Not observable from the near-vertical scan: windows, doors, facade relief, roof materials.

    patton_v1.py <out_dir>
"""
import sys
import numpy as np
from shapely.geometry import box
from shapely.ops import unary_union
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model, STONE, ROOF, LIME, UNIT, GLASS
from scipy import ndimage as ndi
import shapely

M = Model("/home/master/realsite/lod2/work/patton_hall")
OUT = sys.argv[1]
ZB = -2.0                                     # wall feet: 1.35 m under the lowest ground round it
OUTL = M.outline
WEST = OUTL.intersection(box(-40, -20, -16.3, 20))
EAST = OUTL.intersection(box(16.45, -20, 40, 20))
CENTRE = OUTL.difference(WEST).difference(EAST)
PROF_W = [(-9.75, 15.03), (-3.75, 15.47), (3.25, 15.47), (8.75, 15.04)]
PROF_E = [(-9.75, 15.04), (-4.25, 15.46), (2.75, 15.49), (8.75, 15.04)]
CENTRE_Z = 15.04
fz_w = lambda u, v: float(np.interp(v, *zip(*PROF_W)))
fz_e = lambda u, v: float(np.interp(v, *zip(*PROF_E)))

# skylight: the largest block of 0.5 m cells inside the centre with no return of any kind
cell = 0.5; u0, v0, u1, v1 = CENTRE.bounds
nu, nv = int((u1 - u0) / cell) + 1, int((v1 - v0) / cell) + 1
k = (M.u >= u0) & (M.u < u0 + nu * cell) & (M.v >= v0) & (M.v < v0 + nv * cell)
H = np.zeros((nv, nu), int); np.add.at(H, (((M.v[k] - v0) / cell).astype(int), ((M.u[k] - u0) / cell).astype(int)), 1)
CU, CV = np.meshgrid(u0 + (np.arange(nu) + 0.5) * cell, v0 + (np.arange(nv) + 0.5) * cell)
empty = (H == 0) & shapely.contains_xy(CENTRE.buffer(-1.5), CU, CV)
lab, n = ndi.label(empty)
sizes = np.bincount(lab.ravel()); sizes[0] = 0
big = lab == sizes.argmax()
SKY = box(CU[big].min() - cell / 2, CV[big].min() - cell / 2, CU[big].max() + cell / 2, CV[big].max() + cell / 2)

PARAPETS = M.measured_parapets(OUTL)
SHED = box(16.75, -3.9, 20.0, 2.9)
SHED_PROF = [(16.75, 16.04), (20.0, 15.73)]
PAV_SIDES = [box(-6.25, -8.2, -5.75, -5.5), box(5.75, -8.2, 6.25, -5.5), box(-6.25, 5.75, -5.75, 9.4), box(5.75, 5.75, 6.25, 9.4)]
PAR_ALL = unary_union([p for p, _, _ in PARAPETS] + PAV_SIDES)
INNER = OUTL.buffer(-1.6, join_style="mitre")
UNITS = (M.detect_units(WEST.intersection(INNER), fz_w, exclude=PAR_ALL.buffer(0.5))
         + M.detect_units(EAST.intersection(INNER), fz_e, exclude=unary_union([PAR_ALL.buffer(0.5), SHED.buffer(0.5)]))
         + M.detect_units(CENTRE.intersection(INNER), CENTRE_Z, exclude=unary_union([PAR_ALL.buffer(0.5), SKY.buffer(0.5), SHED.buffer(0.5)])))


def build(m):
    m.prism_profile(WEST, "v", PROF_W, ZB)
    m.prism_profile(EAST, "v", PROF_E, ZB)
    m.prism(CENTRE.difference(SKY), CENTRE_Z, ZB)
    m.prism(SKY, CENTRE_Z, ZB, roof=GLASS)
    for strip, top, roof in PARAPETS:
        m.prism(strip, top, roof - 0.05, roof=LIME)
    m.prism_profile(SHED, "u", SHED_PROF, ZB)
    for b in PAV_SIDES:
        m.prism(b, 17.13, CENTRE_Z - 0.05, roof=LIME)
    for b, top, base in UNITS:
        m.prism(b, top, base - 0.05, roof=UNIT, wall=UNIT)


if __name__ == "__main__":
    st = M.write(OUT, "patton", build)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m", "points_off_by_over_0.3m_pct", "points_off_by_over_1m_pct", "height_max_m_above_base")})
    print("skylight", [round(x, 2) for x in SKY.bounds], "units", len(UNITS), [(tuple(round(q, 1) for q in b.bounds), t) for b, t, _ in UNITS])
    print("parapet runs", len(PARAPETS), sorted({t for _, t, _ in PARAPETS}))
