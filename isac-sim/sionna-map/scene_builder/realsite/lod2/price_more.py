# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Price Hall details: pooled dormer shape, front stair, fire escape, west link (work/price_wide)."""
import json, math
import numpy as np
from scipy.cluster.hierarchy import fcluster, linkage
d = "/home/master/realsite/lod2/work/price_wide"
P = dict(np.load(f"{d}/points.npz")); A = json.load(open(f"{d}/axes.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]
c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s; v = (P["x"] - cx) * s + (P["y"] - cy) * c
z = P["z"] - A["ground_m"]; ok = P["cls"] != 7; hard = ok & (P["nr"] == 1)
# dormers: (centre along wall, wall: 'v-'/'v+' side with face at v=-/+w|W, or 'u-'/'u+' end)
SIDE = [(-19.3, -11.14), (-8.9, -9.54), (-0.1, -9.54), (8.5, -9.54), (18.9, -11.14),
        (-19.3, 11.14), (-5.4, 9.54), (5.8, 9.54), (18.95, 11.14)]
END = [(-26.17, -3.0), (-26.17, 3.1), (26.17, -3.2), (26.17, 3.3)]
rows = []
for a0, wall in SIDE:
    k = hard & (np.abs(u - a0) < 2.6) & (np.sign(v) == np.sign(wall)) & (np.abs(v) > np.abs(wall) - 7)
    rows.append(np.c_[u[k] - a0, np.abs(wall) - np.abs(v[k]), z[k]])
for wall, b0 in END:
    k = hard & (np.abs(v - b0) < 2.6) & (np.sign(u) == np.sign(wall)) & (np.abs(u) > 26.17 - 7)
    rows.append(np.c_[v[k] - b0, 26.17 - np.abs(u[k]), z[k]])
R = np.vstack(rows)
roof = lambda n: np.where(n < 1.25, 15.68 + n * 0.392, np.minimum(16.17 + 0.473 * (n - 1.25), 19.17))
res = R[:, 2] - roof(R[:, 1])
print("pooled dormers: max z by (lateral |a| bin, depth n bin); '.' = roof (resid<0.25)")
abins = np.arange(0, 2.61, 0.25); nbins = np.arange(0.5, 6.51, 0.5)
print("   n:  " + " ".join(f"{n:5.1f}" for n in nbins))
for a in abins:
    line = []
    for n in nbins:
        k = (np.abs(np.abs(R[:, 0]) - a - 0.125) < 0.125) & (np.abs(R[:, 1] - n - 0.25) < 0.25)
        if not k.any(): line.append("    -"); continue
        zz = np.percentile(R[k, 2], 90); line.append(f"{zz:5.2f}" if np.median(res[k]) > 0.25 else "    .")
    print(f" |a|{a:4.2f}: " + " ".join(line))
print("\n== fire escape (u 26.5..30): z histogram of hard returns")
k = hard & (u > 26.4) & (u < 30) & (np.abs(v) < 4)
h, e = np.histogram(z[k], bins=np.arange(-1, 17, 0.5)); print("  " + " ".join(f"{e[i]:.1f}:{h[i]}" for i in range(len(h)) if h[i]))
print(f"  extent u {u[k & (z > 2)].min():.2f}..{u[k & (z > 2)].max():.2f} v {v[k & (z > 2)].min():.2f}..{v[k & (z > 2)].max():.2f}")
print("\n== front of the porch (v < -10.3, |u| < 7): points above 0.3 m by cell (u,v,zmax)")
k = ok & (v < -10.3) & (v > -20) & (np.abs(u) < 7) & (z > 0.2)
g = {}
for uu, vv, zz in zip(u[k], v[k], z[k]):
    key = (round(uu * 2) / 2, round(vv * 2) / 2); g[key] = max(g.get(key, -9), zz)
for vv in sorted({k_[1] for k_ in g}, reverse=True):
    print(f"  v {vv:5.1f}: " + " ".join(f"{uu:+.1f}:{g[(uu, vv)]:.1f}" for uu in sorted(x for x, y in g if y == vv)))
k = ok & (P["cls"] == 2) & (v < -12.6) & (v > -20) & (np.abs(u) < 8)
print(f"  ground there: median {np.median(z[k]):.2f} (n={k.sum()})")
print("\n== west side (u < -26.4): hard returns above 2 m, clustered")
k = hard & (u < -26.4) & (u > -42) & (np.abs(v) < 16) & (z > 2)
lab = fcluster(linkage(np.c_[u[k], v[k]], "single"), 1.0, "distance")
for i in range(1, lab.max() + 1):
    q = lab == i
    if q.sum() < 4: continue
    print(f"  ({u[k][q].mean():6.2f},{v[k][q].mean():6.2f}) n={q.sum():3d} u {u[k][q].min():.2f}..{u[k][q].max():.2f} v {v[k][q].min():.2f}..{v[k][q].max():.2f} z {np.percentile(z[k][q],10):.2f}/{np.median(z[k][q]):.2f}/{z[k][q].max():.2f}")
