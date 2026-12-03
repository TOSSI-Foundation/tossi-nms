# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Plan of the War Memorial court: single-return (hard) points coloured by height, multi-return (trees) grey."""
import json, math, sys
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from shapely.geometry import Polygon
d, outp = sys.argv[1], sys.argv[2]
win = json.loads(sys.argv[3]) if len(sys.argv) > 3 else [-30, 30, -25, 30]
zr = json.loads(sys.argv[4]) if len(sys.argv) > 4 else [624, 641]
P = dict(np.load(f"{d}/points.npz")); A = json.load(open(f"{d}/axes.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]
c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s; v = (P["x"] - cx) * s + (P["y"] - cy) * c
z = P["z"]
w = (u > win[0]) & (u < win[1]) & (v > win[2]) & (v < win[3])
hard = w & (P["nr"] == 1) & (P["cls"] != 7)
soft = w & (P["nr"] > 1)
fig, ax = plt.subplots(1, 2, figsize=(22, 11))
for a, sel, t in ((ax[0], hard, "single-return points"), (ax[1], soft, "multi-return points")):
    o = np.argsort(z[sel])
    sc = a.scatter(u[sel][o], v[sel][o], c=z[sel][o], s=7, cmap="nipy_spectral", vmin=zr[0], vmax=zr[1])
    xs, ys = Polygon(A["footprint_local"]).exterior.xy; a.plot(xs, ys, "k-", lw=0.7)
    a.set_xlim(win[0], win[1]); a.set_ylim(win[2], win[3]); a.set_aspect("equal")
    a.set_xticks(np.arange(win[0], win[1] + 1, 2)); a.set_yticks(np.arange(win[2], win[3] + 1, 2))
    a.tick_params(labelsize=7); a.grid(alpha=0.3); plt.colorbar(sc, ax=a, fraction=0.03); a.set_title(t)
plt.tight_layout(); plt.savefig(outp, dpi=60)
