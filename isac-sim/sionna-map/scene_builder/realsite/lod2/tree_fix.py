#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""tree_fix.py - move campus trees off the buildings (buildings are not touched).

    tree_fix.py <site_dir> [--dry]

Scope: the Virginia Tech campus - trees inside the campus area (every building of the VT register,
widened 50 m and closed 50 m so the gaps between buildings count) plus every tree of the VT campus
tree inventory (source 0). Trees elsewhere are left exactly as they are.
Obstacles: every building (tree_clash.obstacles: the measured meshes' footprints, porches and steps
included, and every other building's outline).
A campus tree is moved when its trunk is inside a building or its crown reaches into one
(distance to the nearest building < crown radius). It goes to the nearest spot - 24 directions,
0.25 m steps out to 6 m - where the crown clears every building by 0.3 m, not inside any building and
not within 1 m of another trunk. If no such spot exists within 6 m it takes the spot with the most
clearance (logged as partial). A trunk inside a building (a position error in the source)
may go up to 20 m; a crown-only overlap never more than 6 m. Height, crown, kind, species and source are kept; ground_m is
recomputed at the new spot (tree_ground.add_ground). Every move is logged to trees_moves.json with
the old and new position; trees.json is backed up first.
"""
import json, sys, time, shutil, math, numpy as np, shapely
from shapely.geometry import shape
from shapely.ops import unary_union, transform
from pyproj import Transformer
sys.path.insert(0, "/home/master/realsite/lod2")
sys.path.insert(0, "/home/master/madhav/sionna_platform/skyline/sionna-map/scene_builder/realsite")
from tree_clash import obstacles
from tree_ground import add_ground

site = sys.argv[1]; dry = "--dry" in sys.argv
fwd = Transformer.from_crs(4326, 32617, always_xy=True); inv = Transformer.from_crs(32617, 4326, always_xy=True)
G = obstacles(site)
allb = shapely.STRtree([g[3] for g in G])
g = json.load(open(f"{site}/buildings.geojson"))
vt = [transform(lambda x, y, z=None: fwd.transform(x, y), shape(f["geometry"]).buffer(0)).buffer(0) for f in g["features"] if f["properties"].get("in_vt_register")]
campus = unary_union([p.buffer(50) for p in vt]).buffer(50).buffer(-50)

t = json.load(open(f"{site}/trees.json")); rows = t["trees"]
lo = np.array([r_[0] for r_ in rows]); la = np.array([r_[1] for r_ in rows])
x, y = (np.asarray(a) for a in fwd.transform(lo, la))
R = np.array([float(r_[3]) for r_ in rows]); src = np.array([r_[5] for r_ in rows])
scope = shapely.contains_xy(campus, x, y) | (src == 0)
trunks = shapely.STRtree(shapely.points(x, y))

def clearance(px, py):
    """signed distance to the nearest building (negative inside)"""
    p = shapely.Point(px, py); best = 99.0
    for gi in allb.query(p, predicate="dwithin", distance=15.0):
        geo = G[gi][3]; d = geo.boundary.distance(p)
        if geo.contains(p): d = -d
        best = min(best, d)
    return best

def near_trunk(px, py, self_i):
    for j in trunks.query(shapely.Point(px, py), predicate="dwithin", distance=1.0):
        if j != self_i: return True
    return False

moves = []; partial = 0; n_check = 0
for i in np.nonzero(scope)[0]:
    d0 = clearance(x[i], y[i])
    need = R[i] + 0.3
    if d0 >= R[i]:                      # crown already clear
        continue
    n_check += 1
    best = None; fallback = (d0, x[i], y[i], 0.0)
    reach = 20.0 if d0 < 0 else 6.0               # a trunk inside a building is a position error: look further
    for step in np.arange(0.25, reach + 0.0001, 0.25):
        for k in range(24):
            a = 2 * math.pi * k / 24; px = x[i] + step * math.cos(a); py = y[i] + step * math.sin(a)
            c = clearance(px, py)
            if c > fallback[0] and c > 0 and not near_trunk(px, py, i):
                fallback = (c, px, py, step)
            if c >= need and not near_trunk(px, py, i):
                best = (c, px, py, step); break
        if best: break
    if best is None:
        if fallback[3] == 0.0: continue           # nothing better anywhere within 6 m
        best = fallback; partial += 1
    c, px, py, step = best
    nlo, nla = inv.transform(px, py)
    moves.append({"index": int(i), "from": [rows[i][0], rows[i][1]], "to": [round(nlo, 7), round(nla, 7)], "moved_m": round(step, 2),
                  "crown_r": R[i], "clearance_before_m": round(float(d0), 2), "clearance_after_m": round(float(c), 2),
                  "full": bool(c >= need), "source": int(src[i])})
    if not dry:
        rows[i][0], rows[i][1] = round(nlo, 7), round(nla, 7)

print(f"campus trees in scope {scope.sum()}; needing a move {n_check}; moved {len(moves)} "
      f"(fully clear {sum(m['full'] for m in moves)}, partial {partial}); "
      f"distance moved p50/p90/max {np.round(np.percentile([m['moved_m'] for m in moves], [50, 90, 100]), 2) if moves else '-'}")
if not dry and moves:
    stamp = time.strftime('%Y%m%d-%H%M%S')
    shutil.copyfile(f"{site}/trees.json", f"{site}/trees.json.bak-{stamp}")
    json.dump(t, open(f"{site}/trees.json", "w"), separators=(",", ":"))
    n_g, n_t = add_ground(site)
    json.dump({"made": stamp, "by": "tree_fix.py", "rule": "campus trees whose trunk is inside a building or whose crown reaches into one, moved to the nearest spot where the crown clears every building by 0.3 m (max 6 m)", "moves": moves},
              open(f"{site}/trees_moves{'_pass2' if __import__('os').path.exists(site + '/trees_moves.json') else ''}.json", "w"), indent=1)
    print(f"written: trees.json (backup trees.json.bak-{stamp}), trees_moves.json; ground_m recomputed for {n_g} of {n_t}")
