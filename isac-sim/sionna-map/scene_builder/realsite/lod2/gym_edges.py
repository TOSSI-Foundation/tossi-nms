# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""gym_edges.py - where the LiDAR puts each outer wall of the War Memorial Gymnasium, against the survey outline.

For every edge of the surveyed outline (building axes, > 4 m long): single-return roof points
(class 1, nr == 1 - hard surfaces; canopy gives multiple returns) within 3 m of the edge and
within 1.5 m of the roof height just inside it. The wall is where their density falls below
35 % of the density inside: the last 0.25 m bin outward that still holds that much.
Positive offset = the LiDAR roof extends outside the outline.
"""
import json, math
import numpy as np
import shapely
from shapely.geometry import shape
from shapely.affinity import translate, rotate

W = "/home/master/realsite/lod2/work/war_memorial_gym"
P = dict(np.load(f"{W}/points.npz")); A = json.load(open(f"{W}/axes.json")); F = json.load(open(f"{W}/footprint.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]; G0 = A["ground_m"]
c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s; v = (P["x"] - cx) * s + (P["y"] - cy) * c; z = P["z"] - G0
fpl = rotate(translate(shape(F["footprint"]), -cx, -cy), -A["angle_deg"], origin=(0, 0)).simplify(0.2)
roof = (P["cls"] == 1) & (P["nr"] == 1) & (z > 3)
co = np.array(fpl.exterior.coords)
if not fpl.exterior.is_ccw: co = co[::-1]
print(" edge       from (u,v)         to (u,v)    len     n   wall offset  roof z")
for k in range(len(co) - 1):
    a, b = co[k], co[k + 1]; L = np.hypot(*(b - a))
    if L < 4: continue
    t = (b - a) / L; nrm = np.array([t[1], -t[0]])
    du, dv = u - a[0], v - a[1]
    along = du * t[0] + dv * t[1]; off = du * nrm[0] + dv * nrm[1]
    m = roof & (along > 1) & (along < L - 1) & (np.abs(off) < 3)
    ins = m & (off < -0.5)
    if ins.sum() < 10:
        print(f"{k:4d} ({a[0]:6.1f},{a[1]:6.1f}) ({b[0]:6.1f},{b[1]:6.1f}) {L:6.1f}  no roof inside"); continue
    zin = float(np.median(z[ins]))
    mm = m & (np.abs(z - zin) < 1.5)
    bins = np.arange(-3, 3.01, 0.25); h, _ = np.histogram(off[mm], bins)
    dens_in = h[bins[:-1] < -0.5].mean()
    keep = np.nonzero(h >= 0.35 * dens_in)[0]
    edge = bins[keep.max() + 1] if len(keep) else float("nan")
    print(f"{k:4d} ({a[0]:6.1f},{a[1]:6.1f}) ({b[0]:6.1f},{b[1]:6.1f}) {L:6.1f} {mm.sum():5d} {edge:+12.2f} {zin:7.2f}")
