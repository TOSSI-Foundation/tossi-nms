# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Live Simulation: the ISAC chain running for real (ISAC > Simulation in the TOSSI NMS).

The CU, DU and UE run from the TOSSI RAN images through Helm: the deploy agent's stack isac-live-sim (tossi-ran-helm),
deployed from here over its API. This service keeps what needs the GPU and the receiver: the Sionna trace, the channel
publisher (the DU's live= feed, over the network) and the sensing receiver (the UE's --isac-udp target).

    OCUDU CU + DU (Sionna radio driver)  --rfsim-->  OAI UE with the ISAC sensing tap
          ^                                               |  CSI-RS / TRS least-squares estimates, UDP
          |  channel (ZMQ): coupling + target echoes      v
    isac_live_channel.py  <- the scene's Sionna sensing run      this module: ISAC_node_nrUE's receiver
                                                                 (range-Doppler, CA-CFAR, M-of-N tracker)

The UE stands for the receiver on the gNB mast (pseudo-monostatic, as in coranlabs/ISAC_node_nrUE): the
tap streams the channel estimates the UE already computes for CSI reporting, and the receiver turns them
into a range-Doppler map. The receiver is the fork's own code (tools/isac/isac_range_doppler.py),
imported from its checkout rather than rewritten, so what runs here is what the README measures.

What the channel carries is Live Simulation's own (live_channel.json), traced with Sionna for the scene's saved
targets when a run starts - independent of the Sionna Simulation page and its runs (user rule 2026-11-03): the coupling between the
gNB's transmit and receive panels and every target's traced echoes, replayed in real time. The truth the
receiver is scored against is the strongest echo actually published (isac_live_channel.py writes it).

Measured on this stack (2026-11-02) and shown on the page rather than hidden:
  * range tracks: a target at 90.9 m read 89.7-92.7 m (one 3.93 m range cell at 106 PRB);
  * velocity is folded into +/- lambda*rate/4 (~1.07 m/s at the 20 ms TRS repetition), as the README
    says of the default map; the fold is correct (-8.68 m/s read as -0.11 m/s);
  * --unfold picks the wrong fold here: the UE's TRS estimates alternate between resources by ~-25 dB,
    which corrupts the 0.5 ms pair the unfold relies on. Offered, labelled, off by default;
  * an echo more than ~70 dB below the coupling vanishes in the UE's 16-bit estimate: the simulated
    link adds no thermal noise to dither it. Extra isolation (the README's own fix) brings it back.
"""
from __future__ import annotations

import collections
import importlib.util
import json
import os
import socket
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Optional
from datetime import datetime
import re

import numpy as np
from fastapi import APIRouter, Depends, Request
from fastapi.responses import FileResponse, JSONResponse

from .auth import require_user
from . import sionna_bridge as sb
from . import runs_store as rstore

router = APIRouter(prefix="/api/isac", tags=["isac-live"], dependencies=[Depends(require_user)])

# the receiver: ISAC_node_nrUE's tools, the copy beside this app taken from the isac-node image the UE runs (REVISION)
ISAC_TOOLS = Path(os.environ.get("SKYLINE_ISAC_TOOLS", str(Path(__file__).resolve().parents[1] / "isac-tools")))
PUBLISHER = Path(__file__).resolve().parents[1] / "sionna-map" / "scene_builder" / "isac_live_channel.py"
STATUS_FILE = Path("/tmp/skyline_isac_live.json")
PUB_LOG = Path("/tmp/skyline_isac_publisher.log")
PING_LOG = Path("/tmp/skyline_isac_ping.log")
_UE_METRIC = re.compile(r"^(\S+) \[METRICS \] Scheduler UE .*?metrics: (.*)$")
_PING = re.compile(r"icmp_seq=(\d+) .*time=([\d.]+) ms")
UDP_PORT = int(os.environ.get("SKYLINE_ISAC_PORT", "5556"))
C = 299_792_458.0


def _bad(msg: str, code: int = 400):
    return JSONResponse({"ok": False, "error": msg}, status_code=code)


def _tool():
    """ISAC_node_nrUE's receiver module, loaded from its checkout."""
    path = ISAC_TOOLS / "isac_range_doppler.py"
    if not path.exists():
        raise FileNotFoundError(f"ISAC_node_nrUE tools not found at {ISAC_TOOLS} (set SKYLINE_ISAC_TOOLS)")
    spec = importlib.util.spec_from_file_location("isac_range_doppler", str(path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# Live Simulation's own channel, independent of the Sionna Simulation page: the scene's saved targets traced with
# Sionna (sense.py, the same tracer) into live_channel.json - monostatic, the gNB's own antenna, no background movers,
# frames covering the targets' route - and reused until the targets, the scene or the antenna direction change.
LIVE_CHANNEL = "live_channel.json"
LIVE_CHANNEL_OPTS = {"panel": "own", "bistatic": False, "movers": "none", "n_symbols": 128, "route_mode": "saved",
                     "rcs_fluctuation": True, "static_paths": 1}      # static_paths: traced with the scene's echoes listed


def _route_len_m(route) -> float:
    if not route or len(route) < 2:
        return 0.0
    k = 111320.0 * __import__("math").cos(__import__("math").radians(route[0][1]))
    pts = [((q[0] - route[0][0]) * k, (q[1] - route[0][1]) * 111320.0) for q in route]
    return sum(((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2) ** 0.5 for a, b in zip(pts, pts[1:]))


def _channel_timing(targets) -> tuple:
    """(frames, seconds apart): one lap of the longest route (or its length once), else 60 s; at most 30 frames."""
    dur = 0.0
    for t in targets or []:
        r, v = t.get("route"), float(t.get("speed_mps") or 0.0)
        if r and len(r) >= 2 and v > 0:
            L = _route_len_m(r) + (_route_len_m([r[-1], r[0]]) if t.get("route_loop") else 0.0)
            dur = max(dur, L / v)
    dur = dur or 60.0
    frames = int(min(30, max(8, round(dur / 4))))
    return frames, round(max(0.5, dur / frames), 2)


def _channel_key(d: Path, az: dict) -> str:
    import hashlib
    h = hashlib.sha256()
    for f in ("targets.json", "package.json"):
        try:
            h.update((d / f).read_bytes())
        except OSError:
            h.update(b"-")
    h.update(json.dumps(az or {}, sort_keys=True).encode())
    h.update(json.dumps(LIVE_CHANNEL_OPTS, sort_keys=True).encode())
    return h.hexdigest()[:16]


# What this stack can see, measured on it (2026-11-02): an echo more than ~70 dB below the panel-to-panel coupling
# vanishes in the UE's 16-bit CSI estimate; range is carried to the unambiguous range (416 m at 106 PRB) since the DU takes
# 256 taps (it took 64, ~150 m, until 2026-11-03).
SEEN_REL_DB, SEEN_RANGE_M = -70.0, 416.0


def _visibility(pair, coupling_db) -> list:
    """Per target, from the traced channel: in how many frames its echo is one this stack can see, the strongest
    echo against the coupling, whether any echo is line of sight, and how high it flies."""
    out = {}
    for f in pair.get("frames") or []:
        for tr in f.get("truth") or []:
            if tr.get("mover"):
                continue
            v = out.setdefault(tr.get("target"), {"name": tr.get("target"), "frames": 0, "seen_frames": 0, "los_frames": 0,
                                                 "best_rel_db": None, "agl_min": None, "agl_max": None, "range_min": None})
            v["frames"] += 1
            paths = (tr.get("echo") or {}).get("paths") or []
            best = max((x["gain_db"] for x in paths if x.get("gain_db") is not None), default=None)
            rel = None if best is None else best - coupling_db
            if rel is not None and (v["best_rel_db"] is None or rel > v["best_rel_db"]):
                v["best_rel_db"] = round(rel, 1)
            if any(x.get("kind") == "line of sight" for x in paths):
                v["los_frames"] += 1
            r = tr.get("range_m")
            if rel is not None and rel >= SEEN_REL_DB and r is not None and r <= SEEN_RANGE_M:
                v["seen_frames"] += 1
            a = tr.get("agl_m")
            if a is not None:
                v["agl_min"] = a if v["agl_min"] is None else min(v["agl_min"], a)
                v["agl_max"] = a if v["agl_max"] is None else max(v["agl_max"], a)
            if r is not None:
                v["range_min"] = r if v["range_min"] is None else min(v["range_min"], r)
    for v in out.values():
        why = []
        if not v["seen_frames"]:
            if not v["los_frames"]:
                why.append("no line of sight from the gNB in any frame: its echoes only bend round buildings")
            if v["best_rel_db"] is None or v["best_rel_db"] < SEEN_REL_DB:
                why.append(f"strongest echo {v['best_rel_db']} dB re the coupling (this stack sees down to about {SEEN_REL_DB:.0f} dB)")
            if v["range_min"] is not None and v["range_min"] > SEEN_RANGE_M:
                why.append(f"never closer than {v['range_min']:.0f} m (this stack sees to about {SEEN_RANGE_M:.0f} m)")
        v["why"] = why
    return list(out.values())


def channel_state(d: Path, az: dict) -> dict:
    """What the scene's live channel is: traced or not, for the targets saved now or for older ones."""
    from .sensing_bridge import read_targets
    saved = read_targets(d)
    out = {"ok": True, "saved_targets": [t.get("name") for t in saved], "exists": False, "fresh": False,
           "frames_planned": _channel_timing(saved)[0], "interval_planned_s": _channel_timing(saved)[1]}
    f = d / LIVE_CHANNEL
    if not f.exists():
        return out
    try:
        ch = json.loads(f.read_text())
        pair = next(x for x in ch["pairs"] if x.get("mode") == "monostatic")
    except Exception:
        return out
    inp = ch.get("inputs") or {}
    out.update(exists=True, fresh=inp.get("key") == _channel_key(d, az), traced_at=inp.get("traced_at"),
               frames=len(pair.get("frames") or []), frame_interval_s=(ch.get("config") or {}).get("frame_interval_s"),
               coupling_db=(pair.get("leakage") or {}).get("coupling_db"), tx=pair.get("tx"), origin_lonlat=ch.get("origin_lonlat"),
               targets=[t.get("name") for t in (inp.get("targets") or [])],
               routed=[{"name": t.get("name"), "loop": bool(t.get("route_loop"))} for t in (inp.get("targets") or []) if t.get("route")],
               visibility=_visibility(pair, (pair.get("leakage") or {}).get("coupling_db") or 0.0))
    return out


class _TraceJob:
    """What sionna_bridge._stream expects of a job: lines go to a callback; Stop cancels it."""
    def __init__(self, on_line):
        self.on_line, self.cancelled, self.proc = on_line, False, None
        self.log = collections.deque(maxlen=200)          # _stream quotes its tail when the tracer fails

    def emit(self, line):
        self.log.append(line.rstrip())
        self.on_line(line)

    def set(self, **k):
        pass


def trace_channel(d: Path, az: dict, on_line=lambda l: None, holder=None) -> dict:
    """Trace the scene's live channel with Sionna (sense.py) into live_channel.json."""
    from . import sensing_bridge as sbr
    cell, why = sb.real_du_cell(d)
    if not cell:
        raise RuntimeError(why)
    targets = sbr.read_targets(d)
    if not targets:
        raise RuntimeError("this scene has no saved targets - place them in the Scenario Builder (Sensing setup) and Save")
    frames, interval = _channel_timing(targets)
    tmp = d / "live_channel.tracing.json"
    built = sbr._sense_command(d, cell, {**LIVE_CHANNEL_OPTS, "frames": frames, "frame_interval_s": interval,
                                         "azimuth_deg": az or {}}, tmp)
    if not isinstance(built, dict):
        try:
            raise RuntimeError(json.loads(built.body).get("error"))
        except (AttributeError, ValueError):
            raise RuntimeError("the channel trace could not be set up") from None
    job = _TraceJob(on_line)
    if holder is not None:
        holder.append(job)
    sb._stream(job, built["cmd"], built["timeout"])
    if job.cancelled:
        raise RuntimeError("the channel trace was stopped")
    full = json.loads(tmp.read_text())
    used = json.loads(built["targets_file"].read_text()).get("targets", [])
    full["inputs"] = {"targets": used, "options": built["options"], "key": _channel_key(d, az), "traced_at": time.time(),
                      "for": "live simulation"}
    (d / LIVE_CHANNEL).write_text(json.dumps(full))
    tmp.unlink(missing_ok=True)
    return {"frames": frames, "frame_interval_s": interval}


# A live run is kept: every range-Doppler map (quantised to 0.25 dB, 8 bit), with its truth, estimate and tracks,
# in the run's own folder; when it stops, videos of the map, the range-Doppler chart and the range / velocity


# A live run is kept: every range-Doppler map (quantised to 0.25 dB, 8 bit), with its truth, estimate and tracks,
# in the run's own folder (the runs store).
REC_Q_OFFSET_DB, REC_Q_STEP_DB = -10.0, 0.25


class Recorder:
    def __init__(self, run_id: str, meta: dict):
        self.run_id = run_id
        self.dir = rstore.run_dir(run_id)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.meta = meta
        self.frames = open(self.dir / "frames.jsonl", "w")
        self.maps = open(self.dir / "maps.u8", "wb")
        self.shape = None
        self.n = 0
        self.lock = threading.Lock()

    def add(self, frame: dict):
        db = np.asarray(frame["map"]["db"], dtype=float)
        ceil = float(frame["map"]["noise_ceiling_db"])
        with self.lock:
            if self.frames.closed:
                return
            if self.shape is None:
                self.shape = list(db.shape)
                self.meta.update(ranges_m=frame["map"]["ranges_m"], velocities_mps=frame["map"]["velocities_mps"])
            if list(db.shape) != self.shape:
                return
            q = np.clip(np.round((db - ceil - REC_Q_OFFSET_DB) / REC_Q_STEP_DB), 0, 255).astype(np.uint8)
            self.maps.write(q.tobytes())
            tr = frame.get("truth") or {}
            rec = {"t": frame["t"], "ceil": ceil, "score": frame["score"], "tracks": frame["tracks"],
                   "detections": frame["detections"][:8], "radar": frame["radar"],
                   "truth": {k: tr.get(k) for k in ("timeline_s", "duration_s", "replay", "ended")} | {
                       "targets": [{k: x.get(k) for k in ("name", "range_m", "velocity_mps", "enu_m", "agl_m", "echo_rel_db",
                                                          "channel_range_m", "motion")} for x in (tr.get("targets") or [])]}}
            self.frames.write(json.dumps(_plain(rec)) + "\n")
            self.n += 1

    def close(self) -> dict:
        with self.lock:
            if not self.frames.closed:
                self.frames.close()
                self.maps.close()
            self.meta.update(frames=self.n, shape=self.shape, quant={"offset_db": REC_Q_OFFSET_DB, "step_db": REC_Q_STEP_DB},
                             ended=time.time())
            (self.dir / "meta.json").write_text(json.dumps(_plain(self.meta), indent=1))
        return self.meta


def _summarise(rdir: Path) -> dict:
    """What the run found and how it ran, from its folder: the maps (frames.jsonl), the receiver's link
    (link.json) and the DU's UE metrics and ping (comm.json). Rebuilt from the files each time, so the row
    written after the videos keeps it."""
    rows = []
    try:
        with open(rdir / "frames.jsonl") as fh:
            rows = [json.loads(x) for x in fh if x.strip()]
    except OSError:
        pass
    sc = [r["score"] for r in rows]
    with_truth = [x for x in sc if x.get("truth_range_m") is not None]
    radar0 = rows[0]["radar"] if rows else {}
    res = radar0.get("range_resolution_m") or 3.93
    vres = radar0.get("velocity_resolution_mps")
    scored = [x for x in with_truth if x.get("range_error_m") is not None]
    within = [x for x in scored if abs(x["range_error_m"]) <= res]

    def med(v):
        return sorted(v)[len(v) // 2] if v else None

    out = {"maps": len(rows), "duration_s": (rows[-1]["t"] - rows[0]["t"]) if len(rows) > 1 else 0.0,
           "found_pct": round(100.0 * len(within) / len(with_truth), 1) if with_truth else None,
           "reported_pct": round(100.0 * len(scored) / len(with_truth), 1) if with_truth else None,
           "median_range_error_m": med([abs(x["range_error_m"]) for x in scored]),
           "median_velocity_error_mps": med([abs(x["velocity_error_mps"]) for x in scored if x.get("velocity_error_mps") is not None]),
           "range_cell_m": res}
    # detection by true range (50 m bands), the speed estimate, what else the receiver reported
    bands: dict = {}
    for x in with_truth:
        band = int(x["truth_range_m"] // 50) * 50
        n, f = bands.get(band, (0, 0))
        bands[band] = (n + 1, f + (1 if (x.get("range_error_m") is not None and abs(x["range_error_m"]) <= res) else 0))
    out["found_by_range"] = [{"from_m": band, "to_m": band + 50, "maps": n, "found": f, "found_pct": round(100.0 * f / n, 1)}
                             for band, (n, f) in sorted(bands.items())]
    if vres and within:
        ok = [x for x in within if x.get("velocity_error_mps") is not None and abs(x["velocity_error_mps"]) <= vres]
        out["velocity_in_one_cell_pct"] = round(100.0 * len(ok) / len(within), 1)
    out["found_snr_median_db"] = med([x["est_snr_db"] for x in within if x.get("est_snr_db") is not None])
    if rows:
        out["detections_per_map"] = round(sum(len(r.get("detections") or []) for r in rows) / len(rows), 2)
        fal = 0
        for r in rows:
            tr = (r.get("score") or {}).get("truth_range_m")
            fal += sum(1 for t in (r.get("tracks") or []) if tr is None or abs(t["range_m"] - tr) > 2 * res)
        out["false_tracks_per_map"] = round(fal / len(rows), 2)
        out["radar"] = {k: radar0.get(k) for k in ("prf_hz", "cpi", "cpi_s", "range_resolution_m", "velocity_resolution_mps",
                                                     "v_unamb_mps", "max_range_amb_m", "min_range_m", "clutter_rank", "unfold")}
    # the receiver's link and the noise it added
    try:
        lk = json.loads((rdir / "link.json").read_text())
        ln, nz = lk.get("link") or {}, lk.get("noise") or {}
        first = ln.get("first") or {}
        out["receiver"] = {"snapshots": ln.get("snapshots"), "snapshots_per_s": round(ln["rate"], 1) if ln.get("rate") else None,
                           "lost": ln.get("lost"), "kept": ln.get("kept"), "resyncs": ln.get("resyncs"), "csi_type": ln.get("csi_type"),
                           "h_median": ln.get("h_median"), "pci": first.get("pci"), "dl_freq_hz": first.get("dl_freq_hz"),
                           "n_rb": first.get("n_rb"), "scs_khz": first.get("scs_khz"), "ue_ip": lk.get("ue_ip")}
        if nz:
            out["noise"] = {"snr_per_csi_value_db": nz.get("snr_value_db"), "snr_per_re_db": nz.get("snr_re_db"),
                            "floor_dbm_per_re": nz.get("floor_dbm_per_re"), "noise_figure_db": nz.get("nf_db")}
    except (OSError, ValueError):
        pass
    # the DU scheduler's view of the UE and the keep-alive ping
    try:
        cm = json.loads((rdir / "comm.json").read_text())
        sch = cm.get("scheduler") or []

        def num(k):
            return [r[k] for r in sch if isinstance(r.get(k), (int, float))]

        def mean(k):
            v = num(k)
            return round(sum(v) / len(v), 1) if v else None

        if sch:
            ok_dl, nok_dl, ok_ul, nok_ul = sum(num("dl_ok")), sum(num("dl_nok")), sum(num("ul_ok")), sum(num("ul_nok"))
            out["link_metrics"] = {
                "reports": len(sch), "cqi_median": med(num("cqi")), "dl_mcs_median": med(num("dl_mcs")),
                "ul_mcs_median": med(num("ul_mcs")), "dl_throughput_mean_bps": mean("dl_brate_bps"),
                "ul_throughput_mean_bps": mean("ul_brate_bps"),
                "dl_block_error_pct": round(100.0 * nok_dl / (ok_dl + nok_dl), 2) if ok_dl + nok_dl else None,
                "ul_block_error_pct": round(100.0 * nok_ul / (ok_ul + nok_ul), 2) if ok_ul + nok_ul else None,
                "pusch_snr_median_db": med(num("pusch_snr_db"))}
        pg = cm.get("ping") or {}
        if pg:
            out["ping"] = {k: pg.get(k) for k in ("target", "sent", "received", "loss_pct", "rtt_ms_avg", "rtt_ms_p95")}
    except (OSError, ValueError):
        pass
    return out


class Receiver:
    """The fork's receiver chain on the UDP stream, refreshed every `update_every` snapshots.

    Mirrors the order of isac_range_doppler.main(): parse, lock onto one CSI type, align to the direct
    path, keep a CPI, clutter removal + range FFT + Doppler (RangeDoppler.compute), the 'noise' scale,
    the direct-path blanking, CA-CFAR detection and the M-of-N tracker."""

    def __init__(self, params: dict):
        self.p = params
        self.stop_flag = threading.Event()
        self.lock = threading.Lock()
        self.latest: Optional[dict] = None
        self.link = {"snapshots": 0, "rate": None, "lost": 0, "h_median": None, "csi_type": None,
                     "first": None, "error": None, "listening": False,
                     # where snapshots go: kept after the CSI-type lock, a full CPI held, maps computed
                     "kept": 0, "ready": 0, "updates": 0, "resyncs": 0}
        self.history = collections.deque(maxlen=600)
        self.recorder: Optional[Recorder] = None
        self.noise: Optional[dict] = None
        self._rng = np.random.default_rng()
        self._hc = None
        # the radio's delay: the rfsimulator runs slower than real time, so the CSI the radar maps shows the target as it
        # was a while before the truth the publisher writes now. Measured from the radar's own hits (a time shift only,
        # never a range offset): the truth over time, the hits, the shift that lines them up best.
        self._th: collections.deque = collections.deque(maxlen=900)   # (wall s, range m, velocity m/s)
        self._hits: collections.deque = collections.deque(maxlen=60)  # (CPI middle wall s, estimated range m)
        self._lag = 0.0
        self.thread = threading.Thread(target=self._run, name="isac-receiver", daemon=True)

    def start(self):
        self.thread.start()

    def stop(self):
        self.stop_flag.set()
        self.link["listening"] = False

    def _run(self):
        try:
            self._loop()
        except Exception as e:                       # noqa: BLE001 - surfaced on the page
            import traceback
            self.link["error"] = f"{type(e).__name__}: {e} | " + traceback.format_exc()[-600:]

    def _loop(self):
        t = _tool()
        p = self.p
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4 << 20)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind(("0.0.0.0", UDP_PORT))
        sock.settimeout(0.5)
        self.link["listening"] = True
        want = {"trs": 0, "csirs": 1}.get(p["csi_type"])
        proc = tracker = None
        ranges = None
        range_res = None
        last_seq = None
        n_since = 0
        rate_win: collections.deque = collections.deque(maxlen=400)
        cpi_times: collections.deque = collections.deque(maxlen=max(2, int(p["cpi"])))   # when the CPI's snapshots came
        while not self.stop_flag.is_set():
            try:
                data = sock.recv(65536)
            except socket.timeout:
                continue
            snap = t.parse(data)
            if snap is None:
                continue
            now = time.time()
            rate_win.append(now)
            self.link["snapshots"] += 1
            if len(rate_win) > 20:
                self.link["rate"] = (len(rate_win) - 1) / max(rate_win[-1] - rate_win[0], 1e-6)
            if last_seq is not None and snap.seq != (last_seq + 1) & 0xFFFFFFFF:
                lost = (snap.seq - last_seq - 1) & 0xFFFFFFFF
                if snap.seq < last_seq and lost > 0x7FFFFFFF:          # UE restarted: start over
                    proc = None
                else:
                    self.link["lost"] += lost
            last_seq = snap.seq
            if want is not None and snap.csi_type != want:
                continue
            self.link["csi_type"] = {0: "TRS", 1: "CSI-RS"}.get(snap.csi_type, str(snap.csi_type))
            self.link["h_median"] = float(np.median(np.abs(snap.h)))
            if self.noise:
                # Thermal noise on the estimate, as the receiver would have it: complex Gaussian at the level the
                # traced link budget puts it below the coupling (which dominates |H|; tracked slowly).
                hc = float(np.sqrt(np.mean(np.abs(snap.h) ** 2)))
                self._hc = hc if self._hc is None else 0.99 * self._hc + 0.01 * hc
                sig = self._hc * 10 ** (-self.noise["snr_value_db"] / 20.0) / np.sqrt(2.0)
                snap.h = snap.h + sig * (self._rng.standard_normal(snap.h.shape) + 1j * self._rng.standard_normal(snap.h.shape))
            if proc is None:
                slot_us = 1000.0 / (snap.slots_per_frame / 10.0)
                sc = snap.rb_step * 12 * snap.scs_khz * 1e3
                lam = C / snap.dl_freq_hz
                max_range_amb = C / (2.0 * sc)
                n_rb = snap.h.shape[1]
                range_res = C / (2.0 * n_rb * sc)
                ranges = t.range_axis(p["range_fft"], sc)
                win_fn, mainlobe = t.WINDOWS["hann"]
                min_range = p["min_range"] if p["min_range"] > 0 else round(mainlobe * range_res, 2)
                proc = t.RangeDoppler(p["cpi"], p["range_fft"], True, True, p["clutter_rank"], 40.0,
                                      range_per_bin=max_range_amb / p["range_fft"], window=win_fn)
                proc.lam = lam
                proc.unfold = p["unfold"]
                tracker = t.Tracker(3.0 * range_res, 0.5, 3, 5, 5)
                geo = {"slot_us": slot_us, "lam": lam, "range_res_m": range_res, "max_range_amb_m": max_range_amb,
                       "min_range_m": min_range, "dl_freq_hz": snap.dl_freq_hz, "n_rb": n_rb, "scs_khz": snap.scs_khz,
                       "rb_step": snap.rb_step, "pci": snap.nid_cell, "num_rx": snap.num_rx, "wire_version": snap.version}
                self.link["first"] = geo
                args = _Args(p["max_range"], min_range)
            self.link["kept"] += 1
            proc.add(snap, geo["slot_us"])
            cpi_times.append(now)
            self.link["resyncs"] = proc.discontinuities
            if not proc.ready():
                continue
            self.link["ready"] += 1
            n_since += 1
            if n_since < p["update_every"]:
                continue
            n_since = 0
            cpi_s = proc.span()
            rep = proc.repetition_dt()
            if not cpi_s or not rep:
                continue
            rate_unamb = 1.0 / rep
            v_unamb = geo["lam"] * rate_unamb / 4.0
            v_max = v_unamb
            v_disp = p["unfold_max_v"] if p["unfold"] else v_max
            vels = t.velocity_axis(v_max, p["cpi"])
            mag = proc.compute(2.0 * v_max / geo["lam"], 2.0 * vels / geo["lam"])
            if p["unfold"] and proc.pair_vel is not None:
                mag, vels = t.unfold_folds(mag, vels, proc.pair_vel, v_max, v_disp)
            mag_db = 20 * np.log10(mag + 1e-12)
            mag_db -= np.median(mag_db, axis=0, keepdims=True)          # the tool's 'noise' scale
            mag_db[:, ranges < geo["min_range_m"]] = 0.0
            dets = t.detect(mag, ranges, vels, args, geo["range_res_m"])
            confirmed = tracker.update(dets)
            keep = ranges <= p["max_range"]
            ceil = float(t.noise_ceiling_db(mag_db.shape[0] * int(keep.sum())))
            truth = _read_truth()
            tnow = time.time()
            t_mid = 0.5 * (cpi_times[0] + cpi_times[-1]) if cpi_times else tnow   # the map is the CPI's
            t0 = next((x for x in (truth or {}).get("targets") or [] if x.get("channel_range_m") is not None), None)
            if t0 is not None:
                self._th.append((tnow, float(t0["channel_range_m"]), float(t0["channel_velocity_mps"])))
            at = self._truth_at(t_mid - self._lag)
            frame = self._frame(mag_db[:, keep], ranges[keep], vels, dets, confirmed, truth, v_unamb, cpi_s,
                                rate_unamb, ceil, proc, geo, at, tnow - t_mid + self._lag)
            est = frame["score"].get("est_range_m")
            if at is not None and est is not None and abs(est - at[0]) < 15.0:
                self._hits.append((t_mid, est))
                self._calibrate()
            frame = _plain(frame)
            with self.lock:
                self.latest = frame
                self.history.append(frame["score"])
            self.link["updates"] += 1
            if self.recorder is not None:
                try:
                    self.recorder.add(frame)
                except Exception as exc:                 # noqa: BLE001 - a recording fault must not stop the radar
                    self.link["error"] = f"recording: {exc}"
        sock.close()
        self.link["listening"] = False

    def _truth_at(self, t: float) -> Optional[tuple]:
        """(range, velocity) of the target at wall time t, from the truth history: linear between two readings, the
        nearer one across a jump (the route's loop starting over)."""
        th = self._th
        if not th or t < th[0][0]:
            return None
        if t >= th[-1][0]:
            return th[-1][1], th[-1][2]
        lo, hi = 0, len(th) - 1
        while hi - lo > 1:
            mid = (lo + hi) // 2
            if th[mid][0] <= t:
                lo = mid
            else:
                hi = mid
        (ta, ra, va), (tb, rb, vb) = th[lo], th[hi]
        if abs(rb - ra) > 30.0 or tb <= ta:
            return (ra, va) if t - ta < tb - t else (rb, vb)
        w = (t - ta) / (tb - ta)
        return ra + w * (rb - ra), va + w * (vb - va)

    def _calibrate(self):
        """The radio's delay: the shift (0-2 s) that puts the recent hits closest to the truth (median error)."""
        if len(self._hits) < 8:
            return
        best, cost = self._lag, None
        for lag in np.arange(0.0, 2.001, 0.05):
            errs = [abs(est - a[0]) for tm, est in self._hits if (a := self._truth_at(tm - lag)) is not None]
            if len(errs) < 8:
                continue
            c = float(np.median(errs))
            if cost is None or c < cost:
                best, cost = float(lag), c
        self._lag = 0.7 * self._lag + 0.3 * best

    def _frame(self, mag_db, ranges, vels, dets, confirmed, truth, v_unamb, cpi_s, rate_unamb, ceil, proc, geo, at=None,
               lag=0.0):
        # A map small enough to send twice a second: max-pool the range axis to <= 240 columns.
        n_r = mag_db.shape[1]
        step = max(1, int(np.ceil(n_r / 240)))
        cols = int(np.ceil(n_r / step))
        pad = np.full((mag_db.shape[0], cols * step), -60.0)
        pad[:, :n_r] = mag_db
        pooled = pad.reshape(mag_db.shape[0], cols, step).max(axis=2)
        r_axis = ranges[::step][:cols]
        tgt = (truth or {}).get("targets") or []
        t0 = next((x for x in tgt if x.get("channel_range_m") is not None), None)
        score = {"t": time.time(), "truth_range_m": None, "truth_velocity_mps": None, "truth_velocity_folded_mps": None,
                 "est_range_m": None, "est_velocity_mps": None, "est_snr_db": None, "source": None,
                 "range_error_m": None, "velocity_error_mps": None, "tracks": len(confirmed), "detections": len(dets),
                 # where the target truly is, for the map (ENU metres from the sensing run's origin)
                 "truth_name": None, "truth_enu_m": None, "truth_agl_m": None, "truth_lag_s": round(lag, 3)}
        if t0 is not None:
            # where the target was when the radio saw what this map shows (at: the truth lag seconds back); the truth
            # read now is further on (a 9 m/s drone ~4-8 m, which read as a constant "off by" on every estimate)
            vt = float(at[1]) if at is not None else float(t0["channel_velocity_mps"])
            score["truth_range_m"] = float(at[0]) if at is not None else float(t0["channel_range_m"])
            score["truth_name"] = t0.get("name")
            score["truth_enu_m"] = t0.get("enu_m")
            score["truth_agl_m"] = t0.get("agl_m")
            score["truth_velocity_mps"] = vt
            # Folded as a real Doppler folds: on the TRS burst period (the 19.5 ms repetition plus the 0.5 ms pair inside each
            # burst = 20 ms), not on the receiver's 19.5 ms axis - folding on that read a correct estimate 0.22 m/s off
            # (an 8 m/s drone: the estimates matched 50.0 Hz folding to 0.003 m/s, 51.28 Hz to 0.22).
            v_fold = _burst_v_unamb(proc, geo["lam"]) or v_unamb
            score["truth_velocity_folded_mps"] = vt if self.p["unfold"] else float(((vt + v_fold) % (2 * v_fold)) - v_fold)
            # the estimate scored: the confirmed track nearest the truth in range, else the nearest detection
            pool = [("track", tr["range"], tr["vel"], tr["snr"]) for tr in confirmed] or \
                   [("detection", d[0], d[1], d[2]) for d in dets]
            if pool:
                src, r, v, snr = min(pool, key=lambda x: abs(x[1] - score["truth_range_m"]))
                score.update({"est_range_m": float(r), "est_velocity_mps": float(v), "est_snr_db": float(snr), "source": src,
                              "range_error_m": float(r - score["truth_range_m"]),
                              # round the fold: -1.10 and +0.60 m/s are 0.50 apart on a +-1.10 axis, not 1.70
                              "velocity_error_mps": float(v - score["truth_velocity_folded_mps"]) if self.p["unfold"] else
                              float((v - score["truth_velocity_folded_mps"] + v_fold) % (2 * v_fold) - v_fold)})
        st = proc.sampling_stats()
        return {
            "t": time.time(),
            "map": {"db": np.round(pooled, 1).tolist(), "ranges_m": np.round(r_axis, 2).tolist(),
                    "velocities_mps": np.round(vels, 3).tolist(), "noise_ceiling_db": ceil},
            "detections": [{"range_m": d[0], "velocity_mps": d[1], "snr_db": d[2]} for d in dets[:16]],
            "tracks": [{"id": tr["id"], "range_m": tr["range"], "velocity_mps": tr["vel"], "snr_db": tr["snr"],
                        "hits": int(sum(tr["hits"])), "of": len(tr["hits"])} for tr in confirmed],
            "radar": {"prf_hz": rate_unamb, "v_unamb_mps": v_unamb, "cpi_s": cpi_s, "cpi": self.p["cpi"],
                      "velocity_resolution_mps": geo["lam"] / (2 * cpi_s), "range_resolution_m": geo["range_res_m"],
                      "max_range_amb_m": geo["max_range_amb_m"], "min_range_m": geo["min_range_m"],
                      "cancel_db": proc.cancel_db, "on_grid": (st[1] if st else None), "unfold": self.p["unfold"],
                      "clutter_rank": self.p["clutter_rank"]},
            "truth": truth,
            "score": score,
        }


def _noise_level(ch: dict, p: dict) -> Optional[dict]:
    """Where thermal noise sits below the coupling, from the traced link budget: the cell's transmit power per
    resource element plus the coupling, against Sionna's noise floor per resource element (kT, the subcarrier spacing,
    the noise figure); each CSI value sums the TRS's 3 pilots in its resource block (+4.8 dB)."""
    try:
        cfg = ch.get("config") or {}
        pair = next(x for x in ch["pairs"] if x.get("mode") == "monostatic")
        floor = pair.get("floor_dbm_per_re")
        epre, coupling = cfg.get("tx_epre_dbm"), (pair.get("leakage") or {}).get("coupling_db")
        source = "the gNB's broadcast SSB power (its DU config)"
        if p.get("tx_power", "3gpp") == "3gpp" and cfg.get("scs_hz"):
            # A real cell's power: the DU config's SIB1 ss-PBCH-BlockPower (-16 dBm/RE in the OCUDU configs) is a
            # nominal value with no amplifier behind it in the rfsimulator; with it every echo sat ~33 dB under the
            # noise per CSI value and the live radar (106 values x a 32-snapshot CPI, ~35 dB) found nothing.
            from .sensing_bridge import TR38901_BW_HZ, TR38901_TX_DBM
            epre = TR38901_TX_DBM - 10 * np.log10(TR38901_BW_HZ / float(cfg["scs_hz"]))
            source = "TR 38.901 sensing calibration (56 dBm per 100 MHz)"
        if floor is None or epre is None or coupling is None:
            return None
        snr_re = float(epre) + float(coupling) - float(p.get("isolation_db") or 0.0) - float(floor)
        return {"snr_re_db": round(snr_re, 1), "snr_value_db": round(snr_re + 10 * np.log10(3.0), 1),
                "floor_dbm_per_re": floor, "coupling_dbm_per_re": round(float(epre) + float(coupling), 1),
                "nf_db": cfg.get("noise_figure_db"), "pilots_per_value": 3,
                "tx_epre_dbm": round(float(epre), 1), "tx_power_source": source}
    except Exception:
        return None


def _burst_v_unamb(proc, lam):
    """The unambiguous velocity a real Doppler folds on: lambda / (4 x the TRS burst period), the burst period being the
    receiver's repetition (the long gap) plus the short gap inside each burst when the snapshots come in pairs."""
    try:
        dt = np.diff(np.asarray(proc.times, dtype=float))
        dt = dt[dt > 0]
        rep = proc.repetition_dt()
        if not rep or dt.size == 0:
            return None
        short = dt[dt <= 3.0 * np.percentile(dt, 10)]
        burst = rep + (float(np.median(short)) if short.size and float(np.median(short)) < 0.5 * rep else 0.0)
        return lam / (4.0 * burst)
    except Exception:
        return None


class _Args:
    """The attributes isac_range_doppler.detect() reads off its argparse namespace, with its defaults."""

    def __init__(self, max_range, min_range):
        self.max_range = max_range
        self.min_range = min_range
        self.cfar_guard_range = 1.0
        self.cfar_train_range = 4.0
        self.cfar_guard_dop = 2
        self.cfar_train_dop = 8
        self.cfar_threshold = 13.0
        self.target_pick = "strongest"


def _plain(x):
    """NumPy scalars and arrays as plain JSON values (the encoder refuses numpy.float64)."""
    if isinstance(x, dict):
        return {k: _plain(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [_plain(v) for v in x]
    if isinstance(x, np.ndarray):
        return _plain(x.tolist())
    if isinstance(x, np.bool_):
        return bool(x)
    if isinstance(x, np.integer):
        return int(x)
    if isinstance(x, np.floating):
        v = float(x)
        return v if np.isfinite(v) else None
    if isinstance(x, float) and not np.isfinite(x):
        return None
    return x


def _tail_lines(path: Path, nbytes: int) -> list:
    """The last `nbytes` of a log as text lines (logs here carry colour codes and stray binary)."""
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - nbytes))
            data = f.read()
    except OSError:
        return []
    text = re.sub(r"\x1b\[[0-9;]*m", "", data.decode("utf-8", "replace"))
    lines = text.splitlines()
    return lines[1:] if size > nbytes else lines


def _num(v):
    try:
        return float(str(v).rstrip("%").replace("ns", "").replace("dB", ""))
    except (TypeError, ValueError):
        return None


def _rate(v):
    """'33.6kbps' -> 33600.0"""
    if not v:
        return None
    m = re.match(r"([\d.]+)\s*([kMG]?)bps", v)
    return float(m.group(1)) * {"": 1, "k": 1e3, "M": 1e6, "G": 1e9}[m.group(2)] if m else None


def _read_truth() -> Optional[dict]:
    try:
        return json.loads(STATUS_FILE.read_text())
    except Exception:
        return None


# ---------------------------------------------------------------------------------------------------------------------
# The RAN, through the TOSSI RAN deploy agent (tossi-ran-helm/agent): every RAN process runs from the TOSSI images
# through Helm (stack isac-live-sim), never as a process of this service. skyline's ran_bridge (sudo ocu/odu, a UE in a
# netns) is not part of the port.
# ---------------------------------------------------------------------------------------------------------------------
STACK = os.environ.get("TOSSI_ISAC_LIVE_STACK", "isac-live-sim")


def _agent_url() -> str:
    return os.environ.get("TOSSI_RAN_DEPLOY_URL", "").rstrip("/")


def agent(method: str, path: str, body: Optional[dict] = None, timeout: float = 60) -> dict:
    """The deploy agent's answer (its /api/deploy + path), or {"ok": False, "error": ...}: never raises."""
    base = _agent_url()
    if not base:
        return {"ok": False, "error": "the TOSSI RAN deploy agent is not connected to this service (TOSSI_RAN_DEPLOY_URL)"}
    tok = os.environ.get("TOSSI_RAN_DEPLOY_TOKEN", "")
    req = urllib.request.Request(f"{base}/api/deploy{path}", method=method,
                                 data=None if body is None else json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json", **({"Authorization": f"Bearer {tok}"} if tok else {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            out = json.loads(r.read() or b"{}")
            return out if isinstance(out, dict) else {"ok": True, "list": out}
    except urllib.error.HTTPError as e:
        try:
            d = json.loads(e.read() or b"{}")
        except Exception:                             # noqa: BLE001
            d = {}
        return {"ok": False, "http": e.code, "error": d.get("detail") or d.get("error") or f"HTTP {e.code}"}
    except Exception as e:                            # noqa: BLE001
        return {"ok": False, "error": f"the TOSSI RAN deploy agent did not answer at {base}: {e}"}


def here() -> str:
    """The address the cluster's pods reach this host at: TOSSI_ISAC_SIM_HOST, else this host's address on the route to
    the deploy agent (the DU connects to the channel publisher there, the UE sends its CSI there: an IP literal)."""
    ip = os.environ.get("TOSSI_ISAC_SIM_HOST", "").strip()
    if ip:
        return ip
    host = urllib.parse.urlparse(_agent_url()).hostname or "8.8.8.8"
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.connect((socket.gethostbyname(host), 9))
        return s.getsockname()[0]


def _pod_lines(pod: Optional[str], container: str = "", lines: int = 400) -> list:
    if not pod:
        return []
    q = f"?lines={lines}" + (f"&container={container}" if container else "")
    return (agent("GET", f"/stacks/{STACK}/logs/{pod}{q}", timeout=30).get("log") or "").splitlines()


_UE_IP = re.compile(r"PDU session up: oaitun_ue1 (\d+\.\d+\.\d+\.\d+)")
_PING_TO = re.compile(r"^PING (\S+)")
MAX_TAPS = int(os.environ.get("TOSSI_ISAC_MAX_TAPS", "64"))     # the TOSSI DU image's ceiling (cir_zmq_receiver.cpp)
LIVE_PORT = int(os.environ.get("TOSSI_ISAC_LIVE_PORT", "5566"))  # the publisher's ZMQ port, the DU's live= feed
MAX_RANGE_M = round(C * MAX_TAPS / 61.44e6 / 2.0)               # the delay those taps carry, as a range (~156 m)


class LiveRun:
    def __init__(self):
        self.lock = threading.Lock()
        self.state = "idle"
        self.error: Optional[str] = None
        self.steps: list = []
        self.params: dict = {}
        self.scene: dict = {}
        self.pub: Optional[subprocess.Popen] = None
        self.rx: Optional[Receiver] = None
        self.started_at: Optional[float] = None
        self.ue_ip: Optional[str] = None
        self.run_id: Optional[str] = None
        self.tracing: Optional[list] = None
        self.trace_msg: Optional[str] = None
        self._comps: tuple = (0.0, [])               # the stack's components (deploy agent), read at most every 3 s

    def log(self, msg: str, ok: bool = True):
        self.steps.append({"t": time.time(), "msg": msg, "ok": ok})
        self.steps = self.steps[-40:]

    # ------------------------------------------------------------------ the stack, as the deploy agent sees it
    def components(self, fresh: bool = False) -> list:
        t, comps = self._comps
        if fresh or time.time() - t > 3:
            r = agent("GET", f"/stacks/{STACK}/status", timeout=20)
            comps = r.get("components") or [] if "components" in r else comps
            self._comps = (time.time(), comps)
        return comps

    def pod(self, part: str) -> Optional[str]:
        """The stack's pod for part cu / du / ue (the testbed chart names them <release>-<part>..., the UE <release>-ue-0;
        older charts ...oai-nrue...)."""
        for c in self.components():
            n = c.get("name") or ""
            ue = "nrue" in n or "-ue-" in n
            if (part == "ue" and ue) or (part != "ue" and not ue and f"-{part}" in n):
                return n
        return None

    def _up(self, part: str) -> bool:
        return any(c.get("name") == self.pod(part) and c.get("state") == "up" for c in self.components())

    def _job(self, action: str, what: str, timeout_s: float):
        r = agent("POST", f"/stacks/{STACK}/{action}", {"user": "isac-sim"})
        jid = (r.get("job") or {}).get("id") or r.get("id")
        if not jid:
            raise RuntimeError(f"the deploy agent did not {what}: {r.get('error') or r}")
        if action == "all":
            self._deploy_job = jid                     # Stop cancels it (stop()): a stop mid-deploy leaves no stack up
        t0 = time.time()
        while time.time() - t0 < timeout_s:
            j = agent("GET", f"/jobs/{jid}", timeout=20)
            j = j.get("job") or j
            if j.get("state") in ("done", "ok", "succeeded"):
                return
            if j.get("state") in ("failed", "error", "cancelled"):
                tail = " | ".join((j.get("log") or [])[-4:]) if isinstance(j.get("log"), list) else str(j.get("log") or "")[-300:]
                raise RuntimeError(f"the deploy agent's {what} failed: {tail}")
            if self.state not in ("starting", "stopping"):
                return
            time.sleep(3)
        raise RuntimeError(f"the deploy agent's {what} did not finish in {timeout_s:.0f} s (job {jid})")

    # ------------------------------------------------------------------ start / stop
    def start(self, scene_dir: Path, scene: dict, params: dict):
        with self.lock:
            if self.state in ("starting", "running", "stopping"):
                raise RuntimeError(f"a live run is already {self.state}")
            self.state, self.error, self.steps = "starting", None, []
            self.params, self.scene = params, scene
            self.ue_ip, self._keep_logs = None, None
        threading.Thread(target=self._start, args=(scene_dir,), name="isac-live-start", daemon=True).start()

    def _start(self, scene_dir: Path):
        p = self.params
        try:
            az = p.get("azimuth_deg") or _saved_az(scene_dir)
            p["azimuth_deg"] = az
            st = channel_state(scene_dir, az)
            if st["fresh"]:
                self.log(f"Live channel ready ({st['frames']} frames)")
            else:
                self.log(f"Tracing the live channel ({st['frames_planned']} frames)…")
                self.tracing = []
                t0 = time.time()
                self.trace_msg = "starting the tracer"

                def line(l):
                    l = l.strip()
                    if l:
                        self.trace_msg = l[-160:]
                trace_channel(scene_dir, az, line, self.tracing)
                self.tracing = None
                if self.state != "starting":
                    return
                self.log(f"Live channel traced in {time.time() - t0:.0f} s")
            ch = json.loads((scene_dir / LIVE_CHANNEL).read_text())
            pair = next(x for x in ch["pairs"] if x.get("mode") == "monostatic")
            self.scene.update(channel_traced_at=(ch.get("inputs") or {}).get("traced_at"),
                              pair=f"{pair.get('tx')} -> {pair.get('rx')}", coupling_db=(pair.get("leakage") or {}).get("coupling_db"),
                              frames=len(pair.get("frames") or []), frame_interval_s=(ch.get("config") or {}).get("frame_interval_s"),
                              targets=[t.get("name") for t in ((ch.get("inputs") or {}).get("targets") or [])])
            ip = here()
            # A run before this one (or by hand) may still hold the stack: each start is a fresh DU and UE
            if any(c.get("name") for c in self.components(fresh=True)):
                self.log("Stopping the previous stack…")
                self._job("stop", "stop the live stack", 300)
            STATUS_FILE.unlink(missing_ok=True)
            cmd = [sys.executable, str(PUBLISHER), "--sense", str(scene_dir / LIVE_CHANNEL), "--bind", f"tcp://0.0.0.0:{LIVE_PORT}",
                   "--max-taps", str(MAX_TAPS),
                   "--isolation-db", str(p["isolation_db"]), "--speed", str(p["speed"]), "--start-s", str(p["start_s"]),
                   "--replay", p["replay"], "--status", str(STATUS_FILE)] + ([] if p.get("clutter", True) else ["--no-clutter"]) \
                + ([] if p.get("fluctuation", True) else ["--no-fluctuation"])
            self.pub = subprocess.Popen(cmd, stdout=open(PUB_LOG, "w"), stderr=subprocess.STDOUT, start_new_session=True)
            for _ in range(40):
                if STATUS_FILE.exists() or self.pub.poll() is not None:
                    break
                time.sleep(0.25)
            if self.pub.poll() is not None:
                raise RuntimeError("the channel publisher exited: " + PUB_LOG.read_text()[-400:])
            self.log("Channel publisher started")
            self.rx = Receiver(p)
            self.rx.noise = _noise_level(ch, p) if p.get("noise", True) else None
            if self.rx.noise:
                self.log(f"Noise on, transmit {self.rx.noise['tx_epre_dbm']:g} dBm/RE")
            # where the route takes a target past what the DU's taps carry: there its echo is not in the channel at all
            far = max((t.get("range_m") or 0 for f in pair.get("frames") or [] for t in f.get("truth") or []), default=0)
            if far > MAX_RANGE_M:
                self.log(f"Route reaches {far:.0f} m: only detectable within {MAX_RANGE_M} m")
            self.rx.recorder = self._new_recording(scene_dir)
            self.rx.start()
            self.log("Sensing receiver listening")
            node = {"NODE": p["node"]} if p.get("node") else {}
            r = agent("PUT", f"/stacks/{STACK}/settings", {"settings": {"LIVE_CHANNEL": f"{ip}:{LIVE_PORT}", "ISAC_RX": ip, **node}})
            if r.get("ok") is False:
                raise RuntimeError(f"the deploy agent refused the live settings: {r.get('error')}")
            self.log("Deploying CU, DU and ISAC UE…")
            self._job("all", "deploy the live stack", 900)
            self._deploy_job = None
            if self.state != "starting":
                return
            self.log("CU, DU and ISAC UE deployed")
            t0 = time.time()
            while time.time() - t0 < 180 and self.state == "starting":
                for ln in _pod_lines(self.pod("ue"), "nr-ue", 3000):
                    m = _UE_IP.search(ln)
                    if m:
                        self.ue_ip = m.group(1)
                if self.ue_ip:
                    break
                time.sleep(3)
            if not self.ue_ip:
                raise RuntimeError("ISAC UE did not attach within 180 s (see Logs > UE)")
            self.log(f"ISAC UE attached ({self.ue_ip})")
            self.started_at = time.time()
            self.state = "running"
        except Exception as e:                        # noqa: BLE001
            if self.state in ("stopping", "idle"):    # Stop came first: stop() tears down, this is not an error
                return
            self.error = str(e)
            self.log(str(e), ok=False)
            try:
                self._keep_logs = self._logs_now()            # the teardown takes the pods: what went wrong stays readable
            except Exception:                             # noqa: BLE001
                pass
            self._teardown()
            self.state = "error"

    def stop(self):
        with self.lock:
            if self.state == "idle":
                return
            self.state = "stopping"
        rec = self.rx.recorder if self.rx else None
        # the RAN still deploying: cancel that job and wait for it, or it installs the stack after the teardown looked
        jid, self._deploy_job = getattr(self, "_deploy_job", None), None
        if jid:
            agent("POST", f"/jobs/{jid}/cancel", {})
            t0 = time.time()
            while time.time() - t0 < 60:
                j = agent("GET", f"/jobs/{jid}", timeout=20)
                if (j.get("job") or j).get("state") not in ("running", "queued", "pending"):
                    break
                time.sleep(2)
        for j in (self.tracing or []):                     # a channel trace in progress
            j.cancelled = True
            if j.proc and j.proc.poll() is None:
                j.proc.kill()
        self._run_ue_ip = self.ue_ip                       # the teardown clears it; the run's record keeps it
        try:
            self._keep_logs = self._logs_now()            # the pods go with the stack: their logs first
        except Exception:                                 # noqa: BLE001
            self._keep_logs = None
        self._teardown()
        self.log("Stopped")
        if rec is not None:
            self._finish_recording(rec)
        self.state = "idle"

    # ------------------------------------------------------------------ the recording and its run row
    def _new_recording(self, scene_dir: Path) -> Optional[Recorder]:
        try:
            sense = json.loads((scene_dir / LIVE_CHANNEL).read_text())
            pair = next(x for x in sense["pairs"] if x.get("mode") == "monostatic")
            rid = time.strftime("%Y%m%d-%H%M%S") + "-" + os.urandom(3).hex()      # the runs store's own id form
            self.run_id = rid
            return Recorder(rid, {"run_id": rid, "kind": "live", "started": time.time(), "scene": self.scene,
                                  "scene_id": scene_dir.name, "params": self.params,
                                  "origin_lonlat": sense.get("origin_lonlat"), "tx": pair.get("tx"),
                                  "targets": (sense.get("inputs") or {}).get("targets")})
        except Exception as exc:                          # noqa: BLE001
            self.log(f"this run is not recorded: {exc}", ok=False)
            return None

    def _finish_recording(self, rec: Recorder):
        meta = rec.close()
        if not rec.n:
            self.log("Nothing recorded")
            return
        self._keep_record(rec)                            # link.json, comm.json, logs first: the summary reads them
        summ = _summarise(rec.dir) | {"files": {"recording": str(rec.dir)}}
        self._row(rec.run_id, meta, summ, "done")
        rstore.write_manifest(rec.run_id)
        self.log(f"Run kept ({rec.run_id})")

    def _logs_now(self) -> dict:
        out = {"publisher": _tail_lines(PUB_LOG, 8_000_000)[-20000:]}
        for name, part, cont in (("cu", "cu", ""), ("du", "du", ""), ("ue", "ue", "nr-ue"), ("ping", "ue", "keepalive")):
            out[name] = [ln[:2000] for ln in _pod_lines(self.pod(part), cont, 3000)]
        return out

    def _keep_record(self, rec: Recorder):
        """Everything a live run leaves besides its maps: the receiver's link and radar settings and the noise it
        added (link.json), the DU scheduler's UE metrics and the ping (comm.json), every process's log, the steps
        in order (events.jsonl), and what it ran on."""
        rx = self.rx
        link = {"link": dict(rx.link) if rx else None, "noise": getattr(rx, "noise", None) if rx else None,
                "params": self.params, "ue_ip": self.ue_ip or getattr(self, "_run_ue_ip", None)}
        logs = getattr(self, "_keep_logs", None) or {}
        try:
            comm = self.comm(logs)
        except Exception as exc:                          # noqa: BLE001
            comm = {"ok": False, "error": str(exc)}
        logs = {"steps": [f"{time.strftime('%H:%M:%S', time.localtime(x['t']))}  {'' if x['ok'] else 'ERROR '}{x['msg']}"
                          for x in self.steps], **logs}
        env = {"ran": f"TOSSI RAN deploy agent stack {STACK} (tossi-ran-helm), the TOSSI images",
               "max_taps": MAX_TAPS,
               "receiver": f"ISAC_node_nrUE tools/isac/isac_range_doppler.py ({ISAC_TOOLS})"}
        rstore.save_record(rec.run_id, jsons={"link.json": link, "comm.json": comm}, logs=logs,
                           events=[{"t": x["t"], "msg": x["msg"], "ok": x["ok"]} for x in self.steps], environment=env)

    def _row(self, rid: str, meta: dict, summary: dict, state: str):
        sc = meta.get("scene") or {}
        try:
            rstore.record_run("live", meta.get("scene_id"), sc.get("scene_name") or _scene_label(meta.get("scene_id")), None,
                              meta.get("started") or time.time(), meta.get("ended"), state, None,
                              {"scene": sc, "settings": meta.get("params"), "targets": meta.get("targets"), "tx": meta.get("tx")},
                              summary, run_id=rid)
        except Exception as exc:                          # noqa: BLE001
            self.log(f"run row not written: {exc}", ok=False)

    def _teardown(self):
        if _agent_url() and any(c.get("name") for c in self.components(fresh=True)):
            try:
                self._job("stop", "stop the live stack", 300)
            except Exception as e:                    # noqa: BLE001
                self.log(str(e), ok=False)
        if self.pub and self.pub.poll() is None:
            self.pub.terminate()
            try:
                self.pub.wait(5)
            except Exception:
                self.pub.kill()
        self.pub = None
        if self.rx:
            self.rx.stop()
        self.ue_ip = None

    # ------------------------------------------------------------------ what the page reads
    def status(self) -> dict:
        pub_alive = bool(self.pub and self.pub.poll() is None)
        rx = self.rx
        link = dict(rx.link) if rx else None
        live = self.state in ("starting", "running")
        cu, du, ue = (self._up(x) if live else False for x in ("cu", "du", "ue"))
        return {
            "ok": True, "state": self.state, "error": self.error, "steps": self.steps,
            "params": self.params, "scene": self.scene, "started_at": self.started_at, "ue_ip": self.ue_ip,
            "tracing": self.trace_msg if self.tracing is not None else None,
            "noise": (self.rx.noise if self.rx else None),
            "stack": {
                # the deploy agent's check refuses a stack without a reachable core: deployed means the core answered
                "core": bool(cu and du), "cu": cu, "du": du, "ue": ue, "ue_attached": bool(self.ue_ip),
                "publisher": pub_alive, "receiver": bool(link and link.get("listening")),
                "keepalive": bool(ue and self.ue_ip),
            },
            "link": _plain(link),
            "ran": {"stack": STACK, "agent": _agent_url() or None, "max_taps": MAX_TAPS},
            "isac_tools": str(ISAC_TOOLS),
        }

    def comm(self, logs: Optional[dict] = None) -> dict:
        """The live link as the stack itself reports it: the DU scheduler's per-UE metrics (its log, through the deploy
        agent) and the keepalive ping's round trips, both since this run started."""
        t0 = self.started_at or 0
        du = logs["du"] if logs else _pod_lines(self.pod("du"), "", 3000)
        pings = logs["ping"] if logs else _pod_lines(self.pod("ue"), "keepalive", 3000)
        rows = []
        for line in du:
            m = _UE_METRIC.match(line)
            if not m:
                continue
            try:
                t = datetime.fromisoformat(m.group(1)).timestamp()
            except ValueError:
                continue
            if t < t0:
                continue
            kv = dict(x.split("=", 1) for x in m.group(2).split() if "=" in x)
            rows.append({"t": t, "cqi": _num(kv.get("cqi")), "dl_mcs": _num(kv.get("dl_mcs")), "ul_mcs": _num(kv.get("ul_mcs")),
                         "dl_brate_bps": _rate(kv.get("dl_brate")), "ul_brate_bps": _rate(kv.get("ul_brate")),
                         "dl_error_pct": _num(kv.get("dl_error_rate")), "ul_error_pct": _num(kv.get("ul_error_rate")),
                         "dl_ok": _num(kv.get("dl_nof_ok")), "dl_nok": _num(kv.get("dl_nof_nok")),
                         "ul_ok": _num(kv.get("ul_nof_ok")), "ul_nok": _num(kv.get("ul_nof_nok")),
                         "pusch_snr_db": _num(kv.get("pusch_snr_db")), "pusch_rsrp_db": _num(kv.get("pusch_rsrp_db")),
                         "dl_prbs": _num(kv.get("dl_nof_prbs")), "ul_prbs": _num(kv.get("ul_nof_prbs")),
                         "ta_ns": _num(kv.get("ta")), "rnti": kv.get("rnti")})
        rtts, last_seq, target = [], 0, None
        for line in pings:
            m = _PING.search(line)
            if m:
                last_seq = max(last_seq, int(m.group(1)))
                rtts.append(float(m.group(2)))
            elif target is None and _PING_TO.match(line):
                target = _PING_TO.match(line).group(1)
        ping = None
        if last_seq and rtts:
            srt = sorted(rtts)
            ping = {"target": target, "sent": last_seq, "received": len(rtts),
                    "loss_pct": round(max(0.0, 100.0 * (1 - len(rtts) / last_seq)), 1),
                    "rtt_ms_last": rtts[-1], "rtt_ms_avg": round(sum(rtts) / len(rtts), 2),
                    "rtt_ms_p95": srt[min(len(srt) - 1, int(0.95 * len(srt)))], "rtt_ms": rtts[-300:]}
        return {"ok": True, "state": self.state, "started_at": self.started_at, "ue_ip": self.ue_ip,
                "scheduler": rows[-300:], "ping": ping}

    def logs(self, which: str, n: int) -> dict:
        if which == "steps":
            return {"ok": True, "which": which, "lines": [f"{time.strftime('%H:%M:%S', time.localtime(x['t']))}  "
                                                          f"{'' if x['ok'] else 'ERROR '}{x['msg']}" for x in self.steps]}
        if which == "publisher":
            return {"ok": True, "which": which, "path": str(PUB_LOG), "lines": [l[:400] for l in _tail_lines(PUB_LOG, 400_000)[-n:]],
                    "exists": PUB_LOG.exists()}
        where = {"cu": ("cu", ""), "du": ("du", ""), "ue": ("ue", "nr-ue"), "ping": ("ue", "keepalive")}.get(which)
        if not where:
            return {"ok": False, "error": f"no log '{which}'"}
        pod = self.pod(where[0])
        kept = (getattr(self, "_keep_logs", None) or {}).get(which)
        if not pod and kept:                              # the run ended (stopped or failed): its pods' last logs
            return {"ok": True, "which": which, "path": f"{STACK} {which} (kept when the run ended)",
                    "lines": [l[:400] for l in kept[-n:]], "exists": True}
        lines = _pod_lines(pod, where[1], n)
        return {"ok": True, "which": which, "path": f"{pod or STACK} (pod log, deploy agent)" + (f" {where[1]}" if where[1] else ""),
                "lines": [l[:400] for l in lines[-n:]], "exists": bool(pod)}

    def frame(self) -> dict:
        rx = self.rx
        if not rx:
            return {"ok": True, "frame": None, "history": []}
        with rx.lock:
            return {"ok": True, "frame": rx.latest, "history": list(rx.history)}


LIVE_RUN = LiveRun()


def _scene_label(scene_id) -> Optional[str]:
    try:
        m = json.loads((sb._scene_dir(scene_id) / "meta.json").read_text())
        return m.get("name") or m.get("city") or scene_id
    except Exception:
        return scene_id


def _az(raw) -> dict:
    try:
        az = json.loads(raw) if isinstance(raw, str) else (raw or {})
        return {str(k): float(v) % 360.0 for k, v in az.items()} if isinstance(az, dict) else {}
    except Exception:
        return {}


def _saved_az(d) -> dict:
    """The antenna directions saved with the scene (antenna.json, written by the Scenario Builder)."""
    try:
        return _az(json.loads((Path(d) / "antenna.json").read_text()).get("azimuth_deg"))
    except Exception:
        return {}


@router.get("/live/channel")
def live_channel(scene_id: str, azimuth: str = "{}"):
    """The scene's live channel: traced or not, and for which targets (Live Simulation's own, not Sionna Simulation's)."""
    d = sb._scene_dir(scene_id)
    if d is None:
        return _bad("unknown scene", 404)
    return channel_state(Path(d), _az(azimuth) or _saved_az(d))


@router.post("/live/start")
async def live_start(req: Request):
    try:
        body = await req.json()
    except Exception:
        body = {}
    scene_id = str(body.get("scene_id") or "")
    if not scene_id:
        return _bad("scene_id is required")
    d = sb._scene_dir(scene_id)
    if d is None or not (Path(d) / "scene" / "scene.xml").exists():
        return _bad("unknown or unbuilt scene - build it in the Scenario Builder", 404)
    d = Path(d)
    from .sensing_bridge import read_targets
    if not read_targets(d):
        return _bad("this scene has no saved targets - place them in the Scenario Builder (Sensing setup) and Save", 409)
    try:
        _tool()
    except Exception as e:                            # noqa: BLE001
        return _bad(str(e), 503)
    if not _agent_url():
        return _bad("the TOSSI RAN deploy agent is not connected to this service (TOSSI_RAN_DEPLOY_URL): the RAN runs from it", 503)

    def num(k, default, lo, hi):
        try:
            return float(min(max(float(body.get(k, default)), lo), hi))
        except Exception:
            return default

    params = {
        "isolation_db": num("isolation_db", 0.0, 0.0, 60.0),
        "speed": num("speed", 1.0, 0.0, 4.0),
        "start_s": num("start_s", 0.0, 0.0, 1e6),
        "cpi": int(num("cpi", 32, 8, 256)),
        # no further than the DU's taps carry an echo (64 in the TOSSI images: ~156 m)
        "max_range": num("max_range", MAX_RANGE_M, 10.0, MAX_RANGE_M),
        "min_range": num("min_range", 0.0, 0.0, 50.0),
        "update_every": int(num("update_every", 25, 5, 200)),
        "range_fft": 2048,
        # rank-2 subspace canceller: a still echo sits at zero Doppler AND at the fold edge (the UE's TRS estimates
        # alternate between resources), which the moving mean (-1) cannot remove. Not higher: rank 4 nulls the target
        # itself on most starts (NewDelhiTest2 2026-11-04, clean link: rank 2 78 % found, rank 4 2 %).
        "clutter_rank": int(num("clutter_rank", 2, -1, 8)),
        # the UE keeps its initial timing (--ue-timing-correction-disable, the stack's UE arguments)
        "ue_timing_fixed": True,
        # Swerling I scintillation of each target's echo, one draw per channel update (~CPI)
        "fluctuation": body.get("fluctuation", True) is not False,
        "unfold": bool(body.get("unfold", False)),
        # at the end of the channel's timeline: play it again, or hold the targets where they ended
        "replay": "once" if body.get("replay") == "once" else "loop",
        # the real world, both on unless switched off: thermal noise at the receiver, the scene's static echoes
        "noise": body.get("noise", True) is not False,
        "clutter": body.get("clutter", True) is not False,
        "unfold_max_v": num("unfold_max_v", 12.0, 2.5, 43.0),
        "csi_type": str(body.get("csi_type") or "trs") if str(body.get("csi_type") or "trs") in ("trs", "csirs") else "trs",
        # the transmit power the thermal noise is set against: a real cell's (TR 38.901 sensing calibration), or the
        # DU config's broadcast SSB power (nominal in the rfsimulator: echoes stay under the noise)
        "tx_power": "ran" if body.get("tx_power") == "ran" else "3gpp",
        "azimuth_deg": _az(body.get("azimuth_deg")),
        # the cluster node the CU, DU and UE run on (GET /live/nodes); empty: the deploy agent picks
        "node": str(body.get("node") or "") if re.fullmatch(r"[\w.-]{0,253}", str(body.get("node") or "")) else "",
    }
    scene = {"scene_id": scene_id, "scene_name": _scene_label(scene_id)}
    try:
        LIVE_RUN.start(d, scene, params)
    except RuntimeError as e:
        return _bad(str(e), 409)
    return {"ok": True, "state": LIVE_RUN.state, "params": params, "scene": scene}


@router.get("/live/nodes")
def live_nodes():
    """The nodes the RAN can run on: the deploy agent's cluster nodes (Ready and schedulable)."""
    e = agent("GET", "/env", timeout=30)
    if e.get("ok") is False:
        return {"ok": False, "error": e.get("error"), "nodes": []}
    return {"ok": True, "nodes": [{"name": n.get("name"), "ips": n.get("ips"), "cpu_free": n.get("cpu_free"), "agent": n.get("name") == e.get("agent_on_node")}
                                  for n in e.get("nodes") or [] if n.get("ready") and n.get("schedulable")]}


@router.post("/live/stop")
def live_stop():
    threading.Thread(target=LIVE_RUN.stop, name="isac-live-stop", daemon=True).start()
    return {"ok": True, "state": "stopping"}


@router.get("/live/status")
def live_status():
    return LIVE_RUN.status()


@router.get("/live/comm")
def live_comm():
    return LIVE_RUN.comm()


@router.get("/live/logs")
def live_logs(which: str = "steps", n: int = 200):
    return LIVE_RUN.logs(which, max(10, min(int(n), 1000)))


@router.get("/live/runs/{run_id}/recording")
def live_recording(run_id: str):
    """The run's recording: meta (axes, quantisation, scene, gNB) and every frame (without its map)."""
    try:
        d = rstore.run_dir(run_id)
        meta = json.loads((d / "meta.json").read_text())
        with open(d / "frames.jsonl") as fh:
            frames = [json.loads(x) for x in fh if x.strip()]
    except Exception as exc:                              # noqa: BLE001
        return _bad(f"no recording for {run_id}: {exc}", 404)
    return {"ok": True, "meta": meta, "frames": frames}


@router.get("/live/runs/{run_id}/maps")
def live_recording_maps(run_id: str):
    """Every range-Doppler map of the run, uint8 (meta.quant), frame after frame, each meta.shape [velocity, range]."""
    p = rstore.run_dir(run_id) / "maps.u8"
    if not p.exists():
        return _bad("no maps for this run", 404)
    return FileResponse(p, media_type="application/octet-stream")


@router.get("/live/frame")
def live_frame():
    return LIVE_RUN.frame()
