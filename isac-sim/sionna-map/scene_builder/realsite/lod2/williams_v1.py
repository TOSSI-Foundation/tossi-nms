#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""williams_v1.py - Williams Hall (VT 0152, OSM way 60193985, 1953), modelled from measurements.

Everything is read from the 2017 USGS LiDAR in the building's axes (work/williams_hall:
extract_bldg.py, sections.py, bldg_levels.py, bldg_seg.py, bldg_sect.py, bldg_plan.py,
edge_parapets.py, and a height histogram of the screen-level returns): u along the long side,
v across; heights in metres above 626.86 m NAVD88, the median ground round the building.

  walls             the surveyed outline - the LiDAR puts every wall within 0.75 m of it
  main roof         flat, 11.07
  parapets          measured along every outline edge in 2 m chunks: 12.5 round the end wings,
                    ~11.9 on the long sides of the middle, ~12.8 on the entrance bay
  mechanical        one screened enclosure on each end wing: screen walls at u -31.75 / -24.55 and
  enclosures        v -5.9 / 9.6 (west), u 24.65 / 32.45 and v -5.8 / 9.6 (east) - the thin peaks of
                    the screen-height returns - tops 13.70 / 13.65. Screen thickness is under the
                    scan's resolution: drawn 0.3 m.
  everything else   the plant inside the enclosures, the curbs, ducts and raised decks beside them
  on the roof       (~11.9), and the units: detected - 0.5 m cells whose hard returns stand
                    0.45-6 m above the main roof, grown into regions of one height (0.4 m), each
                    kept to its own cells rather than boxed
Not observable from the near-vertical scan: windows, doors, facade relief, screen louvres, materials.

    williams_v1.py <out_dir>
"""
import sys
from shapely.geometry import box
from shapely.ops import unary_union
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model, LIME, UNIT

M = Model("/home/master/realsite/lod2/work/williams_hall")
OUT = sys.argv[1]
ZB = -3.5                                     # wall feet: 1 m under the lowest ground round it (624.38)
OUTL = M.outline
MAIN_Z = 11.07


def screen(u0, u1, v0, v1, t=0.3):
    """four walls of thickness t centred on the measured screen lines"""
    h = t / 2
    return unary_union([box(u0 - h, v0 - h, u1 + h, v0 + h), box(u0 - h, v1 - h, u1 + h, v1 + h),
                        box(u0 - h, v0 - h, u0 + h, v1 + h), box(u1 - h, v0 - h, u1 + h, v1 + h)])


SCR_W, SCR_E = screen(-31.75, -24.55, -5.9, 9.6), screen(24.65, 32.45, -5.8, 9.6)
PARAPETS = M.measured_parapets(OUTL)
PAR_ALL = unary_union([p for p, _, _ in PARAPETS])
INNER = OUTL.buffer(-1.0, join_style="mitre")
UNITS = M.detect_units(INNER, MAIN_Z, exclude=unary_union([PAR_ALL.buffer(0.25), SCR_W.buffer(0.3), SCR_E.buffer(0.3)]),
                       hmin=0.45, shape="cells", min_cells=2)


def build(m):
    m.prism(OUTL, MAIN_Z, ZB)
    for strip, top, roof in PARAPETS:
        m.prism(strip, top, roof - 0.05, roof=LIME)
    m.prism(SCR_W, 13.70, MAIN_Z - 0.05, roof=UNIT, wall=UNIT)
    m.prism(SCR_E, 13.65, MAIN_Z - 0.05, roof=UNIT, wall=UNIT)
    for b, top, base in UNITS:
        m.prism(b, top, base - 0.05, roof=UNIT, wall=UNIT)


if __name__ == "__main__":
    st = M.write(OUT, "williams", build)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m", "points_off_by_over_0.3m_pct", "points_off_by_over_1m_pct", "height_max_m_above_base")})
    print("objects on the roof", len(UNITS), sorted(((round(b.area, 1), t) for b, t, _ in UNITS), reverse=True)[:14])
    print("parapet runs", len(PARAPETS), sorted({t for _, t, _ in PARAPETS}))
