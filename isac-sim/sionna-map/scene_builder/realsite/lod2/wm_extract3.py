# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Line fits for the court walls and terrace edges, cenotaph size, plaza back edges, corner-wall centrelines."""
import json, math, sys
import numpy as np
d = sys.argv[1]
P = dict(np.load(f"{d}/points.npz")); A = json.load(open(f"{d}/axes.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]
c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s; v = (P["x"] - cx) * s + (P["y"] - cy) * c
z = P["z"] - A["ground_m"]; ok = P["cls"] != 7
PYL = [(-11.08, -1.95), (-10.22, 2.59), (-9.38, 7.22), (-8.26, 11.61), (7.64, -2.59), (7.06, 2.02), (6.44, 6.59), (5.95, 11.13)]
far = np.ones(len(u), bool)
for pu, pv in PYL:
    far &= np.hypot(u - pu, v - pv) > 1.5
def fit(V, U):
    b, a = np.polyfit(V, U, 1); r = U - (a + b * V)
    return a, b, r.std()
print("== low side walls (2.15 < z < 2.45), u = a + b v")
for side, sel in (("left", u < -5), ("right", u > 4)):
    k = ok & far & sel & (v > -2) & (v < 12) & (z > 2.15) & (z < 2.45) & (np.abs(u) < 13)
    a, b, sd = fit(v[k], u[k])
    # thickness from the across-spread of the points about the line (uniform: L = sqrt(12) * std)
    print(f"  {side}: n={k.sum()} centre u = {a:.3f} + {b:.4f} v  (angle {math.degrees(math.atan(b)):.2f} deg), "
          f"across spread std {sd:.3f} -> thickness {math.sqrt(12) * sd:.2f} m, top z median {np.median(z[k]):.3f}, v {v[k].min():.2f}..{v[k].max():.2f}")
print("== pylon centre lines")
for side, idx in (("left", range(4)), ("right", range(4, 8))):
    pv = np.array([PYL[i][1] for i in idx]); pu = np.array([PYL[i][0] for i in idx])
    a, b, sd = fit(pv, pu); print(f"  {side}: u = {a:.3f} + {b:.4f} v, residual std {sd:.3f}")
print("== deck inner edge (last 1.3<z<1.7 point before the low wall), per v")
for side, sgn in (("left", -1), ("right", 1)):
    pts = []
    for v0 in np.arange(-1.0, 11.6, 0.5):
        k = ok & far & (np.abs(v - v0) < 0.25) & (z > 1.3) & (z < 1.7) & (sgn * u > 2) & (np.abs(u) < 13)
        if k.sum(): pts.append((v0, (u[k].max() if sgn > 0 else u[k].min())))
    pts = np.array(pts); a, b, sd = fit(pts[:, 0], pts[:, 1])
    print(f"  {side}: u = {a:.3f} + {b:.4f} v (std {sd:.3f}, n={len(pts)})")
print("== back terrace: side parapet tops (1.5<z<1.9) and outer edges, v 12.4..17.2")
for side, sel in (("left", u < -4), ("right", u > 2)):
    k = ok & sel & (v > 12.4) & (v < 17.1) & (z > 1.5) & (z < 1.9) & (np.abs(u) < 10)
    a, b, sd = fit(v[k], u[k])
    print(f"  {side} parapet: n={k.sum()} centre u = {a:.3f} + {b:.4f} v  thickness {math.sqrt(12) * sd:.2f}  top {np.median(z[k]):.3f}")
    pts = []
    for v0 in np.arange(12.5, 17.01, 0.5):
        kk = ok & sel & (np.abs(v - v0) < 0.25) & (z > 0.8) & (z < 1.9) & (np.abs(u) < 10)
        if kk.sum(): pts.append((v0, u[kk].min() if side == "left" else u[kk].max()))
    pts = np.array(pts); a, b, sd = fit(pts[:, 0], pts[:, 1])
    print(f"  {side} outer edge: u = {a:.3f} + {b:.4f} v (std {sd:.3f})")
k = ok & (u > -6.5) & (u < 4.5) & (v > 16.5) & (v < 18.3) & (z > 1.5) & (z < 1.9)
print(f"  back parapet top {np.median(z[k]):.3f}, v {np.percentile(v[k], 2):.2f}..{np.percentile(v[k], 98):.2f}")
k = ok & (u > -6.5) & (u < 4.5) & (v > 12.6) & (v < 16.8) & (z > 0.8) & (z < 1.3)
print(f"  back terrace floor {np.median(z[k]):.3f}")
print("== cenotaph")
k = ok & (u > -3.5) & (u < 1) & (v > 8.5) & (v < 12.5) & (z > 2.5) & (z < 3.1)
t = math.radians(-2.25)
a_ = u[k] * math.cos(t) + v[k] * math.sin(t); b_ = -u[k] * math.sin(t) + v[k] * math.cos(t)
am, bm = (a_.min() + a_.max()) / 2, (b_.min() + b_.max()) / 2
print(f"  n={k.sum()} top {np.median(z[k]):.3f}; along {np.ptp(a_):.2f} (moment {math.sqrt(12 * a_.var(ddof=1)):.2f}) x across {np.ptp(b_):.2f} (moment {math.sqrt(12 * b_.var(ddof=1)):.2f}); "
      f"centre u {am * math.cos(t) - bm * math.sin(t):.2f} v {am * math.sin(t) + bm * math.cos(t):.2f}")
print("== plaza: back edges at the sides (z profile against v)")
for lo, hi in ((-15.2, -12.0), (-12.0, -10.5), (8.5, 10.0), (10.0, 11.8)):
    k = ok & (u > lo) & (u < hi) & (v > -4) & (v < 1.5)
    o = np.argsort(v[k])
    row = " ".join(f"{vv:.1f}:{zz:.2f}" for vv, zz in zip(v[k][o][::2], z[k][o][::2]))
    print(f"  u {lo}..{hi}: {row}")
print("== plaza front edge (first z>1.15 from the lawn, per u)")
for u0 in np.arange(-16, 16.1, 2):
    k = ok & (np.abs(u - u0) < 0.5) & (v > -12) & (v < -2) & (z < 1.9)
    o = np.argsort(v[k]); V, Z = v[k][o], z[k][o]
    j = np.flatnonzero(Z > 1.15)
    print(f"  u {u0:5.1f}: v {V[j[0]] if len(j) else float('nan'):6.2f}   lawn before it {np.median(Z[(V < (V[j[0]] if len(j) else 0) - 0.5)][-6:]) if len(j) else float('nan'):.2f}")
print("== corner walls (1.85 < z < 2.2): centreline by 1 m bins along their run")
for side, sel in (("left", (u < -14.5) & (u > -24)), ("right", (u > 11.5) & (u < 20))):
    k = ok & sel & (v > -8.5) & (v < 0) & (z > 1.85) & (z < 2.2)
    U, V = u[k], v[k]
    # order along the arc by angle about a centre behind the court
    th = np.arctan2(V - 5, U - (-1))
    o = np.argsort(th); U, V = U[o], V[o]
    L = np.r_[0, np.cumsum(np.hypot(np.diff(U), np.diff(V)))]
    print(f"  {side}: n={k.sum()}  top {np.median(z[k]):.3f}")
    for l0 in np.arange(0, L[-1] + 0.01, 1.0):
        q = (L >= l0) & (L < l0 + 1.0)
        if q.sum(): print(f"     ({U[q].mean():7.2f},{V[q].mean():6.2f})  n={q.sum()}")
    g = ok & (P["cls"] == 2) & sel & (v > -8.5) & (v < 0)
k = ok & (P["cls"] == 2) & (np.abs(u) < 12) & (v > -20) & (v < -11)
print(f"== Drillfield lawn in front (u +-12, v -20..-11): median z {np.median(z[k]):.3f} -> NAVD88 {np.median(P['z'][k]):.2f}")
