# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""gym_levels.py - War Memorial Gymnasium: the roof as distinct levels, in the building's axes.

Rotates the LiDAR into the axes from sections.py, grids single/first roof returns at 0.5 m (max z),
reports the height histogram's peaks (the roof levels) and draws a level map with a 2 m grid so
the outline of every level can be read off in (u, v).
"""
import json, math, sys
import numpy as np
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt
from shapely.geometry import shape

W = "/home/master/realsite/lod2/work/war_memorial_gym"
P = dict(np.load(f"{W}/points.npz")); A = json.load(open(f"{W}/axes.json")); F = json.load(open(f"{W}/footprint.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]; G0 = A["ground_m"]
c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s
v = (P["x"] - cx) * s + (P["y"] - cy) * c
z = P["z"] - G0
roof = (P["cls"] == 1) & (P["rn"] == 1)
gnd = P["cls"] == 2
print(f"G0 {G0}; roof pts {roof.sum()}, ground pts {gnd.sum()}; u {u.min():.1f}..{u.max():.1f} v {v.min():.1f}..{v.max():.1f}")
# footprint in axes
fp = shape(F["footprint"])
from shapely.affinity import translate, rotate
fpl = rotate(translate(fp, -cx, -cy), -A["angle_deg"], origin=(0, 0))
inside = np.array([fpl.contains(__import__("shapely").geometry.Point(a, b)) for a, b in zip(u, v)]) if False else None
import shapely
inside = shapely.contains_xy(fpl, u, v)
zr = z[roof & inside]
h, e = np.histogram(zr, bins=np.arange(-4, 22, 0.1))
pk = [(round(e[i] + 0.05, 2), int(h[i])) for i in range(1, len(h) - 1) if h[i] >= h[i - 1] and h[i] >= h[i + 1] and h[i] > 150]
print("roof height peaks (m above G0, count):", pk)
# grid
cell = 0.5
iu = np.floor((u - u.min()) / cell).astype(int); iv = np.floor((v - v.min()) / cell).astype(int)
G = np.full((iv.max() + 1, iu.max() + 1), np.nan)
m = roof
order = np.argsort(z[m])
G[iv[m][order], iu[m][order]] = z[m][order]
fig, ax = plt.subplots(figsize=(22, 20))
im = ax.imshow(G, origin="lower", extent=[u.min(), u.min() + G.shape[1] * cell, v.min(), v.min() + G.shape[0] * cell],
               cmap="nipy_spectral", vmin=-3, vmax=20, interpolation="nearest")
ax.plot(*fpl.exterior.xy, "k-", lw=1)
ax.set_xticks(np.arange(-64, 54, 2)); ax.set_yticks(np.arange(-50, 54, 2)); ax.tick_params(labelsize=6)
ax.grid(alpha=0.35, lw=0.5); plt.colorbar(im, ax=ax, label="m above G0", shrink=0.6)
ax.set_title("War Memorial Gym: highest first return per 0.5 m cell, building axes (u right, v up)")
plt.tight_layout(); plt.savefig(f"{W}/levels.png", dpi=60)
print("wrote levels.png")
