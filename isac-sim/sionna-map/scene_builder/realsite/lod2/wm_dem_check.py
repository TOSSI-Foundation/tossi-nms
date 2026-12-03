# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Where the scene's site DEM meets the War Memorial mesh: DEM height along the model's outer walls
vs the mesh (both NAVD88), and what the DEM does under the deck."""
import json, math
import numpy as np
from pyproj import Transformer
SITE = "/home/master/madhav/sionna_platform/skyline/backend/work/_sites/virginia-tech"
A = json.load(open("/home/master/realsite/lod2/work/war_memorial/axes.json"))
d = np.load(f"{SITE}/dem.npz"); lons, lats, Z = d["lons"], d["lats"], d["z"]
inv = Transformer.from_crs(32617, 4326, always_xy=True)
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]
def dem(u, v):
    x = cx + u * math.cos(ang) - v * math.sin(ang); y = cy + u * math.sin(ang) + v * math.cos(ang)
    lo, la = inv.transform(x, y)
    i = np.searchsorted(lons, lo) - 1; j = np.searchsorted(lats, la) - 1
    return float(Z[j, i]) - A["ground_m"]
print("DEM step", (lons[1] - lons[0]) * 1e5, "e-5 deg")
for name, pts in [("outside the west facade (v 19)", [(u, 19.0) for u in (-6, -2, 2)]),
                  ("west side (u -12.5)", [(-12.5, v) for v in (0, 6, 12, 16)]),
                  ("east side (u 9)", [(9.0, v) for v in (0, 6, 12, 16)]),
                  ("under the deck", [(-1, v) for v in (0, 6, 12, 16)]),
                  ("front plaza / lawn", [(-1, v) for v in (-12, -8, -4)])]:
    print(f"  {name}: " + "  ".join(f"({u},{v}) {dem(u, v):.2f}" for u, v in pts))
