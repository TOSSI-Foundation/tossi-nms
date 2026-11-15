"""Typed tool registry: one definition per tool, shared by the layer agents, the MCP server and the NMS.

Authority ceilings (TOSSI RAN proposal): 0 observe, 1 recommend (never executed by an agent), 2 act within
policy (reversible, bounded), 3 act with approval (a human approves each call).
"""

from __future__ import annotations

import asyncio
import re
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable

from .. import mplane, ran

OBSERVE, RECOMMEND, ACT, APPROVE = 0, 1, 2, 3
AUTHORITY = {0: "L0 observe", 1: "L1 recommend", 2: "L2 act within policy", 3: "L3 act with approval"}
CLASSES = {1: "public network information", 2: "operational data", 3: "subscriber data",
           4: "operator policy and configuration"}


class ToolError(Exception):
    pass


@dataclass
class Tool:
    name: str
    group: str  # observe | explain | simulate | configure
    description: str
    params: dict  # JSON schema properties
    required: list[str]
    handler: Callable[[dict], Awaitable[Any]]
    ceiling: int = OBSERVE
    owner: str | None = None  # agent that owns this knob; other agents are escalated to approval
    target: Callable[[dict], str] | None = None  # managed object, for locks and cooldowns
    inverse: Callable[[dict, dict | None], tuple[str, dict] | None] | None = None  # rollback call
    operator_only: bool = False  # only the operator (and the system principal) may call it
    ceiling_for: Callable[[dict], int] | None = None  # argument-dependent ceiling, e.g. shadow vs active
    any_of: tuple[str, ...] = ()  # at least one must be given, so a call cannot be a no-op
    check: Callable[[dict], str | None] | None = None  # why this call cannot work here, checked before it is queued
    data_class: int = 2  # ETSI GS ENI 059 5.8.3.5 sensitivity class of the data read or changed, see CLASSES
    caller: bool = False  # handler also receives the calling principal id

    def ceiling_of(self, args: dict) -> int:
        return self.ceiling_for(args) if self.ceiling_for else self.ceiling

    def schema(self, meta: bool) -> dict:
        props = dict(self.params)
        req = list(self.required)
        if meta and self.group == "configure":
            props.update(META)
            req += ["rationale", "expected_effect"]
        return {"type": "object", "properties": props, "required": req, "additionalProperties": False}


KPIS = ["cell_dl_mbps", "cell_ul_mbps", "cell_dl_bler", "cell_ul_bler", "cell_ues",
        "ue_dl_mbps", "ue_ul_mbps", "ue_dl_bler", "ue_ul_bler", "ue_cqi", "ue_snr_db",
        "slice_dl_mbps", "slice_ul_mbps", "slice_dl_bler"]

SCOPE = {"type": "object", "description": "what the KPI is measured on",
         "properties": {"endpoint": {"type": "string"}, "pci": {"type": "integer"}, "rnti": {"type": "integer"},
                        "sst": {"type": "integer"}, "sd": {"type": "integer"}},
         "required": ["endpoint"], "additionalProperties": False}

META = {
    "rationale": {"type": "string", "description": "why this change, citing the telemetry evidence"},
    "expected_effect": {"type": "object", "description": "what the Assurance agent checks after the change",
                        "properties": {"kpi": {"type": "string", "enum": KPIS},
                                       "direction": {"type": "string", "enum": ["up", "down"]},
                                       "within_s": {"type": "integer", "minimum": 5, "maximum": 3600},
                                       "scope": SCOPE},
                        "required": ["kpi", "direction", "within_s", "scope"], "additionalProperties": False},
    "confidence": {"type": "number", "minimum": 0, "maximum": 1},
}

S = {"type": "string"}
I = {"type": "integer"}
EP = {"type": "string", "description": "remote-control endpoint host:port, from list_cells"}
PLMN = {"type": "string", "description": "PLMN, e.g. 00101"}
NCI = {"type": "integer", "minimum": 0, "description": "NR cell identity (decimal)"}


def validate(schema: dict, args: Any, path="args") -> None:
    """Minimal JSON-schema check for the flat schemas used here. Raises ToolError."""
    t = schema.get("type")
    ok = {"string": str, "integer": int, "number": (int, float), "boolean": bool, "object": dict, "array": list}
    if t and not isinstance(args, ok[t]) or (t in ("integer", "number") and isinstance(args, bool)):
        raise ToolError(f"{path}: expected {t}")
    if "enum" in schema and args not in schema["enum"]:
        raise ToolError(f"{path}: must be one of {schema['enum']}")
    if t in ("integer", "number"):
        if "minimum" in schema and args < schema["minimum"]:
            raise ToolError(f"{path}: below minimum {schema['minimum']}")
        if "maximum" in schema and args > schema["maximum"]:
            raise ToolError(f"{path}: above maximum {schema['maximum']}")
    if t == "object":
        props = schema.get("properties", {})
        for r in schema.get("required", []):
            if r not in args:
                raise ToolError(f"{path}.{r}: required")
        for k, v in args.items():
            if k not in props:
                if schema.get("additionalProperties") is False:
                    raise ToolError(f"{path}.{k}: unknown field")
                continue
            validate(props[k], v, f"{path}.{k}")


# ---- KPIs, computed from the latest scheduler report -------------------------------------------------------

def _cell(scope):
    for c in ran.cells.snapshot():
        if c["endpoint"] == scope["endpoint"] and (scope.get("pci") is None or c["pci"] == scope["pci"]):
            return c
    return None


def _bler(ues, d):
    ok = sum(u.get(f"{d}_nof_ok") or 0 for u in ues)
    nok = sum(u.get(f"{d}_nof_nok") or 0 for u in ues)
    return nok / (ok + nok) if ok + nok else None


def kpi(name: str, scope: dict):
    """Current value of a KPI on its scope, or None when there is no data."""
    if name.startswith("slice_"):
        ues = [u for c in ran.cells.snapshot() if c["endpoint"] == scope["endpoint"] for u in c["ues"]
               if u.get("sst") == scope.get("sst") and (scope.get("sd") is None or u.get("sd") == scope["sd"])]
        if name == "slice_dl_bler":
            return _bler(ues, "dl")
        return sum(u.get(name[6:8] + "_brate") or 0 for u in ues) / 1e6
    c = _cell(scope)
    if c is None:
        return None
    if name.startswith("cell_"):
        return {"cell_dl_mbps": c["dl_bps"] / 1e6, "cell_ul_mbps": c["ul_bps"] / 1e6, "cell_ues": len(c["ues"]),
                "cell_dl_bler": _bler(c["ues"], "dl"), "cell_ul_bler": _bler(c["ues"], "ul")}[name]
    u = next((u for u in c["ues"] if u.get("rnti") == scope.get("rnti")), None)
    if u is None:
        return None
    return {"ue_dl_mbps": (u.get("dl_brate") or 0) / 1e6, "ue_ul_mbps": (u.get("ul_brate") or 0) / 1e6,
            "ue_dl_bler": u.get("dl_bler"), "ue_ul_bler": u.get("ul_bler"), "ue_cqi": u.get("cqi"),
            "ue_snr_db": u.get("pusch_snr_db")}[name]


# ---- handlers -----------------------------------------------------------------------------------------------

def _endpoint(a):
    ep = a.get("endpoint")
    if ep not in ran.links.up:
        raise ToolError(f"unknown endpoint {ep}; known: {sorted(ran.links.up)}")
    return ep


async def _send(ep, cmd, args):
    try:
        return await ran.command(ep, cmd, args)
    except Exception as e:
        raise ToolError(f"{ep}: {e or type(e).__name__}") from e


async def _cmd(ep, cmd, args):
    reply = await _send(ep, cmd, args)
    if "error" in reply:
        raise ToolError(f"{cmd}: {reply['error']}")
    return reply.get("result", {"ok": True})


UE_FIELDS = ("rnti", "pci", "sst", "sd", "cqi", "dl_ri", "ul_ri", "dl_mcs", "ul_mcs", "dl_brate", "ul_brate",
             "dl_bler", "ul_bler", "pusch_snr_db", "pusch_rsrp_db", "bsr", "dl_bs", "ta_ns", "ue")


async def t_list_cells(a):
    return [{"endpoint": c["endpoint"], "pci": c["pci"], "stale": c["stale"], "ues": len(c["ues"]),
             "dl_mbps": round(c["dl_bps"] / 1e6, 2), "ul_mbps": round(c["ul_bps"] / 1e6, 2),
             "cell_metrics": {k: v for k, v in c["metrics"].items() if not isinstance(v, list)}}
            for c in ran.cells.snapshot()]


async def t_list_ues(a):
    return [{"endpoint": c["endpoint"], **{k: u.get(k) for k in UE_FIELDS}}
            for c in ran.cells.snapshot() if a.get("pci") is None or c["pci"] == a["pci"] for u in c["ues"]]


async def t_layer_telemetry(a):
    return ran.telemetry.recent(a["layer"], a.get("endpoint"), a.get("since_s", 60), a.get("limit", 5))


async def t_get_kpi(a):
    return {"kpi": a["kpi"], "scope": a["scope"], "value": kpi(a["kpi"], a["scope"])}


async def t_alarms(a):
    return {"active": list(ran.alarms.active.values()), "recent": list(ran.alarms.history)[:20]}


async def t_slice_status(a):
    out: dict[tuple, dict] = {}
    for c in ran.cells.snapshot():
        if a.get("endpoint") and c["endpoint"] != a["endpoint"]:
            continue
        for u in c["ues"]:
            s = out.setdefault((c["endpoint"], u.get("sst"), u.get("sd")),
                               {"endpoint": c["endpoint"], "sst": u.get("sst"), "sd": u.get("sd"), "ues": 0,
                                "dl_mbps": 0.0, "ul_mbps": 0.0, "_ues": []})
            s["ues"] += 1
            s["dl_mbps"] += (u.get("dl_brate") or 0) / 1e6
            s["ul_mbps"] += (u.get("ul_brate") or 0) / 1e6
            s["_ues"].append(u)
    for s in out.values():
        s["dl_bler"] = _bler(s.pop("_ues"), "dl")
    return list(out.values())


async def t_processes(a):
    return [p.view() for p in ran.procs.items.values()]


def _nodes() -> list[dict]:
    out = []
    for n in __import__("json").loads(ran.kubectl("get", "nodes", "-o", "json"))["items"]:
        st, alloc = n["status"], n["status"].get("allocatable") or {}
        out.append({"name": n["metadata"]["name"], "ready": any(c["type"] == "Ready" and c["status"] == "True" for c in st.get("conditions") or []),
                    "addresses": [x["address"] for x in st.get("addresses") or []], "cpu": alloc.get("cpu"),
                    "memory": alloc.get("memory"), "gpus": alloc.get("nvidia.com/gpu", "0"),
                    "kernel": (st.get("nodeInfo") or {}).get("kernelVersion"),
                    "ran_pods": [p.id for p in ran.procs.items.values()]})
    return out


async def t_servers(a):
    try:
        return await asyncio.to_thread(_nodes)
    except RuntimeError as e:
        raise ToolError(str(e)) from e


async def t_cell_status(a):
    return await _cmd(_endpoint(a), "cell_status", {"cgi": {"plmn": a["plmn"], "nci": a["nci"]}})


async def t_list_actions(a):
    from .gateway import gateway
    return gateway.ledger.tail(a.get("limit", 20), a.get("object"))


async def t_explain_action(a):
    from .gateway import gateway
    return [r for r in gateway.ledger.tail(2000) if r.get("action_id") == a["id"]]


async def t_explain_ue(a):
    from .gateway import gateway
    rnti = a["rnti"]
    now = [{"endpoint": c["endpoint"], **{k: u.get(k) for k in UE_FIELDS}} for c in ran.cells.snapshot()
           for u in c["ues"] if u.get("rnti") == rnti and (a.get("pci") is None or c["pci"] == a["pci"])]
    series, events, du_index = [], [], {u.get("ue") for u in now}
    for rec in ran.telemetry.recent("mac", a.get("endpoint"), 120, 400):
        for c in rec["msg"].get("cells") or []:
            for u in c.get("ue_list") or []:
                if u.get("rnti") == rnti:
                    du_index.add(u.get("ue"))
                    series.append({"t": round(rec["t"]), **{k: u.get(k) for k in ("cqi", "dl_mcs", "ul_mcs", "dl_brate",
                                   "ul_brate", "dl_nof_nok", "ul_nof_nok", "pusch_snr_db")}})
            events += [e for e in c.get("event_list") or [] if e.get("rnti") == rnti]
    rlc = [r["msg"]["rlc_metrics"] for r in ran.telemetry.recent("rlc", a.get("endpoint"), 120, 400)
           if r["msg"].get("rlc_metrics", {}).get("ue_id") in du_index][-6:]
    meas = [m for r in ran.telemetry.recent("rrc", None, 300, 50)
            for m in r["msg"].get("cu-cp", {}).get("meas_reports") or [] if m.get("rnti") == rnti][-3:]
    tag = f"{rnti:#06x}"
    return {"now": now, "mac_series_120s": series[-30:], "scheduler_events": events[-10:], "rlc": rlc,
            "rrc_meas_reports": meas,
            "alarms": [x for x in ran.alarms.history if tag in x["source"]][:10],
            "actions": [r for r in gateway.ledger.tail(500) if f"/{rnti}" in str(r.get("object"))][-10:]}


async def t_search_logs(a):
    from .. import logs
    srcs = [s for s in logs.sources() if s["id"].endswith(":app log")] or logs.sources()
    src = a.get("source") or (srcs[0]["id"] if srcs else None)
    if not src:
        raise ToolError("no log file found")
    try:
        r = await asyncio.to_thread(logs.read_file, src, {a["layer"]} if a.get("layer") else None,
                                    set(a["levels"]) if a.get("levels") else None, a.get("rnti"), a.get("ue_index"),
                                    a.get("q", ""), a.get("lines", 40), 8)
    except (ValueError, OSError) as e:
        raise ToolError(str(e)) from e
    return {"source": src, "matched": r["matched"], "layers_in_window": r["layers"],
            "entries": [{**e, "text": e["text"][:400]} for e in r["entries"]]}


async def t_what_if(a):
    return {"available": False, "reason": "digital twin (rfsim/Sionna) not connected yet; validate with a small "
                                          "blast radius and rely on Assurance rollback"}


def _cgi(a):
    return {"cgi": {"plmn": a["plmn"], "nci": a["nci"]}}


def _cell_cmd(cmd):
    async def h(a):
        return await _cmd(_endpoint(a), cmd, _cgi(a))
    return h


async def t_slice_ratio(a):
    member = {"plmn": a["plmn"], "sst": a["sst"], **({"sd": a["sd"]} if a.get("sd") is not None else {})}
    return await _cmd(_endpoint(a), "rrm_policy_ratio_set", {"policies": {
        "resourceType": "PRB", "rRMPolicyMemberList": [member], "min_prb_policy_ratio": a["min_prb_ratio"],
        "max_prb_policy_ratio": a["max_prb_ratio"], "dedicated_ratio": a["dedicated_ratio"]}})


async def t_ssb_power(a):
    return await _cmd(_endpoint(a), "ssb_set", {"cells": [{"plmn": a["plmn"], "nci": a["nci"],
                                                           "ssb_block_power_dbm": a["ssb_block_power_dbm"]}]})


async def t_handover(a):
    return await _cmd(_endpoint(a), "trigger_handover", {k: a[k] for k in ("serving_pci", "rnti", "target_pci", "plmn", "tac")})


async def t_mobility_report(a):
    return await _cmd(_endpoint(a), "mobility_report_config_set", {k: v for k, v in a.items() if k != "endpoint"})


async def t_restart(a):
    p = ran.procs.items.get(a["proc_id"])
    if not p:
        raise ToolError(f"no pod {a['proc_id']}")
    return await _relaunch(p)


async def t_raw(a):
    return await _send(_endpoint(a), a["cmd"], a.get("args") or {})


async def t_tossi_knowledge(a):
    """What the TossiAN master knows (opt-in, beside a TossiAN): similar past incidents and the fix that worked, the
    skills that match, and TossiKB's cited briefing (3GPP, O-RAN, the RAN and core software)."""
    import json
    import urllib.request
    from . import master_lease
    base = master_lease.master_base()
    if not base:
        raise ToolError("not beside a TossiAN master")

    def ask():
        req = urllib.request.Request(f"{base}/api/v1/agents/knowledge/search",
                                     json.dumps({"q": a["question"], "k": a.get("k") or 3}).encode(),
                                     {"Content-Type": "application/json", "Authorization": f"Bearer {master_lease.TOKEN}"})
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read() or b"{}")
    try:
        return await asyncio.to_thread(ask)
    except Exception as e:  # noqa: BLE001
        raise ToolError(f"the TossiAN master did not answer: {type(e).__name__}")


# ---- registry -----------------------------------------------------------------------------------------------

TOOLS: dict[str, Tool] = {}


def running_proc(a: dict):
    return next((p for p in ran.procs.items.values() if p.endpoint == a.get("endpoint") and p.alive()), None)


def sdr_only(a: dict) -> str | None:
    """The RU controller of an Open Fronthaul radio has no timing control (ru_ofh_controller_impl.h)."""
    p = running_proc(a)
    return "not available on an Open Fronthaul radio" if p and p.peers.get("rus") else None


GNB_KEYS = {"p0_nominal_with_grant": (-120, -60), **{k: (0, 1000) for k in (
    "t1a_max_cp_dl", "t1a_min_cp_dl", "t1a_max_cp_ul", "t1a_min_cp_ul", "t1a_max_up", "t1a_min_up", "ta4_max", "ta4_min")}}
GAIN_STEP_MAX_DB = 6.0


def gnb_config_ok(a: dict) -> str | None:
    lo, hi = GNB_KEYS[a["key"]]
    if not lo <= a["value"] <= hi:
        return f"{a['key']} must stay within {lo}..{hi}"
    if a["key"].startswith("p0_") and a["value"] % 2:
        return "p0_nominal_with_grant takes even values only"
    p = running_proc(a)
    if not p:
        return f"no running process on {a.get('endpoint')}"
    return f"{a['key']} is already {a['value']}" if config_value(p, a["key"]) == a["value"] else None


def config_value(p, key: str) -> int:
    m = re.search(rf"(?m)^\s*{key}:\s*(-?\d+)", p.text)
    if not m:
        raise ToolError(f"{key} is not set in {p.config}")
    return int(m.group(1))


def write_config(p, key: str, value: int) -> str:
    """Change one value in the pod's ConfigMap, keeping the rest of the file and a dated backup of the old text."""
    new, n = re.subn(rf"(?m)^(\s*{key}:\s*)-?\d+", rf"\g<1>{value}", p.text)
    if not n:
        raise ToolError(f"{key} is not set in {p.config}")
    backup = ran.VAR / "config-backups" / f"{p.namespace}-{p.configmap}-{time.strftime('%Y%m%d-%H%M%S')}.yml"
    backup.parent.mkdir(parents=True, exist_ok=True)
    backup.write_text(p.text)
    try:
        p.set_config(new)
    except RuntimeError as e:
        raise ToolError(str(e)) from e
    return p.config


async def _relaunch(p):
    """A new pod for the same release: its controller starts it with the ConfigMap as it is now."""
    try:
        await asyncio.to_thread(p.restart)
    except RuntimeError as e:
        raise ToolError(str(e)) from e
    ran.procs.remove(p.id)
    return {"restarted": p.id, "config": p.config}


async def t_gnb_config(a):
    p = running_proc(a)
    if not p:
        raise ToolError(f"no running process on {a['endpoint']}")
    return {"proc": p.id, "config": p.config, "yaml": p.text[:12000]}


async def t_set_gnb_config(a):
    p = running_proc(a)
    if not p:
        raise ToolError(f"no running process on {a['endpoint']}")
    write_config(p, a["key"], a["value"])
    return await _relaunch(p)


def _gnb_config_inverse(a, prev):
    p = running_proc(a)
    return ("set_gnb_config", {"endpoint": a["endpoint"], "key": a["key"], "value": config_value(p, a["key"])}) if p else None


async def t_ru_state(a):
    try:
        return await asyncio.to_thread(mplane.state)
    except mplane.MplaneError as e:
        raise ToolError(str(e))


async def t_ru_gain(a):
    if not (running_proc(a) and running_proc(a).peers.get("rus")):
        return await _cmd(_endpoint(a), "ru_gain_set", {k: v for k, v in a.items() if k != "endpoint"})
    try:
        now = (await asyncio.to_thread(mplane.carriers))[a["direction"]]["gain_db"]
        if abs(a["gain_db"] - now) > GAIN_STEP_MAX_DB:
            raise ToolError(f"{a['direction']} gain is {now} dB: move it at most {GAIN_STEP_MAX_DB} dB at a time")
        return await asyncio.to_thread(mplane.set_gain, a["direction"], a["gain_db"])
    except mplane.MplaneError as e:
        raise ToolError(str(e))


def _ru_gain_inverse(a, prev):
    if prev:
        return ("set_ru_gain", prev)
    p = running_proc(a)
    if p and p.peers.get("rus"):
        return ("set_ru_gain", {**a, "gain_db": mplane.carriers()[a["direction"]]["gain_db"]})
    return None


def tool(**kw):
    kw.setdefault("data_class", 4 if kw["group"] == "configure" else 2)
    t = Tool(**kw)
    TOOLS[t.name] = t
    return t


# beside a TossiAN only: what its agents learned and what TossiKB knows, one read for every agent here
from .master_lease import master_base as _master_base  # noqa: E402
if _master_base():
    tool(name="search_tossi_knowledge", group="observe",
         description="Ask TOSSI's knowledge: similar past incidents with the fix that worked, matching runbooks and "
                     "specs, and TossiKB's cited briefing (3GPP, O-RAN, the RAN and core software). Read it before "
                     "proposing a change for a problem you have not seen before.",
         params={"question": {"type": "string", "description": "the problem in plain words, with the numbers"},
                 "k": {"type": "integer", "minimum": 1, "maximum": 6}},
         required=["question"], handler=t_tossi_knowledge)
tool(name="list_cells", group="observe", description="Cells with UE count, DL/UL throughput and scheduler cell metrics.",
     params={}, required=[], handler=t_list_cells)
tool(name="list_ues", group="observe", description="Per-UE scheduler metrics (CQI, MCS, BLER, SNR, throughput, slice).",
     params={"pci": I}, required=[], handler=t_list_ues)
tool(name="get_layer_telemetry", group="observe",
     description="Recent raw metrics messages of one protocol layer (phy, mac, rlc, pdcp, rrc, ru, app).",
     params={"layer": {"type": "string", "enum": ["phy", "mac", "rlc", "pdcp", "rrc", "ru", "app"]}, "endpoint": EP,
             "since_s": {"type": "integer", "minimum": 1, "maximum": 3600},
             "limit": {"type": "integer", "minimum": 1, "maximum": 50}},
     required=["layer"], handler=t_layer_telemetry)
tool(name="get_kpi", group="observe", description="Current value of one KPI on a cell, UE or slice.",
     params={"kpi": {"type": "string", "enum": KPIS}, "scope": SCOPE}, required=["kpi", "scope"], handler=t_get_kpi)
tool(name="get_alarms", group="observe", description="Active alarms and the 20 most recent alarms and events.",
     params={}, required=[], handler=t_alarms)
tool(name="get_slice_status", group="observe", description="Per-slice (SST/SD) UE count, throughput and DL BLER.",
     params={"endpoint": EP}, required=[], handler=t_slice_status)
tool(name="list_processes", group="observe", description="The deployed gNB/CU/DU pods: config, state, remote-control endpoint.",
     params={}, required=[], handler=t_processes)
tool(name="list_servers", group="observe",
     description="Compute hosts running the RAN (ETSI GS ENI 059 agent-to-computing interface): CPU, load, memory, "
                 "GPUs and the RAN processes on each, from the last probe.",
     params={}, required=[], handler=t_servers)
tool(name="get_cell_status", group="observe", description="Admin/operational state and barring of a cell (CU-CP).",
     params={"endpoint": EP, "plmn": PLMN, "nci": NCI}, required=["endpoint", "plmn", "nci"], handler=t_cell_status)
tool(name="list_actions", group="observe", description="Recent ledger records (actions, decisions, assurance results).",
     params={"limit": {"type": "integer", "minimum": 1, "maximum": 200}, "object": S}, required=[], handler=t_list_actions)
tool(name="explain_ue", group="explain",
     description="Cross-layer view of one UE: scheduler now and last 120 s, scheduler events, RLC, RRC measurement "
                 "reports, alarms and actions that touched it.",
     params={"rnti": I, "pci": I, "endpoint": EP}, required=["rnti"], handler=t_explain_ue)
tool(name="explain_action", group="explain", description="Every ledger record of one action: request, decision, "
     "execution, assurance verdict and rollback.", params={"id": S}, required=["id"], handler=t_explain_action)
tool(name="search_logs", group="explain",
     description="Search the newest 8 MB of a gNB/CU/DU pod's application log: filter by layer tag (e.g. MAC, SCHED, RLC, "
                 "PDCP, RRC, NGAP, F1AP, PHY, OFH, FAPI), level (E/W/I/D), UE (rnti or DU ue_index) and text.",
     params={"layer": S, "levels": {"type": "array", "items": {"type": "string", "enum": ["E", "W", "I", "D"]}},
             "rnti": {"type": "integer", "minimum": 0, "maximum": 65535},
             "ue_index": {"type": "integer", "minimum": 0, "maximum": 8191}, "q": S,
             "lines": {"type": "integer", "minimum": 1, "maximum": 80}, "source": S},
     required=[], handler=t_search_logs)
tool(name="what_if", group="simulate", description="Predict the effect of a configure call on the digital twin.",
     params={"tool": S, "args": {"type": "object"}}, required=["tool", "args"], handler=t_what_if)

CELL = {"endpoint": EP, "plmn": PLMN, "nci": NCI}
CELL_REQ = ["endpoint", "plmn", "nci"]


def _cell_key(a):
    return f"cell:{a['endpoint']}/{a['nci']}"


def _swap(other):
    return lambda a, prev: (other, {k: a[k] for k in CELL_REQ})


tool(name="bar_cell", group="configure", description="Bar a cell (MIB cellBarred): new UEs stop camping on it.",
     params=CELL, required=CELL_REQ, handler=_cell_cmd("cell_bar"), ceiling=APPROVE, owner="rrc",
     target=_cell_key, inverse=_swap("unbar_cell"))
tool(name="unbar_cell", group="configure", description="Unbar a cell.", params=CELL, required=CELL_REQ,
     handler=_cell_cmd("cell_unbar"), ceiling=ACT, owner="rrc", target=_cell_key, inverse=_swap("bar_cell"))
tool(name="lock_cell", group="configure", description="Lock (deactivate) a cell; attached UEs are released.",
     params=CELL, required=CELL_REQ, handler=_cell_cmd("cell_lock"), ceiling=APPROVE, owner="rrc",
     target=_cell_key, inverse=_swap("unlock_cell"))
tool(name="unlock_cell", group="configure", description="Unlock (activate) a cell.", params=CELL, required=CELL_REQ,
     handler=_cell_cmd("cell_unlock"), ceiling=ACT, owner="rrc", target=_cell_key, inverse=_swap("lock_cell"))

RATIO = {"type": "integer", "minimum": 0, "maximum": 100}
SLICE_DEFAULT = {"min_prb_ratio": 0, "max_prb_ratio": 100, "dedicated_ratio": 0}
tool(name="set_slice_ratio", group="configure",
     description="Set the PRB policy (min / max / dedicated %) of one slice on a DU (TS 28.541 RRMPolicyRatio).",
     params={"endpoint": EP, "plmn": PLMN, "sst": {"type": "integer", "minimum": 0, "maximum": 255},
             "sd": {"type": "integer", "minimum": 0, "maximum": 16777215},
             "min_prb_ratio": RATIO, "max_prb_ratio": RATIO, "dedicated_ratio": RATIO},
     required=["endpoint", "plmn", "sst", "min_prb_ratio", "max_prb_ratio", "dedicated_ratio"],
     handler=t_slice_ratio, ceiling=ACT, owner="slice",
     target=lambda a: f"slice:{a['endpoint']}/{a['plmn']}/{a['sst']}/{a.get('sd')}",
     inverse=lambda a, prev: ("set_slice_ratio", {**{k: a[k] for k in ("endpoint", "plmn", "sst") },
                                                  **({"sd": a["sd"]} if a.get("sd") is not None else {}),
                                                  **{k: (prev or SLICE_DEFAULT)[k] for k in SLICE_DEFAULT}}))
tool(name="set_ssb_power", group="configure", description="Set the SSB block power (dBm) of a cell.",
     params={**CELL, "ssb_block_power_dbm": {"type": "integer", "minimum": -60, "maximum": 50}},
     required=CELL_REQ + ["ssb_block_power_dbm"], handler=t_ssb_power, ceiling=APPROVE, owner="phy",
     target=_cell_key, inverse=lambda a, prev: ("set_ssb_power", prev) if prev else None)
tool(name="handover_ue", group="configure", description="Hand a UE over to a target cell (CU-CP).",
     params={"endpoint": EP, "serving_pci": I, "rnti": I, "target_pci": {"type": "integer", "minimum": 0, "maximum": 1007},
             "plmn": PLMN, "tac": {"type": "integer", "minimum": 1, "maximum": 16777215}},
     required=["endpoint", "serving_pci", "rnti", "target_pci", "plmn", "tac"], handler=t_handover,
     ceiling=APPROVE, owner="rrc", target=lambda a: f"ue:{a['endpoint']}/{a['serving_pci']}/{a['rnti']}")
tool(name="set_mobility_report_config", group="configure",
     description="Add or update a measurement report configuration (A3 offset, hysteresis, time to trigger).",
     params={"endpoint": EP, "report_cfg_id": {"type": "integer", "minimum": 1, "maximum": 64},
             "report_type": {"type": "string", "enum": ["periodical", "event_triggered", "cond_trigger"]},
             "report_interval_ms": {"type": "integer", "enum": [120, 240, 480, 640, 1024, 2048, 5120, 10240, 20480,
                                                                 40960, 60000, 360000, 720000, 1800000],
                                    "description": "mandatory unless report_type is cond_trigger"},
             "event_triggered_report_type": {"type": "string", "enum": ["a1", "a2", "a3", "a4", "a5", "a6"]},
             "meas_trigger_quantity": {"type": "string", "enum": ["rsrp", "rsrq", "sinr"]},
             "meas_trigger_quantity_offset_db": {"type": "integer", "minimum": -30, "maximum": 30},
             "hysteresis_db": {"type": "integer", "minimum": 0, "maximum": 15},
             "time_to_trigger_ms": {"type": "integer", "enum": [0, 40, 64, 80, 100, 128, 160, 256, 320, 480, 512,
                                                                 640, 1024, 1280, 2560, 5120]}},
     required=["endpoint", "report_cfg_id", "report_type"], handler=t_mobility_report, ceiling=APPROVE, owner="rrc",
     target=lambda a: f"mob:{a['endpoint']}/{a['report_cfg_id']}",
     inverse=lambda a, prev: ("set_mobility_report_config", prev) if prev else None)
tool(name="restart_process", group="configure", description="Restart a gNB/CU/DU pod (its controller starts a new one).",
     params={"proc_id": S}, required=["proc_id"], handler=t_restart, ceiling=APPROVE, owner="healer",
     target=lambda a: f"proc:{a['proc_id']}")
tool(name="set_ue_sched", group="configure",
     description="Set one UE's per-grant PRB floor/cap (% of the carrier) and max HARQ retransmissions. The UE is "
                 "'ue' from list_ues (DU UE index) and must use the given slice.",
     params={"endpoint": EP, "ue_index": {"type": "integer", "minimum": 0, "maximum": 8191}, "plmn": PLMN,
             "sst": {"type": "integer", "minimum": 0, "maximum": 255},
             "sd": {"type": "integer", "minimum": 0, "maximum": 16777215},
             "min_prb_policy_ratio": RATIO, "max_prb_policy_ratio": RATIO,
             "max_harq_retx": {"type": "integer", "minimum": 0, "maximum": 4}},
     required=["endpoint", "ue_index", "plmn", "sst"],
     any_of=("min_prb_policy_ratio", "max_prb_policy_ratio", "max_harq_retx"),
     handler=lambda a: _cmd(_endpoint(a), "ue_sched_config_set", {k: v for k, v in a.items() if k != "endpoint"}),
     ceiling=ACT, owner="mac", target=lambda a: f"ue:{a['endpoint']}/{a['ue_index']}",
     inverse=lambda a, prev: ("set_ue_sched", prev or {k: a[k] for k in ("endpoint", "ue_index", "plmn", "sst")}
                              | ({"sd": a["sd"]} if a.get("sd") is not None else {})
                              | {"min_prb_policy_ratio": 0, "max_prb_policy_ratio": 100}))
tool(name="release_ue", group="configure", description="Release a UE to RRC_IDLE, optionally redirecting it to an NR "
     "carrier (CU-CP).",
     params={"endpoint": EP, "serving_pci": {"type": "integer", "minimum": 0, "maximum": 1007},
             "rnti": {"type": "integer", "minimum": 0, "maximum": 65535},
             "target_arfcn": {"type": "integer", "minimum": 0, "maximum": 3279165},
             "ssb_scs": {"type": "integer", "enum": [15, 30, 60, 120, 240]}},
     required=["endpoint", "serving_pci", "rnti"],
     handler=lambda a: _cmd(_endpoint(a), "ue_release", {k: v for k, v in a.items() if k != "endpoint"}),
     ceiling=APPROVE, owner="rrc", target=lambda a: f"ue:{a['endpoint']}/{a['serving_pci']}/{a['rnti']}")
tool(name="get_ru_state", group="observe",
     description="Ask the O-RU over M-plane: carrier TX gain and RX gain-correction, and the share of fronthaul packets "
                 "arriving early or late at the radio, per plane. Takes up to 75 s the first time.",
     params={}, required=[], handler=t_ru_state)
tool(name="get_gnb_config", group="observe", description="The YAML config the running gNB was started with.",
     params={"endpoint": EP}, required=["endpoint"], handler=t_gnb_config, data_class=4)
tool(name="set_gnb_config", group="configure",
     description="Change one gNB start-up setting. This call is the whole job: once approved, the pod's ConfigMap is "
                 "edited and the gNB pod restarted, so every UE drops and reattaches. For settings no live command can "
                 "reach: UE uplink power target or fronthaul windows. RNTIs change on restart, so scope expected_effect to "
                 "the cell (cell_ul_bler, cell_dl_bler) and give within_s of at least 120.",
     params={"endpoint": EP, "key": {"type": "string", "enum": sorted(GNB_KEYS)}, "value": {"type": "integer"}},
     required=["endpoint", "key", "value"], handler=t_set_gnb_config, ceiling=APPROVE, owner="ru", check=gnb_config_ok,
     target=lambda a: f"gnbcfg:{a['endpoint']}/{a['key']}", inverse=_gnb_config_inverse)
tool(name="set_ru_gain", group="configure",
     description="Set the TX or RX gain (dB) of the RU. On an Open Fronthaul radio this is the carrier's TX gain or RX "
                 "gain-correction over M-plane (absolute value, at most 6 dB from the current one; port is ignored).",
     params={"endpoint": EP, "direction": {"type": "string", "enum": ["tx", "rx"]},
             "port": {"type": "integer", "minimum": 0, "maximum": 63},
             "gain_db": {"type": "number", "minimum": -100, "maximum": 100}},
     required=["endpoint", "direction", "port", "gain_db"],
     handler=t_ru_gain, ceiling=APPROVE, owner="phy", target=lambda a: f"rugain:{a['endpoint']}/{a['direction']}/{a['port']}",
     inverse=_ru_gain_inverse)
tool(name="set_ru_time_offset", group="configure", description="Set the RU transmit time offset (us) of one sector.",
     params={"endpoint": EP, "sector": {"type": "integer", "minimum": 0, "maximum": 63},
             "offset_us": {"type": "number", "minimum": -1000, "maximum": 1000}},
     required=["endpoint", "sector", "offset_us"],
     handler=lambda a: _cmd(_endpoint(a), "ru_tx_time_offset_set", {k: v for k, v in a.items() if k != "endpoint"}),
     ceiling=APPROVE, owner="ru", check=sdr_only, target=lambda a: f"rutime:{a['endpoint']}/{a['sector']}",
     inverse=lambda a, prev: ("set_ru_time_offset", prev) if prev else None)

MCS = {"type": "integer", "minimum": 0, "maximum": 31}
BACKOFF = {"type": "integer", "minimum": 0, "maximum": 15}
tool(name="set_la_policy", group="configure",
     description="Install the in-DU link-adaptation policy of a cell (T1 hook, applied per UE per slot): clamp the "
                 "OLLA/ML MCS to [min, max] after subtracting a backoff. 'shadow' only counts the decisions it would "
                 "change (cell_metrics.la_policy.shadow_diffs); 'active' applies it and disarms itself when the "
                 "cell BLER over 200 transport blocks exceeds red_line_bler. Shadow first, then active.",
     params={"endpoint": EP, "pci": {"type": "integer", "minimum": 0, "maximum": 1007},
             "mode": {"type": "string", "enum": ["off", "shadow", "active"]},
             "dl_mcs_min": MCS, "dl_mcs_max": MCS, "ul_mcs_min": MCS, "ul_mcs_max": MCS,
             "dl_mcs_backoff": BACKOFF, "ul_mcs_backoff": BACKOFF,
             "red_line_bler": {"type": "number", "minimum": 0.01, "maximum": 1}},
     required=["endpoint", "pci", "mode"],
     handler=lambda a: _cmd(_endpoint(a), "agent_policy_set", {"layer": "la", **{k: v for k, v in a.items() if k != "endpoint"}}),
     ceiling=APPROVE, ceiling_for=lambda a: APPROVE if a.get("mode") == "active" else ACT, owner="mac",
     target=lambda a: f"la:{a['endpoint']}/{a['pci']}",
     inverse=lambda a, prev: ("set_la_policy", prev or {"endpoint": a["endpoint"], "pci": a["pci"], "mode": "off"}))
tool(name="reset_la_policies", group="configure", description="Turn every in-DU link-adaptation policy off.",
     params={"endpoint": EP}, required=["endpoint"],
     handler=lambda a: _cmd(_endpoint(a), "agent_policy_set", {"layer": "la", "reset": True}),
     ceiling=APPROVE, operator_only=True, target=lambda a: f"la:{a['endpoint']}")
tool(name="raw_command", group="configure", description="Operator console: any remote-control command.",
     params={"endpoint": EP, "cmd": S, "args": {"type": "object"}}, required=["endpoint", "cmd"], handler=t_raw,
     ceiling=APPROVE, operator_only=True, target=lambda a: f"raw:{a['endpoint']}")

# Exceptions to the default classes (observe 2, configure 4). Per-UE measurements and raw logs can carry
# subscriber identities; the ledger is log data, which ENI 059 5.8.6 puts in class 4.
for _name, _cls in {"list_cells": 1, "get_cell_status": 1, "explain_ue": 3, "search_logs": 3, "list_actions": 4,
                    "explain_action": 4, "set_ue_sched": 3, "handover_ue": 3, "release_ue": 3}.items():
    TOOLS[_name].data_class = _cls
