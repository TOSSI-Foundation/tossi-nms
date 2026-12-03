# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""wall_check.py <work_dir> '<polygon as [[u,v],...]>' [zroof] - for each edge of a candidate outline, where the
LiDAR puts that wall: the offset (outward +) at which hard returns above zroof stop, within +-3 m, as
the last 0.25 m bin outward holding >= 35% of the density inside. Used to place walls the survey
outline has wrong."""
import json, sys, numpy as np
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model
from shapely.geometry import Polygon
from shapely.geometry.polygon import orient
M = Model(sys.argv[1]); poly = orient(Polygon(json.loads(sys.argv[2])), 1.0)
zr = float(sys.argv[3]) if len(sys.argv) > 3 else 5.0
co = np.array(poly.exterior.coords)
for k in range(len(co) - 1):
    a, b = co[k], co[k + 1]; L = np.linalg.norm(b - a); d = (b - a) / L; n_out = np.array([d[1], -d[0]])
    du, dv = M.u - a[0], M.v - a[1]; along = du * d[0] + dv * d[1]; off = du * n_out[0] + dv * n_out[1]
    m = M.hard & (M.z > zr) & (along > 0.5) & (along < L - 0.5) & (off > -3) & (off < 3)
    h, e = np.histogram(off[m], np.arange(-3, 3.01, 0.25)); din = h[:8].mean() if h[:8].sum() else 0
    keep = np.nonzero(h >= 0.35 * din)[0] if din else []
    w = e[keep.max() + 1] if len(keep) else float("nan")
    print(f"edge {k} ({a[0]:6.1f},{a[1]:6.1f})->({b[0]:6.1f},{b[1]:6.1f}) len {L:5.1f}  n {m.sum():4d}  wall at {w:+.2f} m (outward +)")
