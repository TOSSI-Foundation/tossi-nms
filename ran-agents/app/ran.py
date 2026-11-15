"""RAN side of the layer agents: the deployed gNB/CU/DU pods, their remote-control metrics and alarms.

The pods come from the TOSSI RAN charts (tossi-ran-helm); nothing runs on the host. Metrics and alarms live in memory.
"""

import asyncio
import json
import os
import queue
import re
import subprocess
import threading
import time
from collections import deque
from pathlib import Path

import websockets
import yaml

VAR = Path(os.environ.get("TOSSI_AGENTS_STATE", Path.home() / ".local/state/tossi-ran-agents"))

# Binary name -> default application log written by that app (see apps/*/*_appconfig.h).
BINARIES = {"gnb": "gnb", "ocu": "cu", "ocucp": "cu_cp", "ocuup": "cu_up",
            "odu": "du", "odu_high": "du_high", "odu_low": "du_low"}

# Alarm thresholds. Tune per deployment.
BLER_MAX = 0.10
BLER_MIN_TB = 20  # ignore BLER over fewer transport blocks than this per report
CQI_MIN = 5
SNR_MIN_DB = 3.0
HISTORY = 300  # samples per cell, one per DU report period


def read_config(path: Path) -> dict:
    try:
        doc = yaml.safe_load(path.read_text())
        return doc if isinstance(doc, dict) else {}
    except Exception:
        return {}


def remote_endpoint(cfg: dict):
    rc = cfg.get("remote_control") or {}
    if not rc.get("enabled"):
        return None
    addr = rc.get("bind_addr") or "127.0.0.1"
    return f"{'127.0.0.1' if addr == '0.0.0.0' else addr}:{rc.get('port', 8001)}"


def _cells_in(d) -> list[dict]:
    """Every cell block (a dict with dl_arfcn) anywhere in a config: configs nest them differently."""
    if isinstance(d, dict):
        return [d] if "dl_arfcn" in d else [c for v in d.values() for c in _cells_in(v)]
    return [c for v in d for c in _cells_in(v)] if isinstance(d, list) else []


def arfcn_mhz(n: int) -> float:
    """NR-ARFCN to frequency, TS 38.104 5.4.2.1."""
    return round(n * 0.005 if n < 600000 else 3000 + (n - 600000) * 0.015 if n < 2016667 else 24250.08 + (n - 2016667) * 0.06, 3)


def tdd_pattern(t: dict) -> str:
    """D/S/U per slot of one TDD period, with OCUDU's defaults for what the config leaves out."""
    period, nd, nu = t.get("dl_ul_tx_period", 10), t.get("nof_dl_slots", 6), t.get("nof_ul_slots", 3)
    return "D" * nd + "S" * max(0, period - nd - nu) + "U" * nu


def cell_summary(c: dict) -> dict:
    """What an operator wants to know about a cell, from its config block."""
    tdd = c.get("tdd_ul_dl_cfg")
    out = {"pci": c.get("pci"), "band": c.get("band"), "bw_mhz": c.get("channel_bandwidth_MHz"),
           "scs_khz": c.get("common_scs", 15), "dl_arfcn": c.get("dl_arfcn"),
           "dl_mhz": arfcn_mhz(c["dl_arfcn"]) if isinstance(c.get("dl_arfcn"), int) else None,
           "antennas_dl": c.get("nof_antennas_dl", 1), "antennas_ul": c.get("nof_antennas_ul", 1),
           "plmn": c.get("plmn"), "tac": c.get("tac"), "duplex": "TDD" if tdd is not None or c.get("band") in TDD_BANDS else "FDD"}
    if out["duplex"] == "TDD":
        t = tdd or {}
        out["tdd"] = {"pattern": tdd_pattern(t), "period_slots": t.get("dl_ul_tx_period", 10),
                      "dl_symbols": t.get("nof_dl_symbols", 8), "ul_symbols": t.get("nof_ul_symbols", 0),
                      "default": tdd is None}
    return out


TDD_BANDS = {34, 38, 39, 40, 41, 46, 47, 48, 50, 51, 53, 77, 78, 79, 90, 96, 101, 102, 104, 257, 258, 260, 261}


def cell_config(ep: str, pci) -> dict | None:
    """The configured cell behind a live metrics cell: the running process on that endpoint, matched by PCI."""
    for p in procs.items.values():
        if p.endpoint == ep and p.alive():
            cells = p.peers.get("cells") or []
            return next((c for c in cells if c.get("pci") == pci), cells[0] if len(cells) == 1 else None)
    return None


def peers_of(cfg: dict) -> dict:
    """What a RAN process talks to, from its config: the AMF (N2), O-RUs (fronthaul) and the cells it serves."""
    amf = (cfg.get("cu_cp") or {}).get("amf") or {}
    rus = [c.get("ru_mac_addr") for c in (cfg.get("ru_ofh") or {}).get("cells") or [] if c.get("ru_mac_addr")]
    sdr = cfg.get("ru_sdr") or {}
    return {"amf": f"{amf['addr']}:{amf.get('port', 38412)}" if amf.get("addr") else None,
            "rus": rus, "sdr": sdr.get("device_driver"),
            "cells": [cell_summary(c) for c in _cells_in(cfg)]}


class Alarms:
    def __init__(self):
        self.active: dict[str, dict] = {}
        self.history: deque[dict] = deque(maxlen=1000)
        self.seq = 0

    def _new(self, kind, severity, source, text):
        self.seq += 1
        a = {"id": self.seq, "kind": kind, "severity": severity, "source": source, "text": text,
             "raised": time.time(), "cleared": None, "count": 1}
        self.history.appendleft(a)
        return a

    def set(self, key, cond, severity, source, text):
        """Raise the alarm `key` while `cond` holds, clear it once it stops holding."""
        if cond and key not in self.active:
            self.active[key] = self._new("alarm", severity, source, text)
        elif not cond and key in self.active:
            self.active.pop(key)["cleared"] = time.time()

    def clear_prefix(self, prefix, keep=()):
        for k in [k for k in self.active if k.startswith(prefix) and k not in keep]:
            self.active.pop(k)["cleared"] = time.time()

    def event(self, severity, source, text):
        last = self.history[0] if self.history else None
        if last and last["kind"] == "event" and last["source"] == source and last["text"] == text:
            last["count"] += 1
            last["raised"] = time.time()
            return
        a = self._new("event", severity, source, text)
        a["cleared"] = a["raised"]


alarms = Alarms()


def _bler(ok, nok):
    n = (ok or 0) + (nok or 0)
    return (nok or 0) / n if n >= BLER_MIN_TB else None


class Cells:
    """Latest scheduler report and throughput history per (endpoint, pci)."""

    def __init__(self):
        self.cells: dict[tuple[str, int], dict] = {}
        self.seen: dict[tuple[str, int], dict] = {}  # every UE reported: first and last report, latest values

    def ingest(self, ep: str, msg: dict):
        for c in msg.get("cells") or []:
            cm = c.get("cell_metrics")
            if not isinstance(cm, dict):
                continue
            pci = cm.get("pci")
            ues = c.get("ue_list") or []
            for u in ues:
                u["dl_bler"] = _bler(u.get("dl_nof_ok"), u.get("dl_nof_nok"))
                u["ul_bler"] = _bler(u.get("ul_nof_ok"), u.get("ul_nof_nok"))
            dl = sum(u.get("dl_brate") or 0 for u in ues)
            ul = sum(u.get("ul_brate") or 0 for u in ues)
            tot = lambda k: sum(u.get(k) or 0 for u in ues)  # noqa: E731
            avg = lambda k: (lambda v: sum(v) / len(v) if v else None)([u[k] for u in ues if isinstance(u.get(k), (int, float))])  # noqa: E731
            cap = lambda slots: (cm.get("nof_prbs") or 0) * (cm.get(slots) or 0)  # noqa: E731
            pct = lambda used, slots: round(100 * used / cap(slots), 1) if cap(slots) else None  # noqa: E731
            sample = {"dl_prb": pct(tot("tot_pdsch_prbs_used"), "nof_dl_slots"), "ul_prb": pct(tot("tot_pusch_prbs_used"), "nof_ul_slots"),
                      "dl_bler": _bler(tot("dl_nof_ok"), tot("dl_nof_nok")), "ul_bler": _bler(tot("ul_nof_ok"), tot("ul_nof_nok")),
                      "cqi": avg("cqi"), "snr": avg("pusch_snr_db"), "dl_mcs": avg("dl_mcs"), "ul_mcs": avg("ul_mcs"),
                      "lat_avg": cm.get("average_latency"), "lat_max": cm.get("max_latency"), "prach": cm.get("total_prach_preambles"),
                      "late_dl": cm.get("late_dl_harqs"), "late_ul": cm.get("late_ul_harqs"),
                      "pdcch_fail": (cm.get("failed_dl_pdcch") or 0) + (cm.get("failed_ul_pdcch") or 0),
                      "uci_fail": cm.get("nof_failed_uci_allocs"), "msg3_ok": cm.get("msg3_nof_ok"), "msg3_nok": cm.get("msg3_nof_nok"),
                      "pucch_rb": cm.get("pucch_tot_rb_usage_avg"), "err_ind": cm.get("error_indication_count"),
                      "dl_bs": tot("dl_bs"), "bsr": tot("bsr")}
            cell = self.cells.setdefault((ep, pci), {"endpoint": ep, "pci": pci,
                                                     "history": deque(maxlen=HISTORY)})
            cell.update(ts=time.time(), metrics=cm, ues=ues, dl_bps=dl, ul_bps=ul)
            now = time.time()
            for u in ues:
                if isinstance(u.get("rnti"), int):
                    s = self.seen.setdefault((ep, u["rnti"]), {"endpoint": ep, "rnti": u["rnti"], "first": now})
                    s.update(last=now, pci=pci, ue=u)
            if len(self.seen) > 500:  # forget the oldest
                for k in sorted(self.seen, key=lambda k: self.seen[k]["last"])[:100]:
                    del self.seen[k]
            cell["history"].append({"t": time.time(), "dl": dl, "ul": ul, "ues": len(ues), **sample})
            self._check(ep, pci, ues)

    @staticmethod
    def _check(ep, pci, ues):
        prefix = f"ue/{ep}/{pci}/"
        raised = set()
        for u in ues:
            rnti = u.get("rnti")
            src = f"PCI {pci} · RNTI {rnti:#06x}" if isinstance(rnti, int) else f"PCI {pci}"
            checks = [
                ("dl_bler", u["dl_bler"] is not None and u["dl_bler"] > BLER_MAX, "major",
                 f"High DL BLER {100 * (u['dl_bler'] or 0):.1f} %"),
                ("ul_bler", u["ul_bler"] is not None and u["ul_bler"] > BLER_MAX, "major",
                 f"High UL BLER {100 * (u['ul_bler'] or 0):.1f} %"),
                ("cqi", isinstance(u.get("cqi"), (int, float)) and 0 < u["cqi"] < CQI_MIN, "minor",
                 f"Low CQI {u.get('cqi')}"),
                ("snr", isinstance(u.get("pusch_snr_db"), (int, float)) and u["pusch_snr_db"] < SNR_MIN_DB, "minor",
                 f"Low PUSCH SNR {u.get('pusch_snr_db')} dB"),
            ]
            for name, cond, sev, text in checks:
                key = f"{prefix}{rnti}/{name}"
                alarms.set(key, cond, sev, src, text)
                if cond:
                    raised.add(key)
        # UEs that left the report take their alarms with them.
        alarms.clear_prefix(prefix, keep=raised)

    def snapshot(self):
        out = []
        for c in self.cells.values():
            out.append({**c, "history": list(c["history"]), "stale": time.time() - c["ts"] > 5,
                        "config": cell_config(c["endpoint"], c["pci"])})
        return sorted(out, key=lambda c: (c["endpoint"], c["pci"] if c["pci"] is not None else -1))


cells = Cells()

# Top-level key of a remote-control metrics message -> protocol layer.
LAYER_OF = {"cells": "mac", "du": "mac", "du_low": "phy", "rlc_metrics": "rlc", "cu-up": "pdcp",
            "cu-cp": "rrc", "ru": "ru", "executor_metrics": "app", "app_resource_usage": "app",
            "buffer_pool": "app"}


class Telemetry:
    """Recent raw metrics messages per (endpoint, layer), for the layer agents and MCP tools."""

    def __init__(self, depth=600):
        self.depth = depth
        self.rings: dict[tuple[str, str], deque] = {}

    def ingest(self, ep: str, msg: dict):
        key = next((k for k in msg if k != "timestamp"), None)
        if key is None or "cmd" in msg or "error" in msg:
            return
        layer = LAYER_OF.get(key, key)
        ring = self.rings.setdefault((ep, layer), deque(maxlen=self.depth))
        ring.append((time.time(), msg))

    def recent(self, layer: str, endpoint: str | None = None, since_s: float = 60, limit: int = 20):
        t0 = time.time() - since_s
        out = []
        for (ep, lay), ring in self.rings.items():
            if lay == layer and (endpoint is None or ep == endpoint):
                out += [{"t": t, "endpoint": ep, "msg": m} for t, m in ring if t >= t0]
        return sorted(out, key=lambda x: x["t"])[-limit:]

    def layers(self):
        return sorted({(ep, lay) for ep, lay in self.rings})


telemetry = Telemetry()


class Links:
    """One WebSocket subscriber per remote-control endpoint, reconnecting forever."""

    def __init__(self):
        self.up: dict[str, bool] = {}
        self.ever_up: set[str] = set()
        self.tasks: dict[str, asyncio.Task] = {}

    def ensure(self, ep: str):
        if ep not in self.tasks:
            self.up[ep] = False
            self.tasks[ep] = asyncio.create_task(self._run(ep))

    async def _run(self, ep):
        while True:
            try:
                async with websockets.connect(f"ws://{ep}", max_size=None, open_timeout=3) as ws:
                    await ws.send(json.dumps({"cmd": "metrics_subscribe"}))
                    self._set(ep, True)
                    async for raw in ws:
                        try:
                            msg = json.loads(raw)
                        except ValueError:
                            continue
                        if isinstance(msg, dict):
                            cells.ingest(ep, msg)
                            telemetry.ingest(ep, msg)
            except Exception:
                pass
            self._set(ep, False)
            await asyncio.sleep(3)

    def _set(self, ep, up):
        self.up[ep] = up
        if up:
            self.ever_up.add(ep)
        # Only alarm on endpoints that have been reachable once, so an idle default endpoint stays quiet.
        alarms.set(f"link/{ep}", not up and ep in self.ever_up, "critical", ep, "Remote control unreachable")


links = Links()


async def command(ep: str, cmd: str, args: dict) -> dict:
    """Send one remote-control command on a short-lived connection and return the reply."""
    async with websockets.connect(f"ws://{ep}", max_size=None, open_timeout=3) as ws:
        await ws.send(json.dumps({**args, "cmd": cmd}))
        return json.loads(await asyncio.wait_for(ws.recv(), timeout=10))


# Running beside the platform instead of on the gNB's node (both optional; unset = as before):
#   TOSSI_RAN_TARGET_FILE  the TOSSI RAN deploy agent's selected cluster (its state's "target" file): kubectl runs on
#                          that context, so these agents follow the server picked in the RAN Deploy tab
#   TOSSI_RAN_VIA_API=1    each gNB's remote control is reached through the cluster's API (kubectl port-forward): the
#                          gNB keeps it on loopback (remote control has no authentication), and it is still reached
TARGET_FILE = os.environ.get("TOSSI_RAN_TARGET_FILE", "")
VIA_API = os.environ.get("TOSSI_RAN_VIA_API", "") == "1"


def context_args() -> list[str]:
    """[--context, <selected cluster>] when TOSSI_RAN_TARGET_FILE names one, else nothing (the current context)."""
    if not TARGET_FILE:
        return []
    try:
        name = Path(TARGET_FILE).read_text().strip()
    except OSError:
        return []
    return ["--context", name] if name else []


_FORWARDS: dict[tuple[str, str, int], dict] = {}
_FORWARDS_LOCK = threading.Lock()


def _start_forward(ns: str, pod: str, port: int, local: int = 0) -> tuple[subprocess.Popen, int] | None:
    """kubectl port-forward to pod:port on 127.0.0.1 (local 0: a free port); its output read to the end, so its
    per-connection lines never fill the pipe. -> (process, local port) or None."""
    p = subprocess.Popen(["kubectl", *context_args(), "-n", ns, "port-forward", "--address", "127.0.0.1", f"pod/{pod}",
                          f"{local or ''}:{int(port)}"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    got: queue.Queue = queue.Queue()

    def drain() -> None:
        for line in p.stdout:
            m = re.search(r"Forwarding from 127\.0\.0\.1:(\d+) ->", line)
            if m:
                got.put(int(m.group(1)))
        got.put(None)
    threading.Thread(target=drain, daemon=True).start()
    try:
        lport = got.get(timeout=10)
    except queue.Empty:
        lport = None
    if not lport:
        p.kill()
        return None
    return p, lport


def forward(ns: str, pod: str, port: int) -> str | None:
    """127.0.0.1:<local port> reaching pod:port through the cluster's API. One per pod and port, kept on the same local
    port when it is restarted (keep_forwards), so an endpoint once given stays valid."""
    key = (ns, pod, int(port))
    with _FORWARDS_LOCK:
        cur = _FORWARDS.get(key)
        if cur and cur["proc"].poll() is None:
            return f"127.0.0.1:{cur['local']}"
        got = _start_forward(ns, pod, port, cur["local"] if cur else 0)
        if not got:
            return None
        _FORWARDS[key] = {"proc": got[0], "local": got[1]}
        return f"127.0.0.1:{got[1]}"


def keep_forwards() -> None:
    """Restarts every port-forward that ended (its pod restarted, the API reconnected), on its own local port."""
    while True:
        time.sleep(3)
        for ns, pod, port in list(_FORWARDS):
            forward(ns, pod, port)


if VIA_API:
    threading.Thread(target=keep_forwards, daemon=True, name="ran-forwards").start()


def kubectl(*args: str, timeout: float = 20) -> str:
    r = subprocess.run(["kubectl", *context_args(), *args], capture_output=True, text=True, timeout=timeout)
    if r.returncode:
        raise RuntimeError((r.stderr or r.stdout).strip()[-300:] or f"kubectl {args[0]} failed")
    return r.stdout


# The gNB/CU/DU pods the TOSSI RAN charts deploy (tossi-ran-helm); the same selector as the NMS's ran-backend.mjs.
POD_SELECTOR = os.environ.get("TOSSI_AGENTS_PODS", "app.kubernetes.io/name in (gnb,tossi-ran,du,tossi-ran-du)")


class Pod:
    """A deployed gNB/CU/DU pod: its config (from its ConfigMap) and its remote-control endpoint."""

    def __init__(self, item: dict):
        md, spec = item["metadata"], item["spec"]
        self.uid, self.namespace, self.name = md["uid"], md["namespace"], md["name"]
        self.id = f"{self.namespace}/{self.name}"
        self.release = (md.get("labels") or {}).get("app.kubernetes.io/instance", "")
        role = (md.get("labels") or {}).get("app.kubernetes.io/name", "gnb")
        self.binary = "odu" if "du" in role else "gnb"
        self.image = spec["containers"][0].get("image", "")
        self.started = time.time()
        vol = next((v for v in spec.get("volumes") or [] if v.get("configMap") and "config" in v["name"]), None)
        self.configmap, self.key, self.text = (vol or {}).get("configMap", {}).get("name", ""), "", ""
        if self.configmap:
            try:
                data = json.loads(kubectl("get", "configmap", "-n", self.namespace, self.configmap, "-o", "json")).get("data") or {}
                self.key = next((k for k in data if k.endswith((".yml", ".yaml"))), "")
                self.text = data.get(self.key, "")
            except (RuntimeError, ValueError, subprocess.TimeoutExpired):
                pass
        cfg = self.cfg()
        self.config = f"{self.configmap}/{self.key}" if self.key else ""
        self.peers = peers_of(cfg)
        self.log_file = (cfg.get("log") or {}).get("filename") or ""
        port = (cfg.get("remote_control") or {}).get("port", 8001)
        ip = "127.0.0.1" if spec.get("hostNetwork") else item["status"].get("podIP", "")
        enabled = (cfg.get("remote_control") or {}).get("enabled", True)
        if VIA_API and enabled:             # beside the platform: through the cluster's API, never the network
            self.endpoint = forward(self.namespace, self.name, port)
        else:
            self.endpoint = f"{ip}:{port}" if ip and enabled else None
        self.phase, self.ready, self.restarts = "", False, 0
        self.update(item)

    def cfg(self) -> dict:
        try:
            doc = yaml.safe_load(self.text) if self.text else {}
            return doc if isinstance(doc, dict) else {}
        except yaml.YAMLError:
            return {}

    def update(self, item: dict):
        st = item.get("status") or {}
        cs = (st.get("containerStatuses") or [{}])[0]
        self.phase, self.ready, self.restarts = st.get("phase", ""), bool(cs.get("ready")), cs.get("restartCount", 0)
        self.waiting = ((cs.get("state") or {}).get("waiting") or {}).get("reason", "")

    def alive(self) -> bool:
        return self.phase == "Running"

    def state(self) -> str:
        return "failed" if self.waiting == "CrashLoopBackOff" else "running" if self.alive() else (self.phase or "pending").lower()

    def view(self) -> dict:
        return {"id": self.id, "binary": self.binary, "config": self.config, "image": self.image, "release": self.release,
                "namespace": self.namespace, "pod": self.name, "state": self.state(), "ready": self.ready,
                "restarts": self.restarts, "endpoint": self.endpoint, "link_up": links.up.get(self.endpoint) if self.endpoint else None,
                "peers": self.peers, "log_file": self.log_file}

    def restart(self):
        """Delete the pod: its Deployment or StatefulSet starts a new one with the chart's config."""
        kubectl("delete", "pod", "-n", self.namespace, self.name, "--wait=false")

    def set_config(self, text: str):
        """Replace the config in the pod's ConfigMap (a helm upgrade of its release puts the chart's back)."""
        patch = json.dumps({"data": {self.key: text}})
        kubectl("patch", "configmap", "-n", self.namespace, self.configmap, "--type=merge", "-p", patch)
        self.text = text

    def log(self, window_mb: int) -> str:
        """The newest part of the app log: the log file in the pod when the config names one, else its stdout."""
        if self.log_file and self.log_file not in ("stdout", "/dev/stdout"):
            try:
                return kubectl("exec", "-n", self.namespace, self.name, "--", "tail", "-c", str(window_mb << 20), self.log_file, timeout=30)
            except (RuntimeError, subprocess.TimeoutExpired):
                pass
        return kubectl("logs", "-n", self.namespace, self.name, "--tail", "20000", timeout=30)


class Pods:
    """The RAN pods there are now, by uid; a WebSocket to each one's remote control."""

    def __init__(self):
        self.items: dict[str, Pod] = {}

    def discover(self):
        try:
            items = json.loads(kubectl("get", "pods", "-A", "-l", POD_SELECTOR, "-o", "json"))["items"]
        except (RuntimeError, ValueError, KeyError, subprocess.TimeoutExpired, FileNotFoundError):
            return
        now = {}
        for it in items:
            if not (it.get("status") or {}).get("podIP"):
                continue
            p = next((q for q in self.items.values() if q.uid == it["metadata"]["uid"]), None)
            if p:
                p.update(it)
            else:
                p = Pod(it)
                alarms.event("info", p.id, f"Found {p.binary} pod ({p.config or 'no config'})")
            now[p.id] = p
            if p.endpoint and p.alive():
                links.ensure(p.endpoint)
        for pid in set(self.items) - set(now):
            alarms.set(f"proc/{pid}", False, "", "", "")
        self.items = now

    def replacement(self, p) -> None:
        return None  # the pod's controller replaces it under the same release

    def tick(self):
        for p in self.items.values():
            alarms.set(f"proc/{p.id}", p.state() == "failed", "critical", p.id, f"Pod crash-looping ({p.restarts} restarts)")

    def remove(self, pid: str):
        self.items.pop(pid, None)


procs = Pods()


async def monitor():
    for ep in filter(None, os.environ.get("TOSSI_AGENTS_ENDPOINTS", "").split(",")):
        links.ensure(ep.strip())
    n = 0
    while True:
        if n % 5 == 0:
            await asyncio.to_thread(procs.discover)
        procs.tick()
        n += 1
        await asyncio.sleep(1)


def tail(path: Path, lines: int) -> str:
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            f.seek(max(0, f.tell() - 256 * 1024))
            return "\n".join(f.read().decode(errors="replace").splitlines()[-lines:])
    except OSError as e:
        return f"[cannot read {path}: {e.strerror}]"
