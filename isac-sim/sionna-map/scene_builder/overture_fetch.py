# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""overture_fetch.py — #7: fetch complete building footprints for a bbox straight from the
Overture Maps GeoParquet on S3 (via DuckDB), as an alternative to the tile-clipped buildings
the browser exports. Network + duckdb required.

    buildings = overture_fetch.fetch(manifest["bbox"], release="2026-09-23.0")
"""
import fcntl
import json
import os
import sys
import time
from pathlib import Path

# Overture keeps only the last few monthly releases on S3; an older one is deleted and every
# query against it fails. Kept here as one name rather than repeated in a default argument, so
# the next bump is a single edit. Check what exists with:
#   aws s3 ls --no-sign-request s3://overturemaps-us-west-2/release/
# The map pins the same release in sionna-map/src/presets.js - move both together, so a scene
# is built from the footprints its designer saw.
DEFAULT_RELEASE = "2026-09-23.0"


def _release_exists(release):
    """Is this release still on the bucket? Overture deletes old ones.

    A HEAD against the release prefix, not a DuckDB query: it costs a fraction of the query it
    guards and it fails immediately when the network is down, rather than after duckdb has
    installed and loaded two extensions.
    """
    import urllib.error
    import urllib.request
    url = ("https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/"
           "?list-type=2&max-keys=1&prefix=release/%s/" % release)
    try:
        with urllib.request.urlopen(url, timeout=15) as r:
            body = r.read(4096).decode("utf-8", "replace")
        # An empty listing means the prefix is gone; S3 answers 200 either way.
        return "<Key>" in body or "<Contents>" in body
    except (urllib.error.URLError, OSError):
        # Unreachable is not the same as deleted - assume it is there and let the query say.
        return True


def _index_path(release):
    base = Path(os.environ.get("SKYLINE_WORK_DIR") or Path.home() / ".cache" / "tossi-isac-sim")
    return base / "_overture" / f"{release}.json"


def row_groups(release, con=None):
    """Where every row group of the release's building files lies: {"files": [...], "groups": [[file#, xmin, xmax,
    ymin, ymax], ...]}. Read from the files' parquet footers once per release (~2 min from far away: ~500 files) and
    kept on disk, so a query opens only the files under its box (seconds) instead of every footer on S3 each time.
    One process builds it; another asking meanwhile waits for it rather than building it twice."""
    p = _index_path(release)
    try:
        return json.loads(p.read_text())
    except Exception:
        pass
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p.with_suffix(".lock"), "w") as lk:
        fcntl.flock(lk, fcntl.LOCK_EX)
        try:
            return json.loads(p.read_text())     # built by the process this one waited for
        except Exception:
            pass
        if con is None:
            con = _connect()
        t0 = time.time()
        print(f"[overture] indexing the {release} buildings (once per release, about 2 minutes) …", file=sys.stderr, flush=True)
        path = f"s3://overturemaps-us-west-2/release/{release}/theme=buildings/type=building/*"
        rows = con.execute(f"""
          SELECT file_name, row_group_id,
            min(CASE WHEN path_in_schema = 'bbox, xmin' THEN TRY_CAST(stats_min AS DOUBLE) END),
            max(CASE WHEN path_in_schema = 'bbox, xmax' THEN TRY_CAST(stats_max AS DOUBLE) END),
            min(CASE WHEN path_in_schema = 'bbox, ymin' THEN TRY_CAST(stats_min AS DOUBLE) END),
            max(CASE WHEN path_in_schema = 'bbox, ymax' THEN TRY_CAST(stats_max AS DOUBLE) END)
          FROM parquet_metadata('{path}') WHERE path_in_schema LIKE 'bbox, %' GROUP BY ALL""").fetchall()
        files = sorted({r[0] for r in rows})
        at = {f: i for i, f in enumerate(files)}
        idx = {"release": release, "files": files,
               "groups": [[at[f], x0, x1, y0, y1] for f, _, x0, x1, y0, y1 in rows if None not in (x0, x1, y0, y1)]}
        if not idx["groups"]:
            raise RuntimeError(f"no building row groups found in Overture release {release}")
        tmp = p.with_suffix(".part")
        tmp.write_text(json.dumps(idx, separators=(",", ":")))
        tmp.replace(p)
        print(f"[overture] indexed {len(files)} files in {time.time() - t0:.0f} s", file=sys.stderr, flush=True)
        return idx


def files_for(bbox, idx):
    """The building files with a row group that can hold a building in bbox."""
    return sorted({idx["files"][g[0]] for g in idx["groups"]
                   if g[1] <= bbox["max_lon"] and g[2] >= bbox["min_lon"] and g[3] <= bbox["max_lat"] and g[4] >= bbox["min_lat"]})


def _connect():
    import duckdb
    con = duckdb.connect()
    con.execute("INSTALL spatial; LOAD spatial; INSTALL httpfs; LOAD httpfs;")
    con.execute("SET s3_region='us-west-2';")
    return con


def fetch(bbox, release=None):
    """Return a GeoJSON FeatureCollection of buildings intersecting bbox {min_lon,...,max_lat}."""
    release = release or DEFAULT_RELEASE
    if not _release_exists(release):
        print("[overture] release %s is no longer on S3 (Overture keeps only the most recent "
              "few); using %s instead. The footprints may differ from the ones this scene was "
              "first built with." % (release, DEFAULT_RELEASE), file=sys.stderr)
        release = DEFAULT_RELEASE
    con = _connect()
    files = files_for(bbox, row_groups(release, con))
    if not files:
        print("[overture] no Overture buildings there", file=sys.stderr)
        return {"type": "FeatureCollection", "features": []}
    path = "[" + ", ".join("'%s'" % f for f in files) + "]"
    q = f"""
      SELECT id, height, num_floors,
             ST_AsGeoJSON(geometry) AS geojson,
             (facade_material) AS facade_material
      FROM read_parquet({path}, filename=false, hive_partitioning=1)
      WHERE bbox.xmin <= {bbox['max_lon']} AND bbox.xmax >= {bbox['min_lon']}
        AND bbox.ymin <= {bbox['max_lat']} AND bbox.ymax >= {bbox['min_lat']}
    """
    print(f"[overture] reading the buildings in the area ({len(files)} file{'s' if len(files) > 1 else ''} of {release}) …", file=sys.stderr, flush=True)
    rows = con.execute(q).fetchall()
    feats = []
    for id_, height, num_floors, gj, facade in rows:
        props = {"id": id_, "source": "overture"}
        if height is not None:
            props["height"] = float(height)
        if num_floors is not None:
            props["num_floors"] = int(num_floors)
        if facade:
            props["facade_material"] = facade
        try:
            feats.append({"type": "Feature", "properties": props, "geometry": json.loads(gj)})
        except Exception:
            continue
    print(f"[overture] {len(feats)} buildings", file=sys.stderr)
    return {"type": "FeatureCollection", "features": feats}


if __name__ == "__main__":
    # python3 overture_fetch.py --index [release]: build the release's index now (the service does this at start)
    if sys.argv[1:2] == ["--index"]:
        idx = row_groups(sys.argv[2] if len(sys.argv) > 2 else DEFAULT_RELEASE)
        print(json.dumps({"ok": True, "files": len(idx["files"]), "groups": len(idx["groups"])}))
