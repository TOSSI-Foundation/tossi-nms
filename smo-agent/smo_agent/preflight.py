# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""Can the SMO be deployed on this cluster? Every requirement of smo-install's README, found against needed.

A check that fails is one of two kinds:
  fixable   the install scripts set it up themselves (Helm, its plugins, git, make, yq, jq): the deploy does it
  blocking  nothing here can fix it (no cluster, too old, too small, no network, no sudo): the deploy does not start
Nothing is changed here.
"""
from __future__ import annotations

import json
import re
import time

REACH = [("gerrit.o-ran-sc.org", "https://gerrit.o-ran-sc.org/r/it/dep"), ("nexus3.o-ran-sc.org", "https://nexus3.o-ran-sc.org/repository/helm.release/index.yaml"),
         ("strimzi.io", "https://strimzi.io/charts/index.yaml"), ("github.com", "https://github.com"), ("get.helm.sh", "https://get.helm.sh"),
         ("openebs.github.io", "https://openebs.github.io/openebs/index.yaml"), ("helm.mariadb.com", "https://helm.mariadb.com/mariadb-operator/index.yaml")]
HELM_MIN, HELM_MAX = (3, 12, 0), (4, 0, 0)
K8S_MIN = (1, 30)
PLUGINS = ("deploy", "undeploy", "cm-push")


def ver(text: str) -> tuple:
    m = re.search(r"v?(\d+)\.(\d+)(?:\.(\d+))?", text or "")
    return tuple(int(x or 0) for x in m.groups()) if m else ()


def cpu_m(q: str) -> int:
    q = str(q or "0")
    return int(q[:-1]) if q.endswith("m") else int(float(q) * 1000)


def mem_gb(q: str) -> float:
    q = str(q or "0")
    units = {"Ki": 1 / 1024 ** 2, "Mi": 1 / 1024, "Gi": 1, "Ti": 1024, "K": 1e3 / 2 ** 30, "M": 1e6 / 2 ** 30, "G": 1e9 / 2 ** 30}
    for u, f in units.items():
        if q.endswith(u):
            return float(q[:-len(u)]) * f
    return float(q) / 2 ** 30


def run_checks(cfg, sh, kube: str, flavour: str, target: str, owned: bool = False, plan_k8s: bool = False) -> dict:
    """sh(cmd, timeout) -> (rc, output); kube: the kubectl command with the target's context; owned: this agent installed an
    SMO here before (what is on the cluster is then its own)."""
    checks: list[dict] = []

    def add(name, need, found, ok, fix="", fixable=False):
        checks.append({"name": name, "need": need, "found": found, "ok": bool(ok), "fixable": bool(fixable and not ok),
                       **({"fix": fix} if fix and not ok else {})})

    rc, out = sh("sudo -n true", 10)
    add("sudo without a password", "yes (the scripts call sudo)", "yes" if rc == 0 else "no", rc == 0,
        "Give the user running this agent passwordless sudo (the agent runs as root under systemd).")

    rc, out = sh(f"{kube} version -o json", 30)
    sv = {}
    try:
        sv = json.loads(out).get("serverVersion") or {}
    except ValueError:
        pass
    k = ver(sv.get("gitVersion", ""))
    no_cluster = not sv
    if no_cluster and plan_k8s:
        # no cluster, and the deploy may install one: judged on this server instead, and the cluster's own checks come after
        add("Kubernetes", f"v{K8S_MIN[0]}.{K8S_MIN[1]} or newer", "no cluster reached",  False,
            f"The deploy installs Kubernetes {cfg.k8s_version} here (it/dep's setup_k8s.sh: containerd, kubeadm, Calico; swap is turned off).",
            fixable=True)
    else:
        add("Kubernetes", f"v{K8S_MIN[0]}.{K8S_MIN[1]} or newer", sv.get("gitVersion") or "no cluster reached", bool(k) and k[:2] >= K8S_MIN,
            "Install Kubernetes and point the agent at it, or ask the deploy to install it on this server.")

    nodes, pods = [], []
    if sv:
        rc, out = sh(f"{kube} get nodes -o json", 30)
        try:
            nodes = json.loads(out).get("items") or []
        except ValueError:
            pass
        rc, out = sh(f"{kube} get pods -A -o json", 60)
        try:
            pods = json.loads(out).get("items") or []
        except ValueError:
            pass
    if no_cluster and plan_k8s:
        rc, out = sh("nproc; free -g | awk '/^Mem:/{print $2}'", 10)
        hv = (out or "").split()
        hc, hm = (int(hv[0]), int(hv[1])) if len(hv) >= 2 and hv[0].isdigit() and hv[1].isdigit() else (0, 0)
        add("CPUs on this server", f"{cfg.need_cpu}", str(hc), hc >= cfg.need_cpu, "The server is too small for the SMO.")
        add("Memory on this server", f"{cfg.need_mem_gb} GB", f"{hm} GB", hm >= cfg.need_mem_gb, "The server is too small for the SMO.")
        # setup_k8s.sh runs `apt-get -y autoremove` without asking: on a server with packages nobody needs any more, that removes them
        rc, out = sh("apt-get -s autoremove 2>/dev/null | grep '^Remv' | awk '{print $2}'", 60)
        gone = [x for x in (out or "").split() if x]
        add("Nothing for apt autoremove to remove", "no unused package (the Kubernetes install script runs `apt-get autoremove`)",
            ", ".join(gone[:6]) + (f" and {len(gone) - 6} more" if len(gone) > 6 else "") if gone else "none", not gone,
            "Run `sudo apt autoremove` yourself first and look at what it removes, or install Kubernetes yourself and point the agent at it.")
    ready = [n for n in nodes if any(c.get("type") == "Ready" and c.get("status") == "True" for c in (n.get("status") or {}).get("conditions") or [])
             and not (n.get("spec") or {}).get("unschedulable")]
    if not (no_cluster and plan_k8s):
        add("Nodes", "one Ready, schedulable node", f"{len(ready)} of {len(nodes)}", bool(ready), "Bring a node to Ready.")
    cpu = sum(cpu_m((n["status"].get("allocatable") or {}).get("cpu")) for n in ready) / 1000
    mem = sum(mem_gb((n["status"].get("allocatable") or {}).get("memory")) for n in ready)
    if not (no_cluster and plan_k8s):
        add("CPUs", f"{cfg.need_cpu}", f"{cpu:g}", cpu >= cfg.need_cpu, "The cluster is too small for the SMO.")
        add("Memory", f"{cfg.need_mem_gb} GB", f"{mem:.0f} GB", mem >= cfg.need_mem_gb, "The cluster is too small for the SMO.")
    # the SMO shares the cluster with what runs there now: what is still unreserved
    used_cpu = sum(cpu_m(((c.get("resources") or {}).get("requests") or {}).get("cpu")) for p in pods
                   if (p.get("status") or {}).get("phase") in ("Running", "Pending") for c in (p.get("spec") or {}).get("containers") or []) / 1000
    used_mem = sum(mem_gb(((c.get("resources") or {}).get("requests") or {}).get("memory")) for p in pods
                   if (p.get("status") or {}).get("phase") in ("Running", "Pending") for c in (p.get("spec") or {}).get("containers") or [])
    if ready:
        free_c, free_m = cpu - used_cpu, mem - used_mem
        # the pods now running reserve part of it: a warning, not a block (the SMO's own requests are small)
        add("Unreserved CPUs", f"{cfg.need_cpu}", f"{free_c:g}", free_c >= cfg.need_cpu, "What runs on this cluster already reserves most of it.")
        add("Unreserved memory", f"{cfg.need_mem_gb} GB", f"{free_m:.0f} GB", free_m >= cfg.need_mem_gb, "What runs on this cluster already reserves most of it.")

    rc, out = sh("df -P -BG /dockerdata-nfs 2>/dev/null || df -P -BG /", 10)
    free = 0
    m = re.search(r"\s(\d+)G\s+\d+%", out or "")
    if m:
        free = int(m.group(1))
    add("Disk", f"{cfg.need_disk_gb} GB free", f"{free} GB", free >= cfg.need_disk_gb, "Free disk space where /dockerdata-nfs lives.")

    # a host firewall that drops routed traffic breaks pod networking (Kubernetes sets bridge-nf-call-iptables): the agent
    # says so and never changes the operator's firewall
    rc, out = sh("sudo -n ufw status verbose 2>/dev/null", 15)
    if "Status: active" in (out or ""):
        routed = (re.search(r"(\w+) \(routed\)", out) or [None, "deny"])[1]
        add("Host firewall (ufw)", "inactive, or routed traffic allowed", f"active, routed: {routed}", routed == "allow",
            "ufw drops the traffic between pods. Run `sudo ufw default allow routed` (or `sudo ufw disable`) yourself: this agent never changes your firewall.")
    rc, out = sh(". /etc/os-release 2>/dev/null; echo \"$PRETTY_NAME\"; uname -m", 10)
    lines = (out or "").strip().splitlines()
    osn, arch = (lines[0] if lines else "unknown"), (lines[-1] if len(lines) > 1 else "unknown")
    add("Operating system", "Ubuntu on x86_64 (the scripts use apt-get and amd64 downloads)", f"{osn}, {arch}",
        osn.lower().startswith("ubuntu") and arch == "x86_64", "Untested elsewhere: the install scripts may fail here.")

    # what the scripts install themselves: said as such, never a block
    rc, out = sh("helm version --template='{{.Version}}' 2>/dev/null", 10)
    h = ver(out) if rc == 0 else ()
    if h and h >= HELM_MAX:
        add("Helm", "3.12.0 or newer, below 4.0.0", out.strip(), False, "Install Helm 3 (the smo-install scripts do not work with Helm 4).")
    else:
        add("Helm", "3.12.0 or newer, below 4.0.0", out.strip() if h else "not installed", bool(h) and h >= HELM_MIN,
            "layer-0/0-setup-helm3.sh installs Helm 3.12.3.", fixable=True)
    for t in ("git", "make", "yq", "jq", "curl"):
        rc, _ = sh(f"command -v {t}", 10)
        add(t, "installed", "installed" if rc == 0 else "missing", rc == 0,
            "The smo-install scripts install it." if t != "curl" else "Install curl (apt install curl).", fixable=t != "curl")
    rc, out = sh("helm plugin list 2>/dev/null", 20)
    have = {ln.split()[0] for ln in (out or "").splitlines()[1:] if ln.split()}
    for p in PLUGINS:
        add(f"Helm plugin {p}", "installed", "installed" if p in have else "missing", p in have, "layer-0/0-setup-helm3.sh installs it.", fixable=True)

    for host, url in REACH:
        rc, out = sh(f"curl -sS -m 8 -o /dev/null -w '%{{http_code}}' {url}", 15)
        add(f"Reach {host}", "reachable", "reachable" if rc == 0 else "no answer", rc == 0, "Allow this server to reach it (firewall, proxy).")

    if sv:
        rc, out = sh(f"{kube} get ns -o json", 30)
        try:
            ns = {n["metadata"]["name"]: (n.get("status") or {}).get("phase") for n in json.loads(out).get("items") or []}
        except ValueError:
            ns = {}
        stuck = [n for n in cfg.namespaces if ns.get(n) == "Terminating"]
        # an SMO this agent did not install is never adopted, cleaned up or wiped: uninstall-all.sh deletes these namespaces,
        # and a stranger's cluster may use them (Strimzi, a MariaDB operator ...)
        present = [n for n in cfg.namespaces if ns.get(n) and ns.get(n) != "Terminating"]
        if not owned:
            add("No SMO already on this cluster", "none of the SMO's namespaces exist", ", ".join(present) + " exist" if present else "none", not present,
                "This agent only manages an SMO it installed itself, and never removes one it did not. Use a cluster without them, "
                "or remove them yourself first.")
        add("Earlier uninstall finished", "no namespace of the SMO still being deleted", ", ".join(stuck) + " still deleting" if stuck else "yes", not stuck,
            "Wait for it: an install into a namespace that is being deleted fails.")

    advisory = ("Unreserved", "Operating system")           # said, never a block
    blocks = [c for c in checks if not c["ok"] and not c["fixable"] and not c["name"].startswith(advisory)]
    warns = [c for c in checks if not c["ok"] and c["name"].startswith(advisory)]
    prep = [c for c in checks if c["fixable"]]
    return {
        "flavour": flavour, "target": target, "t": time.time(), "checks": checks,
        "verdict": "incompatible" if blocks else "prepare" if prep else "ready",
        "problems": [{"level": "block", "text": f"{c['name']}: needs {c['need']}; found: {c['found']}.", "fix": c.get("fix", "")} for c in blocks]
                    + [{"level": "warn", "text": f"{c['name']}: needs {c['need']}; found: {c['found']}.", "fix": c.get("fix", "")} for c in warns],
        "prepare": [f"{c['name']}: {c['fix']}" for c in prep],
    }
