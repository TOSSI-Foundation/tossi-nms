#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""comm_live_channel.py — a scene's gNB -> UE channel, live into a sionna DU (AI studio, Simulation).

isac_live_channel.py feeds the DU a sensing channel (the mast's own TX -> RX coupling and the targets' echoes). An
AI-RAN run wants the link a UE sees instead: this takes the channel channel_export.py kept for the scene (a, tau of the
traced paths), turns one TX -> RX link into the DU's taps (a Hann-windowed sinc per path, the strongest at 0 dB) and
publishes them on the DU's live= feed, in the same wire format (isac_live_channel.encode).

    python comm_live_channel.py channel.npz --rx 0 --tx 0 --bind tcp://0.0.0.0:5566

A UE on a route (--route-step-s): the export holds a receiver at each point along it; the link walks through them, back
and forth, each at its own gain relative to the route's best point, so the DU sees the UE's SNR and multipath change.
ponytail: steps between points, no interpolation; finer points (the export's ROUTE_POINTS) are the upgrade.
"""
import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from isac_live_channel import encode, kernel  # noqa: E402  the DU's wire format and the tap kernel, shared


def link(a: np.ndarray, tau: np.ndarray, rx: int, tx: int) -> tuple:
    """One link's path coefficients and delays, first antennas, first time step. a is Sionna's
    [rx, rx_ant, tx, tx_ant, path, time]; tau is the same without time, or [rx, tx, path]."""
    if a.ndim != 6:
        raise ValueError(f"a has shape {a.shape}, not [rx, rx_ant, tx, tx_ant, path, time]")
    if not (0 <= rx < a.shape[0] and 0 <= tx < a.shape[2]):
        raise ValueError(f"no link rx {rx} tx {tx} in a channel of {a.shape[0]} receivers and {a.shape[2]} transmitters")
    c = a[rx, 0, tx, 0, :, 0]
    t = tau[rx, 0, tx, 0, :] if tau.ndim == 5 else tau[rx, tx, :] if tau.ndim == 3 else None
    if t is None:
        raise ValueError(f"tau has shape {tau.shape}")
    keep = np.isfinite(t) & (t >= 0) & (np.abs(c) > 0)   # Sionna pads missing paths with tau -1, a 0
    return c[keep], t[keep]


def taps_from(c: np.ndarray, t: np.ndarray, fs: float, max_taps: int, half: int = 4) -> np.ndarray:
    """The DU's taps [1 snapshot, 1 rx, 1 tx, max_taps] for paths (c, t): the first arrival at tap `half - 1` (room for its
    kernel), the strongest path at 0 dB. Paths beyond the taps' delay are dropped."""
    taps = np.zeros(max_taps, dtype=np.complex128)
    if len(c):
        rel = (t - t.min()) * fs + (half - 1)
        for coef, pos in zip(c, rel):
            first, v = kernel(pos, half)
            for k, w in enumerate(v):
                i = first + k
                if 0 <= i < max_taps:
                    taps[i] += coef * w
        peak = np.abs(taps).max()
        if peak > 0:
            taps /= peak
    else:
        taps[0] = 1.0                                   # no path traced: a flat channel rather than none
    return taps.reshape(1, 1, 1, max_taps)


def within(t: np.ndarray, fs: float, max_taps: int, half: int = 4) -> np.ndarray:
    """Which paths taps_from keeps: those whose delay falls inside the taps."""
    if not len(t):
        return np.zeros(0, dtype=bool)
    return (t - t.min()) * fs + (half - 1) < max_taps


def kpis(c: np.ndarray, t: np.ndarray) -> dict:
    """What the link is, in numbers a dataset keeps beside the DU's metrics."""
    if not len(c):
        return {"paths": 0}
    p = np.abs(c) ** 2
    tot = p.sum()
    mean = (p * t).sum() / tot
    return {"paths": int(len(c)), "gain_db": round(float(10 * np.log10(tot)), 2),
            "rms_delay_spread_s": float(np.sqrt((p * (t - mean) ** 2).sum() / tot)),
            "strongest_share": round(float(p.max() / tot), 4), "first_arrival_s": float(t.min())}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("channel", help="channel_export.py's .npz (a, tau)")
    ap.add_argument("--rx", type=int, default=0, help="the UE's receiver index")
    ap.add_argument("--tx", type=int, default=0, help="the gNB's transmitter index")
    ap.add_argument("--bind", default="tcp://127.0.0.1:5566", help="the DU's live= address (ZMQ PUB)")
    ap.add_argument("--fs", type=float, default=61.44e6, help="DU sample rate, Hz (ru_sdr srate)")
    ap.add_argument("--max-taps", type=int, default=64, help="the DU driver's tap ceiling (TOSSI images: 64)")
    ap.add_argument("--half", type=int, default=4, help="sinc kernel half-length, taps")
    ap.add_argument("--republish-s", type=float, default=0.5)
    ap.add_argument("--status", default="", help="write the link's KPIs here, as JSON")
    ap.add_argument("--route-step-s", type=float, default=0.0,
                    help="a UE on its route: seconds at each receiver of the export, walking back and forth (0: --rx alone)")
    a = ap.parse_args()
    d = np.load(a.channel)
    walk = a.route_step_s > 0 and d["a"].shape[0] > 1
    rxs = list(range(d["a"].shape[0])) if walk else [a.rx]
    steps = []                                          # (taps, kpis) per receiver, the walk's points in order
    for rx in rxs:
        c, t = link(d["a"], d["tau"], rx, a.tx)
        # the numbers of the channel the DU gets: the paths within its taps (the rest are dropped)
        win = within(t, a.fs, a.max_taps, a.half)
        steps.append((taps_from(c, t, a.fs, a.max_taps, a.half),
                      {**kpis(c[win], t[win]), "paths_traced": int(len(c)), "paths_beyond_taps": int((~win).sum())}))
    if walk:
        # each point at its own strength: relative to the route's best point (0 dB), so the SNR follows the UE
        best = max((s_["gain_db"] for _t, s_ in steps if "gain_db" in s_), default=0.0)
        steps = [(tp * 10 ** ((s_.get("gain_db", best) - best) / 20.0), s_) for tp, s_ in steps]
    taps, k = steps[0]
    if walk:
        g = [s_.get("gain_db") for _t, s_ in steps]
        k = {**k, "route": {"points": len(steps), "step_s": a.route_step_s,
                            "gain_db_range": [min(x for x in g if x is not None), max(x for x in g if x is not None)]}}
    import zmq
    sock = zmq.Context().socket(zmq.PUB)
    sock.bind(a.bind)                                   # first: a port in use ends this before any status is written
    if a.status:
        Path(a.status).write_text(json.dumps({**k, "rx": a.rx, "tx": a.tx, "taps": a.max_taps, "bind": a.bind}))
    print(json.dumps({"publishing": a.bind, **k}), flush=True)
    seq = 0
    order = list(range(len(steps))) + list(range(len(steps) - 2, 0, -1))   # there and back: no jump at the end
    i, since = 0, time.time()
    while True:
        if walk and time.time() - since >= a.route_step_s:
            i, since = (i + 1) % len(order), time.time()
        sock.send(encode(steps[order[i]][0], a.fs, seq, a.republish_s, True))
        seq += 1
        time.sleep(a.republish_s)


if __name__ == "__main__":
    main()
