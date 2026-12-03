# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""edge_parapets.py <work_dir> - per edge of the surveyed outline: the roof just inside it and the parapet on it.

For every outline edge longer than 2 m (building axes; single-return points only, so canopy over
an edge stays out): the roof level is the median 2-5 m inside; the parapet top is the 90th
percentile of returns within 1.5 m inside the edge that stand > 0.25 m above that roof; the
parapet thickness is the inward extent of 0.25 m bins where such returns are at least a third of
all returns in the bin. Also the wall offset as in gym_edges (density edge of roof-height returns).
"""
import json, math, sys
import numpy as np
import shapely
from shapely.geometry import shape
from shapely.affinity import translate, rotate

W = sys.argv[1]
P = dict(np.load(f"{W}/points.npz")); A = json.load(open(f"{W}/axes.json")); F = json.load(open(f"{W}/footprint.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]; G0 = A["ground_m"]
c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s; v = (P["x"] - cx) * s + (P["y"] - cy) * c; z = P["z"] - G0
fpl = rotate(translate(shape(F["footprint"]), -cx, -cy), -A["angle_deg"], origin=(0, 0)).simplify(0.2)
hard = (P["cls"] == 1) & (P["nr"] == 1) & (z > 2)
co = np.array(fpl.exterior.coords)
if not fpl.exterior.is_ccw: co = co[::-1]
print(f"G0 {G0}")
print(" edge       from (u,v)         to (u,v)    len   roof  parapet_top  thick  wall_off   n")
for k in range(len(co) - 1):
    a, b = co[k], co[k + 1]; L = np.hypot(*(b - a))
    if L < 2: continue
    t = (b - a) / L; nrm = np.array([t[1], -t[0]])
    du, dv = u - a[0], v - a[1]
    along = du * t[0] + dv * t[1]; off = du * nrm[0] + dv * nrm[1]
    m = hard & (along > 0.5) & (along < L - 0.5) & (off > -5) & (off < 2)
    inn = m & (off < -2)
    if inn.sum() < 8:
        print(f"{k:4d} ({a[0]:6.1f},{a[1]:6.1f}) ({b[0]:6.1f},{b[1]:6.1f}) {L:6.1f}  no roof inside"); continue
    roof = float(np.median(z[inn]))
    band = m & (off > -1.5) & (off < 0.5)
    hi = band & (z > roof + 0.25)
    top = float(np.percentile(z[hi], 90)) if hi.sum() >= 4 else float("nan")
    bins = np.arange(-1.5, 0.51, 0.25); th = 0.0
    for b0 in bins[:-1]:
        kk = band & (off >= b0) & (off < b0 + 0.25)
        if kk.sum() and (z[kk] > roof + 0.25).mean() >= 1 / 3: th += 0.25
    mm = m & (np.abs(z - roof) < 1.5 + (top - roof if np.isfinite(top) else 0))
    hb, _ = np.histogram(off[mm], np.arange(-3, 2.01, 0.25)); din = hb[:8].mean()
    keep = np.nonzero(hb >= 0.35 * din)[0]; wall = -3 + 0.25 * (keep.max() + 1) if len(keep) else float("nan")
    print(f"{k:4d} ({a[0]:6.1f},{a[1]:6.1f}) ({b[0]:6.1f},{b[1]:6.1f}) {L:6.1f} {roof:6.2f}  {top:10.2f}  {th:5.2f}  {wall:+7.2f}  {m.sum():4d}")
