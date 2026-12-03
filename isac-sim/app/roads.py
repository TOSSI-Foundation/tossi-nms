# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""A scene's roads, for placing background movers where people and cars really go.

From the basemap the map itself draws - OpenFreeMap's vector tiles (OpenMapTiles schema, OpenStreetMap
data), layer `transportation` - at zoom 14, the tiles' own maximum. Fetched once per scene and kept
beside it as roads.json (with where and when it came from); a sensing run reads that file.

Classes (OpenMapTiles): motorway, trunk, primary, secondary, tertiary, minor, service carry cars; path
(footways, pedestrian streets, steps, cycleways) carries people; track, rail and others are kept but
not used for movers.
"""
from __future__ import annotations

import gzip
import json
import math
import time
import urllib.request
from pathlib import Path
from typing import Optional

TILEJSON = "https://tiles.openfreemap.org/planet"
ZOOM = 14
UA = {"User-Agent": "skyline-sensing/1.0"}


def _get(url: str, timeout: float) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
        b = r.read()
    return gzip.decompress(b) if b[:2] == b"\x1f\x8b" else b


def _tile_xy(lon: float, lat: float, z: int) -> tuple:
    n = 2 ** z
    x = (lon + 180.0) / 360.0 * n
    y = (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n
    return int(x), int(y)


def _to_lonlat(tx: int, ty: int, z: int, px: float, py: float, extent: int) -> list:
    n = 2 ** z
    lon = (tx + px / extent) / n * 360.0 - 180.0
    lat = math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * (ty + py / extent) / n))))
    return [round(lon, 7), round(lat, 7)]


def fetch(bbox: dict, timeout: float = 20.0) -> dict:
    """Road lines over a bbox {min_lon, min_lat, max_lon, max_lat}: {"source", "tiles", "roads":
    [{"class", "subclass", "coords": [[lon, lat], ...]}]}. Lines cut at tile edges stay as pieces."""
    import mapbox_vector_tile
    tj = json.loads(_get(TILEJSON, timeout))
    template = tj["tiles"][0]
    x0, y1 = _tile_xy(bbox["min_lon"], bbox["min_lat"], ZOOM)
    x1, y0 = _tile_xy(bbox["max_lon"], bbox["max_lat"], ZOOM)
    roads, n_tiles = [], 0
    for tx in range(x0, x1 + 1):
        for ty in range(y0, y1 + 1):
            data = _get(template.replace("{z}", str(ZOOM)).replace("{x}", str(tx)).replace("{y}", str(ty)), timeout)
            n_tiles += 1
            layer = mapbox_vector_tile.decode(data, default_options={"y_coord_down": True}).get("transportation")
            if not layer:
                continue
            ext = int(layer.get("extent", 4096))
            for f in layer["features"]:
                g = f["geometry"]
                parts = [g["coordinates"]] if g["type"] == "LineString" else (g["coordinates"] if g["type"] == "MultiLineString" else [])
                for line in parts:
                    pts = [_to_lonlat(tx, ty, ZOOM, p[0], p[1], ext) for p in line]
                    inside = [bbox["min_lon"] <= q[0] <= bbox["max_lon"] and bbox["min_lat"] <= q[1] <= bbox["max_lat"]
                              for q in pts]
                    if len(pts) >= 2 and any(inside):
                        roads.append({"class": f["properties"].get("class"), "subclass": f["properties"].get("subclass"),
                                      "coords": pts})
    return {"source": f"OpenFreeMap vector tiles ({template.split('/{z}')[0]}), layer transportation, zoom {ZOOM}; "
                      "OpenStreetMap data", "tiles": n_tiles, "roads": roads}


def scene_roads(d: Path, bbox: Optional[dict]) -> tuple:
    """(path to the scene's roads.json, note). Fetched on first use; None and why if it cannot be."""
    p = d / "roads.json"
    if p.exists():
        return p, None
    if not bbox:
        return None, "the scene has no area to fetch roads for"
    try:
        got = fetch(bbox)
    except Exception as exc:  # noqa: BLE001 - the run goes on without roads, and says so
        return None, f"roads could not be fetched ({exc.__class__.__name__}: {exc})"
    got.update(fetched_at=time.time(), bbox=bbox)
    tmp = d / "roads.json.tmp"
    tmp.write_text(json.dumps(got))
    tmp.replace(p)
    return p, None
