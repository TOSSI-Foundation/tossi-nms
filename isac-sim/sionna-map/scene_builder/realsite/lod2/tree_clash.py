#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""tree_clash.py - which trees of a site interfere with its buildings (read-only).

Obstacles, in UTM 17N metres:
  - every measured building (site.json "detailed"): the plan footprint of its installed scene mesh
    (models/<bid>.ply - triangles projected and unioned), so porches, steps, bays count too
  - every other building: its outline from buildings.geojson (the flat parts a measured model
    replaces are left out - the mesh stands in for them)
For each tree: d = distance from its trunk to the nearest obstacle (negative = trunk inside one) and
its crown radius r. Writes clash.npz next to nothing - prints counts; tree_fix.py does the moving.

    tree_clash.py <site_dir>
"""
import json, sys, numpy as np
import shapely, trimesh
from shapely.geometry import shape, Polygon
from shapely.ops import unary_union, transform
from pyproj import Transformer

def obstacles(site):
    fwd = Transformer.from_crs(4326, 32617, always_xy=True)
    s = json.load(open(f"{site}/site.json")); det = s.get("detailed", [])
    hidden = set()
    for d in det: hidden.update(d.get("bids") or [d["bid"]])
    out = []
    for d in det:
        m = trimesh.load(f"{site}/{d['ply']}", process=False)
        cx, cy = fwd.transform(*d["anchor_lonlat"])
        V = m.vertices; F = m.faces
        tris = []
        for f in F:
            p = V[f][:, :2]
            a = 0.5 * abs((p[1, 0] - p[0, 0]) * (p[2, 1] - p[0, 1]) - (p[2, 0] - p[0, 0]) * (p[1, 1] - p[0, 1]))
            if a > 1e-4: tris.append(Polygon(p + [cx, cy]))
        out.append(("detailed", d["bid"], d["name"], unary_union(tris).buffer(0.05).buffer(-0.05)))
    g = json.load(open(f"{site}/buildings.geojson"))
    proj = lambda x, y, z=None: fwd.transform(x, y)
    flat = {}
    for f in g["features"]:
        p = f["properties"]
        if p["bid"] in hidden: continue
        flat.setdefault(p["bid"], []).append(transform(proj, shape(f["geometry"]).buffer(0)).buffer(0))
    for b, ps in flat.items():
        out.append(("flat", b, "", unary_union(ps)))
    return out

def trees_utm(site):
    fwd = Transformer.from_crs(4326, 32617, always_xy=True)
    t = json.load(open(f"{site}/trees.json"))
    lo = np.array([r[0] for r in t["trees"]]); la = np.array([r[1] for r in t["trees"]])
    x, y = fwd.transform(lo, la)
    return t, np.asarray(x), np.asarray(y), np.array([float(r[3]) for r in t["trees"]]), np.array([float(r[2]) for r in t["trees"]])

def signed_dist(geoms, tree_idx_geom, x, y):
    D = np.full(len(x), np.inf); which = np.full(len(x), -1)
    pts = shapely.points(x, y)
    tree = shapely.STRtree([g[3] for g in geoms])
    # candidates within 12 m
    pairs = tree.query(pts, predicate="dwithin", distance=12.0)
    for ti, gi in zip(*pairs):
        g = geoms[gi][3]
        d = shapely.distance(g.boundary, pts[ti])
        if shapely.contains(g, pts[ti]): d = -d
        if d < D[ti]: D[ti] = d; which[ti] = gi
    return D, which

if __name__ == "__main__":
    site = sys.argv[1]
    G = obstacles(site)
    t, x, y, r, h = trees_utm(site)
    D, W = signed_dist(G, None, x, y)
    print(f"obstacles: {sum(1 for g in G if g[0]=='detailed')} measured buildings, {sum(1 for g in G if g[0]=='flat')} other buildings; trees {len(x)}")
    inside = D < 0
    crown = (D >= 0) & (D < r)
    print(f"trunk inside a building: {inside.sum()}   crown reaching into a building (0 <= d < r): {crown.sum()}   clear: {(D >= r).sum()}")
    for lab, m in (("trunk inside", inside), ("crown overlap", crown)):
        if m.sum():
            print(f"  {lab}: d p10/50/90 {np.round(np.percentile(D[m], [10, 50, 90]), 2)}, crown r p50 {np.median(r[m]):.1f}, overlap (r-d) p50/p90 {np.round(np.percentile((r - D)[m], [50, 90]), 2)}")
    near_det = {}
    for i in np.nonzero(inside | crown)[0]:
        g = G[W[i]]
        if g[0] == "detailed": near_det[g[2]] = near_det.get(g[2], 0) + 1
    print("by measured building:", dict(sorted(near_det.items(), key=lambda kv: -kv[1])))
    np.savez_compressed("/tmp/claude_vt/clash.npz", D=D, W=W, r=r, h=h, x=x, y=y)
