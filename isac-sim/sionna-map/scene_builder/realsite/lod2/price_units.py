# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Price Hall: rooftop objects above the hip roof (residual), the porch / stair / east-end structures."""
import json, math, sys
import numpy as np
from scipy.cluster.hierarchy import fcluster, linkage
d = "/home/master/realsite/lod2/work/price_hall"
P = dict(np.load(f"{d}/points.npz")); A = json.load(open(f"{d}/axes.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]
c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s; v = (P["x"] - cx) * s + (P["y"] - cy) * c
z = P["z"] - A["ground_m"]; hard = (P["cls"] != 7) & (P["nr"] == 1) & (P["cls"] != 2)
L, PV, W, w = 26.17, 12.07, 11.14, 9.54
def dinf(U, V):
    """L-infinity distance to the boundary of the symmetric H outline"""
    a, b = np.abs(U), np.abs(V)
    d = L - a                                                  # end walls
    pav = a >= PV
    d = np.minimum(d, np.where(pav, W - b, np.maximum(PV - a, W - b)))           # pavilion sides
    d = np.minimum(d, np.where(a <= PV, w - b, np.maximum(a - PV, np.abs(b - w))))  # middle sides
    d = np.minimum(d, np.where(b >= w, np.abs(a - PV), np.maximum(np.abs(a - PV), w - b)))  # notch walls
    return d
def prof(dd):
    return np.where(dd < 1.25, 15.68 + dd * (16.17 - 15.68) / 1.25, np.minimum(16.17 + 0.473 * (dd - 1.25), 19.25))
inside = (np.abs(u) < L - 0.3) & (np.abs(v) < np.where(np.abs(u) >= PV, W, w) - 0.3)
dd = dinf(u, v); r = z - prof(dd)
m = hard & inside
print(f"roof residual (hard, inside): median {np.median(r[m]):.3f}  p10 {np.percentile(r[m],10):.2f} p90 {np.percentile(r[m],90):.2f}")
for lo, hi in ((0, 0.6), (0.6, 1.25), (1.25, 3), (3, 5), (5, 7), (7, 7.7), (7.8, 12)):
    k = m & (dd >= lo) & (dd < hi) & (np.abs(r) < 0.6)
    print(f"  d {lo:4.1f}-{hi:4.1f}: z median {np.median(z[k]):.2f}  model {np.median(prof(dd[k])):.2f}  resid {np.median(r[k]):+.3f} n={k.sum()}")
q = m & (r > 0.4)
lab = fcluster(linkage(np.c_[u[q], v[q]], "single"), 0.9, "distance")
print("\n== objects above the roof (resid > 0.4 m), clusters >= 3 points")
for k in range(1, lab.max() + 1):
    g = lab == k
    if g.sum() < 3: continue
    U, V, Z, R, D = u[q][g], v[q][g], z[q][g], r[q][g], dd[q][g]
    print(f"  centre ({U.mean():6.2f},{V.mean():6.2f}) n={g.sum():3d} u {U.min():6.2f}..{U.max():6.2f} v {V.min():6.2f}..{V.max():6.2f} "
          f"top {Z.max():.2f} p50 {np.median(Z):.2f} above-roof {R.max():.2f} d {D.mean():.2f}")
print("\n== outside the outline, 0.3 m above ground or more")
o = (P["cls"] != 7) & ~inside & (np.abs(u) < L + 6) & (np.abs(v) < W + 7) & (z > 0.3) & (P["nr"] == 1)
o &= ~((np.abs(u) < L + 0.8) & (np.abs(v) < np.where(np.abs(u) >= PV - 0.8, W + 0.8, w + 0.8)))
lab = fcluster(linkage(np.c_[u[o], v[o]], "single"), 0.9, "distance")
for k in range(1, lab.max() + 1):
    g = lab == k
    if g.sum() < 4: continue
    U, V, Z = u[o][g], v[o][g], z[o][g]
    print(f"  centre ({U.mean():6.2f},{V.mean():6.2f}) n={g.sum():3d} u {U.min():6.2f}..{U.max():6.2f} v {V.min():6.2f}..{V.max():6.2f} z {np.percentile(Z,10):.2f}/{np.median(Z):.2f}/{Z.max():.2f} multi {np.mean(P['nr'][o][g]>1):.2f}")
print("\n== ground in front of the porch (v -17..-11, u -6..6): z by v")
for vv in np.arange(-17, -9.4, 0.5):
    k = (P["cls"] != 7) & (np.abs(u) < 6) & (np.abs(v - vv) < 0.25)
    if k.sum(): print(f"  v {vv:5.1f}: " + " ".join(f"{uu:.1f}:{zz:.2f}" for uu, zz in sorted(zip(u[k].round(1), z[k].round(2)))[::2]))
