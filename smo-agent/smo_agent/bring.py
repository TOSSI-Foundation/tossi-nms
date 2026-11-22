# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""
bring.py — the SMO's images from a server on the LAN that already has them, before the install, instead of ~10 GB over the internet
(at ~1 MB/s that is hours; over the LAN, minutes).

The rule stays: every image is our Docker Hub's <hub>/<name>:<tag>. An image is copied from another server only when its image ID there
(the digest of its config, which names the content of every layer) is the ID Docker Hub has for that tag: the same image, byte for byte
in what runs. Anything else (not on a server we reach, another ID, a copy that fails) is pulled from Docker Hub by the kubelet, as before.
It never fails a deploy and never removes an image.

  ids(out)               `crictl images -o json` -> {"<hub>/<name>:<tag>": "sha256:..."}
  hub_ids_script(refs)   a script for the target: the image ID Docker Hub has for each tag ("<ref> <id>" lines, "-" when not found)
  plan(...)              which missing image comes from which server
  copy(src, dst, ...)    `ctr images export` on one server, piped into `ctr images import` on the other
"""
from __future__ import annotations

import json
import re
import subprocess

LIST = "crictl images -o json 2>/dev/null"
PARALLEL = 3                       # copies at a time (each is one LAN stream; the disk of the server that has them is the limit)
COPY_TIMEOUT_S = 900
REF = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}/[a-z0-9][a-z0-9._-]{0,127}:[A-Za-z0-9_][A-Za-z0-9._-]{0,127}")
ID = re.compile(r"sha256:[0-9a-f]{64}")
ACCEPT_ANY = ("application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, "
              "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json")
ACCEPT_ONE = "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json"


def ids(out: str) -> dict:
    """`crictl images -o json` -> {"<hub>/<name>:<tag>": image ID}, docker.io/ taken off. Unreadable: {}."""
    try:
        items = json.loads(out or "").get("images") or []
    except (ValueError, AttributeError):
        return {}
    got = {}
    for im in items:
        iid = str((im or {}).get("id") or "")
        if not ID.fullmatch(iid):
            continue
        for tag in im.get("repoTags") or []:
            t = str(tag).removeprefix("docker.io/")
            if REF.fullmatch(t):
                got[t] = iid
    return got


def hub_ids_script(refs: list[str]) -> str:
    """For each `<hub>/<name>:<tag>` (checked against REF: nothing else reaches the script) the image ID Docker Hub has, for linux/amd64:
    the manifest, or the amd64 one of a list, and its config digest. Needs curl and jq (the SMO's prerequisites)."""
    refs = [r for r in refs if REF.fullmatch(r)]
    lines = ["set -u"]
    for r in refs:
        repo, tag = r.rsplit(":", 1)
        lines += [
            f"tok=$(curl -s -m 20 'https://auth.docker.io/token?service=registry.docker.io&scope=repository:{repo}:pull' | jq -r '.token // empty')",
            f"m=$(curl -s -m 30 -H \"Authorization: Bearer $tok\" -H '{'Accept: ' + ACCEPT_ANY}' https://registry-1.docker.io/v2/{repo}/manifests/{tag})",
            "d=$(printf '%s' \"$m\" | jq -r 'if .manifests then ([.manifests[] | select(.platform.architecture==\"amd64\" and .platform.os==\"linux\") "
            "| .digest][0] // empty) else empty end' 2>/dev/null)",
            f"[ -n \"$d\" ] && m=$(curl -s -m 30 -H \"Authorization: Bearer $tok\" -H '{'Accept: ' + ACCEPT_ONE}' https://registry-1.docker.io/v2/{repo}/manifests/$d)",
            f"echo \"{r} $(printf '%s' \"$m\" | jq -r '.config.digest // \"-\"' 2>/dev/null || echo -)\"",
        ]
    return "\n".join(lines) + "\n"


def parse_ids(out: str) -> dict:
    """"<ref> <id>" lines -> {ref: id}; a line without a real ID is left out."""
    got = {}
    for ln in (out or "").splitlines():
        p = ln.split()
        if len(p) == 2 and REF.fullmatch(p[0]) and ID.fullmatch(p[1]):
            got[p[0]] = p[1]
    return got


def plan(missing: list[str], hub: dict, peers: list[tuple[str, dict]]) -> tuple[list[tuple[str, str]], list[str]]:
    """-> ([(ref, server it comes from)], [refs Docker Hub gives]). A server is used for an image only when its ID is the hub's."""
    copies, pulls = [], []
    for ref in missing:
        want = hub.get(ref)
        src = next((name for name, have in peers if want and have.get(ref) == want), None)
        (copies.append((ref, src)) if src else pulls.append(ref))
    return copies, pulls


def export_cmd(ref: str) -> str:
    if not REF.fullmatch(ref):
        raise ValueError(f"not an image reference: {ref!r}")
    return f"ctr -n k8s.io images export --platform linux/amd64 - docker.io/{ref}"


IMPORT_CMD = "ctr -n k8s.io images import --platform linux/amd64 -"


def _last(b: bytes | str) -> str:
    s = b.decode(errors="replace") if isinstance(b, bytes) else (b or "")
    lines = [x for x in s.strip().splitlines() if x.strip()]
    return lines[-1][:200] if lines else "no output"


def copy(src: list[str], dst: list[str], timeout: int = COPY_TIMEOUT_S) -> str:
    """Run `src` (it writes an image archive to stdout) into `dst` (it reads it on stdin). -> "" when done, else why not."""
    p1 = subprocess.Popen(src, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
    p2 = subprocess.Popen(dst, stdin=p1.stdout, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
    p1.stdout.close()                      # p2 holds it now: p1 sees a broken pipe if p2 ends early
    try:
        out, _ = p2.communicate(timeout=timeout)
        err = p1.stderr.read()
        rc1 = p1.wait(timeout=30)
    except subprocess.TimeoutExpired:
        for p in (p1, p2):
            p.kill()
            p.wait()
        return f"timed out after {timeout} s"
    finally:
        p1.stderr.close()
    if rc1 != 0:
        return f"the export failed: {_last(err)}"
    if p2.returncode != 0:
        return f"the import failed: {_last(out)}"
    return ""
