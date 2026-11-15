"""Servers: this host plus SSH-reachable machines that run parts of the RAN, probed for health and RAN processes."""

import json
import re
import socket
import subprocess
import time

from . import ran

FILE = ran.VAR / "servers.json"
PROBE_EVERY_S = 30
HOST_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9.\-:]{0,252}$")
USER_RE = re.compile(r"^[a-z_][a-z0-9_.-]{0,31}$")
ENDPOINT_RE = re.compile(r"^[A-Za-z0-9.\-]+:\d{1,5}$")

# Runs on each server (locally with bash, remotely through `ssh ... bash -s`); prints key=value lines.
PROBE_SH = r"""
echo "hostname=$(hostname)"
echo "cpus=$(nproc)"
echo "load=$(cut -d' ' -f1-3 /proc/loadavg)"
awk '/MemTotal/{t=$2} /MemAvailable/{a=$2} END{print "mem_total_mb=" int(t/1024); print "mem_avail_mb=" int(a/1024)}' /proc/meminfo
echo "uptime_s=$(cut -d. -f1 /proc/uptime)"
echo "kernel=$(uname -r)"
echo "ips=$(hostname -I 2>/dev/null)"
g=$(timeout 3 nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null) || g=""  # prints errors to stdout
echo "gpus=$(echo "$g" | paste -sd';')"
echo "ran=$(pgrep -a -f '/apps/[a-z_0-9]+/(gnb|ocu|ocucp|ocuup|odu|odu_high|odu_low)( |$)' | grep -v -e pgrep -e 'sudo ' | paste -sd';')"
"""


def _parse(out: str) -> dict:
    kv = dict(line.split("=", 1) for line in out.splitlines() if "=" in line)
    num = lambda k: int(kv[k]) if kv.get(k, "").isdigit() else None
    return {"hostname": kv.get("hostname", ""), "cpus": num("cpus"), "load": kv.get("load", ""),
            "mem_total_mb": num("mem_total_mb"), "mem_avail_mb": num("mem_avail_mb"), "uptime_s": num("uptime_s"),
            "kernel": kv.get("kernel", ""), "ips": kv.get("ips", "").split(),
            "gpus": [g for g in kv.get("gpus", "").split(";") if g],
            "ran": [p.split(" ", 1)[1] if " " in p else p for p in kv.get("ran", "").split(";") if p]}


class Servers:
    def __init__(self):
        try:
            self.items: list[dict] = json.loads(FILE.read_text())
        except (OSError, ValueError):
            self.items = []
        self.probes: dict[str, dict] = {}
        self.last_probe = 0.0

    @staticmethod
    def local() -> dict:
        return {"id": "local", "name": socket.gethostname(), "host": "localhost", "user": "", "port": 22,
                "role": "NMS host", "endpoints": [], "local": True}

    def all(self) -> list[dict]:
        return [self.local(), *self.items]

    def save(self):
        FILE.parent.mkdir(parents=True, exist_ok=True)
        FILE.write_text(json.dumps(self.items, indent=1))

    def add(self, name: str, host: str, user: str, port: int, role: str, endpoints: list[str]) -> dict:
        if not HOST_RE.match(host) or host.startswith("-"):
            raise ValueError("host: hostname or IP address")
        if not USER_RE.match(user):
            raise ValueError("user: a Unix user name")
        if not 1 <= port <= 65535:
            raise ValueError("port: 1-65535")
        bad = [e for e in endpoints if not ENDPOINT_RE.match(e)]
        if bad:
            raise ValueError(f"endpoints must be host:port, got {bad}")
        sid = re.sub(r"[^a-z0-9-]", "-", (name or host).lower()).strip("-")[:40] or "server"
        while any(s["id"] == sid for s in self.all()):
            sid += "-2"
        s = {"id": sid, "name": name.strip()[:60] or host, "host": host, "user": user, "port": port,
             "role": role.strip()[:60], "endpoints": endpoints}
        self.items.append(s)
        self.save()
        for e in endpoints:
            ran.links.ensure(e)
        self.last_probe = 0  # probe the newcomer soon
        return s

    def remove(self, sid: str):
        self.items = [s for s in self.items if s["id"] != sid]
        self.probes.pop(sid, None)
        self.save()

    @staticmethod
    def probe_one(s: dict) -> dict:
        if s.get("local"):
            cmd = ["bash", "-s"]
        else:
            # Key-based login only: BatchMode never prompts, so a missing key fails fast instead of hanging.
            cmd = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=4", "-o", "StrictHostKeyChecking=accept-new",
                   "-p", str(s["port"]), f"{s['user']}@{s['host']}", "bash -s"]
        t0 = time.time()
        try:
            r = subprocess.run(cmd, input=PROBE_SH, capture_output=True, text=True, timeout=15)
        except subprocess.TimeoutExpired:
            return {"ok": False, "error": "probe timed out", "t": time.time()}
        if r.returncode != 0 and "hostname=" not in r.stdout:
            err = (r.stderr.strip().splitlines() or ["unreachable"])[-1][:200]
            return {"ok": False, "error": err, "t": time.time()}
        return {"ok": True, "t": time.time(), "rtt_ms": int((time.time() - t0) * 1000), **_parse(r.stdout)}

    def probe_all(self):
        for s in self.all():
            self.probes[s["id"]] = self.probe_one(s)
        self.last_probe = time.time()

    def view(self) -> list[dict]:
        return [{**s, "probe": self.probes.get(s["id"])} for s in self.all()]


servers = Servers()


async def monitor():
    import asyncio
    for s in servers.items:
        for e in s.get("endpoints", []):
            ran.links.ensure(e)
    while True:
        if time.time() - servers.last_probe > PROBE_EVERY_S:
            await asyncio.to_thread(servers.probe_all)
        await asyncio.sleep(2)
