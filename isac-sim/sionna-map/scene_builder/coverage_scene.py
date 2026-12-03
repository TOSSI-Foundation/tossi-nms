#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""coverage_scene.py - the scene widened for coverage beyond the drawn box, with the real buildings around it.

The scene's own package (its buildings, edits and custom models, exactly as designed) is kept; its bbox grows by
a margin on every side, and the buildings in that margin come from Overture (the same release the scene was built
from), so coverage outside the box is traced through real buildings instead of open ground. Only footprints lying
wholly outside the box are added: one straddling its edge is already in the scene as the designer's clipped part.
The result is built with build_scene.py (same ground material, terrain and minimum area) into --out/scene; it is
used for the coverage map only - sensing runs and the designed scene are unchanged.

    python coverage_scene.py work/<scene>/package.json --beyond-m 400 --out work/<scene>/coverage_scene \
        [--terrain] [--ground-material very_dry_ground] [--min-area 8] [--models-dir DIR]
Prints one JSON line: {"ok", "buildings_in_box", "buildings_added", "margin_m", "bbox", "release"}.
"""
import argparse
import json
import math
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))


def ring_points(geom):
    """Every vertex of a Polygon or MultiPolygon, as (lon, lat)."""
    if geom.get("type") == "Polygon":
        return [p for ring in geom["coordinates"] for p in ring]
    if geom.get("type") == "MultiPolygon":
        return [p for poly in geom["coordinates"] for ring in poly for p in ring]
    return []


def widen(bbox, margin_m):
    lat0 = (bbox["min_lat"] + bbox["max_lat"]) / 2
    dlat = margin_m / 111320.0
    dlon = margin_m / (111320.0 * math.cos(math.radians(lat0)))
    e = {"min_lon": bbox["min_lon"] - dlon, "max_lon": bbox["max_lon"] + dlon,
         "min_lat": bbox["min_lat"] - dlat, "max_lat": bbox["max_lat"] + dlat}
    e["size_m"] = [round((e["max_lon"] - e["min_lon"]) * 111320.0 * math.cos(math.radians(lat0)), 1),
                   round((e["max_lat"] - e["min_lat"]) * 111320.0, 1)]
    return e


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("package")
    ap.add_argument("--beyond-m", type=float, required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--terrain", action="store_true")
    ap.add_argument("--ground-material", default="very_dry_ground")
    ap.add_argument("--min-area", type=float, default=8.0)
    ap.add_argument("--models-dir", default=None)
    ap.add_argument("--trees-python", default=None,
                    help="with it, the widened scene gets canopy-map trees (canopy_trees.py, run by this python)")
    args = ap.parse_args()

    pkg = json.loads(Path(args.package).read_text())
    m = pkg.get("manifest", pkg)
    box = m["bbox"]
    ext = widen(box, args.beyond_m)
    release = (m.get("buildings") or {}).get("release")
    import overture_fetch
    fc = overture_fetch.fetch(ext, release)

    def outside(f):
        pts = ring_points(f.get("geometry") or {})
        return bool(pts) and not any(box["min_lon"] <= p[0] <= box["max_lon"] and box["min_lat"] <= p[1] <= box["max_lat"]
                                     for p in pts)
    added = [f for f in fc["features"] if outside(f)]
    own = list((pkg.get("buildings") or {}).get("features") or [])

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    wide = json.loads(json.dumps(pkg))
    wm = wide.get("manifest", wide)
    wm["bbox"] = ext
    wide["buildings"] = {**(pkg.get("buildings") or {}), "features": own + added}
    (out / "package.json").write_text(json.dumps(wide))
    cmd = [sys.executable, "-u", str(HERE / "build_scene.py"), str(out / "package.json"), "--out", str(out / "scene"),
           "--build", "--min-area", str(args.min_area), "--ground-material", args.ground_material]
    if args.models_dir:
        cmd += ["--models-dir", args.models_dir]
    n_trees = None
    if args.trees_python:
        # The trees of the whole widened area, masked by all its footprints (the designer's and those added).
        b = ext
        (out / "canopy").mkdir(exist_ok=True)
        r = subprocess.run([args.trees_python, "-u", str(HERE / "canopy_trees.py"),
                            f"--bbox={b['min_lon']},{b['min_lat']},{b['max_lon']},{b['max_lat']}",
                            "--out", str(out / "canopy" / "trees.json"), "--buildings", str(out / "package.json")],
                           stdout=subprocess.PIPE, stderr=sys.stderr, text=True, cwd=str(HERE))
        if r.returncode == 0:
            n_trees = json.loads(r.stdout.strip().splitlines()[-1]).get("trees")
            cmd += ["--site-dir", str(out / "canopy"), "--vegetation"]
    if args.terrain:
        cmd.append("--terrain")
    r = subprocess.run(cmd, stdout=sys.stderr, stderr=sys.stderr)
    if r.returncode or not (out / "scene" / "scene.xml").exists():
        sys.exit(f"build_scene.py failed ({r.returncode})")
    print(json.dumps({"ok": True, "buildings_in_box": len(own), "buildings_added": len(added), "trees": n_trees,
                      "buildings_fetched": len(fc["features"]), "margin_m": args.beyond_m, "bbox": ext,
                      "release": release or overture_fetch.DEFAULT_RELEASE}))


if __name__ == "__main__":
    main()
