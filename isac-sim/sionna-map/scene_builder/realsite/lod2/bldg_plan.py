# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""bldg_plan.py <work_dir> <out.png> <u0,u1,v0,v1> [zmin,zmax] - single-return roof points of one window of a
building, in its axes, coloured by height (m above G0), on a 1 m grid - for reading outlines off by eye."""
import json, math, sys
import numpy as np
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt
W, out = sys.argv[1], sys.argv[2]
u0, u1, v0, v1 = map(float, sys.argv[3].split(","))
zr = list(map(float, sys.argv[4].split(","))) if len(sys.argv) > 4 else None
P = dict(np.load(f"{W}/points.npz")); A = json.load(open(f"{W}/axes.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]
c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s; v = (P["x"] - cx) * s + (P["y"] - cy) * c; z = P["z"] - A["ground_m"]
m = (P["cls"] == 1) & (P["nr"] == 1) & (u > u0) & (u < u1) & (v > v0) & (v < v1)
fig, ax = plt.subplots(figsize=(max(6, (u1 - u0) * 0.42), max(4, (v1 - v0) * 0.42)))
sc = ax.scatter(u[m], v[m], c=z[m], s=14, cmap="nipy_spectral", vmin=zr[0] if zr else None, vmax=zr[1] if zr else None)
plt.colorbar(sc, ax=ax, shrink=0.7)
ax.set_xticks(np.arange(math.floor(u0), u1 + 1, 1)); ax.set_yticks(np.arange(math.floor(v0), v1 + 1, 1))
ax.tick_params(labelsize=6); ax.grid(alpha=0.4, lw=0.5); ax.set_aspect("equal")
plt.tight_layout(); plt.savefig(out, dpi=60)
