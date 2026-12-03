# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""gym_sect.py - numeric LiDAR sections of the War Memorial Gymnasium in its own axes.

    gym_sect.py '<json list of sections>'
Each section: {"name", "axis": "u"|"v" (the axis it runs along), "lo", "hi" (band on the other
axis), "from", "to", "step"}. Prints, per step bin, the count and the 10/50/90th percentile height
(m above G0) of single-return roof points (class 1, nr == 1).
"""
import json, math, sys
import numpy as np
W = "/home/master/realsite/lod2/work/war_memorial_gym"
P = dict(np.load(f"{W}/points.npz")); A = json.load(open(f"{W}/axes.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]; G0 = A["ground_m"]
c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s; v = (P["x"] - cx) * s + (P["y"] - cy) * c; z = P["z"] - G0
hard = (P["cls"] == 1) & (P["nr"] == 1)
for S in json.loads(sys.argv[1]):
    a, o = (u, v) if S["axis"] == "u" else (v, u)
    m = hard & (o >= S["lo"]) & (o <= S["hi"])
    out = []; print(f"== {S['name']}: along {S['axis']}, other axis {S['lo']}..{S['hi']}")
    for x in np.arange(S["from"], S["to"], S["step"]):
        k = m & (a >= x) & (a < x + S["step"])
        if k.sum() == 0: out.append(f"{x:g}:-"); continue
        q = np.percentile(z[k], [10, 50, 90])
        out.append(f"{x:g}:{q[1]:.2f}")
    print("  " + "  ".join(out))
