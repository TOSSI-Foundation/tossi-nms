# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""A fake world for the deploy tests: kubectl, helm, sudo, curl, df and git are scripts that log what they were asked and
answer from files; the it/dep checkout is a folder of scripts that behave as the scenario says. Nothing real is touched:
the fake `sudo` never runs what it is given."""
from __future__ import annotations

import json
import os
import stat
import tempfile
from pathlib import Path


ORIG_PATH = os.environ["PATH"]      # each world starts from the real PATH, never from an earlier world's


def _script(path: Path, body: str) -> None:
    path.write_text("#!/bin/bash\n" + body)
    path.chmod(path.stat().st_mode | stat.S_IEXEC)


def dns_pod() -> dict:
    """The cluster's DNS, which any real cluster has."""
    return {"metadata": {"namespace": "kube-system", "name": "coredns-1"}, "spec": {"containers": [{"name": "c"}]},
            "status": {"phase": "Running", "containerStatuses": [{"name": "c", "ready": True, "restartCount": 0, "state": {"running": {}}}]}}


def pod(ns: str, name: str, ok: bool, cpu: str = "100m") -> dict:
    st = ({"phase": "Running", "containerStatuses": [{"name": "c", "ready": True, "restartCount": 0, "state": {"running": {}}}]} if ok else
          {"phase": "Running", "containerStatuses": [{"name": "c", "ready": False, "restartCount": 5,
                                                      "state": {"waiting": {"reason": "CrashLoopBackOff"}}}]})
    return {"metadata": {"namespace": ns, "name": name}, "spec": {"containers": [{"name": "c", "resources": {"requests": {"cpu": cpu, "memory": "128Mi"}}}]}, "status": st}


class World:
    def __init__(self, scenario: str = "ok", k8s: str = "v1.36.1", no_cluster: bool = False):
        self.root = Path(tempfile.mkdtemp(prefix="smo-test-"))
        self.bin, self.fake, self.dep, self.state = self.root / "bin", self.root / "fake", self.root / "it-dep", self.root / "state"
        for d in (self.bin, self.fake):
            d.mkdir()
        (self.fake / "scenario").write_text(scenario)          # per attempt: "ok" or "fail", comma separated
        (self.fake / "attempt").write_text("0")
        (self.fake / "pods.json").write_text(json.dumps({"items": []}))
        (self.fake / "dns.json").write_text(json.dumps(dns_pod()))
        (self.fake / "pvs.json").write_text(json.dumps({"items": [
            {"metadata": {"name": "smo-pv-1"}, "spec": {"storageClassName": "smo-storage", "claimRef": {"namespace": "nonrtric"}}},
            {"metadata": {"name": "other-pv"}, "spec": {"storageClassName": "local", "claimRef": {"namespace": "tossi-core"}}}]}))
        self.k8s = k8s
        (self.fake / "cmpush_ok").write_text("")          # the cm-push plugin runs (a macOS build would not)
        self._fakes()
        self._dep()
        if no_cluster:                                     # an empty server: kubectl cannot reach a cluster until the install script makes one
            (self.fake / "late-bin").mkdir()
            (self.bin / "kubectl").rename(self.fake / "late-bin" / "kubectl")
            _script(self.bin / "kubectl", 'echo "The connection to the server was refused" >&2; exit 1\n')
        self.env = {"PATH": f"{self.bin}:{ORIG_PATH}", "FAKE": str(self.fake)}

    def ssh_calls(self) -> list[str]:
        return self.calls("ssh")

    def calls(self, name: str = "kubectl") -> list[str]:
        p = self.fake / f"{name}.log"
        return p.read_text().splitlines() if p.exists() else []

    def ran(self, marker: str) -> int:
        p = self.fake / "markers"
        return sum(1 for x in (p.read_text().splitlines() if p.exists() else []) if x == marker)

    def set_pods(self, ok: bool) -> None:
        (self.fake / "pods.json").write_text(json.dumps({"items": [pod("nonrtric", "pms-0", ok), pod("smo", "dfc-0", True)]}))

    # ---- the fake commands
    def _fakes(self) -> None:
        b, f = self.bin, '"$FAKE"'
        node = {"items": [{"metadata": {"name": "n1"}, "spec": {}, "status": {"conditions": [{"type": "Ready", "status": "True"}],
                                                                              "addresses": [{"type": "InternalIP", "address": "10.9.9.9"}],
                                                                              "allocatable": {"cpu": "64", "memory": "262144000Ki", "pods": "110"}}}]}
        (self.fake / "nodes.json").write_text(json.dumps(node))
        (self.fake / "ns.json").write_text(json.dumps({"items": []}))
        _script(b / "kubectl", f'''echo "$*" >> {f}/kubectl.log
case "$*" in
  "config current-context") echo fake-ctx;;
  "config get-contexts -o name") echo fake-ctx; echo other-ctx;;
  "version -o json") echo '{{"serverVersion":{{"gitVersion":"{self.k8s}"}}}}';;
  "get nodes -o json") cat {f}/nodes.json;;
  "get nodes") echo "n1 Ready";;
  "get pods -A -o json") python3 -c "import json;d=json.load(open('$FAKE/pods.json'));d['items'].insert(0,json.load(open('$FAKE/dns.json')));print(json.dumps(d))";;
  "get ns -o json") cat {f}/ns.json;;
  "get svc -A -o json") cat {f}/svc.json 2>/dev/null || echo '{{"items": []}}';;
  get\\ events\\ *) cat {f}/events.json 2>/dev/null || echo '{{"items": []}}';;
  "get pv -o json") cat {f}/pvs.json;;
  auth\\ can-i*) cat {f}/rights 2>/dev/null || echo yes;;
  "get crd -o name") cat {f}/crd.txt 2>/dev/null;;
  "get sc -o name") cat {f}/sc.txt 2>/dev/null;;
  get\\ ns\\ *--no-headers*) ;;
  *) ;;
esac
exit 0
''')
        _script(b / "helm", f'''echo "$*" >> {f}/helm.log
case "$*" in
  version*) echo v3.12.3;;
  "plugin list") printf 'NAME VERSION DESCRIPTION\\ndeploy 1.0 x\\nundeploy 1.0 x\\ncm-push 0.11.1 x\\n';;
  "cm-push --help") [ -f {f}/cmpush_ok ] || exit 1;;
  "plugin remove cm-push") rm -f {f}/cmpush_ok;;
  "plugin install https://github.com/chartmuseum/helm-push --version v0.11.1") touch {f}/cmpush_ok;;
esac
exit 0
''')
        _script(b / "sudo", f'''echo "sudo $*" >> {f}/sudo.log
[ "$*" = "-n ufw status verbose" ] && cat {f}/ufw 2>/dev/null
exit 0
''')          # never runs what it is given: it only answers the firewall question from a file
        _script(b / "curl", f'''for w in $(cat {f}/curl_fail 2>/dev/null); do case "$*" in *"$w"*) echo "curl: (28) timed out" >&2; exit 28;; esac; done
echo 200; exit 0
''')                              # a host named in the file `curl_fail` cannot be reached
        # ssh: records how it was called, then runs the remote command here, in the fake world (stdin passes through). A file `ssh_fail`
        # makes it fail the way ssh does (exit 255 and its message).
        _script(b / "ssh", f'''echo "ssh $*" >> {f}/ssh.log
[ -s {f}/ssh_fail ] && {{ cat {f}/ssh_fail >&2; exit 255; }}
cmd="${{@: -1}}"
eval "$cmd"
''')
        _script(b / "df", 'printf "Filesystem 1G-blocks Used Available Use%% Mounted on\\n/dev/x 900G 20G 780G 3%% /\\n"; exit 0\n')
        _script(b / "id", f'if [ "$1" = "-u" ]; then cat {f}/uid 2>/dev/null || echo 0; else /usr/bin/id "$@"; fi\n')
        _script(b / "ip", 'echo "1.1.1.1 via 192.168.1.1 dev eno1 src 192.168.1.114 uid 1000"\n')
        _script(b / "nproc", "echo 64\n")
        _script(b / "apt-get", f'cat {f}/autoremove 2>/dev/null; exit 0\n')          # `apt-get -s autoremove`: a file lists what it would remove
        _script(b / "free", 'printf "              total        used\\nMem:            251           6\\n"\n')
        _script(b / "systemctl", f'echo "systemctl $*" >> {f}/systemctl.log; exit 0\n')     # never touches the real services
        _script(b / "hostname", '[ "$1" = "-I" ] && echo "10.9.9.9 172.16.0.1" || echo smo-host\nexit 0\n')
        for t in ("git", "make", "yq", "jq"):
            _script(b / t, f'echo "{t} $*" >> {f}/{t}.log; exit 0\n')

    def _dep(self) -> None:
        s = self.dep / "smo-install" / "scripts"
        for d in ("layer-0", "layer-2", "sub-scripts", "packages/pre-configuration"):
            (s / d).mkdir(parents=True)
        (self.dep / "smo-install" / "helm-override" / "standalone-nonrtric").mkdir(parents=True)
        (self.dep / "smo-install" / "helm-override" / "standalone-nonrtric" / "onap-flavour-config.yaml").write_text(
            "cps:\n  enabled: false\nstrimzi:\n  enabled: false\n")
        (s / "packages/pre-configuration/smo-sc.yaml").write_text("kind: StorageClass\n")
        k = self.dep / "tools" / "setup_k8s" / "scripts"
        k.mkdir(parents=True)
        # the real one asks "remove any existing cluster? (y/N)" and wants SUDO_USER; this one records both, then "installs" kubectl
        _script(k / "setup_k8s.sh", f'''read ans
echo "k8s $* user=$SUDO_USER answer=$ans" >> "$FAKE/markers"
ln -sf "$FAKE/late-bin/kubectl" "{self.bin}/kubectl"
exit 0
''')
        f = '"$FAKE"'
        _script(s / "layer-0/0-setup-helm3.sh", f'echo setup >> {f}/markers; exit 0\n')
        _script(s / "layer-2/2-install-oran.sh", f'''echo "install $*" >> {f}/markers
n=$(( $(cat {f}/attempt) + 1 )); echo $n > {f}/attempt
res=$(cat {f}/scenario | cut -d, -f$n); [ -z "$res" ] && res=$(cat {f}/scenario | rev | cut -d, -f1 | rev)
python3 - "$res" "$FAKE" <<'PY'
import json, sys
res, fake = sys.argv[1], sys.argv[2]
def pod(ns, name, ok, reason="CrashLoopBackOff"):
    st = ({{"phase": "Running", "containerStatuses": [{{"name": "c", "ready": True, "restartCount": 0, "state": {{"running": {{}}}}}}]}} if ok else
          {{"phase": "Running", "containerStatuses": [{{"name": "c", "ready": False, "restartCount": 5, "state": {{"waiting": {{"reason": reason}}}}}}]}})
    return {{"metadata": {{"namespace": ns, "name": name}}, "spec": {{"containers": [{{"name": "c"}}]}}, "status": st}}
try:
    extra = int(open(fake + "/extra").read())
except OSError:
    extra = 0
items = [pod("nonrtric", "pms-0", res == "ok", "ImagePullBackOff" if res == "pullfail" else "CrashLoopBackOff"), pod("smo", "dfc-0", True)]
items += [pod("onap", "up-5d8c9f7b%d-abcde" % i, True) for i in range(extra)]
open(fake + "/pods.json", "w").write(json.dumps({{"items": items}}))
PY
exit 0
''')
        for n in ("uninstall-onap", "uninstall-nonrtric", "uninstall-smo", "uninstall-simulators", "uninstall-cicd"):
            _script(s / "sub-scripts" / f"{n}.sh", f'echo "{n}" >> {f}/markers; echo \'{{"items": []}}\' > {f}/pods.json; exit 0\n')
        _script(s / "uninstall-all.sh", f'echo "uninstall-all" >> {f}/markers; echo \'{{"items": []}}\' > {f}/pods.json; exit 0\n')
