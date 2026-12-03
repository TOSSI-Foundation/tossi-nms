# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

import json, math, numpy as np
d = "/home/master/realsite/lod2/work/sandy_wide"
P = dict(np.load(d + "/points.npz")); A = json.load(open(d + "/axes.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]; c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s; v = (P["x"] - cx) * s + (P["y"] - cy) * c; z = P["z"] - A["ground_m"]
S = (P["cls"] != 7) & (P["nr"] == 1)
def q(nm, k):
    if k.sum() < 3: print(nm, "n", k.sum()); return
    print(f"{nm:40s} n={k.sum():4d} z p10 {np.percentile(z[k],10):.2f} p50 {np.median(z[k]):.2f} p90 {np.percentile(z[k],90):.2f} max {z[k].max():.2f} | u {u[k].min():.2f}..{u[k].max():.2f} v {v[k].min():.2f}..{v[k].max():.2f}")
q("north parapet band v 6.2..7.4, u -14..10", S & (v > 6.2) & (v < 7.4) & (u > -14) & (u < 10) & (z > 12))
q("south parapet W v -4.0..-3.2 u -15..-8", S & (v > -4.0) & (v < -3.2) & (u > -15) & (u < -8) & (z > 12))
q("south parapet E v -5.4..-4.6 u 2..11", S & (v > -5.4) & (v < -4.6) & (u > 2) & (u < 11) & (z > 12))
q("east parapet u 10.7..11.6", S & (u > 10.7) & (u < 11.6) & (v > -4.5) & (v < 6) & (z > 12))
q("west parapet u -15.6..-14.6", S & (u > -15.6) & (u < -14.6) & (v > -3) & (v < 6) & (z > 12))
q("tower? u -5..1 v -7..-4.4 z>12", S & (u > -5) & (u < 1) & (v > -7) & (v < -4.4) & (z > 12))
q("roof interior W u -14..-8 v -2..5", S & (u > -14) & (u < -8) & (v > -2) & (v < 5) & (z > 11) & (z < 14))
q("roof interior E u -6..10 v -3..5", S & (u > -6) & (u < 10) & (v > -3) & (v < 5) & (z > 11) & (z < 14))
q("roof units >13.9 interior", S & (u > -14) & (u < 10) & (v > -3) & (v < 5.5) & (z > 13.9))
# tower detail: 0.5 m grid of max z, u -7..4, v -8..-3
print("tower area max z (single), rows v, cols u -7..4 step .5")
for vv in np.arange(-3.5, -8.1, -0.5):
    row = []
    for uu in np.arange(-7, 4, 0.5):
        k = S & (u >= uu) & (u < uu + .5) & (v >= vv) & (v < vv + .5)
        row.append(f"{z[k].max():5.1f}" if k.any() else "    -")
    print(f"{vv:5.1f} " + " ".join(row))
k = (P["cls"] == 2) & (np.abs(u) < 14) & (v < -6) & (v > -10)
print("ground south median", np.median(z[k]).round(2), "north", np.median(z[(P["cls"] == 2) & (np.abs(u) < 14) & (v > 8) & (v < 12)]).round(2))
