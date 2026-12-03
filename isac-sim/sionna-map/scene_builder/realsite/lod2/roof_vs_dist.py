# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""roof_vs_dist.py <work_dir> - is the roof a hip (same pitch every side)? Height of the hard roof returns
against their distance in from the nearest outline edge, binned, for the whole roof and for each
side the nearest edge faces (by the edge's direction in the building axes)."""
import sys
import numpy as np
import shapely
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model
from shapely.geometry.polygon import orient
M = Model(sys.argv[1])
pg = orient(M.outline.simplify(0.2), 1.0)
co = np.array(pg.exterior.coords)
segs = [(co[k], co[k + 1]) for k in range(len(co) - 1) if np.linalg.norm(co[k + 1] - co[k]) > 0.5]
m = M.hard & shapely.contains_xy(pg, M.u, M.v) & (M.z > 5)
P = np.c_[M.u[m], M.v[m]]; Z = M.z[m]
D = np.full(len(P), np.inf); side = np.zeros(len(P), "U2")
for a, b in segs:
    ab = b - a; t = np.clip(((P - a) @ ab) / (ab @ ab), 0, 1); q = a + t[:, None] * ab
    d = np.hypot(*(P - q).T)
    nd = np.array([ab[1], -ab[0]]) / np.linalg.norm(ab)       # outward normal of a CCW ring
    lab = ("+u" if nd[0] > 0.7 else "-u" if nd[0] < -0.7 else "+v" if nd[1] > 0.7 else "-v" if nd[1] < -0.7 else "xx")
    better = d < D; D[better] = d[better]; side[better] = lab
for name, sel in [("all", np.ones(len(D), bool))] + [(s, side == s) for s in ("+v", "-v", "+u", "-u")]:
    out = []
    for x in np.arange(0, 13, 0.5):
        k = sel & (D >= x) & (D < x + 0.5)
        if k.sum() >= 8: out.append(f"{x:.1f}:{np.median(Z[k]):.2f}")
    print(f"{name:4s} n {sel.sum():5d}  " + "  ".join(out))
