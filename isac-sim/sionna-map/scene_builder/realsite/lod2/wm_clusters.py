# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Find the free-standing objects above the War Memorial plaza and tell hard ones (pylons) from trees."""
import json, math, sys
import numpy as np
d = sys.argv[1]
P = dict(np.load(f"{d}/points.npz")); A = json.load(open(f"{d}/axes.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]
c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s; v = (P["x"] - cx) * s + (P["y"] - cy) * c
z = P["z"]
print("axes", A["angle_deg"], A["centre_utm"], "ground", A["ground_m"])
print("footprint_local", [(round(a, 1), round(b, 1)) for a, b in A["footprint_local"]])
# ground model: 1 m grid of min class-2 z, used to get heights above local ground
g = P["cls"] == 2
hi = (P["cls"] == 1) & (z > 632.0)
from scipy.cluster.hierarchy import fcluster, linkage
X = np.c_[u[hi], v[hi]]
lab = fcluster(linkage(X, "single"), 1.2, "distance")
print(f"{hi.sum()} points above 632 m in {lab.max()} clusters")
rows = []
for k in range(1, lab.max() + 1):
    m = lab == k
    if m.sum() < 4: continue
    uu, vv, zz = u[hi][m], v[hi][m], z[hi][m]
    nr = P["nr"][hi][m]; rn = P["rn"][hi][m]
    rows.append((uu.mean(), vv.mean(), m.sum(), uu.min(), uu.max(), vv.min(), vv.max(), np.percentile(zz, 50), zz.max(), zz.max() - zz.min(), (nr > 1).mean()))
rows.sort()
print(" u_mean v_mean    n   u-range        v-range       z_med  z_max  z_span multi_return_frac")
for r in rows:
    print(f"{r[0]:7.1f} {r[1]:6.1f} {r[2]:5d}  {r[3]:6.1f}..{r[4]:6.1f}  {r[5]:6.1f}..{r[6]:6.1f}  {r[7]:7.2f} {r[8]:7.2f} {r[9]:5.2f}  {r[10]:.2f}")
