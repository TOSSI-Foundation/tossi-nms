"""One definition per agent: telemetry detectors (cheap, deterministic), tool allowlist and layer knowledge.

Detectors only decide *whether* to wake the LLM; they never act. Field names follow the JSON generators in
apps/helpers/metrics/json_generators/.
"""

from __future__ import annotations

from .. import ran
from .core import AgentSpec
from .tools import TOOLS

# beside a TossiAN, every agent may also read what TOSSI knows (tools.search_tossi_knowledge, registered only then)
TOSSI_KNOWLEDGE = ["search_tossi_knowledge"] if "search_tossi_knowledge" in TOOLS else []
OBSERVE = TOSSI_KNOWLEDGE + ["list_cells", "list_ues", "get_layer_telemetry", "get_kpi", "get_alarms", "list_actions", "explain_ue", "search_logs",
           "explain_action", "what_if"]

BLER_HIGH = 0.10
CQI_LOW = 5
PHY_SINR_LOW_DB = 5.0
LDPC_DEC_LAT_HIGH_US = 300.0
PDCP_LAT_HIGH_US = 5000.0
A3_MARGIN_DB = 3.0


def find(d, key):
    """Every value stored under `key` anywhere inside a JSON object."""
    out = []
    if isinstance(d, dict):
        for k, v in d.items():
            if k == key:
                out.append(v)
            out += find(v, key)
    elif isinstance(d, list):
        for v in d:
            out += find(v, key)
    return out


def nums(d, key):
    return [v for v in find(d, key) if isinstance(v, (int, float)) and not isinstance(v, bool)]


def last(layer, since_s=30):
    recs = ran.telemetry.recent(layer, None, since_s, 200)
    return recs


# ---- detectors ----------------------------------------------------------------------------------------------

def detect_phy(ctx):
    out = []
    for r in last("phy")[-3:]:
        ul = r["msg"].get("du_low", {}).get("ul", {})
        for b in nums(ul, "bler"):
            if b > BLER_HIGH:
                out.append(f"PHY UL decoding BLER {b:.2f} on {r['endpoint']}")
        for s in nums(ul, "sinr_db"):
            if s < PHY_SINR_LOW_DB:
                out.append(f"PHY UL SINR {s:.1f} dB on {r['endpoint']}")
        dec = ul.get("ldpc_decoder", {})
        for lat in nums(dec, "average_latency_us"):
            if lat > LDPC_DEC_LAT_HIGH_US:
                out.append(f"LDPC decoder latency {lat:.0f} us on {r['endpoint']}")
    return sorted(set(out))


def detect_mac(ctx):
    out = []
    for c in ran.cells.snapshot():
        if c["stale"]:
            continue
        m = c["metrics"]
        for k in ("late_dl_harqs", "late_ul_harqs", "error_indication_count", "nof_failed_uci_allocs"):
            if (m.get(k) or 0) > 0:
                out.append(f"PCI {c['pci']} {k}={m[k]}")
        for u in c["ues"]:
            tag = f"PCI {c['pci']} RNTI {u.get('rnti'):#06x}" if isinstance(u.get("rnti"), int) else f"PCI {c['pci']}"
            for d in ("dl", "ul"):
                if (u.get(f"{d}_bler") or 0) > BLER_HIGH:
                    out.append(f"{tag} high {d.upper()} BLER")
            if isinstance(u.get("cqi"), (int, float)) and 0 < u["cqi"] < CQI_LOW:
                out.append(f"{tag} low CQI")
    return out


def detect_rlc(ctx):
    out = set()
    for r in last("rlc"):
        m = r["msg"].get("rlc_metrics", {})
        tx, rx = m.get("tx", {}), m.get("rx", {})
        drops = sum(nums(tx, "num_dropped_sdus")) + sum(nums(tx, "num_discarded_sdus"))
        lost = sum(nums(rx, "num_lost_pdus"))
        if drops or lost:
            out.add(f"RLC ue_id {m.get('ue_id')} DRB {m.get('drb_id')}: dropped/discarded SDUs {drops}, lost PDUs {lost}")
    return sorted(out)


def detect_pdcp(ctx):
    out = []
    for r in last("pdcp")[-2:]:
        pdcp = r["msg"].get("cu-up", {}).get("pdcp", {})
        for d in ("dl", "ul"):
            for lat in nums(pdcp.get(d, {}), "average_latency_us"):
                if lat > PDCP_LAT_HIGH_US:
                    out.append(f"PDCP {d.upper()} latency {lat:.0f} us on {r['endpoint']}")
    return sorted(set(out))


def detect_rrc(ctx):
    out = []
    recs = last("rrc", 60)
    if not recs:
        return out
    cucp = recs[-1]["msg"].get("cu-cp", {})
    rrcs = cucp.get("rrcs", {})
    for key, label in (("attempted_rrc_connection_reestablishments", "RRC reestablishments"),):
        total = sum(nums(rrcs, key))
        prev = ctx.get(key)
        ctx[key] = total
        if prev is not None and total > prev:
            out.append(f"{label} +{total - prev}")
    req, ok = sum(nums(rrcs, "nof_handover_executions_requested")), sum(nums(rrcs, "nof_successful_handover_executions"))
    prev_fail = ctx.get("ho_fail", 0)
    ctx["ho_fail"] = req - ok
    if req - ok > prev_fail:
        out.append(f"handover execution failures {req - ok} (was {prev_fail})")
    for m in cucp.get("meas_reports") or []:
        serv = [c.get("ssb_rsrp_dbm") for c in m.get("serving") or [] if c.get("ssb_rsrp_dbm") is not None]
        best = [(c.get("ssb_rsrp_dbm"), c.get("pci")) for c in m.get("best_neigh") or [] if c.get("ssb_rsrp_dbm") is not None]
        if serv and best and max(best)[0] > max(serv) + A3_MARGIN_DB:
            out.append(f"RNTI {m.get('rnti')} on PCI {m.get('serving_pci')}: neighbour PCI {max(best)[1]} "
                       f"{max(best)[0] - max(serv):.1f} dB stronger")
    return out


def detect_slice(ctx):
    out = []
    groups: dict = {}
    for c in ran.cells.snapshot():
        for u in c["ues"]:
            if u.get("sst") is not None:
                groups.setdefault((c["endpoint"], u.get("sst"), u.get("sd")), []).append(u)
    for (ep, sst, sd), ues in groups.items():
        ok = sum(u.get("dl_nof_ok") or 0 for u in ues)
        nok = sum(u.get("dl_nof_nok") or 0 for u in ues)
        if ok + nok >= 50 and nok / (ok + nok) > BLER_HIGH:
            out.append(f"slice SST {sst} SD {sd} on {ep}: DL BLER {nok / (ok + nok):.2f}")
    if len(groups) > 1 and not ctx.get("multi"):
        out.append(f"{len(groups)} slices active")
    ctx["multi"] = len(groups) > 1
    return out


def detect_ru(ctx):
    out = []
    for r in last("ru")[-2:]:
        for cell in r["msg"].get("ru", {}).get("ofh", {}).get("cells") or []:
            pkts = cell.get("ul", {}).get("received_packets", {})
            for k in ("late", "early"):
                if (pkts.get(k) or 0) > 0:
                    out.append(f"RU PCI {cell.get('pci')}: {pkts[k]} {k} UL packets")
            late_dl = sum(nums(cell.get("dl", {}), "late_dl_slots"))
            if late_dl:
                out.append(f"RU PCI {cell.get('pci')}: {late_dl} late DL slots")
    return sorted(set(out))


def detect_healer(ctx):
    return [f"{a['source']}: {a['text']}" for k, a in ran.alarms.active.items() if k.startswith(("proc/", "link/"))]


def detect_all(ctx):
    """Every specialist's detector feeds the supervisor; they run no LLM, so watching all of them is free."""
    out = []
    for s in SPECS:
        if s.name != "supervisor":
            out += s.detect(ctx.setdefault(s.name, {}))
    return out


# ---- agents -------------------------------------------------------------------------------------------------

SPECS = [
    AgentSpec(
        name="phy", title="PHY agent", layer="phy",
        description="You watch the upper PHY (DU-low): PUSCH decoding BLER, SINR, EVM, LDPC encoder/decoder "
                    "latency and CPU, and the SSB power of each cell.",
        tools=OBSERVE + ["get_cell_status", "set_ssb_power", "set_ru_gain", "get_ru_state", "get_gnb_config", "set_gnb_config"], detect=detect_phy,
        knowledge="- PHY telemetry is process-wide (summed over cells), layer 'phy'.\n"
                  "- High UL BLER with good SINR points to decoder/compute (LDPC latency, CPU, HW accelerator) "
                  "rather than radio; low SINR across all UEs points to RF (gain, interference, RU).\n"
                  "- LDPC decoder latency approaching the slot budget (500 us at 30 kHz) causes late HARQs in MAC.\n"
                  "- SSB power changes coverage and every UE's RSRP; small steps (<=3 dB) only.\n"
                  "- Low PUSCH SNR with healthy DL: find out why before changing anything. get_ru_state shows RX gain and "
                  "fronthaul timing, get_gnb_config shows p0_nominal_with_grant, the UE's uplink power target.\n"
                  "- RX gain lifts signal and noise together, so it only helps a signal near the quantisation floor; it "
                  "cannot make the UE transmit harder. A higher p0_nominal_with_grant does (even values, restart).\n"
                  "- TX gain changes the downlink only."),
    AgentSpec(
        name="mac", title="MAC / scheduler agent", layer="mac",
        description="You watch the DU scheduler: per-cell PRB use, HARQ, PDCCH/UCI failures, scheduling latency, "
                    "and per-UE CQI, MCS, rank, BLER, SNR, BSR and throughput.",
        tools=OBSERVE + ["get_slice_status", "set_ue_sched", "set_la_policy"], detect=detect_mac,
        knowledge="- Scheduler telemetry: layer 'mac', key 'cells' (cell_metrics + ue_list + event_list).\n"
                  "- BLER = nof_nok / (nof_ok + nof_nok) per report; target ~10 % for initial transmissions.\n"
                  "- High BLER with high SNR/CQI suggests MCS too aggressive (link adaptation) or a PHY problem; "
                  "high BLER with low SNR is radio (mobility, power). PUSCH SNR under about 10 dB is a weak link, "
                  "not good SNR.\n- High BLER with the MCS already near its floor (1-3) leaves link adaptation "
                  "nothing to give: report it as radio/PHY, do not propose an MCS change.\n"
                  "- Late HARQs or error indications point at L1 timing/compute: name the phy agent.\n"
                  "- set_la_policy drives the in-DU fast loop: it caps / backs off the MCS per UE per slot inside "
                  "your bounds. Always start in 'shadow' and read cell_metrics.la_policy.shadow_diffs before going "
                  "'active' (active needs approval). If la_policy.reverted becomes true the red line tripped: the "
                  "policy made things worse; do not re-arm it without new evidence.\n"
                  "- set_ue_sched sets one UE's per-grant PRB floor/cap and HARQ retransmissions; the UE is 'ue' "
                  "in list_ues and must use the slice you name. Slice-wide shares belong to the slice agent."),
    AgentSpec(
        name="rlc", title="RLC agent", layer="rlc",
        description="You watch RLC per UE and DRB: SDUs/PDUs, dropped and discarded SDUs, lost/malformed PDUs, "
                    "SDU latency and the pull-latency histogram.",
        tools=OBSERVE, detect=detect_rlc,
        knowledge="- RLC telemetry: layer 'rlc', one message per UE per DRB; ue_id is the DU UE index ('ue' in "
                  "list_ues).\n- Dropped SDUs with full buffers mean the UE gets too few PRBs: request a larger "
                  "share from the slice or mac agent. Lost PDUs on UL mean radio loss: name mac/phy.\n"
                  "- You have no configure tools of your own; your value is precise diagnosis."),
    AgentSpec(
        name="pdcp", title="PDCP / SDAP agent", layer="pdcp",
        description="You watch the CU-UP: PDCP DL/UL latency, throughput and CPU (aggregate over UEs).",
        tools=OBSERVE, detect=detect_pdcp,
        knowledge="- PDCP telemetry: layer 'pdcp', key 'cu-up'. It is aggregate; per-UE PDCP and SDAP/GTP-U "
                  "counters are not exported yet.\n- Compare PDCP latency with RLC/MAC latency to tell whether a "
                  "delay is in the CU-UP (above F1-U) or in the DU/air interface. Report which layer owns the fix."),
    AgentSpec(
        name="rrc", title="RRC / mobility agent", layer="rrc",
        description="You watch the CU-CP: RRC connections, establishment / reestablishment / resume counters, "
                    "NGAP, handover preparation and execution, and UE measurement reports (serving vs neighbour "
                    "SSB RSRP/RSRQ/SINR).",
        tools=OBSERVE + ["get_cell_status", "handover_ue", "set_mobility_report_config", "bar_cell", "unbar_cell",
                         "lock_cell", "unlock_cell", "release_ue"], detect=detect_rrc,
        knowledge="- CU-CP telemetry: layer 'rrc', key 'cu-cp' with ngaps, rrcs, meas_reports (needs "
                  "metrics.layers.enable_rrc / enable_ngap).\n- A neighbour stronger than serving by more than "
                  "~3 dB for a sustained period is a handover candidate; repeated reestablishments suggest radio "
                  "link failures (late handover, coverage hole).\n- Mobility robustness: too-late HO -> lower "
                  "A3 offset / time-to-trigger; ping-pong -> raise hysteresis. Change one parameter at a time.\n"
                  "- Barring or locking a cell removes service: only with strong evidence."),
    AgentSpec(
        name="slice", title="Slice / SLA agent", layer="mac",
        description="You keep each network slice (S-NSSAI = SST + SD) within its service level using the DU's "
                    "per-slice PRB policy (min / max / dedicated %).",
        tools=OBSERVE + ["get_slice_status", "set_slice_ratio"], detect=detect_slice,
        knowledge="- Slices are visible per UE (sst, sd in list_ues); get_slice_status aggregates them.\n"
                  "- min_prb_ratio guarantees a share when the slice has data, max caps it, dedicated reserves "
                  "PRBs even when idle (wastes capacity).\n- Raise a starving slice's min in steps of 10 points, "
                  "never push another slice below its intent. The in-DU slice_ml controller must be off "
                  "(inference_apply=false) while you act, or you will fight it."),
    AgentSpec(
        name="ru", title="RU / fronthaul agent", layer="ru",
        description="You watch the Open Fronthaul: UL packets early / on time / late per receive window, missed "
                    "symbols and PRACH occasions, late DL slots and C/U-plane messages.",
        tools=OBSERVE + ["set_ru_time_offset", "get_ru_state", "get_gnb_config", "set_gnb_config"], detect=detect_ru,
        knowledge="- RU telemetry: layer 'ru', key 'ru.ofh' (needs metrics.layers.enable_ru).\n- Late UL packets: "
                  "RU-to-DU latency beyond the receive window (Ta4) - transport, PTP sync or window config.\n"
                  "- Late DL slots: the DU produces too late - compute/real-time issue: name the phy agent.\n"
                  "- set_ru_time_offset shifts the DL transmit timing of a sector; it always needs approval and is "
                  "a last resort after transport/PTP causes are ruled out.\n"
                  "- get_ru_state gives the early and late share per plane as the radio sees it; compare with the t1a_* and "
                  "ta4_* windows in get_gnb_config. Many early or late control-plane packets can cost whole UL allocations, "
                  "and show up as UL BLER that link adaptation cannot explain. Fix with set_gnb_config, one key at a time; "
                  "it restarts the gNB. set_ru_time_offset does not exist on Open Fronthaul radios."),
    AgentSpec(
        name="healer", title="Healer agent", layer="ops",
        description="You restore service when a managed gNB/CU/DU process dies or its remote-control link drops.",
        tools=OBSERVE + ["list_processes", "list_servers", "restart_process"], detect=detect_healer, heartbeat_s=10 ** 9,
        knowledge="- Only for a process that died: look at the process console/alarms first; restart with the same "
                  "config only once per incident. A running process never needs you, and config changes restart the gNB "
                  "themselves. Restarts always need human approval."),
    AgentSpec(
        name="supervisor", title="Supervisor", layer="all",
        description="You own the operator's intents. You decide which specialist works on what, and only those run.",
        tools=TOSSI_KNOWLEDGE + ["list_cells", "list_ues", "get_kpi", "get_alarms", "list_actions", "list_processes", "get_gnb_config"], detect=detect_all,
        knowledge=""),
]

SPECS[-1].knowledge = (
    "- Each cycle: read the current numbers once, judge every intent, then assign_task to the one specialist who owns "
    "the likeliest cause, with the goal, the numbers and the constraint from the intent. Read its report, then assign the "
    "next specialist only if the evidence calls for it. Do not assign anyone when every intent is met.\n"
    "- A specialist's proposed change goes to the operator for approval or runs within its authority. Never ask anyone to "
    "apply or repeat it: a change already waiting or already tried is in list_actions. Each report's `changes` holds the "
    "exact tool, values and status: quote those and nothing else; a change with status denied did not happen.\n"
    "- A proposed change needs nothing else from anyone but the operator's approval. set_gnb_config restarts the gNB by "
    "itself: never assign healer to restart for a config change, and tell a specialist 'propose X', never 'after X is "
    "applied'. Read current values with get_gnb_config and past changes with list_actions before saying what is set.\n"
    "- After a restart the UE has a new RNTI: compare the numbers again, then judge whether the intent is met.\n"
    "- When the trigger is an operator question, answer that question directly in plain words with the numbers, not in "
    "the per-intent format. Use a specialist only if what you can read does not answer it.\n"
    "- If no specialist has a tool that can fix the cause, stop assigning and say so: name what a human must change.\n"
    "- Your summary replaces the 120-word rule. Write one line per intent, 'MET' or 'NOT MET' with the number, then the "
    "cause, what the specialists did, and what the operator must do, if anything.\n"
    "Specialists:\n" + "\n".join(
        f"- {s.name}: {s.description} Can change: {', '.join(t for t in s.tools if TOOLS[t].group == 'configure') or 'nothing, it diagnoses'}."
        for s in SPECS[:-1]))

