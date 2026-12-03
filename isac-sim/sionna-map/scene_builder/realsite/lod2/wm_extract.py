# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Numbers for the War Memorial court: each pylon's top (extent, orientation, height), the low side walls,
the cenotaph, and the deck outline (runs of deck-level points per slice). Heights relative to axes ground_m."""
import json, math, sys
import numpy as np
from scipy.spatial import cKDTree
from scipy.cluster.hierarchy import fcluster, linkage
d = sys.argv[1]
P = dict(np.load(f"{d}/points.npz")); A = json.load(open(f"{d}/axes.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]
c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s; v = (P["x"] - cx) * s + (P["y"] - cy) * c
z = P["z"] - A["ground_m"]; ok = P["cls"] != 7
court = ok & (u > -16) & (u < 14) & (v > -8) & (v < 20)
xy = np.c_[u[ok], v[ok]]
nn = cKDTree(xy).query(xy, k=2)[0][:, 1]
print(f"point spacing: median nearest neighbour {np.median(nn):.2f} m, density {ok.sum() / (np.ptp(u[ok]) * np.ptp(v[ok])):.1f}/m2 (bbox)")

print("\n== pylon tops (z > 9, single return)")
m = court & (z > 9) & (P["nr"] == 1)
lab = fcluster(linkage(np.c_[u[m], v[m]], "single"), 1.0, "distance")
pyl = []
for k in range(1, lab.max() + 1):
    q = lab == k
    if q.sum() < 4: continue
    U, V, Z = u[m][q], v[m][q], z[m][q]
    C = np.cov(np.c_[U, V].T); w, e = np.linalg.eigh(C); ax_ = e[:, 1]
    th = math.degrees(math.atan2(ax_[1], ax_[0])) % 180
    a = (U - U.mean()) * ax_[0] + (V - V.mean()) * ax_[1]; b = -(U - U.mean()) * ax_[1] + (V - V.mean()) * ax_[0]
    pyl.append((U.mean(), V.mean()))
    print(f"  centre ({U.mean():6.2f},{V.mean():6.2f}) n={q.sum():3d}  u {U.min():6.2f}..{U.max():6.2f}  v {V.min():6.2f}..{V.max():6.2f}  "
          f"long-axis {th:5.1f} deg  extent along {np.ptp(a):.2f} across {np.ptp(b):.2f}  top p50 {np.median(Z):.2f} max {Z.max():.2f} min {Z.min():.2f}")
# side returns: points hitting the pylon faces (between deck+0.3 and top-0.3) within 1.8 m of a pylon centre
print("\n== points on pylon faces (2.2 < z < 10.6) near each pylon")
for pu, pv in sorted(pyl, key=lambda t: (t[0] > 0, t[1])):
    q = ok & (np.hypot(u - pu, v - pv) < 2.0) & (z > 2.2) & (z < 10.6)
    if q.sum():
        print(f"  ({pu:6.2f},{pv:6.2f}) n={q.sum():3d} u {u[q].min():6.2f}..{u[q].max():6.2f}  v {v[q].min():6.2f}..{v[q].max():6.2f}  z {np.sort(z[q]).round(1)[:12]}")

print("\n== low wall / bench returns (1.85 < z < 3.2), not within 1.6 m of a pylon or the cenotaph area")
q = court & (z > 1.85) & (z < 3.2)
far = np.ones(q.sum(), bool)
for pu, pv in pyl:
    far &= np.hypot(u[q] - pu, v[q] - pv) > 1.6
for uu, vv, zz, nr in sorted(zip(u[q][far], v[q][far], z[q][far], P["nr"][q][far]), key=lambda t: (t[0] > -1.5, t[1])):
    print(f"   u {uu:6.2f} v {vv:6.2f} z {zz:5.2f} nr {nr}")

print("\n== deck runs: for each v slice (0.5 m), the contiguous run of 0.9 < z < 1.95 through u=-1")
for v0 in np.arange(-8, 19.01, 1.0):
    q = ok & (np.abs(v - v0) < 0.35) & (u > -22) & (u < 20)
    o = np.argsort(u[q]); U, Z = u[q][o], z[q][o]
    i = np.argmin(np.abs(U + 1))
    def run(step):
        j = i
        while 0 <= j + step < len(U) and (0.9 < Z[j + step] < 1.95 or Z[j + step] > 8) and abs(U[j + step] - U[j]) < 1.6:
            j += step
        nxt = Z[j + step] if 0 <= j + step < len(U) else float("nan")
        return U[j], nxt
    lo, zlo = run(-1); hi, zhi = run(1)
    print(f"  v {v0:5.1f}: deck u {lo:6.2f} .. {hi:6.2f}   beyond: left z {zlo:5.2f}  right z {zhi:5.2f}")
print("\n== back edge: for each u slice, last deck-level point in v and the first point beyond")
for u0 in np.arange(-8, 6.01, 1.0):
    q = ok & (np.abs(u - u0) < 0.35) & (v > 8) & (v < 24)
    o = np.argsort(v[q]); V, Z = v[q][o], z[q][o]
    k = np.flatnonzero(Z > 0.5)
    if not len(k): continue
    last = k.max()
    print(f"  u {u0:5.1f}: last raised point v {V[last]:6.2f} z {Z[last]:.2f};  z>1.55 (coping) v: {V[(Z > 1.55) & (Z < 2.0) & (V > 15)].round(2)};  "
          f"next v {V[last + 1] if last + 1 < len(V) else float('nan'):6.2f} z {Z[last + 1] if last + 1 < len(V) else float('nan'):.2f}")
