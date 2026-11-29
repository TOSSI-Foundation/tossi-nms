# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""
xapp_onboard.py — any xApp from its descriptor (operator 2026-11-29, the xApp deploy guide): check the descriptor
(config-file.json + schema.json), and build its Helm chart from the standard O-RAN SC xApp template (xapp_std/, from
ric-plt-appmgr m-release, Apache-2.0). The chart is built the way the O-RAN SC onboarder (xApp_builder.py) builds it,
so `helm install <name> <chart> -n ricxapp` gives what `dms_cli onboard` + `dms_cli install` give — without a chart
server and without downloading the onboarder at install time.
"""
from __future__ import annotations

import copy
import json
import re
import shutil
from pathlib import Path

import yaml

TEMPLATE = Path(__file__).parent / "xapp_std"
NAME = re.compile(r"^[a-z0-9]([-a-z0-9]{0,40}[a-z0-9])?$")
VERSION = re.compile(r"^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$")
TAG = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$")
DEFAULT_SCHEMA = {"type": "object"}


def check_descriptor(cfg, schema=None, registry: str = "docker.io/adityagairola23") -> list[str]:
    """Why this descriptor cannot be installed, one plain sentence each; [] when it can. `registry`: the only image
    registry (and account) xApps may come from (TOSSI: images only from our Docker Hub; a setting for other sites)."""
    bad: list[str] = []
    if not isinstance(cfg, dict):
        return ["The descriptor (config-file.json) must be a JSON object."]
    if schema is not None and not isinstance(schema, dict):
        bad.append("schema.json must be a JSON object (a JSON schema for 'controls'; {\"type\": \"object\"} is enough).")
    name = cfg.get("xapp_name") or cfg.get("name")
    if not isinstance(name, str) or not NAME.match(name):
        bad.append("xapp_name is needed: lowercase letters, digits and '-', 1-42 characters (it names the pod and services).")
    if not isinstance(cfg.get("version"), str) or not VERSION.match(cfg["version"]):
        bad.append("version is needed, as a semantic version such as 1.0.0.")
    cs = cfg.get("containers")
    if not isinstance(cs, list) or not cs or not all(isinstance(c, dict) for c in cs):
        bad.append("containers is needed: at least one container with a name and an image.")
        cs = []
    names = set()
    for c in cs:
        im = c.get("image") if isinstance(c.get("image"), dict) else {}
        reg, nm, tag = str(im.get("registry") or ""), str(im.get("name") or ""), str(im.get("tag") or "")
        if not isinstance(c.get("name"), str) or not NAME.match(c["name"]):
            bad.append("Every container needs a name (lowercase letters, digits and '-').")
        else:
            names.add(c["name"])
        if not reg or not nm or not TAG.match(tag):
            bad.append(f"Container {c.get('name', '?')}: image needs registry, name and tag.")
            continue
        if reg == "localhost" or ("." not in reg and ":" not in reg):
            bad.append(f"Container {c.get('name', '?')}: the image registry must be a host name with a dot or an IP (not '{reg}').")
        if registry and not f"{reg}/{nm}".startswith(registry.rstrip("/") + "/"):
            bad.append(f"Container {c.get('name', '?')}: the image must come from {registry} (found {reg}/{nm}:{tag}).")
    msg = cfg.get("messaging") if isinstance(cfg.get("messaging"), dict) else {}
    ports = msg.get("ports") if isinstance(msg.get("ports"), list) else []
    if not ports:
        bad.append("messaging.ports is needed (rmrdata 4560, rmrroute 4561 and the xApp's http port).")
    if ports and not any("rmr" in str(p.get("name", "")) for p in ports if isinstance(p, dict)):
        bad.append("messaging.ports needs the RMR ports (rmrdata and rmrroute): the RIC reaches the xApp through them.")
    for p in ports:
        if not isinstance(p, dict) or p.get("container") not in names:
            bad.append(f"messaging.ports: port {p.get('name', '?') if isinstance(p, dict) else p} must name one of the containers.")
        elif not isinstance(p.get("port"), int) or not 1 <= p["port"] <= 65535:
            bad.append(f"messaging.ports: port {p.get('name', '?')} needs a port number.")
    env = cfg.get("appenv", {})
    if not isinstance(env, dict) or not all(isinstance(v, str) for v in env.values()):
        bad.append("appenv must be an object of strings (it becomes the xApp's environment).")
    return bad


def name_and_version(cfg: dict) -> tuple[str, str]:
    return str(cfg.get("xapp_name") or cfg.get("name")), str(cfg["version"])


def _indent(text: str, n: int) -> str:
    return "".join(" " * n + line for line in text.splitlines(True))


def _templated(node: dict, path: list[str]) -> dict:
    """The descriptor with every leaf replaced by the Helm expression that reads it from the chart's values (as the
    onboarder does), so an override file can change any value at install time."""
    out = {}
    for k, v in node.items():
        if isinstance(v, dict):
            out[k] = _templated(v, path + [k])
        else:
            ref = " ".join(f'"{p}"' for p in path + [k])
            out[k] = "{{ index .Values " + ref + " | toJson }}"
    return out


def build_chart(cfg: dict, schema: dict | None, workdir: Path) -> Path:
    """Build the xApp's chart in workdir/<name>/ and return its folder. Raises ValueError when the descriptor is bad."""
    bad = check_descriptor(cfg, schema, registry="")
    if bad:
        raise ValueError(" ".join(bad))
    schema = schema if isinstance(schema, dict) else DEFAULT_SCHEMA
    name, version = name_and_version(cfg)
    chart = Path(workdir) / name
    if chart.exists():
        shutil.rmtree(chart)
    shutil.copytree(TEMPLATE, chart)
    (chart / "descriptors").mkdir()
    (chart / "config").mkdir()
    (chart / "descriptors" / "schema.json").write_text(json.dumps(schema))
    (chart / "config" / "config-file.json").write_text(json.dumps(cfg))
    # the ConfigMap the xApp reads at /opt/ric/config: its descriptor (each value from the chart's values) and schema
    text = json.dumps(_templated(copy.deepcopy(cfg), []), indent=4)
    text = re.sub(r'"\{\{', "{{", text)
    text = re.sub(r'\}\}"', "}}", text).replace("\\", "")
    with open(chart / "templates" / "appconfig.yaml", "a") as f:
        f.write("  config-file.json: |\n" + _indent(text, 4) + "\n  schema.json: |\n" + _indent(json.dumps(schema, indent=4), 4))
    with open(chart / "values.yaml", "a") as f:
        yaml.safe_dump(cfg, f, default_flow_style=False)
    with open(chart / "templates" / "deployment.yaml", "a") as f:
        for probe in ("readinessProbe", "livenessProbe"):
            if cfg.get(probe):
                f.write(f"          {probe}:\n" + _indent(yaml.safe_dump(cfg[probe], width=1000), 12))
    meta = yaml.safe_load((chart / "Chart.yaml").read_text())
    meta.update(name=name, version=version)
    (chart / "Chart.yaml").write_text(yaml.safe_dump(meta, default_flow_style=False))
    return chart
