#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""sandy_v1.py - Sandy Hall (VT 0101, OSM way 32953606, 1924), modelled from measurements.

Read from the 2017 USGS LiDAR in the building's axes (work/sandy_hall: survey.sh, bldg_sect.py);
heights in metres above 623.28 m NAVD88, the median ground round it.

THE SCAN SAW LITTLE OF THIS ROOF: 0.74 returns per m2 inside the main block against ~7 on its
neighbours - all of them clean single returns at 12.8-13.5 m, so the roof is there but reflected
poorly (a dark membrane would). The shape below is what those returns support, no more.

  outline       NOT the survey's: here it sits 1-1.5 m off the building (the south parapet ~1 m
                inside it, the north one ~1.3 m outside). The walls are read off the plan view of the
                roof-height returns and checked edge by edge (wall_check.py): north v 7.0, east u 11.35,
                south v -5.2 east of u -7.5 and -3.6 west of it, west u -15.3 (where the ground
                returns start; beyond it to the north-west the returns are tree canopy)
  main block    A very low hip: 12.78 at the parapet's foot
                rising to ~13.35 in the middle (sections across v at u -14..-2 and -2..10): one straight
                pitch fitted robustly to height against distance from the walls, parapet band left out
                (too few returns for a binned profile - it chases noise)
  parapets      measured along each edge in 2 m chunks (~13.5 where the returns allow)
  connector     the outline's part east of u 11.6: a ramp structure whose top rises ~2 m along it
                (4.5 -> 6.5): a plane fitted to its returns between 3 and 9 m
  rooftop units hard returns 0.7-6 m above the roof, own cells
Left as the survey has it: returns at roof height up to 2 m beyond the north-west corner of the
outline - building or canopy, the sparse scan cannot say.

    sandy_v1.py <out_dir>
"""
import sys
import numpy as np
import shapely
from shapely.geometry import box, Polygon
from shapely.ops import unary_union
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model, SLATE, UNIT, STONE, LIME, ROOF

M = Model("/home/master/realsite/lod2/work/sandy_hall")
OUT = sys.argv[1]
ZB = -2.6                                   # wall feet: 1 m under the lowest ground round it
OUTL = M.outline
MAIN = Polygon([(-15.3, -3.6), (-7.5, -3.6), (-7.5, -5.2), (11.35, -5.2), (11.35, 7.0), (-15.3, 7.0)])
CON = OUTL.intersection(box(11.35, -30, 40, 30)).difference(MAIN)
PARAPETS = M.measured_parapets(MAIN)
PAR_ALL = unary_union([p for p, _, _ in PARAPETS]) if PARAPETS else None
# too few returns for a binned profile (it chases noise): one straight pitch, fitted robustly to
# height against distance in from the walls, parapet band left out
_m = M.hard & shapely.contains_xy(MAIN, M.u, M.v) & (M.z > 8) & ~shapely.contains_xy(PAR_ALL, M.u, M.v)
_d = M.linf_field(MAIN)(M.u[_m], M.v[_m]); _z = M.z[_m]
_A = np.c_[np.ones(len(_d)), _d]; _c, *_ = np.linalg.lstsq(_A, _z, rcond=None)
for _ in range(4):
    _k = np.abs(_z - _A @ _c) < 0.25; _c, *_ = np.linalg.lstsq(_A[_k], _z[_k], rcond=None)
DMAX = float(M.linf_field(MAIN)(*np.array(MAIN.representative_point().coords[0])) if False else _d.max())
PROF = [(0.0, round(float(_c[0]), 2)), (round(DMAX, 2), round(float(_c[0] + _c[1] * DMAX), 2))]
FIT_INLIERS = float(np.mean(_k))
FZ = M.hip_fz(MAIN, PROF)
k = M.hard & shapely.contains_xy(CON, M.u, M.v) & (M.z > 3) & (M.z < 9)      # the ramp only, not the main block parapet
X = np.c_[M.u[k], M.v[k], np.ones(k.sum())]; c, *_ = np.linalg.lstsq(X, M.z[k], rcond=None)
for _ in range(3):
    r = M.z[k] - X @ c; kk = np.abs(r) < 0.4; c, *_ = np.linalg.lstsq(X[kk], M.z[k][kk], rcond=None)
CON_FZ = lambda u, v: float(c[2] + c[0] * u + c[1] * v)
UNITS = M.detect_units(MAIN.buffer(-1.0, join_style="mitre"), FZ, hmin=0.7, shape="cells", min_cells=3)


def build(m):
    m.roof_field(MAIN, FZ, ZB, roof=ROOF)
    for strip, top, roof in PARAPETS:
        m.prism(strip, top, roof - 0.3, roof=LIME)
    m.prism_fz(CON, CON_FZ, ZB, roof=ROOF)
    for p, top, base in UNITS:
        m.prism(p, top, base - 0.3, roof=UNIT, wall=UNIT)


if __name__ == "__main__":
    st = M.write(OUT, "sandy", build, check_region=unary_union([MAIN, CON]))
    print({k_: st[k_] for k_ in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m", "points_off_by_over_0.3m_pct", "points_off_by_over_1m_pct", "height_max_m_above_base")})
    print("profile", PROF, "inliers", round(FIT_INLIERS, 2))
    print("connector plane z = %.2f %+.3f u %+.3f v over %d returns" % (c[2], c[0], c[1], k.sum()))
    print("parapets", len(PARAPETS), sorted({t for _, t, _ in PARAPETS}), "units", len(UNITS))
