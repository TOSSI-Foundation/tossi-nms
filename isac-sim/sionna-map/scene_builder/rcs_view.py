#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""rcs_view.py - the monostatic radar cross-section of a sensing-target class, as the sensing run
uses it (Sionna's TR 38.901 clause 7.9.2 models, the same objects sense.py builds).

Prints one JSON line: the RCS against the aspect angle around the target (the radar seen from
each azimuth, level with the target, from 30 deg below and from 30 deg above), its mean, the
spread of the random component sigma_S (log-normal, from the model's table), and a polar plot.

    rcs_view.py --cls uav-large
"""
import argparse
import base64
import io
import json
import math
import sys

import numpy as np

CLASSES = {"uav-small": ("uav-small-size", 1), "uav-large": ("uav-large-size", 2), "human": ("human", 2),
           "vehicle": ("vehicle-multi-sp", 2), "agv": ("agv-single-sp", 2)}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cls", required=True, choices=sorted(CLASSES))
    ap.add_argument("--step-deg", type=float, default=2.0)
    args = ap.parse_args()

    import mitsuba as mi
    from sionna.rt import load_scene
    from sionna.rt.rcs import TR38901SensingTarget
    from sionna.rt.rcs.tr38901.parameters import get_target_parameters

    otype, model = CLASSES[args.cls]
    scene = load_scene()
    tgt = TR38901SensingTarget("t", otype, model_type=model, position=[0.0, 0.0, 0.0], orientation=[0.0, 0.0, 0.0])
    scene.add(tgt)
    spst = tgt.scattering_model.spst
    n_sp = int(mi.Point3f(spst.lcs_positions).x.numpy().size) if hasattr(spst, "lcs_positions") else 1
    params = get_target_parameters(otype, model)
    az = np.radians(np.arange(0.0, 360.0, args.step_deg))
    cuts = {}
    for name, el in (("level", 0.0), ("from 30 deg below", -30.0), ("from 30 deg above", 30.0)):
        e = math.radians(el)
        # The radar at azimuth a (in the target's own frame, 0 = its nose), elevation e: the wave
        # travels from the radar to the target and the echo straight back (monostatic).
        to_radar = np.stack([np.cos(e) * np.cos(az), np.cos(e) * np.sin(az), np.full_like(az, math.sin(e))], 1)
        k_i, k_s = -to_radar, to_radar
        total = np.zeros(az.size)
        for p in range(max(1, n_sp)):
            sig = spst.eval_rcs(mi.Vector3f(mi.Float(k_i[:, 0]), mi.Float(k_i[:, 1]), mi.Float(k_i[:, 2])),
                                mi.Vector3f(mi.Float(k_s[:, 0]), mi.Float(k_s[:, 1]), mi.Float(k_s[:, 2])),
                                mi.Point3f(0.0, 0.0, 0.0), mi.UInt(np.zeros(az.size, np.uint32)),
                                mi.UInt(np.full(az.size, p, np.uint32)), 0)
            total += np.asarray(sig.numpy(), float)
        cuts[name] = (10 * np.log10(np.maximum(total, 1e-12))).round(2).tolist()

    std = float(params.sigma_s_db)
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig = plt.figure(figsize=(5.2, 4.6))
    ax = fig.add_subplot(111, projection="polar")
    ax.set_theta_zero_location("N")
    ax.set_theta_direction(-1)
    lo = min(min(v) for v in cuts.values())
    for (name, v), c in zip(cuts.items(), ("#0B6B4A", "#2563eb", "#b45309")):
        vv = np.r_[v, v[0]]
        aa = np.r_[az, az[0]]
        ax.plot(aa, vv - lo, color=c, lw=1.8, label=name)
        if name == "level":
            ax.fill_between(aa, np.maximum(vv - std - lo, 0), vv + std - lo, color=c, alpha=0.15,
                            label=f"+-1 sigma of sigma_S ({std:g} dB)")
    ticks = ax.get_yticks()
    ax.set_yticklabels([f"{t + lo:.0f}" for t in ticks], fontsize=7)
    ax.set_title(f"{args.cls}: monostatic RCS [dBsm] (TR 38.901 7.9.2, 0 deg = nose)", fontsize=9)
    ax.legend(fontsize=7, loc="lower left", bbox_to_anchor=(-0.15, -0.2))
    fig.tight_layout()
    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=90)
    plt.close(fig)
    print(json.dumps({"ok": True, "cls": args.cls, "object_type": otype, "model": model,
                      "azimuth_deg": np.degrees(az).round(1).tolist(), "cuts_dbsm": cuts,
                      "sigma_m_dbsm": float(params.sigma_m_db), "sigma_s_std_db": std,
                      "dimensions_m": list(params.dimensions),
                      "image": "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()}))


if __name__ == "__main__":
    sys.exit(main())
