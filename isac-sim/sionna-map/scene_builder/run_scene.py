#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""run_scene.py — M2 (+#1,#2,#3): load a built scene in Sionna RT with the *correct* carrier,
antenna array, tx power and orientation from the manifest, ray-trace, and print the exact
live_channel.py command with matched sample-rate and delay-spread-derived taps.

    source ~/sionna-rt-env/bin/activate
    python run_scene.py scene_package.json --scene scenes/mine/scene.xml

Add --json to emit the same result as a single JSON object on stdout (what the Skyline
backend consumes); progress still goes to stderr so the two never mix.

prepare_scene() and solve_paths() are split out because channel_export.py needs the same
scene and the same solver switches. Two implementations of "place the devices and trace"
would drift, and the first symptom would be an exported channel that does not match the
link budget reported for it.
"""
import argparse
import json
import math
import os
import sys

import batching
import rf as rfmod


#: How many paths get their geometry returned, strongest first.
#:
#: Fifteen covered the link budget and left most of a solve undrawn - this scene finds 33, and
#: the eighteen that were dropped are where a good part of the multipath actually is. A hundred
#: takes a scene like it whole while still bounding a pathological one; scenes can override it.
PATH_DETAIL_TOP_N = 100


def load_manifest(path):
    with open(path) as f:
        obj = json.load(f)
    return obj["manifest"] if "manifest" in obj and "buildings" in obj else obj


def pick_tx(txs, selector):
    """Resolve --tx (name or 0-based index) to one transmitter; defaults to the first."""
    if selector in (None, ""):
        return 0
    for i, t in enumerate(txs):
        if t.get("name") == selector:
            return i
    try:
        i = int(selector)
    except (TypeError, ValueError):
        raise SystemExit(f"unknown --tx '{selector}'; names: {[t.get('name') for t in txs]}")
    if not 0 <= i < len(txs):
        raise SystemExit(f"--tx index {i} out of range (scene has {len(txs)} transmitter(s))")
    return i


def _bool_pair(ap, name, default, help_on):
    """--x / --no-x, so a switch can be turned off as explicitly as it is turned on."""
    g = ap.add_mutually_exclusive_group()
    g.add_argument(f"--{name}", dest=name.replace("-", "_"), action="store_true",
                   default=default, help=help_on)
    g.add_argument(f"--no-{name}", dest=name.replace("-", "_"), action="store_false")


def scene_config(manifest, srate_hz, tx_select=None, sp=None) -> dict:
    """Everything the manifest and the scene settings decide, before Sionna is involved.

    Split out so the standalone bundle can generate a script that sets a scene up exactly as
    this pipeline does, without importing Sionna to work out what exactly means. Two readings
    of one manifest would drift, and the symptom would be a bundle reproducing a different
    channel from the one it was exported beside.
    """
    nodes = manifest.get("nodes", [])
    txs = [n for n in nodes if n["type"] in ("gnb", "tower")]
    ues = [n for n in nodes if n["type"] == "ue"]
    if not txs or not ues:
        raise SystemExit("Need at least one gNB/tower and one UE in the manifest.")

    serving_idx = pick_tx(txs, tx_select)
    rf = rfmod.tx_rf(manifest)
    arr = rf.get("array", {})
    freq = float(rf.get("freq_hz", 3.48942e9))
    sp = sp or {}
    tinfo = rfmod.taps_info(manifest, srate_hz)
    # A pinned tap count wins over the one the scene's delay spread asks for — and the
    # reported span has to follow it, or the log describes a channel nobody asked for.
    if sp.get("num_taps"):
        num_taps = int(sp["num_taps"])
        tinfo = dict(tinfo, taps=num_taps, span_m=(num_taps / srate_hz) * rfmod.C,
                     clamped=tinfo["wanted"] > num_taps, pinned=True)
    else:
        num_taps = tinfo["taps"]

    # #1 carrier frequency — the cell's, unless the scene's Sionna settings override it
    freq = float(sp["freq_hz"]) if sp.get("freq_hz") else freq
    # #2 the antenna model. Size comes from the gNB's config; the dashboard can override
    # both the size and the element pattern, which the config has no way to state.
    rows = int(sp["array_rows"]) if sp.get("array_rows") else int(arr.get("rows", 1))
    cols = int(sp["array_cols"]) if sp.get("array_cols") else int(arr.get("cols", 4))

    return {
        "txs": txs, "ues": ues, "rf": rf, "arr": arr, "freq": freq,
        "rows": rows, "cols": cols, "nof_tx_ant": rows * cols,
        "num_taps": num_taps, "tinfo": tinfo, "serving_idx": serving_idx,
        "srate_hz": srate_hz,
        "tx_pattern": sp.get("array_pattern") or arr.get("pattern", "tr38901"),
        "tx_pol": sp.get("array_pol") or arr.get("pol", "V"),
        "rx_pattern": sp.get("rx_pattern", "iso"),
        "rx_pol": sp.get("rx_pol", "V"),
        # Each device as the generated script needs it: where it stands, where it points,
        # and how hard it pushes. Resolved once here so the script and the pipeline place
        # devices from a single description.
        "tx_placements": [{
            "name": t["name"],
            "position": [float(v) for v in t["enu_m"]],
            "orientation": [float(v) for v in rfmod.orientation_rad(t.get("rf") or rf)],
            "power_dbm": float((t.get("rf") or rf).get("tx_power_dbm", 43)),
        } for t in txs],
        "rx_placements": [{
            "name": u["name"],
            "position": [float(v) for v in u["enu_m"]],
        } for u in ues],
    }


def prepare_scene(manifest, scene_xml, srate_hz, log=print, tx_select=None, sp=None):
    """Load the scene at the right carrier, build the arrays, and place every device.

    Returns (scene, ctx), where ctx is the scene_config above — the device lists, the array
    shape, the carrier and the tap budget — so no caller has to re-derive any of it.

    Both arrays are scene-wide: Sionna gives a scene one tx_array and one rx_array, so every
    transmitter shares an array and every receiver shares another. Per-device array sizes are
    not a thing that can be expressed here, which is why nothing downstream has to handle them.
    """
    sp = sp or {}
    cfg = scene_config(manifest, srate_hz, tx_select=tx_select, sp=sp)
    txs, ues, rf, arr = cfg["txs"], cfg["ues"], cfg["rf"], cfg["arr"]
    freq, rows, cols = cfg["freq"], cfg["rows"], cfg["cols"]
    num_taps, tinfo, serving_idx = cfg["num_taps"], cfg["tinfo"], cfg["serving_idx"]
    nof_tx_ant = cfg["nof_tx_ant"]

    from sionna.rt import PlanarArray, Receiver, Transmitter, load_scene

    log(f"Loading scene : {scene_xml}")
    scene = load_scene(scene_xml)

    scene.frequency = freq
    n_mat = rfmod.apply_scattering(scene, sp.get("scattering_coefficient"))
    if n_mat:
        log(f"Scattering    : S={float(sp['scattering_coefficient']):g} on {n_mat} materials")
    scene.tx_array = PlanarArray(num_rows=rows, num_cols=cols,
                                 pattern=cfg["tx_pattern"], polarization=cfg["tx_pol"])
    scene.rx_array = PlanarArray(num_rows=1, num_cols=1,
                                 pattern=cfg["rx_pattern"], polarization=cfg["rx_pol"])

    log(f"Carrier       : {freq/1e9:.5f} GHz (band n{rf.get('band','?')})")
    log(f"gNB array     : {rows}x{cols} {sp.get('array_pattern') or arr.get('pattern','tr38901')} "
        f"pol={sp.get('array_pol') or arr.get('pol','V')} | power={rf.get('tx_power_dbm',43)} dBm")
    log("Propagation   : " + ", ".join(
        n for n, on in (("LOS", sp.get("los", True)), ("specular", sp.get("specular", True)),
                        ("diffuse", sp.get("diffuse", False)), ("refraction", sp.get("refraction", True)),
                        ("diffraction", sp.get("diffraction", False)),
                        ("edge diffraction", sp.get("edge_diffraction", False))) if on))
    log(f"Sample rate   : {srate_hz/1e6:.2f} Msps | taps: {num_taps} "
        f"(scene diag ~{tinfo['scene_diag_m']:.0f} m, covers {tinfo['span_m']:.0f} m of path)")
    if tinfo["clamped"]:
        log(f"WARNING       : delay spread wants {tinfo['wanted']} taps but the DU wire format "
            f"caps at {tinfo['cap']}. Echoes beyond {tinfo['span_m']:.0f} m are truncated; "
            f"use a smaller area for full fidelity.")

    # Place every transmitter with its own orientation and power.
    for t in cfg["tx_placements"]:
        scene.add(Transmitter(name=t["name"], position=t["position"],
                              orientation=t["orientation"], power_dbm=t["power_dbm"]))
    for u in cfg["rx_placements"]:
        scene.add(Receiver(name=u["name"], position=u["position"]))

    log(f"\nTransmitters  : {len(txs)}  Receivers: {len(ues)}  (single solve, full matrix)")

    return scene, cfg


def solve_paths(scene, max_depth, sp=None, deterministic=False):
    """Run the solver with the scene's physics switches.

    One place, so an exported channel and the link budget printed for it cannot come from
    two different sets of switches. deterministic: Sionna's deterministic candidate generator
    (a fixed seed alone does not make the paths repeat; more memory).
    """
    from sionna.rt import PathSolver
    sp = sp or {}
    return PathSolver(deterministic=deterministic)(scene, max_depth=max_depth,
                        los=bool(sp.get("los", True)),
                        specular_reflection=bool(sp.get("specular", True)),
                        diffuse_reflection=bool(sp.get("diffuse", False)),
                        refraction=bool(sp.get("refraction", True)),
                        diffraction=bool(sp.get("diffraction", False)),
                        edge_diffraction=bool(sp.get("edge_diffraction", False)),
                        synthetic_array=bool(sp.get("synthetic_array", True)),
                        samples_per_src=int(sp.get("samples_per_src", 1000000)),
                        max_num_paths_per_src=int(sp.get("max_paths_per_src", 1000000)),
                        seed=int(sp.get("seed", 42)))


def trace(manifest, scene_xml, srate_hz, max_depth, log=print, tx_select=None, sp=None):
    """Ray-trace EVERY transmitter to EVERY UE in one solve, and return the link budget.

    All transmitters are placed and solved together: Sionna returns amplitudes shaped
    [rx, rx_ant, tx, tx_ant, path, time], so the full TX×UE matrix costs one solve rather
    than one per link. That is what makes a multi-cell scene honest — the best server per
    UE is measured, not assumed to be the first gNB in the list."""
    import numpy as np

    scene, ctx = prepare_scene(manifest, scene_xml, srate_hz,
                               log=log, tx_select=tx_select, sp=sp)
    txs, ues = ctx["txs"], ctx["ues"]
    rf, arr = ctx["rf"], ctx["arr"]
    serving_idx, nof_tx_ant = ctx["serving_idx"], ctx["nof_tx_ant"]

    # Every UE is solved together, so they share one ray budget unless it grows with them
    # - the same split that cost the batched enrichment 5.23 dB at its weakest position.
    # A single UE is left exactly as it was.
    paths = solve_paths(scene, max_depth, batching.budget_for(sp, len(ues)))
    # Absolute delays. cir() normalises by default, shifting each link's earliest path to 0 s, so
    # first_arrival_s always read 0 and the delay could not give the distance it was covered at.
    # The delay spread is unaffected - it is measured about the mean either way.
    a, tau = paths.cir(out_type="numpy", normalize_delays=False)
    a = np.asarray(a)
    tau = np.asarray(tau)
    # How each path got across, not just how much arrived. Sionna already recorded it;
    # reading it costs nothing on top of the solve and turns a gain figure into something
    # that can be reasoned about - whether the transmitter is visible at all, and whether
    # what arrives came through a wall or round a corner.
    import linkkpi
    interactions = np.asarray(paths.interactions)
    vertices = np.asarray(paths.vertices)

    # One shape from here down.
    #
    # synthetic_array=False keeps the per-antenna axes, so tau arrives as
    # [rx, rx_ant, tx, tx_ant, path] rather than [rx, tx, path], and interactions/vertices
    # carry two extra axes each. Everything below slices with the collapsed layout
    # (tau[ri:ri+1, ti:ti+1, :]), which on the wider arrays silently selects the wrong
    # dimensions - that is how an exact-array trace reported a delay spread of 1.0 instead
    # of 3.65e-08. Collapsing here fixes every consumer at once.
    #
    # Squeezed by SIZE, not position: a transmitter the receiver cannot reach by any path
    # has a zero-length axis, and a fixed [:, 0, ...] index raises IndexError on it
    # (measured on 2GNBScene, where gNB-n2 reaches the UE by nothing at all).
    def _collapse_ant(arr, rank, axes):
        x = np.asarray(arr)
        if x.ndim != rank:
            return x
        for ax in sorted(axes, reverse=True):
            if x.shape[ax] == 1:
                x = np.squeeze(x, axis=ax)
        return x

    tau = _collapse_ant(tau, 5, (3, 1))                  # [rx, rx_ant, tx, tx_ant, path]
    interactions = _collapse_ant(interactions, 6, (4, 2))  # [depth, rx, rx_ant, tx, tx_ant, path]
    vertices = _collapse_ant(vertices, 7, (4, 2))          # + trailing xyz
    # [rx, rx_ant, tx, tx_ant, path, time] -> [rx, tx], sharing the transmit power across the
    # array rather than counting each element as a transmitter of its own (rf.link_power).
    power = rfmod.link_power(a, synthetic_array=bool(sp.get("synthetic_array", True)))
    # Count propagation paths, not tensor entries. This summed over the antenna axes too, so
    # a link with two paths and a 1x4 array reported eight of them, and the figure grew with
    # the array rather than with the scene. Power is collapsed onto the path axis first, and
    # what survives is counted once.
    per_path = np.sum(np.abs(a) ** 2, axis=tuple(i for i in range(a.ndim) if i not in (0, 2, 4)))
    counts = np.sum(per_path > 1e-24, axis=-1)
    with np.errstate(divide="ignore"):
        gain_db = 10.0 * np.log10(power + 1e-30)

    log("\nLink budget (every TX -> every UE):")
    log(f"  {'UE':12s} {'TX':12s} {'paths':>6s} {'gain(dB)':>10s} {'sight':>6s} "
        f"{'spread':>9s}  best")
    matrix, links, any_ok = [], [], False
    for ri, ue in enumerate(ues):
        best_ti = int(np.argmax(gain_db[ri])) if len(txs) > 1 else 0
        for ti, t in enumerate(txs):
            nof = int(counts[ri, ti])
            g = float(gain_db[ri, ti])
            mark = "  <-- best" if ti == best_ti and nof else ""
            detail = linkkpi.path_detail(
                interactions, tau, a, rx=ri, tx=ti,
                top_n=int(sp.get("path_detail_top_n", PATH_DETAIL_TOP_N)),
                vertices=vertices,
                tx_position=ctx["tx_placements"][ti]["position"],
                rx_position=ctx["rx_placements"][ri]["position"])
            spread = linkkpi.rms_delay_spread(tau[ri:ri + 1, ti:ti + 1, :],
                                              a[ri:ri + 1, :, ti:ti + 1, :, :, :])
            ds = spread["rms_delay_spread_s"]
            ds_s = "-" if ds is None else "{:.1f} ns".format(ds * 1e9)
            log("  {:12s} {:12s} {:6d} {:10.2f} {:>6s} {:>9s}{}".format(
                ue["name"], t["name"], nof, g,
                "LOS" if detail["los"] else "NLOS", ds_s, mark))
            matrix.append({"ue": ue["name"], "tx": t["name"], "paths": nof,
                           "gain_db": round(g, 2), "best": ti == best_ti,
                           "los": detail["los"],
                           "first_arrival_s": detail["first_arrival_s"],
                           "rms_delay_spread_s": spread["rms_delay_spread_s"],
                           "interaction_counts": detail["interaction_counts"],
                           "path_detail": detail["paths"]})
            any_ok = any_ok or nof > 0
        # `links` keeps the serving transmitter's view, plus the measured best server.
        serving = linkkpi.path_detail(
            interactions, tau, a, rx=ri, tx=serving_idx,
            top_n=int(sp.get("path_detail_top_n", PATH_DETAIL_TOP_N)),
            vertices=vertices,
            tx_position=ctx["tx_placements"][serving_idx]["position"],
            rx_position=ctx["rx_placements"][ri]["position"])
        serving_spread = linkkpi.rms_delay_spread(
            tau[ri:ri + 1, serving_idx:serving_idx + 1, :],
            a[ri:ri + 1, :, serving_idx:serving_idx + 1, :, :, :])
        links.append({
            "ue": ue["name"], "position": list(ue["enu_m"]),
            "paths": int(counts[ri, serving_idx]),
            "gain_db": round(float(gain_db[ri, serving_idx]), 2),
            "best_tx": txs[best_ti]["name"],
            "best_gain_db": round(float(gain_db[ri, best_ti]), 2),
            "los": serving["los"],
            "first_arrival_s": serving["first_arrival_s"],
            "rms_delay_spread_s": serving_spread["rms_delay_spread_s"],
            "interaction_counts": serving["interaction_counts"],
            "path_detail": serving["paths"],
        })

    log("\nOK — scene loaded at the correct carrier and ray tracing ran." if any_ok else
        "\nScene loaded, but 0 paths — check node positions are inside the scene extent.")

    tx = txs[serving_idx]
    srf = tx.get("rf") or rf
    live_cmd = ["python", "OCUDU-RAN/utils/sionna/live_channel.py",
                "--scene", scene_xml,
                "--srate", f"{srate_hz:.0f}", "--num-taps", str(ctx["num_taps"]),
                "--num-tx-ant", str(nof_tx_ant),
                "--tx-position", *[str(v) for v in tx["enu_m"]],
                "--rx-start", *[str(v) for v in ues[0]["enu_m"]], "--static"]

    return {
        "ok": any_ok,
        "scene": scene_xml,
        "carrier_hz": ctx["freq"],
        "band": rf.get("band"),
        "array": {"rows": int(arr.get("rows", 1)), "cols": int(arr.get("cols", 4)),
                  "pattern": arr.get("pattern", "tr38901"), "pol": arr.get("pol", "V"),
                  "nof_tx_ant": nof_tx_ant},
        "tx_power_dbm": rf.get("tx_power_dbm", 43),
        "srate_hz": srate_hz,
        "max_depth": max_depth,
        "taps": ctx["tinfo"],
        "transmitters": [{"name": t["name"], "position": list(t["enu_m"]),
                          "serving": i == serving_idx} for i, t in enumerate(txs)],
        "serving_tx": {"name": tx["name"], "index": serving_idx, "position": list(tx["enu_m"]),
                       "azimuth_deg": srf.get("azimuth_deg", 0),
                       "downtilt_deg": srf.get("downtilt_deg", 0)},
        "links": links,
        "matrix": matrix,
        "live_command": " ".join(live_cmd),
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("manifest")
    ap.add_argument("--scene", required=True)
    ap.add_argument("--max-depth", type=int, default=5)
    ap.add_argument("--srate", type=float, default=61.44e6, help="cell sample rate (Hz); matches the DU")
    ap.add_argument("--tx", default=None, help="serving transmitter: name or 0-based index")
    ap.add_argument("--json", action="store_true", help="emit the result as JSON on stdout")
    # The scene's Sionna settings — how the tracer is allowed to propagate, and what
    # antenna is assumed. Defaults are what this script always did.
    _bool_pair(ap, "los", True, "include the direct path")
    _bool_pair(ap, "specular", True, "mirror-like reflections")
    _bool_pair(ap, "diffuse", False, "scattering off rough surfaces")
    _bool_pair(ap, "refraction", True, "transmission through materials")
    _bool_pair(ap, "diffraction", False, "bending around edges")
    _bool_pair(ap, "edge-diffraction", False, "wedge diffraction")
    _bool_pair(ap, "synthetic-array", True, "one solve for the whole array")
    ap.add_argument("--array-pattern", default=None)
    ap.add_argument("--array-pol", default=None)
    ap.add_argument("--array-rows", type=int, default=None)
    ap.add_argument("--array-cols", type=int, default=None)
    ap.add_argument("--rx-pattern", default="iso")
    ap.add_argument("--rx-pol", default="V")
    ap.add_argument("--freq-hz", type=float, default=None, help="override the cell's carrier")
    ap.add_argument("--num-taps", type=int, default=None, help="pin the tap count")
    ap.add_argument("--samples-per-src", type=int, default=1000000)
    ap.add_argument("--max-paths-per-src", type=int, default=1000000)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--scattering-coefficient", type=float, default=None,
                    help="diffuse scattering S (0..1) for every material; default keeps theirs (0)")
    args = ap.parse_args()

    m = load_manifest(args.manifest)
    # In --json mode the human log goes to stderr so stdout stays parseable.
    log = (lambda *a: print(*a, file=sys.stderr, flush=True)) if args.json else print
    sp = {k: getattr(args, k) for k in (
        "los", "specular", "diffuse", "refraction", "diffraction", "edge_diffraction",
        "synthetic_array", "array_pattern", "array_pol", "array_rows", "array_cols",
        "rx_pattern", "rx_pol", "freq_hz", "num_taps", "samples_per_src",
        "max_paths_per_src", "seed", "scattering_coefficient")}
    result = trace(m, args.scene, args.srate, args.max_depth, log=log, tx_select=args.tx, sp=sp)

    if args.json:
        print(json.dumps(result))
    else:
        print("\nStream to the O-DU (matched srate + taps):")
        print("  " + result["live_command"].replace(" --scene", " \\\n      --scene")
              .replace(" --srate", " \\\n      --srate")
              .replace(" --num-tx-ant", " \\\n      --num-tx-ant")
              .replace(" --tx-position", " \\\n      --tx-position"))


if __name__ == "__main__":
    main()
