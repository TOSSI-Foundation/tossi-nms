# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Unbiased pylon size (pooled second moments: a uniformly sampled interval of length L has std L/sqrt(12)),
common orientation, and fine plans of the front corners and the back terrace."""
import json, math, sys
import numpy as np
from scipy.cluster.hierarchy import fcluster, linkage
d = sys.argv[1]
P = dict(np.load(f"{d}/points.npz")); A = json.load(open(f"{d}/axes.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]
c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s; v = (P["x"] - cx) * s + (P["y"] - cy) * c
z = P["z"] - A["ground_m"]; ok = P["cls"] != 7
m = ok & (u > -14) & (u < 10) & (v > -5) & (v < 14) & (z > 9) & (z < 11.5) & (P["nr"] == 1)
lab = fcluster(linkage(np.c_[u[m], v[m]], "single"), 1.0, "distance")
groups = [np.flatnonzero(lab == k) for k in range(1, lab.max() + 1) if (lab == k).sum() >= 4]
print("pylons:", len(groups))
best = None
for th in np.arange(-12, 12.01, 0.25):          # common orientation: minimise pooled across-variance
    t = math.radians(th)
    var = 0; n = 0
    for g in groups:
        a = (u[m][g]) * math.cos(t) + v[m][g] * math.sin(t); b = -(u[m][g]) * math.sin(t) + v[m][g] * math.cos(t)
        var += ((b - b.mean()) ** 2).sum(); n += len(g) - 1
    if best is None or var / n < best[1]:
        best = (th, var / n)
th = best[0]; t = math.radians(th)
print(f"common long-axis angle {th:.2f} deg from +u (min across-variance)")
sa = sb = 0; n = 0; rows = []
for g in groups:
    U, V = u[m][g], v[m][g]
    a = U * math.cos(t) + V * math.sin(t); b = -U * math.sin(t) + V * math.cos(t)
    sa += ((a - a.mean()) ** 2).sum(); sb += ((b - b.mean()) ** 2).sum(); n += len(g) - 1
    # centre = midpoint of the extent (more robust than mean for uniform samples)
    am, bm = (a.min() + a.max()) / 2, (b.min() + b.max()) / 2
    cu, cv = am * math.cos(t) - bm * math.sin(t), am * math.sin(t) + bm * math.cos(t)
    rows.append((cu, cv, len(g), np.ptp(a), np.ptp(b), np.median(z[m][g]), math.sqrt(12 * a.var(ddof=1)), math.sqrt(12 * b.var(ddof=1))))
L, W = math.sqrt(12 * sa / n), math.sqrt(12 * sb / n)
print(f"pooled size: length {L:.2f} m, thickness {W:.2f} m (n={n + len(groups)})")
for r in sorted(rows, key=lambda r: (r[0] > 0, r[1])):
    print(f"  centre ({r[0]:7.2f},{r[1]:6.2f}) n={r[2]:2d} range {r[3]:.2f} x {r[4]:.2f}  per-pylon moment size {r[6]:.2f} x {r[7]:.2f}  top {r[5]:.2f}")
# deck/back-terrace step and deck level
print("\n== deck level and the step down to the back terrace (u -6..4)")
q = ok & (u > -6) & (u < 4) & (v > -4) & (v < 11) & (z > 1.2) & (z < 1.9) & (P["cls"] == 1)
print(f"  front deck z: p10 {np.percentile(z[q], 10):.2f} median {np.median(z[q]):.2f} p90 {np.percentile(z[q], 90):.2f}")
q = ok & (u > -6) & (u < 4) & (v > 12.5) & (v < 17) & (z > 0.7) & (z < 1.3)
print(f"  back terrace z: p10 {np.percentile(z[q], 10):.2f} median {np.median(z[q]):.2f} p90 {np.percentile(z[q], 90):.2f}")
for u0 in np.arange(-6, 4.1, 2):
    q = ok & (np.abs(u - u0) < 0.6) & (v > 10.5) & (v < 13) & (z > 0.7) & (z < 1.9)
    V, Z = v[q], z[q]; o = np.argsort(V); V, Z = V[o], Z[o]
    hi_ = V[Z > 1.3]; lo_ = V[Z < 1.25]
    print(f"  u {u0:4.1f}: last z>1.3 at v {hi_.max() if len(hi_) else float('nan'):.2f}, first z<1.25 at v {lo_.min() if len(lo_) else float('nan'):.2f}")
print("\n== back-terrace side parapets (1.5 < z < 1.95, v > 11.8, |u| edges)")
q = ok & (v > 11.8) & (v < 18.2) & (z > 1.5) & (z < 1.95)
for side, sel in (("left", u < -4), ("right", u > 2)):
    k = q & sel
    if k.sum():
        for vv in np.arange(12, 18.1, 1.0):
            kk = k & (np.abs(v - vv) < 0.5)
            if kk.sum(): print(f"  {side} v~{vv:4.1f}: u {u[kk].min():6.2f}..{u[kk].max():6.2f}  n={kk.sum()}  z {np.median(z[kk]):.2f}")
print("\n== front zone: raised (z>1.15) extent per v row, and lawn z around")
for vv in np.arange(-10, -0.9, 0.5):
    k = ok & (np.abs(v - vv) < 0.25) & (u > -22) & (u < 20)
    o = np.argsort(u[k]); U, Z, C = u[k][o], z[k][o], P["cls"][k][o]
    hi_ = U[(Z > 1.15) & (Z < 1.9)]
    print(f"  v {vv:5.1f}: z>1.15 u {hi_.min() if len(hi_) else float('nan'):6.2f}..{hi_.max() if len(hi_) else float('nan'):6.2f}  "
          f"z at u=-1: {np.median(Z[np.abs(U + 1) < 1]):.2f}  at u=-12: {np.median(Z[np.abs(U + 12) < 0.7]) if (np.abs(U + 12) < 0.7).any() else float('nan'):.2f}  "
          f"at u=10: {np.median(Z[np.abs(U - 10) < 0.7]) if (np.abs(U - 10) < 0.7).any() else float('nan'):.2f}  bldg-class share {np.mean(C[np.abs(U + 1) < 3] == 1):.2f}")
print("\n== front-corner walls (1.85 < z < 2.2)")
for side, sel in (("left", u < -12), ("right", u > 9)):
    k = ok & sel & (v > -8) & (v < 1) & (z > 1.85) & (z < 2.2)
    print(f"  {side}: n={k.sum()} u {u[k].min():.2f}..{u[k].max():.2f} v {v[k].min():.2f}..{v[k].max():.2f} z med {np.median(z[k]):.2f}")
    for uu, vv, zz in sorted(zip(u[k], v[k], z[k]), key=lambda t: t[1]):
        print(f"     {uu:6.2f} {vv:6.2f} {zz:.2f}")
print("\n== ground just outside the walls (cls 2), by v")
for vv in np.arange(-4, 18.1, 2):
    for side, sel in (("L", u < -9), ("R", u > 6)):
        k = ok & (P["cls"] == 2) & sel & (np.abs(v - vv) < 1) & (np.abs(u) < 17)
        if k.sum(): print(f"  v {vv:5.1f} {side}: ground z median {np.median(z[k]):.2f} (n={k.sum()}, u {u[k].min():.1f}..{u[k].max():.1f})")
k = ok & (P["cls"] == 2) & (v > 18.3) & (v < 21) & (u > -8) & (u < 6)
print(f"  in front of the chapel facade (v 18.3..21): ground z median {np.median(z[k]):.2f} min {z[k].min():.2f} max {z[k].max():.2f}")
