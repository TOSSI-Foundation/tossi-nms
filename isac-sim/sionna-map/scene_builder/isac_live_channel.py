#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""isac_live_channel.py - the pseudo-monostatic ISAC channel, streamed live to a running OCUDU DU.

The Live Simulation runs the real stack: OCUDU CU + DU (Sionna radio driver) and an OAI UE carrying the
ISAC sensing tap (ported from coranlabs/ISAC_node_nrUE). That UE stands for the receiver co-located on
the gNB mast: what it hears is the gNB's own downlink, arriving over

  * the direct coupling between the gNB's transmit and receive antennas (the dominant term), and
  * the echoes off the targets in the scene.

Both come from a Sionna sensing run of the scene (sense.json, monostatic pair): the coupling the run
computed (pair.leakage.coupling_db) and, per frame, every target's traced echo paths (delay, path gain,
Doppler). This script turns them into the DU's channel - the same wire format live_channel.py speaks
(OCUDU cir_zmq_receiver: magic 0x4F434952, version 1) - and keeps it moving in real time:

  * Levels: the coupling is the 0 dB reference, so the UE stays decodable whatever the absolute path
    loss; every echo keeps its traced level relative to it (gain_db - coupling_db), plus any extra
    isolation the user asks for (the README of ISAC_node_nrUE: the fix for a coupling-dominated map is
    physical isolation, so it is offered as exactly that).
  * Delay: each echo path is a short windowed-sinc kernel at its fractional delay, so the channel is
    sparse (the DU skips zero taps). Between two traced frames a path's delay follows its own Doppler,
    dtau/dt = -f_d / f_c, the same motion the Doppler describes.
  * Doppler: the DU picks a snapshot from the absolute sample time (index = t / dt, modulo the count
    when loop is set). The published series is one loop of --loop-s seconds with each path's Doppler
    rounded to a multiple of 1 / loop-s, so its phase runs continuously across the loop boundary and
    across republishes - the DU needs no change to see a moving target.

Not in the channel: the static scene clutter. A sensing run keeps only its summary (no paths), and
inventing geometry for it would make the map look right for the wrong reason.

Writes a status JSON every publish (--status) with the truth the receiver is scored against.
"""
import argparse
import json
import math
import os
import struct
import sys
import time

import numpy as np
import zmq

MAGIC = 0x4F434952
VERSION = 1
HEADER = struct.Struct("<8I2d")
C = 299_792_458.0


def encode(taps, fs_hz, sequence, snapshot_dt_s, loop):
    taps = np.ascontiguousarray(taps, dtype=np.complex64)
    ns, nrx, ntx, nt = taps.shape
    return HEADER.pack(MAGIC, VERSION, sequence & 0xFFFFFFFF, ns, ntx, nrx, nt,
                       1 if loop else 0, fs_hz, snapshot_dt_s) + taps.tobytes()


def kernel(frac_pos, half):
    """Hann-windowed sinc taps for a delay of frac_pos samples: (first index, values)."""
    centre = int(math.floor(frac_pos))
    idx = np.arange(centre - half + 1, centre + half + 1)
    x = idx - frac_pos
    w = 0.5 + 0.5 * np.cos(np.pi * np.clip(x / (half + 0.5), -1, 1))
    v = np.sinc(x) * w
    return int(idx[0]), v.astype(np.float64)


def pick_pair(d, index):
    pairs = d.get("pairs") or []
    if index is not None:
        return pairs[index]
    for p in pairs:
        if p.get("mode") == "monostatic":
            return p
    raise SystemExit("this sensing run has no monostatic pair")


C_MPS = 299792458.0


class RouteMotion:
    """A target on the route drawn in the Scenario Builder, as the Sionna run moved it: from the route's first
    point at its speed, round again if the route loops, else stopping at its end. Used between the run's
    frames (which are seconds apart) so the target follows the drawn path instead of a straight line from one
    traced position to the next. Only adopted when it lands on every traced position (checked in Timeline)."""

    def __init__(self, route_enu, speed, loop):
        pts = [np.asarray(q, dtype=float) for q in route_enu]
        if loop:
            pts = pts + [pts[0]]
        self.pts = pts
        self.cum = np.concatenate([[0.0], np.cumsum([np.linalg.norm(b - a) for a, b in zip(pts, pts[1:])])])
        self.length = float(self.cum[-1])
        self.speed = float(speed)
        self.loop = bool(loop)

    def xy(self, t):
        d = self.speed * t
        d = d % self.length if self.loop else min(max(d, 0.0), self.length)
        k = int(np.searchsorted(self.cum, d, side="right") - 1)
        k = max(0, min(k, len(self.pts) - 2))
        seg = self.cum[k + 1] - self.cum[k]
        u = (d - self.cum[k]) / seg if seg > 0 else 0.0
        return self.pts[k] + u * (self.pts[k + 1] - self.pts[k])


class Timeline:
    """The run's frames as a loop in time; truth and echo paths at any instant."""

    def __init__(self, pair, frame_interval_s, carrier_hz, max_paths, energy_share, sense=None, replay="loop"):
        self.frames = pair["frames"]
        self.fc = carrier_hz
        ts = [f["t_s"] for f in self.frames]
        self.t = np.asarray(ts, dtype=float)
        step = frame_interval_s if frame_interval_s > 0 else (ts[1] - ts[0] if len(ts) > 1 else 1.0)
        self.duration = float(self.t[-1] + step) if len(ts) > 1 else 1.0
        self.max_paths = max_paths
        self.energy_share = energy_share
        self.monostatic = pair.get("mode") == "monostatic"
        # loop: the run plays again from its start; once: it plays one time and the targets then hold where they ended
        self.replay = replay
        self.routes, self.route_note = {}, {}
        if sense is not None and self.monostatic:
            self._adopt_routes(sense)

    def _adopt_routes(self, sense):
        org = sense.get("origin_lonlat")
        if not org:
            return
        k = 111320.0 * math.cos(math.radians(org[1]))
        for it in (sense.get("inputs") or {}).get("targets") or []:
            name, route, speed = it.get("name"), it.get("route"), float(it.get("speed_mps") or 0.0)
            if not route or len(route) < 2 or speed <= 0:
                continue
            m = RouteMotion([((q[0] - org[0]) * k, (q[1] - org[1]) * 111320.0) for q in route], speed, it.get("route_loop"))
            # the gNB's antenna (where every echo path starts) and the check that this is the run's own motion
            tx, worst = None, 0.0
            for f in self.frames:
                tr = next((x for x in f["truth"] if x.get("target") == name), None)
                if not tr or tr.get("enu_m") is None:
                    continue
                worst = max(worst, float(np.linalg.norm(m.xy(f["t_s"]) - np.asarray(tr["enu_m"][:2], dtype=float))))
                if tx is None:
                    pth = next((q for q in ((tr.get("echo") or {}).get("paths") or []) if q.get("points")), None)
                    if pth:
                        tx = np.asarray(pth["points"][0], dtype=float)
            if tx is None or worst > 2.0:
                self.route_note[name] = f"not followed between frames (traced positions {worst:.1f} m off the route model)"
                continue
            self.routes[name] = (m, tx)
            self.route_note[name] = f"follows the drawn route between frames ({m.length:.0f} m{', looped' if m.loop else ''})"
        # One looping route: wrap the timeline after whole laps, so the target does not jump from where the run
        # ended back to the route's start.
        loops = [m for m, _ in self.routes.values() if m.loop]
        if len(self.routes) == 1 and len(loops) == 1:
            lap = loops[0].length / loops[0].speed
            n = int(self.duration // lap)
            if n >= 1:
                self.duration = n * lap

    def _geo(self, name, tl, z):
        """Range (one-way, from the gNB's antenna) and its rate at timeline time tl, on the drawn route."""
        m, tx = self.routes[name]
        def rng(t):
            xy = m.xy(t)
            return float(np.linalg.norm(np.array([xy[0], xy[1], z]) - tx)), xy
        r, xy = rng(tl)
        h = 0.05
        v = (rng(tl + h)[0] - rng(tl - h)[0]) / (2 * h)
        return r, v, xy

    def at(self, tl):
        held = self.replay == "once" and tl >= self.duration
        tl = min(tl, self.duration - 1e-3) if self.replay == "once" else tl % self.duration
        i = int(np.searchsorted(self.t, tl, side="right") - 1)
        i = max(0, min(i, len(self.frames) - 1))
        j = (i + 1) % len(self.frames)
        f0, f1 = self.frames[i], self.frames[j]
        span = (self.t[j] - self.t[i]) if j > i else (self.duration - self.t[i])
        a = (tl - self.t[i]) / span if span > 0 else 0.0
        dt_f = tl - self.t[i]
        targets = []
        for tr in f0["truth"]:
            if tr.get("mover"):
                continue
            nxt = next((x for x in f1["truth"] if x.get("target") == tr.get("target")), None)
            rng = tr.get("range_m")
            vel = tr.get("velocity_mps")
            enu = tr.get("enu_m")
            agl = tr.get("agl_m")
            if nxt is not None and rng is not None and nxt.get("range_m") is not None and j > i:
                rng = (1 - a) * rng + a * nxt["range_m"]
                if vel is not None and nxt.get("velocity_mps") is not None:
                    vel = (1 - a) * vel + a * nxt["velocity_mps"]
                # where it is, for the map: the traced positions, interpolated like the range
                if enu is not None and nxt.get("enu_m") is not None:
                    enu = [(1 - a) * float(e0) + a * float(e1) for e0, e1 in zip(enu, nxt["enu_m"])]
                if agl is not None and nxt.get("agl_m") is not None:
                    agl = (1 - a) * agl + a * nxt["agl_m"]
            paths = sorted((p for p in ((tr.get("echo") or {}).get("paths") or [])
                            if p.get("delay_s") is not None and p.get("gain_db") is not None),
                           key=lambda p: -p["gain_db"])
            kept, energy = [], 0.0
            total = sum(10 ** (p["gain_db"] / 10) for p in paths) or 1.0
            for p in paths[:self.max_paths]:
                kept.append(p)
                energy += 10 ** (p["gain_db"] / 10)
                if energy / total >= self.energy_share:
                    break
            name = tr.get("target")
            if name in self.routes and enu is not None and tr.get("range_m") is not None:
                # On the drawn route: where it is now, and every echo path moved by the change in round trip since
                # the traced frame (2 x range), its Doppler by the change in range rate.
                rng, vel, xy = self._geo(name, tl, float(enu[2]))
                enu = [float(xy[0]), float(xy[1]), float(enu[2])]
                d_r = rng - float(tr["range_m"])
                d_f = -2.0 * (vel - float(tr.get("velocity_mps") or 0.0)) * self.fc / C_MPS
                moved = [{**p, "delay_now_s": p["delay_s"] + 2.0 * d_r / C_MPS,
                          "doppler_hz": (p.get("doppler_hz") or 0.0) + d_f} for p in kept]
            else:
                moved = [{**p, "delay_now_s": p["delay_s"] - (p.get("doppler_hz") or 0.0) / self.fc * dt_f} for p in kept]
            if held:
                vel = 0.0
                moved = [{**p, "doppler_hz": 0.0} for p in moved]
            targets.append({
                "name": tr.get("target"), "range_m": rng, "velocity_mps": vel,
                "doppler_hz": 0.0 if held else ((-2.0 * vel * self.fc / C_MPS) if (name in self.routes and vel is not None) else tr.get("doppler_hz")),
                "enu_m": enu, "agl_m": agl, "motion": self.route_note.get(name, "straight between traced frames"),
                "status_in_run": tr.get("status"), "paths": moved,
                "energy_share": energy / total if paths else 0.0, "paths_total": len(paths),
            })
        return {"timeline_s": tl, "frame": i, "frames": len(self.frames), "targets": targets, "ended": held}


def strongest_truth(t, entries, fc, loop_s):
    mine = [p for p in t["paths"]]
    if not mine:
        return {"channel_range_m": None, "channel_velocity_mps": None, "channel_doppler_hz": None}
    p = max(mine, key=lambda x: x["gain_db"])
    f_q = round((p.get("doppler_hz") or 0.0) * loop_s) / loop_s
    lam = C / fc
    return {"channel_range_m": C * p["delay_now_s"] / 2.0, "channel_velocity_mps": -lam * f_q / 2.0,
            "channel_doppler_hz": f_q}


# The scene's static echoes go in on single taps, the strongest STATIC_MAX: every non-zero tap costs the DU's channel
# engine real time (167 cut the UE's TRS snapshots from 58/s to 13/s); a stationary echo is cancelled by the receiver's
# clutter filter anyway, so its fractional delay (one tap = 16 ns, 2.4 m) does not matter.
STATIC_MAX = 16
# Only echoes inside the radar's unambiguous range (the TRS comb: 416 m): a farther one would fold back into the
# window at a false range, and each farther tap stretches the DU's channel (the 1 km paths made it 237 taps long).
STATIC_RANGE_M = 416.0


def build(state, coupling_db, isolation_db, fs, loop_s, dt, half, max_taps, phase0, offset, statics=(), fade=None):
    n_snap = max(1, int(round(loop_s / dt)))
    # where everything sits: the coupling at 'offset' samples, each echo at offset + delay * fs
    entries = []
    dropped = []
    # The scene's own echoes (buildings, ground), standing still, at their traced level re the coupling.
    near = [q for q in statics if C * q["delay_s"] / 2.0 <= STATIC_RANGE_M]
    for k, p in enumerate(sorted(near, key=lambda q: -q["gain_db"])[:STATIC_MAX]):
        first, vals = int(round(offset + p["delay_s"] * fs)), np.ones(1)
        if first < 1 or first >= max_taps:
            continue
        rel_db = p["gain_db"] - (coupling_db - isolation_db)
        key = ("static", k)
        if key not in phase0:
            phase0[key] = np.random.default_rng(abs(hash(key)) % (2 ** 32)).uniform(0, 2 * np.pi)
        entries.append((first, vals, 10 ** (rel_db / 20.0), 0.0, phase0[key], rel_db, "static"))
    for t in state["targets"]:
        for k, p in enumerate(t["paths"]):
            pos = offset + p["delay_now_s"] * fs
            first, vals = kernel(pos, half)
            if first < 0 or first + len(vals) > max_taps:
                dropped.append({"target": t["name"], "delay_s": p["delay_now_s"], "gain_db": p["gain_db"]})
                continue
            rel_db = p["gain_db"] - (coupling_db - isolation_db)
            f_q = round((p.get("doppler_hz") or 0.0) * loop_s) / loop_s
            key = (t["name"], k)
            if key not in phase0:
                phase0[key] = np.random.default_rng(abs(hash(key)) % (2 ** 32)).uniform(0, 2 * np.pi)
            amp = 10 ** (rel_db / 20.0) * (fade or {}).get(t["name"], 1.0)
            entries.append((first, vals, amp, f_q, phase0[key], rel_db, t["name"]))
    nt = max([offset + 1] + [e[0] + len(e[1]) for e in entries])
    taps = np.zeros((n_snap, 1, 1, nt), dtype=np.complex64)
    taps[:, 0, 0, offset] = 1.0                                         # the direct coupling, 0 dB
    k = np.arange(n_snap) * dt
    for first, vals, amp, f_q, ph, _rel, _name in entries:
        rot = amp * np.exp(1j * (ph + 2 * np.pi * f_q * k))            # (n_snap,)
        taps[:, 0, 0, first:first + len(vals)] += (rot[:, None] * vals[None, :]).astype(np.complex64)
    return taps, entries, dropped


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--sense", required=True, help="the scene's sense.json (a Sionna sensing run)")
    ap.add_argument("--pair", type=int, default=None, help="pair index (default: the first monostatic pair)")
    ap.add_argument("--bind", default="tcp://127.0.0.1:5566", help="the DU's live= address (ZMQ PUB)")
    ap.add_argument("--fs", type=float, default=61.44e6, help="DU sample rate, Hz (must match ru_sdr srate)")
    ap.add_argument("--max-taps", type=int, default=256, help="the DU driver's tap ceiling")
    ap.add_argument("--loop-s", type=float, default=0.5, help="Doppler loop length, s (Doppler step 1/loop-s)")
    ap.add_argument("--no-clutter", action="store_true", help="leave the scene's static echoes out of the channel")
    ap.add_argument("--no-fluctuation", action="store_true",
                    help="hold each target's echo strength between traced frames (no Swerling III scintillation)")
    ap.add_argument("--replay", choices=("loop", "once"), default="loop",
                    help="at the end of the run: play it again, or hold the targets where they ended")
    ap.add_argument("--dt", type=float, default=0.00025, help="snapshot spacing inside the loop, s")
    ap.add_argument("--republish-s", type=float, default=0.5, help="seconds between geometry updates")
    ap.add_argument("--isolation-db", type=float, default=0.0, help="extra TX/RX isolation on top of the run's coupling")
    ap.add_argument("--half", type=int, default=4, help="sinc kernel half-length, taps")
    ap.add_argument("--coupling-tap", type=int, default=0, help="tap index of the direct coupling")
    ap.add_argument("--max-paths", type=int, default=4, help="echo paths kept per target (strongest first)")
    ap.add_argument("--energy", type=float, default=0.95, help="...or fewer, once they carry this share of the echo energy")
    ap.add_argument("--speed", type=float, default=1.0, help="timeline seconds per wall second (0 holds the geometry)")
    ap.add_argument("--start-s", type=float, default=0.0, help="timeline second to start at")
    ap.add_argument("--status", default="", help="write the live state (truth included) here, as JSON")
    a = ap.parse_args()

    d = json.load(open(a.sense))
    cfg = d.get("config") or {}
    pair = pick_pair(d, a.pair)
    coupling_db = float((pair.get("leakage") or {}).get("coupling_db"))
    fc = float(cfg.get("carrier_hz"))
    tl = Timeline(pair, float(cfg.get("frame_interval_s") or 0.0), fc, a.max_paths, a.energy, sense=d, replay=a.replay)
    # The coupling sits at tap 0, a pure delta. Delaying it to make room for kernel leading taps put the
    # dominant path at a fractional-free but nonzero delay, which the UE's per-RB sums over the TRS comb
    # turn into a resource-to-resource difference (measured live: a 0.5 ms alternation at -25 dB that
    # broke the receiver's --unfold). Echoes whose kernel would start before tap 0 (< ~10 m) are dropped.
    offset = a.coupling_tap
    statics = [] if a.no_clutter else ((pair.get("clutter") or {}).get("static_paths") or [])

    ctx = zmq.Context()
    sock = ctx.socket(zmq.PUB)
    sock.bind(a.bind)
    print(f"[isac-live] publishing on {a.bind}: pair {pair.get('tx')} -> {pair.get('rx')} ({pair.get('mode')}), "
          f"coupling {coupling_db:.1f} dB, +{a.isolation_db:.0f} dB isolation, {len(tl.frames)} frames over {tl.duration:.0f} s",
          flush=True)
    w0 = time.time()
    seq = 0
    phase0 = {}
    fade_rng = np.random.default_rng()
    fade = {}
    while True:
        t_wall = time.time()
        state = tl.at(a.start_s + (t_wall - w0) * a.speed)
        # Swerling III: a target's RCS scintillates as its aspect changes (a UAV at 3.5 GHz decorrelates within a
        # fraction of a second). A UAV has a dominant body plus smaller scatterers, so its power is chi-square with
        # 4 degrees of freedom (mean 1: the traced RCS stays the average; 1.7 % of draws fade >10 dB, against 10 %
        # for Swerling I's many-equal-scatterers). One draw per update, i.e. per ~CPI, on top of TR 38.901's
        # per-frame random components the trace already carries.
        fade = {} if a.no_fluctuation else {t["name"]: float(np.sqrt(fade_rng.gamma(2.0, 0.5))) for t in state["targets"]}
        taps, entries, dropped = build(state, coupling_db, a.isolation_db, a.fs, a.loop_s, a.dt, a.half,
                                       a.max_taps, phase0, offset, statics, fade)
        sock.send(encode(taps, a.fs, seq, a.dt, True))
        seq += 1
        out = {
            "ok": True, "seq": seq, "t_wall": t_wall, "pid": os.getpid(), "bind": a.bind,
            "sense": a.sense, "tx": pair.get("tx"), "rx": pair.get("rx"), "mode": pair.get("mode"),
            "coupling_db": coupling_db, "isolation_db": a.isolation_db, "carrier_hz": fc, "fs_hz": a.fs,
            "taps": int(taps.shape[-1]), "snapshots": int(taps.shape[0]), "loop_s": a.loop_s,
            "duration_s": tl.duration, "speed": a.speed, "replay": a.replay,
            **{k: state[k] for k in ("timeline_s", "frame", "frames", "ended")},
            "targets": [{
                **{k: t[k] for k in ("name", "range_m", "velocity_mps", "doppler_hz", "enu_m", "agl_m", "status_in_run",
                                     "energy_share", "paths_total", "motion")},
                "paths_used": len(t["paths"]),
                # What the receiver can be scored against: the strongest echo actually in the channel. Its
                # range is half its delay; its radial velocity follows its (rounded) Doppler, positive away.
                **strongest_truth(t, entries, fc, a.loop_s),
                # the strongest of this target's echo paths that made it into the channel, dB re the coupling
                "echo_rel_db": max([e[5] for e in entries if e[6] == t["name"]], default=None),
            } for t in state["targets"]],
            "dropped_paths": dropped,
            "fluctuation_db": {k: round(20 * np.log10(max(v, 1e-6)), 1) for k, v in fade.items()},
            "static_paths": len([e for e in entries if e[6] == "static"]),
            "static_strongest_rel_db": max([e[5] for e in entries if e[6] == "static"], default=None),
            "nonzero_taps": int(np.count_nonzero(np.abs(taps[0, 0, 0]) > 0)),
        }
        if a.status:
            tmp = a.status + ".tmp"
            with open(tmp, "w") as fh:
                json.dump(out, fh)
            os.replace(tmp, a.status)
        if seq == 1 or seq % 20 == 0:
            tg = "; ".join(f"{t['name']} {t['range_m']:.1f} m {t['velocity_mps']:+.2f} m/s" for t in state["targets"]
                           if t.get("range_m") is not None)
            print(f"[isac-live] seq {seq} t={state['timeline_s']:.1f}s frame {state['frame'] + 1}/{state['frames']} "
                  f"{taps.shape[-1]} taps ({out['nonzero_taps']} nonzero), {len(dropped)} path(s) beyond the window: {tg}",
                  flush=True)
        time.sleep(max(0.0, a.republish_s - (time.time() - t_wall)))


if __name__ == "__main__":
    main()
