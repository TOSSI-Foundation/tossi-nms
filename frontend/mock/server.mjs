// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// TOSSI NMS — mock backend for theme work. Plain Node (no packages): answers every API the NMS UI calls with the sample
// data in ./fixtures, so the UI runs locally with no 5G core, agents or database. Changes (create / edit / delete) are
// kept in memory until the server stops. Nothing here talks to a real network.
//
//   node mock/server.mjs            listens on http://localhost:4010 (MOCK_PORT to change)
//
// Sign in with any username and password: the mock answers with an admin session.

import { createServer } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { aifAlarms, aifEnded, aifJob, aifLogs, aifRefuses, aifRow, aifView } from "./aif.mjs";
import { linkCore, ran } from "./ran.mjs";
import { smo } from "./smo.mjs";
import { smoOps } from "./smo-ops.mjs";
import { ric } from "./ric.mjs";
import { o1 } from "./o1.mjs";
import { cluster } from "./cluster.mjs";
import { agentControl, coreStatus, mcx, sensing } from "./core.mjs";
import { copilot, coreStatus as coreDeployStatus } from "./copilot.mjs";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const PORT = Number(process.env.MOCK_PORT || 4010);
const load = (f) => JSON.parse(readFileSync(join(DIR, f), "utf8"));

// the sample data was captured at one moment: every timestamp is moved so it reads as "just now" when served, by a
// shift taken at each answer (once at start, the sample aged while the server ran)
const CAPTURED = load("meta.json").captured_at;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/;
function fresh(v, shift = Date.now() / 1000 - CAPTURED) {
  if (Array.isArray(v)) return v.map((x) => fresh(x, shift));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fresh(x, shift)]));
  if (typeof v === "number" && v > 1.6e9 && v < 2.1e9) return v + shift;            // epoch seconds
  if (typeof v === "number" && v > 1.6e12 && v < 2.1e12) return v + shift * 1000;   // epoch milliseconds
  if (typeof v === "string" && ISO.test(v)) return new Date(Date.parse(v) + shift * 1000).toISOString(); // ISO 8601
  return v;
}
const fixtures = (sub) =>
  Object.fromEntries(readdirSync(join(DIR, sub)).map((f) => [f.replace(/\.json$/, "").replace(/__/g, "/"), load(join(sub, f))]));
const AGENTS = fixtures("agents");
const DEPLOY = fixtures("deploy");
// the RAN layers agent as the master shows it (sample): watching beside the CU and DU agents, one MAC problem with its
// specialist's recommendation, and a short change log with a rollback
function ranLayersSample() {
  const t = Date.now() / 1000;
  const L = (id, layer, status, evidence, extra = {}) => ({ id, layer, status, evidence, owner: "rl", ...extra });
  return {
    agents: { "ran-layers-agent": { ts: t - 8, shadow: false, frozen: false, killed: RL_CONTROL.killed, autonomy: RL_CONTROL.autonomy, layers: [
      L("rl-phy:ocudu-du", "phy", "ok", "no problem in the last reports", { du: "ocudu-du", scope: "PHY of ocudu-du" }),
      L("rl-mac:1", "mac", "fail", "RNTI 0x4601 DL BLER 31%; RNTI 0x4601 low CQI 4", { du: "ocudu-du", pci: "1", scope: "MAC of ocudu-du, cell PCI 1",
        findings: ["RNTI 0x4601 DL BLER 31%", "RNTI 0x4601 low CQI 4"],
        advice: { cause: "The UE's link is weak (CQI 4) while the MCS stays high: link adaptation is too aggressive for it.",
          recommendation: "Run link adaptation in shadow on cell 1, then cap the DL MCS for weak UEs if its shadow differences agree.",
          change: { what: "link adaptation policy", to: "shadow, DL MCS max 16" }, expected_effect: { kpi: "ue_dl_bler", direction: "down" },
          owner: "mac", confidence: 0.7, at: t - 300 } }),
      L("rl-slice:1", "slice", "ok", "no problem in the last reports", { du: "ocudu-du", pci: "1", scope: "SLICE of ocudu-du, cell PCI 1" }),
      L("rl-rlc:ocudu-du", "rlc", "ok", "no problem in the last reports", { du: "ocudu-du", scope: "RLC of ocudu-du" }),
      L("rl-ru:ocudu-du", "ru", "n/a", "n/a — no fronthaul report (no Open Fronthaul radio, or the ru metrics layer is off).", { du: "ocudu-du" }),
      L("rl-pdcp:ocudu-cu", "pdcp", "ok", "no problem in the last reports", { cu: "ocudu-cu", scope: "PDCP of ocudu-cu" }),
      L("rl-rrc:ocudu-cu", "rrc", "ok", "no problem in the last reports", { cu: "ocudu-cu", scope: "RRC of ocudu-cu" }),
    ] } },
    changes: [
      { at: t - 1800, kind: "assurance", agent: "ran-layers-agent", tool: "rl-slice-ratio", layer: "slice", verdict: "rolled_back", kpi: "cell_dl_bler", pre: 0.04, post: 0.12,
        undo: { action: "rl-slice-ratio", args: { du: "ocudu-du", plmn: "00101", sst: 1, min_prb_ratio: 0, max_prb_ratio: 100, dedicated_ratio: 0 } } },
      { at: t - 1860, kind: "change", agent: "ran-layers-agent", tool: "rl-slice-ratio", layer: "slice", ok: true,
        args: { plmn: "00101", sst: 1, min_prb_ratio: 40, max_prb_ratio: 80, dedicated_ratio: 0 },
        undo: { action: "rl-slice-ratio", args: { du: "ocudu-du", plmn: "00101", sst: 1, min_prb_ratio: 0, max_prb_ratio: 100, dedicated_ratio: 0 } },
        detail: "rrm_policy_ratio_set -> ok", approved_by: null },
      { at: t - 3600, kind: "refused", agent: "ran-layers-agent", tool: "rl-ru-gain", layer: "phy", why: "at most 6 dB from the current 10 dB per step" },
    ],
    chains: { "ran-layers-agent": { ok: true, records: 3, broken_at: null } },
    demoted: { "ran-layers-agent": { slice: t + 4 * 3600 } },
    control: { ...RL_CONTROL },
  };
}
// the RAN layers agent's brakes (sample): set by POST ran-layers, as the master keeps them (ran_layers_agent/control.py)
const RL_CONTROL = { killed: false, autonomy: "act", by: "", at: 0 };
function ranLayersControl(b) {
  const levels = ["observe", "recommend", "act"];
  if (b.op === "kill") {
    if (b.on && !RL_CONTROL.killed) RL_CONTROL.autonomy = "observe";
    RL_CONTROL.killed = !!b.on;
  } else if (b.op === "autonomy") {
    if (!levels.includes(b.level)) return [409, { ok: false, error: `autonomy is one of ${levels.join(", ")}` }];
    if (RL_CONTROL.killed && b.level !== "observe") return [409, { ok: false, error: "the kill switch is on: release it first" }];
    RL_CONTROL.autonomy = b.level;
  } else return [400, { ok: false, error: "op is kill or autonomy" }];
  Object.assign(RL_CONTROL, { by: "admin", at: Date.now() / 1000 });
  return [200, { ok: true, control: { ...RL_CONTROL }, declined: 0 }];
}
// the platform as ./tossi install left it (sample): every part in place but the learning memory
const PLATFORM_STEPS = { agents: "Agents", monitoring: "Metrics", learning: "Learning memory", "agent-control": "TOSSI Agent Control",
  "ran-agent": "TOSSI RAN deploy agent", "ran-services": "TOSSI RAN services", "smo-agent": "TOSSI SMO deploy agent",
  "smo-ops-agent": "TOSSI SMO ops agent", "ric-agent": "TOSSI Near-RT RIC deploy agent", "o1-agent": "TOSSI O1 integration agent", aif: "AIF for TOSSI Agents" };
const platformJobs = {};
const platformDone = new Set(Object.keys(PLATFORM_STEPS).filter((k) => k !== "learning" && k !== "aif"));
function platformView() {
  for (const [k, j] of Object.entries(platformJobs))
    if (j.state === "running" && Date.now() / 1000 - j.at > 8) { platformJobs[k] = { ...j, state: "done" }; if (k === "aif") aifEnded(j); else platformDone.add(k); }
  return { installed: true, steps: Object.entries(PLATFORM_STEPS).map(([step, title]) => ({ step, title, status: platformDone.has(step) ? "done" : "will-run", ...(step === "aif" ? aifRow() : {}) })), jobs: platformJobs };
}
function platformStep(step, action, body = {}) {
  if (!PLATFORM_STEPS[step]) return [400, { ok: false, why: `${step || "that"} is not a part this deploy agent installs for the NMS` }];
  if (step === "aif") {
    platformView();
    const no = aifRefuses(action, body, platformJobs.aif);
    if (!no) platformJobs.aif = aifJob(action, body, platformJobs.aif);
    return no ?? [202, { ok: true, step, action }];
  }
  if (!["install", "redeploy"].includes(action)) return [400, { ok: false, why: "action is install or redeploy" }];
  platformJobs[step] = { state: "running", action, why: "", at: Date.now() / 1000 };
  return [202, { ok: true, step, action }];
}
const CFG = load("config.json");
// the sample RAN's UEs register against these subscribers (the Subscribers page), as against a real TossiCore
linkCore(() => CFG.subscribers.filter((i) => Object.values(CFG["device-group"]).some((g) => (g.imsis || []).includes(i))));

// One sample network. The recording's agents last reported minutes before it was taken, so every agent read "not
// reporting", and its DU had no cell on air while the simulated RAN (ran.mjs) runs a gNB with live cells and UEs. At
// each answer the agents report as the simulation stands: each agent reports every 30 s (at its own offset), and the
// RAN agents' (CU, DU) and the core agents' radio, gNB and session readings are computed from the simulated cells and
// UEs. Their other checks, and the success rates that read idle (nothing attempted in the last 15 min), stay as
// recorded. Report times are set relative to the capture, so fresh() moves them to now like every other time.
const NO_Q = new URLSearchParams();
async function simulation() {
  const [, st] = await ran("GET", "/state", NO_Q, {});
  const [, sim] = await ran("GET", "/uesim", NO_Q, {});
  const now = Date.now() / 1000;
  const cells = (st.cells || []).filter((c) => now - c.ts < 10);
  const ues = cells.flatMap((c) => c.ues || []);
  const last = (c) => (c.history || []).at(-1) || {};
  const sum = (xs) => xs.reduce((s, x) => s + (Number(x) || 0), 0);
  const gnbs = (st.procs || []).filter((p) => p.state === "running" && /gnb/.test(p.binary) && p.link_up !== false);
  return {
    now, cells, ues, gnbs,
    dl: sum(cells.map((c) => last(c).dl)), ul: sum(cells.map((c) => last(c).ul)),
    late: sum(cells.flatMap((c) => (c.history || []).filter((h) => now - h.t <= 30).map((h) => (h.late_dl || 0) + (h.late_ul || 0)))),
    slots: sum(cells.map((c) => (c.history || []).filter((h) => now - h.t <= 30).length * ((c.metrics?.nof_dl_slots || 0) + (c.metrics?.nof_ul_slots || 0)))),
    sessions: (sim.ues || []).filter((s) => s.state === "attached").length,
    attached: new Set((sim.ues || []).filter((s) => s.state === "attached").map((s) => s.imsi)),
    sum,
  };
}
const round1 = (v) => Math.round(v * 10) / 10;
async function liveKpis() {
  const k = structuredClone(AGENTS.kpis);
  const s = await simulation();
  const set = (agent, key, value, healthy, detail) => {
    if (k.kpis[agent]) k.kpis[agent].kpis[key] = { value, healthy, detail: detail ?? k.kpis[agent].kpis[key]?.detail ?? "" };
  };
  const pctOk = (ok, nok) => (ok + nok ? round1((100 * ok) / (ok + nok)) : null);
  const on = s.cells.length > 0;
  const dlOk = s.sum(s.ues.map((u) => u.dl_nof_ok)), dlNok = s.sum(s.ues.map((u) => u.dl_nof_nok));
  const ulOk = s.sum(s.ues.map((u) => u.ul_nof_ok)), ulNok = s.sum(s.ues.map((u) => u.ul_nof_nok));
  const dlHarq = pctOk(dlOk, dlNok), ulHarq = pctOk(ulOk, ulNok);
  const ulBler = ulHarq === null ? null : round1(100 - ulHarq);
  set("ran-layers-agent", "cells_on_air", s.cells.length, on, `cells reporting scheduler metrics (${s.gnbs.length} DU(s))`);
  set("ran-layers-agent", "ues_connected", on ? s.ues.length : null, on ? true : null, on ? "UEs with a C-RNTI on a cell, all DUs" : "no cell on air");
  set("ran-layers-agent", "dl_throughput_mbps", on ? round1(s.dl / 1e6) : null, on ? true : null);
  set("ran-layers-agent", "ul_throughput_mbps", on ? round1(s.ul / 1e6) : null, on ? true : null);
  set("ran-layers-agent", "dl_harq_success", dlHarq, dlHarq === null ? null : dlHarq >= 90, dlHarq === null ? "no DL HARQ traffic" : "DL HARQ transmissions acknowledged, all UEs (%)");
  set("ran-layers-agent", "ul_harq_success", ulHarq, ulHarq === null ? null : ulHarq >= 90, ulHarq === null ? "no UL traffic" : "UL HARQ transmissions decoded, all UEs (%)");
  set("ran-layers-agent", "late_harqs", on ? s.late : null, on ? s.late < 0.01 * s.slots : null, on ? "late DL and UL HARQs in the last 30 s, all DUs (healthy below 1 % of the slots)" : "no cell on air");
  set("ran-layers-agent", "ul_bler", ulBler, ulBler === null ? null : ulBler <= 10, "PHY UL BLER (%, all UEs; healthy at 10 % or less)");
  set("ran-layers-agent", "ofh_ul_on_time", null, null, "no split-7.2 fronthaul: the DU runs on rfsim");
  set("ran-layers-agent", "amf_connected", s.gnbs.length ? 1 : 0, s.gnbs.length > 0);
  set("ran-layers-agent", "rrc_connected_ues", on ? s.ues.length : null, on ? true : null);
  set("ran-layers-agent", "pdcp_dl_mbps", on ? round1(s.dl / 1e6) : null, on ? true : null);
  set("ran-layers-agent", "pdcp_ul_mbps", on ? round1(s.ul / 1e6) : null, on ? true : null);
  set("tossicore-cp-agent", "connected_gnb_count", s.gnbs.length, s.gnbs.length > 0);
  set("tossicore-upf-agent", "active_pfcp_sessions", s.sessions, true);
  // bit/s stays far below the epoch-second range fresh() moves (1.6e9 to 2.1e9)
  set("tossicore-upf-agent", "upf_throughput_bps", Math.round(s.dl + s.ul), true, "UPF throughput, downlink plus uplink (bit/s)");
  for (const id of ["ran-layers-agent"]) if (k.kpis[id]) k.kpis[id].service_active = s.gnbs.length > 0;
  Object.values(k.kpis).forEach((a, i) => {
    a.ts = CAPTURED - ((s.now + 7 * i) % 30);
  });
  return k;
}
// Open problems the simulation contradicts read cleared a minute after they opened, as the agents close a problem that
// goes away: the recording's "no cell on air" while the simulated DU has cells on air, and "UE … has no session" while
// that UE is attached. Every other problem stays as recorded.
// a recorded problem the simulation has contradicted once stays cleared: a later outage (a gNB stopped, a UE gone) is a
// new problem, not the recorded one back with its old raise time
const clearedOnce = new Set();
async function liveProblems() {
  const v = structuredClone(AGENTS.problems);
  const s = await simulation();
  for (const p of v.problems || []) {
    if (p.closed != null) continue;
    const root = String(p.root || "");
    const gone = (root === "kpi:cells_on_air" && s.cells.length > 0) || (root.startsWith("ue-service:") && s.attached.has(root.slice("ue-service:".length)));
    if (gone) clearedOnce.add(p.id);
    if (!clearedOnce.has(p.id)) continue;
    p.status = "cleared";
    p.closed = p.opened + 60;
    p.needs = null;
  }
  return v;
}
// the AMF's gNB list follows the simulation too: the recorded gNB while the simulated one runs, none when it stops
async function liveStatus() {
  const v = structuredClone(AGENTS.status);
  // one request waiting for an admin, so the Changes page shows Approve and Decline
  const ts = Date.now() / 1000 - 240;
  v.approvals = [{ id: "686b59f43f", ts, created: ts, agent: "infra-agent", kind: "provision", action: "provision-subscriber",
    args: { imsi: "001010100000001" }, request: "provision SIM imsi-001010100000001", needs: ["key", "opc"],
    detail: "A SIM that is not provisioned (IMSI 001010100000001) tried to register. Provision it? You need its K and OPc from the SIM card data." }];
  const s = await simulation();
  if (v.gnb) {
    v.gnb.count = s.gnbs.length;
    v.gnb.connected = s.gnbs.length > 0;
    if (!s.gnbs.length) v.gnb.gnbs = [];
  }
  return v;
}

// a session token the UI can decode (it never checks the signature): admin, valid for 30 days
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const TOKEN = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ username: "admin", role: 1, exp: Math.floor(Date.now() / 1000) + 30 * 86400 })}.mock`;

function subscriber(imsi) {
  return {
    plmnID: "00101", ueId: `imsi-${imsi}`,
    AuthenticationSubscription: {
      authenticationMethod: "5G_AKA",
      permanentKey: { permanentKeyValue: CFG.subscriber_key, encryptionKey: 0, encryptionAlgorithm: 0 },
      sequenceNumber: "16f3b3f70fc2", authenticationManagementField: "8000",
      milenage: { op: { opValue: "", encryptionKey: 0, encryptionAlgorithm: 0 } },
      opc: { opcValue: CFG.subscriber_opc, encryptionKey: 0, encryptionAlgorithm: 0 },
    },
  };
}

function send(res, code, body, live = false) {
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(body === undefined ? "" : JSON.stringify(live ? body : fresh(body)));
}

async function bodyOf(req) {
  let s = "";
  for await (const c of req) {
    s += c;
    // nothing the NMS sends a sample backend comes near this
    if (s.length > 1e6) throw new RangeError("request body over 1 MB");
  }
  // a body that is not a JSON object (empty, broken, null, a number) reads as {}
  try { const v = s ? JSON.parse(s) : {}; return v && typeof v === "object" ? v : {}; } catch { return {}; }
}

const routes = [
  // NMS sign-in and status
  ["GET", /^\/status$/, () => [200, { initialized: true }]],
  ["POST", /^\/login$/, () => [200, { token: TOKEN }]],
  // accounts
  ["GET", /^\/config\/v1\/account$/, () => [200, CFG.accounts]],
  ["GET", /^\/config\/v1\/account\/([^/]+)$/, (m) => [200, CFG.accounts.find((a) => a.username === m[1]) || { username: m[1], role: 0 }]],
  ["POST", /^\/config\/v1\/account$/, (m, b) => { CFG.accounts.push({ username: b.username || "user", role: Number(b.role || 0) }); return [201, {}]; }],
  ["DELETE", /^\/config\/v1\/account\/([^/]+)$/, (m) => { CFG.accounts = CFG.accounts.filter((a) => a.username !== m[1]); return [200, {}]; }],
  ["POST", /^\/config\/v1\/account\/[^/]+\/change_password$/, () => [200, {}]],
  // network slices and device groups (kept in memory)
  ["GET", /^\/config\/v1\/network-slice\/?$/, () => [200, Object.keys(CFG["network-slice"])]],
  ["GET", /^\/config\/v1\/network-slice\/([^/]+)$/, (m) => CFG["network-slice"][m[1]] ? [200, CFG["network-slice"][m[1]]] : [404, { error: "not found" }]],
  ["POST", /^\/config\/v1\/network-slice\/([^/]+)$/, (m, b) => { CFG["network-slice"][m[1]] = { ...b, "slice-name": m[1], name: m[1] }; return [200, {}]; }],
  ["PUT", /^\/config\/v1\/network-slice\/([^/]+)$/, (m, b) => { CFG["network-slice"][m[1]] = { ...b, "slice-name": m[1], name: m[1] }; return [200, {}]; }],
  ["DELETE", /^\/config\/v1\/network-slice\/([^/]+)$/, (m) => { delete CFG["network-slice"][m[1]]; return [200, {}]; }],
  ["GET", /^\/config\/v1\/device-group\/?$/, () => [200, Object.keys(CFG["device-group"])]],
  ["GET", /^\/config\/v1\/device-group\/([^/]+)$/, (m) => CFG["device-group"][m[1]] ? [200, CFG["device-group"][m[1]]] : [404, { error: "not found" }]],
  ["POST", /^\/config\/v1\/device-group\/([^/]+)$/, (m, b) => { CFG["device-group"][m[1]] = { ...b, "group-name": m[1] }; return [200, {}]; }],
  ["PUT", /^\/config\/v1\/device-group\/([^/]+)$/, (m, b) => { CFG["device-group"][m[1]] = { ...b, "group-name": m[1] }; return [200, {}]; }],
  ["DELETE", /^\/config\/v1\/device-group\/([^/]+)$/, (m) => { delete CFG["device-group"][m[1]]; return [200, {}]; }],
  // inventory
  ["GET", /^\/config\/v1\/inventory\/gnb\/?$/, () => [200, CFG.gnb]],
  ["POST", /^\/config\/v1\/inventory\/gnb\/([^/]+)$/, (m, b) => { CFG.gnb.push({ name: m[1], tac: Number(b.tac || 1) }); return [200, {}]; }],
  ["DELETE", /^\/config\/v1\/inventory\/gnb\/([^/]+)$/, (m) => { CFG.gnb = CFG.gnb.filter((g) => g.name !== m[1]); return [200, {}]; }],
  ["GET", /^\/config\/v1\/inventory\/upf\/?$/, () => [200, CFG.upf]],
  ["POST", /^\/config\/v1\/inventory\/upf\/([^/]+)$/, (m, b) => { CFG.upf.push({ hostname: m[1], port: String(b.port || "8805") }); return [200, {}]; }],
  ["DELETE", /^\/config\/v1\/inventory\/upf\/([^/]+)$/, (m) => { CFG.upf = CFG.upf.filter((u) => u.hostname !== m[1]); return [200, {}]; }],
  // subscribers (dummy keys)
  ["GET", /^\/api\/subscriber\/?$/, () => [200, CFG.subscribers.map((i) => ({ plmnID: "00101", ueId: `imsi-${i}` }))]],
  ["GET", /^\/api\/subscriber\/imsi-(\d+)$/, (m) => (CFG.subscribers.includes(m[1]) ? [200, subscriber(m[1])] : [404, { error: `subscriber imsi-${m[1]} not found` }])],
  ["POST", /^\/api\/subscriber\/imsi-(\d+)$/, (m) => {
    if (CFG.subscribers.includes(m[1])) return [409, { error: `subscriber imsi-${m[1]} already exists` }];
    CFG.subscribers.push(m[1]);
    return [201, {}];
  }],
  ["PUT", /^\/api\/subscriber\/imsi-(\d+)$/, () => [200, {}]],
  ["DELETE", /^\/api\/subscriber\/imsi-(\d+)$/, (m) => {
    CFG.subscribers = CFG.subscribers.filter((i) => i !== m[1]);
    for (const g of Object.values(CFG["device-group"])) if (Array.isArray(g.imsis)) g.imsis = g.imsis.filter((i) => i !== m[1]);
    return [200, {}];
  }],
  // TOSSI Core: the NMS's own read of the core, sensing, MCX and Agent Control (mock/core.mjs)
  // the machine this NMS runs on: the TOSSI Agents host here (MOCK_NMS_HOST=<address> tries another)
  ["GET", /^\/api\/nms\/host$/, () => [200, { address: process.env.MOCK_NMS_HOST ?? "10.10.1.111", node: "tossi-111", namespace: "tossi-nms", how: "pod", at: new Date().toISOString() }]],
  ["GET", /^\/api\/core\/status$/, async () => [200, coreStatus(await simulation(), AGENTS.status.gnb, CAPTURED)]],
  ["GET", /^\/api\/sensing\/gnbs$/, (m, b) => sensing("GET", "/api/sensing/gnbs", b)],
  ["GET", /^\/api\/deploy\/(senf(?:\/test)?|mcx)$/, (m, b) => (m[1] === "mcx" ? mcx : sensing)("GET", `/api/deploy/${m[1]}`, b)],
  ["POST", /^\/api\/deploy\/(senf(?:\/test)?|mcx(?:\/(?:users|groups))?)$/, (m, b) => (m[1].startsWith("mcx") ? mcx : sensing)("POST", `/api/deploy/${m[1]}`, b)],
  ["GET", /^\/api\/agent-control$/, () => agentControl("GET")],
  ["POST", /^\/api\/agent-control$/, () => agentControl("POST")],
  // the platform parts the NMS governs (Agents, Control: Installation): a sample state; a job is a timed simulation
  // every job of the deploy agent (the app bar's JobsBar): here its platform parts, as the real agent says them
  ["GET", /^\/api\/deploy\/jobs$/, () => {
    platformView();
    const jobs = Object.entries(platformJobs).map(([name, j]) => {
      const busy = j.state === "running";
      return { id: `platform:${name}`, kind: "platform", action: j.action, name, server: "host", state: busy ? "running" : j.state === "done" ? "ok" : "failed",
        started: busy ? j.at : null, ended: busy ? null : j.at + 8, why: j.why || "" };
    });
    return [200, { ok: true, now: Date.now() / 1000, jobs }];
  }],
  ["GET", /^\/api\/deploy\/platform$/, () => [200, platformView()]],
  ["GET", /^\/api\/deploy\/aif$/, () => { platformView(); return [200, aifView(platformJobs.aif)]; }],
  ["GET", /^\/api\/deploy\/aif\/alarms$/, () => [200, { ok: true, alarms: aifAlarms() }]],
  ["GET", /^\/api\/deploy\/aif\/logs$/, (m, b, q) => { platformView(); return aifLogs(q.get("src") ?? "", platformJobs.aif); }],
  ["POST", /^\/api\/deploy\/platform\/step$/, (m, b) => platformStep(String(b.step ?? ""), String(b.action ?? ""), b)],
  // the deploy agent (Deploy page)
  // status and workloads are per server: a server with no core deployed answers as one
  ["GET", /^\/api\/deploy\/([a-z-]+)$/, (m, b, q) => {
    const t = q.get("target");
    const bare = !!t && !(DEPLOY.targets?.targets ?? []).some((x) => x.name === t && x.deployed);
    if (bare && m[1] === "status") return [200, { running: false, busy_on: null, lines: [], last: {}, deployed: false, record: null, target: t }];
    if (bare && m[1] === "workloads") return [200, { ok: true, namespace: "tossi-core", nfs: [], target: t }];
    if (m[1] === "status") return [200, coreDeployStatus(DEPLOY.status ?? {})];   // MOCK_DEPLOY_FAILED: a failed last deploy
    return DEPLOY[m[1]] ? [200, DEPLOY[m[1]]] : [200, {}];
  }],
  ["POST", /^\/api\/deploy\/check$/, () => [200, DEPLOY.check]],
  // a RAN stack's TOSSI Core: the one core deployed, already the stack's (RAN Deploy, CoreLink)
  ["GET", /^\/api\/deploy\/links\/prepare$/, (m, b, q) => [200, { stack: q.get("stack") ?? "", server: q.get("server") ?? "", saved: {}, errors: [], job: null,
    cores: [{ server: "10-10-1-111", where: "10-10-1-111", same_server: false, matches: q.get("stack") === "rfsim-multi-ue",
      settings: { AMF: "10.10.1.111", PLMN: "00101", TAC: "1", SST: "1", SD: "66051", DNN: "internet" } }] }]],
  ["POST", /^\/api\/deploy\/links\/connect$/, () => [200, { ok: false, why: "Sample data: nothing is connected. This NMS is not connected to a real deploy agent." }]],
  // sample data: nothing is deployed or removed, and the answers say so (the Deploy page shows an ok:false's why)
  ["POST", /^\/api\/deploy\/apply$/, () => [200, { ok: false, why: "Sample data: nothing is deployed. This NMS is not connected to a real deploy agent." }]],
  ["POST", /^\/api\/deploy\/destroy$/, (m, b) => b.confirm === "destroy" ? [200, { ok: false, why: "Sample data: nothing is removed. This NMS is not connected to a real deploy agent." }] : [200, DEPLOY.destroy]],
  // TOSSI Agents (Overview, Agents, Incidents, Changes, Journal, KPIs, Servers, Models, Intent pages)
  ["GET", /^\/api\/agents\/api\/v1\/agents\/(.+)$/, async (m) => {
    const p = decodeURIComponent(m[1].split("?")[0]);
    if (p === "kpis") return [200, await liveKpis()];
    if (p === "status") return [200, await liveStatus()];
    if (p === "problems") return [200, await liveProblems()];
    if (p === "ran-layers") return [200, ranLayersSample()];
    if (AGENTS[p]) return [200, AGENTS[p]];
    if (p.startsWith("change-records/")) return [200, Object.values(AGENTS).find((v, i) => Object.keys(AGENTS)[i].startsWith("change-records/")) || {}];
    if (p.startsWith("intent")) return [200, { intents: [] }];
    return [200, {}];
  }],
  ["POST", /^\/api\/agents\/api\/v1\/agents\/(.+)$/, (m, b) => (m[1] === "ran-layers" ? ranLayersControl(b) : [200, { ok: true, note: "sample data: not sent to any agent" }])],
];

createServer(async (req, res) => {
  try {
    await answer(req, res);
  } catch (e) {
    // a request the sample cannot handle (a broken path, a field of the wrong type) must not stop the server
    const msg = e instanceof Error ? e.message : String(e);
    console.log(`[mock] ${req.method} ${req.url}: ${msg}`);
    if (!res.headersSent) send(res, e instanceof RangeError ? 413 : 500, { error: msg });
    else res.end();
  }
}).listen(PORT, "127.0.0.1", () => console.log(`TOSSI NMS mock backend on http://127.0.0.1:${PORT} (sample data, nothing real)`));

async function answer(req, res) {
  const url = new URL(req.url, "http://x");
  const path = url.pathname.replace(/\/+$/, "") || "/";
  // TOSSI RAN: a live sample RAN backend (mock/ran.mjs). Its times are made at "now", so they skip fresh().
  if (path.startsWith("/api/ran/")) {
    const [code, body] = await ran(req.method, path.slice("/api/ran".length), url.searchParams, req.method === "GET" ? {} : await bodyOf(req));
    res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return res.end(JSON.stringify(body ?? {}));
  }
  // TOSSI SMO ops agent: with TOSSI_SMO_OPS_AGENT_URL set (and its token in TOSSI_SMO_OPS_AGENT_TOKEN, or the file named by
  // TOSSI_SMO_OPS_AGENT_TOKEN_FILE) the page talks to a REAL ops agent, as the NMS backend will; without it, a sample one (mock/smo-ops.mjs)
  if (path.startsWith("/api/smo-ops/") && process.env.TOSSI_SMO_OPS_AGENT_URL) {
    const tok = process.env.TOSSI_SMO_OPS_AGENT_TOKEN || (process.env.TOSSI_SMO_OPS_AGENT_TOKEN_FILE ? readFileSync(process.env.TOSSI_SMO_OPS_AGENT_TOKEN_FILE, "utf8").trim() : "");
    const body = req.method === "GET" ? undefined : JSON.stringify(await bodyOf(req));
    try {
      const r = await fetch(process.env.TOSSI_SMO_OPS_AGENT_URL.replace(/\/+$/, "") + path + url.search, { method: req.method, body, headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` } });
      res.writeHead(r.status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return res.end(await r.text());
    } catch (e) {
      res.writeHead(503, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ detail: `the SMO ops agent is not answering at ${process.env.TOSSI_SMO_OPS_AGENT_URL}: ${e.cause?.code ?? e.message}` }));
    }
  }
  // TOSSI SMO ops agent: a sample (mock/smo-ops.mjs); an applied fix only moves the sample incident along
  if (path.startsWith("/api/smo-ops/")) {
    const [code, body] = smoOps(req.method, path.slice("/api/smo-ops".length), url.searchParams, req.method === "GET" ? {} : await bodyOf(req));
    res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return res.end(JSON.stringify(body ?? {}));
  }
  if (path.startsWith("/api/cluster/")) return cluster(req, res, url);
  if (path.startsWith("/api/services")) {
    if (!process.env.TOSSI_AGENT_CONTROL_URL) {
      res.writeHead(503, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "agent control is not connected to this NMS (TOSSI_AGENT_CONTROL_URL)" }));
    }
    const tok = process.env.TOSSI_AGENT_CONTROL_TOKEN || (process.env.TOSSI_AGENT_CONTROL_TOKEN_FILE ? readFileSync(process.env.TOSSI_AGENT_CONTROL_TOKEN_FILE, "utf8").trim() : "");
    const body = req.method === "GET" ? undefined : JSON.stringify(await bodyOf(req));
    try {
      const r = await fetch(process.env.TOSSI_AGENT_CONTROL_URL.replace(/\/+$/, "") + path + url.search, { method: req.method, body, headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` } });
      res.writeHead(r.status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return res.end(await r.text());
    } catch (e) {
      res.writeHead(503, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: `agent control is not answering at ${process.env.TOSSI_AGENT_CONTROL_URL}: ${e.cause?.code ?? e.message}` }));
    }
  }
  // TOSSI SMO: with TOSSI_SMO_AGENT_URL set (and its token in TOSSI_SMO_AGENT_TOKEN, or the file named by TOSSI_SMO_AGENT_TOKEN_FILE)
  // the pages talk to a REAL SMO deploy agent, as the NMS backend will; without it, a sample one (mock/smo.mjs)
  if (path.startsWith("/api/smo/") && process.env.TOSSI_SMO_AGENT_URL) {
    const tok = process.env.TOSSI_SMO_AGENT_TOKEN || (process.env.TOSSI_SMO_AGENT_TOKEN_FILE ? readFileSync(process.env.TOSSI_SMO_AGENT_TOKEN_FILE, "utf8").trim() : "");
    const body = req.method === "GET" ? undefined : JSON.stringify(await bodyOf(req));
    try {
      const r = await fetch(process.env.TOSSI_SMO_AGENT_URL.replace(/\/+$/, "") + path + url.search, { method: req.method, body, headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` } });
      res.writeHead(r.status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return res.end(await r.text());
    } catch (e) {
      res.writeHead(503, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ detail: `the SMO agent is not answering at ${process.env.TOSSI_SMO_AGENT_URL}: ${e.cause?.code ?? e.message}` }));
    }
  }
  // TOSSI SMO: a sample SMO deploy agent (mock/smo.mjs); a deploy is a timed simulation, its times are made at "now"
  if (path.startsWith("/api/smo/")) {
    const [code, body] = smo(req.method, path.slice("/api/smo".length), url.searchParams, req.method === "GET" ? {} : await bodyOf(req));
    res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return res.end(JSON.stringify(body ?? {}));
  }
  // TOSSI NRT RIC: with TOSSI_RIC_AGENT_URL set (and its token in TOSSI_RIC_AGENT_TOKEN, or the file named by TOSSI_RIC_AGENT_TOKEN_FILE)
  // the pages talk to a REAL Near-RT RIC deploy agent, as the NMS backend will; without it, a sample one (mock/ric.mjs)
  if (path.startsWith("/api/ric/") && process.env.TOSSI_RIC_AGENT_URL) {
    const tok = process.env.TOSSI_RIC_AGENT_TOKEN || (process.env.TOSSI_RIC_AGENT_TOKEN_FILE ? readFileSync(process.env.TOSSI_RIC_AGENT_TOKEN_FILE, "utf8").trim() : "");
    const body = req.method === "GET" ? undefined : JSON.stringify(await bodyOf(req));
    try {
      const r = await fetch(process.env.TOSSI_RIC_AGENT_URL.replace(/\/+$/, "") + path + url.search, { method: req.method, body, headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` } });
      res.writeHead(r.status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return res.end(await r.text());
    } catch (e) {
      res.writeHead(503, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ detail: `the RIC agent is not answering at ${process.env.TOSSI_RIC_AGENT_URL}: ${e.cause?.code ?? e.message}` }));
    }
  }
  // TOSSI NRT RIC: a sample Near-RT RIC deploy agent (mock/ric.mjs); a deploy is a timed simulation, its times are made at "now"
  if (path.startsWith("/api/ric/")) {
    const [code, body] = ric(req.method, path.slice("/api/ric".length), url.searchParams, req.method === "GET" ? {} : await bodyOf(req));
    res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return res.end(JSON.stringify(body ?? {}));
  }
  // TOSSI O1: with TOSSI_O1_AGENT_URL set (and its token in TOSSI_O1_AGENT_TOKEN, or the file named by TOSSI_O1_AGENT_TOKEN_FILE) the
  // pages talk to a REAL O1 integration agent, as the NMS backend will; without it, a sample one (mock/o1.mjs)
  if (path.startsWith("/api/o1/") && process.env.TOSSI_O1_AGENT_URL) {
    const tok = process.env.TOSSI_O1_AGENT_TOKEN || (process.env.TOSSI_O1_AGENT_TOKEN_FILE ? readFileSync(process.env.TOSSI_O1_AGENT_TOKEN_FILE, "utf8").trim() : "");
    const body = req.method === "GET" || req.method === "DELETE" ? undefined : JSON.stringify(await bodyOf(req));
    try {
      const r = await fetch(process.env.TOSSI_O1_AGENT_URL.replace(/\/+$/, "") + path + url.search, { method: req.method, body, headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` } });
      res.writeHead(r.status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return res.end(await r.text());
    } catch (e) {
      res.writeHead(503, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ detail: `the O1 agent is not answering at ${process.env.TOSSI_O1_AGENT_URL}: ${e.cause?.code ?? e.message}` }));
    }
  }
  // TOSSI O1: a sample O1 integration agent (mock/o1.mjs); a deploy is a timed simulation
  if (path.startsWith("/api/o1/")) {
    const [code, body] = o1(req.method, path.slice("/api/o1".length), url.searchParams, req.method === "GET" || req.method === "DELETE" ? {} : await bodyOf(req));
    res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return res.end(JSON.stringify(body ?? {}));
  }
  // the copilot and its kept conversations (mock/copilot.mjs): times made at "now", so they skip fresh()
  if (path.startsWith("/api/copilot")) {
    const [code, body, file] = copilot(req.method, path, req.method === "GET" || req.method === "DELETE" ? {} : await bodyOf(req), url.searchParams);
    if (typeof body === "string") {
      res.writeHead(code, { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename="${file}"` });
      return res.end(body);
    }
    res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", ...(file ? { "Content-Disposition": `attachment; filename="${file}"` } : {}) });
    return res.end(JSON.stringify(body ?? {}));
  }
  for (const [method, rx, fn] of routes) {
    const m = path.match(rx);
    if (m && req.method === method) {
      const [code, body] = await fn(m, method === "GET" ? {} : await bodyOf(req), url.searchParams);
      return send(res, code, body, /^\/api\/deploy\/(aif|platform)/.test(path));
    }
  }
  if (req.method !== "GET") return send(res, 200, {});
  console.log(`[mock] no sample for GET ${path} — answering {}`);
  return send(res, 200, {});
}
