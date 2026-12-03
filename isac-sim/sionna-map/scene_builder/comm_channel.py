#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""comm_channel.py - the downlink channel from every gNB to every UE of a scene, for the communication metrics.

Each UE of the scene is followed along its route (resampled to --steps evenly spaced positions) or held at its
place. At every position the channel is ray traced with Sionna RT - the same scene, gNB placement, antenna panel
and ray settings as the sensing run - and its frequency response taken at the centre of every resource block of
the cell. The power gain from each gNB (summed over the gNB's transmit antennas: a single stream with matched
weights) is written per resource block, so the link stage (comm_link.py) can form SINR, link adaptation, BLER,
throughput and BER from it. Transmit power is not in these gains; comm_link.py applies it.

    python comm_channel.py package.json --scene scene.xml --out channel.npz --prb 106 --scs 30000 --steps 100 \
        [solver flags as sense.py]
"""
import argparse
import json
import math
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import rf as rfmod  # noqa: E402
import run_scene as rs  # noqa: E402


def resample(points, n):
    """n points evenly spaced along a polyline (by length)."""
    p = np.asarray(points, float)
    if len(p) < 2 or n <= 1:
        return np.repeat(p[:1], max(n, 1), axis=0), 0.0
    seg = np.linalg.norm(np.diff(p[:, :2], axis=0), axis=1)
    s = np.concatenate([[0.0], np.cumsum(seg)])
    t = np.linspace(0.0, s[-1], n)
    return np.stack([np.interp(t, s, p[:, k]) for k in range(3)], axis=1), float(s[-1])


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("manifest")
    ap.add_argument("--scene", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--prb", type=int, default=106)
    ap.add_argument("--scs", type=float, default=30e3)
    ap.add_argument("--steps", type=int, default=100)
    ap.add_argument("--max-depth", type=int, default=3)
    rs._bool_pair(ap, "los", True, "")
    rs._bool_pair(ap, "specular", True, "")
    rs._bool_pair(ap, "diffuse", False, "")
    rs._bool_pair(ap, "refraction", True, "")
    rs._bool_pair(ap, "diffraction", False, "")
    rs._bool_pair(ap, "edge-diffraction", False, "")
    rs._bool_pair(ap, "synthetic-array", True, "")
    ap.add_argument("--array-pattern", default=None)
    ap.add_argument("--array-pol", default=None)
    ap.add_argument("--array-rows", type=int, default=None)
    ap.add_argument("--array-cols", type=int, default=None)
    ap.add_argument("--rx-pattern", default="iso")
    ap.add_argument("--rx-pol", default="V")
    ap.add_argument("--freq-hz", type=float, default=None)
    ap.add_argument("--num-taps", type=int, default=None)
    ap.add_argument("--samples-per-src", type=int, default=1000000)
    ap.add_argument("--max-paths-per-src", type=int, default=1000000)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--scattering-coefficient", type=float, default=None)
    args = ap.parse_args()
    t0 = time.time()

    sp = {k: getattr(args, k) for k in (
        "los", "specular", "diffuse", "refraction", "diffraction", "edge_diffraction",
        "synthetic_array", "array_pattern", "array_pol", "array_rows", "array_cols",
        "rx_pattern", "rx_pol", "freq_hz", "num_taps", "samples_per_src",
        "max_paths_per_src", "seed", "scattering_coefficient")}
    manifest = rs.load_manifest(args.manifest)
    lon0, lat0 = manifest["crs"]["origin_lonlat"]
    cfg = rs.scene_config(manifest, 61.44e6, sp=sp)
    txs = cfg["tx_placements"]
    if not txs:
        sys.exit("the scene has no gNB")
    ues = [n for n in manifest.get("nodes", []) if n.get("type") == "ue"]
    if not ues:
        sys.exit("the scene has no UE: add one (and optionally its route) in the Builder")
    fc = float(cfg["freq"])

    # UE positions: along its route, or where it stands.
    pos, ue_info = [], []
    for u in ues:
        pts = u.get("route_points_enu")
        if pts and len(pts) >= 2:
            p, length = resample(pts, args.steps)
            ue_info.append({"name": u.get("name") or u.get("id"), "route": True, "route_length_m": round(length, 1)})
        else:
            p = np.repeat(np.asarray([u["enu_m"]], float), args.steps, axis=0)
            ue_info.append({"name": u.get("name") or u.get("id"), "route": False, "route_length_m": 0.0})
        pos.append(p)
    pos = np.stack(pos)                                          # [ue, step, 3]

    import mitsuba as mi  # noqa: F401
    from sionna.rt import PathSolver, PlanarArray, Receiver, Transmitter, load_scene
    scene = load_scene(args.scene)
    scene.frequency = fc
    scene.tx_array = PlanarArray(num_rows=cfg["rows"], num_cols=cfg["cols"], pattern=cfg["tx_pattern"], polarization=cfg["tx_pol"])
    scene.rx_array = PlanarArray(num_rows=1, num_cols=1, pattern=args.rx_pattern, polarization=args.rx_pol)
    rfmod.apply_scattering(scene, args.scattering_coefficient)
    for t in txs:
        scene.add(Transmitter(name=t["name"], position=t["position"], orientation=t["orientation"], power_dbm=t["power_dbm"]))
    U, S = pos.shape[:2]
    for i in range(U):
        for k in range(S):
            scene.add(Receiver(name=f"ue{i}_{k}", position=[float(v) for v in pos[i, k]]))
    paths = PathSolver()(scene, max_depth=args.max_depth, max_num_paths_per_src=args.max_paths_per_src,
                         samples_per_src=args.samples_per_src, synthetic_array=args.synthetic_array, los=args.los,
                         specular_reflection=args.specular, diffuse_reflection=args.diffuse, refraction=args.refraction,
                         diffraction=args.diffraction, edge_diffraction=args.edge_diffraction, seed=args.seed)
    f = (np.arange(args.prb) - (args.prb - 1) / 2.0) * 12.0 * args.scs           # resource-block centres, baseband
    h = paths.cfr(frequencies=mi.Float(f.astype(np.float32)), normalize_delays=False, out_type="numpy")
    h = np.asarray(h)                                            # [rx, rx_ant, tx, tx_ant, time, freq]
    g = np.sum(np.abs(h) ** 2, axis=(1, 3))[:, :, 0, :]          # [rx, tx, freq]: matched weights over the gNB antennas
    g = g.reshape(U, S, len(txs), args.prb)
    np.savez_compressed(args.out, gain=g.astype(np.float64), pos=pos)
    lonlat = [[[round(float(v), 7) for v in (lon0 + x / (111320.0 * math.cos(math.radians(lat0))), lat0 + y / 111320.0)]
               for x, y, _ in pos[i]] for i in range(U)]
    meta = {"ok": True, "carrier_hz": fc, "prb": args.prb, "scs_hz": args.scs, "steps": S,
            "gnbs": [{"name": t["name"], "power_dbm": t["power_dbm"], "position": [round(float(v), 2) for v in t["position"]]} for t in txs],
            "panel": f"{cfg['rows']}x{cfg['cols']} {cfg['tx_pattern']}", "ues": ue_info, "lonlat": lonlat,
            "seconds": round(time.time() - t0, 1),
            "solver": {"max_depth": args.max_depth, "los": args.los, "specular": args.specular, "diffuse": args.diffuse,
                       "refraction": args.refraction, "diffraction": args.diffraction, "seed": args.seed}}
    Path(args.out).with_suffix(".json").write_text(json.dumps(meta))
    print(json.dumps({k: meta[k] for k in ("ok", "steps", "seconds", "ues")}))


if __name__ == "__main__":
    main()
