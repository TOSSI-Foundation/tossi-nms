# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

import json, math, numpy as np
d = "/home/master/realsite/lod2/work/sandy_wide"
P = dict(np.load(d + "/points.npz")); A = json.load(open(d + "/axes.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]; c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s; v = (P["x"] - cx) * s + (P["y"] - cy) * c; z = P["z"] - A["ground_m"]
ok = P["cls"] != 7; nr = P["nr"]
def stats(nm, u0, u1, v0, v1):
    k = ok & (u > u0) & (u < u1) & (v > v0) & (v < v1); a = (u1 - u0) * (v1 - v0)
    hi = k & (z > 11.5) & (z < 15.5); mid = k & (z > 3.5) & (z < 11.5); lo = k & (z < 3.5)
    f = lambda m: np.mean(nr[m] == 1) if m.any() else 0
    q = np.percentile(z[hi], [10, 50, 90]).round(2) if hi.sum() > 3 else None
    print(f"{nm:36s} roof-h {hi.sum() / a:4.2f}/m2 single {f(hi):.2f} | mid {mid.sum() / a:4.2f}/m2 single {f(mid):.2f} | low {lo.sum() / a:4.2f}/m2 | z {q}")
stats("main roof (known building)", -12, 9, -2, 5)
stats("wing? u-21..-14 v 9..14", -21, -14, 9, 14)
stats("wing? u-21..-15.5 v 4..8.5", -21, -15.5, 4, 8.5)
stats("canopy u-22..-15 v -1..3", -22, -15, -1, 3)
stats("tree SE u 6..16 v -11..-6", 6, 16, -11, -6)
stats("open ground u -8..8 v 10..15", -8, 8, 10, 15)
for nm, (u0, u1, v0, v1) in {"wing area": (-21, -14, 4, 14.5), "main roof": (-12, 9, -2, 5)}.items():
    k = ok & (nr == 1) & (u > u0) & (u < u1) & (v > v0) & (v < v1) & (z > 11) & (z < 15.5)
    X = np.c_[np.ones(k.sum()), u[k], v[k]]; cf = np.linalg.lstsq(X, z[k], rcond=None)[0]; r = z[k] - X @ cf
    print(f"{nm}: single roof-height returns plane-fit resid std {r.std():.2f} m, n={k.sum()}")
