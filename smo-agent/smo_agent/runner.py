# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""Runs the bash commands of a deploy: output streamed line by line to the job's log, a timeout, and a way to stop it."""
from __future__ import annotations

import base64
import os
import shlex
import signal
import subprocess
import threading


class Runner:
    def __init__(self, env: dict | None = None):
        self.env = {**os.environ, **(env or {})}
        self.proc: subprocess.Popen | None = None
        self.cancelled = False
        self._lock = threading.Lock()

    def run(self, cmd: str, timeout: int = 600, on_line=None, cwd: str | None = None) -> tuple[int, str]:
        """-> (exit code, output). Past `timeout` the command is stopped: exit 124. Cancelled: exit 130."""
        if self.cancelled:
            return 130, "cancelled"
        with self._lock:
            self.proc = subprocess.Popen(["bash", "-c", cmd], cwd=cwd, env=self.env, stdin=subprocess.DEVNULL,
                                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1,
                                         start_new_session=True)
        p = self.proc
        late = threading.Event()

        def stop():
            late.set()
            self._kill(p)
        timer = threading.Timer(timeout, stop)
        timer.start()
        out: list[str] = []
        try:
            for line in p.stdout:
                out.append(line)
                if on_line:
                    try:
                        on_line(line.rstrip("\n"))
                    except Exception:  # noqa: BLE001 - showing progress never stops the command
                        pass
            rc = p.wait()
        finally:
            timer.cancel()
            self.proc = None
            p.stdout.close()
        if late.is_set():
            return 124, "".join(out) + f"\ntimed out after {timeout} s"
        if self.cancelled:
            return 130, "".join(out)
        return rc, "".join(out)

    @staticmethod
    def _kill(p: subprocess.Popen) -> None:
        try:
            os.killpg(p.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass

    def pipe_argv(self, cmd: str) -> list[str]:
        """The command line that runs `cmd` here with stdin and stdout left to the caller (a stream: an image archive)."""
        return ["bash", "-c", cmd]

    def cancel(self) -> None:
        self.cancelled = True
        p = self.proc
        if p:
            self._kill(p)


# What a command needs on a server it reaches over SSH, that a local one has already: root's home (helm's plugins, kubeconfig), the
# tools' usual folders, and the cluster's admin kubeconfig wherever its Kubernetes keeps it (kubeadm, this agent's own install,
# RKE2, K3s). The first one that can be read; one the caller set (KUBECONFIG) wins.
REMOTE_PRELUDE = r"""[ "$(id -u)" = 0 ] && export HOME=/root
export PATH="$PATH:/usr/local/bin:/usr/local/sbin:/var/lib/rancher/rke2/bin"
if [ -z "${KUBECONFIG:-}" ]; then
  for f in /root/.kube/config /etc/kubernetes/admin.conf /etc/rancher/rke2/rke2.yaml /etc/rancher/k3s/k3s.yaml; do
    if [ -r "$f" ]; then export KUBECONFIG="$f"; break; fi
  done
fi
"""

# the script goes to the server on stdin, into a private file that is removed when it ends, and runs with stdin from /dev/null:
# a command that reads stdin cannot swallow the rest of the script, and the script (it may carry a password) is never in an
# argument list that `ps` shows
REMOTE_WRAPPER = 'f=$(mktemp) || exit 98; cat > "$f"; bash "$f" </dev/null; rc=$?; rm -f "$f"; exit $rc'


class RemoteRunner(Runner):
    """The same as Runner, on another server over key-based SSH. `spec`: {"target": "user@host", "port", "key", "known_hosts",
    "control_path" (tests: an SSH connection that is already open)}. A user other than root runs through `sudo -n` (passwordless
    sudo: without it the command fails at once, it never waits for a password)."""

    def __init__(self, spec: dict, env: dict | None = None):
        super().__init__(None)
        self.spec, self.remote_env = spec, dict(env or {})
        self.where = spec["target"]

    def _argv(self) -> list[str]:
        sp = self.spec
        a = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4",
             "-p", str(int(sp.get("port") or 22))]
        if sp.get("key"):
            a += ["-i", sp["key"], "-o", "IdentitiesOnly=yes"]
        if sp.get("known_hosts"):
            a += ["-o", f"UserKnownHostsFile={sp['known_hosts']}", "-o", "StrictHostKeyChecking=accept-new"]
        if sp.get("control_path"):
            a += ["-o", f"ControlPath={sp['control_path']}", "-o", "ControlMaster=no"]
        user = sp["target"].split("@", 1)[0] if "@" in sp["target"] else "root"
        shell = "bash" if user == "root" else "sudo -n bash"
        return a + [sp["target"], f"{shell} -c {shlex.quote(REMOTE_WRAPPER)}"]

    def pipe_argv(self, cmd: str) -> list[str]:
        """`cmd` on the server over SSH with stdin and stdout left to the caller (a stream: an image archive). `cmd` is a fixed
        command line, never a secret: it is in the argument list."""
        user = self.spec["target"].split("@", 1)[0] if "@" in self.spec["target"] else "root"
        shell = "bash" if user == "root" else "sudo -n bash"
        return self._argv()[:-1] + [f"{shell} -c {shlex.quote(REMOTE_PRELUDE + cmd)}"]

    def script(self, cmd: str, cwd: str | None = None) -> str:
        env = "".join(f"export {k}={shlex.quote(v)}\n" for k, v in {**self.remote_env}.items())
        return REMOTE_PRELUDE + env + (f"cd {shlex.quote(cwd)} || exit 97\n" if cwd else "") + cmd + "\n"

    def run(self, cmd: str, timeout: int = 600, on_line=None, cwd: str | None = None) -> tuple[int, str]:
        if self.cancelled:
            return 130, "cancelled"
        with self._lock:
            self.proc = subprocess.Popen(self._argv(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                         bufsize=1, start_new_session=True)
        p = self.proc
        late = threading.Event()

        def stop():
            late.set()
            self._kill(p)
        timer = threading.Timer(timeout, stop)
        timer.start()
        out: list[str] = []

        def feed():
            try:
                p.stdin.write(self.script(cmd, cwd))
                p.stdin.close()
            except (OSError, ValueError):
                pass
        threading.Thread(target=feed, daemon=True).start()
        try:
            for line in p.stdout:
                out.append(line)
                if on_line:
                    try:
                        on_line(line.rstrip("\n"))
                    except Exception:  # noqa: BLE001 - showing progress never stops the command
                        pass
            rc = p.wait()
        finally:
            timer.cancel()
            self.proc = None
            p.stdout.close()
        text = "".join(out)
        if late.is_set():
            return 124, text + f"\ntimed out after {timeout} s on {self.where}"
        if self.cancelled:
            return 130, text
        if rc == 255:       # ssh itself failed (not the command): its message is the answer
            return 255, text.strip() or f"ssh to {self.where} failed"
        return rc, text
