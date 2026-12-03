#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""canopy_trees.py - trees anywhere, from the Meta / WRI global 1 m canopy height map (Tolan et al. 2024).

The site model of Virginia Tech has a surveyed tree inventory; most places have none. This finds the trees in
the canopy height model (CHM) instead, the way trees are found in a LiDAR CHM: every local maximum of the
canopy at least MIN_H_M tall, at least WINDOW_M from a taller one, is a tree top - its
position, and its height read from the CHM. Its crown is the canopy around it: every canopy pixel goes to the
nearest top (within MAX_CROWN_M), and the crown radius is that area's equivalent circle. Tops on a building
footprint are dropped (the CHM can read roofs as canopy; a trunk cannot stand inside a building). The CHM gives
no species, so every tree is marked kind "B" (drawn and traced as broadleaf) and the file says so.

Source: s3://dataforgood-fb-data/forests/v1/alsgedi_global_v6_float/chm/<quadkey z9>.tif (EPSG:3857, ~1.19 m
pixels, metres; public, no sign-in). Buildings: the scene's own footprints (--buildings package.json), or the
Overture buildings PMTiles the map draws (--overture-release), or none (--no-buildings).

    python canopy_trees.py --bbox min_lon,min_lat,max_lon,max_lat --out trees.json \
        [--buildings package.json | --overture-release 2026-09-23.0 | --no-buildings] [--pad-m 10]
Writes trees.json in the site-model format (fields lon, lat, height_m, crown_radius_m, kind, source, species,
ground_m) and prints one JSON line {"ok", "trees", ...}.
"""
import argparse
import gzip
import json
import math
import sys
import urllib.error
import urllib.request

import numpy as np

CHM_URL = "https://dataforgood-fb-data.s3.amazonaws.com/forests/v1/alsgedi_global_v6_float/chm/{qk}.tif"
PMTILES_URL = "https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/{release}/buildings.pmtiles"
SOURCE = "Meta / WRI global canopy height map 2024 (1 m); tree tops found in it, species not known"
MIN_H_M = 3.0          # canopy lower than this is not counted as a tree (shrubs, hedges, model noise)
WINDOW_M = 2.0         # a top must be the highest point within this radius
# Chosen against Virginia Tech's surveyed trees (1 km x 1 km of campus, 3,861 trees in the site model): no smoothing
# and a 2 m window found 3,116 trees whose crowns cover the measured canopy (0.112 of 0.12 km2); 67% of them lie
# within 5 m of a surveyed tree; 32% of surveyed trees are found individually (crowns that touch merge seen from
# above). Heights read 3 m low at the median (the canopy map's own bias). Smoothing 1 px / 3 m found only 525.
MAX_CROWN_M = 8.0      # canopy farther than this from every top is left out of the crowns
R_EARTH = 6378137.0


def merc(lon, lat):
    lon, lat = np.asarray(lon, float), np.asarray(lat, float)
    return R_EARTH * np.radians(lon), R_EARTH * np.log(np.tan(np.pi / 4 + np.radians(lat) / 2))


def lonlat(x, y):
    x, y = np.asarray(x, float), np.asarray(y, float)
    return np.degrees(x / R_EARTH), np.degrees(2 * np.arctan(np.exp(y / R_EARTH)) - np.pi / 2)


def tile_xy(lon, lat, z):
    n = 2 ** z
    s = math.sin(math.radians(lat))
    return int((lon + 180.0) / 360.0 * n), int((0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * n)


def quadkey(x, y, z):
    q = ""
    for i in range(z, 0, -1):
        m = 1 << (i - 1)
        q += str((1 if x & m else 0) + (2 if y & m else 0))
    return q


def read_chm(bbox):
    """The CHM over bbox (lon/lat), mosaicked from the z9 tiles it touches: (heights [row, col], transform)."""
    import rasterio
    from rasterio.merge import merge
    from rasterio.windows import from_bounds
    x0, y0 = merc(bbox[0], bbox[1])
    x1, y1 = merc(bbox[2], bbox[3])
    tx0, ty1 = tile_xy(bbox[0], bbox[1], 9)
    tx1, ty0 = tile_xy(bbox[2], bbox[3], 9)
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY="3", GDAL_HTTP_RETRY_DELAY="2"):
        srcs = []
        for tx in range(tx0, tx1 + 1):
            for ty in range(ty0, ty1 + 1):
                url = CHM_URL.format(qk=quadkey(tx, ty, 9))
                try:
                    srcs.append(rasterio.open("/vsicurl/" + url))
                except rasterio.errors.RasterioIOError:
                    # Only a tile the bucket does not have (sea, no data) is "no canopy"; any other failure (the
                    # network) is an error, so nothing is cached and the next request tries again.
                    try:
                        urllib.request.urlopen(urllib.request.Request(url, method="HEAD"), timeout=30)
                    except urllib.error.HTTPError as e:
                        if e.code in (403, 404):
                            continue
                        raise
                    raise
        if not srcs:
            from rasterio.transform import from_origin
            px = 1.1943285669558747
            w, h = max(1, int((float(x1) - float(x0)) / px)), max(1, int((float(y1) - float(y0)) / px))
            return np.zeros((h, w), np.float32), from_origin(float(x0), float(y1), px, px)
        try:
            if len(srcs) == 1:
                ds = srcs[0]
                w = from_bounds(float(x0), float(y0), float(x1), float(y1), ds.transform).round_offsets().round_lengths()
                a = ds.read(1, window=w, boundless=True, fill_value=0)
                return a.astype(np.float32), ds.window_transform(w)
            a, tr = merge(srcs, bounds=(float(x0), float(y0), float(x1), float(y1)), nodata=0)
            return a[0].astype(np.float32), tr
        finally:
            for s in srcs:
                s.close()


def overture_buildings(bbox, release):
    """Building footprints (EPSG:3857 rings) from the Overture buildings PMTiles the map draws, over bbox."""
    import mapbox_vector_tile
    from pmtiles.reader import Reader
    url = PMTILES_URL.format(release=release)

    def get_bytes(offset, length):
        req = urllib.request.Request(url, headers={"Range": f"bytes={offset}-{offset + length - 1}"})
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.read()
    rd = Reader(get_bytes)
    z = min(14, int(rd.header()["max_zoom"]))
    tx0, ty1 = tile_xy(bbox[0], bbox[1], z)
    tx1, ty0 = tile_xy(bbox[2], bbox[3], z)
    rings = []
    world = 2 * math.pi * R_EARTH
    for tx in range(tx0, tx1 + 1):
        for ty in range(ty0, ty1 + 1):
            data = rd.get(z, tx, ty)
            if not data:
                continue
            if data[:2] == b"\x1f\x8b":
                data = gzip.decompress(data)
            layers = mapbox_vector_tile.decode(data, default_options={"y_coord_down": True})
            lay = layers.get("building")
            if not lay:
                continue
            ext = float(lay.get("extent", 4096))
            for f in lay["features"]:
                g = f["geometry"]
                polys = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"] if g["type"] == "MultiPolygon" else []
                for poly in polys:
                    for ring in poly[:1]:                    # the outer ring; courtyards stay "building"
                        pts = np.asarray(ring, float)
                        mx = ((tx + pts[:, 0] / ext) / 2 ** z - 0.5) * world
                        my = (0.5 - (ty + pts[:, 1] / ext) / 2 ** z) * world
                        rings.append(np.column_stack([mx, my]))
    return rings, {"source": f"Overture buildings PMTiles {release}", "zoom": z}


def package_buildings(path):
    """The scene's own footprints (its package, as designed), as EPSG:3857 rings."""
    pkg = json.loads(open(path).read())
    rings = []
    for f in (pkg.get("buildings") or {}).get("features") or []:
        g = f.get("geometry") or {}
        polys = [g.get("coordinates")] if g.get("type") == "Polygon" else g.get("coordinates") if g.get("type") == "MultiPolygon" else []
        for poly in polys or []:
            if poly:
                pts = np.asarray(poly[0], float)
                mx, my = merc(pts[:, 0], pts[:, 1])
                rings.append(np.column_stack([mx, my]))
    return rings, {"source": "the scene's own building footprints"}


def detect(chm, transform, rings, keep_bbox_m=None):
    """Tree tops, heights and crown radii from a CHM grid (EPSG:3857 transform); rings: building outlines."""
    from rasterio.features import rasterize
    from scipy import ndimage
    from scipy.spatial import cKDTree
    px = abs(transform.a)
    lat_c = float(lonlat(0, transform.f - chm.shape[0] * px / 2)[1])
    gpx = px * math.cos(math.radians(lat_c))                 # ground metres per pixel (Mercator scale)
    bld = np.zeros(chm.shape, bool)
    if rings:
        shapes = [({"type": "Polygon", "coordinates": [r.tolist()]}, 1) for r in rings if len(r) >= 4]
        if shapes:
            bld = rasterize(shapes, out_shape=chm.shape, transform=transform).astype(bool)
    canopy = (chm >= MIN_H_M) & ~bld
    sm = chm
    r = max(1, int(round(WINDOW_M / gpx)))
    yy, xx = np.mgrid[-r:r + 1, -r:r + 1]
    disk = (xx ** 2 + yy ** 2) <= r * r
    tops = (sm >= ndimage.maximum_filter(sm, footprint=disk)) & canopy & (sm >= MIN_H_M)
    lab, n = ndimage.label(tops)                                # a flat top is one tree, at its centre
    if n == 0:
        return [], {"pixel_m": gpx, "canopy_share": float(canopy.mean()), "building_share": float(bld.mean())}
    cen = np.asarray(ndimage.center_of_mass(tops, lab, range(1, n + 1)))
    ci = np.clip(np.rint(cen).astype(int), 0, np.array(chm.shape) - 1)
    hmax = ndimage.maximum_filter(chm, size=3)[ci[:, 0], ci[:, 1]]
    # Crowns: every canopy pixel to its nearest top, within MAX_CROWN_M.
    cp = np.argwhere(canopy)
    cnt = np.zeros(n)
    if cp.size:
        d, k = cKDTree(cen).query(cp, distance_upper_bound=MAX_CROWN_M / gpx)
        ok = np.isfinite(d)
        cnt = np.bincount(k[ok], minlength=n).astype(float)
    crown = np.clip(np.sqrt(np.maximum(cnt, 1.0) * gpx * gpx / math.pi), 1.0, MAX_CROWN_M)
    mx = transform.c + (cen[:, 1] + 0.5) * transform.a
    my = transform.f + (cen[:, 0] + 0.5) * transform.e
    if keep_bbox_m is not None:
        inside = (mx >= keep_bbox_m[0]) & (mx < keep_bbox_m[2]) & (my >= keep_bbox_m[1]) & (my < keep_bbox_m[3])
    else:
        inside = np.ones(n, bool)
    lo, la = lonlat(mx, my)
    rows = [[round(float(lo[i]), 7), round(float(la[i]), 7), round(float(hmax[i]), 1), round(float(crown[i]), 1), "B", 0, 0, None]
            for i in np.where(inside)[0]]
    return rows, {"pixel_m": round(gpx, 3), "canopy_share": round(float(canopy.mean()), 4),
                  "building_share": round(float(bld.mean()), 4), "tops_found": int(n)}


def trees_for_bbox(bbox, buildings=None, release=None, pad_m=10.0):
    """bbox (lon/lat) -> (rows, info). The grid is read pad_m wider so tops at the edge see their neighbours;
    only tops inside bbox are kept (adjacent tiles then neither repeat nor miss a tree)."""
    x0, y0 = merc(bbox[0], bbox[1])
    x1, y1 = merc(bbox[2], bbox[3])
    lat_c = (bbox[1] + bbox[3]) / 2
    pad = pad_m / math.cos(math.radians(lat_c))                # Mercator metres for pad_m on the ground
    lo0, la0 = lonlat(x0 - pad, y0 - pad)
    lo1, la1 = lonlat(x1 + pad, y1 + pad)
    chm, tr = read_chm((float(lo0), float(la0), float(lo1), float(la1)))
    if buildings:
        rings, binfo = package_buildings(buildings)
    elif release:
        rings, binfo = overture_buildings((float(lo0), float(la0), float(lo1), float(la1)), release)
    else:
        rings, binfo = [], {"source": "none (tops on roofs are not removed)"}
    rows, info = detect(chm, tr, rings, keep_bbox_m=(float(x0), float(y0), float(x1), float(y1)))
    return rows, {**info, "buildings": binfo, "buildings_used": len(rings)}


def as_file(rows, info, bbox):
    return {"fields": ["lon", "lat", "height_m", "crown_radius_m", "kind", "source", "species", "ground_m"],
            "kinds": {"B": "broadleaf (assumed: the canopy height map gives no species)"},
            "sources": [SOURCE], "species": [""], "trees": rows, "bbox": list(bbox),
            "method": {"min_height_m": MIN_H_M, "top_window_m": WINDOW_M, "max_crown_m": MAX_CROWN_M,
                       "smoothing": "none", **info}}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bbox", required=True, help="min_lon,min_lat,max_lon,max_lat")
    ap.add_argument("--out", required=True)
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--buildings", help="a scene package whose building footprints mask the roofs")
    g.add_argument("--overture-release", help="mask roofs with the Overture buildings PMTiles of this release")
    g.add_argument("--no-buildings", action="store_true")
    ap.add_argument("--pad-m", type=float, default=10.0)
    a = ap.parse_args()
    bbox = tuple(float(v) for v in a.bbox.split(","))
    rows, info = trees_for_bbox(bbox, a.buildings, a.overture_release, a.pad_m)
    with open(a.out, "w") as fh:
        json.dump(as_file(rows, info, bbox), fh)
    print(json.dumps({"ok": True, "trees": len(rows), **{k: v for k, v in info.items() if k != "buildings"},
                      "buildings": info["buildings"]}))


if __name__ == "__main__":
    main()
