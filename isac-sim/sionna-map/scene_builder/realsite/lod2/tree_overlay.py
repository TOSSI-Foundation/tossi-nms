# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""tree_overlay.py <out.png> <lon> <lat> [half_m] - our trees (crown circles) and building outlines over the
NAIP aerial photograph (USDA, public domain; 1 m/px, UTM 17N georeferenced) - for checking placement."""
import json, sys, numpy as np, rasterio
from rasterio.windows import from_bounds
from pyproj import Transformer
import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
from matplotlib.patches import Circle
from shapely.geometry import shape
from shapely.ops import transform
SITE = "/home/master/madhav/sionna_platform/skyline/backend/work/_sites/virginia-tech"
out, lon, lat = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]); H = float(sys.argv[4]) if len(sys.argv) > 4 else 130
fwd = Transformer.from_crs(4326, 32617, always_xy=True)
cx, cy = fwd.transform(lon, lat)
with rasterio.open("/home/master/realsite/vt/raw/naip.tif") as ds:
    print("naip crs", ds.crs, "res", ds.res)
    win = from_bounds(cx - H, cy - H, cx + H, cy + H, ds.transform)
    img = np.moveaxis(ds.read(window=win), 0, -1)
fig, ax = plt.subplots(figsize=(13, 13))
ax.imshow(img, extent=[cx - H, cx + H, cy - H, cy + H])
g = json.load(open(f"{SITE}/buildings.geojson"))
for f in g["features"]:
    p = transform(lambda x, y, z=None: fwd.transform(x, y), shape(f["geometry"]).buffer(0))
    if p.distance(__import__("shapely").geometry.Point(cx, cy)) > H * 1.5: continue
    for pg in getattr(p, "geoms", [p]):
        ax.plot(*pg.exterior.xy, color="magenta", lw=0.8)
t = json.load(open(f"{SITE}/trees.json"))
mv = {m["index"] for m in json.load(open(f"{SITE}/trees_moves.json"))["moves"]}
n = 0
for i, r in enumerate(t["trees"]):
    x, y = fwd.transform(r[0], r[1])
    if abs(x - cx) > H or abs(y - cy) > H: continue
    col = "yellow" if r[5] == 0 else "cyan"
    ax.add_patch(Circle((x, y), r[3], fill=False, ec=("red" if i in mv else col), lw=1.0))
    ax.plot(x, y, ".", ms=2, color=col); n += 1
ax.set_xlim(cx - H, cx + H); ax.set_ylim(cy - H, cy + H); ax.set_aspect("equal"); ax.set_xticks([]); ax.set_yticks([])
ax.set_title(f"NAIP + our trees ({n}): yellow = VT tree inventory, cyan = LiDAR canopy, red = moved this morning; magenta = building outlines")
plt.tight_layout(); plt.savefig(out, dpi=75); print("trees drawn", n)
