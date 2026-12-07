// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// TOSSI NMS mock: a sample TOSSI RAN backend (nms/backend in the OCUDU-RAN tree) for the RAN pages and the RAN tabs.
// It answers the RAN backend's own routes (server.mjs passes /api/ran/<route> here as "/<route>") with the shapes the
// real backend returns: one rfsim gNB with two cells, five UEs (one at the cell edge, one with a weak uplink), alarms,
// logs, rfsim UEs, servers, deploy jobs and the layer agents. Values are made from the clock with a fixed seed, so a
// moment always reads the same; nothing runs between requests. Writes change this sample only, never a network.

import { createHash, randomBytes } from "node:crypto";

const NOW = () => Date.now() / 1000;
const T0 = Math.floor(NOW()); // when the sample started: the world below is placed around it
const REPO = "/home/ran/OCUDU-RAN";
const VAR = `${REPO}/nms/var`;
const EP = "127.0.0.1:8001";
const AMF = "10.10.1.111:38412"; // TossiCore's AMF on the NMS host, as the core pages show it; this RAN runs on 10.10.1.113
const SAMPLE = "sample RAN: nothing was sent to a gNB";

// ---- deterministic noise ------------------------------------------------------------------------------------------

const seeds = new Map();
function seedOf(s) {
  let v = seeds.get(s);
  if (v === undefined) {
    v = 2166136261;
    for (let i = 0; i < s.length; i++) v = Math.imul(v ^ s.charCodeAt(i), 16777619) >>> 0;
    seeds.set(s, v);
  }
  return v;
}
function rnd(key, k) {
  let x = (seedOf(key) ^ Math.imul(k | 0, 0x9e3779b1)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}
const jit = (key, k) => rnd(key, k) * 2 - 1;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const hex = (n) => `0x${n.toString(16).padStart(4, "0")}`;
const pad = (n, w = 2) => String(n).padStart(w, "0");
const on = (iv, t) => iv.some(([a, b]) => t >= a && (b == null || t < b));
const id6 = () => randomBytes(3).toString("hex");
const id12 = () => randomBytes(6).toString("hex");

/** The gNB log's local time: 2026-10-31T13:45:01.123456 */
function logTime(t) {
  const d = new Date(t * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(Math.floor((t % 1) * 1e6), 6)}`;
}
const stamp = (t) => {
  const d = new Date(t * 1000);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
};

// ---- the configured cells and the RAN processes ------------------------------------------------------------------

const CFG_N78 = { pci: 1, band: 78, bw_mhz: 40, scs_khz: 30, dl_arfcn: 632628, dl_mhz: 3489.42, antennas_dl: 1, antennas_ul: 1, plmn: "00101", tac: 1,
  duplex: "TDD", tdd: { pattern: "DDDSU", period_slots: 5, dl_symbols: 6, ul_symbols: 4, default: false } };
const CFG_N41 = { pci: 2, band: 41, bw_mhz: 20, scs_khz: 30, dl_arfcn: 520002, dl_mhz: 2600.01, antennas_dl: 1, antennas_ul: 1, plmn: "00101", tac: 1,
  duplex: "TDD", tdd: { pattern: "DDDDDDSUUU", period_slots: 10, dl_symbols: 8, ul_symbols: 0, default: true } };
// per cell: PRBs, DL and UL slots per one-second report (30 kHz: 2000 slots a second, S counted as DL)
const CELLS = [
  { cfg: CFG_N78, prbs: 106, dlSlots: 1600, ulSlots: 400, off: 0.05 },
  { cfg: CFG_N41, prbs: 51, dlSlots: 1400, ulSlots: 600, off: 0.07 },
];

const INVENTORY = {
  binaries: ["build/apps/gnb/gnb", "build/apps/ocu/ocu", "build/apps/odu/odu", "build_ntn/apps/gnb/gnb"],
  configs: ["configs/cu.yaml", "configs/du_rfsim.yaml", "configs/gnb_liteon_n78.yaml", "configs/gnb_rfsim.yaml", "configs/gnb_rfsim_100mhz.yaml"],
};
const CFG_100 = { ...CFG_N78, bw_mhz: 100, tdd: { ...CFG_N78.tdd } };
const CFG_LITEON = { pci: 3, band: 78, bw_mhz: 100, scs_khz: 30, dl_arfcn: 650000, dl_mhz: 3750, antennas_dl: 4, antennas_ul: 4, plmn: "00101", tac: 1,
  duplex: "TDD", tdd: { pattern: "DDDDDDDSUU", period_slots: 10, dl_symbols: 6, ul_symbols: 4, default: false } };
// what each config talks to (peers_of) and its remote-control endpoint
const CONFIG = {
  "configs/gnb_rfsim.yaml": { endpoint: EP, peers: { amf: AMF, rus: [], sdr: "rfsimulator", cells: [CFG_N78, CFG_N41] } },
  "configs/gnb_rfsim_100mhz.yaml": { endpoint: EP, peers: { amf: AMF, rus: [], sdr: "rfsimulator", cells: [CFG_100] } },
  "configs/gnb_liteon_n78.yaml": { endpoint: "127.0.0.1:8011", peers: { amf: AMF, rus: ["70:b3:d5:e1:5b:81"], sdr: null, cells: [CFG_LITEON] } },
  "configs/du_rfsim.yaml": { endpoint: "127.0.0.1:8012", peers: { amf: null, rus: [], sdr: "rfsimulator", cells: [CFG_N78] } },
  "configs/cu.yaml": { endpoint: "127.0.0.1:8002", peers: { amf: AMF, rus: [], sdr: null, cells: [] } },
};
const APPNAME = { gnb: "gnb", ocu: "cu", ocucp: "cu_cp", ocuup: "cu_up", odu: "du", odu_high: "du_high", odu_low: "du_low" };

const procs = new Map(); // id -> process, in start order
let procSeq = 4;
const servedIv = []; // when an rfsim gNB served the sample cells: [from, to|null]
const linkEver = new Set([EP]);
const linkEndpoints = new Set([EP]); // TOSSI_NMS_ENDPOINTS default, plus every started process's endpoint

function mkProc(id, binary, config, started, opts = {}) {
  const name = binary.split("/").pop();
  const c = CONFIG[config] ?? { endpoint: null, peers: { amf: null, rus: [], sdr: null, cells: [] } };
  const p = {
    id, binary, config, started, name, endpoint: c.endpoint, peers: c.peers, pid: opts.pid ?? 400000 + Number(id) * 1931,
    console: `${VAR}/${name}-${id}-${stamp(started)}.log`, app_log: `/tmp/${APPNAME[name] ?? "gnb"}.log`,
    session: `tossi-${name}-${id}`, stopReq: false, end: opts.end ?? null, why: opts.why ?? "", serves: false, iv: null,
  };
  if (p.endpoint) linkEndpoints.add(p.endpoint);
  procs.set(id, p);
  return p;
}

function pstate(p, t = NOW()) {
  if (p.end && t >= p.end.t) return p.stopReq || p.end.code === 0 ? "stopped" : "failed";
  return p.stopReq ? "stopping" : "running";
}
const alive = (p, t = NOW()) => ["running", "stopping"].includes(pstate(p, t));
const exitCode = (p, t = NOW()) => (p.end && t >= p.end.t ? p.end.code : null);
const served = (t) => on(servedIv, t);
/** when the cells came up for the stretch that serves time t */
const servedSince = (t) => Math.max(...servedIv.filter(([a, b]) => t >= a && (b == null || t < b)).map(([a]) => a));
const linkUp = (ep, t = NOW()) => [...procs.values()].some((p) => p.serves && p.endpoint === ep && alive(p, t) && t >= p.started + 4);

function procView(p, t = NOW()) {
  return {
    id: p.id, binary: p.binary, config: p.config, pid: p.pid, state: pstate(p, t), exit_code: exitCode(p, t), started: p.started,
    endpoint: p.endpoint, console: p.console, app_log: p.app_log, link_up: p.endpoint ? linkUp(p.endpoint, t) : null,
    tmux: p.session, attach: `tmux attach -t ${p.session}`, sudo: true, peers: p.peers,
  };
}

function servesCells(p) {
  p.serves = true;
  p.iv = [p.started + 4, p.end ? p.end.t : null];
  servedIv.push(p.iv);
}

// gNB #3 crashed (SIGABRT) and #4, with the same config, took over: the history shows it, no alarm stays active
const P3 = mkProc("3", "build_ntn/apps/gnb/gnb", "configs/gnb_rfsim.yaml", T0 - 9400, { pid: 398112, end: { t: T0 - 8120, code: 134 } });
servesCells(P3);
const P4 = mkProc("4", "build_ntn/apps/gnb/gnb", "configs/gnb_rfsim.yaml", T0 - 8000, { pid: 412233 });
servesCells(P4);

// ---- UEs ------------------------------------------------------------------------------------------------------------

// every UE is on the core's one slice, 1/010203: SST 1 (below) and this SD, as the gNB config's slice list has it
const SD = 0x010203;
// rnti, DU UE index, cell, slice, the rfsim UE behind it, and what its radio is like
const BASE = [
  { rnti: 0x4601, ue: 0, pci: 1, sim: 1, sst: 1, cqi: 14.0, cqiA: 1.0, snr: 24, dl: 38e6, ul: 9e6, dlb: 0.004, ulb: 0.006, ulbA: 0.3, rsrp: -62, ph: 0.3, iv: [[T0 - 7960, null]] },
  { rnti: 0x4602, ue: 1, pci: 1, sim: 2, sst: 1, cqi: 11.5, cqiA: 1.1, snr: 17, dl: 24e6, ul: 6e6, dlb: 0.018, ulb: 0.028, ulbA: 0.3, rsrp: -71, ph: 1.7, iv: [[T0 - 7952, null]] },
  // at the cell edge: CQI stays at 3-4, so the Low CQI alarm stays up
  { rnti: 0x4603, ue: 2, pci: 1, sim: 3, sst: 1, cqi: 3.3, cqiA: 0.5, snr: 7.5, dl: 4e6, ul: 1.2e6, dlb: 0.06, ulb: 0.055, ulbA: 0.3, rsrp: -94, ph: 2.9, edge: true, iv: [[T0 - 7944, null]] },
  // weak uplink: UL BLER 11-16 %, a major alarm; it lost the link once (RLF) and came back
  { rnti: 0x4604, ue: 3, pci: 2, sim: 4, sst: 1, cqi: 9.2, cqiA: 1.0, snr: 11, dl: 12e6, ul: 3.5e6, dlb: 0.03, ulb: 0.135, ulbA: 0.18, rsrp: -83, ph: 4.1, edge: true,
    iv: [[T0 - 7936, T0 - 1525], [T0 - 1500, null]] },
  { rnti: 0x4605, ue: 4, pci: 2, sim: 5, sst: 1, cqi: 12.4, cqiA: 1.0, snr: 19, dl: 16e6, ul: 4e6, dlb: 0.01, ulb: 0.02, ulbA: 0.3, rsrp: -68, ph: 5.3, iv: [[T0 - 7928, null]] },
  // left six minutes before the sample started
  { rnti: 0x4600, ue: 9, pci: 1, sst: 1, cqi: 12, cqiA: 1, snr: 18, dl: 9e6, ul: 2e6, dlb: 0.02, ulb: 0.03, ulbA: 0.3, rsrp: -73, ph: 6.1, iv: [[T0 - 2900, T0 - 360]] },
];

// a UE that comes and goes on PCI 2: attached 7 of every 20 minutes, a new RNTI each time
const VISIT = 1200, STAY = 420;
const visitors = new Map();
function visitor(c) {
  let u = visitors.get(c);
  if (!u) {
    const m = ((c % 8) + 8) % 8, a = T0 + c * VISIT - 300;
    u = { rnti: 0x4610 + m, ue: 10 + m, pci: 2, sst: 1, cqi: 10.5, cqiA: 1.2, snr: 15, dl: 7e6, ul: 2e6, dlb: 0.02, ulb: 0.03, ulbA: 0.3, rsrp: -76, ph: c * 0.7, iv: [[a, a + STAY]], visitor: c };
    visitors.set(c, u);
    if (visitors.size > 16) visitors.delete(Math.min(...visitors.keys()));
  }
  return u;
}
// the simulated UEs the sample has no radio for (one added on the UE simulator, ue6, ue7): each gets one when it
// attaches (simAttach), so its cell reports it as it reports any attached UE
const simRadios = [];
/** every UE the sample has had in [a, b] */
function allUes(a, b) {
  const out = [...BASE, ...simRadios];
  for (let c = Math.floor((a - T0 + 300) / VISIT) - 1; c <= Math.floor((b - T0 + 300) / VISIT); c++) out.push(visitor(c));
  return out.filter((u) => u.iv.some(([x, y]) => x <= b && (y == null || y > a)));
}
const ueOn = (u, t) => on(u.iv, t) && served(t);

// ---- scheduler reports (one per cell per second) -------------------------------------------------------------------

function ueReport(u, k) {
  const n = (key) => jit(`${u.rnti}/${key}`, k);
  const s = (p) => Math.sin(k / p + u.ph);
  const cqi = clamp(Math.round(u.cqi + u.cqiA * s(41) + 0.4 * n("cqi")), 1, 15);
  const snr = r1(u.snr + 2.2 * s(29) + 1.2 * n("snr"));
  const load = clamp(0.72 + 0.22 * s(67) + 0.08 * n("load"), 0.05, 1.2);
  const dl_brate = Math.round(u.dl * load);
  const ul_brate = Math.round(u.ul * clamp(0.75 + 0.2 * s(53) + 0.08 * n("ul"), 0.05, 1.2));
  const dlTb = 200 + Math.round(dl_brate / 30000), ulTb = 100 + Math.round(ul_brate / 15000);
  const dlb = clamp(u.dlb * (1 + 0.35 * s(31)) + 0.005 * n("dlb"), 0, 0.5);
  const ulb = clamp(u.ulb * (1 + u.ulbA * s(37)) + 0.004 * n("ulb"), 0, 0.5);
  const dl_nof_nok = Math.round(dlTb * dlb), ul_nof_nok = Math.round(ulTb * ulb);
  const dl_mcs = clamp(Math.round(cqi * 1.85 - 1 + n("dmcs")), 0, 27);
  const ul_mcs = clamp(Math.round(snr * 0.95 + n("umcs")), 0, 27);
  const cell = CELLS.find((c) => c.cfg.pci === u.pci);
  const dlUsed = Math.round(dl_brate / (144 * Math.max(0.3, (dl_mcs / 27) * 5.5)));
  const ulUsed = Math.round(ul_brate / (144 * Math.max(0.3, (ul_mcs / 27) * 4.5)));
  const bler = (ok, nok) => (ok + nok >= 20 ? nok / (ok + nok) : null);
  const r = {
    pci: u.pci, rnti: u.rnti, ue: u.ue, sst: u.sst, sd: SD, cqi, dl_ri: 1, ul_ri: 1, dl_mcs, dl_brate, dl_nof_ok: dlTb - dl_nof_nok, dl_nof_nok,
    dl_bs: Math.max(0, Math.round((dl_brate / 8) * 0.012 * (1 + 0.5 * n("dbs")))), pusch_snr_db: snr, pucch_snr_db: r1(snr + 3 + n("pucch")),
    pusch_rsrp_db: r1(u.rsrp + 1.5 * s(19) + 0.6 * n("rsrp")), ul_mcs, ul_brate, ul_nof_ok: ulTb - ul_nof_nok, ul_nof_nok,
    bsr: Math.max(0, Math.round((ul_brate / 8) * 0.02 * (1 + 0.6 * n("bsr")))), ta_ns: Math.round(260 + 130 * s(97) + 30 * n("ta")),
    last_phr: Math.round(clamp(30 + (u.rsrp + 60) / 1.5 + 2 * n("phr"), -20, 40)), // the weaker the path, the less headroom
    tot_pdsch_prbs_used: Math.min(dlUsed, cell.prbs * cell.dlSlots), tot_pusch_prbs_used: Math.min(ulUsed, cell.prbs * cell.ulSlots),
    avg_crc_delay: r2(4.4 + 0.3 * n("crc")), avg_pusch_harq_delay: r2(4 + 0.2 * n("ph")), avg_pucch_harq_delay: r2(3.2 + 0.3 * n("pd")),
    avg_sr_to_pusch_delay: r2(6 + (u.edge ? 2.5 : 0) + n("sr")), avg_ce_delay: r2(2 + 0.4 * n("ce")),
    nof_pucch_f0f1_invalid_harqs: u.edge ? Math.max(0, Math.round(1.2 + 2 * n("inv"))) : 0, nof_pucch_f2f3f4_invalid_harqs: 0,
    nof_pusch_invalid_harqs: u.edge && rnd(`${u.rnti}/pinv`, k) > 0.85 ? 1 : 0,
  };
  r.dl_bler = bler(r.dl_nof_ok, r.dl_nof_nok);
  r.ul_bler = bler(r.ul_nof_ok, r.ul_nof_nok);
  return r;
}

const reports = new Map();
/** One cell's scheduler report for second k: cell_metrics and ue_list, as remote control sends them. */
function cellReport(cell, k) {
  const key = `${cell.cfg.pci}/${k}`;
  let r = reports.get(key);
  if (r) return r;
  const pci = cell.cfg.pci;
  const n = (x) => jit(`cell${pci}/${x}`, k);
  const s = (p) => Math.sin(k / p + pci);
  const ues = allUes(k, k).filter((u) => u.pci === pci && ueOn(u, k)).map((u) => ueReport(u, k));
  // the scheduler hands out at most the PRBs the cell has in each direction: when its UEs ask for more, each gets its
  // share, so the cell's PRB usage never passes 100 % (as its per-slot counts never pass its PRBs)
  for (const [key, cap] of [["tot_pdsch_prbs_used", cell.prbs * cell.dlSlots], ["tot_pusch_prbs_used", cell.prbs * cell.ulSlots]]) {
    const asked = ues.reduce((a, u) => a + u[key], 0);
    if (asked > cap) for (const u of ues) u[key] = Math.floor((u[key] * cap) / asked);
  }
  const dlUsed = ues.reduce((a, u) => a + u.tot_pdsch_prbs_used, 0), ulUsed = ues.reduce((a, u) => a + u.tot_pusch_prbs_used, 0);
  const pattern = cell.cfg.tdd.pattern;
  const perDl = dlUsed / Math.max(1, cell.dlSlots), perUl = ulUsed / Math.max(1, cell.ulSlots);
  const lat = 85 + (pci === 2 ? 35 : 0) + 25 * s(17) + 10 * n("lat");
  const maxLat = Math.round(lat * 2.6 + 60 * Math.max(0, s(11)) + 40 * rnd(`cell${pci}/max`, k) + (pci === 2 && rnd(`cell${pci}/spike`, k) > 0.86 ? 160 : 0));
  const hist = Array.from({ length: 10 }, (_, i) => Math.round(2000 * Math.exp(-((i * 50 + 25 - lat) ** 2) / 4200) * (0.9 + 0.2 * rnd(`cell${pci}/h${i}`, k))));
  if (maxLat >= 400) hist[8] += 1 + Math.round(2 * rnd(`cell${pci}/h8`, k));
  const prach = rnd(`cell${pci}/prach`, k) > 0.93 ? 1 : 0;
  const cm = {
    pci, nof_prbs: cell.prbs, nof_dl_slots: cell.dlSlots, nof_ul_slots: cell.ulSlots, average_latency: Math.round(lat), max_latency: maxLat,
    latency_histogram: hist, total_prach_preambles: prach, two_step_prachs_detected: 0, avg_prach_delay: prach ? r1(3 + n("pd")) : 0,
    msg3_nof_ok: prach, msg3_nof_nok: 0, nof_conres_timer_expired: 0, nof_conres_ce_never_acked: 0,
    late_dl_harqs: pci === 2 && rnd(`cell${pci}/ldh`, k) > 0.9 ? 1 : 0, late_ul_harqs: 0,
    failed_dl_pdcch: rnd(`cell${pci}/fdp`, k) > 0.95 ? 1 : 0, failed_ul_pdcch: pci === 2 && rnd(`cell${pci}/fup`, k) > 0.9 ? 1 : 0,
    failed_common_dl_pdcch: 0, failed_common_ul_pdcch: 0,
    nof_failed_uci_allocs: pci === 2 && rnd(`cell${pci}/uci`, k) > 0.88 ? 1 : 0, failed_fallback_uci_allocs: 0,
    pucch_tot_rb_usage_avg: r2(1.2 + 0.25 * ues.length + 0.2 * n("pucch")), error_indication_count: 0,
    // average PRBs per slot at each index of the TDD period
    pdsch_prbs_used_per_tdd_slot_idx: [...pattern].map((c, i) => (c === "U" ? 0 : Math.min(cell.prbs, Math.round(perDl * (c === "S" ? 0.55 : 1) * (0.94 + 0.12 * rnd(`cell${pci}/d${i}`, k)))))),
    pusch_prbs_used_per_tdd_slot_idx: [...pattern].map((c, i) => (c === "U" ? Math.min(cell.prbs, Math.round(perUl * (0.94 + 0.12 * rnd(`cell${pci}/u${i}`, k)))) : 0)),
  };
  r = { t: k + cell.off, cm, ues };
  reports.set(key, r);
  if (reports.size > 2400) for (const x of [...reports.keys()].slice(0, 600)) reports.delete(x);
  return r;
}

const bler = (ok, nok) => (ok + nok >= 20 ? nok / (ok + nok) : null);
/** ran.Cells.ingest: one history sample of a cell from its report */
function sampleOf(r, cell) {
  const { cm, ues } = r;
  const tot = (key) => ues.reduce((a, u) => a + (u[key] || 0), 0);
  const avg = (key) => (ues.length ? ues.reduce((a, u) => a + u[key], 0) / ues.length : null);
  const pct = (used, slots) => (cell.prbs * cm[slots] ? r1((100 * used) / (cell.prbs * cm[slots])) : null);
  return {
    t: r.t, dl: tot("dl_brate"), ul: tot("ul_brate"), ues: ues.length,
    dl_prb: pct(tot("tot_pdsch_prbs_used"), "nof_dl_slots"), ul_prb: pct(tot("tot_pusch_prbs_used"), "nof_ul_slots"),
    dl_bler: bler(tot("dl_nof_ok"), tot("dl_nof_nok")), ul_bler: bler(tot("ul_nof_ok"), tot("ul_nof_nok")),
    cqi: avg("cqi"), snr: avg("pusch_snr_db"), dl_mcs: avg("dl_mcs"), ul_mcs: avg("ul_mcs"),
    lat_avg: cm.average_latency, lat_max: cm.max_latency, prach: cm.total_prach_preambles, late_dl: cm.late_dl_harqs, late_ul: cm.late_ul_harqs,
    pdcch_fail: cm.failed_dl_pdcch + cm.failed_ul_pdcch, uci_fail: cm.nof_failed_uci_allocs, msg3_ok: cm.msg3_nof_ok, msg3_nok: cm.msg3_nof_nok,
    pucch_rb: cm.pucch_tot_rb_usage_avg, err_ind: cm.error_indication_count, dl_bs: tot("dl_bs"), bsr: tot("bsr"),
  };
}

/** the last second a report came in (now, or when the gNB stopped) */
function lastReport(t = NOW()) {
  const k = Math.floor(t);
  if (served(k)) return k;
  const ends = servedIv.map(([, b]) => b).filter((b) => b != null && b <= t);
  return ends.length ? Math.floor(Math.max(...ends) - 0.001) : null;
}

const HISTORY = 300;
function cellsSnapshot(t = NOW()) {
  const kl = lastReport(t);
  if (kl == null) return [];
  return CELLS.map((cell) => {
    const hist = [];
    for (let k = kl; k > kl - 3600 && hist.length < HISTORY; k--) if (served(k)) hist.push(sampleOf(cellReport(cell, k), cell));
    hist.reverse();
    const r = cellReport(cell, kl);
    return {
      endpoint: EP, pci: cell.cfg.pci, history: hist, ts: r.t, metrics: r.cm, ues: r.ues,
      dl_bps: r.ues.reduce((a, u) => a + u.dl_brate, 0), ul_bps: r.ues.reduce((a, u) => a + u.ul_brate, 0),
      stale: t - r.t > 5, config: cellConfig(EP, cell.cfg.pci, t),
    };
  });
}

function cellConfig(ep, pci, t = NOW()) {
  for (const p of procs.values())
    if (p.endpoint === ep && alive(p, t)) {
      const cells = p.peers.cells || [];
      return cells.find((c) => c.pci === pci) ?? (cells.length === 1 ? cells[0] : null);
    }
  return null;
}

// ---- alarms and events ----------------------------------------------------------------------------------------------

const BLER_MAX = 0.1, CQI_MIN = 5, SNR_MIN_DB = 3.0;
const alarms = { active: new Map(), history: [], seq: 0 };
function remember(a) {
  const h = alarms.history;
  let i = 0;
  while (i < h.length && h[i].raised > a.raised) i++;
  h.splice(i, 0, a);
  if (h.length > 1000) h.length = 1000;
}
function raise(kind, severity, source, text, t) {
  const a = { id: ++alarms.seq, kind, severity, source, text, raised: t, cleared: null, count: 1 };
  remember(a);
  return a;
}
function setAlarm(key, cond, severity, source, text, t = NOW()) {
  if (cond && !alarms.active.has(key)) alarms.active.set(key, raise("alarm", severity, source, text, t));
  else if (!cond && alarms.active.has(key)) {
    alarms.active.get(key).cleared = t;
    alarms.active.delete(key);
  }
}
function event(severity, source, text, t = NOW(), count = 1) {
  const last = alarms.history[0];
  if (last && last.kind === "event" && last.source === source && last.text === text && last.raised <= t) {
    last.count += count;
    last.raised = t;
    return last;
  }
  const a = raise("event", severity, source, text, t);
  a.cleared = a.raised;
  a.count = count;
  return a;
}
/** an alarm that came and went before the sample started */
function past(severity, source, text, raised, cleared) {
  const a = raise("alarm", severity, source, text, raised);
  a.cleared = cleared;
}

// what happened before the sample started, oldest first
event("major", "deploy liteon-7.2", "check: failed", T0 - 11000);
event("info", "deploy rfsim-multi-ue", "all: ok", T0 - 9394);
event("info", "gnb #3", "Started with configs/gnb_rfsim.yaml", T0 - 9400);
event("minor", "gnb #3", "Assertion failed: h_id < MAX_NOF_HARQS (ul_harq_manager.cpp:218)", T0 - 8124);
past("critical", "gnb #3", "Process exited with code 134", T0 - 8120, T0 - 8000);
past("critical", EP, "Remote control unreachable", T0 - 8118, T0 - 7996);
event("info", "gnb #4", "Started with configs/gnb_rfsim.yaml", T0 - 8000);
past("major", "PCI 2 · RNTI 0x4604", "High UL BLER 12.4 %", T0 - 7930, T0 - 1525);
past("minor", "PCI 1 · RNTI 0x4602", "Low PUSCH SNR 2.6 dB", T0 - 5400, T0 - 5330);
event("minor", "gnb #4", "ue=3 rnti=0x4604: PUCCH F1 HARQ-ACK not detected (3 consecutive)", T0 - 1540, 37);
event("major", "gnb #4", "RLF: [CU-UEMNG] [W] ue=3 c-rnti=0x4604: Radio Link Failure detected (RLC max retransmissions)", T0 - 1527);

/** ran.Procs.tick + Cells._check + Links._set: bring alarms in line with the sample at time t */
let ticked = 0;
function tick(t = NOW()) {
  if (t - ticked < 0.5) return;
  const first = ticked === 0;
  ticked = t;
  for (const p of procs.values()) {
    if (p.end && t >= p.end.t && !p.ended) {
      p.ended = true;
      if (p.iv && p.iv[1] == null) p.iv[1] = p.end.t;
    }
    const st = pstate(p, t);
    // a failure is history once a process (same config or endpoint) was started after it ended, in its place, whatever
    // became of that one since: stopped, or crashed in turn (its own crash is then the alarm). A start that failed beside
    // an older process still running (a second gNB on a busy rfsim port) began before that one ended: it replaces nothing,
    // and its own failure stays an alarm
    const repl = !!p.end && [...procs.values()].some((q) => q !== p && q.started >= p.end.t && (q.config === p.config || (p.endpoint && q.endpoint === p.endpoint)));
    setAlarm(`proc/${p.id}`, st === "failed" && !repl, "critical", `${p.name} #${p.id}`, `Process exited with code ${exitCode(p, t)}`, p.end?.t ?? t);
  }
  for (const ep of linkEndpoints) {
    const up = linkUp(ep, t);
    if (up) linkEver.add(ep);
    setAlarm(`link/${ep}`, !up && linkEver.has(ep), "critical", ep, "Remote control unreachable", t);
  }
  for (const j of jobs.values()) jobView(j, t); // a finished job leaves an event
  agentsTick(t);
  simAttach(t);
  const k = Math.floor(t);
  if (!served(k)) return; // no reports: alarms stay as they were, like the real backend
  for (const cell of CELLS) {
    const pci = cell.cfg.pci, prefix = `ue/${EP}/${pci}/`, raised = new Set();
    for (const u of cellReport(cell, k).ues) {
      const base = allUes(k, k).find((x) => x.rnti === u.rnti);
      const since = first && base ? Math.max(...base.iv.map(([a]) => a).filter((a) => a <= t)) + 3 : t;
      const src = `PCI ${pci} · RNTI ${hex(u.rnti)}`;
      for (const [name, cond, sev, text] of [
        ["dl_bler", u.dl_bler != null && u.dl_bler > BLER_MAX, "major", `High DL BLER ${(100 * (u.dl_bler ?? 0)).toFixed(1)} %`],
        ["ul_bler", u.ul_bler != null && u.ul_bler > BLER_MAX, "major", `High UL BLER ${(100 * (u.ul_bler ?? 0)).toFixed(1)} %`],
        ["cqi", u.cqi > 0 && u.cqi < CQI_MIN, "minor", `Low CQI ${u.cqi}`],
        ["snr", u.pusch_snr_db < SNR_MIN_DB, "minor", `Low PUSCH SNR ${u.pusch_snr_db} dB`],
      ]) {
        const key = `${prefix}${u.rnti}/${name}`;
        setAlarm(key, cond, sev, src, text, since);
        if (cond) raised.add(key);
      }
    }
    for (const key of [...alarms.active.keys()]) if (key.startsWith(prefix) && !raised.has(key)) setAlarm(key, false, "", "", "", t);
  }
}

// ---- log lines ------------------------------------------------------------------------------------------------------

const line = (t, tag, level, text) => ({ t, tag, level, text });

/** The signalling of one attach, as the gNB application log writes it at info level. */
function attachLines(u, s) {
  const n = u.ue, rx = hex(u.rnti), amf = n + 1;
  const seq = [
    ["DU-MNG", "I", `ue=${n} rnti=${rx} proc="UE Create": Procedure started...`],
    ["RRC", "I", `ue=${n} c-rnti=${rx}: CCCH UL rrcSetupRequest`],
    ["DU-F1", "I", `ue=${n} Tx PDU du_ue=${n} cu_ue=-: InitialULRRCMessageTransfer`],
    ["CU-CP", "I", `ue=${n} c-rnti=${rx} pci=${u.pci}: UE created`],
    ["CU-CP-F1", "I", `ue=${n} Tx PDU du_ue=${n} cu_ue=${n}: DLRRCMessageTransfer`],
    ["RRC", "I", `ue=${n} c-rnti=${rx}: CCCH DL rrcSetup`],
    ["DU-MNG", "I", `ue=${n} rnti=${rx} proc="UE Create": Procedure finished successfully.`],
    ["RRC", "I", `ue=${n} c-rnti=${rx}: DCCH UL rrcSetupComplete`],
    ["NGAP", "I", `Tx PDU ue=${n} ran_ue=${n} amf_ue=-: InitialUEMessage`],
    ["NGAP", "I", `Rx PDU ue=${n} ran_ue=${n} amf_ue=${amf}: DownlinkNASTransport`],
    ["RRC", "I", `ue=${n} c-rnti=${rx}: DCCH DL dlInformationTransfer`],
    ["RRC", "I", `ue=${n} c-rnti=${rx}: DCCH UL ulInformationTransfer`],
    ["NGAP", "I", `Tx PDU ue=${n} ran_ue=${n} amf_ue=${amf}: UplinkNASTransport`],
    ["NGAP", "I", `Rx PDU ue=${n} ran_ue=${n} amf_ue=${amf}: DownlinkNASTransport`],
    ["RRC", "I", `ue=${n} c-rnti=${rx}: DCCH DL dlInformationTransfer`],
    ["RRC", "I", `ue=${n} c-rnti=${rx}: DCCH UL ulInformationTransfer`],
    ["NGAP", "I", `Tx PDU ue=${n} ran_ue=${n} amf_ue=${amf}: UplinkNASTransport`],
    ["NGAP", "I", `Rx PDU ue=${n} ran_ue=${n} amf_ue=${amf}: InitialContextSetupRequest`],
    ["CU-CP-F1", "I", `ue=${n} Tx PDU du_ue=${n} cu_ue=${n}: UEContextSetupRequest`],
    ["DU-F1", "I", `ue=${n} Tx PDU du_ue=${n} cu_ue=${n}: UEContextSetupResponse`],
    ["RRC", "I", `ue=${n} c-rnti=${rx}: DCCH DL securityModeCommand`],
    ["RRC", "I", `ue=${n} c-rnti=${rx}: DCCH UL securityModeComplete`],
    ["RRC", "I", `ue=${n} c-rnti=${rx}: DCCH DL ueCapabilityEnquiry`],
    ["RRC", "I", `ue=${n} c-rnti=${rx}: DCCH UL ueCapabilityInformation`],
    ["RRC", "I", `ue=${n} c-rnti=${rx}: DCCH DL rrcReconfiguration`],
    ["RRC", "I", `ue=${n} c-rnti=${rx}: DCCH UL rrcReconfigurationComplete`],
    ["CU-UEMNG", "I", `ue=${n} proc="Initial Context Setup": Procedure finished successfully`],
    ["NGAP", "I", `Tx PDU ue=${n} ran_ue=${n} amf_ue=${amf}: InitialContextSetupResponse`],
    ["NGAP", "I", `Rx PDU ue=${n} ran_ue=${n} amf_ue=${amf}: PDUSessionResourceSetupRequest`],
    ["CU-CP-E1", "I", `ue=${n} Tx PDU cu_cp_ue=${n} cu_up_ue=-: BearerContextSetupRequest`],
    ["CU-UP-E1", "I", `ue=${n} Tx PDU cu_cp_ue=${n} cu_up_ue=${n}: BearerContextSetupResponse`],
    ["CU-CP-F1", "I", `ue=${n} Tx PDU du_ue=${n} cu_ue=${n}: UEContextModificationRequest`],
    ["DU-F1", "I", `ue=${n} Tx PDU du_ue=${n} cu_ue=${n}: UEContextModificationResponse`],
    ["CU-CP-E1", "I", `ue=${n} Tx PDU cu_cp_ue=${n} cu_up_ue=${n}: BearerContextModificationRequest`],
    ["CU-UP-E1", "I", `ue=${n} Tx PDU cu_cp_ue=${n} cu_up_ue=${n}: BearerContextModificationResponse`],
    ["RRC", "I", `ue=${n} c-rnti=${rx}: DCCH DL rrcReconfiguration`],
    ["RRC", "I", `ue=${n} c-rnti=${rx}: DCCH UL rrcReconfigurationComplete`],
    ["CU-UEMNG", "I", `ue=${n} proc="PDU Session Resource Setup": Procedure finished successfully`],
    ["NGAP", "I", `Tx PDU ue=${n} ran_ue=${n} amf_ue=${amf}: PDUSessionResourceSetupResponse`],
  ];
  return seq.map(([tag, lvl, text], i) => line(s + 0.004 + i * 0.0131 + 0.0007 * rnd(`${u.rnti}/a${i}`, Math.floor(s)), tag, lvl, text));
}

/** How a UE's stay ends: an RLF for the weak-uplink UE, a release otherwise. */
function leaveLines(u, e) {
  const n = u.ue, rx = hex(u.rnti), amf = n + 1;
  const rlf = u.rnti === 0x4604;
  const seq = [
    ...(rlf
      ? [["RLC", "W", `ue=${n} drb=1: max retransmissions reached`], ["CU-UEMNG", "W", `ue=${n} c-rnti=${rx}: Radio Link Failure detected (RLC max retransmissions)`]]
      : [["RRC", "I", `ue=${n} c-rnti=${rx}: DCCH UL ulInformationTransfer`]]),
    ["NGAP", "I", `Tx PDU ue=${n} ran_ue=${n} amf_ue=${amf}: UEContextReleaseRequest`],
    ["NGAP", "I", `Rx PDU ue=${n} ran_ue=${n} amf_ue=${amf}: UEContextReleaseCommand`],
    ["CU-CP-F1", "I", `ue=${n} Tx PDU du_ue=${n} cu_ue=${n}: UEContextReleaseCommand`],
    ["DU-F1", "I", `ue=${n} Tx PDU du_ue=${n} cu_ue=${n}: UEContextReleaseComplete`],
    ["CU-UEMNG", "I", `ue=${n} proc="UE Context Release": Procedure finished successfully`],
    ["DU-MNG", "I", `ue=${n} rnti=${rx}: UE removed`],
  ];
  return seq.map(([tag, lvl, text], i) => line(e - 0.3 + i * 0.04, tag, lvl, text));
}

/** What one UE adds to the log in second k while it is attached. */
function ueLinesAt(u, k) {
  const out = [], n = u.ue, rx = hex(u.rnti), r = (x) => rnd(`${u.rnti}/log/${x}`, k);
  if ((k + n) % 10 === 0) {
    const x = ueReport(u, k);
    out.push(line(k + 0.31, "SCHED", "I", `ue=${n} rnti=${rx}: dl_brate=${(x.dl_brate / 1e6).toFixed(1)}M ul_brate=${(x.ul_brate / 1e6).toFixed(1)}M cqi=${x.cqi} dl_mcs=${x.dl_mcs} ul_mcs=${x.ul_mcs} pusch_snr=${x.pusch_snr_db}`));
  }
  if (u.edge && r("pucch") > 0.86) out.push(line(k + 0.52, "PHY", "W", `ue=${n} rnti=${rx}: PUCCH F1 HARQ-ACK not detected`));
  if (u.rnti === 0x4604 && r("rlc") > 0.93) out.push(line(k + 0.61, "RLC", "W", `ue=${n} drb=1: retransmitting PDU sn=${Math.floor(r("sn") * 4096)} (retx ${1 + Math.floor(r("rx") * 3)})`));
  if (r("dbg") > 0.55) out.push(line(k + 0.17, "MAC", "D", `ue=${n} rnti=${rx}: UL BSR lcg=1 bytes=${Math.round(r("b") * 40000)}`));
  if (u.rnti === 0x4604 && r("err") > 0.995) out.push(line(k + 0.73, "SCHED", "E", `ue=${n} rnti=${rx}: UL HARQ h_id=${Math.floor(r("h") * 16)} discarded after max retransmissions`));
  return out;
}

/** What the gNB itself writes in second k (not about one UE). */
function gnbLinesAt(k) {
  const out = [], r = (x) => rnd(`gnb/log/${x}`, k);
  if (k % 30 === 0) out.push(line(k + 0.02, "METRICS", "I", `Cell pci=1 PRBs=106 UEs=${cellReport(CELLS[0], k).ues.length} · pci=2 PRBs=51 UEs=${cellReport(CELLS[1], k).ues.length}`));
  if (k % 60 === 7) out.push(line(k + 0.4, "NGAP", "D", "AMF association alive: SCTP heartbeat ack"));
  if (r("slot") > 0.3) out.push(line(k + 0.08, "SCHED", "D", `Slot=${k % 1024}.${Math.floor(r("sl") * 20)}: DL PRBs=[0..${20 + Math.floor(r("p") * 86)}) UL PRBs=[0..${Math.floor(r("q") * 50)})`));
  if (r("rlcw") > 0.995) out.push(line(k + 0.9, "GNB", "W", "Late DL slot indication: the radio is falling behind"));
  return out;
}

// the lines of one second, kept once the second is over (a UE that stops now still adds its release lines)
const logCache = new Map();
function gnbSecond(k) {
  const hit = logCache.get(k);
  if (hit) return hit;
  const out = [];
  if (served(k)) {
    out.push(...gnbLinesAt(k));
    for (const u of allUes(k, k + 1)) {
      for (const [s, e] of u.iv) {
        if (Math.floor(s) === k) out.push(...attachLines(u, s));
        if (e != null && Math.floor(e) === k) out.push(...leaveLines(u, e));
      }
      if (ueOn(u, k) && !u.iv.some(([s]) => Math.floor(s) === k)) out.push(...ueLinesAt(u, k));
    }
  }
  if (k < Math.floor(NOW())) {
    logCache.set(k, out);
    if (logCache.size > 2600) for (const x of [...logCache.keys()].slice(0, 600)) logCache.delete(x);
  }
  return out;
}
/** Every line of the gNB application log in [a, b), oldest first. */
function gnbLog(a, b) {
  const out = [];
  for (let k = Math.floor(a) - 1; k < b; k++) for (const l of gnbSecond(k)) if (l.t >= a && l.t < b) out.push(l);
  return out.sort((x, y) => x.t - y.t);
}

const entry = (l) => ({ t: logTime(l.t), layer: l.tag, level: l.level, text: l.text });
const asText = (l) => `${logTime(l.t)} [${l.tag.padEnd(8)}] [${l.level}] ${l.text}`;
const latestAttach = (u, t) => {
  const starts = u.iv.map(([a]) => a).filter((a) => a <= t);
  return starts.length ? Math.max(...starts) : null;
};

// logs.flow_event: one signalling line as a message between two nodes, or a note on one
const LANES = ["UE", "DU", "CU-CP", "CU-UP", "AMF"];
const LANE_OF_TAG = { RRC: "CU-CP", NGAP: "CU-CP", "CU-CP": "CU-CP", "CU-UEMNG": "CU-CP", "CU-CP-F1": "CU-CP", "CU-CP-E1": "CU-CP", "DU-MNG": "DU", "DU-F1": "DU", MAC: "DU", DU: "DU", "CU-UP": "CU-UP", "CU-UP-E1": "CU-UP" };
const TX = { "DU-F1": ["DU", "CU-CP", "F1AP"], "CU-CP-F1": ["CU-CP", "DU", "F1AP"], "CU-CP-E1": ["CU-CP", "CU-UP", "E1AP"], "CU-UP-E1": ["CU-UP", "CU-CP", "E1AP"] };
const SIG_TAGS = new Set(["RRC", "NGAP", "DU-F1", "CU-CP-F1", "CU-CP-E1", "CU-UP-E1", "CU-CP", "CU-UEMNG", "DU-MNG", "DU", "CU-UP"]);
function flowEvent(l) {
  const t = logTime(l.t), tag = l.tag, text = l.text, level = l.level;
  const base = { t, level, line: asText(l).slice(0, 240) };
  let m = tag === "RRC" ? text.match(/\b(CCCH|DCCH|BCCH)\s+(UL|DL)\s+(\w+)/) : null;
  if (m) return { ...base, kind: "msg", proto: "RRC", msg: m[3], from: m[2] === "UL" ? "UE" : "CU-CP", to: m[2] === "UL" ? "CU-CP" : "UE" };
  if (tag === "NGAP" && (m = text.match(/^(Tx|Rx) PDU .*?:\s*(\w+)\s*$/)))
    return { ...base, kind: "msg", proto: "NGAP", msg: m[2], ...(m[1] === "Tx" ? { from: "CU-CP", to: "AMF" } : { from: "AMF", to: "CU-CP" }) };
  if (TX[tag] && /\bTx PDU\b/.test(text)) {
    const [from, to, proto] = TX[tag];
    return { ...base, kind: "msg", proto, msg: text.match(/(\w+)\s*$/)[1], from, to };
  }
  if (TX[tag] && /\bRx PDU\b/.test(text)) return null;
  const lane = LANE_OF_TAG[tag] ?? "CU-CP";
  m = text.match(/(?:proc=)?"([^"]+)"\s*:?\s*(?:Procedure\s+)?(finished successfully|failed|finished with failure|timed out)/);
  if (m) return { ...base, kind: "note", lane, msg: `${m[1]}: ${m[2]}`, ok: m[2] === "finished successfully" };
  if (level === "W" || level === "E" || /UE created|Created new|removed|Removed|released|Radio Link Failure|\bRLF\b/.test(text))
    return { ...base, kind: "note", lane, msg: (text.replace(/^(ue=\d+\s*)?(\S+=\S+\s*)*:?\s*/, "") || text).slice(0, 120), ok: level !== "W" && level !== "E" && !text.includes("Failure") };
  return null;
}

// ---- telemetry (the remote-control JSON messages per layer) ---------------------------------------------------------

const f = (v, d = 1) => (typeof v === "number" ? v.toFixed(d) : "—");
const mb = (bps) => f((bps || 0) / 1e6, 1);
const pc = (x) => (typeof x === "number" ? `${(100 * x).toFixed(1)} %` : "—");
const bl = (ok, nok) => (ok + nok ? nok / (ok + nok) : null);

function rlcMsg(u, k) {
  const x = ueReport(u, k), r = (s) => rnd(`${u.rnti}/rlc/${s}`, k);
  const sdus = Math.max(1, Math.round(x.dl_brate / 8 / 1400));
  const drops = u.rnti === 0x4604 && r("d") > 0.8 ? 1 + Math.floor(r("dn") * 3) : 0;
  const lost = u.edge && r("l") > 0.85 ? 1 : 0;
  return { ue_id: u.ue, drb_id: 1, tx: { num_sdus: sdus, num_dropped_sdus: drops, num_discarded_sdus: 0, sum_sdu_latency_us: Math.round(sdus * (420 + (u.edge ? 380 : 0) + 120 * r("lat"))) },
    rx: { num_pdus: Math.max(1, Math.round(x.ul_brate / 8 / 1200)), num_lost_pdus: lost } };
}

function measReport(u, k) {
  const r = (s) => jit(`${u.rnti}/meas/${s}`, k);
  const rsrp = r1(u.rsrp - 18 + 1.2 * r("p")), other = u.pci === 1 ? 2 : 1;
  return { rnti: u.rnti, serving_pci: u.pci, serving: [{ pci: u.pci, ssb_rsrp_dbm: rsrp, ssb_rsrq_db: r1(-10.5 - (u.edge ? 4 : 0) + r("q")), ssb_sinr_db: r1(u.snr - 2 + r("s")) }],
    best_neigh: [{ pci: other, ssb_rsrp_dbm: r1(rsrp - (u.edge ? 2.5 : 14) + r("n")) }] };
}

/** logs.records: the display records of every message of `layer` in second k */
function telemetryAt(layer, k, ues) {
  if (!served(k)) return [];
  const base = (t) => ({ t, endpoint: EP, layer });
  const on_ = ues.filter((u) => ueOn(u, k));
  if (layer === "mac") {
    const out = [];
    for (const cell of CELLS) {
      const r = cellReport(cell, k), cm = r.cm, b = base(r.t);
      out.push({ ...b, kind: "cell", summary: `PCI ${cm.pci} · ${r.ues.length} UE · PRB ${cm.nof_prbs} · sched latency ${f(cm.average_latency, 0)}/${f(cm.max_latency, 0)} us · late HARQ ${cm.late_dl_harqs}/${cm.late_ul_harqs} · PRACH ${cm.total_prach_preambles}`, data: cm });
      for (const u of r.ues)
        out.push({ ...b, kind: "ue", rnti: u.rnti, ue: u.ue, summary: `RNTI ${hex(u.rnti)} · CQI ${u.cqi} · MCS ${u.dl_mcs}/${u.ul_mcs} · DL ${mb(u.dl_brate)} UL ${mb(u.ul_brate)} Mbps · BLER ${pc(bl(u.dl_nof_ok, u.dl_nof_nok))}/${pc(bl(u.ul_nof_ok, u.ul_nof_nok))} · SNR ${f(u.pusch_snr_db)} dB · BSR ${u.bsr}`, data: u });
    }
    return out;
  }
  if (layer === "phy") {
    const n = (s) => jit(`phy/${s}`, k);
    const all = CELLS.flatMap((c) => cellReport(c, k).ues);
    const ok = all.reduce((a, u) => a + u.ul_nof_ok, 0), nok = all.reduce((a, u) => a + u.ul_nof_nok, 0);
    const data = { ul: { pusch: { bler: bl(ok, nok), sinr_db: r1(16 + 2 * n("s")), evm: r2(0.06 + 0.01 * n("e")) }, ldpc_decoder: { average_latency_us: r1(38 + 4 * n("d")), max_latency_us: r1(96 + 20 * n("m")) } },
      dl: { ldpc_encoder: { average_latency_us: r1(11 + 1.5 * n("enc")) } } };
    return [{ ...base(k + 0.2), kind: "proc", summary: `UL BLER ${pc(data.ul.pusch.bler)} · SINR ${f(data.ul.pusch.sinr_db)} dB · EVM ${f(data.ul.pusch.evm, 2)} · LDPC dec ${f(data.ul.ldpc_decoder.average_latency_us)} us · enc ${f(data.dl.ldpc_encoder.average_latency_us)} us`, data }];
  }
  if (layer === "rlc")
    return on_.map((u) => {
      const m = rlcMsg(u, k);
      return { ...base(k + 0.3), kind: "ue", ue: u.ue, summary: `ue ${m.ue_id} DRB ${m.drb_id} · TX ${m.tx.num_sdus} SDU, dropped ${m.tx.num_dropped_sdus}, discarded ${m.tx.num_discarded_sdus} · RX ${m.rx.num_pdus} PDU, lost ${m.rx.num_lost_pdus}`, data: m };
    });
  if (layer === "pdcp") {
    const dl = on_.reduce((a, u) => a + ueReport(u, k).dl_brate, 0) / 1e6, ul = on_.reduce((a, u) => a + ueReport(u, k).ul_brate, 0) / 1e6, n = (s) => jit(`pdcp/${s}`, k);
    const data = { pdcp: { dl: { average_throughput_mbps: r1(dl), average_latency_us: Math.round(55 + 8 * n("d")) }, ul: { average_throughput_mbps: r1(ul), average_latency_us: Math.round(38 + 6 * n("u")) } } };
    return [{ ...base(k + 0.4), kind: "proc", summary: `PDCP DL ${f(data.pdcp.dl.average_throughput_mbps)} Mbps, ${data.pdcp.dl.average_latency_us} us · UL ${f(data.pdcp.ul.average_throughput_mbps)} Mbps, ${data.pdcp.ul.average_latency_us} us`, data }];
  }
  if (layer === "rrc") {
    const conns = on_.length, est = BASE.length + 3;
    const cp = { rrcs: [{ mean_nof_rrc_connections: conns, successful_rrc_connection_establishments: est, attempted_rrc_connection_establishments: est + 1, attempted_rrc_connection_reestablishments: 1, nof_successful_handover_executions: 0, nof_handover_executions_requested: 0 }], ngaps: [{ amf: AMF, connected: true }] };
    const out = [{ ...base(k + 0.5), kind: "proc", summary: `RRC connections ${conns} · setup ${est}/${est + 1} · reestablishments 1 · HO 0/0 · AMF connected True`, data: cp }];
    if (k % 10 === 0)
      for (const u of on_) {
        const mr = measReport(u, k);
        out.push({ ...base(k + 0.5), kind: "ue", rnti: u.rnti, summary: `Measurement report RNTI ${hex(u.rnti)} · serving PCI ${mr.serving_pci} RSRP ${f(mr.serving[0].ssb_rsrp_dbm)} dBm · best neighbour PCI ${mr.best_neigh[0].pci} RSRP ${f(mr.best_neigh[0].ssb_rsrp_dbm)} dBm`, data: mr });
      }
    return out;
  }
  if (layer === "app" && k % 5 === 0) {
    const n = (s) => jit(`app/${s}`, k);
    return [{ ...base(k + 0.6), kind: "proc", summary: "app_resource_usage", data: { cpu_usage_percent: r1(142 + 18 * n("c")), memory_usage_MB: Math.round(2210 + 30 * n("m")), power_consumption_W: null } }];
  }
  return [];
}
const LAYERS = ["phy", "mac", "rlc", "pdcp", "rrc", "ru", "app"];

/** logs.ue_series: one UE's scheduler samples, RLC per second and SSB measurements, oldest first */
function ueSeries(rnti, since) {
  const t = NOW(), a = t - Math.min(since, 600);
  const u = allUes(a, t).find((x) => x.rnti === rnti);
  if (!u) return [];
  const out = [];
  const cell = CELLS.find((c) => c.cfg.pci === u.pci);
  for (let k = Math.ceil(a); k <= t; k++) {
    if (!ueOn(u, k)) continue;
    // as its cell's report has it (the PRBs it got there)
    const x = cellReport(cell, k).ues.find((y) => y.rnti === u.rnti) ?? ueReport(u, k);
    out.push({ t: k + 0.05, pci: x.pci, cqi: x.cqi, dl_mcs: x.dl_mcs, ul_mcs: x.ul_mcs, dl: x.dl_brate, ul: x.ul_brate,
      dl_bler: bl(x.dl_nof_ok, x.dl_nof_nok), ul_bler: bl(x.ul_nof_ok, x.ul_nof_nok), snr: x.pusch_snr_db, bsr: x.bsr, dl_bs: x.dl_bs,
      ri: x.dl_ri, ul_ri: x.ul_ri, pucch_snr: x.pucch_snr_db, rsrp: x.pusch_rsrp_db, phr: x.last_phr, ta_ns: x.ta_ns,
      dl_prbs: x.tot_pdsch_prbs_used, ul_prbs: x.tot_pusch_prbs_used, crc_delay: x.avg_crc_delay, pusch_harq_delay: x.avg_pusch_harq_delay,
      pucch_harq_delay: x.avg_pucch_harq_delay, sr_delay: x.avg_sr_to_pusch_delay, ce_delay: x.avg_ce_delay, ue: x.ue,
      bad_harq: x.nof_pucch_f0f1_invalid_harqs + x.nof_pucch_f2f3f4_invalid_harqs + x.nof_pusch_invalid_harqs });
    const m = rlcMsg(u, k);
    out.push({ t: k, rlc_sdus: m.tx.num_sdus, rlc_drops: m.tx.num_dropped_sdus + m.tx.num_discarded_sdus, rlc_lost: m.rx.num_lost_pdus, rlc_latency_us: m.tx.sum_sdu_latency_us / m.tx.num_sdus });
    if (k % 10 === 0) {
      const s = measReport(u, k).serving[0];
      out.push({ t: k + 0.5, ssb_rsrp: s.ssb_rsrp_dbm, ssb_rsrq: s.ssb_rsrq_db, ssb_sinr: s.ssb_sinr_db });
    }
  }
  return out.sort((x, y) => x.t - y.t);
}

// ---- rfsim UEs ------------------------------------------------------------------------------------------------------

const TREES = ["/home/ran/openairinterface5g", "/home/ran/oai-develop"];
const CANDIDATES = TREES.map((d) => `${d}/cmake_targets/ran_build/build/nr-uesoftmodem`);
const UE_DEFAULTS = { key: "fec86ba6eb707ed08905757b1bb44b8f", opc: "C42449363BBAD02B66D16BC975D77CC1", dnn: "oai", sst: 1, sd: "", cpu: "" };
const UE_FIELDS = { imsi: /^\d{15}$/, key: /^[0-9A-Fa-f]{32}$/, opc: /^[0-9A-Fa-f]{32}$/, dnn: /^[A-Za-z0-9.-]{1,63}$/, sst: /^\d{1,3}$/, sd: /^((0x)?[0-9A-Fa-f]{1,6}|)$/, cpu: /^(\d{1,3}|)$/ };
const SETTING_FIELDS = { oai_dir: /^\/[\w./-]+$/, ue_bin: /^(\/[\w./-]+)?$/, prb: /^\d{1,3}$/, ssb: /^\d{1,4}$/, freq: /^\d{9,11}$/, band: /^\d{1,3}$/, numerology: /^[0-4]$/, port: /^\d{1,5}$/, dn: /^[\d.]{7,15}$/, stagger_s: /^\d{1,3}$/ };
const settings = { oai_dir: TREES[0], prb: 106, ssb: 42, freq: 3489420000, band: 78, numerology: 1, port: 4043, dn: "8.8.8.8", stagger_s: 8, ue_bin: "" };
const NUMERIC = new Set(["prb", "ssb", "freq", "band", "numerology", "port", "stagger_s", "sst"]);

class Bad extends Error {
  constructor(code, detail) { super(detail); this.code = code; }
}

function clean(fields, rules) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) {
    if (!rules[k]) continue;
    if (!rules[k].test(String(v))) throw new Bad(400, `${k}: '${v}' is not valid`);
    out[k] = NUMERIC.has(k) && String(v) !== "" ? Number(v) : String(v);
  }
  return out;
}

const sims = new Map(); // n -> rfsim UE
// This RAN's core is the NMS's own TossiCore: a UE registers when its IMSI is a subscriber on the Subscribers page.
// server.mjs hands over that live list (linkCore). There is no OAI CN5G database here.
let coreSubscribers = () => [];
export function linkCore(list) {
  coreSubscribers = list;
}
// When each subscriber appeared in that list (the sample's own: from the start). A UE registers about 9 s after it
// starts; if its subscriber did not exist then, it is rejected and stays so until it is started again, as an OAI nrUE
// does after Registration Reject #3 ("will not retry").
const knownSince = new Map();
let coreSynced = false;
function syncCore(t = NOW()) {
  const now = new Set(coreSubscribers());
  for (const i of now) if (!knownSince.has(i)) knownSince.set(i, coreSynced ? t : 0);
  for (const i of [...knownSince.keys()]) if (!now.has(i)) knownSince.delete(i);
  coreSynced = true;
}
const coreKnows = {
  has(imsi, at = NOW()) {
    syncCore();
    const since = knownSince.get(imsi);
    return since !== undefined && since <= at;
  },
};
// the sample UEs carry TossiCore's sample subscriber keys, DNN and slice
const TOSSI_SIM = { key: "00112233445566778899aabbccddeeff", opc: "ffeeddccbbaa99887766554433221100", dnn: "internet", sst: 1, sd: "010203" };
function mkSim(n, imsi, startedAt, extra = {}) {
  const s = { id: n, imsi, ...UE_DEFAULTS, runIv: startedAt == null ? [] : [[startedAt, null]], startedAt, reject: null, ...extra };
  sims.set(n, s);
  return s;
}
for (let n = 1; n <= 5; n++) {
  mkSim(n, `00101000000000${n}`, T0 - 7992 + 8 * n, { ...TOSSI_SIM, base: BASE[n - 1] });
}
mkSim(6, "001010000000006", T0 - 7944, TOSSI_SIM); // no subscriber in the core: rejected
mkSim(7, "001010000000007", null, TOSSI_SIM);
sims.get(7).runIv = [[T0 - 7936, T0 - 3000]];
sims.get(7).startedAt = T0 - 7936;
for (let n = 1; n <= 7; n++) event("info", `ue${n}`, `UE started (IMSI ${sims.get(n).imsi})`, T0 - 7992 + 8 * n);
// re-sort: the UE starts went in after later events
alarms.history.sort((a, b) => b.raised - a.raised);

const simRunning = (s, t = NOW()) => on(s.runIv, t);
function simPhase(s, t = NOW()) {
  const run = simRunning(s, t);
  if (!run) return { state: "stopped", rnti: null };
  const dt = t - s.startedAt;
  if (dt < 0) return { state: "starting", rnti: null }; // staggered: waiting for its turn
  const rnti = dt >= 6 ? (s.base ? s.base.rnti : 0x4620 + s.id) : null;
  // a reject sticks until the UE is started again, even once the core knows it
  if (s.reject || (!coreKnows.has(s.imsi, s.startedAt + 9) && dt >= 9)) return { state: "rejected", reject: s.reject ?? "Illegal_UE", rnti };
  if (!served(t)) return { state: "starting", rnti: null };
  const state = dt < 3 ? "starting" : dt < 6 ? "synced" : dt < 9 ? "connected" : dt < 12 ? "registered" : dt < 15 ? "pdu" : "attached";
  return { state, rnti };
}

function simView(s, t = NOW()) {
  const ph = simPhase(s, t);
  const run = simRunning(s, t);
  let metrics = null;
  if (run && ph.rnti != null && s.base && ueOn(s.base, Math.floor(t))) {
    const cell = CELLS.find((c) => c.cfg.pci === s.base.pci);
    const r = cellReport(cell, Math.floor(t)).ues.find((u) => u.rnti === ph.rnti);
    if (r) metrics = { ...r, endpoint: EP, cell_pci: s.base.pci };
  }
  const { runIv, startedAt, base, reject, ...fields } = s; // eslint-disable-line no-unused-vars
  return {
    ...fields, state: ph.state, exit_code: null, reject: ph.reject ?? null, ip: ph.state === "attached" ? `10.45.0.${s.id + 1}` : null, rnti: ph.rnti,
    metrics, log: `${VAR}/uesim/ue${s.id}.log`, attach: `tmux attach -t tossi-ues${run ? ` \\; select-pane -t %${s.id + 2}` : ""}`,
  };
}

const simBinary = () => settings.ue_bin || `${settings.oai_dir}/cmake_targets/ran_build/build/nr-uesoftmodem`;

function simStart(s, delay = 0, t = NOW()) {
  if (simRunning(s, t)) return;
  s.runIv.push([t, null]);
  s.startedAt = t + delay;
  s.reject = null;
  // it joins its cell once the core has registered it and it has its PDU session (simAttach)
  event("info", `ue${s.id}`, `UE started (IMSI ${s.imsi})`, t);
}
function simStop(s, t = NOW()) {
  for (const iv of s.runIv) if (iv[1] == null) iv[1] = t;
  if (s.base) for (const iv of s.base.iv) if (iv[1] == null) iv[1] = Math.max(iv[0], t);
}

/**
 * A simulated UE is on its cell while it is attached, as the UE simulator shows it: one the core rejects (no subscriber,
 * or its subscriber deleted while it was attached) leaves its cell, one whose cell goes down leaves it until the cell is
 * back, and one that attaches joins it, on a radio of its own when the sample has none for it. The UE simulator, the
 * cells, the UEs page and the core's sessions then tell one story. Its time on the cell starts at the next second, so no
 * report already made changes.
 */
function simAttach(t = NOW()) {
  for (const s of sims.values()) {
    const attached = simPhase(s, t).state === "attached";
    const open = s.base?.iv.find((iv) => iv[1] == null);
    if (attached && !open) simRadio(s).iv.push([Math.max(s.startedAt + 15, servedSince(t), Math.floor(t) + 1), null]);
    else if (!attached && open) open[1] = Math.max(open[0], t);
  }
}
/** A simulated UE's radio: the sample's own for ue1 to ue5, else one on the cell its settings' band tunes to (found by
 *  RNTI, so a UE removed and added again keeps its history). */
function simRadio(s) {
  if (!s.base) {
    const rnti = 0x4620 + s.id;
    s.base = simRadios.find((r) => r.rnti === rnti);
    if (!s.base) {
      const pci = (CELLS.find((c) => c.cfg.band === settings.band) ?? CELLS[0]).cfg.pci;
      s.base = { rnti, ue: 20 + s.id, pci, sst: 1, cqi: 11, cqiA: 1.0, snr: 16, dl: 9e6, ul: 2.5e6, dlb: 0.02, ulb: 0.03, ulbA: 0.3, rsrp: -76, ph: s.id * 0.9, iv: [] };
      simRadios.push(s.base);
    }
  }
  return s.base;
}

function simAdd(count, fields) {
  const fl = clean(fields, UE_FIELDS);
  if (fl.imsi && [...sims.values()].some((u) => u.imsi === fl.imsi)) throw new Bad(400, `IMSI ${fl.imsi} is already used by another UE`);
  const added = [];
  for (let i = 0; i < count; i++) {
    let n = 1;
    while (sims.has(n) && n <= 55) n++;
    if (n > 55) throw new Bad(400, "at most 55 UEs");
    const max = Math.max(1010000000000, ...[...sims.values()].map((u) => Number(u.imsi)));
    const imsi = fl.imsi && !added.length ? fl.imsi : String(max + 1).padStart(15, "0");
    mkSim(n, imsi, null, { ...UE_DEFAULTS, ...fl, imsi });
    added.push(n);
  }
  return added;
}

function simLog(s, lines, q) {
  const t = NOW();
  if (s.startedAt == null) return "";
  const a = s.startedAt, run = simRunning(s, t);
  const end = run ? t : Math.max(...s.runIv.map(([, b]) => b ?? t));
  const out = [`[CONFIG] function config_libconfig_init returned 0`, `[UTIL] running in SA mode (no --phy-test, --do-ra, --nsa option present)`,
    `[HW] Running as client: will connect to a rfsimulator server side at 10.${200 + s.id}.1.100:${settings.port}`,
    `[NR_PHY] UE ${s.id} IMSI ${s.imsi}: band n${settings.band}, ${settings.prb} PRB, SSB offset ${settings.ssb}, ${(settings.freq / 1e6).toFixed(2)} MHz`];
  const ph = [[3, "[NR_RRC] SIB1 decoded"], [6, `[NR_MAC] [UE ${s.id}] [RAPROC] RA procedure succeeded. CBRA: Configuring CRNTI ${(s.base ? s.base.rnti : 0x4620 + s.id).toString(16)}`]];
  for (const [dt, txt] of ph) if (a + dt <= end) out.push(txt);
  if (a + 9 <= end) {
    if (!coreKnows.has(s.imsi, s.startedAt + 9)) out.push(`[NAS] Received Registration Reject cause: Illegal_UE`, `[NAS] UE ${s.id} will not retry: 5GMM cause #3`);
    else {
      out.push(`[NAS] Received Registration Accept with result 3GPP`);
      if (a + 12 <= end) out.push(`[NAS] Received PDU Session Establishment Accept, UE IPv4: 10.45.0.${s.id + 1}`);
      if (a + 15 <= end) out.push(`[OIP] Interface oaitun_ue1 successfully configured, ip address 10.45.0.${s.id + 1}`);
      for (let k = Math.ceil(a + 20); k <= end && out.length < 4000; k += 10) {
        const u = s.base;
        const x = u && ueOn(u, k) ? ueReport(u, k) : null;
        // the UE measures the cell's SSB: its RSRP in dBm, as the UE's radio KPIs show it (PUSCH RSRP is the gNB's, in dB)
        out.push(x ? `[NR_PHY] ${new Date(k * 1000).toTimeString().slice(0, 8)} RSRP ${measReport(u, k).serving[0].ssb_rsrp_dbm} dBm, DL MCS ${x.dl_mcs}, BLER ${(100 * (x.dl_bler ?? 0)).toFixed(1)} %` : `[NR_PHY] ${new Date(k * 1000).toTimeString().slice(0, 8)} in sync`);
      }
    }
  }
  if (!run) out.push("^C", `[tossi-nms] ue${s.id} exited. Press Enter to close.`);
  const rows = q ? out.filter((l) => l.toLowerCase().includes(q.toLowerCase())) : out;
  return rows.slice(-lines).join("\n");
}

function uesimState(t = NOW()) {
  const cells = cellsSnapshot(t);
  const rfsimConfigs = ["configs/gnb_rfsim.yaml", "configs/gnb_rfsim_100mhz.yaml"];
  const amfProc = [...procs.values()].find((p) => alive(p, t) && p.peers.amf);
  const bin = simBinary();
  return {
    settings: { ...settings }, ues: [...sims.values()].sort((x, y) => x.id - y.id).map((s) => simView(s, t)),
    rfsim_listening: served(t), binary: bin, binary_ok: CANDIDATES.includes(bin), candidates: CANDIDATES,
    gnb: { binaries: ["build_ntn/apps/gnb/gnb"], configs: rfsimConfigs, stale: {}, running: [...procs.values()].filter((p) => rfsimConfigs.includes(p.config) && pstate(p, t) === "running").map((p) => procView(p, t)) },
    gnbs: cells.map((c) => ({ endpoint: c.endpoint, pci: c.pci, stale: c.stale })), amf: amfProc ? amfProc.peers.amf : null,
  };
}

// ---- the UE simulator, pod view (the deploy agent's ue-sim stack) ----------------------------------------------------

const GNB_POD = { addr: "10.42.0.15", port: 4043, namespace: "tossi-ran", release: "rfsim-gnb", pod: "rfsim-gnb-0" };
const UESIM = { count: 7, own: {} };
function podUes(t = NOW()) {
  return [...sims.values()].sort((x, y) => x.id - y.id).map((s) => {
    const v = simView(s, t);
    return {
      id: s.id, name: `nrue-${s.id}`, namespace: GNB_POD.namespace, release: "ue-sim", imsi: s.imsi, dnn: s.dnn, sst: s.sst, sd: s.sd,
      gnb: `${GNB_POD.addr}:${GNB_POD.port}`, state: v.state === "stopped" ? "exited" : v.state === "starting" && simRunning(s, t) && t < s.startedAt ? "waiting" : v.state,
      rnti: v.rnti, ip: v.ip, restarts: v.state === "stopped" ? 3 : 0, metrics: v.metrics,
    };
  });
}
function ueSimView(t = NOW()) {
  const imsis = [...sims.values()].sort((x, y) => x.id - y.id).map((s) => s.imsi);
  return {
    core: { name: "TOSSI Core", profile: "tossi", amf: "10.10.1.111" }, dnn: "internet", imsis, ping_target: "10.45.0.1",
    servers: [{ addr: GNB_POD.addr, port: GNB_POD.port, namespace: GNB_POD.namespace, release: GNB_POD.release, pod: GNB_POD.pod, up: true, cell: { band: 78, channel_bandwidth_MHz: 40, pci: 1, dl_arfcn: 632628 } }],
    gnbs: [{ namespace: GNB_POD.namespace, pod: GNB_POD.pod, release: GNB_POD.release, up: true }],
    rfsim: GNB_POD.addr, ues: String(sims.size), deployed: sims.size > 0,
    job: { id: "j-ue-1", stack: "ue-sim", action: "deploy", state: "succeeded", started: Math.floor(T0) - 600, ended: Math.floor(T0) - 540 },
    ho: { deployed: false, releases: [], job: null },
  };
}
function ueSimConfig() {
  const f = (key, label, help, def, secret = false) => ({ key, label, help, default: def, value: UESIM.own[key] ?? def, own: key in UESIM.own, secret });
  return {
    groups: [
      { title: "Subscriber", fields: [
        f("FIRST_IMSI", "First IMSI", "The first UE's IMSI; the next UEs count up from it", "001010000000001"),
        f("DNN", "DNN", "The data network the UEs ask for", "internet"),
        f("SST", "SST", "The slice/service type of the UEs' slice", "1"),
        f("SD", "SD", "The slice differentiator, in hex", "010203"),
        f("KEY", "K", "The subscriber key the core holds for these SIMs", "profile", true),
        f("OPC", "OPc", "The operator key the core holds for these SIMs", "profile", true),
      ] },
      { title: "Radio", fields: [
        f("BAND", "Band", "The NR band of the gNB's cell", "78"),
        f("PRB", "PRBs", "Resource blocks of the cell: 106 for 40 MHz at 30 kHz", "106"),
        f("SSB", "SSB start", "Where the SSB sits, in resource blocks", "42"),
        f("FREQ", "Centre frequency", "The cell's downlink frequency, in Hz", "3489420000"),
        f("NUMEROLOGY", "Numerology", "Subcarrier spacing: 1 is 30 kHz", "1"),
      ] },
      { title: "Tests", fields: [f("PING_TARGET", "Test target", "The address the ping and speed tests reach through each UE's tunnel", "10.45.0.1")] },
    ],
    choices: { DNN: ["internet", "ims"], NUMEROLOGY: ["0", "1"] },
    imsis: [...sims.values()].map((s) => s.imsi), core: "TOSSI Core",
  };
}
function ueSimDiagnose(t = NOW()) {
  const out = [];
  for (const u of podUes(t)) {
    if (u.state === "rejected")
      out.push({ ue: u.name, namespace: u.namespace, imsi: u.imsi, phase: "registration", problem: `The core rejected IMSI ${u.imsi}: it has no subscriber with this IMSI`,
        evidence: ["[NAS] Received Registration reject cause: 5GMM #3 Illegal UE", `amf: SUPI imsi-${u.imsi} not found in UDM`], hint: `Add a subscriber for IMSI ${u.imsi} on TOSSI Core, with the UE simulator's K and OPc`,
        fix: { id: "add-subscribers", label: "Add the missing subscribers" } });
    else if (u.state === "exited")
      out.push({ ue: u.name, namespace: u.namespace, imsi: u.imsi, phase: "radio", problem: "The UE exited after its rfsimulator connection to the gNB dropped",
        evidence: ["[HW] rfsimulator: connection to 10.42.0.15:4043 reset by peer", "Back-off restarting failed container nr-ue"], hint: "Restart it; it attaches again while the gNB runs", fix: null });
    else if (u.state !== "attached") out.push({ ue: u.name, namespace: u.namespace, imsi: u.imsi, phase: u.state, problem: null, evidence: [], hint: null, fix: null });
  }
  const bad = out.filter((x) => x.problem).length;
  return { core: "TOSSI Core", ues: out, summary: bad ? `${bad} of ${sims.size} UEs not attached` : "every UE is attaching or attached" };
}
function gnbPodLog(lines) {
  const t = Math.floor(NOW());
  const out = ["[GNB_APP] Initialized RAN context: RC.nb_nr_inst = 1", "[NR_PHY] Initializing gNB RAN context", "[HW] rfsimulator: server listening on port 4043",
    "[NGAP] Registered new gNB[0] and macro gNB id 3584", "[NGAP] NGSetupResponse received from AMF 10.10.1.111"];
  for (let i = 40; i > 0; i--) {
    const ts = new Date((t - i * 5) * 1000).toISOString().slice(11, 19);
    out.push(`[NR_MAC] ${ts} Frame.Slot ${(t - i * 5) % 1024}.0`, `[NR_MAC] UE ${(0x4601 + (i % 5)).toString(16)}: dlsch_rounds ${200 + i}/2/0/0, dlsch_errors 0, pucch0_DTX 0, BLER ${(0.01 * (i % 7)).toFixed(5)} MCS (1) ${20 + (i % 7)}`);
  }
  return out.slice(-lines).join("\n");
}

// ---- servers --------------------------------------------------------------------------------------------------------

const servers = [
  { id: "du-host-2", name: "du-host-2", host: "192.168.10.21", user: "ran", port: 22, role: "DU / O-RU host", endpoints: [] },
  { id: "gpu-node", name: "gpu-node", host: "192.168.10.40", user: "ran", port: 22, role: "AI-RAN training", endpoints: [] },
];
let probedAt = Math.floor(T0 / 30) * 30;
const probes = new Map(); // ids probed since they were added
function probeOf(s, t = NOW()) {
  const pt = Math.max(probedAt, Math.floor(t / 30) * 30);
  const n = (x) => jit(`${s.id}/${x}`, Math.floor(pt / 30));
  if (s.local) {
    const ran = [...procs.values()].filter((p) => alive(p, t)).map((p) => `${REPO}/${p.binary} -c ${REPO}/${p.config}`);
    return { ok: true, t: pt, rtt_ms: 18 + Math.round(4 * n("rtt")), hostname: "10-10-1-113", cpus: 16, load: `${(5.2 + n("l")).toFixed(2)} ${(5 + 0.6 * n("l5")).toFixed(2)} ${(4.8 + 0.3 * n("l15")).toFixed(2)}`,
      mem_total_mb: 64215, mem_avail_mb: 40110 + Math.round(900 * n("m")), uptime_s: Math.round(t - (T0 - 1209600)), kernel: "6.8.0-49-generic",
      ips: ["10.10.1.113", "192.168.10.10", "10.201.1.100", "10.202.1.100"], gpus: [], ran };
  }
  if (s.id === "du-host-2")
    return { ok: true, t: pt, rtt_ms: 41 + Math.round(6 * n("rtt")), hostname: "du-host-2", cpus: 32, load: `${(11.4 + n("l")).toFixed(2)} ${(11.1 + 0.5 * n("l5")).toFixed(2)} ${(10.9 + 0.3 * n("l15")).toFixed(2)}`,
      mem_total_mb: 128700, mem_avail_mb: 91200 + Math.round(1200 * n("m")), uptime_s: Math.round(t - (T0 - 3456000)), kernel: "6.8.0-45-lowlatency",
      ips: ["192.168.10.21", "10.10.0.21"], gpus: ["NVIDIA A100 80GB PCIe"], ran: [`${REPO}/build/apps/odu/odu -c configs/du_liteon_n78.yaml`] };
  if (s.id === "gpu-node") return { ok: false, error: "ran@192.168.10.40: Permission denied (publickey).", t: pt };
  if (!probes.has(s.id)) return undefined;
  return { ok: false, error: "sample RAN: servers added here are not probed", t: probes.get(s.id) };
}
const serversView = (t = NOW()) =>
  [{ id: "local", name: "10-10-1-113", host: "localhost", user: "", port: 22, role: "NMS host", endpoints: [], local: true }, ...servers].map((s) => {
    const probe = probeOf(s, t);
    return probe ? { ...s, probe } : s;
  });

// ---- deployments ----------------------------------------------------------------------------------------------------

const GROUPS = ["AI-RAN", "Simulation", "FAPI split", "Acceleration", "Radio & RAN"];
/** a RAN server's RAN, as its RAN backend reports it: a CU and its DUs, their radio, cells and UEs; traffic that moves */
function otherRanState(r, t) {
  const proc = (id, bin, cfg, ep, peers) => ({ id, binary: bin, config: cfg, pid: 4000 + Number(id), state: "running", exit_code: null, started: t - 7200, endpoint: ep, link_up: true,
    console: "", app_log: "", tmux: "", attach: "", sudo: true, peers: { amf: "10.10.1.111:38412", rus: [], sdr: null, cells: [], ...peers } });
  const fh = r.stack.startsWith("split72");
  const dus = fh ? [["2", "127.0.0.1:8002", { rus: ["70:b3:d5:e1:5b:91"] }], ["3", "127.0.0.1:8003", { rus: ["70:b3:d5:e1:5b:92"] }]] : [["2", "127.0.0.1:8002", { sdr: "rfsimulator" }]];
  const procs = [proc("1", "build/apps/cu/ocu", fh ? "configs/cu_split72.yaml" : "configs/cu.yaml", null, {}),
    ...dus.map(([id, ep, peers]) => proc(id, "build/apps/du/odu", fh ? `configs/du_split72_${id}.yaml` : "configs/du_rfsim.yaml", ep, peers))];
  const wave = (k) => 0.75 + 0.25 * Math.sin(t / 9 + k);
  const cells = dus.map(([id, ep], i) => {
    const pci = (fh ? 10 : 20) + i + 1, n = fh ? 4 - i : 2;
    const ues = Array.from({ length: n }, (_, u) => ({ rnti: 0x4601 + u + i * 16, pci, dl_brate: 6e6 * wave(u + i), ul_brate: 1.5e6 * wave(u + i + 1) }));
    return { endpoint: ep, pci, ts: t, stale: false, dl_bps: ues.reduce((a, u) => a + u.dl_brate, 0), ul_bps: ues.reduce((a, u) => a + u.ul_brate, 0), ues, metrics: {}, history: [],
      config: fh ? { band: 78, bw_mhz: 100 } : { band: 41, bw_mhz: 20 } };
  });
  return { ts: t, procs, links: dus.map(([, ep]) => ({ endpoint: ep, up: true })), cells, alarms: [] };
}

/** the sample's RAN servers: this backend's own (the stacks deployed here: their cells and UEs are the sample's), and two
 * more the deploy agent placed, whose gNBs the core's AMF also lists */
export const RAN_SERVERS = [
  { server: "host", address: "10.10.1.111" },
  { server: "ran-two", address: "10.10.1.117", stack: "split72-cu-du-dapp", group: "Radio & RAN", gnb: "gnb-00002" },
  { server: "ran-three", address: "10.10.1.120", stack: "cu-du-split", group: "Radio & RAN", gnb: "gnb-00003" },
];
const STACKS = [
  { name: "ai-ran-ml-la", group: "AI-RAN", desc: "gNB with ML link adaptation in the DU scheduler (shadow first, then active)", components: ["ocudu-gnb"], start_order: ["ocudu-gnb"], needs: ["core5g"], oai_branch: "",
    ocudu: { branch: "ml_la", local: "ml_la_26_10", merged: true, build_dir: "build_ml", built: false, targets: "gnb", cmake: "-DENABLE_ML_LA=ON -DENABLE_EXPORT=ON" }, configs: [{ name: "gnb_rfsim.yaml", exists: true }] },
  { name: "rfsim-multi-ue", group: "Simulation", deployed: true, placement: { gnb: "host" }, desc: "OCUDU gNB with the rfsimulator and N OAI nrUEs, one network namespace each", components: ["ocudu-gnb", "oai-nrue"], start_order: ["ocudu-gnb", "oai-nrue"], needs: ["core5g"], oai_branch: "develop",
    ocudu: { branch: "dev", local: "dev_26_10", merged: true, build_dir: "build_ntn", built: true, targets: "gnb", cmake: "-DENABLE_RFSIM=ON -DENABLE_EXPORT=ON" }, configs: [{ name: "gnb_rfsim.yaml", exists: true }] },
  { name: "xfapi-split", group: "FAPI split", desc: "L2 on OCUDU, L1 behind a split-6 FAPI interface", components: ["ocudu-du-high", "xfapi-l1"], start_order: ["xfapi-l1", "ocudu-du-high"], needs: ["core5g", "hugepages"], oai_branch: "",
    ocudu: { branch: "xfapi", local: "xfapi_26_10", merged: false, build_dir: "build_xfapi", built: false, targets: "odu_high", cmake: "-DENABLE_XFAPI=ON" }, configs: [{ name: "du_high_xfapi.yaml", exists: true }] },
  { name: "aerial-gpu", group: "Acceleration", desc: "NVIDIA Aerial L1 on the GPU with OCUDU L2", error: "stacks/aerial-gpu.conf: line 12: CUDA_HOME: unbound variable" },
  { name: "cu-du-split", group: "Radio & RAN", desc: "CU and DU as separate processes over F1, one host", components: ["ocudu-cu", "ocudu-du"], start_order: ["ocudu-cu", "ocudu-du"], needs: ["core5g"], oai_branch: "",
    ocudu: { branch: "dev", local: "dev_26_10", merged: true, build_dir: "build", built: true, targets: "ocu odu", cmake: "" }, configs: [{ name: "cu.yaml", exists: true }, { name: "du_rfsim.yaml", exists: true }] },
  { name: "rfsim-cu-du-dapp", group: "Simulation", radio: "rfsim", dapp: true, variant_of: "rfsim-cu-du", desc: "CU and DU over F1 on the rfsimulator, the DU with the dApp runtime (Class B scheduler, Class C spectrum and SRS) and its e3bridge",
    components: ["ocudu-cu", "ocudu-du"], start_order: ["ocudu-cu", "ocudu-du"], needs: ["core5g"], oai_branch: "develop",
    ocudu: { branch: "dapp", local: "dapp_26_10", merged: true, build_dir: "build_dapp", built: true, targets: "ocu odu", cmake: "-DENABLE_DAPP=ON" }, configs: [{ name: "cu.yaml", exists: true }, { name: "du_rfsim.yaml", exists: true }] },
  { name: "split72-cu-du-dapp", group: "Radio & RAN", radio: "commercial", dapp: true, variant_of: "split72-cu-du", desc: "CU and DU with a split 7.2 O-RU over Open Fronthaul, the DU with the dApp runtime",
    components: ["ocudu-cu", "ocudu-du"], start_order: ["ocudu-cu", "ocudu-du"], needs: ["core5g", "ptp4l", "dpdk"], oai_branch: "",
    ocudu: { branch: "dapp", local: "dapp_26_10", merged: true, build_dir: "build_dapp", built: true, targets: "ocu odu", cmake: "-DENABLE_DAPP=ON -DENABLE_DPDK=ON" }, configs: [{ name: "cu.yaml", exists: true }, { name: "gnb_liteon_n78.yaml", exists: true }] },
  { name: "liteon-7.2", group: "Radio & RAN", desc: "Split 7.2 gNB with a LITEON O-RU over Open Fronthaul (PTP and DPDK needed)", components: ["ocudu-gnb"], start_order: ["ocudu-gnb"], needs: ["core5g", "ptp4l", "dpdk"], oai_branch: "",
    ocudu: { branch: "dev", local: "dev_26_10", merged: true, build_dir: "build", built: true, targets: "gnb", cmake: "-DENABLE_DPDK=ON" }, configs: [{ name: "gnb_liteon_n78.yaml", exists: true }, { name: "ru_liteon.yaml", exists: false }] },
];
// the two other sample RAN servers run their stacks, CU and DU together
for (const r of RAN_SERVERS.slice(1)) Object.assign(STACKS.find((x) => x.name === r.stack), { deployed: true, placement: { cu: r.address, du: r.address } });
const stackOf = (name) => {
  const s = STACKS.find((x) => x.name === name);
  if (!s) throw new Bad(404, `no such stack '${name}'`);
  return s;
};
const stackSettings = new Map(); // operator's choices per stack
const files = new Map(); // config files edited here
const cfgPath = (name) => `${REPO}/configs/${name}`;
const RFSIM_YAML = `# OCUDU gNB with the rfsimulator: one TDD n78 and one n41 cell, for OAI nrUEs\ncu_cp:\n  amf:\n    addr: 10.10.1.111\n    port: 38412\n    bind_addr: 10.10.1.113\n  supported_tracking_areas:\n    - tac: 1\n      plmn_list:\n        - plmn: "00101"\n          tai_slice_support_list:\n            - sst: 1\n              sd: 66051 # 0x010203: the core's slice 1/010203\n\nru_sdr:\n  device_driver: rfsimulator\n  device_args: serveraddr=server\n  srate: 46.08\n\ncell_cfg:\n  - pci: 1\n    dl_arfcn: 632628\n    band: 78\n    channel_bandwidth_MHz: 40\n    common_scs: 30\n    plmn: "00101"\n    tac: 1\n    tdd_ul_dl_cfg:\n      dl_ul_tx_period: 5\n      nof_dl_slots: 3\n      nof_dl_symbols: 6\n      nof_ul_slots: 1\n      nof_ul_symbols: 4\n  - pci: 2\n    dl_arfcn: 520002\n    band: 41\n    channel_bandwidth_MHz: 20\n    common_scs: 30\n    plmn: "00101"\n    tac: 1\n\nremote_control:\n  enabled: true\n  bind_addr: 0.0.0.0\n  port: 8001\n\nmetrics:\n  enable_json: true\n  layers:\n    enable_du_low: true\n    enable_rlc: true\n    enable_pdcp: true\n    enable_rrc: true\n    enable_ngap: true\n\nlog:\n  filename: /tmp/gnb.log\n  all_level: info\n  mac_level: debug\n`;
const fileText = (path) => files.get(path) ?? (path.endsWith("gnb_rfsim.yaml") ? RFSIM_YAML : `# ${path.split("/").pop()}\n# (sample RAN: the file as the stack would read it)\n`);

const KNOBS = {
  "rfsim-multi-ue": [
    { key: "NUM_UES", choices: ["1", "5", "10", "20"], label: "UEs", help: "how many OAI nrUEs the deploy starts" },
    { key: "ML_MODE", choices: ["off", "shadow", "active"], label: "ML link adaptation", help: "off: OLLA only; shadow: count what the model would change; active: apply it" },
  ],
  "ai-ran-ml-la": [{ key: "ML_MODE", choices: ["shadow", "active"], label: "ML link adaptation", help: "start in shadow, go active once shadow_diffs look right" }],
  "liteon-7.2": [{ key: "RADIO", choices: ["liteon", "benetel"], label: "Radio", help: "the O-RU on the fronthaul" }],
};
const SLOTS = {
  "rfsim-multi-ue": [{ key: "OCUDU_CFG", label: "gNB / DU configs", help: "", files: ["gnb_rfsim.yaml"], when: null }, { key: "ML_EXTRA_CFG", label: "Extra ML overlays", help: "applied on top of the gNB config", files: [], when: ["ML_MODE", "active"] }],
  "ai-ran-ml-la": [{ key: "OCUDU_CFG", label: "gNB / DU configs", help: "", files: ["gnb_rfsim.yaml"], when: null }],
  "cu-du-split": [{ key: "CU_CFG", label: "CU config", help: "", files: ["cu.yaml"], when: null }, { key: "OCUDU_CFG", label: "gNB / DU configs", help: "", files: ["du_rfsim.yaml"], when: null }],
  "liteon-7.2": [{ key: "RADIO_CFG", label: "Radio gNB config", help: "the gNB config for this O-RU", files: ["gnb_liteon_n78.yaml"], when: ["RADIO", "liteon"] }, { key: "OCUDU_LOW_CFG", label: "DU-low config", help: "", files: ["ru_liteon.yaml"], when: null }],
  "xfapi-split": [{ key: "OCUDU_CFG", label: "gNB / DU configs", help: "", files: ["du_high_xfapi.yaml"], when: null }],
};
const MISSING = new Set(["ru_liteon.yaml"]);
function stackConfigs(name) {
  const s = stackOf(name);
  if (s.error) throw new Bad(500, s.error);
  const own = stackSettings.get(name) ?? {};
  const knobs = (KNOBS[name] ?? []).map((k) => ({ ...k, value: own[k.key] || k.choices[0], when: null }));
  const slots = (SLOTS[name] ?? []).map((sl) => {
    const value = own[sl.key] ?? sl.files.join(" ");
    return { key: sl.key, label: sl.label, help: sl.help, value, own: sl.key in own, when: sl.when,
      files: value.split(" ").filter(Boolean).map((n) => ({ name: n, path: cfgPath(n), exists: !MISSING.has(n), editable: !MISSING.has(n) })) };
  });
  const known = new Set([...knobs.map((k) => k.key), ...slots.map((x) => x.key)]);
  return { stack: name, knobs, slots, settings: { ...Object.fromEntries(knobs.map((k) => [k.key, k.value])), ...own }, other: Object.fromEntries(Object.entries(own).filter(([k]) => !known.has(k))),
    choices: INVENTORY.configs.filter((c) => c.startsWith("configs/")).map((c) => c.slice(8)) };
}

const jobs = new Map();
function jobId(t) {
  return `${stamp(t)}-${id6()}`;
}
function script(stack, action) {
  const s = stackOf(stack);
  const comp = (s.components ?? []).find((c) => c.startsWith("ocudu")) ?? "ocudu-gnb";
  const bd = s.ocudu?.build_dir ?? "build";
  const check = stack === "liteon-7.2"
    ? [[0.4, `== checking system requirements for ${stack}`], [0.9, "   ok  kernel 6.8.0-49-generic (lowlatency recommended)"], [1.4, "   ok  CPU: 16 cores, isolcpus 2-15"], [1.9, "   ok  hugepages: 16 x 1 GB"],
      [2.6, "   no  ptp4l: not running"], [2.7, "      fix: sudo systemctl start ptp4l@enp1s0f0"], [3.3, "   no  DPDK: no NIC bound to vfio-pci"], [3.4, "      fix: dpdk-devbind.py -b vfio-pci 0000:01:00.0"],
      [3.9, "!! PTP grandmaster not seen on enp1s0f0"], [4.3, "== 2 requirement(s) not met"]]
    : [[0.4, `== checking system requirements for ${stack}`], [0.9, "   ok  kernel 6.8.0-49-generic"], [1.4, "   ok  CPU: 16 cores (need 8)"], [1.9, "   ok  memory: 39.2 GB free (need 8)"],
      [2.4, "   ok  cmake 3.28.3, gcc 13.2.0, ninja 1.11.1"], [2.9, "   ok  docker 27.3.1 (5G core containers up)"], [3.4, "   ok  sudo without a password"],
      ...(s.oai_branch ? [[3.9, `   ok  OAI nr-uesoftmodem at ${CANDIDATES[0]}`]] : []), [4.4, "== system requirements met"]];
  const build = [[0.5, `== build ${comp} in ${REPO}/${bd} (${s.ocudu?.built ? "configured, incremental" : "new build dir, full build"})`], [1, `$ cmake --build ${bd} --target ${s.ocudu?.targets || "gnb"} -j 14`],
    ...["ocudu_support", "ocudu_phy", "ocudu_mac", "ocudu_sched", "ocudu_rlc", "ocudu_pdcp", "ocudu_rrc", "ocudu_ngap", "ocudu_f1ap", "ocudu_e1ap", "ocudu_ru", "gnb_app"].map((x, i) => [2 + i * 2, `[${pad(Math.round(((i + 1) / 13) * 100), 3)}%] Built target ${x}`]),
    [27, `[100%] Built target ${(s.ocudu?.targets || "gnb").split(" ")[0]}`], [28, `== ${comp} built in 26 s`]];
  const deploy = stack === "liteon-7.2"
    ? [[0.5, `== deploy ${stack}: ${(s.start_order ?? []).join(" → ")}`], [3, `starting ${comp} ... started`], [7, "waiting for the cell to come up ... [E] RU: no response from 70:b3:d5:e1:5b:81 on the fronthaul"], [8, `XX ${comp} died during start-up: radio unit not found`]]
    : [[0.5, `== deploy ${stack}: ${(s.start_order ?? []).join(" → ")}`], [3, `starting ${comp} ... up, remote control ${EP}`], [6, "waiting for the cell to come up ... ok"],
      ...(s.oai_branch ? [[9, `starting oai-nrue x 5 (${settings.stagger_s} s apart) ... ok`]] : []), [11, `== deployed: ${(s.components ?? []).length} component(s) up`]];
  const stop = [[0.5, `== stop ${stack}`], [2, `stopping ${comp} ... done`], [3.5, "== stopped"]];
  const shift = (xs, d) => xs.map(([t, l]) => [t + d, l]);
  const head = [[0.1, "!! sample RAN: nothing is built or started; this is a sample job log"]];
  let body, rc = 0;
  if (action === "check") body = check;
  else if (action === "build") body = [...check, ...shift(build, 5)];
  else if (action === "deploy") body = deploy;
  else if (action === "stop") body = stop;
  else body = [...check, ...shift(build, 5), ...shift(deploy, 34)];
  if (stack === "liteon-7.2" && action !== "stop") {
    if (action === "deploy") rc = 1;
    else {
      body = check;
      rc = 2;
    }
  }
  return { lines: [...head, ...body], rc, dur: body[body.length - 1][0] + 0.6 };
}
function startJob(stack, action, t = NOW()) {
  const s = stackOf(stack);
  const argv = action === "build" || action === "all"
    ? ["bash", "-c", [`automation/verbs/check_system.sh --strict`, (s.components ?? []).filter((c) => c.startsWith("ocudu")).map((c) => `automation/verbs/build.sh --only=${c}`).join(" && "), ...(action === "all" ? ["automation/verbs/deploy.sh"] : [])].join(" && ")]
    : ["make", "--no-print-directory", action, `STACK=${stack}`];
  const sc = script(stack, action);
  const j = { id: jobId(t), stack, action, cmd: argv.join(" "), started: t, sc, cancelled: null, pgid: 500000 + Math.floor(rnd("job", Math.floor(t)) * 90000), noted: false };
  jobs.set(j.id, j);
  return j;
}
function jobState(j, t = NOW()) {
  if (j.cancelled) return { state: "cancelled", rc: -15, ended: j.cancelled };
  if (t < j.started + j.sc.dur) return { state: "running", rc: null, ended: null };
  return { state: j.sc.rc === 0 ? "ok" : "failed", rc: j.sc.rc, ended: j.started + j.sc.dur };
}
function jobView(j, t = NOW()) {
  const st = jobState(j, t);
  if (st.state !== "running" && !j.noted && j.started > T0) {
    j.noted = true;
    event(st.rc === 0 ? "info" : "major", `deploy ${j.stack}`, `${j.action}: ${st.state}`, st.ended);
  }
  return { id: j.id, stack: j.stack, action: j.action, cmd: j.cmd, state: st.state, rc: st.rc, started: j.started, ended: st.ended, pgid: st.state === "running" ? j.pgid : null };
}
function jobLog(j, t = NOW()) {
  const upto = (j.cancelled ?? t) - j.started;
  const shown = j.sc.lines.filter(([dt]) => dt <= upto).map(([, l]) => l);
  if (j.cancelled) shown.push("Terminated");
  return `$ ${j.cmd}   (OCUDU tree: ${REPO})\n${shown.map((l) => `${l}\n`).join("")}`;
}
// jobs from before the sample started
for (const [stack, action, dt, cancel] of [["liteon-7.2", "check", 11005, null], ["rfsim-multi-ue", "all", 9440, null], ["ai-ran-ml-la", "build", 86000, 12], ["rfsim-multi-ue", "build", 90000, null]]) {
  const j = startJob(stack, action, T0 - dt);
  j.noted = true;
  if (cancel) j.cancelled = j.started + cancel;
}

// ---- agents ---------------------------------------------------------------------------------------------------------

const OBSERVE = ["list_cells", "list_ues", "get_layer_telemetry", "get_kpi", "get_alarms", "list_actions", "explain_ue", "explain_action", "search_logs", "what_if"];
const CEILING = { set_ssb_power: 3, set_ru_gain: 3, set_gnb_config: 3, set_ue_sched: 2, set_la_policy: 3, handover_ue: 3, set_mobility_report_config: 3, bar_cell: 3, unbar_cell: 2, lock_cell: 3, unlock_cell: 2, release_ue: 3, set_slice_ratio: 2, set_ru_time_offset: 3, restart_process: 3 };
const GROUP = (n) => (CEILING[n] != null ? "configure" : n.startsWith("explain") || n === "search_logs" ? "explain" : n === "what_if" ? "simulate" : "observe");
const SPECS = [
  ["phy", "PHY agent", "phy", "Watches the physical layer: UL BLER, SINR, EVM, LDPC decoder latency and CPU.", [...OBSERVE, "get_cell_status", "set_ssb_power", "set_ru_gain", "get_ru_state", "get_gnb_config", "set_gnb_config"]],
  ["mac", "MAC / scheduler agent", "mac", "Watches the scheduler: cells, UEs, HARQ, PDCCH and UCI allocation, latency.", [...OBSERVE, "get_slice_status", "set_ue_sched", "set_la_policy"]],
  ["rlc", "RLC agent", "rlc", "Watches per-UE, per-DRB drops, losses and SDU latency; diagnoses and hands the fix to MAC or Slice.", [...OBSERVE]],
  ["pdcp", "PDCP / SDAP agent", "pdcp", "Watches CU-UP PDCP latency and throughput.", [...OBSERVE]],
  ["rrc", "RRC / mobility agent", "rrc", "Watches RRC and NGAP counters, handovers and measurement reports.", [...OBSERVE, "get_cell_status", "handover_ue", "set_mobility_report_config", "bar_cell", "unbar_cell", "lock_cell", "unlock_cell", "release_ue"]],
  ["slice", "Slice / SLA agent", "mac", "Watches per-slice throughput and BLER against the slice targets.", [...OBSERVE, "get_slice_status", "set_slice_ratio"]],
  ["ru", "RU / fronthaul agent", "ru", "Watches the Open Fronthaul receive windows and late DL slots.", [...OBSERVE, "set_ru_time_offset", "get_ru_state", "get_gnb_config", "set_gnb_config"]],
  ["healer", "Healer agent", "ops", "Watches process and link alarms and restarts what died.", [...OBSERVE, "list_processes", "list_servers", "restart_process"]],
  ["supervisor", "Supervisor", "all", "Takes the operator's intents, picks the specialist for each problem and runs only that one.", ["list_cells", "list_ues", "get_kpi", "get_alarms", "list_actions", "list_processes", "get_gnb_config"]],
];

const ag = {
  killed: false,
  grant: 2,
  intents: [
    { id: "a1f04c2e", text: "Keep the UL BLER of every UE below 10 %", created: T0 - 6200 },
    { id: "b7d93e10", text: "Keep cell PCI 1 DL throughput above 25 Mbit/s", created: T0 - 6100 },
  ],
  chat: [],
  pending: new Map(),
  // the changes approved or declined since the sample started, with when: what still waited when a cycle ran
  decided: [],
  watch: new Map(),
  trust: { "agent:mac": { verified: 6, no_effect: 2, rolled_back: 1 }, "agent:slice": { verified: 2, no_effect: 1, rolled_back: 0 }, "agent:rrc": { verified: 1, no_effect: 1, rolled_back: 0 }, "agent:phy": { verified: 0, no_effect: 1, rolled_back: 1 } },
  principals: new Map(),
  llm: { default: "lab-llamacpp", agents: { rrc: { connection: "local-ollama", model: "" } },
    connections: new Map([["lab-llamacpp", { provider: "openai", base_url: "http://10.10.1.50:8084/v1", model: "qwen3-coder-next", key_set: false }], ["local-ollama", { provider: "openai", base_url: "http://127.0.0.1:11434/v1", model: "qwen3:32b", key_set: false }]]) },
  episodes: [],
  cycles: new Map(),
  tokens: Object.fromEntries(SPECS.map(([n], i) => [n, [22000, 184000, 0, 0, 41000, 9000, 0, 0, 312000][i]])),
  lastCycle: null,
};
const LLM_FILE = `${VAR}/agents/llm.json`;
for (const pid of ["operator", "system"]) ag.principals.set(pid, { id: pid, kind: pid, grant: 2, created: T0 - 1209600 });
for (const [n] of SPECS) ag.principals.set(`agent:${n}`, { id: `agent:${n}`, kind: "agent", agent: n, grant: 2, created: T0 - 1209600 });
ag.principals.set("mcp:my-mcp-client", { id: "mcp:my-mcp-client", kind: "mcp", name: "my-mcp-client", grant: 0, created: T0 - 86400 });
const maxClass = (p) => p.max_class ?? (p.kind === "mcp" ? 2 : 4);

// the audit ledger: append-only, each record carries the SHA-256 of the one before
const ledger = [];
let lastHash = "0".repeat(64);
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}
// records from before the sample started are gathered first and chained in time order
let seeding = [];
function record(rec, t = NOW()) {
  if (seeding) {
    seeding.push([t, rec]);
    return rec;
  }
  const r = { t, ...rec, prev: lastHash };
  let at = ledger.length;
  while (at > 0 && ledger[at - 1].t > t) at--;
  ledger.splice(at, 0, r);
  for (let i = at; i < ledger.length; i++) {
    ledger[i].prev = i === 0 ? "0".repeat(64) : hashOf(ledger[i - 1]);
  }
  lastHash = hashOf(ledger[ledger.length - 1]);
  if (ledger.length > 2000) ledger.splice(0, ledger.length - 2000);
  return r;
}
function hashOf(r) {
  return createHash("sha256").update(JSON.stringify(sortKeys(r))).digest("hex");
}

const SET_UE = { endpoint: EP, ue_index: 3, plmn: "00101", sst: 1, max_harq_retx: 4, min_prb_policy_ratio: 10 };
const LA = { endpoint: EP, pci: 2, mode: "active", ul_mcs_max: 16, ul_mcs_backoff: 2, red_line_bler: 0.2 };
const P0 = { endpoint: EP, key: "p0_nominal_with_grant", value: -84 };

// what happened before the sample started, oldest first
record({ kind: "config", principal: "operator", object: "llm", outcome: "ok", reason: "connection lab-llamacpp: openai qwen3-coder-next" }, T0 - 7000);
record({ kind: "config", principal: "operator", object: "llm", outcome: "ok", reason: "default uses lab-llamacpp" }, T0 - 6990);
for (const i of ag.intents) record({ kind: "intent", principal: "operator", object: i.id, outcome: "added", text: i.text }, i.created);
for (const [n] of SPECS) record({ kind: "grant", principal: "operator", object: `agent:${n}`, outcome: "act", reason: "" }, T0 - 6000);
record({ kind: "principal", principal: "operator", object: "mcp:my-mcp-client", outcome: "created", grant: 0 }, T0 - 86400 + 60);
record({ kind: "assign", principal: "agent:supervisor", object: "agent:mac", outcome: "assigned", goal: "ue=3 on PCI 2: UL BLER 12-15 % against the 10 % intent; PUSCH SNR ~11 dB. Find why and fix it." }, T0 - 5960);
record({ kind: "action", action_id: "6c1e0a9b7f24", principal: "agent:mac", tool: "set_la_policy", object: `la:${EP}/2`, outcome: "executed", rationale: "shadow first: count how often a cap at UL MCS 18 would act", data_class: 4 }, T0 - 5900);
record({ kind: "assurance", action_id: "6c1e0a9b7f24", principal: "assurance", object: `la:${EP}/2`, outcome: "no_effect", kpi: "ul_bler", pre: 0.141, post: 0.139, note: "shadow mode changes no grant" }, T0 - 5780);
record({ kind: "action", action_id: "9a33d7e1c085", principal: "agent:slice", tool: "set_slice_ratio", object: `slice:${EP}/00101/1/66051`, outcome: "executed", rationale: "slice 1/010203, every UE's, capped at 30 % of the DU's PRBs by an old RRM policy while PRBs sat idle: lift the cap to 100 %", data_class: 4 }, T0 - 4300);
record({ kind: "assurance", action_id: "9a33d7e1c085", principal: "assurance", object: `slice:${EP}/00101/1/66051`, outcome: "verified", kpi: "dl_brate", pre: 41e6, post: 63e6 }, T0 - 4180);
record({ kind: "action", action_id: "e40b6c7d21aa", principal: "agent:rrc", tool: "handover_ue", object: `ue:${EP}/1/17923`, outcome: "denied", reason: "PCI 2 is not better for this UE: best neighbour RSRP 2.5 dB below the serving cell", data_class: 3 }, T0 - 3500);
record({ kind: "action", action_id: "f02c88a1b3d9", principal: "agent:phy", tool: "set_ssb_power", object: `ssb:${EP}/1`, outcome: "executed", rationale: "raise SSB power 3 dB to help the cell-edge UE camp", data_class: 4 }, T0 - 3000);
record({ kind: "assurance", action_id: "f02c88a1b3d9", principal: "assurance", object: `ssb:${EP}/1`, outcome: "rolled_back", kpi: "dl_bler", pre: 0.018, post: 0.081, guard: "cell DL BLER 0.018 -> 0.081" }, T0 - 2880);
record({ kind: "rollback", action_id: "f02c88a1b3d9", principal: "system", object: `ssb:${EP}/1`, outcome: "ok", reason: "cell DL BLER 0.018 -> 0.081" }, T0 - 2879);
record({ kind: "action", action_id: "3b9f0d6e5c12", principal: "agent:mac", tool: "set_ue_sched", object: `ue:${EP}/3`, outcome: "executed", rationale: "ue=3 UL BLER 14 % with 1 HARQ retx at the cell edge: allow 4 retx and a 10 % PRB floor", data_class: 4 }, T0 - 90);

/** a change waiting for the operator */
function pend(id, principal, tool, args, mode, reason, created, rationale, confidence, effect) {
  const object = tool === "set_la_policy" ? `la:${EP}/${args.pci}` : tool === "set_gnb_config" ? `gnbcfg:${EP}/${args.key}` : `ue:${EP}/${args.ue_index}`;
  const p = { id, action_id: id, principal, tool, args, object, data_class: 4, mode, reason, created, rationale, confidence, expected_effect: effect };
  ag.pending.set(id, p);
  record({ kind: "action", action_id: id, principal, tool, object, data_class: 4, outcome: mode === "recommend" ? "recommended" : "awaiting_approval", reason }, created);
  return p;
}
pend("a7c2e91f04b3", "agent:mac", "set_la_policy", LA, "approval", "set_la_policy in active mode is L3: it needs your approval", T0 - 1180,
  "Shadow mode counted 212 UL grants a cap at MCS 16 would lower (shadow_diffs); ue=3 runs UL MCS 10-12 at 13-15 % BLER. Go active with a 2-step backoff.", 0.71,
  { kpi: "ul_bler", direction: "down", within_s: 120, scope: { pci: 2 } });
pend("d58b03a6e2c7", "agent:phy", "set_gnb_config", P0, "approval", "set_gnb_config is L3: it needs your approval", T0 - 640,
  "PUSCH SNR of the cell-edge UEs is 7-11 dB with PHR headroom left; raising p0_nominal_with_grant from -90 to -84 dBm lifts their UL power.", 0.64,
  { kpi: "pusch_snr_db", direction: "up", within_s: 180, scope: { pci: 1 } });
// the executed set_ue_sched is under watch until two minutes after it ran
ag.watch.set("3b9f0d6e5c12", { action_id: "3b9f0d6e5c12", tool: "set_ue_sched", principal: "agent:mac", kpi: "ul_bler", direction: "down", pre: 0.142, deadline: T0 + 30, rnti: 0x4604 });

// what the agents did before the sample started: three supervisor cycles and an answered question
function ep(id, agent, t, triggers, steps, summary, usage, extra = {}) {
  return { id, agent, t, triggers, steps, summary, usage, on_behalf_of: null, parent: null, ended: t + 60, ...extra };
}
const S = (tool, status = "ok", input = {}, thought = "", reason) => ({ tool, input, thought, status, ...(reason ? { reason } : {}) });
const TEMPLATES = [
  {
    trig: "MAC: PCI 2 RNTI 0x4604 UL BLER 13 % above 10 % (intent a1f04c2e)",
    sup: [S("list_ues", "ok", {}, "One UE breaks the UL BLER intent; look at it before assigning."), S("get_kpi", "ok", { kpi: "ul_bler", scope: { pci: 2 } }), S("assign_task", "ok", { agent: "mac", goal: "ue=3 on PCI 2: UL BLER 13 %, PUSCH SNR ~11 dB, 4 HARQ retx already allowed. Is anything left in the scheduler?" })],
    kid: "mac", kidSteps: [S("get_layer_telemetry", "ok", { layer: "mac", rnti: 0x4604 }, "UL MCS 10-12 with BLER 13 %: OLLA is not backing off far enough."), S("explain_ue", "ok", { rnti: 0x4604 }), S("set_la_policy", "denied", { ...LA }, "", "a change to la:127.0.0.1:8001/2 is already waiting for the operator")],
    kidSum: "ue=3 (RNTI 0x4604) runs UL MCS 10-12 at 13-15 % BLER; PUSCH SNR 9-13 dB, PUCCH HARQ misses 3-4 a second. The extra HARQ retx and the PRB floor I set 2 min ago keep its throughput up but not its BLER. The in-DU MCS cap I proposed earlier (set_la_policy active, UL MCS ≤ 16, backoff 2) still waits for your approval; nothing else in MAC helps.",
    supSum: "NOT MET: UL BLER below 10 % — ue=3 on PCI 2 at 13-15 %. Cause: weak uplink at the cell edge (PUSCH SNR ~11 dB). Changed: nothing new; MAC's MCS cap waits for you.\nMET: PCI 1 DL above 25 Mbit/s (~48 Mbit/s).\nYou: approve or decline set_la_policy on PCI 2.",
    usage: { in: 18400, out: 2100 }, kidUsage: { in: 26100, out: 3300 },
  },
  {
    trig: "periodic review",
    sup: [S("list_cells", "ok", {}, "Periodic look: both intents against the cells."), S("get_alarms"), S("list_actions", "ok", { limit: 20 })],
    supSum: "MET: PCI 1 DL above 25 Mbit/s (~47 Mbit/s).\nNOT MET: UL BLER below 10 % — unchanged since the last cycle (ue=3, 13 %). Two changes wait for you: set_la_policy (MAC) and set_gnb_config p0_nominal_with_grant (PHY).\nYou: decide on them; I will not assign the same work again until something changes.",
    usage: { in: 11200, out: 900 },
  },
  {
    trig: "RRC: PCI 1 RNTI 0x4603 CQI 4 (cell edge)",
    sup: [S("list_ues", "ok", {}, "A UE with CQI 4 on PCI 1: is it a mobility problem?"), S("assign_task", "ok", { agent: "rrc", goal: "ue=2 on PCI 1 (RNTI 0x4603): CQI 3-4, SSB RSRP about -112 dBm. Would a handover to PCI 2 help?" })],
    kid: "rrc", kidSteps: [S("get_layer_telemetry", "ok", { layer: "rrc", rnti: 0x4603 }, "Serving -112 dBm, best neighbour PCI 2 about 2.5 dB lower."), S("explain_ue", "ok", { rnti: 0x4603 })],
    kidSum: "RNTI 0x4603 is at the edge of PCI 1: serving SSB RSRP -111 to -113 dBm, PCI 2 2-3 dB lower. A handover would make it worse, so I made no change. Its CQI 3-4 is coverage, not mobility: only more UL/DL power or a closer cell helps (PHY's p0 change is the nearest fix).",
    supSum: "NOT MET: UL BLER below 10 % — ue=3 on PCI 2 (13 %).\nMET: PCI 1 DL above 25 Mbit/s.\nRNTI 0x4603 (CQI 4) is a coverage limit, not mobility: RRC found no better cell. Nothing changed.\nYou: nothing new to do.",
    usage: { in: 14300, out: 1500 }, kidUsage: { in: 19800, out: 2200 },
  },
];
// TEMPLATES speak with both of the sample's changes waiting for the operator, the weak-uplink UE over 10 % UL BLER and the
// cell-edge UE at CQI 3-4. A cycle names only the changes that waited when it ran: once one is approved or declined (or
// the kill switch cancelled it), the verdicts after no longer say it waits. And it speaks of the cells as they reported
// when it started (worldAt): no cell on air, PCI 1's DL as it was, a specialist sent after a UE only while that UE is on
// a cell and still breaks the intent.
const waitingAt = (t) => [...ag.pending.values(), ...ag.decided].filter((p) => p.created <= t && !(p.decided <= t));
const changeName = (p) => `${p.tool}${p.tool === "set_gnb_config" ? ` ${p.args.key}` : ""} (${p.principal.replace(/^agent:/, "").toUpperCase()})`;
/** The cells as the supervisor reads them at t: on air or not, PCI 1's DL and the UEs on the cells (that second's reports). */
function worldAt(t) {
  const k = Math.floor(t);
  if (!served(k)) return { on: false, dl1: 0, n1: 0, ues: [] };
  const [a, b] = CELLS.map((c) => cellReport(c, k));
  return { on: true, dl1: a.ues.reduce((s, u) => s + u.dl_brate, 0), n1: a.ues.length, ues: [...a.ues, ...b.ues] };
}
const weakUl = (w) => w.ues.filter((u) => u.ul_bler != null && u.ul_bler > BLER_MAX);
/** A cycle's template: a specialist's task only while its UE is on a cell and breaks the intent, else a periodic review. */
function templateAt(c, start) {
  const tp = TEMPLATES[((c % 3) + 3) % 3], w = worldAt(start);
  if (tp.kid === "mac" && !weakUl(w).some((u) => u.rnti === 0x4604)) return TEMPLATES[1];
  if (tp.kid === "rrc" && !w.ues.some((u) => u.rnti === 0x4603 && u.cqi > 0 && u.cqi < CQI_MIN)) return TEMPLATES[1];
  return tp;
}
/** What the detectors see at t: each UE on a cell past an alarm threshold, or no cell on air. */
function seeingAt(t) {
  const w = worldAt(t);
  if (!w.on) return ["No cell on air: no scheduler report"];
  return w.ues.flatMap((u) => [
    ...(u.ul_bler != null && u.ul_bler > BLER_MAX ? [`PCI ${u.pci} RNTI ${hex(u.rnti)}: UL BLER above 10 %`] : []),
    ...(u.dl_bler != null && u.dl_bler > BLER_MAX ? [`PCI ${u.pci} RNTI ${hex(u.rnti)}: DL BLER above 10 %`] : []),
    ...(u.cqi > 0 && u.cqi < CQI_MIN ? [`PCI ${u.pci} RNTI ${hex(u.rnti)}: CQI below 5`] : []),
  ]);
}
/** The two intents, judged on what the cells reported. */
function intentLines(w) {
  if (!w.on) return { dl: "NOT MET: PCI 1 DL above 25 Mbit/s — no cell on air: the gNB sends no scheduler report.", bler: "NOT MEASURED: UL BLER below 10 % — no UE on a cell." };
  const dl = w.dl1 >= 25e6
    ? `MET: PCI 1 DL above 25 Mbit/s (~${Math.round(w.dl1 / 1e6)} Mbit/s).`
    : `NOT MET: PCI 1 DL above 25 Mbit/s — ${(w.dl1 / 1e6).toFixed(1)} Mbit/s${w.n1 ? ` with ${w.n1} UE${w.n1 === 1 ? "" : "s"} on the cell` : ": no UE on PCI 1"}.`;
  const bad = weakUl(w);
  const bler = bad.length
    ? `NOT MET: UL BLER below 10 % — ${bad.map((u) => `ue=${u.ue} on PCI ${u.pci} at ${Math.round(100 * u.ul_bler)} %`).join(", ")}.`
    : w.ues.length ? "MET: UL BLER below 10 % for every UE on the cells." : "NOT MEASURED: UL BLER below 10 % — no UE on a cell.";
  return { dl, bler };
}
function verdictOf(tp, waiting, w) {
  const { dl, bler } = intentLines(w);
  if (tp === TEMPLATES[0]) {
    const las = waiting.some((p) => p.tool === "set_la_policy");
    return {
      ...tp,
      ...(las
        ? {}
        : {
            kidSteps: tp.kidSteps.filter((x) => x.tool !== "set_la_policy"),
            kidSum: "ue=3 (RNTI 0x4604) runs UL MCS 10-12 at 13-15 % BLER; PUSCH SNR 9-13 dB, PUCCH HARQ misses 3-4 a second. It is a weak uplink at the cell edge: nothing in MAC brings its BLER under 10 %.",
          }),
      supSum: `NOT MET: UL BLER below 10 % — ue=3 on PCI 2 at 13-15 %. Cause: weak uplink at the cell edge (PUSCH SNR ~11 dB). Changed: ${las ? "nothing new; MAC's MCS cap waits for you" : "nothing"}.\n${dl}\nYou: ${las ? "approve or decline set_la_policy on PCI 2" : "nothing new to do"}.`,
    };
  }
  if (tp === TEMPLATES[1]) {
    const n = waiting.map(changeName);
    const waits = n.length ? `${n.length === 1 ? "One change waits" : `${n.length === 2 ? "Two" : n.length} changes wait`} for you: ${n.join(" and ")}.` : "No change waits for you.";
    const you = !w.on
      ? "You: start a gNB (Deploy, RAN tab, or the UE simulator): no specialist can help while no cell is on air."
      : n.length ? `You: decide on ${n.length === 1 ? "it" : "them"}; I will not assign the same work again until something changes.` : "You: nothing new to do.";
    return { ...tp, supSum: `${dl}\n${bler} ${waits}\n${you}` };
  }
  return { ...tp, supSum: `${bler}\n${dl}\nRNTI 0x4603 (CQI 4) is a coverage limit, not mobility: RRC found no better cell. Nothing changed.\nYou: nothing new to do.` };
}
const CYCLE = 600, LIVE = 80, CYCLE0 = T0 + 150; // a supervisor cycle every 10 minutes, 80 s long
function cycleEpisodes(c, start, end, t) {
  const el = Math.min(end ?? t, start + LIVE) - start, done = end != null || el >= LIVE;
  // what it says of the changes waiting for the operator is as they stood when it ran, of the cells as they reported when it
  // started
  const tp = verdictOf(templateAt(c, start), waitingAt(start + el), worldAt(start)), id = `cy${(c + 1000).toString(16)}${tp.kid ?? "s"}`;
  const supSteps = tp.sup.filter((_, i) => done || el > 10 + i * 16);
  const sup = ep(id, "supervisor", start, [tp.trig], supSteps, done ? (end && end < start + LIVE ? "error: stopped by the kill switch" : tp.supSum) : "", tp.usage, { ended: done ? start + Math.min(LIVE, el) : undefined, turn: Math.min(10, 1 + Math.floor(el / 9)) });
  const out = [sup];
  if (tp.kid && (done || el > 34)) {
    const kel = el - 34, kdone = done || kel >= 36;
    out.push(ep(`${id}k`, tp.kid, start + 34, [`task from the supervisor: ${tp.sup.find((x) => x.tool === "assign_task").input.goal}`], tp.kidSteps.filter((_, i) => kdone || kel > 6 + i * 10), kdone ? tp.kidSum : "", tp.kidUsage, { parent: id, ended: kdone ? start + 70 : undefined, turn: Math.min(10, 1 + Math.floor(kel / 7)) }));
  }
  if (!done) {
    const lastS = supSteps.length < tp.sup.length ? tp.sup[supSteps.length] : null;
    sup.now = lastS && el % 16 > 8 ? { doing: "tool", tool: lastS.tool, input: lastS.input, since: start + el - (el % 16) + 8 } : { doing: "thinking", since: start + el - (el % 8) };
    if (tp.kid && el > 34 && el < 70) {
      sup.now = { doing: "tool", tool: "assign_task", input: tp.sup.find((x) => x.tool === "assign_task").input, since: start + 34 };
      const kid = out[1], kel = el - 34, next = tp.kidSteps[kid.steps.length];
      kid.now = next && kel % 10 > 5 ? { doing: "tool", tool: next.tool, input: next.input, since: start + 34 + kel - (kel % 10) + 5 } : { doing: "thinking", since: start + 34 + kel - (kel % 5) };
    }
  }
  return out;
}
// three past cycles and one answered question
for (const [c, dt] of [[-3, 3000], [-2, 2400], [-1, 1800]]) ag.cycles.set(c, { start: T0 - dt, end: T0 - dt + LIVE });
{
  const q = { id: "q5e81d02", q: "Why is the UL BLER so high on PCI 2?", t: T0 - 2100, status: "answered", episode: "ch9b41c07",
    answer: "One UE causes it: ue=3 (RNTI 0x4604) on PCI 2 runs 13-15 % UL BLER while the other UE there is at 2 %. It sits at the cell edge (PUSCH SNR 9-13 dB, PUCCH HARQ misses every few seconds) and lost its link once 25 minutes ago (RLF on RLC max retransmissions). MAC already allowed 4 HARQ retransmissions; the next step is the in-DU MCS cap MAC proposed (set_la_policy, waiting for your approval). More uplink power would help most: PHY's p0_nominal_with_grant change." };
  ag.chat.push(q);
  record({ kind: "question", principal: "operator", object: q.id, outcome: "asked", text: q.q }, q.t);
  ag.episodes.push(ep(q.episode, "supervisor", q.t + 1, [`operator question: ${q.q}`], [S("list_ues", "ok", {}, "Which UEs on PCI 2 drive the BLER?"), S("get_kpi", "ok", { kpi: "ul_bler", scope: { pci: 2 } }), S("get_alarms"), S("list_actions", "ok", { limit: 20 })], q.answer, { in: 15100, out: 1700 }, { chat: q.id, ended: q.t + 34 }));
}
// the specialists' runs behind their changes in the ledger (their tokens make up phy's and slice's tokens today)
ag.episodes.push(
  ep("sp4a17c0", "slice", T0 - 4360, ["task from the supervisor: slice 1/010203 at 41 Mbit/s DL while the cells have PRBs to spare; find why and fix it"],
    [S("get_slice_status", "ok", {}, "One slice, 1/010203, carries every UE; an old RRM policy caps it at 30 % of the DU's PRBs."), S("set_slice_ratio", "ok", { plmn: "00101", sst: 1, sd: 66051, max_prb_policy_ratio: 100 })],
    "The only slice, 1/010203, was capped at 30 % of the DU's PRBs by an old RRM policy while PRBs sat idle; I lifted the cap to 100 % (set_slice_ratio). Assurance checks its DL bitrate in 2 minutes.", { in: 8100, out: 900 }),
  ep("sp5c2e81", "phy", T0 - 3060, ["task from the supervisor: RNTI 0x4603 on PCI 1 at CQI 3-4; can the PHY help it camp?"],
    [S("get_layer_telemetry", "ok", { layer: "phy", pci: 1 }, "SSB RSRP about -112 dBm at the edge of PCI 1."), S("set_ssb_power", "ok", { pci: 1, delta_db: 3 })],
    "RNTI 0x4603 sits at SSB RSRP -112 dBm on PCI 1; I raised the SSB power 3 dB (set_ssb_power). Assurance watches the cell's DL BLER.", { in: 9900, out: 1100 }),
  ep("sp6f09d3", "phy", T0 - 700, ["task from the supervisor: the cell-edge UEs' PUSCH SNR is 7-11 dB; is there uplink power headroom to use?"],
    [S("get_layer_telemetry", "ok", { layer: "phy", pci: 1 }, "PHR shows headroom on the cell-edge UEs."), S("get_gnb_config", "ok", { key: "p0_nominal_with_grant" }), S("set_gnb_config", "pending", P0)],
    "The cell-edge UEs run PUSCH SNR 7-11 dB with power headroom left. I asked to raise p0_nominal_with_grant from -90 to -84 dBm (set_gnb_config); it waits for your approval and restarts the gNB.", { in: 9700, out: 1300 }),
);
for (const [c, cy] of ag.cycles) {
  const tp = templateAt(c, cy.start);
  if (tp.kid) record({ kind: "assign", principal: "agent:supervisor", object: `agent:${tp.kid}`, outcome: "assigned", goal: tp.sup.find((x) => x.tool === "assign_task").input.goal }, cy.start + 34);
}
{
  const seeds = seeding.sort((a, b) => a[0] - b[0]);
  seeding = null;
  for (const [t, r] of seeds) record(r, t);
}

function cycleNow(t) {
  const c = Math.floor((t - CYCLE0) / CYCLE);
  return { c, start: CYCLE0 + c * CYCLE };
}
/** Supervisor cycles start every 10 minutes while there is an intent and the kill switch is off (the ones nobody
 *  looked at while they ran are filled in, up to an hour back, as if the state had not changed). */
function agentsTick(t = NOW()) {
  const now = cycleNow(t);
  const from = Math.max(ag.lastCycle == null ? now.c : ag.lastCycle + 1, now.c - 6);
  for (let c = from; c <= now.c; c++) {
    const start = CYCLE0 + c * CYCLE;
    if (start > t || start < T0 || ag.cycles.has(c) || !ag.intents.length || ag.killed) continue;
    ag.cycles.set(c, { start, end: t >= start + LIVE ? start + LIVE : null });
    const tp = templateAt(c, start);
    if (tp.kid) record({ kind: "assign", principal: "agent:supervisor", object: `agent:${tp.kid}`, outcome: "assigned", goal: tp.sup.find((x) => x.tool === "assign_task").input.goal }, Math.min(t, start + 34));
    ag.tokens.supervisor += tp.usage.in + tp.usage.out;
    if (tp.kid) ag.tokens[tp.kid] += tp.kidUsage.in + tp.kidUsage.out;
  }
  ag.lastCycle = now.c;
  for (const [, cy] of ag.cycles) if (cy.end == null && t >= cy.start + LIVE) cy.end = cy.start + LIVE;
  if (ag.cycles.size > 40) ag.cycles.delete(Math.min(...ag.cycles.keys()));
  // questions: queued until the kill switch is off, answered after about 25 s
  for (const m of ag.chat) {
    if (m.status === "queued" && !ag.killed && t >= m.t + 2) {
      m.status = "working";
      m.started = t;
      m.episode = `ch${id6()}`;
    }
    if (m.status === "working" && ag.killed) m.status = "queued";
    if (m.status === "working" && t >= m.started + 25) {
      m.status = "answered";
      m.answer = answerFor(m.q, m.started);
      ag.episodes.push(ep(m.episode, "supervisor", m.started, [`operator question: ${m.q}`], [S("list_ues"), S("get_kpi", "ok", { kpi: "ul_bler" }), S("get_alarms")], m.answer, { in: 12400, out: 1300 }, { chat: m.id, ended: m.started + 25 }));
      ag.tokens.supervisor += 13700;
    }
  }
  // assurance verdicts when the watch window ends
  for (const [id, w] of ag.watch) {
    if (t < w.deadline) continue;
    ag.watch.delete(id);
    const post = watchLast(w, w.deadline);
    const pre = w.pre;
    // a change the sample never applied (an operator's approval: decide) had no effect, whatever its KPI did meanwhile
    const never = w.applied === false;
    const verdict = never || post == null ? "no_effect" : (post - pre) * (w.direction === "up" ? 1 : -1) > Math.abs(pre) * 0.05 ? "verified" : "no_effect";
    record({ kind: "assurance", action_id: id, principal: "assurance", object: w.object ?? null, outcome: verdict, kpi: w.kpi, pre, post, ...(never ? { reason: "sample RAN: the change was never applied, so it had no effect" } : {}) }, w.deadline);
    const tr = (ag.trust[w.principal] ??= { verified: 0, no_effect: 0, rolled_back: 0 });
    tr[verdict] = (tr[verdict] ?? 0) + 1;
  }
}
function watchLast(w, t) {
  const u = BASE.find((x) => x.rnti === w.rnti);
  if (!u || !ueOn(u, Math.floor(t))) return w.pre;
  const x = ueReport(u, Math.floor(t));
  return w.kpi === "ul_bler" ? x.ul_bler : w.kpi === "pusch_snr_db" ? x.pusch_snr_db : x.dl_bler;
}
function answerFor(q, t) {
  const w = worldAt(t), wt = waitingAt(t).map((p) => p.tool), asked = `You asked: "${q.slice(0, 120)}"`;
  if (!w.on) return `Sample answer (this sample RAN has no LLM): right now no cell is on air (the gNB sends no scheduler report), so no UE is served and no intent is met. Start a gNB first: Deploy, RAN tab, or the UE simulator. ${asked}`;
  // only the UEs a cell carries now
  const u4 = w.ues.find((u) => u.rnti === 0x4604), u3 = w.ues.find((u) => u.rnti === 0x4603);
  const who = [u4 && `ue=3 (RNTI 0x4604, PCI 2, UL BLER ${(100 * (u4.ul_bler ?? 0)).toFixed(1)} %, PUSCH SNR ${u4.pusch_snr_db} dB)`, u3 && `ue=2 (RNTI 0x4603, PCI 1, CQI ${u3.cqi})`].filter(Boolean);
  const help = wt.length ? `the waiting ${wt.join(" and ")} ${wt.length > 1 ? "changes are" : "change is"} what would help` : "more uplink power or a closer cell is what would help, and no change waits for you";
  return `Sample answer (this sample RAN has no LLM): right now the cells carry ${w.ues.length} UEs. ` +
    (who.length === 2 ? `The two that break an intent are ${who[0]} and ${who[1]}. Both are at the cell edge; ${help}. ` : who.length ? `The one that breaks an intent is ${who[0]}, at the cell edge; ${help}. ` : "None of them breaks an intent now. ") + asked;
}

function episodesAll(t = NOW()) {
  const out = [...ag.episodes];
  const live = [];
  for (const [c, cy] of ag.cycles) {
    const eps = cycleEpisodes(c, cy.start, cy.end, t);
    for (const e of eps) (e.ended == null && t < cy.start + LIVE && cy.end == null ? live : out).push(e);
  }
  for (const m of ag.chat)
    if (m.status === "working") {
      const el = t - m.started;
      live.push(ep(m.episode, "supervisor", m.started, [`operator question: ${m.q}`], [S("list_ues"), S("get_kpi", "ok", { kpi: "ul_bler" })].slice(0, Math.floor(el / 9)), "", { in: 4000, out: 300 },
        { chat: m.id, ended: undefined, turn: 1 + Math.floor(el / 9), now: el % 9 > 5 ? { doing: "tool", tool: "get_alarms", input: {}, since: t - (el % 9) + 5 } : { doing: "thinking", since: t - (el % 9) } }));
    }
  out.sort((a, b) => a.t - b.t);
  return { done: out.slice(-60), live };
}

function stagesFor(root, kids, live) {
  const running = live.has(root.id);
  const working = kids.filter((k) => live.has(k.id)).map((k) => k.agent);
  const failed = root.summary.startsWith("error:");
  const acts = [...root.steps, ...kids.flatMap((k) => k.steps)].filter((s) => CEILING[s.tool] != null && ["pending", "ok", "error"].includes(s.status));
  return [
    { key: "assess", label: "Assess", state: running && !kids.length ? "active" : failed && !kids.length ? "failed" : "done" },
    { key: "diagnose", label: "Diagnose", state: working.length ? "active" : kids.length ? "done" : running ? "pending" : "skipped", detail: (working.length ? working : kids.map((k) => k.agent)).join(", ") },
    { key: "decide", label: "Decide", state: working.length ? "pending" : running && kids.length ? "active" : running ? "pending" : failed ? "failed" : "done", detail: running ? "" : acts.length ? `${acts.length} change(s) proposed` : "no change proposed" },
    { key: "approval", label: "Your approval", state: acts.length ? "pending" : "skipped", detail: "" },
    { key: "apply", label: "Apply", state: running ? "pending" : "skipped" },
    { key: "verify", label: "Verify", state: "skipped", detail: "" },
  ];
}

function nextLook(t, live) {
  const seeing = seeingAt(t);
  if (ag.killed) return { why: "Stopped by the kill switch" };
  if (!ag.intents.length) return { why: "Waiting for an intent", seeing };
  return { why: live ? "Working on the current cycle" : "Nothing new since the last cycle", at: cycleNow(t).start + CYCLE, seeing };
}

function llmPublic(name) {
  const c = ag.llm.connections.get(name);
  if (!c) return { name: "", provider: "", base_url: "", model: "", key_set: false, file: LLM_FILE };
  return { name, provider: c.provider, base_url: c.base_url, model: c.model, key_set: c.key_set, file: LLM_FILE };
}
const llmView = () => ({ default: ag.llm.default, agents: ag.llm.agents, file: LLM_FILE, connections: [...ag.llm.connections.keys()].map(llmPublic) });

function agentsState(t = NOW()) {
  agentsTick(t);
  const { done, live } = episodesAll(t);
  const liveIds = new Set(live.map((e) => e.id));
  const all = [...done, ...live];
  const agents = SPECS.map(([name, title, layer, description, tools]) => {
    const mine = all.filter((e) => e.agent === name && !e.chat).sort((a, b) => a.t - b.t);
    const last = mine[mine.length - 1];
    const running = live.some((e) => e.agent === name);
    const conn = ag.llm.agents[name]?.connection || ag.llm.default;
    const c = llmPublic(conn);
    return {
      name, title, layer, description, llm: { name: c.name, provider: c.provider, model: ag.llm.agents[name]?.model || c.model },
      grant: ag.principals.get(`agent:${name}`).grant, status: running ? "running" : "idle", error: "",
      last_run: last?.t ?? 0, last_triggers: last?.triggers ?? [], last_summary: running ? "" : (last?.summary ?? ""),
      trust: ag.trust[`agent:${name}`] ?? {}, tokens_today: ag.tokens[name] ?? 0,
      tools: tools.map((n) => ({ name: n, ceiling: CEILING[n] ?? 0, group: GROUP(n) })),
    };
  });
  const roots = all.filter((e) => e.agent === "supervisor").sort((a, b) => a.t - b.t).slice(-14);
  const progress = Object.fromEntries(roots.map((r) => [r.id, stagesFor(r, all.filter((e) => e.parent === r.id), liveIds)]));
  return {
    agents, pending: [...ag.pending.values()],
    assurance: [...ag.watch.values()].map((w) => ({ action_id: w.action_id, tool: w.tool, principal: w.principal, kpi: w.kpi, direction: w.direction, pre: w.pre, last: watchLast(w, t), deadline: w.deadline })),
    intents: ag.intents, killed: ag.killed, llm: llmPublic(ag.llm.default), episodes: done, live, chat: ag.chat.slice(-20).map(({ started, ...m }) => m), // eslint-disable-line no-unused-vars
    next: nextLook(t, live.some((e) => e.agent === "supervisor" && !e.chat)), progress,
    principals: [...ag.principals.values()].map((p) => ({ ...p, data_class: maxClass(p) })),
  };
}

function decide(id, approve) {
  const p = ag.pending.get(id);
  if (!p) return { status: "error", error: "no such pending action" };
  ag.pending.delete(id);
  ag.decided.push({ ...p, decided: NOW() });
  record({ kind: "decision", action_id: p.action_id, principal: "operator", tool: p.tool, object: p.object, outcome: approve ? "approved" : "declined", note: "" });
  if (!approve) return { status: "declined" };
  record({ kind: "action", action_id: p.action_id, principal: p.principal, tool: p.tool, object: p.object, outcome: "executed", rationale: p.rationale, approved_by: "operator", data_class: 4 });
  const e = p.expected_effect;
  const rnti = e.scope.pci === 2 ? 0x4604 : 0x4603;
  const w = { action_id: p.action_id, tool: p.tool, principal: p.principal, kpi: e.kpi, direction: e.direction, deadline: NOW() + e.within_s, rnti, object: p.object, applied: false };
  w.pre = watchLast(w, NOW());
  ag.watch.set(p.action_id, w);
  return { status: "ok", action_id: p.action_id, result: { applied: false, note: `${SAMPLE}; ${p.tool} is recorded as executed in this sample only` } };
}

// ---- dApps ----------------------------------------------------------------------------------------------------------
// The RAN deploy agent's dApp catalog (/deploy/dapps) and ran-live's view of the dApp DUs (/dapps): one rfsim CU/DU with
// the scheduler, spectrum and SRS-ISAC reference dApps active and its e3bridge on, one split-7.2 DU with the scheduler
// dApp only and no bridge. Counters grow with the clock (2000 slots/s at 30 kHz SCS); actions change this sample only.

const DAPP_TAG = "910c70d";
const sha = (s) => createHash("sha256").update(s).digest("hex");
const IFACE = { 65542: ["0x00010006", "B"], 65537: ["0x00010001", "C"], 65538: ["0x00010002", "C"], 65539: ["0x00010003", "A"] };
const ifs = (...ids) => ids.map((id) => ({ id, hex: IFACE[id][0], class: IFACE[id][1], capabilities: 0 }));
const OK_CHECKS = [
  { name: "manifest schema", ok: true, detail: "ocudu.dapp.manifest/v1" },
  { name: "artifact sha256", ok: true, detail: "matches the manifest" },
  { name: "sbom digest", ok: true, detail: "SPDX 2.3, artifact digest listed" },
  { name: "preflight", ok: true, detail: "ocudu-dapp-preflight: ABI v1, symbols resolved, 1000 dry invocations" },
];
const refPkg = (stem, name, cls, iface, placement, artifact, bytes, status, note) => ({
  id: `ref:${stem}`, source: "reference", stem, name, package_id: sha(name).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, "$1-$2-$3-$4-$5"),
  vendor: "OCUDU reference", version: "1.0.0", class: cls, interfaces: iface, placements: [placement], backends: ["cpu"], artifact, bytes,
  sha256: sha(artifact), status, note, uploaded_at: null, user: null, checks: OK_CHECKS,
});
const dappPkgs = new Map([
  refPkg("ref_scheduler_cpu", "org.ocudu.reference.scheduler.cpu", "B", ifs(65542), "in_process", "ref_scheduler_cpu.so", 97744, "tested", "MAC scheduler hook every slot"),
  refPkg("ref_spectrum_cpu", "org.ocudu.reference.spectrum.cpu", "C", ifs(65537), "in_process", "ref_spectrum_cpu.so", 71208, "tested", "UL power per PRB"),
  refPkg("ref_srs_isac_cpu", "org.ocudu.reference.srs_isac.cpu", "C", ifs(65538), "in_process", "ref_srs_isac_cpu.so", 88112, "tested", "needs periodic SRS on the cell"),
  refPkg("ref_srs_isacd_cpu", "org.ocudu.reference.srs_isacd.cpu", "C", ifs(65538), "out_of_process", "ref_srs_isacd_cpu", 412560, "tested", "separate process"),
  refPkg("ref_spectrum_observerd_cpu", "org.ocudu.reference.spectrum_observerd.cpu", "C", ifs(65537), "out_of_process", "ref_spectrum_observerd_cpu", 398024, "untested", "separate process"),
  refPkg("ref_srs_channel_estimator_cpu", "org.ocudu.reference.srs_channel_estimator.cpu", "A", ifs(65539), "in_process", "ref_srs_channel_estimator_cpu.so", 120336, "untested", ""),
].map((p) => [p.id, p]));
const dappCtrs = new Map([["c:spectrum-watch", { id: "c:spectrum-watch", name: "spectrum-watch", image: "docker.io/tossifoundation/spectrum-watch:0.2", args: ["--interval", "1"],
  env: { E3_STREAM: "classc.spectrum" }, note: "logs PRBs above -95 dB", added_at: "2026-11-24 16:20" }]]);
const preflightAt = new Map(); // uploaded package id -> when its preflight ends

function catalogView(t = NOW()) {
  for (const [id, end] of preflightAt) {
    if (t < end) continue;
    const p = dappPkgs.get(id);
    const bad = /corrupt|bad/i.test(p.artifact);
    p.status = bad ? "invalid" : "valid";
    p.note = bad ? "preflight: dlopen failed: invalid ELF header" : "preflight passed";
    p.checks = [...p.checks.filter((c) => c.name !== "preflight"), { name: "preflight", ok: !bad, detail: bad ? "ocudu-dapp-preflight: invalid ELF header" : OK_CHECKS[3].detail }];
    preflightAt.delete(id);
  }
  return { supported: true, why: null, tag: DAPP_TAG, images: { refs: `docker.io/tossifoundation/tossi-dapp-refs:${DAPP_TAG}`, bridge: `docker.io/tossifoundation/tossi-dapp-e3bridge:${DAPP_TAG}` },
    packages: [...dappPkgs.values()], containers: [...dappCtrs.values()] };
}

function upload(b, t = NOW()) {
  const bin = Buffer.from(String(b.artifact_b64 ?? ""), "base64");
  if (!bin.length) throw new Bad(400, "artifact_b64: empty");
  if (bin.length > 900 * 1024) throw new Bad(400, `artifact is ${Math.round(bin.length / 1024)} KB: at most 900 KB`);
  let man;
  try {
    man = JSON.parse(b.manifest);
  } catch {
    throw new Bad(400, "manifest: not JSON");
  }
  try {
    JSON.parse(b.sbom);
  } catch {
    throw new Bad(400, "sbom: not JSON");
  }
  const id = `pkg:${id12()}`, stem = String(b.artifact_name ?? "dapp").replace(/\.so$/, "");
  const cls = ["A", "B", "C"].includes(man.class) ? man.class : "B";
  const p = { id, source: "uploaded", stem, name: man.name ?? b.name ?? stem, package_id: man.package_id ?? randomBytes(16).toString("hex"), vendor: man.vendor ?? "", version: man.version ?? "0.0.0",
    class: cls, interfaces: ifs(cls === "B" ? 65542 : 65537), placements: [String(b.artifact_name).endsWith(".so") ? "in_process" : "out_of_process"], backends: ["cpu"],
    artifact: b.artifact_name, bytes: bin.length, sha256: createHash("sha256").update(bin).digest("hex"), status: "checking", note: "preflight running",
    uploaded_at: new Date(t * 1000).toISOString().slice(0, 16).replace("T", " "), user: "admin", checks: OK_CHECKS.slice(0, 3) };
  dappPkgs.set(id, p);
  preflightAt.set(id, t + 6);
  return p;
}

// the dApp DUs and their instances
const SCHED_SCHEMA = [
  { key: "rank_mode", kind: "str", default: "conventional_passthrough", minimum: null, maximum: null, read_only: false, choices: ["conventional_passthrough", "pf_lite", "round_robin"] },
  { key: "mcs_offset", kind: "int", default: 0, minimum: -5, maximum: 5, read_only: false, choices: null },
  { key: "prb_cap", kind: "int", default: 106, minimum: 1, maximum: 273, read_only: false, choices: null },
  { key: "ewma_alpha", kind: "float", default: 0.1, minimum: 0, maximum: 1, read_only: false, choices: null },
  { key: "abi_version", kind: "int", default: 1, minimum: null, maximum: null, read_only: true, choices: null },
];
const SPEC_SCHEMA = [
  { key: "decimation", kind: "int", default: 17, minimum: 1, maximum: 64, read_only: false, choices: null },
  { key: "average", kind: "bool", default: true, minimum: null, maximum: null, read_only: false, choices: null },
];
const SRS_SCHEMA = [
  { key: "report_period_slots", kind: "int", default: 10, minimum: 1, maximum: 640, read_only: false, choices: null },
  { key: "threshold_db", kind: "float", default: -12.5, minimum: -40, maximum: 0, read_only: false, choices: null },
];
const mkInst = (instance, stem, schema, rate, extra = {}) => {
  const p = dappPkgs.get(`ref:${stem}`);
  return { instance, package_id: p.package_id, name: p.name, state: "active", placement: "in-process", backend: "cpu", generation: 3, binding: "bound", last_incident: null,
    stem, schema, rate, values: Object.fromEntries(schema.map((k) => [k.key, k.default])), ...extra };
};
const dappDus = [
  { pod: "rfsim-du-6f7c9d5b8-x2kqp", ns: "tossi-ran", release: "rfsim", stack: "rfsim-cu-du-dapp", node: "node1", container: "tossi-ran-du", ready: true, bridge: true, error: null,
    insts: [mkInst("1", "ref_scheduler_cpu", SCHED_SCHEMA, 2000, { generation: 5 }), mkInst("2", "ref_spectrum_cpu", SPEC_SCHEMA, 118.4), mkInst("3", "ref_srs_isac_cpu", SRS_SCHEMA, 200)],
    incidents: [{ id: 11, timestamp_ns: (T0 - 2400) * 1e9, instance: "1", cause: "deadline", action: "fallback", detail: "slot 4711: 112 us > 100 us budget, conventional result used" },
      { id: 12, timestamp_ns: (T0 - 900) * 1e9, instance: "3", cause: "invalid_input", action: "skipped", detail: "no SRS configured for rnti 0x4602" }] },
  { pod: "split72-du-58d4b7f9c-q8wmn", ns: "tossi-ran", release: "split72", stack: "split72-cu-du-dapp", node: "node2", container: "tossi-ran-du", ready: true, bridge: false, error: null,
    insts: [mkInst("1", "ref_scheduler_cpu", SCHED_SCHEMA, 2000)], incidents: [] },
];
const dappDu = (q) => {
  const d = dappDus.find((x) => x.pod === q.get("pod") && x.ns === (q.get("ns") ?? x.ns));
  if (!d) throw new Bad(404, `no dApp DU ${q.get("pod")} in ${q.get("ns")}`);
  return d;
};
const dappInst = (d, id) => {
  const i = d.insts.find((x) => x.instance === id);
  if (!i) throw new Bad(404, `no instance ${id} on ${d.pod}`);
  return i;
};
const instView = ({ stem, schema, rate, values, ...i }) => i; // eslint-disable-line no-unused-vars
function duView(d) {
  return { pod: d.pod, ns: d.ns, release: d.release, stack: d.stack, node: d.node, container: d.container, ready: d.ready, bridge: d.bridge, error: d.error,
    packages: [...new Set(d.insts.map((i) => i.stem))].map((s) => {
      const p = dappPkgs.get(`ref:${s}`);
      return { package_id: p.package_id, name: p.name, version: p.version, signature: "unsigned", sbom: "verified", interfaces: p.interfaces.map((x) => ({ id: x.id, class: x.class })) };
    }),
    instances: d.insts.map(instView),
    health: { total: d.incidents.length, deadline_misses: d.incidents.filter((x) => x.cause === "deadline").length, fallbacks: 18, breaker_opened: 0, breaker_state: "closed", quarantined: 0 } };
}
function dappMetrics(d, i, t = NOW()) {
  const run = t - T0 + 12.5; // seconds the instance has run (25018 slots at start)
  const on = i.state === "active" || i.state === "shadow";
  const n = Math.floor(run * i.rate * (on ? 1 : 0.2));
  const host = { "host.lifecycle_state": on ? 2 : 1, "host.breaker_state": 0, "host.breaker_failures": 0, "host.activity.invocations": n };
  if (i.stem === "ref_scheduler_cpu") {
    const calls = n + 18;
    return { ...host, "class_b.policy.invocations": calls, "class_b.policy.accepted": n, "class_b.policy.evaluation_accepted": 0, "class_b.policy.fallbacks": 18,
      "class_b.policy.validation_rejections": 0, "class_b.policy.deadline_misses": d.incidents.filter((x) => x.cause === "deadline").length,
      "class_b.policy.dapp_time_ns": Math.round(calls * (2050 + 150 * Math.sin(t / 7))), "class_b.policy.total_time_ns": Math.round(calls * 3400) };
  }
  return { ...host, "class_c.route.publications": n, "class_c.route.payload_bytes": n * (i.stem === "ref_spectrum_cpu" ? 424 : 1536), "class_c.route.drops.backpressure": 0, "class_c.route.drops.invalid": 0 };
}
function dappLive(d, t = NOW()) {
  if (!d.bridge) return { bridge: false };
  const run = t - T0 + 10;
  const stream = (i, iface, size) => ({ count: Math.floor(run * i.rate), rate_hz: r1(i.rate * (1 + 0.01 * jit(i.stem, Math.floor(t)))), dropped: 0,
    last_seq: 19231 + Math.floor(run * i.rate), age_s: r2(0.05 + 0.05 * rnd(i.stem, Math.floor(t))), bytes: Math.floor(run * i.rate) * size, interface: iface });
  const [, spec, srs] = d.insts;
  const k = Math.floor(t);
  const prb = Array.from({ length: 106 }, (_, p) => r1(-112 + 3 * jit("prb", k * 131 + p) + (p >= 20 && p < 52 ? 34 + 2 * jit("ue", k * 7 + p) : 0) + (p >= 70 && p < 78 ? 18 : 0)));
  return {
    e3: { connected: true, since: T0 - 3600, advertised: ["0x00010001", "0x00010002", "0x00010006"], subscribed: ["0x00010001", "0x00010002"], reconnects: 0, error: null },
    streams: { "classc.spectrum": stream(spec, "0x00010001", 424), "classc.srs_isac": stream(srs, "0x00010002", 1536) },
    spectrum: spec.state === "active" ? { nof_prb: 106, prb_power_db: prb, age_s: 0.4 } : null,
    health: { ok: true },
  };
}
function dappAction(b) {
  const d = dappDus.find((x) => x.pod === b.pod && x.ns === b.ns);
  if (!d) return { ok: false, error: `no dApp DU ${b.pod} in ${b.ns}` };
  const job = `job-${id6()}`, dry = !!b.dry_run;
  if (b.op === "lifecycle") {
    const i = d.insts.find((x) => x.instance === b.instance);
    if (!i) return { ok: false, error: `no instance ${b.instance}` };
    const to = { activate: "active", deactivate: "inactive", shadow: "shadow", unload: "unloaded", retry: i.state, probe: i.state }[b.action];
    if (!to) return { ok: false, error: `unknown action ${b.action}` };
    if (!dry) {
      if (b.action === "unload") d.insts = d.insts.filter((x) => x !== i);
      else i.state = to;
    }
    return { ok: true, status: "accepted", job, output: `job=${job}\ninstance=${i.instance}\naction=${b.action}\ndry_run=${dry}\nstate=${dry ? i.state : to}\n(${SAMPLE})` };
  }
  if (b.op === "config_set") {
    const i = d.insts.find((x) => x.instance === b.instance);
    if (!i) return { ok: false, error: `no instance ${b.instance}` };
    if (b.generation !== i.generation) return { ok: false, error: `generation ${b.generation} is stale: the instance is at ${i.generation}` };
    for (const [k, v] of Object.entries(b.set ?? {})) {
      const s = i.schema.find((x) => x.key === k);
      if (!s || s.read_only) return { ok: false, error: `${k}: not a writable key` };
      if (s.minimum != null && v < s.minimum) return { ok: false, error: `${k}: below ${s.minimum}` };
      if (s.maximum != null && v > s.maximum) return { ok: false, error: `${k}: above ${s.maximum}` };
    }
    if (!dry) {
      Object.assign(i.values, b.set);
      i.generation += 1;
    }
    return { ok: true, status: "accepted", job, output: `job=${job}\ngeneration=${i.generation}\nboundary=${b.boundary ?? "slot"}\ndry_run=${dry}\n(${SAMPLE})` };
  }
  if (b.op === "incidents_clear") {
    d.incidents = d.incidents.filter((x) => x.id > Number(b.through));
    return { ok: true, status: "accepted", job, output: `cleared through ${b.through}` };
  }
  return { ok: false, error: `unknown op ${b.op}` };
}
/** An operator's proposal of a dApp change through the agents' gateway: it waits for approval like an agent's. */
function proposeDapp(tool, b, t = NOW()) {
  const a = b.args ?? {};
  if (!a.pod || !a.instance) throw new Bad(400, "args: pod and instance are required");
  if (!String(b.rationale ?? "").trim()) throw new Bad(400, "rationale is required");
  if (ag.killed) return { status: "denied", reason: "kill switch engaged" };
  const id = id12(), object = `dapp:${a.pod}/${a.instance}`;
  const p = { id, action_id: id, principal: "operator:nms", tool, args: a, object, data_class: 4, mode: "approval", reason: `${tool} is L3: it needs your approval`, created: t,
    rationale: b.rationale, confidence: null, expected_effect: { scope: {}, within_s: 120, ...(b.expected_effect ?? {}) } };
  ag.pending.set(id, p);
  record({ kind: "action", action_id: id, principal: p.principal, tool, object, data_class: 4, outcome: "awaiting_approval", reason: p.reason }, t);
  return { status: "pending", action_id: id, reason: p.reason };
}
const DAPP_ROUTES = [
  ["GET", /^\/deploy\/dapps\/catalog$/, () => [200, catalogView()]],
  ["POST", /^\/deploy\/dapps\/packages$/, (m, q, b) => [201, upload(b)]],
  ["GET", /^\/deploy\/dapps\/packages\/([^/]+)$/, (m) => {
    catalogView();
    const p = dappPkgs.get(decodeURIComponent(m[1]));
    if (!p) throw new Bad(404, "no such package");
    return [200, p];
  }],
  ["DELETE", /^\/deploy\/dapps\/packages\/([^/]+)$/, (m) => {
    const id = decodeURIComponent(m[1]), p = dappPkgs.get(id);
    if (!p) throw new Bad(404, "no such package");
    if (p.source === "reference") throw new Bad(409, "reference packages come with the dApp image");
    dappPkgs.delete(id);
    return [200, { deleted: id }];
  }],
  ["GET", /^\/deploy\/dapps\/containers$/, () => [200, { containers: [...dappCtrs.values()] }]],
  ["POST", /^\/deploy\/dapps\/containers$/, (m, q, b) => {
    const name = String(b.name ?? "").trim();
    if (!/^[a-z0-9]([a-z0-9-]{0,40}[a-z0-9])?$/.test(name)) throw new Bad(400, "name: lower-case letters, digits and -");
    if (!/^[\w./:@-]+$/.test(String(b.image ?? ""))) throw new Bad(400, "image: not an image reference");
    if (dappCtrs.has(`c:${name}`)) throw new Bad(409, `c:${name} exists`);
    const c = { id: `c:${name}`, name, image: b.image, args: b.args ?? [], env: b.env ?? {}, note: b.note ?? "", added_at: new Date().toISOString().slice(0, 16).replace("T", " ") };
    dappCtrs.set(c.id, c);
    return [201, c];
  }],
  ["DELETE", /^\/deploy\/dapps\/containers\/([^/]+)$/, (m) => {
    const id = decodeURIComponent(m[1]);
    if (!dappCtrs.delete(id)) throw new Bad(404, "no such container dApp");
    return [200, { deleted: id }];
  }],
  ["GET", /^\/dapps\/state$/, () => [200, { dus: dappDus.map(duView) }]],
  ["GET", /^\/dapps\/metrics$/, (m, q) => {
    const d = dappDu(q);
    return [200, { metrics: dappMetrics(d, dappInst(d, q.get("instance"))), at: Date.now() }];
  }],
  ["GET", /^\/dapps\/config$/, (m, q) => {
    const i = dappInst(dappDu(q), q.get("instance"));
    return [200, { generation: i.generation, values: i.values, schema: i.schema }];
  }],
  ["GET", /^\/dapps\/incidents$/, (m, q) => [200, { incidents: dappDu(q).incidents }]],
  ["GET", /^\/dapps\/jobs$/, (m, q) => [200, { jobs: [{ job: "job-1a2b3c", state: "succeeded", instance: dappDu(q).insts[0]?.instance ?? null, op: "config_set" }] }]],
  ["GET", /^\/dapps\/live$/, (m, q) => [200, dappLive(dappDu(q))]],
  ["POST", /^\/dapps\/action$/, (m, q, b) => [200, dappAction(b)]],
  ["POST", /^\/agents\/tools\/(set_dapp_config|set_dapp_state)$/, (m, q, b) => [200, proposeDapp(m[1], b)]],
];

// ---- routes ---------------------------------------------------------------------------------------------------------

const num = (q, k, d) => {
  const v = q.get(k);
  return v == null || v === "" || Number.isNaN(Number(v)) ? d : Number(v);
};
const csv = (s) => (s ? new Set(s.split(",").map((x) => x.trim()).filter(Boolean)) : null);
const proc = (id) => {
  const p = procs.get(id);
  if (!p) throw new Bad(404, "no such process");
  return p;
};
const sim = (n) => {
  const s = sims.get(Number(n));
  if (!s) throw new Bad(404, "no such UE");
  return s;
};

function logSources(t = NOW()) {
  const out = [], seen = new Set();
  const size = (path) => (path === "/tmp/gnb.log" ? 41_000_000 + Math.round((t - (T0 - 9400)) * 9_800) : 180_000 + Math.round((t - (T0 - 8000)) * 6));
  for (const p of procs.values())
    for (const [kind, path] of [["app log", p.app_log], ["console", p.console]]) {
      if (!path || seen.has(path)) continue;
      seen.add(path);
      out.push({ id: `${p.id}:${kind}`, label: `${p.name} #${p.id} · ${kind}`, path, size: size(path), proc: p.id });
    }
  return out;
}

function consoleText(p, t = NOW()) {
  const lines = [`$ sudo ${REPO}/${p.binary} -c ${REPO}/${p.config}`, "", "--== OCUDU gNB (commit 0fc9ea011d) ==--", "",
    `Connecting to AMF on ${AMF}`, "Available radio types: rfsimulator.", ""];
  if (!p.serves) {
    for (const c of p.peers.cells) lines.push(`Cell pci=${c.pci}, bw=${c.bw_mhz} MHz, ${c.antennas_dl}T${c.antennas_ul}R, dl_arfcn=${c.dl_arfcn} (n${c.band}), dl_freq=${c.dl_mhz} MHz`);
    if (p.end && t >= p.end.t) lines.push("", `Error: ${p.why || "start-up failed"}`, "", `[tossi-nms] ${p.name} exited with code ${p.end.code}. Press Enter to close this window.`);
    return lines.join("\n");
  }
  lines.push("Cell pci=1, bw=40 MHz, 1T1R, dl_arfcn=632628 (n78), dl_freq=3489.42 MHz, dl_ssb_arfcn=632256, ul_freq=3489.42 MHz",
    "Cell pci=2, bw=20 MHz, 1T1R, dl_arfcn=520002 (n41), dl_freq=2600.01 MHz, dl_ssb_arfcn=519850, ul_freq=2600.01 MHz", "", "Remote control server listening on 0.0.0.0:8001", `N2: Connection to AMF on ${AMF} completed`, "==== gNB started ===", "Type <h> to view help");
  if (p.id === "3") lines.push("", "Assertion failed: h_id < MAX_NOF_HARQS (ul_harq_manager.cpp:218)", "Aborted (core dumped)", "", "[tossi-nms] gnb exited with code 134. Press Enter to close this window.");
  else if (p.end && t >= p.end.t) lines.push("", "^C", "Stopping ..", "gNB stopped", "", `[tossi-nms] gnb exited with code ${p.end.code}. Press Enter to close this window.`);
  return lines.join("\n");
}

function cmdReply(endpoint, cmd, args) {
  if (!linkUp(endpoint)) throw new Bad(502, `remote control ${endpoint} unreachable`);
  record({ kind: "action", action_id: id12(), principal: "operator", tool: "raw_command", object: `raw:${endpoint}`, outcome: "executed", reason: `${cmd} ${JSON.stringify(args ?? {})}`.slice(0, 200), data_class: 4 });
  const nci = args?.cgi?.nci;
  const NCIS = { 6733825: 1, 6733826: 2 };
  if (cmd.startsWith("cell_")) {
    if (!(nci in NCIS)) return { cmd, error: `no cell with NCI ${nci} (this gNB: 6733825 for PCI 1, 6733826 for PCI 2)` };
    if (cmd === "cell_status") return { cmd, result: { pci: NCIS[nci], nci, plmn: args.cgi.plmn, administrative_state: "unlocked", operational_state: "enabled", barred: false, note: "sample RAN: a sample status" } };
  }
  return { cmd, result: { applied: false, note: `${SAMPLE}; ${cmd} would go to ${endpoint} here` } };
}

const routes = [
  ...DAPP_ROUTES,
  ["GET", /^\/health$/, () => [200, { ok: true, auth: false }]],
  ["GET", /^\/inventory$/, () => [200, { ...INVENTORY, sudo: true }]],
  // another RAN server's RAN backend, as the NMS reads it once it reads one per server (only the sample answers today)
  ["GET", /^\/at\/([^/]+)\/state$/, (m) => {
    const r = RAN_SERVERS.find((o) => o.address === decodeURIComponent(m[1]) && o.stack);
    if (!r) throw new Bad(404, `no RAN backend for ${m[1]}`);
    return [200, otherRanState(r, NOW())];
  }],
  ["GET", /^\/state$/, () => {
    const t = NOW();
    return [200, { ts: t, procs: [...procs.values()].map((p) => procView(p, t)), links: [...linkEndpoints].map((e) => ({ endpoint: e, up: linkUp(e, t) })), cells: cellsSnapshot(t), alarms: [...alarms.active.values()] }];
  }],
  ["POST", /^\/procs$/, (m, q, b) => {
    const t = NOW();
    if (!INVENTORY.binaries.includes(b.binary)) throw new Bad(400, `unknown binary ${b.binary}`);
    if (!INVENTORY.configs.includes(b.config)) throw new Bad(400, `unknown config ${b.config}`);
    const p = mkProc(String(++procSeq), b.binary, b.config, t);
    const rfsim = b.binary === "build_ntn/apps/gnb/gnb" && /\/gnb[^/]*rfsim[^/]*$/.test(b.config);
    const busy = [...procs.values()].find((x) => x !== p && x.serves && alive(x, t));
    if (rfsim && !busy) servesCells(p);
    else {
      p.end = { t: t + 3, code: 1 };
      const gnb = b.binary.endsWith("/gnb"), rfsimCfg = /rfsim/.test(b.config);
      p.why = rfsim ? `rfsim server port ${settings.port} is already in use (${busy.name} #${busy.id})`
        : gnb && rfsimCfg ? "rfsimulator not compiled into this build (ENABLE_RFSIM=OFF)"
        : gnb ? "sample RAN: no radio hardware here (O-RU, PTP and DPDK are missing)" : "sample RAN: only the rfsim gNB runs in this sample";
    }
    event("info", `${p.name} #${p.id}`, `Started with ${p.config}`, t);
    return [200, procView(p, t)];
  }],
  ["POST", /^\/procs\/([^/]+)\/stop$/, (m, q) => {
    const p = proc(m[1]), t = NOW();
    if (alive(p, t) && !p.stopReq) {
      p.stopReq = true;
      const force = q.get("force") === "true";
      if (!p.end || p.end.t > t) p.end = { t: t + (force ? 0.2 : 1.5), code: force ? 129 : 0 };
      if (p.iv && p.iv[1] == null) p.iv[1] = p.end.t;
    }
    return [200, procView(p, t)];
  }],
  ["DELETE", /^\/procs\/([^/]+)$/, (m) => {
    const p = procs.get(m[1]);
    if (p && !alive(p)) {
      setAlarm(`proc/${p.id}`, false, "", "", "");
      procs.delete(p.id);
    }
    return [200, { ok: true }];
  }],
  ["GET", /^\/procs\/([^/]+)\/log$/, (m, q) => {
    const p = proc(m[1]), lines = Math.min(num(q, "lines", 400), 5000);
    if (q.get("which") === "app") {
      const t = NOW(), end = p.end && t >= p.end.t ? p.end.t : t;
      return [200, { text: gnbLog(end - 120, end).slice(-lines).map(asText).join("\n") }];
    }
    return [200, { text: consoleText(p).split("\n").slice(-lines).join("\n") }];
  }],
  ["POST", /^\/cmd$/, (m, q, b) => [200, cmdReply(b.endpoint, b.cmd, b.args)]],
  ["GET", /^\/alarms$/, () => [200, { active: [...alarms.active.values()], history: alarms.history }]],
  ["DELETE", /^\/alarms\/history$/, () => {
    alarms.history = [];
    return [200, { ok: true }];
  }],
  ["GET", /^\/ues$/, (m, q) => {
    const t = NOW(), within = num(q, "within_s", 900);
    const out = [];
    for (const u of allUes(t - within, t)) {
      const ends = u.iv.filter(([a]) => a <= t);
      if (!ends.length) continue;
      const kl = ueOn(u, Math.floor(t)) ? Math.floor(t) : (() => {
        let best = null;
        for (const [a, b] of ends) {
          const e = Math.min(b ?? t, t);
          for (let k = Math.floor(e - 0.001); k >= a && k > e - 3600; k--) if (ueOn(u, k)) { best = Math.max(best ?? -Infinity, k); break; }
        }
        return best;
      })();
      if (kl == null || t - kl >= within) continue;
      const cell = CELLS.find((c) => c.cfg.pci === u.pci);
      const metrics = cellReport(cell, kl).ues.find((x) => x.rnti === u.rnti) ?? ueReport(u, kl);
      const simUe = [...sims.values()].find((s) => s.base === u);
      out.push({ endpoint: EP, rnti: u.rnti, first: u.iv[0][0], last: kl + cell.off, pci: u.pci, live: t - (kl + cell.off) < 5, metrics, imsi: simUe ? simUe.imsi : null, config: cellConfig(EP, u.pci, t) });
    }
    out.sort((a, b) => (a.live === b.live ? b.first - a.first : a.live ? -1 : 1));
    return [200, { ues: out }];
  }],
  ["GET", /^\/logs\/telemetry$/, (m, q) => {
    const t = NOW(), since = Math.min(num(q, "since_s", 120), 3600), limit = Math.min(num(q, "limit", 300), 2000);
    const lp = q.get("layers");
    const layers = (lp == null ? LAYERS : [...(csv(lp) ?? [])]).filter((x) => LAYERS.includes(x));
    const rnti = q.get("rnti") ? Number(q.get("rnti")) : null, ue = q.get("ue") ? Number(q.get("ue")) : null;
    const ues = allUes(t - since, t), rows = [], counts = {};
    for (const l of layers) counts[l] = 0;
    // newest first; once enough rows are in, only the message counts are kept up
    for (let k = Math.floor(t); k > t - since; k--) {
      if (!served(k)) continue;
      for (const l of layers) {
        if (rows.length >= limit) {
          counts[l] += l === "mac" ? CELLS.length : l === "rlc" ? ues.filter((u) => ueOn(u, k)).length : l === "app" ? (k % 5 === 0 ? 1 : 0) : l === "ru" ? 0 : 1;
          continue;
        }
        const recs = telemetryAt(l, k, ues);
        counts[l] += l === "mac" ? CELLS.length : l === "rlc" ? recs.length : recs.length ? 1 : 0;
        for (const r of recs) if ((rnti == null && ue == null) || (rnti != null && r.rnti === rnti) || (ue != null && r.ue === ue)) rows.push(r);
      }
    }
    rows.sort((a, b) => a.t - b.t);
    return [200, { records: rows.slice(-limit), counts, available: ["app", "mac", "pdcp", "phy", "rlc", "rrc"] }];
  }],
  ["GET", /^\/logs\/ue$/, (m, q) => [200, { series: ueSeries(Number(q.get("rnti")), num(q, "since_s", 300)) }]],
  ["GET", /^\/logs\/ue-flow$/, (m, q) => {
    const t = NOW(), rnti = Number(q.get("rnti"));
    const out = { source: "/tmp/gnb.log", lanes: LANES, events: [], ue_index: null };
    const u = allUes(t - 86400, t).find((x) => x.rnti === rnti);
    const s = u ? latestAttach(u, t) : null;
    if (!u || s == null || !served(s + 0.5)) return [200, out];
    const events = attachLines(u, s).map(flowEvent).filter(Boolean);
    const end = u.iv.find(([a]) => a === s)[1];
    if (end != null && end <= t) events.push(...leaveLines(u, end).filter((l) => SIG_TAGS.has(l.tag)).map(flowEvent).filter(Boolean));
    return [200, { ...out, events: events.slice(-600), ue_index: u.ue, truncated: events.length > 600 }];
  }],
  ["GET", /^\/logs\/ue-log$/, (m, q) => {
    const t = NOW(), rnti = Number(q.get("rnti")), levels = csv(q.get("levels")), text = (q.get("q") ?? "").slice(0, 200).toLowerCase(), lines = Math.min(num(q, "lines", 500), 3000);
    const u = allUes(t - 86400, t).find((x) => x.rnti === rnti);
    const s = u ? latestAttach(u, t) : null;
    if (!u || s == null) return [200, { source: "/tmp/gnb.log", lines: [], ue_index: null, total: 0 }];
    const end = Math.min(u.iv.find(([a]) => a === s)[1] ?? t, t);
    const got = [...attachLines(u, s)];
    for (let k = Math.floor(s) + 1; k <= end && got.length < 20000; k++) if (ueOn(u, k)) got.push(...ueLinesAt(u, k));
    if (end < t) got.push(...leaveLines(u, end));
    const keep = got.filter((l) => (!levels || levels.has(l.level)) && (!text || asText(l).toLowerCase().includes(text))).map((l) => ({ ...entry(l), text: l.text.slice(0, 400) }));
    return [200, { source: "/tmp/gnb.log", ue_index: u.ue, lines: keep.slice(-lines), total: keep.length }];
  }],
  ["GET", /^\/logs\/sources$/, () => [200, { sources: logSources() }]],
  // AI studio's data lake (live: ran-ai.mjs): two sample datasets of an ai-ran-bsr run
  ["GET", /^\/ai\/datasets$/, () => {
    const t = Math.floor(NOW()), run = "2026-11-15T09-20-01Z_ai-bsr-du-0";
    const ds = (file, feature, rows, bytes, ago) => ({ id: `run:ai-bsr/${run}/var__log__tossi-ran__ml__${file}`, source: "ran",
      release: "ai-bsr", run, pod: "ai-bsr-du-0", node: "node1", image: "tossifoundation/tossi-ran-rfsim-du:latest",
      started: "2026-11-15T09:20:01Z", file, kind: "csv", feature, bytes, mtime: t - ago, rows,
      columns: ["timestamp_ms", "rnti", "bsr_bytes", "periodicity_sf", "scenario"], keep: false });
    return [200, { runs_dir: true, datasets: [ds("bsr_ml_dataset_20261115_092001.csv", "bsr", 11191, 912384, 300),
      ds("csi_ml_dataset_20261115_070339.csv", "csi", 16063, 2215040, 7200)] }];
  }],
  ["GET", /^\/logs\/file$/, (m, q) => {
    const t = NOW(), src = logSources(t).find((x) => x.id === q.get("src"));
    if (!src) throw new Bad(400, "unknown log source");
    const layers = csv(q.get("layers")), levels = csv(q.get("levels")), rnti = q.get("rnti") ? Number(q.get("rnti")) : null, ue = q.get("ue") ? Number(q.get("ue")) : null;
    const ql = (q.get("q") ?? "").slice(0, 200).toLowerCase().trim(), lines = Math.min(num(q, "lines", 400), 3000), windowMb = Math.min(num(q, "window_mb", 8), 256);
    const scanned = Math.min(src.size, Math.max(1, windowMb) * 1048576);
    let all;
    if (src.id.endsWith(":console")) all = consoleText(procs.get(src.proc), t).split("\n").map((x) => ({ t: "", layer: "", level: "", text: x }));
    else {
      // a file several runs write ends where the last of them stopped or crashed (the newest lines are its), not where
      // the run it is listed under (the first) did; while one of them runs, now
      const writers = [...procs.values()].filter((x) => x.app_log === src.path);
      const end = !writers.length || writers.some((x) => alive(x, t)) ? t : Math.max(...writers.map((x) => (x.end && t >= x.end.t ? x.end.t : t)));
      all = gnbLog(end - clamp(windowMb * 75, 60, 1200), end).map(entry);
    }
    const counts = {};
    for (const e of all) if (e.layer) counts[e.layer] = (counts[e.layer] ?? 0) + 1;
    const pats = [];
    if (rnti != null) pats.push(new RegExp(`rnti=(?:${hex(rnti)}|0x${rnti.toString(16)}|${rnti})\\b`, "i"));
    if (ue != null) pats.push(new RegExp(`\\bue(?:_index|_idx)?=${ue}\\b`));
    const kept = all.filter((e) => (!layers || layers.has(e.layer)) && (!levels || levels.has(e.level)) && (!pats.length || pats.some((p) => p.test(e.text))) && (!ql || e.text.toLowerCase().includes(ql)));
    return [200, { entries: kept.slice(-lines), matched: kept.length, layers: counts, path: src.path, size: src.size, scanned, read_at: t }];
  }],
  // servers
  ["GET", /^\/servers$/, () => {
    const t = NOW();
    return [200, { servers: serversView(t), procs: [...procs.values()].map((p) => procView(p, t)), links: [...linkEndpoints].map((e) => ({ endpoint: e, up: linkUp(e, t) })),
      cells: cellsSnapshot(t).map((c) => ({ endpoint: c.endpoint, pci: c.pci, stale: c.stale, dl_bps: c.dl_bps, ul_bps: c.ul_bps, ues: c.ues.length })) }];
  }],
  ["POST", /^\/servers$/, (m, q, b) => {
    const host = String(b.host ?? "").trim(), user = String(b.user ?? "").trim(), port = Number(b.port ?? 22), endpoints = (b.endpoints ?? []).map((e) => String(e).trim()).filter(Boolean);
    if (!/^[A-Za-z0-9][A-Za-z0-9.\-:]{0,252}$/.test(host) || host.startsWith("-")) throw new Bad(400, "host: hostname or IP address");
    if (!/^[a-z_][a-z0-9_.-]{0,31}$/.test(user)) throw new Bad(400, "user: a Unix user name");
    if (!(port >= 1 && port <= 65535)) throw new Bad(400, "port: 1-65535");
    const bad = endpoints.filter((e) => !/^[A-Za-z0-9.-]+:\d{1,5}$/.test(e));
    if (bad.length) throw new Bad(400, `endpoints must be host:port, got ${JSON.stringify(bad)}`);
    let id = (String(b.name || host).toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 40)) || "server";
    while (id === "local" || servers.some((s) => s.id === id)) id += "-2";
    const s = { id, name: String(b.name ?? "").trim().slice(0, 60) || host, host, user, port, role: String(b.role ?? "").trim().slice(0, 60), endpoints };
    servers.push(s);
    for (const e of endpoints) linkEndpoints.add(e);
    return [200, s];
  }],
  ["DELETE", /^\/servers\/([^/]+)$/, (m) => {
    const i = servers.findIndex((s) => s.id === m[1]);
    if (i >= 0) servers.splice(i, 1);
    probes.delete(m[1]);
    return [200, { ok: true }];
  }],
  ["POST", /^\/servers\/probe$/, () => {
    const t = NOW();
    probedAt = t;
    for (const s of servers) probes.set(s.id, t);
    return [200, { servers: serversView(t) }];
  }],
  // rfsim UEs
  // the UE simulator as the RAN backend serves it now: OAI nrUE pods (the deploy agent's ue-sim stack) on an rfsim gNB pod
  ["GET", /^\/uesim$/, () => [200, { ues: podUes() }]],
  ["GET", /^\/deploy\/ues$/, () => [200, ueSimView()]],
  ["PUT", /^\/deploy\/ues\/settings$/, (m, q, b) => {
    const st = b?.settings ?? {};
    if (st.UES) UESIM.count = Number(st.UES);
    return [200, { ok: true }];
  }],
  ["GET", /^\/deploy\/ues\/config$/, () => [200, ueSimConfig()]],
  ["PUT", /^\/deploy\/ues\/config$/, (m, q, b) => {
    for (const [k, v] of Object.entries(b?.settings ?? {})) if (v === "") delete UESIM.own[k]; else UESIM.own[k] = v;
    return [200, { ok: true }];
  }],
  ["GET", /^\/deploy\/ues\/diagnose$/, () => [200, ueSimDiagnose()]],
  ["POST", /^\/deploy\/ues\/fix$/, (m, q, b) => {
    if (b?.id !== "add-subscribers") throw new Bad(404, "unknown fix");
    for (const s of sims.values()) coreKnows.add?.(s.imsi);
    return [200, { done: ["Added the missing subscribers to TOSSI Core", "Restarted the rejected UEs"] }];
  }],
  ["GET", /^\/deploy\/ues\/gnb-log$/, (m, q) => [200, { text: gnbPodLog(Math.min(num(q, "lines", 400), 2000)) }]],
  ["POST", /^\/uesim\/ues\/(\d+)\/iperf$/, (m, q, b) => {
    const v = simView(sim(m[1]));
    if (!v.ip) throw new Bad(409, "the UE has no PDU session: no tunnel to test through");
    const dl = (b?.direction ?? "down") === "down";
    return [200, { target: b?.target === "node" ? "iperf3 pod on the UE's node" : b?.target, direction: dl ? "downlink" : "uplink", seconds: Number(b?.seconds ?? 5), mbps: r1((dl ? 38 : 9) * (0.8 + 0.2 * rnd(`ip${m[1]}`, Math.floor(NOW())))) }];
  }],
  ["POST", /^\/uesim\/ues\/(\d+)\/ping$/, (m, q, b) => {
    const v = simView(sim(m[1]));
    if (!v.ip) throw new Bad(409, "the UE has no PDU session: no tunnel to ping through");
    return [200, { target: b?.target ?? settings.dn, sent: 5, received: 5, rtt_avg_ms: r1(9 + 4 * rnd(`pg${m[1]}`, Math.floor(NOW()))) }];
  }],
  ["PUT", /^\/uesim\/settings$/, (m, q, b) => {
    const next = { ...settings, ...clean(b, SETTING_FIELDS) };
    if (!TREES.includes(next.oai_dir)) throw new Bad(400, `${next.oai_dir} has no tools/scripts/multi-ue.sh: not an OAI tree`);
    const bin = next.ue_bin || `${next.oai_dir}/cmake_targets/ran_build/build/nr-uesoftmodem`;
    if (!CANDIDATES.includes(bin)) throw new Bad(400, `${bin} is not an executable nr-uesoftmodem (build the UE, or set its path)`);
    Object.assign(settings, next);
    return [200, { ...settings }];
  }],
  ["POST", /^\/uesim\/ues$/, (m, q, b) => {
    const { count = 1, start = false, ...fields } = b;
    const n = Number(count);
    if (!(n >= 1 && n <= 55)) throw new Bad(400, "count: 1-55");
    const ids = simAdd(n, fields);
    if (start) ids.forEach((id, i) => simStart(sims.get(id), i * settings.stagger_s));
    return [200, { added: ids }];
  }],
  ["PUT", /^\/uesim\/ues\/(\d+)$/, (m, q, b) => {
    const s = sim(m[1]), fl = clean(b, UE_FIELDS);
    if (fl.imsi && [...sims.values()].some((u) => u !== s && u.imsi === fl.imsi)) throw new Bad(400, `IMSI ${fl.imsi} is already used by another UE`);
    Object.assign(s, fl);
    const { runIv, startedAt, base, reject, ...v } = s; // eslint-disable-line no-unused-vars
    return [200, v];
  }],
  ["DELETE", /^\/uesim\/ues\/(\d+)$/, (m) => {
    const s = sim(m[1]);
    simStop(s);
    sims.delete(s.id);
    return [200, { ok: true }];
  }],
  ["POST", /^\/uesim\/ues\/(\d+)\/([a-z]+)$/, (m) => {
    const s = sim(m[1]), a = m[2];
    if (a === "start") simStart(s);
    else if (a === "stop") simStop(s);
    else if (a === "restart") {
      simStop(s);
      simStart(s, 2);
    } else if (a === "ping") {
      const v = simView(s);
      if (!v.ip) return [200, { ok: false, text: "ping: oaitun_ue1: no such device (the UE has no PDU session)" }];
      const ms = [1, 2, 3, 4].map((i) => r1(9 + 4 * rnd(`ping${s.id}`, Math.floor(NOW()) + i)));
      return [200, { ok: true, text: `[sample RAN: a sample reply, no packets were sent]\nPING ${settings.dn} (${settings.dn}) from ${v.ip} oaitun_ue1: 56(84) bytes of data.\n${ms.map((x, i) => `64 bytes from ${settings.dn}: icmp_seq=${i + 1} ttl=63 time=${x} ms`).join("\n")}\n\n--- ${settings.dn} ping statistics ---\n4 packets transmitted, 4 received, 0% packet loss, time 905ms` }];
    } else throw new Bad(404, "unknown action");
    return [200, { ok: true }];
  }],
  ["POST", /^\/uesim\/all\/([a-z]+)$/, (m) => {
    if (!["start", "stop"].includes(m[1])) throw new Bad(404, "unknown action");
    if (!sims.size) throw new Bad(400, "no UEs yet: add some, or deploy 10 / 20 / 30");
    const t = NOW();
    if (m[1] === "start") {
      const todo = [...sims.values()].sort((a, b) => a.id - b.id).filter((s) => !simRunning(s, t));
      todo.forEach((s, i) => simStart(s, i * settings.stagger_s, t));
      return [200, { ok: true, count: todo.length }];
    }
    for (const s of sims.values()) simStop(s, t);
    return [200, { ok: true, count: sims.size }];
  }],
  // as the real backend answers on a host without the OAI CN5G tutorial database: this RAN's core is TossiCore, whose
  // subscribers are added on the Subscribers page
  ["POST", /^\/uesim\/provision$/, () => [502, { detail: "OAI core database: Error response from daemon: No such container: mysql" }]],
  ["POST", /^\/uesim\/fleet\/(\d+)$/, (m) => {
    const n = Number(m[1]), t = NOW();
    if (!(n >= 1 && n <= 55)) throw new Bad(400, "count: 1-55");
    for (const s of [...sims.values()]) if (s.id > n) {
      simStop(s, t);
      sims.delete(s.id);
    }
    if (sims.size < n) simAdd(n - sims.size, {});
    const todo = [...sims.values()].sort((a, b) => a.id - b.id).filter((s) => !simRunning(s, t));
    todo.forEach((s, i) => simStart(s, i * settings.stagger_s, t));
    return [200, { ok: true, ues: sims.size, started: todo.length }];
  }],
  ["GET", /^\/uesim\/ues\/(\d+)\/log$/, (m, q) => [200, { text: simLog(sim(m[1]), Math.min(num(q, "lines", 400), 20000), (q.get("q") ?? "").trim()) }]],
  // the RAN deploy agent's servers, what runs, a stack's server and readiness, E2, radios and its chat (sample)
  ["GET", /^\/deploy\/targets$/, () => [200, { targets: ["host"], selected: "host" }]],
  ["POST", /^\/deploy\/targets$/, () => [200, { ok: true, selected: "host" }]],
  ["GET", /^\/deploy\/running$/, () => [200, { running: STACKS.filter((x) => x.deployed).map((x) => {
    const r = RAN_SERVERS.find((o) => o.stack === x.name) ?? RAN_SERVERS[0];
    return { stack: x.name, group: x.group, server: r.server, address: r.address, state: "running" };
  }) }]],
  ["GET", /^\/deploy\/stacks\/([^/]+)\/placement$/, (m) => {
    const s = stackOf(m[1]);
    const split = (s.components ?? []).includes("ocudu-cu");
    return [200, { placement: split ? { cu: "host", du: "host" } : { gnb: "host" }, splittable: split, servers: ["host"], selected: "host" }];
  }],
  ["PUT", /^\/deploy\/stacks\/([^/]+)\/placement$/, (m) => {
    const s = stackOf(m[1]);
    const split = (s.components ?? []).includes("ocudu-cu");
    return [200, { placement: split ? { cu: "host", du: "host" } : { gnb: "host" }, splittable: split, servers: ["host"], selected: "host" }];
  }],
  ["GET", /^\/deploy\/stacks\/([^/]+)\/report$/, (m) => {
    const s = stackOf(m[1]);
    const block = s.error ? [{ level: "block", text: s.error }]
      : (s.needs ?? []).includes("ptp4l") ? [{ level: "block", text: "No PTP grandmaster seen on the fronthaul interface", fix: "start ptp4l on the fronthaul NIC" }]
      : s.ocudu && !s.ocudu.merged ? [{ level: "block", text: `Branch ${s.ocudu.branch} is not merged into ${s.ocudu.local}`, fix: `git merge ${s.ocudu.branch}` }] : [];
    const warn = s.ocudu && !s.ocudu.built ? [{ level: "warn", text: `${s.ocudu.build_dir} is not built yet: the first deploy builds it (about 20 minutes)` }] : [];
    return [200, { stack: s.name, verdict: block.length ? "incompatible" : warn.length ? "prepare" : "ready", target: "host", node: "ran-113",
      core: { name: "TOSSI Core on 10-10-1-111", profile: "tossicore", amf: "10.10.1.111:38412", down: [] }, problems: [...block, ...warn],
      prepare: warn.length ? [`build ${s.ocudu.build_dir} (${s.ocudu.targets})`] : [], resources: { cpu: 4, host_ports: [8001], host_network: true }, status: "tested", t: NOW() }];
  }],
  ["GET", /^\/deploy\/e2$/, () => [200, { rics: [{ name: "ric-10-10-1-111", context: "10-10-1-111", addr: "10.10.1.111", port: 36421, reach: "ok" }],
    stacks: STACKS.filter((x) => x.components).map((x) => ({ stack: x.name, want: "off", deployed: !!x.deployed, ric: null, connected_to: null, step: "" })) }]],
  ["POST", /^\/deploy\/e2$/, () => [200, { ok: true }]],
  ["GET", /^\/deploy\/radios$/, () => [200, { radios: {} }]],
  ["GET", /^\/deploy\/agent\/llm$/, () => [200, { provider: "openai", model: "sample-model", key_set: true }]],
  ["GET", /^\/deploy\/agent$/, () => [200, { items: [], running: false, pending: null, error: null, llm: { provider: "openai", model: "sample-model", key_set: true } }]],
  // deployments
  ["GET", /^\/deploy\/stacks$/, () => [200, { tree: REPO, groups: GROUPS, stacks: STACKS }]],
  ["POST", /^\/deploy\/stacks\/([^/]+)\/(check|build|deploy|all|stop)$/, (m) => {
    const s = stackOf(m[1]), t = NOW();
    if (s.error) throw new Bad(500, s.error);
    const busy = [...jobs.values()].map((j) => jobView(j, t)).find((j) => j.state === "running");
    if (busy) throw new Bad(409, `${busy.action} ${busy.stack} is still running`);
    return [200, jobView(startJob(s.name, m[2], t), t)];
  }],
  ["POST", /^\/deploy\/stacks\/([^/]+)\/([a-z]+)$/, (m) => {
    stackOf(m[1]);
    throw new Bad(404, `unknown action '${m[2]}'`);
  }],
  // AI studio's training (live: the deploy agent's /api/deploy/ml): one trained BSR model, one CSI model with its benchmark
  ["GET", /^\/deploy\/ml\/models$/, () => {
    const t = Math.floor(NOW());
    const spec = (variant, label, file, args, gpu) => ({ variant, label, file, args, gpu });
    return [200, { runs_dir: true, image: "docker.io/tossifoundation/tossi-ran-ml:0.1.0-ba333", image_cuda: null, models: [
      { id: "20261115-101500-a1b2", name: "svr 15 Nov 10:15", stack: "ai-ran-bsr", feature: "bsr_ml", variant: "svr", file: "bsr_periodicity.model", bytes: 67140,
        sha256: "", created: t - 3600, source: "trained", rows: 11191, metrics: { MAE: 6.02, median: 5.46 }, baselines: {}, node: "node1", gpu: false, in_use_by: ["ai-ran-bsr"] },
      { id: "20261115-111200-c3d4", name: "gru 15 Nov 11:12", stack: "ai-ran-csi", feature: "csi_ml", variant: "gru", file: "csi_gru.model", bytes: 18684,
        sha256: "", created: t - 1800, source: "trained", rows: 16063, metrics: { MAE: 0.412 }, baselines: { "ZOH MAE": 0.53 }, node: "node1", gpu: false, in_use_by: [] }],
      stacks: {
        "ai-ran-bsr": { feature: "bsr_ml", prefix: "bsr_ml_dataset_", hot_swap: true, modes: ["collect", "shadow", "closed-loop"], models: [spec("svr", "SVR (random Fourier features)", "bsr_periodicity.model", ["window-size", "test-frac", "svr-c"])] },
        "ai-ran-csi": { feature: "csi_ml", prefix: "csi_ml_dataset_", hot_swap: false, modes: ["collect", "shadow", "closed-loop"], models: [spec("gru", "GRU", "csi_gru.model", ["epochs", "hidden"], true), spec("wiener", "Wiener", "csi_wiener.model", ["window-size"])] },
        "ai-ran-mcs": { feature: "ml_mcs", prefix: "ul_mcs_dataset_", hot_swap: true, modes: ["collect", "closed-loop"], models: [spec("gbm", "Gradient-boosted trees", "mcs_ml.model", ["n-estimators", "max-depth"])] } } }];
  }],
  ["GET", /^\/deploy\/ml\/benchmarks$/, () => [200, { benchmarks: [{ id: "20261115-111300-e5f6", t: Math.floor(NOW()) - 1700, stack: "ai-ran-csi", model: "20261115-111200-c3d4",
    kind: "offline", data: "1 dataset(s), held-out split", metric: "MAE", unit: "CQI", lower_is_better: true, rows: 16063, by: "trainer",
    results: [{ name: "GRU", value: 0.412, model: true }, { name: "ZOH", value: 0.53, model: false, note: "the last report held" }] }] }]],
  ["GET", /^\/deploy\/agent\/ml$/, () => [200, { items: [], running: false, pending: null, error: null, llm: { provider: "openai", model: "sample-model", key_set: true } }]],
  ["GET", /^\/deploy\/jobs$/, (m, q) => {
    const t = NOW(), limit = clamp(num(q, "limit", 30), 1, 200);
    return [200, [...jobs.values()].map((j) => jobView(j, t)).sort((a, b) => b.started - a.started).slice(0, limit)];
  }],
  ["GET", /^\/deploy\/jobs\/([^/]+)$/, (m, q) => {
    const j = jobs.get(m[1]);
    if (!j) throw new Bad(404, "no such job");
    const text = jobLog(j), off = Math.max(0, num(q, "offset", 0));
    const buf = Buffer.from(text), part = buf.subarray(off, off + 512 * 1024);
    return [200, { ...jobView(j), offset: off + part.length, log: part.toString() }];
  }],
  ["POST", /^\/deploy\/jobs\/([^/]+)\/cancel$/, (m) => {
    const j = jobs.get(m[1]);
    if (!j) throw new Bad(404, "no such job");
    const v = jobView(j);
    if (v.state !== "running") throw new Bad(409, "job is not running");
    j.cancelled = NOW();
    return [200, v];
  }],
  ["GET", /^\/deploy\/stacks\/([^/]+)\/configs$/, (m) => [200, stackConfigs(m[1])]],
  ["PUT", /^\/deploy\/stacks\/([^/]+)\/settings$/, (m, q, b) => {
    const s = stackOf(m[1]), out = {};
    const knobs = Object.fromEntries((KNOBS[s.name] ?? []).map((k) => [k.key, k.choices]));
    const deny = new Set(["STACK", "MAKEFLAGS", "MAKEFILES", "SHELL", "PATH", "LD_PRELOAD", "WORKSPACE", "OCUDU_TREE", "OCUDU_BUILD_DIR", "OCUDU_SRC_DIR", "OAI_SRC_DIR", "CORE", "COMPONENTS"]);
    for (const [k, raw] of Object.entries(b.settings ?? {})) {
      const v = String(raw).split(/\s+/).filter(Boolean).join(" ");
      if (!v) continue;
      if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(k) || deny.has(k)) throw new Bad(400, `${k} cannot be set here`);
      if (!/^[A-Za-z0-9_.,:/@=+\-[\] ]{0,256}$/.test(v)) throw new Bad(400, `${k}: characters not allowed`);
      if (knobs[k] && !knobs[k].includes(v)) throw new Bad(400, `${k}: choose one of ${knobs[k].join(", ")}`);
      if (k.endsWith("_CFG")) for (const tok of v.split(" ")) if (!INVENTORY.configs.includes(`configs/${tok}`) && !SLOTS[s.name]?.some((x) => x.files.includes(tok))) throw new Bad(400, `${k}: ${tok} is not a config file in this tree`);
      out[k] = v;
    }
    stackSettings.set(s.name, out);
    return [200, stackConfigs(s.name)];
  }],
  ["GET", /^\/deploy\/stacks\/([^/]+)\/file$/, (m, q) => {
    const path = q.get("path") ?? "";
    if (!stackConfigs(m[1]).slots.some((sl) => sl.files.some((x) => x.path === path && x.editable))) throw new Bad(403, "only this stack's config files from this tree can be opened here");
    return [200, { path, content: fileText(path) }];
  }],
  ["PUT", /^\/deploy\/stacks\/([^/]+)\/file$/, (m, q, b) => {
    const path = b.path ?? "";
    if (!stackConfigs(m[1]).slots.some((sl) => sl.files.some((x) => x.path === path && x.editable))) throw new Bad(403, "only this stack's config files from this tree can be opened here");
    if (typeof b.content !== "string" || b.content.length > 1_000_000) throw new Bad(400, "content missing or too large");
    const tab = b.content.split("\n").findIndex((l) => /^\s*\t/.test(l));
    if (tab >= 0) throw new Bad(400, `not valid YAML: found character '\\t' that cannot start any token (line ${tab + 1})`);
    files.set(path, b.content);
    const base = path.split("/").pop().replace(/\.(ya?ml)$/, "");
    return [200, { saved: path, backup: `${VAR}/config-backups/${base}-${stamp(NOW())}.${path.split(".").pop()}` }];
  }],
  ["GET", /^\/deploy\/stacks\/([^/]+)\/status$/, (m) => {
    const s = stackOf(m[1]), t = NOW();
    if (s.name !== "rfsim-multi-ue") return [200, { components: [] }];
    const g = [...procs.values()].find((p) => p.serves && alive(p, t));
    return [200, { components: [{ name: "ocudu-gnb", state: g ? "up" : "down", pid: g ? String(g.pid) : null }, { name: "oai-nrue", state: [...sims.values()].some((x) => simRunning(x, t)) ? "up" : "down", pid: "413020" }] }];
  }],
  ["GET", /^\/deploy\/stacks\/([^/]+)\/logs\/([^/]+)$/, (m, q) => {
    stackOf(m[1]);
    const lines = clamp(num(q, "lines", 300), 1, 2000);
    const text = m[2] === "ocudu-gnb" ? consoleText(P4) : m[2] === "oai-nrue" ? [...sims.values()].map((s) => `== ue${s.id}\n${simLog(s, 6, "")}`).join("\n") : `[cannot read ${REPO}/nms/var/deploy/var/run/${m[1]}/${m[2]}.log: No such file or directory]`;
    return [200, { log: text.split("\n").slice(-lines).join("\n") }];
  }],
  // agents
  ["GET", /^\/agents$/, () => [200, agentsState()]],
  ["POST", /^\/agents-authority$/, (m, q, b) => {
    const g = Number(b.grant);
    if (![0, 1, 2].includes(g)) throw new Bad(400, "grant must be 0, 1 or 2");
    if (ag.killed && g > 0) throw new Bad(409, "kill switch engaged");
    for (const [n] of SPECS) {
      ag.principals.get(`agent:${n}`).grant = g;
      record({ kind: "grant", principal: "operator", object: `agent:${n}`, outcome: ["observe", "recommend", "act"][g], reason: "" });
    }
    return [200, { ok: true }];
  }],
  ["POST", /^\/agents-ask$/, (m, q, b) => {
    const goal = String(b.goal ?? "").trim();
    if (!goal) throw new Bad(400, "ask something");
    if (ag.killed) throw new Bad(409, "kill switch engaged: release it first");
    const msg = { id: id6() + "ab", q: goal.slice(0, 600), t: NOW(), status: "queued", answer: "", episode: null };
    ag.chat.push(msg);
    if (ag.chat.length > 50) ag.chat.shift();
    record({ kind: "question", principal: "operator", object: msg.id, outcome: "asked", text: msg.q });
    return [200, msg];
  }],
  ["POST", /^\/agents\/pending\/([^/]+)$/, (m, q, b) => [200, decide(m[1], !!b.approve)]],
  ["POST", /^\/agents-kill$/, (m, q, b) => {
    const t = NOW();
    ag.killed = !!b.on;
    if (ag.killed) {
      for (const p of ag.principals.values()) if (["agent", "mcp"].includes(p.kind) && p.grant > 0) p.grant = 0;
      for (const p of [...ag.pending.values()]) {
        ag.pending.delete(p.id);
        ag.decided.push({ ...p, decided: t });
        record({ kind: "decision", action_id: p.action_id, principal: "operator", tool: p.tool, object: p.object, outcome: "declined", note: "kill switch" });
      }
      for (const [, cy] of ag.cycles) if (cy.end == null) cy.end = t;
    }
    record({ kind: "kill_switch", principal: "operator", outcome: ag.killed ? "on" : "off" });
    setAlarm("agents/kill", ag.killed, "major", "agents", "Agent kill switch engaged", t);
    return [200, { killed: ag.killed, t1_reset: ag.killed && linkUp(EP, t) ? { [EP]: "ok" } : {} }];
  }],
  ["GET", /^\/agents-llm$/, () => [200, llmView()]],
  ["PUT", /^\/agents-llm\/([^/]+)$/, (m, q, b) => {
    const name = decodeURIComponent(m[1]), provider = String(b.provider ?? "openai"), base_url = String(b.base_url ?? "").trim(), model = String(b.model ?? "").trim(), key = String(b.api_key ?? "").trim();
    if (!/^[A-Za-z0-9_.-]{1,40}$/.test(name)) throw new Bad(400, "name: letters, digits, _ . - (max 40)");
    if (provider !== "openai") throw new Bad(400, "provider: openai (an OpenAI-compatible server)");
    if (!model) throw new Bad(400, "model is required");
    if (provider === "openai" && !base_url) throw new Bad(400, "an OpenAI-compatible connection needs its base URL");
    const old = ag.llm.connections.get(name);
    const keep = old && old.provider === provider && old.base_url === base_url && old.key_set;
    ag.llm.connections.set(name, { provider, base_url, model, key_set: !!key || !!keep });
    record({ kind: "config", principal: "operator", object: "llm", outcome: "ok", reason: `connection ${name}: ${provider} ${model} ${base_url}`.trim() });
    return [200, llmView()];
  }],
  ["DELETE", /^\/agents-llm\/([^/]+)$/, (m) => {
    const name = decodeURIComponent(m[1]);
    ag.llm.connections.delete(name);
    if (ag.llm.default === name) ag.llm.default = "";
    for (const [a, v] of Object.entries(ag.llm.agents)) if (v.connection === name) delete ag.llm.agents[a];
    record({ kind: "config", principal: "operator", object: "llm", outcome: "ok", reason: `connection ${name} deleted` });
    return [200, llmView()];
  }],
  ["POST", /^\/agents-llm-use$/, (m, q, b) => {
    const agent = String(b.agent ?? ""), conn = String(b.connection ?? ""), model = String(b.model ?? "").trim();
    if (agent && !SPECS.some(([n]) => n === agent)) throw new Bad(404, "no such agent");
    if (conn && !ag.llm.connections.has(conn)) throw new Bad(400, `no connection named ${conn}`);
    if (agent) {
      if (conn || model) ag.llm.agents[agent] = { connection: conn, model };
      else delete ag.llm.agents[agent];
    } else ag.llm.default = conn;
    record({ kind: "config", principal: "operator", object: "llm", outcome: "ok", reason: `${agent || "default"} uses ${conn || "the default"} ${model}`.trim() });
    return [200, llmView()];
  }],
  ["POST", /^\/agents-llm\/([^/]+)\/test$/, (m) => {
    if (!ag.llm.connections.has(decodeURIComponent(m[1]))) throw new Bad(404, "no such connection");
    return [200, { ok: false, error: "sample RAN: no LLM is called from the sample" }];
  }],
  ["POST", /^\/agents-intents$/, (m, q, b) => {
    const text = String(b.text ?? "").trim();
    if (!text) throw new Bad(400, "empty intent");
    const i = { id: id6() + "cd", text: text.slice(0, 500), created: NOW() };
    ag.intents.push(i);
    record({ kind: "intent", principal: "operator", object: i.id, outcome: "added", text: i.text });
    return [200, i];
  }],
  ["DELETE", /^\/agents-intents\/([^/]+)$/, (m) => {
    ag.intents = ag.intents.filter((i) => i.id !== m[1]);
    record({ kind: "intent", principal: "operator", object: m[1], outcome: "removed" });
    return [200, { ok: true }];
  }],
  ["GET", /^\/agents-ledger$/, (m, q) => {
    const limit = Math.min(num(q, "limit", 100), 2000), obj = q.get("obj");
    const rows = ledger.filter((r) => !obj || r.object === obj);
    return [200, { records: rows.slice(-limit), chain_ok: true }];
  }],
  ["POST", /^\/agents-principals$/, (m, q, b) => {
    const name = String(b.name ?? ""), grant = Number(b.grant ?? 0);
    if (!/^[A-Za-z0-9_.-]{1,40}$/.test(name) || ![0, 1, 2].includes(grant)) throw new Bad(400, "name: letters, digits, _ . - (max 40); grant 0, 1 or 2");
    const p = { id: `mcp:${name}`, kind: "mcp", name, grant, created: NOW() };
    ag.principals.set(p.id, p);
    record({ kind: "principal", principal: "operator", object: p.id, outcome: "created", grant });
    if ([1, 2, 3, 4].includes(Number(b.data_class))) {
      p.max_class = Number(b.data_class);
      record({ kind: "grant", principal: "operator", object: p.id, outcome: `data class ${p.max_class}` });
    }
    return [200, { principal: { ...p }, token: `sample-${randomBytes(18).toString("base64url")}` }];
  }],
  ["POST", /^\/agents-principals\/([^/]+)$/, (m, q, b) => {
    const p = ag.principals.get(decodeURIComponent(m[1])), grant = Number(b.grant);
    if (!p || !["agent", "mcp"].includes(p.kind) || ![0, 1, 2].includes(grant)) throw new Bad(400, "unknown agent/MCP principal or grant");
    if (ag.killed && grant > 0) throw new Bad(409, "kill switch engaged");
    if (p.grant !== grant) {
      p.grant = grant;
      record({ kind: "grant", principal: "operator", object: p.id, outcome: ["observe", "recommend", "act"][grant], reason: "" });
    }
    const dc = Number(b.data_class);
    if ([1, 2, 3, 4].includes(dc) && dc !== maxClass(p)) {
      p.max_class = dc;
      record({ kind: "grant", principal: "operator", object: p.id, outcome: `data class ${dc}` });
    }
    return [200, { ok: true }];
  }],
  ["DELETE", /^\/agents-principals\/([^/]+)$/, (m) => {
    const id = decodeURIComponent(m[1]), p = ag.principals.get(id);
    if (p?.kind === "mcp") {
      ag.principals.delete(id);
      record({ kind: "principal", principal: "operator", object: id, outcome: "revoked" });
    }
    return [200, { ok: true }];
  }],
];

/** One request to the sample RAN backend: `path` is its own route without /api ("/state"). Returns [status, body]. */
export async function ran(method, path, q, body) {
  const t = NOW();
  tick(t);
  if (path.startsWith("/agents")) agentsTick(t);
  let matched = false;
  for (const [m, rx, fn] of routes) {
    const hit = path.match(rx);
    if (!hit) continue;
    matched = true;
    if (m !== method) continue;
    try {
      return fn(hit, q ?? new URLSearchParams(), body ?? {});
    } catch (e) {
      if (e instanceof Bad) return [e.code, { detail: e.message }];
      return [500, { detail: `sample RAN: ${e.message}` }];
    }
  }
  return matched ? [405, { detail: "Method Not Allowed" }] : [404, { detail: "Not Found" }];
}
