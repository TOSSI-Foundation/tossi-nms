#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""coverage.py — a radio map, as a picture and as data.

Solves with Sionna's RadioMapSolver and writes a self-contained overlay JSON (data-URI PNG plus
geographic corners) that the sionna-map module loads via RF Design -> "Load coverage".

    source ~/sionna-rt-env/bin/activate
    python coverage.py scene_package.json --scene scenes/mine/scene.xml --out coverage_mine.json

One solve produces four results and this used to keep one of them. path_gain says what the
geometry costs, rss what arrives once the transmitter's power and antenna are applied, sinr
whether any of it can be decoded through the other cells, and tx_association which transmitter
owns each patch of ground - which is the cell plan, and whose edges are where handovers happen.
All four are now written to a .npz beside the overlay, with the cell centres in ENU, so the map
can be sampled at a point, exported, or checked against what a modem actually measured on a
recorded run. See radiomap.py for the reading side, which is pure NumPy and needs no scene.

--metric chooses what the PNG shows. The default is path gain, which is what it always was, so
an existing call renders exactly the same image.
"""
import argparse
import base64
import io
import json
import math
import sys

import numpy as np

import radiomap
import rf as rfmod

# Sensible colour ranges per metric. -140 dB is a reasonable path gain floor and a meaningless
# SINR one, so a single pair of defaults cannot serve all three.
_DEFAULT_SCALE = {
    "path_gain": (-140.0, -60.0),
    "rss": (-120.0, -40.0),          # dBm, matching every other rss in the platform
    "sinr": (-10.0, 40.0),
}

#: What each metric is measured in. Path gain and SINR are ratios and are honestly dB; rss is an
#: absolute power and is not, so a colour bar cannot label all three the same way.
METRIC_UNIT = {"path_gain": "dB", "rss": "dBm", "sinr": "dB"}


def _to_display_db(name, values):
    """One metric's grid in the unit it is reported in, ready to colour.

    rss arrives in watts and every other rss in the platform is dBm, so this is where the map
    stops being the exception.
    """
    return radiomap.to_dbm(values) if name == "rss" else radiomap.to_db(values)

M_PER_DEG_LAT = 111320.0


def fromENU(x, y, lon0, lat0):
    mlon = 111320.0 * math.cos(math.radians(lat0))
    return [float(lon0 + float(x) / mlon), float(lat0 + float(y) / M_PER_DEG_LAT)]


def _colormap():
    """matplotlib.cm.get_cmap was deprecated in 3.7 and removed in 3.11; use the registry when
    it exists so this keeps working as the Sionna env's matplotlib moves on."""
    try:
        from matplotlib import colormaps
        return colormaps["viridis"]
    except (ImportError, KeyError):
        from matplotlib import cm
        return cm.get_cmap("viridis")


def _png_uri(img) -> str:
    from PIL import Image
    buf = io.BytesIO()
    Image.fromarray(img, "RGBA").save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def _render(db, vmin: float, vmax: float) -> str:
    """One metric as a viridis PNG, transparent wherever nothing was reached."""
    import matplotlib.colors as mcolors
    covered = np.isfinite(db)
    norm = mcolors.Normalize(vmin=vmin, vmax=vmax, clip=True)
    rgba = _colormap()(norm(np.where(covered, db, vmin)))
    rgba[..., 3] = np.where(covered, 0.75, 0.0)
    return _png_uri((rgba * 255).astype(np.uint8))


def _render_bands(contested, sole) -> str:
    """The contested band, and the ground no judgement can be made about, on transparency.

    Two colours because they are two different statements. White is "these cells are close
    enough that a UE would be choosing here" - the handover band. Amber is "only one
    transmitter has reached this cell at all", which on an undersampled map means the others
    have not been looked at rather than that this one dominates, and a reader needs to be able
    to tell how much of the picture is that.

    Opaque and unlike viridis on purpose: both are different in kind from a signal level and
    should not read as another contour of one.
    """
    c = np.asarray(contested, dtype=bool)
    so = np.asarray(sole, dtype=bool)
    img = np.zeros(c.shape + (4,), dtype=np.uint8)
    img[so & ~c] = (245, 176, 65, 90)      # only one transmitter has been here
    img[c] = (255, 255, 255, 235)          # genuinely contested
    return _png_uri(img)


def load_manifest(path):
    with open(path) as f:
        obj = json.load(f)
    return obj["manifest"] if "manifest" in obj and "buildings" in obj else obj


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("manifest")
    ap.add_argument("--scene", required=True)
    ap.add_argument("--out", default="coverage.json")
    ap.add_argument("--cell-size", type=float, default=5.0)
    ap.add_argument("--samples", type=int, default=1_000_000)
    ap.add_argument("--max-depth", type=int, default=3)
    ap.add_argument("--vmin", type=float, default=None,
                    help="colour scale floor. Defaults per metric, since -140 dB is a "
                         "reasonable path gain and a meaningless SINR.")
    ap.add_argument("--vmax", type=float, default=None)
    ap.add_argument("--metric", choices=("path_gain", "rss", "sinr"), default="path_gain",
                    help="what the PNG shows. All of them are written to the .npz either way.")
    ap.add_argument("--margin-db", type=float, default=radiomap.DEFAULT_MARGIN_DB,
                    help="how close two transmitters must be for the ground between them to "
                         "count as contested. 3 dB is a factor of two in power and the order "
                         "of a typical A3 offset.")
    ap.add_argument("--grid-out", default=None,
                    help="where to write the queryable grid. Defaults to the overlay path "
                         "with .npz in place of .json; --grid-out= disables it.")
    # The scene's Sionna settings. Defaults are what this script always did, so an
    # untouched scene solves exactly as before.
    for name, default in (("los", True), ("specular", True), ("diffuse", False),
                          ("refraction", True), ("diffraction", False),
                          ("edge-diffraction", False), ("synthetic-array", True)):
        g = ap.add_mutually_exclusive_group()
        dest = name.replace("-", "_")
        g.add_argument(f"--{name}", dest=dest, action="store_true", default=default)
        g.add_argument(f"--no-{name}", dest=dest, action="store_false")
    ap.add_argument("--array-pattern", default=None)
    ap.add_argument("--array-pol", default=None)
    ap.add_argument("--array-rows", type=int, default=None)
    ap.add_argument("--array-cols", type=int, default=None)
    ap.add_argument("--rx-pattern", default="iso")
    ap.add_argument("--rx-pol", default="V")
    ap.add_argument("--freq-hz", type=float, default=None)
    ap.add_argument("--num-taps", type=int, default=None)     # unused here; accepted for one call shape
    # Accepted, deliberately unused. RadioMapSolver has no samples_per_src or
    # max_num_paths_per_src parameter - its budget is samples_per_tx, which arrives as
    # --samples above. The backend no longer sends these two for a coverage run, but they
    # stay declared so an older caller, or a command copied out of a log, still runs.
    ap.add_argument("--samples-per-src", type=int, default=1000000)
    ap.add_argument("--max-paths-per-src", type=int, default=1000000)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--rr-depth", type=int, default=-1)
    ap.add_argument("--rr-prob", type=float, default=0.95)
    ap.add_argument("--stop-threshold", type=float, default=None)
    # Where the usable edge is. Conventions rather than physics - -90 dBm is a common NR
    # coverage edge and 0 dB SINR is where the wanted signal equals everything else - so they
    # are adjustable, and whichever was used is recorded beside the fraction it produced.
    ap.add_argument("--rss-threshold-dbm", type=float, default=-90.0,
                    help="RSS at or above which a cell counts as covered (default -90 dBm)")
    ap.add_argument("--sinr-threshold-db", type=float, default=0.0,
                    help="SINR at or above which a cell counts as usable (default 0 dB)")
    # The noise the SINR map is measured against. Sionna's defaults are a 1 MHz bandwidth at
    # 293 K with no receiver noise figure, against the transmitter's full power: for a 40 MHz
    # cell and a 7 dB receiver that put the noise floor ~23 dB too low and the map that much too
    # optimistic. The bandwidth is the cell's occupied one (PRBs x 12 x SCS), passed by the
    # backend from the scene's O-DU config; the default is the platform's n78 40 MHz cell.
    ap.add_argument("--bandwidth-hz", type=float, default=106 * 12 * 30e3,
                    help="occupied bandwidth the noise is integrated over (default 38.16 MHz)")
    ap.add_argument("--scattering-coefficient", type=float, default=None,
                    help="diffuse scattering S (0..1) for every material; default keeps theirs (0)")
    # Sionna puts the measurement plane at z=1.5 m, a handset's height. A drone at 100 m is
    # in a different radio environment - above most roofs - so sensing coverage for airborne
    # targets needs the plane where they fly. Same footprint as the default, raised.
    ap.add_argument("--plane-height-m", type=float, default=None,
                    help="height of the measurement plane above z=0 (default: Sionna's 1.5 m)")
    ap.add_argument("--noise-figure-db", type=float, default=7.0,
                    help="receiver noise figure (default 7 dB, the link KPI panel's)")
    args = ap.parse_args()
    if not args.bandwidth_hz > 0:
        sys.exit("--bandwidth-hz must be positive")
    if args.plane_height_m is not None and not 0.0 <= args.plane_height_m <= 2000.0:
        sys.exit("--plane-height-m must be 0..2000")

    m = load_manifest(args.manifest)
    lon0, lat0 = m["crs"]["origin_lonlat"]
    rf = rfmod.tx_rf(m)
    arr = rf.get("array", {})
    txs = [n for n in m["nodes"] if n["type"] in ("gnb", "tower")]
    if not txs:
        sys.exit("need at least one gNB/tower.")

    import numpy as np
    import matplotlib.cm as cm
    import matplotlib.colors as mcolors
    from sionna.rt import PlanarArray, RadioMapSolver, Transmitter, load_scene

    scene = load_scene(args.scene)
    # Carrier and array size come from the gNB's config unless the scene overrides them.
    scene.frequency = float(args.freq_hz or rf.get("freq_hz", 3.48942e9))
    # Sionna's thermal noise is k*T*B. A noise figure F raises it to k*(290*F)*B, so it goes in
    # as an equivalent temperature against the 290 K reference.
    scene.bandwidth = float(args.bandwidth_hz)
    noise_temp_k = 290.0 * 10 ** (args.noise_figure_db / 10.0)
    scene.temperature = noise_temp_k
    print(f"[coverage] noise: {args.bandwidth_hz / 1e6:.2f} MHz, NF {args.noise_figure_db:g} dB "
          f"-> {10 * np.log10(1.380649e-23 * noise_temp_k * args.bandwidth_hz) + 30:.1f} dBm",
          file=sys.stderr)
    rows = int(args.array_rows or arr.get("rows", 1))
    cols = int(args.array_cols or arr.get("cols", 4))
    scene.tx_array = PlanarArray(num_rows=rows, num_cols=cols,
                                 pattern=args.array_pattern or arr.get("pattern", "tr38901"),
                                 polarization=args.array_pol or arr.get("pol", "V"))
    scene.rx_array = PlanarArray(num_rows=1, num_cols=1,
                                 pattern=args.rx_pattern, polarization=args.rx_pol)
    for t in txs:
        scene.add(Transmitter(name=t["name"], position=[float(v) for v in t["enu_m"]],
                              orientation=rfmod.orientation_rad(t.get("rf", rf)),
                              power_dbm=float((t.get("rf") or rf).get("tx_power_dbm", 43))))

    n_mat = rfmod.apply_scattering(scene, args.scattering_coefficient)
    if n_mat:
        print(f"[coverage] scattering S={args.scattering_coefficient:g} on {n_mat} materials", file=sys.stderr)

    plane = {}
    if args.plane_height_m is not None:
        # The default plane's footprint (the scene's bounding box), at the requested height.
        bb = scene.mi_scene.bbox()
        lo = np.asarray(bb.min, dtype=float).ravel()
        hi = np.asarray(bb.max, dtype=float).ravel()
        plane = {"center": [float((lo[0] + hi[0]) / 2), float((lo[1] + hi[1]) / 2), float(args.plane_height_m)],
                 "size": [float(hi[0] - lo[0]), float(hi[1] - lo[1])],
                 "orientation": [0.0, 0.0, 0.0]}
        print(f"[coverage] measurement plane at {args.plane_height_m:g} m", file=sys.stderr)

    # On a scene built on terrain (nodes and buildings stand on the DEM ground), a flat plane at a
    # fixed z is under the hills and above the dips. Measure instead on a surface that follows the
    # ground: a grid of cells, two triangles each, at the plane height above the ground under them.
    surface, grid_shape = None, None
    if (m.get("ground") or {}).get("nodes_and_buildings_on_ground"):
        import tempfile
        import mitsuba as mi
        import trimesh
        import terrain
        gg = terrain.GroundGrid.from_scene_xml(args.scene)
        if gg is not None:
            h = 1.5 if args.plane_height_m is None else float(args.plane_height_m)
            cs = float(args.cell_size)
            nx = max(1, int((gg.xs[-1] - gg.xs[0]) // cs))
            ny = max(1, int((gg.ys[-1] - gg.ys[0]) // cs))
            vx = gg.xs[0] + np.arange(nx + 1) * cs
            vy = gg.ys[0] + np.arange(ny + 1) * cs
            X, Y = np.meshgrid(vx, vy)
            V = np.column_stack([X.ravel(), Y.ravel(), gg.height(X.ravel(), Y.ravel()) + h])
            F = []
            for j in range(ny):
                for i in range(nx):
                    a, b, c, d = j * (nx + 1) + i, j * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i
                    F += [[a, b, c], [a, c, d]]
            ply = tempfile.NamedTemporaryFile(suffix=".ply", delete=False).name
            trimesh.Trimesh(V, np.asarray(F), process=False).export(ply)
            surface, grid_shape = mi.load_dict({"type": "ply", "filename": ply}), (ny, nx)
            plane = {"measurement_surface": surface}
            print(f"[coverage] measuring {h:g} m above the terrain ({ny} x {nx} cells)", file=sys.stderr)

    print(f"[coverage] solving radio map (cell {args.cell_size} m, {args.samples} samples/tx) …", file=sys.stderr)
    rm = RadioMapSolver()(scene, cell_size=[args.cell_size, args.cell_size],
                          samples_per_tx=args.samples, max_depth=args.max_depth,
                          los=args.los, specular_reflection=args.specular,
                          diffuse_reflection=args.diffuse, refraction=args.refraction,
                          diffraction=args.diffraction, edge_diffraction=args.edge_diffraction,
                          seed=args.seed, rr_depth=args.rr_depth, rr_prob=args.rr_prob,
                          stop_threshold=args.stop_threshold, **plane)

    if grid_shape is not None:
        # Sionna returns one value per triangle, in the order the surface lists them (measured: its
        # values match free space at these triangles' centroids to 0.1 dB); a cell is its two.
        ny, nx = grid_shape
        cc = np.asarray(rm.cell_centers).T.reshape(ny, nx, 2, 3).mean(axis=2)
    else:
        cc = np.array(rm.cell_centers)               # (ny, nx, 3) ENU

    # Everything the solve produced, per transmitter, before anything is collapsed. sinr and
    # rss are not always present on every Sionna build, so each is taken defensively - a
    # missing one should cost its own column, not the whole run.
    metrics = {}
    for name in ("path_gain", "rss", "sinr"):
        try:
            v = np.array(getattr(rm, name))
        except (AttributeError, TypeError, ValueError) as exc:
            print(f"[coverage] {name} unavailable: {exc}", file=sys.stderr)
            continue
        if grid_shape is not None:
            v = v.reshape(v.shape[0], grid_shape[0], grid_shape[1], 2).mean(axis=-1)
        metrics[name] = v

    if "path_gain" not in metrics:
        raise SystemExit("[coverage] the solver returned no path gain")

    # Which transmitter serves each cell, and how strong it is there. Taken from the argmax
    # that max(axis=0) used to discard: an unserved cell gets -1 rather than transmitter 0,
    # because transmitter 0 is a real transmitter.
    # Serving is decided on RSS when the solve produced it: RSS is what a receiver measures and
    # what cell selection turns on. Path gain orders the transmitters identically whenever their
    # powers and antennas match, and RSS is the correct one when they do not.
    serving_on = "rss" if "rss" in metrics else "path_gain"
    served_idx, _ = radiomap.best_server(metrics[serving_on])

    # The PNG shows one metric. Collapsing is per metric and always best-server by path gain
    # for rss, so the pixel shown is the one the serving cell would deliver rather than the
    # largest number from any cell - those differ wherever a stronger neighbour interferes.
    chosen = metrics.get(args.metric)
    if chosen is None:
        print(f"[coverage] {args.metric} unavailable, falling back to path_gain", file=sys.stderr)
        chosen = metrics["path_gain"]
    if args.metric == "sinr":
        # The serving cell's SINR, not the best one going. A receiver does not choose the
        # transmitter with the cleanest SINR; it is served by the one it hears loudest and gets
        # that one's. Taking a max here overstated coverage wherever the strongest cell was not
        # also the cleanest, which is the contested ground a coverage map is consulted about.
        db = radiomap.to_db(radiomap.at_serving(chosen, served_idx))
    else:
        _, best = radiomap.best_server(chosen)
        db = _to_display_db(args.metric, np.where(np.isnan(best), 0.0, best))
    covered = np.isfinite(db)

    vmin = args.vmin if args.vmin is not None else _DEFAULT_SCALE[args.metric][0]
    vmax = args.vmax if args.vmax is not None else _DEFAULT_SCALE[args.metric][1]

    data_uri = _render(db, vmin, vmax)

    # Every metric, drawn once, so the map can switch between them without another solve.
    images, scales = {}, {}
    for name, arr in metrics.items():
        lo, hi = _DEFAULT_SCALE[name]
        if name == args.metric:
            lo, hi = vmin, vmax
        a = np.asarray(arr, dtype=float)
        if name == "sinr":
            grid_db = radiomap.to_db(radiomap.at_serving(a, served_idx))
        else:
            _, b = radiomap.best_server(a)
            grid_db = _to_display_db(name, np.where(np.isnan(b), 0.0, b))
        images[name] = _render(grid_db, lo, hi)
        scales[name] = [lo, hi]

    # Where a handover would happen: the cells whose best two transmitters are within a
    # margin. Not association_edges - that follows an argmax which, on a Monte Carlo map, is
    # decided by sampling luck wherever the two are comparable.
    bands = radiomap.contested(metrics["path_gain"], margin_db=args.margin_db)
    edges = radiomap.association_edges(served_idx)   # kept for the record, not for the picture
    # Only meaningful with something to be contested between. With one transmitter every
    # served cell is "sole", which is trivially true and would wash the whole map amber, and
    # "contested" cannot happen at all - so there is no band and the map hides the toggle
    # rather than offering one that turns on a flat colour.
    multi_tx = len(txs) >= 2
    boundary_uri = (_render_bands(bands["contested"], bands["sole"])
                    if multi_tx and (bands["contested"].any() or bands["sole"].any())
                    else None)

    # geographic corners TL, TR, BR, BL matching pixel rows top->bottom
    tl = fromENU(cc[0, 0, 0], cc[0, 0, 1], lon0, lat0)
    tr = fromENU(cc[0, -1, 0], cc[0, -1, 1], lon0, lat0)
    br = fromENU(cc[-1, -1, 0], cc[-1, -1, 1], lon0, lat0)
    bl = fromENU(cc[-1, 0, 0], cc[-1, 0, 1], lon0, lat0)

    # How much of the map is usable, as opposed to merely reached. Read at the serving cell:
    # a receiver is served by the transmitter it hears loudest and gets that one's SINR, not
    # the cleanest SINR on offer somewhere else.
    cover = {}
    if "rss" in metrics:
        cover["rss"] = {
            **radiomap.coverage_fraction(
                radiomap.to_dbm(radiomap.at_serving(np.asarray(metrics["rss"], dtype=float),
                                                    served_idx)),
                args.rss_threshold_dbm),
            "unit": "dBm"}
    if "sinr" in metrics:
        cover["sinr"] = {
            **radiomap.coverage_fraction(
                radiomap.to_db(radiomap.at_serving(np.asarray(metrics["sinr"], dtype=float),
                                                   served_idx)),
                args.sinr_threshold_db),
            "unit": "dB"}

    stats = {"plane_height_m": 1.5 if args.plane_height_m is None else float(args.plane_height_m),
             "covered_cells": int(covered.sum()), "total_cells": int(covered.size),
             # What "covered" above actually counts: a ray arrived, at any strength. Kept
             # because callers read it, named because the word promises more than it checks.
             "cells_reached": int(covered.sum()),
             # Usable area, and the thresholds it was judged against - a coverage percentage
             # whose threshold is not recorded cannot be checked or compared against another
             # run. Inside stats because that is what gets persisted and shown.
             "coverage": cover,
             "gain_db_min": float(db[covered].min()) if covered.any() else None,
             "gain_db_max": float(db[covered].max()) if covered.any() else None}
    stats.update(radiomap.summarise(db))

    # The queryable half. Labelled axes for the same reason channel_export.py labels its own:
    # an array of unnamed dimensions is a puzzle six weeks later, and this one is meant to be
    # read by code that was not written yet.
    grid_path = args.grid_out
    if grid_path is None:
        grid_path = (args.out[:-5] if args.out.endswith(".json") else args.out) + ".npz"
    if grid_path:
        np.savez_compressed(
            grid_path,
            cell_centers=cc,                       # (ny, nx, 3) ENU metres
            tx_association=served_idx,             # (ny, nx) index of serving tx, -1 unserved
            contested=bands["contested"],          # (ny, nx) best two within --margin-db
            sole_server=bands["sole"],             # (ny, nx) only one tx reached this cell
            margin_db=bands["margin_db"],          # (ny, nx) best over second, dB
            tx_names=np.array([t["name"] for t in txs]),
            displayed_db=db,                       # (ny, nx) what the PNG shows, in dB
            displayed_metric=np.array(args.metric),
            axes=np.array("cell_centers[y,x,enu]; per-metric arrays are [tx,y,x] linear"),
            **{k: np.asarray(v) for k, v in metrics.items()})
        print(f"[coverage] wrote {grid_path}  "
              f"{', '.join(sorted(metrics))}, association, {cc.shape[0]}x{cc.shape[1]} cells")

    out = {"type": "coverage_overlay", "image": data_uri, "metric": args.metric,
           # Which quantity decided the serving cell, since SINR is read at that cell rather
           # than maximised over all of them.
           "serving_on": serving_on,
           # Every metric drawn, so the map switches without re-solving. `image` stays the
           # chosen one so anything reading the old shape is unaffected.
           "images": images, "scales": scales,
           # So a colour bar can be labelled from the data rather than assuming every metric
           # is a ratio. rss is a power and is the one that is not.
           "units": {k: METRIC_UNIT.get(k, "dB") for k in images},
           "boundaries": boundary_uri,
           "contested": {
               "cells": bands["cells_contested"],
               "served": bands["cells_served"],
               "sole": int(bands["sole"].sum()),
               "margin_db": bands["threshold_db"],
               # How much of the map has been sampled well enough to judge at all. A
               # contested figure without this reads as finished when it is not.
               "judgeable_fraction": (1.0 - bands["sole"].sum() / bands["cells_served"])
                                     if bands["cells_served"] else None,
           },
           "argmax_edge_cells": int(edges.sum()),
           "coordinates": [tl, tr, br, bl], "vmin": vmin, "vmax": vmax, "stats": stats,
           "grid": grid_path or None,
           "transmitters": [t["name"] for t in txs]}
    with open(args.out, "w") as f:
        json.dump(out, f)
    print(f"[coverage] wrote {args.out}  reached {stats['covered_cells']}/{stats['total_cells']} cells, "
          f"gain {stats['gain_db_min']:.0f}..{stats['gain_db_max']:.0f} dB")
    for name, c in cover.items():
        thr = c["threshold_db"]
        of_served = (c["cells_above"] / c["cells_served"]) if c["cells_served"] else 0.0
        print(f"[coverage] {name:4s} >= {thr:.0f} {c['unit']}: "
              f"{c['cells_above']}/{c['cells_served']} served cells ({of_served:.1%}), "
              f"{c['cells_above'] / c['cells_total']:.1%} of the grid")


if __name__ == "__main__":
    main()
