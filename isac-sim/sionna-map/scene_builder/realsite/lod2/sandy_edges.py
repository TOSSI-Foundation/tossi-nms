# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Sandy Hall wall lines from roof-height single returns (work/sandy_wide)."""
import json, math
import numpy as np
d = "/home/master/realsite/lod2/work/sandy_wide"
P = dict(np.load(d + "/points.npz")); A = json.load(open(d + "/axes.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]; c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s; v = (P["x"] - cx) * s + (P["y"] - cy) * c; z = P["z"] - A["ground_m"]
ok = P["cls"] != 7; single = ok & (P["nr"] == 1)
# canopy cells: 1 m cells where multi-returns are present above 9 m
cu, cv = np.floor(u), np.floor(v)
multi_hi = ok & (P["nr"] > 1) & (z > 9)
can = set(zip(cu[multi_hi].astype(int), cv[multi_hi].astype(int)))
notcan = np.array([(a, b) not in can for a, b in zip(cu.astype(int), cv.astype(int))])
R = single & (z > 11.5) & (z < 15.5) & notcan
def edge(name, sel, axis, side, bins):
    pts = []
    for a0, a1 in bins:
        k = sel & ((u if axis == "u" else v) >= a0) & ((u if axis == "u" else v) < a1)
        if k.sum() < 3: continue
        q = (v if axis == "u" else u)[k]
        pts.append(((a0 + a1) / 2, np.percentile(q, 99) if side > 0 else np.percentile(q, 1)))
    pts = np.array(pts)
    if len(pts) < 3: print(name, "too few"); return
    b, a = np.polyfit(pts[:, 0], pts[:, 1], 1); r = pts[:, 1] - (a + b * pts[:, 0])
    k = np.abs(r) < 0.5
    b, a = np.polyfit(pts[k, 0], pts[k, 1], 1); r = pts[:, 1] - (a + b * pts[:, 0])
    print(f"{name}: {'v' if axis == 'u' else 'u'} = {a:.2f} + {b:.4f}*{axis} ({math.degrees(math.atan(b)):+.2f} deg), resid std {np.std(r[np.abs(r) < 0.5]):.2f}, n bins {len(pts)}; "
          + " ".join(f"{p:.0f}:{q:.2f}" for p, q in pts))
U1 = [(x, x + 1) for x in range(-15, 13)]
edge("main north", R & (v < 9) & (u > -15), "u", +1, [(x, x + 1) for x in range(-14, 12)])
edge("main south W", R & (v > -7) & (u < -4), "u", -1, [(x, x + 1) for x in range(-15, -4)])
edge("main south E", R & (v > -7) & (u > -3), "u", -1, [(x, x + 1) for x in range(-3, 12)])
edge("east end", R & (u < 15) & (u > 5), "v", +1, [(y, y + 1) for y in range(-5, 6)])
edge("wing west", R & (u > -26), "v", -1, [(y, y + 1) for y in range(-1, 14)])
edge("wing north", R & (u < -14), "u", +1, [(x, x + 1) for x in range(-22, -16)])
edge("wing east (north of main)", R & (v > 8.5) & (u < -12), "v", +1, [(y, y + 1) for y in range(9, 14)])
edge("wing south", R & (u < -16) & (v > -4), "u", -1, [(x, x + 1) for x in range(-22, -16)])
edge("main west (south of wing)", R & (v < -1.5) & (u > -18), "v", -1, [(y, y + 1) for y in range(-5, -1)])
# heights
for nm, (u0, u1, v0, v1) in {"main interior": (-12, 9, -2, 4), "wing interior": (-21, -17, 1, 12)}.items():
    k = R & (u > u0) & (u < u1) & (v > v0) & (v < v1)
    print(f"{nm}: n={k.sum()} density {k.sum() / ((u1 - u0) * (v1 - v0)):.2f}/m2 z p10 {np.percentile(z[k],10):.2f} p50 {np.median(z[k]):.2f} p90 {np.percentile(z[k],90):.2f}")
k = R & (z > 13.5)
print("parapet-height returns (>13.5): z p10/50/90", np.percentile(z[k], [10, 50, 90]).round(2), "n", k.sum())
