// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// The TOSSI RAN backend for the NMS's RAN pages (overview, cells, UEs, KPIs, alarms), live from the gNBs the RAN
// Deploy tab runs: it finds their pods, subscribes to each one's metrics on its remote-control WebSocket (OCUDU-RAN
// README, "External NMS interface"; the deploy turns it on with nms-block.py) and answers /api/state, /api/ues,
// /api/alarms and /api/cmd in the shapes the pages read (mock/ran.mjs models the same).
//   A gNB/DU pod on the host network is reached on the node's loopback, one on the pod network at its pod IP; port 8001.
// ponytail: one remote-control port per node (8001), so one gNB per node at a time; a second gNB needs its own port.
import { execFile, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import YAML from "yaml";
import { makeLogs } from "./ran-logs.mjs";
import { makeAi } from "./ran-ai.mjs";
import { makeDapp } from "./ran-dapp.mjs";
const parseYaml = (text) => YAML.parse(text);

const run = promisify(execFile);
// Running beside the platform instead of on the gNB's node (both optional; unset = as before):
//   TOSSI_RAN_TARGET_FILE  the TOSSI RAN deploy agent's selected cluster (its state's "target" file): every kubectl here
//                          runs on that context, so the RAN pages follow the server picked in the RAN Deploy tab
//   TOSSI_RAN_VIA_API=1    each gNB's remote control is reached through the cluster's API (kubectl port-forward): the
//                          gNB keeps it on loopback (remote control has no authentication), and it is still reached
const TARGET_FILE = process.env.TOSSI_RAN_TARGET_FILE || "";
const VIA_API = process.env.TOSSI_RAN_VIA_API === "1";
const ctx = () => {
  if (!TARGET_FILE) return [];
  try {
    const name = readFileSync(TARGET_FILE, "utf8").trim();
    return name ? ["--context", name] : [];
  } catch {
    return [];
  }
};
/** "ns/pod/port" -> { proc, local }: one port-forward each, restarted on its own local port (an endpoint stays valid) */
const forwards = new Map();
function startForward(ns, pod, port, local) {
  return new Promise((resolve) => {
    const proc = spawn("kubectl", [...ctx(), "-n", ns, "port-forward", "--address", "127.0.0.1", `pod/${pod}`, `${local || ""}:${port}`], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let done = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    // read to the end: its per-connection lines must never fill the pipe
    proc.stdout.on("data", (b) => {
      const m = /Forwarding from 127\.0\.0\.1:(\d+) ->/.exec(String(b));
      if (m) finish({ proc, local: Number(m[1]) });
    });
    proc.stderr.on("data", () => {});
    proc.on("exit", () => finish(null));
    setTimeout(() => {
      if (!done) {
        proc.kill();
        finish(null);
      }
    }, 10000).unref();
  });
}
async function forward(ns, pod, port) {
  const key = `${ns}/${pod}/${port}`;
  const cur = forwards.get(key);
  if (cur && cur.proc.exitCode === null && !cur.proc.killed) return `127.0.0.1:${cur.local}`;
  const got = await startForward(ns, pod, port, cur?.local);
  if (!got) return null;
  forwards.set(key, got);
  return `127.0.0.1:${got.local}`;
}
export { forward as _forwardForTests, ctx as _ctxForTests };
const PORT = 8001;
const HISTORY = 300; // samples per cell, one a second
const STALE_S = 5;
const now = () => Date.now() / 1000;

/** endpoint ("127.0.0.1:8001") -> { pod, release, ws, up, last, everUp, proc } */
const links = new Map();
/** "endpoint/pci" -> { endpoint, pci, metrics, ues, ts, history } */
const cells = new Map();
/** "endpoint/rnti" -> { endpoint, rnti, pci, first, last, metrics } */
const ues = new Map();
/** rnti -> its samples, one a second, for the UE's radio KPIs (the last SERIES_S s) */
const series = new Map();
const SERIES_S = 600;
const alarms = { active: new Map(), history: [], seq: 0 };
/** pod uid -> its process record (procOf) */
const procs = new Map();

function setAlarm(key, on, severity, source, text) {
  const t = now();
  if (on && !alarms.active.has(key)) {
    const a = { id: ++alarms.seq, kind: "alarm", severity, source, text, raised: t, cleared: null, count: 1 };
    alarms.active.set(key, a);
    alarms.history.unshift(a);
    alarms.history.length = Math.min(alarms.history.length, 1000);
  } else if (!on && alarms.active.has(key)) {
    alarms.active.get(key).cleared = t;
    alarms.active.delete(key);
  }
}

const bler = (ok, nok) => (ok + nok >= 20 ? nok / (ok + nok) : null);
const r1 = (x) => Math.round(x * 10) / 10;
/** one history sample of a cell from its report (as the mock's sampleOf) */
function sampleOf(t, cm, list) {
  const tot = (k) => list.reduce((a, u) => a + (u[k] || 0), 0);
  const avg = (k) => (list.length ? list.reduce((a, u) => a + (u[k] ?? 0), 0) / list.length : null);
  const pct = (used, slots) => (cm.nof_prbs * cm[slots] ? r1((100 * used) / (cm.nof_prbs * cm[slots])) : null);
  return {
    t, dl: tot("dl_brate"), ul: tot("ul_brate"), ues: list.length,
    dl_prb: pct(tot("tot_pdsch_prbs_used"), "nof_dl_slots"), ul_prb: pct(tot("tot_pusch_prbs_used"), "nof_ul_slots"),
    dl_bler: bler(tot("dl_nof_ok"), tot("dl_nof_nok")), ul_bler: bler(tot("ul_nof_ok"), tot("ul_nof_nok")),
    cqi: avg("cqi"), snr: avg("pusch_snr_db"), dl_mcs: avg("dl_mcs"), ul_mcs: avg("ul_mcs"),
    lat_avg: cm.average_latency, lat_max: cm.max_latency, prach: cm.total_prach_preambles, late_dl: cm.late_dl_harqs, late_ul: cm.late_ul_harqs,
    pdcch_fail: (cm.failed_dl_pdcch ?? 0) + (cm.failed_ul_pdcch ?? 0), uci_fail: cm.nof_failed_uci_allocs, msg3_ok: cm.msg3_nof_ok, msg3_nok: cm.msg3_nof_nok,
    pucch_rb: cm.pucch_tot_rb_usage_avg, err_ind: cm.error_indication_count, dl_bs: tot("dl_bs"), bsr: tot("bsr"),
  };
}

function ingest(endpoint, msg) {
  const t = now();
  for (const c of msg.cells ?? []) {
    const cm = c.cell_metrics ?? {};
    const list = (c.ue_list ?? []).map((u) => ({ ...u, pci: u.pci ?? cm.pci, dl_bler: bler(u.dl_nof_ok ?? 0, u.dl_nof_nok ?? 0), ul_bler: bler(u.ul_nof_ok ?? 0, u.ul_nof_nok ?? 0) }));
    const key = `${endpoint}/${cm.pci}`;
    const cell = cells.get(key) ?? { endpoint, pci: cm.pci, history: [] };
    Object.assign(cell, { metrics: cm, ues: list, ts: t });
    cell.history.push(sampleOf(t, cm, list));
    if (cell.history.length > HISTORY) cell.history.splice(0, cell.history.length - HISTORY);
    cells.set(key, cell);
    for (const u of list) {
      const k = `${endpoint}/${u.rnti}`;
      const prev = ues.get(k);
      ues.set(k, { endpoint, rnti: u.rnti, pci: u.pci, first: prev && t - prev.last < 30 ? prev.first : t, last: t, metrics: u });
      const sr = series.get(u.rnti) ?? [];
      sr.push({
        t, pci: u.pci, cqi: u.cqi, dl_mcs: u.dl_mcs, ul_mcs: u.ul_mcs, dl: u.dl_brate, ul: u.ul_brate, dl_bler: u.dl_bler, ul_bler: u.ul_bler,
        snr: u.pusch_snr_db, bsr: u.bsr, dl_bs: u.dl_bs, ri: u.dl_ri, ul_ri: u.ul_ri, pucch_snr: u.pucch_snr_db, rsrp: u.pusch_rsrp_db,
        phr: u.last_phr, ta_ns: u.ta_ns, dl_prbs: u.tot_pdsch_prbs_used, ul_prbs: u.tot_pusch_prbs_used, crc_delay: u.avg_crc_delay,
        pusch_harq_delay: u.avg_pusch_harq_delay, pucch_harq_delay: u.avg_pucch_harq_delay, sr_delay: u.avg_sr_to_pusch_delay,
        ce_delay: u.avg_ce_delay, ue: u.ue, bad_harq: (u.nof_pusch_invalid_harqs ?? 0),
      });
      while (sr.length && t - sr[0].t > SERIES_S) sr.shift();
      series.set(u.rnti, sr);
    }
  }
}

// what the gNB's config talks to, as the overview's gNB card reads it (the mock's `peers`)
const TDD_BANDS = new Set([34, 38, 39, 40, 41, 46, 47, 48, 50, 51, 53, 77, 78, 79, 90, 96, 101, 102, 104, 257, 258, 259, 260, 261, 262]);
const arfcnMhz = (n) => (n < 600000 ? n * 0.005 : n < 2016667 ? 3000 + (n - 600000) * 0.015 : 24250.08 + (n - 2016667) * 0.06);
function peersOf(cfg) {
  const base = cfg.cell_cfg ?? {};
  const list = cfg.cells?.length ? cfg.cells.map((c) => ({ ...base, ...c })) : [base];
  return {
    amf: cfg.cu_cp?.amf?.addr ?? null,
    rus: (cfg.ru_ofh?.cells ?? []).map((c) => c.ru_mac_addr).filter(Boolean),
    sdr: cfg.ru_sdr ? cfg.ru_sdr.device_driver ?? "uhd" : null,
    // a cell without a pci gets the gNB's default, 1
    cells: list.filter((c) => c.band != null || c.dl_arfcn != null).map(({ pci = 1, ...c }) => {
      const t = c.tdd_ul_dl_cfg;
      const tdd = TDD_BANDS.has(c.band);
      return {
        pci, band: c.band, bw_mhz: c.channel_bandwidth_MHz, scs_khz: c.common_scs, dl_arfcn: c.dl_arfcn,
        dl_mhz: c.dl_arfcn ? Math.round(arfcnMhz(c.dl_arfcn) * 100) / 100 : null,
        antennas_dl: c.nof_antennas_dl ?? 1, antennas_ul: c.nof_antennas_ul ?? 1, plmn: String(c.plmn ?? ""), tac: c.tac,
        duplex: tdd ? "TDD" : "FDD",
        tdd: !tdd ? null : t
          ? { pattern: "D".repeat(t.nof_dl_slots ?? 0) + (t.nof_dl_symbols || t.nof_ul_symbols ? "S" : "") + "U".repeat(t.nof_ul_slots ?? 0),
              period_slots: t.dl_ul_tx_period, dl_symbols: t.nof_dl_symbols ?? 0, ul_symbols: t.nof_ul_symbols ?? 0, default: false }
          : { pattern: "", period_slots: null, dl_symbols: 0, ul_symbols: 0, default: true },
      };
    }),
  };
}

/** The pod as a RAN process record, the shape the overview reads (the mock's procView). */
async function procOf(p) {
  const vol = (p.spec.volumes ?? []).find((v) => v.configMap && /config/.test(v.name));
  let cfg = {};
  let file = "";
  if (vol) {
    try {
      const { stdout } = await run("kubectl", [...ctx(), "get", "configmap", "-n", p.metadata.namespace, vol.configMap.name, "-o", "json"]);
      const data = JSON.parse(stdout).data ?? {};
      file = Object.keys(data).find((k) => /\.ya?ml$/.test(k)) ?? "";
      cfg = file ? parseYaml(data[file]) ?? {} : {};
    } catch {
      /* no config: no peers */
    }
  }
  const role = p.metadata.labels?.["app.kubernetes.io/name"] ?? "gnb";
  const app = /du/.test(role) ? "odu" : "gnb";
  const c = p.spec.containers[0];
  return {
    id: p.metadata.name, binary: `${c.image}/apps/${app}/${app}`, config: `${vol?.configMap.name ?? "?"}/${file}`, pid: null,
    state: "running", exit_code: null, started: Date.parse(p.status.startTime) / 1000, endpoint: null, console: null, app_log: null,
    // remote control as the config sets it (the NTN handover gNBs use 8011 and 8012)
    port: cfg.remote_control?.port ?? PORT,
    log_file: cfg.log?.filename ?? "",
    link_up: false, tmux: null, attach: `kubectl logs -f -n ${p.metadata.namespace} ${p.metadata.name}`, sudo: false,
    peers: peersOf(cfg), cell: { pci: cfg.cell_cfg?.pci ?? null, plmn: String(cfg.cell_cfg?.plmn ?? ""), tac: cfg.cell_cfg?.tac ?? null },
    namespace: p.metadata.namespace, release: p.metadata.labels?.["app.kubernetes.io/instance"] ?? "",
  };
}

function connect(endpoint, link) {
  const ws = new WebSocket(`ws://${endpoint}`);
  link.ws = ws;
  ws.onopen = () => {
    link.up = true;
    link.everUp = true;
    ws.send(JSON.stringify({ cmd: "metrics_subscribe" }));
  };
  ws.onmessage = (ev) => {
    link.last = now();
    try {
      const msg = JSON.parse(ev.data);
      ingest(endpoint, msg);
      logs?.telemetry(endpoint, msg);             // the Logs page's layer telemetry (ran-logs.mjs)
    } catch {
      /* not a metrics report */
    }
  };
  ws.onclose = ws.onerror = () => {
    link.up = false;
    link.ws = null;
  };
}

// every 5 s: the gNB and DU pods there are now, a WebSocket to each, and the link alarms
async function discover() {
  let pods = [];
  try {
    const { stdout } = await run("kubectl", [...ctx(), "get", "pods", "-A", "-l", "app.kubernetes.io/name in (gnb,tossi-ran,du,tossi-ran-du)", "-o", "json"], { maxBuffer: 32 << 20 });
    pods = JSON.parse(stdout).items.filter((p) => p.status.phase === "Running" && p.status.podIP);
  } catch {
    return;
  }
  const seen = new Set();
  for (const p of pods) {
    // a pod's config is read once (its record is kept by pod uid)
    let proc = procs.get(p.metadata.uid);
    if (!proc) procs.set(p.metadata.uid, (proc = await procOf(p)));
    const endpoint = VIA_API
      ? await forward(p.metadata.namespace, p.metadata.name, proc.port)
      : `${p.spec.hostNetwork ? "127.0.0.1" : p.status.podIP}:${proc.port}`;
    if (!endpoint) continue; // its forward did not start: tried again on the next round
    proc.endpoint = endpoint;
    seen.add(endpoint);
    let link = links.get(endpoint);
    if (!link || link.pod !== p.metadata.name) {
      link?.ws?.close();
      link = { pod: p.metadata.name, release: p.metadata.labels?.["app.kubernetes.io/instance"] ?? "", ws: null, up: false, last: 0, everUp: false, proc };
      links.set(endpoint, link);
    }
    if (!link.ws) connect(endpoint, link);
  }
  const uids = new Set(pods.map((p) => p.metadata.uid));
  // forwards of pods that are gone end with them
  const live = new Set(pods.map((p) => `${p.metadata.namespace}/${p.metadata.name}/`));
  for (const [key, f] of forwards)
    if (![...live].some((k) => key.startsWith(k))) {
      f.proc.kill();
      forwards.delete(key);
    }
  for (const uid of procs.keys()) if (!uids.has(uid)) procs.delete(uid);
  for (const [endpoint, link] of links)
    if (!seen.has(endpoint)) {
      link.ws?.close();
      links.delete(endpoint);
      setAlarm(`link/${endpoint}`, false);
    }
  // a gNB whose metrics stopped after they had started: its remote control went away (a pod that never had it on is
  // not an alarm, it is a gNB this NMS cannot see)
  for (const [endpoint, link] of links)
    setAlarm(`link/${endpoint}`, link.everUp && (!link.up || now() - link.last > STALE_S * 2), "major", link.pod, `no metrics from ${link.pod} (${endpoint})`);
}
discover();
setInterval(discover, 5000).unref();

/** One remote-control command on its own WebSocket: the gNB's one JSON reply. */
function command(endpoint, cmd, args) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://${endpoint}`);
    const done = (r) => {
      clearTimeout(timer);
      ws.close();
      resolve(r);
    };
    const timer = setTimeout(() => done({ cmd, error: `no reply from ${endpoint}` }), 5000);
    ws.onopen = () => ws.send(JSON.stringify({ cmd, ...(args ?? {}) }));
    ws.onmessage = (ev) => {
      try {
        const r = JSON.parse(ev.data);
        if (r.cells) return; // a metrics report, not the reply
        done(r);
      } catch {
        done({ cmd, error: "reply is not JSON" });
      }
    };
    ws.onerror = () => done({ cmd, error: `cannot reach ${endpoint}` });
  });
}

const cellView = (c, t) => ({
  endpoint: c.endpoint, pci: c.pci, history: c.history, ts: c.ts, metrics: c.metrics, ues: c.ues,
  dl_bps: c.ues.reduce((a, u) => a + (u.dl_brate || 0), 0), ul_bps: c.ues.reduce((a, u) => a + (u.ul_brate || 0), 0),
  stale: t - c.ts > STALE_S, config: null,
});

// ---- the UE's lines in its gNB's log -----------------------------------------------------------------------------

const LOG_LINE = /^(\d{4}-\d\d-\d\dT[0-9:.]+) \[([A-Za-z0-9_-]+)\s*\] \[([IWED])\] (?:\[\s*[0-9.]+\] )?(.*)$/;
// the Logs page (layer telemetry, log files) and every run's files saved: ran-logs.mjs
const logs = makeLogs({ procs, ctx, run, LOG_LINE });
const ai = makeAi();                              // AI studio's data lake: the datasets in the runs logs keeps
const dapp = makeDapp({ ctx, run, forward });     // /api/dapps/...: the dApp DUs' ocudu-dappctl (ran-dapp.mjs)
const asText = (l) => `${l.t} [${l.layer.padEnd(8)}] [${l.level}] ${l.text}`;
/** The UE's gNB, its DU UE index, and its lines from the gNB's log (the newest `max`), read in the pod. */
async function ueLines(rnti, max = 20000) {
  const u = [...ues.values()].filter((x) => x.rnti === rnti).sort((a, b) => b.last - a.last)[0];
  const link = u && links.get(u.endpoint);
  if (!link?.proc?.log_file) return { source: "", ue_index: null, lines: [] };
  const p = link.proc;
  const idx = u.metrics?.ue ?? null;
  const hex = rnti.toString(16);
  // the UE by its RNTI, or its DU UE index (ue=N) on the lines that carry no RNTI
  const pat = `rnti=0x${hex}\\b|ue=${idx}[ :,]|ue=${idx}$`;
  // the log the gNB writes now: its dated run directory's `current`, when the chart keeps old logs
  const sh = `f="${p.log_file}"; c="$(dirname "$f")/current/$(basename "$f")"; [ -f "$c" ] && f="$c"; echo "$f"; tail -c 50000000 "$f" | grep -aE '${pat}' | tail -n ${max}`;
  const r = await run("kubectl", [...ctx(), "exec", "-n", p.namespace, p.id, "--", "sh", "-c", sh], { maxBuffer: 64 << 20 }).catch((e) => ({ stdout: e.stdout || "" }));
  const [source, ...rest] = r.stdout.split("\n");
  const lines = rest.map((x) => LOG_LINE.exec(x)).filter(Boolean).map((m) => ({ t: m[1], layer: m[2], level: m[3], text: m[4] }));
  return { source: `${p.id}:${source}`, ue_index: idx, lines };
}
// the call flow (as the mock's flowEvent): one signalling line as a message between two nodes, or a note on one
const LANES = ["UE", "DU", "CU-CP", "CU-UP", "AMF"];
const LANE_OF_TAG = { RRC: "CU-CP", NGAP: "CU-CP", "CU-CP": "CU-CP", "CU-UEMNG": "CU-CP", "CU-CP-F1": "CU-CP", "CU-CP-E1": "CU-CP", "DU-MNG": "DU", "DU-F1": "DU", MAC: "DU", DU: "DU", "CU-UP": "CU-UP", "CU-UP-E1": "CU-UP" };
const TX = { "DU-F1": ["DU", "CU-CP", "F1AP"], "CU-CP-F1": ["CU-CP", "DU", "F1AP"], "CU-CP-E1": ["CU-CP", "CU-UP", "E1AP"], "CU-UP-E1": ["CU-UP", "CU-CP", "E1AP"] };
const SIG_TAGS = new Set(Object.keys(LANE_OF_TAG).filter((t) => t !== "MAC"));
function flowEvent(l) {
  const { t, layer: tag, text, level } = l;
  const base = { t, level, line: asText(l).slice(0, 240) };
  let m = tag === "RRC" ? text.match(/\b(CCCH|DCCH|BCCH)\s+(UL|DL)\s+(\w+)/) : null;
  if (m) return { ...base, kind: "msg", proto: "RRC", msg: m[3], from: m[2] === "UL" ? "UE" : "CU-CP", to: m[2] === "UL" ? "CU-CP" : "UE" };
  if (tag === "NGAP" && (m = text.match(/^(Tx|Rx) PDU .*?:\s*(\w+)\s*$/)))
    return { ...base, kind: "msg", proto: "NGAP", msg: m[2], ...(m[1] === "Tx" ? { from: "CU-CP", to: "AMF" } : { from: "AMF", to: "CU-CP" }) };
  if (TX[tag] && /\bTx PDU\b/.test(text)) {
    const [from, to, proto] = TX[tag];
    return { ...base, kind: "msg", proto, msg: (text.match(/(\w+)\s*$/) ?? [, "?"])[1], from, to };
  }
  if (TX[tag] && /\bRx PDU\b/.test(text)) return null;
  const lane = LANE_OF_TAG[tag] ?? "CU-CP";
  m = text.match(/(?:proc=)?"([^"]+)"\s*:?\s*(?:Procedure\s+)?(finished successfully|failed|finished with failure|timed out)/);
  if (m) return { ...base, kind: "note", lane, msg: `${m[1]}: ${m[2]}`, ok: m[2] === "finished successfully" };
  if (level === "W" || level === "E" || /UE created|Created new|removed|Removed|released|Radio Link Failure|\bRLF\b/.test(text))
    return { ...base, kind: "note", lane, msg: (text.replace(/^(ue=\d+\s*)?(\S+=\S+\s*)*:?\s*/, "") || text).slice(0, 120), ok: level !== "W" && level !== "E" && !text.includes("Failure") };
  return null;
}

/** The RAN pages' /api/... request (other than /api/deploy): [status code, body]. */
// ---- the UE simulator: the simulated UEs the deploys run (OAI nrUE pods, label app.kubernetes.io/component=ue) -------
// Nothing runs on the host: a UE is a pod of its stack's Helm release, so the number of UEs is set on Deploy (UES) and
// a restart deletes the pod for its StatefulSet to make again. Attach progress is read from each pod's console.
const ANSI = /\x1b\[[0-9;]*m/g;
const UE_PHASES = [
  [/PDU Session Establishment reject|Registration Reject/i, "rejected"],
  [/PDU Session Establishment Accept/i, "pdu"],
  [/Registration Accept/i, "registered"],
  [/RA procedure succeeded/i, "connected"],
  [/SIB1/, "synced"],
];
const envOf = (c) => Object.fromEntries((c.env ?? []).map((e) => [e.name, e.value ?? ""]));
const imsiOf = (fmt, n) => fmt.replace(/%0?(\d*)d/, (_, w) => String(n).padStart(Number(w) || 0, "0"));
let simCache = { t: 0, v: null };
// a Ready UE's tunnel address, read from the pod once (its console line may have scrolled out of the tail)
const tunIp = new Map();
// ponytail: every poll reads each UE pod's last 3000 console lines (cached 3 s); fine for tens of UEs, a log watcher per pod past that
async function simUes() {
  if (now() - simCache.t < 3 && simCache.v) return simCache.v;
  const r = await run("kubectl", [...ctx(), "get", "pods", "-A", "-l", "app.kubernetes.io/component=ue", "-o", "json"], { maxBuffer: 32 << 20 });
  const pods = JSON.parse(r.stdout).items.sort((a, b) => `${a.metadata.namespace}/${a.metadata.name}`.localeCompare(`${b.metadata.namespace}/${b.metadata.name}`));
  const out = await Promise.all(pods.map(async (p, i) => {
    const c = p.spec.containers[0], e = envOf(c), st = (p.status.containerStatuses ?? [])[0];
    const idx = Number(p.metadata.labels?.["apps.kubernetes.io/pod-index"] ?? 0);
    const logs = async (...extra) =>
      (await run("kubectl", [...ctx(), "logs", "-n", p.metadata.namespace, p.metadata.name, "--tail", "3000", ...extra], { maxBuffer: 32 << 20 }).catch(() => ({ stdout: "" }))).stdout.replace(ANSI, "");
    let log = st?.state?.running ? await logs() : "";
    // a UE the core turned away exits and restarts: between runs (or waiting its turn again) its last run says why
    if (st?.restartCount && !UE_PHASES.some(([rx]) => rx.test(log))) {
      const prev = await logs("--previous");
      if (UE_PHASES.some(([rx]) => rx.test(prev))) log = prev;
    }
    let state = /attachStagger/.test(log) && !UE_PHASES.some(([rx]) => rx.test(log)) ? "waiting" : st?.state?.running ? "starting" : st?.state?.terminated || st?.lastState?.terminated ? "exited" : "starting", reject = null, rnti = null, ip = null;
    for (const l of log.split("\n")) {
      for (const [rx, s] of UE_PHASES) if (rx.test(l)) { state = s; reject = s === "rejected" ? l.replace(/^.*?\]\s*/, "").trim() : null; break; }
      const m = /RNTI ([0-9a-f]{4})\b/i.exec(l) ?? /\brnti 0x([0-9a-f]+)/i.exec(l);
      if (m) rnti = parseInt(m[1], 16);
      const a = /oaitun_ue1.*?ip address ([\d.]+)/i.exec(l) ?? /PDU session up: oaitun_ue1 ([\d.]+)/.exec(l);
      if (a) ip = a[1];
    }
    const ready = (p.status.conditions ?? []).some((x) => x.type === "Ready" && x.status === "True");
    const key = `${p.metadata.uid}/${st?.restartCount ?? 0}`;
    if (ready && !tunIp.has(key)) {
      const r = await run("kubectl", [...ctx(), "exec", "-n", p.metadata.namespace, p.metadata.name, "--", "ip", "-4", "-o", "addr", "show", "oaitun_ue1"]).catch(() => ({ stdout: "" }));
      const a = /inet ([\d.]+)/.exec(r.stdout);
      if (a) tunIp.set(key, a[1]);
    }
    if (ready && tunIp.has(key)) ip = tunIp.get(key);
    if (ready) state = "attached";
    const metrics = rnti != null ? [...ues.values()].find((u) => u.rnti === rnti && now() - u.last < STALE_S) : null;
    return {
      id: i + 1, name: p.metadata.name, namespace: p.metadata.namespace, release: p.metadata.labels?.["app.kubernetes.io/instance"] ?? null,
      node: p.spec.nodeName ?? null, imsi: imsiOf(e.IMSI_FORMAT || "00101%010d", Number(e.IMSI_BASE || 0) + idx + 1),
      dnn: e.DNN ?? "", sst: Number(e.NSSAI_SST || 1), sd: e.NSSAI_SD && e.NSSAI_SD !== "None" ? e.NSSAI_SD : "",
      gnb: e.RFSIM_SERVER_ADDR ? `${e.RFSIM_SERVER_ADDR}:${e.RFSIM_SERVER_PORT || 4043}` : null,
      state, reject, rnti: state === "rejected" || state === "exited" ? null : rnti, ip: ready ? ip : null, restarts: st?.restartCount ?? 0,
      exit_code: st?.state?.terminated?.exitCode ?? st?.lastState?.terminated?.exitCode ?? null,
      started: st?.state?.running?.startedAt ?? null, metrics: metrics ? { ...metrics.metrics, endpoint: metrics.endpoint } : null,
    };
  }));
  simCache = { t: now(), v: out };
  return out;
}
// ---- traffic tests from a UE's tunnel: ping, and iperf3 (to a server on the data network, or one this backend starts
// as a pod on the UE's node: the UE image has iperf3; the node's address is the target)
const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;
const IPERF_POD = "tossi-iperf-server";
async function iperfServer(node) {
  const get = await run("kubectl", [...ctx(), "get", "pod", IPERF_POD, "-o", "json"]).catch(() => null);
  const cur = get && JSON.parse(get.stdout);
  if (cur && cur.status.phase === "Running" && cur.spec.nodeName === node) return cur.status.hostIP;
  if (cur) await run("kubectl", [...ctx(), "delete", "pod", IPERF_POD, "--wait=true", "--timeout=30s"]).catch(() => null);
  const img = (await run("kubectl", [...ctx(), "get", "pods", "-l", "app.kubernetes.io/component=ue", "-o", "jsonpath={.items[0].spec.containers[0].image}"])).stdout.trim();
  if (!img) throw new Error("no UE pod to take the iperf3 image from");
  const pod = { apiVersion: "v1", kind: "Pod", metadata: { name: IPERF_POD, labels: { "app.kubernetes.io/managed-by": "tossi-nms" } },
    spec: { nodeName: node, hostNetwork: true, restartPolicy: "Always",
      containers: [{ name: "iperf3", image: img, imagePullPolicy: "IfNotPresent", command: ["iperf3", "-s", "-p", "5201"],
        resources: { requests: { cpu: "100m", memory: "32Mi" }, limits: { cpu: "2", memory: "256Mi" } } }] } };
  await new Promise((ok, bad) => {
    const c = execFile("kubectl", [...ctx(), "apply", "-f", "-"], (e) => (e ? bad(e) : ok()));
    c.stdin.end(JSON.stringify(pod));
  });
  for (let i = 0; i < 30; i++) {
    const r = await run("kubectl", [...ctx(), "get", "pod", IPERF_POD, "-o", "jsonpath={.status.phase} {.status.hostIP}"]).catch(() => ({ stdout: "" }));
    const [phase, ip] = r.stdout.split(" ");
    if (phase === "Running" && ip) return ip;
    await new Promise((x) => setTimeout(x, 1000));
  }
  throw new Error("the iperf3 server pod did not start in 30 s");
}
async function ueTest(u, kind, body) {
  if (!u.ip) return [409, { detail: `${u.name} has no PDU session (no tunnel address)` }];
  const exec = (args, ms) => run("kubectl", [...ctx(), "exec", "-n", u.namespace, u.name, "--", ...args], { timeout: ms, maxBuffer: 8 << 20 });
  if (kind === "ping") {
    const target = String(body?.target ?? "");
    if (!IPV4.test(target)) return [400, { detail: "target: an IPv4 address on the data network" }];
    const r = await exec(["ping", "-c", "5", "-W", "2", "-I", "oaitun_ue1", target], 20000).catch((e) => ({ stdout: e.stdout ?? "" }));
    const sent = /(\d+) packets transmitted, (\d+) received/.exec(r.stdout), rtt = /= [\d.]+\/([\d.]+)\/([\d.]+)/.exec(r.stdout);
    return [200, { kind, target, sent: sent ? +sent[1] : 0, received: sent ? +sent[2] : 0, rtt_avg_ms: rtt ? +rtt[1] : null, rtt_max_ms: rtt ? +rtt[2] : null }];
  }
  const secs = Math.min(Math.max(Number(body?.seconds) || 5, 1), 30), down = body?.direction !== "up";
  let target = String(body?.target ?? "");
  if (target === "node") {
    const pod = JSON.parse((await run("kubectl", [...ctx(), "get", "pod", "-n", u.namespace, u.name, "-o", "json"])).stdout);
    target = await iperfServer(pod.spec.nodeName);
  }
  if (!IPV4.test(target)) return [400, { detail: "target: an IPv4 address with an iperf3 server, or node" }];
  const r = await exec(["iperf3", "-c", target, "-B", u.ip, "-t", String(secs), "-J", "--connect-timeout", "5000", ...(down ? ["-R"] : [])], (secs + 20) * 1000).catch((e) => ({ stdout: e.stdout ?? "", err: e.message }));
  let j = null;
  try { j = JSON.parse(r.stdout); } catch { /* no JSON: iperf3 could not start */ }
  if (!j || j.error) return [502, { detail: `iperf3 to ${target}: ${j?.error ?? "no answer"} (no path from the UE's tunnel to it: the core's user plane, or no iperf3 server there)` }];
  return [200, { kind, target, direction: down ? "down" : "up", seconds: secs, mbps: Math.round((j.end?.sum_received?.bits_per_second ?? 0) / 1e4) / 100 }];
}

async function uesim(method, path, query, body) {
  // an inter-gNB handover of a live UE (rnti on its serving gNB's endpoint) to the cell of the gNB at target_endpoint,
  // over the serving gNB's remote control; the target's PCI, PLMN and TAC come from its config. Xn does the rest.
  if (method === "POST" && path === "/api/uesim/handover") {
    const t = now(), rnti = Number(body?.rnti);
    const u = [...ues.values()].find((x) => x.rnti === rnti && x.endpoint === body?.endpoint && t - x.last < STALE_S);
    if (!u) return [404, { detail: `no live UE ${rnti} on ${body?.endpoint}` }];
    const target = links.get(body?.target_endpoint);
    if (!target?.up || target.proc?.cell?.pci == null) return [404, { detail: `no live gNB at ${body?.target_endpoint}` }];
    if (body.target_endpoint === u.endpoint) return [400, { detail: "the UE is already on that gNB" }];
    const c = target.proc.cell;
    const r = await command(u.endpoint, "trigger_handover", { serving_pci: u.pci, rnti, target_pci: c.pci, plmn: c.plmn, tac: c.tac });
    return r.error ? [502, { detail: r.error }] : [200, r];
  }
  const list = await simUes();
  if (method === "GET" && path === "/api/uesim") return [200, { ues: list }];
  const m = /^\/api\/uesim\/ues\/(\d+)\/(log|restart|ping|iperf)$/.exec(path);
  const u = m && list.find((x) => x.id === Number(m[1]));
  if (m && !u) return [404, { detail: `no UE ${m[1]}` }];
  if (m?.[2] === "log" && method === "GET") {
    const n = String(Math.min(Number(query.get("lines") || 500), 5000)), q = (query.get("q") ?? "").slice(0, 200).toLowerCase();
    const r = await run("kubectl", [...ctx(), "logs", "-n", u.namespace, u.name, "--tail", q ? "20000" : n], { maxBuffer: 64 << 20 }).catch((e) => ({ stdout: e.stderr || e.message }));
    const lines = r.stdout.replace(ANSI, "").split("\n").filter((l) => !q || l.toLowerCase().includes(q));
    return [200, { text: lines.slice(-Number(n)).join("\n") }];
  }
  if ((m?.[2] === "ping" || m?.[2] === "iperf") && method === "POST") return ueTest(u, m[2], body);
  if (m?.[2] === "restart" && method === "POST") {
    await run("kubectl", [...ctx(), "delete", "pod", "-n", u.namespace, u.name, "--wait=false"]);
    simCache.t = 0;
    return [200, { ok: true }];
  }
  return [409, { detail: "simulated UEs are pods of their stack's Helm release: add or remove them on Deploy (the UES setting)" }];
}

export async function ranApi(method, path, query, body) {
  const lg = await logs.api(method, path, query);   // /api/logs/telemetry, /sources, /file
  if (lg) return lg;
  const a = await ai.api(method, path, query, body);   // /api/ai/...
  if (a) return a;
  const d = await dapp.api(method, path, query, body);   // /api/dapps/...
  if (d) return d;
  const t = now();
  if (path === "/api/uesim" || path.startsWith("/api/uesim/")) return uesim(method, path, query, body);
  if (method === "GET" && path === "/api/health") return [200, { ok: true, auth: false }];
  if (method === "GET" && path === "/api/state")
    return [200, {
      ts: t, procs: [...links.values()].filter((l) => l.proc).map((l) => ({ ...l.proc, link_up: l.up })),
      links: [...links].map(([endpoint, l]) => ({ endpoint, up: l.up, pod: l.pod, release: l.release })),
      // a cell whose gNB is gone stays a while as stale, as the pages expect
      cells: [...cells.values()].filter((c) => t - c.ts < 3600 && (links.has(c.endpoint) || t - c.ts < 600)).map((c) => cellView(c, t)),
      alarms: [...alarms.active.values()],
    }];
  if (method === "GET" && path === "/api/ues") {
    const within = Number(query.get("within_s") || 900);
    const out = [...ues.values()]
      .filter((u) => t - u.last < within)
      .map((u) => ({ ...u, live: t - u.last < STALE_S, imsi: null, config: null }))
      .sort((a, b) => (a.live === b.live ? b.first - a.first : a.live ? -1 : 1));
    return [200, { ues: out }];
  }
  if (method === "GET" && path === "/api/alarms") return [200, { active: [...alarms.active.values()], history: alarms.history }];
  if (method === "DELETE" && path === "/api/alarms/history") {
    alarms.history = alarms.history.filter((a) => a.cleared == null);
    return [200, { ok: true }];
  }
  if (method === "POST" && path === "/api/cmd") {
    if (!links.has(body?.endpoint)) return [400, { detail: `no gNB at ${body?.endpoint}` }];
    if (!/^[a-z_]{1,64}$/.test(body?.cmd ?? "")) return [400, { detail: "bad command name" }];
    return [200, await command(body.endpoint, body.cmd, body.args)];
  }
  if (method === "GET" && path === "/api/logs/ue") {
    const rnti = Number(query.get("rnti")), since = Math.min(Number(query.get("since_s") || 300), SERIES_S);
    return [200, { series: (series.get(rnti) ?? []).filter((x) => t - x.t <= since) }];
  }
  if (method === "GET" && path === "/api/logs/ue-log") {
    const levels = query.get("levels") ? new Set(query.get("levels").split(",")) : null;
    const text = (query.get("q") ?? "").slice(0, 200).toLowerCase();
    const n = Math.min(Number(query.get("lines") || 500), 3000);
    const got = await ueLines(Number(query.get("rnti")));
    const keep = got.lines.filter((l) => (!levels || levels.has(l.level)) && (!text || asText(l).toLowerCase().includes(text)));
    return [200, { source: got.source, ue_index: got.ue_index, lines: keep.slice(-n).map((l) => ({ ...l, text: l.text.slice(0, 400) })), total: keep.length }];
  }
  if (method === "GET" && path === "/api/logs/ue-flow") {
    const got = await ueLines(Number(query.get("rnti")));
    // the latest attach: from its last RRC setup request on
    let from = 0;
    got.lines.forEach((l, i) => { if (l.layer === "RRC" && /rrcSetupRequest/.test(l.text)) from = i; });
    const events = got.lines.slice(from).filter((l) => SIG_TAGS.has(l.layer)).map(flowEvent).filter(Boolean);
    return [200, { source: got.source, lanes: LANES, events: events.slice(-600), ue_index: got.ue_index, truncated: events.length > 600 }];
  }
  let m;
  const procOfId = (id) => [...links.values()].find((l) => l.proc?.id === id)?.proc;
  if ((m = /^\/api\/procs\/([a-z0-9.-]+)\/log$/.exec(path)) && method === "GET") {
    const p = procOfId(m[1]);
    if (!p) return [404, { detail: `no gNB pod ${m[1]}` }];
    const n = String(Math.min(Number(query.get("lines") || 400), 5000));
    // the app log: the gNB's own log file in the pod; the console: the pod's output
    const args = query.get("which") === "app"
      ? ["exec", "-n", p.namespace, p.id, "--", "tail", "-n", n, "/var/log/tossi-ran/gnb.log"]
      : ["logs", "-n", p.namespace, p.id, "--tail", n];
    const r = await run("kubectl", [...ctx(), ...args], { maxBuffer: 32 << 20 }).catch((e) => ({ stdout: e.stderr || e.message }));
    return [200, { text: r.stdout }];
  }
  if ((m = /^\/api\/procs\/([a-z0-9.-]+)(\/stop)?$/.exec(path)) && (method === "POST" || method === "DELETE"))
    return [409, { detail: `${m[1]} is a pod of the Helm release ${procOfId(m[1])?.release ?? "?"}: stop it from Deploy, TossiRAN tab` }];
  return [404, { detail: `the TOSSI RAN backend has no ${method} ${path}` }];
}
