#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""sandy_v2.py - Sandy Hall (VT 0101, OSM way 32953606), clean measured geometry.

v1 drew the roof as a height grid over a sparse scan and the parapets in 2 m chunks: bumpy. v2 is
built from crisp prisms. Heights in metres above 623.28 m NAVD88; LiDAR 2017 (sandy_meas.py,
sandy_edges.py on work/sandy_wide), outline as v1 checked it edge by edge (wall_check.py).

  body          u -15.3..11.35; north wall v 7.0; south wall v -3.6 west of u -7.5, -5.2 east of it
  roof          a very low hip, one pitch on every side (exact planes, the L-infinity skeleton of the plan):
                12.78 at the parapet's foot rising to 13.35 in the middle (v1's robust fit to height
                against distance from the walls)
  parapets      0.45 m thick, coping 13.52 (median of the parapet returns on all four sides 13.43-13.55,
                p90 13.57-13.61); crenellated as the user's street photograph shows (merlon 1.0 m, crenel
                0.5 m, 0.22 m deep - below what the 0.5 m scan can resolve)
  entrance      tower bay centred on the south front: u -5.0..-0.25, face v -5.9; its parapet 13.9 with
                merlons to 14.3 (returns 13.9 at its edges, 14.2-14.3 across its middle)
  east wing     the low connector east of u 11.35: its top a plane fitted to its returns (as v1)
Not modelled: the west area at roof height (u -21..-14, v 4..15): the scan there mixes flat single
returns with ground returns and tree returns - not resolvable as building; windows, the oriel.

    sandy_v2.py <out_dir>
"""
import sys
import numpy as np
from shapely.geometry import box, Polygon, LineString
from shapely.ops import unary_union
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model, STONE, LIME, ROOF

M = Model("/home/master/realsite/lod2/work/sandy_hall")
OUT = sys.argv[1]
ZB = -2.6
ROOF_EDGE, ROOF_TOP, COPING, PAR_T = 12.78, 13.35, 13.52, 0.45
CREN_DEPTH, MERLON, CRENEL = 0.22, 1.0, 0.5
TOWER = box(-5.0, -5.9, -0.25, -3.6)
T_PAR, T_MERLON = 13.9, 14.3
BODY = Polygon([(-15.3, -3.6), (-7.5, -3.6), (-7.5, -5.2), (11.35, -5.2), (11.35, 7.0), (-15.3, 7.0)])
CON = M.outline.intersection(box(11.35, -30, 40, 30)).difference(BODY)
k = M.hard & __import__("shapely").contains_xy(CON, M.u, M.v) & (M.z > 3) & (M.z < 9)
X = np.c_[M.u[k], M.v[k], np.ones(k.sum())]; c, *_ = np.linalg.lstsq(X, M.z[k], rcond=None)
for _ in range(3):
    r = M.z[k] - X @ c; kk = np.abs(r) < 0.4; c, *_ = np.linalg.lstsq(X[kk], M.z[k][kk], rcond=None)
CON_FZ = lambda u, v: float(c[2] + c[0] * u + c[1] * v)


def crenellate(m, ring_poly, t, base, top, depth, merlon, crenel, col=LIME):
    """a parapet of thickness t inside the edges of ring_poly: solid to top-depth, merlons above"""
    ext = list(ring_poly.exterior.coords)
    inner = ring_poly.buffer(-t, join_style="mitre")
    m.prism(ring_poly.difference(inner), top - depth, base, roof=col, wall=STONE)
    for a, b in zip(ext[:-1], ext[1:]):
        seg = LineString([a, b]); L = seg.length
        n = max(1, int((L + crenel) // (merlon + crenel)))
        pad = (L - (n * merlon + (n - 1) * crenel)) / 2
        for i in range(n):
            s0 = pad + i * (merlon + crenel); s1 = s0 + merlon
            p0, p1 = seg.interpolate(s0), seg.interpolate(s1)
            strip = LineString([p0, p1]).buffer(t, cap_style=2, single_sided=True)
            mer = strip.intersection(ring_poly.difference(inner).buffer(0.001))
            if mer.area > 0.01:
                m.prism(mer, top, top - depth, roof=col, wall=STONE)


import mapbox_earcut as earcut
from shapely.ops import polygonize
SEGS = list(zip(list(BODY.exterior.coords)[:-1], list(BODY.exterior.coords)[1:]))


def dinf(u, v):
    best = 1e9
    for (a0, b0), (a1, b1) in SEGS:
        if abs(b0 - b1) < 1e-9:
            dd = max(max(min(a0, a1) - u, 0.0, u - max(a0, a1)), abs(v - b0))
        else:
            dd = max(max(min(b0, b1) - v, 0.0, v - max(b0, b1)), abs(u - a0))
        best = min(best, dd)
    return best


DMAX = max(dinf(x, y) for x in np.arange(-15.3, 11.35, 0.05) for y in (0.9, 1.0, 1.1, 1.7, 1.8, 1.9))
fz = lambda u, v: ROOF_EDGE + (ROOF_TOP - ROOF_EDGE) * dinf(u, v) / DMAX


def cell_err(cpoly):
    pts = np.array(cpoly.exterior.coords)[:-1]; zz = np.array([fz(*q) for q in pts])
    A = np.c_[np.ones(len(pts)), pts]; cf = np.linalg.lstsq(A, zz, rcond=None)[0]
    w = float(np.abs(A @ cf - zz).max())
    for i, j, k_ in earcut.triangulate_float64(pts, np.array([len(pts)], np.uint32)).reshape(-1, 3):
        q = (pts[i] + pts[j] + pts[k_]) / 3; w = max(w, abs(fz(*q) - (cf[0] + cf[1] * q[0] + cf[2] * q[1])))
    return w


def roof_cells():
    R = 40.0
    xs = sorted({x for x, _ in BODY.exterior.coords}); ys = sorted({y for _, y in BODY.exterior.coords})
    lines = [LineString([(x, -R), (x, R)]) for x in xs] + [LineString([(-R, y), (R, y)]) for y in ys]
    lines += [LineString([((a + b) / 2, -R), ((a + b) / 2, R)]) for i, a in enumerate(xs) for b in xs[i + 1:]]
    lines += [LineString([(-R, (a + b) / 2), (R, (a + b) / 2)]) for i, a in enumerate(ys) for b in ys[i + 1:]]
    for x, y in BODY.exterior.coords:
        lines += [LineString([(x - R, y - R), (x + R, y + R)]), LineString([(x - R, y + R), (x + R, y - R)])]
    for _ in range(4):
        cells = [q for q in polygonize(unary_union(lines + [BODY.exterior])) if BODY.contains(q.representative_point())]
        bad = [q for q in cells if cell_err(q) > 1e-4]
        if not bad:
            return cells
        for q in bad:
            for x, y in list(q.exterior.coords)[:-1]:
                lines += [LineString([(x - R, y - R), (x + R, y + R)]), LineString([(x - R, y + R), (x + R, y - R)]),
                          LineString([(x, -R), (x, R)]), LineString([(-R, y), (R, y)])]
    return cells


CELLS = roof_cells()


def build(m):
    for q in CELLS:
        pts = np.array(q.exterior.coords)[:-1]
        for i, j, k_ in earcut.triangulate_float64(pts, np.array([len(pts)], np.uint32)).reshape(-1, 3):
            m.tri((*pts[i], fz(*pts[i])), (*pts[j], fz(*pts[j])), (*pts[k_], fz(*pts[k_])), ROOF, out=(0, 0, 1))
    ring = list(BODY.exterior.coords)[:-1]
    if not BODY.exterior.is_ccw:
        ring = ring[::-1]
    for (ua, va), (ub, vb) in zip(ring, ring[1:] + ring[:1]):
        z0 = max(ZB, m.zclip)
        m.quad((ua, va, z0), (ub, vb, z0), (ub, vb, ROOF_EDGE), (ua, va, ROOF_EDGE), STONE, out=(vb - va, -(ub - ua), 0.0))
    crenellate(m, BODY, PAR_T, ROOF_EDGE - 0.05, COPING, CREN_DEPTH, MERLON, CRENEL)
    m.prism(TOWER, T_PAR - 0.6, ZB, roof=ROOF, wall=STONE)
    crenellate(m, TOWER, PAR_T, T_PAR - 0.65, T_MERLON, T_MERLON - T_PAR, 1.0, 0.75)
    m.prism_fz(CON, CON_FZ, ZB, roof=ROOF)


if __name__ == "__main__":
    st = M.write(OUT, "sandy", build, check_region=unary_union([BODY, CON]))
    print({k_: st[k_] for k_ in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m",
                                 "points_off_by_over_0.3m_pct", "points_off_by_over_1m_pct", "height_max_m_above_base")})
    print("roof cells", len(CELLS), "worst non-planarity", round(max(cell_err(q) for q in CELLS), 6), "DMAX", round(DMAX, 2))
    print("connector plane z = %.2f %+.3f u %+.3f v" % (c[2], c[0], c[1]))
