# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""AI studio › Simulation: an AI-RAN stack over a scene's Sionna channel, and the datasets it leaves (TOSSI NMS).

    POST /api/ai/channel-export {scene_id, subcarriers?}   keep the scene's traced channel (a, tau, paths CSV, link KPIs): a job
    GET  /api/ai/scenes/{id}/exports                        what was kept for a scene
    POST /api/ai/sim/start {scene_id, stack, ml_mode, model?, ues?}
                                                            the gNB -> UE link of the newest export into the DU (comm_live_channel),
                                                            the stack deployed by the RAN deploy agent with LIVE_CHANNEL, and a
                                                            recording of the DU's per-UE metrics beside the link's numbers
    POST /api/ai/sim/stop                                   the stack stopped, its settings back as they were
    GET  /api/ai/sim/status
    GET  /api/ai/datasets, /api/ai/datasets/file?id=sim:... the exports and recordings, for AI studio's data lake

The RAN runs from the charts through the deploy agent (isac_live.agent), never here; this service only publishes the
channel and records. One run at a time.
"""
from __future__ import annotations

import csv
import json
import math
import os
import re
import subprocess
import sys
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import FileResponse

from .auth import require_user
from .isac_live import LIVE_PORT, MAX_TAPS, _UE_METRIC, _num, _rate, agent, here
from .sionna_bridge import (SCENE_BUILDER, SIONNA_PY, WORK, Job, _apply_gnb_configs, _bad, _job_response, _json, _scene_dir,
                            _sionna_ready, _solver_flags, _stream, real_du_cell, sionna_params, submit)

router = APIRouter(prefix="/api/ai", tags=["ai-studio"], dependencies=[Depends(require_user)])

STACKS = {"ai-ran-bsr": {"collect", "shadow", "closed-loop"}, "ai-ran-csi": {"collect", "shadow", "closed-loop"},
          "ai-ran-mcs": {"collect", "closed-loop"}}
RUNS = WORK / "_ai_runs"
EXPORT_TIMEOUT = int(os.environ.get("TOSSI_AI_EXPORT_TIMEOUT", "900"))
DEPLOY_TIMEOUT = int(os.environ.get("TOSSI_AI_DEPLOY_TIMEOUT", "1200"))
# the channel publisher's port, the DU's live= feed: its own, so a Live Simulation (LIVE_PORT) can run beside it
AI_PORT = int(os.environ.get("TOSSI_AI_LIVE_PORT", str(LIVE_PORT + 1)))
PENDING = RUNS / "pending-settings.json"
_RNTI = re.compile(r"\brnti=(\w+)")
# a recording's columns, each with its role (upstream Open-AIRAN-Testbed dataset.py): keys identify a row, features are
# what a model may see (the link the scene gives), labels what it predicts (what the DU measured)
COLUMNS = [("run_id", "key"), ("t", "key"), ("rnti", "key"), ("scene_id", "key"),
           ("gain_db", "feature"), ("rms_delay_spread_s", "feature"), ("paths", "feature"), ("strongest_share", "feature"),
           ("cqi", "label"), ("dl_mcs", "label"), ("ul_mcs", "label"), ("dl_error_pct", "label"), ("ul_error_pct", "label"),
           ("dl_brate_bps", "label"), ("ul_brate_bps", "label"), ("pusch_snr_db", "label"), ("dl_prbs", "label"), ("ul_prbs", "label")]


def _ai_dir(d: Path) -> Path:
    return d / "ai"


def _exports(d: Path) -> list:
    out = []
    for s in sorted(_ai_dir(d).glob("*/summary.json"), reverse=True):
        try:
            summary = json.loads(s.read_text())
        except ValueError:
            continue
        files = [f.name for f in s.parent.iterdir() if f.is_file() and f.name != "summary.json"]
        out.append({"id": s.parent.name, "scene_id": d.name, "t": s.stat().st_mtime, "summary": summary, "files": sorted(files)})
    return out


def _speed(v) -> float:
    """A route walk's speed in m/s, 0.5 to 30 (3 when not given or not a number)."""
    try:
        return min(30.0, max(0.5, float(v or 3.0)))
    except (TypeError, ValueError):
        return 3.0


ROUTE_POINTS = 16          # receivers along a UE's route, traced in one pass (the export already takes several)


def route_package(m: dict, n: int = ROUTE_POINTS) -> Optional[dict]:
    """The scene's UE on its route: the manifest with the UE replaced by n receivers evenly along the route (the UE's own
    route_id, else the first route), in the scene's ENU as build_scene.to_enu places them. None without a UE or route.
    ponytail: each point at the UE's own height above its own ground; per-point terrain is the upgrade for hilly scenes."""
    ues = [x for x in m.get("nodes") or [] if x.get("type") == "ue"]
    routes = {r.get("id"): r for r in m.get("routes") or [] if len(r.get("points") or []) >= 2}
    origin = (m.get("crs") or {}).get("origin_lonlat")
    if not ues or not routes or not origin:
        return None
    ue = next((u for u in ues if u.get("route_id") in routes), ues[0])
    pts = (routes.get(ue.get("route_id")) or next(iter(routes.values())))["points"]
    lon0, lat0 = origin
    kx, ky = 111320.0 * math.cos(math.radians(lat0)), 111320.0          # build_scene's m_per_deg_lon, M_PER_DEG_LAT
    seg = [math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * ky) for a, b in zip(pts, pts[1:])]
    total = sum(seg)
    if total <= 0:
        return None
    z = float((ue.get("enu_m") or [0, 0, ue.get("height_agl_m") or 1.5])[2])
    nodes = [x for x in m["nodes"] if x.get("type") != "ue"]
    for k in range(n):
        want, i = total * k / (n - 1), 0
        while i < len(seg) - 1 and want > seg[i]:
            want -= seg[i]
            i += 1
        f = min(1.0, want / seg[i]) if seg[i] else 0.0
        lon = pts[i][0] + f * (pts[i + 1][0] - pts[i][0])
        lat = pts[i][1] + f * (pts[i + 1][1] - pts[i][1])
        nodes.append({**ue, "id": f"route{k}", "name": f"{ue.get('name', 'UE')}-route-{k:02d}", "lonlat": [lon, lat],
                      "enu_m": [round((lon - lon0) * kx, 2), round((lat - lat0) * ky, 2), z], "route_id": None})
    return {"manifest": {**m, "nodes": nodes}, "points": n, "length_m": round(total, 1)}


@router.post("/channel-export")
async def channel_export(req: Request):
    body = await _json(req)
    d = _scene_dir(body.get("scene_id", ""))
    if not d or not (d / "scene" / "scene.xml").exists():
        return _bad("unknown scene_id (build the scene first)", 404)
    if not _sionna_ready():
        return _bad("Sionna environment unavailable", 503)
    try:
        sub = int(body.get("subcarriers") or 0)
    except (TypeError, ValueError):
        return _bad("subcarriers: a number")
    if not 0 <= sub <= 4096:
        return _bad("subcarriers: 0 to 4096")
    out = _ai_dir(d) / time.strftime("%Y%m%d-%H%M%S")
    _apply_gnb_configs(d)
    # the KPIs need a frequency response: the cell's own grid (its PRBs x 12 at its subcarrier spacing) unless given;
    # with none --kpi refused every export (AI studio's page sends none)
    cell, _why = real_du_cell(d)
    scs = float(cell.get("scs_khz") or 30.0) * 1e3
    sub = sub or int(cell.get("prb") or 106) * 12
    # a UE on a route: the channel at points along it, traced at once, which the publisher walks through (a moving UE)
    pkg = json.loads((d / "package.json").read_text())
    route = route_package(pkg.get("manifest", pkg))
    pkg_path = out / "route_package.json" if route else d / "package.json"
    cmd = [SIONNA_PY, "-u", str(SCENE_BUILDER / "channel_export.py"), str(pkg_path), "--scene", str(d / "scene" / "scene.xml"),
           "--out", str(out / "channel.npz"), "--kpi", "--json", "--subcarriers", str(sub), "--subcarrier-spacing", str(scs)] \
        + _solver_flags(sionna_params(d))

    def work(job: Job) -> dict:
        out.mkdir(parents=True, exist_ok=True)
        if route:
            pkg_path.write_text(json.dumps({**pkg, "manifest": route["manifest"]} if "manifest" in pkg else route["manifest"]))
        job.set(pct=20, message=f"Tracing the channel at {route['points']} points along the UE's {route['length_m']:g} m route…"
                if route else "Tracing and keeping the channel…")
        res = json.loads(_stream(job, cmd, EXPORT_TIMEOUT).strip().splitlines()[-1])
        if route:
            res["route"] = {"points": route["points"], "length_m": route["length_m"]}
        (out / "summary.json").write_text(json.dumps(res, indent=1, default=str))
        job.set(message="Channel kept")
        return {"export": out.name, **res}

    return _job_response(submit("channel-export", "Keep the channel (AI studio)", work, d.name), body)


@router.get("/scenes/{scene_id}/exports")
def exports(scene_id: str):
    d = _scene_dir(scene_id)
    if not d:
        return _bad("unknown scene_id", 404)
    return {"scene_id": scene_id, "exports": _exports(d)}


class Stopped(Exception):
    """Stop was pressed while the run was starting."""


class Run:
    """The one AI-RAN simulation run: the publisher, the stack's job, the recorder.

    The stack's settings before the run are kept on disk (PENDING) until they are put back: after a failure, on Stop, or
    at the next start or Stop after this service restarted. Each run's threads hold their own stop event, directory and
    publisher, so a thread of an older run never touches a newer one."""

    def __init__(self):
        self.lock = threading.Lock()
        self.state = "idle"            # idle | starting | running | stopping | failed
        self.steps: list = []
        self.info: dict = {}
        self.pub: Optional[subprocess.Popen] = None
        self.job: Optional[str] = None  # the deploy job while it runs
        self.rdir: Optional[Path] = None
        self.stop_ev = threading.Event()

    def step(self, text: str, ok: bool = True):
        self.steps.append({"t": time.time(), "text": text, "ok": ok})

    def view(self) -> dict:
        rows = 0
        if self.rdir and (self.rdir / "recording.csv").exists():
            rows = max(0, sum(1 for _ in (self.rdir / "recording.csv").open()) - 1)
        return {"state": self.state, "steps": self.steps[-40:], **self.info, "rows": rows, "settings_pending": PENDING.exists()}

    def start(self, body: dict) -> dict:
        with self.lock:
            if self.state in ("starting", "running", "stopping"):
                return {"ok": False, "error": f"a run is {self.state}: stop it first"}
            stack, mode = body.get("stack"), body.get("ml_mode") or "collect"
            if stack not in STACKS or mode not in STACKS[stack]:
                return {"ok": False, "error": f"stack: one of {sorted(STACKS)}, ml_mode: one it has"}
            d = _scene_dir(str(body.get("scene_id", "")))
            ex = _exports(d) if d else []
            if not ex:
                return {"ok": False, "error": "the scene has no kept channel: Export channel first"}
            ues = str(body.get("ues") or "1")
            if ues not in ("1", "2", "4"):
                return {"ok": False, "error": "ues: 1, 2 or 4"}
            run_id = time.strftime("%Y%m%d-%H%M%S") + "-" + os.urandom(2).hex()
            self.rdir = RUNS / run_id
            self.rdir.mkdir(parents=True, exist_ok=True)
            self.state, self.steps, self.stop_ev, self.job = "starting", [], threading.Event(), None
            self.info = {"run_id": run_id, "stack": stack, "ml_mode": mode, "scene_id": d.name, "export": ex[0]["id"],
                         "model": body.get("model") or None, "ues": ues, "started": time.time(),
                         "speed_mps": _speed(body.get("speed_mps"))}
        threading.Thread(target=self._go, args=(d / "ai" / ex[0]["id"], self.stop_ev, self.rdir), daemon=True).start()
        return {"ok": True, **self.view()}

    def _restore(self) -> bool:
        """The settings a run changed, put back from PENDING. True when nothing is left to put back."""
        try:
            p = json.loads(PENDING.read_text())
        except FileNotFoundError:
            return True
        except (OSError, ValueError):
            PENDING.unlink(missing_ok=True)
            return True
        back = {k: v for k, v in (p.get("settings") or {}).items() if k != "LIVE_CHANNEL"}
        r = agent("PUT", f"/stacks/{p['stack']}/settings", {"settings": back})
        if r.get("ok") is False:
            self.step(f"Settings of {p['stack']} not put back yet ({r.get('error')}): Stop again", ok=False)
            return False
        PENDING.unlink(missing_ok=True)
        self.step(f"Settings of {p['stack']} put back as before the run")
        return True

    def _wait_job(self, jid: str, ev: Optional[threading.Event], timeout_s: float) -> str:
        t0 = time.time()
        while time.time() - t0 < timeout_s:
            if ev is not None and ev.is_set():
                raise Stopped()
            v = agent("GET", f"/jobs/{jid}", timeout=20)
            v = v.get("job") or v
            if v.get("state") and v["state"] != "running":
                return v["state"]
            time.sleep(3)
        return "timed out"

    def _go(self, ex: Path, ev: threading.Event, rdir: Path):
        st = self.info["stack"]
        pub = None
        try:
            if not self._restore():
                raise RuntimeError("the settings of an earlier run could not be put back: is the deploy agent up?")
            link = rdir / "link.json"
            # an export along the UE's route: the publisher walks it at the run's speed (default 3 m/s), point to point
            try:
                route = json.loads((ex / "summary.json").read_text()).get("route")
            except (OSError, ValueError):
                route = None
            walk = []
            if route and route.get("points", 0) > 1:
                step = route["length_m"] / (route["points"] - 1) / max(0.1, float(self.info.get("speed_mps") or 3.0))
                walk = ["--route-step-s", f"{step:.2f}"]
            with (rdir / "publisher.log").open("w") as log:
                pub = self.pub = subprocess.Popen([sys.executable, "-u", str(SCENE_BUILDER / "comm_live_channel.py"), str(ex / "channel.npz"),
                                                   "--bind", f"tcp://0.0.0.0:{AI_PORT}", "--max-taps", str(MAX_TAPS), "--status", str(link)]
                                                  + walk, stdout=log, stderr=subprocess.STDOUT)
            # the publisher writes its status only once it holds the port: a port in use ends it instead
            for _ in range(50):
                if link.exists() or pub.poll() is not None:
                    break
                time.sleep(0.2)
            if not link.exists() or pub.poll() is not None:
                raise RuntimeError(f"the channel publisher did not start on port {AI_PORT}: " + (rdir / "publisher.log").read_text()[-300:])
            self.info["link"] = json.loads(link.read_text())
            addr = f"{here()}:{AI_PORT}"
            lr = self.info["link"].get("route")
            self.step(f"Channel published at {addr}: " + (f"UE walking {route['length_m']:g} m back and forth, {lr['points']} points, "
                      f"gain {lr['gain_db_range'][0]:.0f} to {lr['gain_db_range'][1]:.0f} dB" if lr else
                      f"{self.info['link'].get('paths')} paths, {self.info['link'].get('gain_db')} dB"))
            cfg = agent("GET", f"/stacks/{st}/configs")
            if cfg.get("ok") is False:
                raise RuntimeError(cfg["error"])
            saved = dict(cfg.get("settings") or {})
            new = {**saved, "LIVE_CHANNEL": addr, "ML_MODE": self.info["ml_mode"], "SIM_UE": self.info["ues"], "MODEL": self.info["model"] or ""}
            with self.lock:                          # Stop either comes before this (no change) or after it (puts it back)
                if ev.is_set():
                    raise Stopped()
                PENDING.parent.mkdir(parents=True, exist_ok=True)
                PENDING.write_text(json.dumps({"stack": st, "settings": saved, "run_id": self.info["run_id"]}))
                r = agent("PUT", f"/stacks/{st}/settings", {"settings": new})
                if r.get("ok") is False:
                    PENDING.unlink(missing_ok=True)
                    raise RuntimeError(r["error"])
                j = agent("POST", f"/stacks/{st}/all", {"user": "ai-studio"})
                jid = (j.get("job") or {}).get("id") or j.get("id")
                if not jid:
                    raise RuntimeError(f"the deploy agent did not deploy {st}: {j.get('error') or j}")
                self.job = jid
            self.step(f"Deploying {st} ({self.info['ml_mode']}) over the Sionna channel: job {jid}")
            state = self._wait_job(jid, ev, DEPLOY_TIMEOUT)
            self.job = None
            if state != "ok":
                raise RuntimeError(f"the deploy job {state}: see its log ({jid})")
            self.step(f"{st} deployed")
            self.state = "running"
            self._record(ev, rdir)
        except Stopped:
            _stop_pub(pub)                           # stop() puts the rest back
        except Exception as e:                       # noqa: BLE001
            if ev.is_set():
                _stop_pub(pub)
                return
            self.step(str(e), ok=False)
            self.state = "failed"
            _stop_pub(pub)
            self._restore()                          # no later deploy of the stack gets a dead channel

    def _du_pod(self) -> Optional[str]:
        comps = agent("GET", f"/stacks/{self.info['stack']}/status").get("components") or []
        return next((c["name"] for c in comps if "-du" in c["name"] and c["state"] == "up"), None)

    def _record(self, ev: threading.Event, rdir: Path):
        """Every few seconds, the DU's new per-UE metric lines into recording.csv, each beside the link's numbers."""
        names = [c for c, _ in COLUMNS]
        info = dict(self.info)
        (rdir / "schema.json").write_text(json.dumps({"columns": [{"name": c, "role": r} for c, r in COLUMNS],
                                                      "split_advice": "split by run_id: rows of one run are not independent",
                                                      **{k: info.get(k) for k in ("stack", "ml_mode", "scene_id", "export", "model")}}, indent=1))
        last, seen = 0.0, set()
        lk = info.get("link") or {}
        with (rdir / "recording.csv").open("w", newline="") as f:
            w = csv.writer(f)
            w.writerow(names)
            while not ev.wait(5):
                pod = self._du_pod()
                if not pod:
                    continue
                lines = (agent("GET", f"/stacks/{info['stack']}/logs/{pod}?lines=600", timeout=30).get("log") or "").splitlines()
                if ev.is_set():
                    break
                for line in lines:
                    m = _UE_METRIC.match(line)
                    if not m:
                        continue
                    try:
                        t = datetime.fromisoformat(m.group(1)).timestamp()
                    except ValueError:
                        continue
                    rn = _RNTI.search(line)              # "Scheduler UE ue=0 pci=1 rnti=4601 metrics: ..."
                    rnti = rn.group(1) if rn else None
                    if t < last or (t, rnti) in seen:    # one line per UE per report: the UEs of one report share t
                        continue
                    if t > last:
                        last, seen = t, set()
                    seen.add((t, rnti))
                    kv = dict(x.split("=", 1) for x in m.group(2).split() if "=" in x)
                    row = {"run_id": info["run_id"], "t": t, "rnti": rnti, "scene_id": info["scene_id"],
                           "gain_db": lk.get("gain_db"), "rms_delay_spread_s": lk.get("rms_delay_spread_s"), "paths": lk.get("paths"),
                           "strongest_share": lk.get("strongest_share"), "cqi": _num(kv.get("cqi")), "dl_mcs": _num(kv.get("dl_mcs")),
                           "ul_mcs": _num(kv.get("ul_mcs")), "dl_error_pct": _num(kv.get("dl_error_rate")), "ul_error_pct": _num(kv.get("ul_error_rate")),
                           "dl_brate_bps": _rate(kv.get("dl_brate")), "ul_brate_bps": _rate(kv.get("ul_brate")),
                           "pusch_snr_db": _num(kv.get("pusch_snr_db")), "dl_prbs": _num(kv.get("dl_nof_prbs")), "ul_prbs": _num(kv.get("ul_nof_prbs"))}
                    w.writerow([row[c] for c in names])
                f.flush()

    def stop(self) -> dict:
        with self.lock:
            if self.state == "stopping" or (self.state == "idle" and not PENDING.exists()):
                return {"ok": True, **self.view()}
            self.state = "stopping"
            self.stop_ev.set()
            jid, self.job = self.job, None
        try:
            pending = json.loads(PENDING.read_text()) if PENDING.exists() else {}
        except (OSError, ValueError):
            pending = {}
        st = self.info.get("stack") or pending.get("stack")
        if jid:                                      # a deploy still running: cancel it, or the stop is refused (409)
            agent("POST", f"/jobs/{jid}/cancel", {})
            self._wait_job(jid, None, 60)
        if st:
            j = agent("POST", f"/stacks/{st}/stop", {"user": "ai-studio"})
            sid = (j.get("job") or {}).get("id") or j.get("id")
            self.step(f"Stopping {st}: job {sid or j.get('error')}", ok=bool(sid))
            if sid:
                state = self._wait_job(sid, None, 300)
                self.step(f"{st} stopped" if state == "ok" else f"the stop of {st} {state}: see its log ({sid})", ok=state == "ok")
        self._restore()
        _stop_pub(self.pub)
        self.pub = None
        self.state = "idle"
        return {"ok": True, **self.view()}


def _stop_pub(pub: Optional[subprocess.Popen]):
    if pub and pub.poll() is None:
        pub.terminate()
        try:
            pub.wait(5)
        except subprocess.TimeoutExpired:
            pub.kill()


RUN = Run()


@router.post("/sim/start")
async def sim_start(req: Request):
    out = RUN.start(await _json(req))
    return out if out.get("ok") else _bad(out["error"], 409)


@router.post("/sim/stop")
def sim_stop():
    return RUN.stop()


@router.get("/sim/status")
def sim_status():
    return RUN.view()


def _datasets() -> list:
    """The simulation side of the data lake: every scene's kept channels, every AI-RAN recording."""
    out = []
    for f in WORK.glob("*/ai/*/*"):
        if f.suffix in (".npz", ".csv") and f.is_file():
            st = f.stat()
            out.append({"id": f"sim:{f.relative_to(WORK)}", "source": "sim", "release": f.parts[-4], "run": f.parent.name, "pod": None,
                        "node": None, "image": None, "started": None, "file": f.name, "kind": f.suffix[1:],
                        "feature": "channel", "bytes": st.st_size, "mtime": round(st.st_mtime), "rows": None, "columns": [], "keep": True})
    for f in RUNS.glob("*/recording.csv"):
        st = f.stat()
        meta = {}
        try:
            meta = json.loads((f.parent / "schema.json").read_text())
        except (OSError, ValueError):
            pass
        rows = max(0, sum(1 for _ in f.open()) - 1)
        out.append({"id": f"sim:{f.relative_to(WORK)}", "source": "sim", "release": meta.get("stack") or "ai-ran", "run": f.parent.name,
                    "pod": None, "node": None, "image": None, "started": None, "file": f"recording-{f.parent.name}.csv", "kind": "csv",
                    "feature": "recording", "bytes": st.st_size, "mtime": round(st.st_mtime), "rows": rows,
                    "columns": [c["name"] for c in meta.get("columns", [])], "keep": True})
    return sorted(out, key=lambda x: -x["mtime"])


@router.get("/datasets")
def datasets():
    return {"runs_dir": True, "datasets": _datasets()}


@router.get("/datasets/file")
def dataset_file(id: str = ""):  # noqa: A002
    if not id.startswith("sim:") or ".." in id:
        return _bad("no such dataset", 404)
    root = WORK.resolve()
    p = (root / id[4:]).resolve()
    if root not in p.parents or not p.is_file() or not (p.match("*/ai/*/*") or p.match("_ai_runs/*/*")):
        return _bad("no such dataset", 404)
    return FileResponse(p, filename=p.name if p.name != "recording.csv" else f"recording-{p.parent.name}.csv")
