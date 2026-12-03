# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Burruss Hall in its own axes at 0.4 m: highest roof return per cell, ground returns inside
the outline (courtyards / light wells), and point density - to see what is roof, what is open."""
import json, math, sys
import numpy as np
from shapely.geometry import shape, Polygon
from shapely import contains_xy
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

d = sys.argv[1]
P = dict(np.load(f"{d}/points.npz"))
A = json.load(open(f"{d}/axes.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]; g0 = A["ground_m"]
c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s
v = (P["x"] - cx) * s + (P["y"] - cy) * c
z = P["z"] - g0
fpl = Polygon(A["footprint_local"])
ins = contains_xy(fpl, u, v)
res = 0.4
u0, v0, u1, v1 = fpl.bounds
W, H = int((u1 - u0) / res) + 2, int((v1 - v0) / res) + 2
def grid(sel, val, agg):
    img = np.full((H, W), np.nan)
    ci = ((u[sel] - u0) / res).astype(int); ri = ((v1 - v[sel]) / res).astype(int)
    if agg == "max":
        o = np.argsort(val[sel]); img[ri[o], ci[o]] = val[sel][o]
    else:
        cnt = np.zeros((H, W)); np.add.at(cnt, (ri, ci), 1); img = np.where(cnt > 0, cnt, np.nan)
    return img
roof = grid(ins & (P["cls"] == 1), z, "max")
gnd = grid(ins & (P["cls"] == 2), z, "max")
dens = grid(ins, z, "count")
print("inside points", ins.sum(), "ground inside", (ins & (P["cls"] == 2)).sum(),
      "ground-inside z median", np.nanmedian(z[ins & (P["cls"] == 2)]).round(2))
fig, axs = plt.subplots(1, 3, figsize=(24, 7))
ext = [u0, u0 + W * res, v1 - H * res, v1]
im = axs[0].imshow(roof, cmap="nipy_spectral", vmin=0, vmax=30, extent=ext); plt.colorbar(im, ax=axs[0])
axs[0].set_title("roof (class 1) max height, m")
axs[1].imshow(gnd, cmap="viridis", extent=ext); axs[1].set_title("ground returns INSIDE the outline (open courts)")
im = axs[2].imshow(dens, cmap="magma", vmin=0, vmax=6, extent=ext); plt.colorbar(im, ax=axs[2])
axs[2].set_title("returns per 0.4 m cell")
for a in axs:
    xs, ys = fpl.exterior.xy; a.plot(xs, ys, "c-", lw=0.6)
    a.set_xticks(range(-55, 55, 5)); a.set_yticks(range(-40, 40, 5)); a.grid(alpha=0.25); a.tick_params(labelsize=7)
plt.tight_layout(); plt.savefig(f"{d}/axes_inspect.png", dpi=75)
