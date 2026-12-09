// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { PlanBanner } from "@/components/tossi/deploy/PlanBanner";
import { DeployOnly } from "@/components/tossi/deploy/scope";
import { NetworkBuilder } from "@/components/tossi/deploy/NetworkBuilder";
import { CoreAgentTile } from "@/components/tossi/smo/AgentSwitch";
import { useServices } from "@/utils/services";
import { Fragment, Suspense, useEffect, useId, useMemo, useRef, useState, useContext, type ReactNode } from "react";
import { State, Summary } from "@/components/tossi/Summary";
import { parseRun, took } from "@/utils/deployLog";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";
import { standing, useAgents } from "@/utils/agents/hooks";
import type { Site } from "@/utils/agents/types";
import { getNetworkSlices } from "@/utils/networkSliceOperations";
import { getDeviceGroups } from "@/utils/deviceGroupOperations";
import { queryKeys } from "@/utils/queryKeys";
import { apiGetAllSubscribersIds } from "@/utils/subscriberOperations";
import type { DeviceGroup, NetworkSlice } from "@/components/types";
import { Card, CardHead, Drawer, Field, Kv, PageHead, Pill, Term, ago, stampZ } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { type ConPartTone } from "@/components/tossi/console/Console";
import { ConfirmBox } from "@/components/tossi/ran/Confirm";
import { RanStacks } from "@/components/tossi/ran/tabs/RanStacks";
import { Deploy as DappDeploy } from "@/components/tossi/dapps/Deploy";
import { CoreRanLinks } from "@/components/tossi/deploy/CoreRanLinks";
import { SmoDeploy } from "@/components/tossi/smo/SmoDeploy";
import { RicDeploy } from "@/components/tossi/ric/RicDeploy";
import { useView, ViewSwitch } from "@/components/tossi/ran/tabs/RanTab";
import {
  FALLBACK,
  checkDeploy,
  getDeployOptions,
  getDeployProgress,
  getDeployStatus,
  getTargets,
  getWorkloads,
  imsiPlus,
  onPlmn,
  removeDeploy,
  startDeploy,
  stopDeploy,
  toAnswers,
  type DeployCheck,
  type DeployDnn,
  type DeployOptions,
  type DeployQos,
  type DeployRequest,
  type DeployStatus,
  type DeployTarget,
  type LiveNf,
  type Sim,
  type UpfMode,
  type UpfType,
  UPF_TYPE_MODES,
  EUPF_MODE_LABEL,
  withUpfType,
  fromAnswers,
} from "@/utils/deploy";

const SUB = "Choose the settings for TOSSI Core in six steps, then deploy it to a server.";
const STEPS = ["Server", "Network", "Subscribers", "Data networks", "User plane", "Review"] as const;

// the deploy agent names each step ("core: TOSSI Core network functions"): the UI shows the words only
const plain = (w: string) => {
  const t = w.replace(/^[a-z0-9-]+: /, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const hex32 = (s: string) => /^[0-9a-fA-F]{32}$/.test(s);
const imsiOk = (s: string) => /^\d{15}$/.test(s);
// a PLMN as operators write it, MCC-MNC ("001-01"), whether it comes as the deploy record has it ("001/01") or "00101"
const plmnText = (p: unknown) => String(p ?? "").replace(/^(\d{3})[/-]?(\d{2,3})$/, "$1-$2") || "—";

// A UE pool as the network it names: 203.0.113.8/16 names 203.0.0.0/16 (its host bits are set). null: not IPv4 CIDR.
type Pool = { base: number; prefix: number; net: string; hostBits: boolean; size: number; private: boolean; doc: boolean };
function poolOf(s: string): Pool | null {
  const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/);
  if (!m) return null;
  const o = m.slice(1, 5).map(Number);
  const prefix = Number(m[5]);
  if (o.some((x) => x > 255) || prefix < 1 || prefix > 32) return null;
  const ip = (((o[0] << 24) >>> 0) + (o[1] << 16) + (o[2] << 8) + o[3]) >>> 0;
  const mask = (p: number) => (0xffffffff << (32 - p)) >>> 0;
  const base = (ip & mask(prefix)) >>> 0;
  // inside a reserved block: as long as the block's prefix, and the same network bits
  const within = (a: number, b: number, p: number) => prefix >= p && (base & mask(p)) >>> 0 === (((a << 24) >>> 0) + (b << 16)) >>> 0;
  return {
    base,
    prefix,
    net: `${[base >>> 24, (base >>> 16) & 255, (base >>> 8) & 255, base & 255].join(".")}/${prefix}`,
    hostBits: base !== ip,
    // addresses a UE can get: the network and broadcast addresses are not given out
    size: prefix >= 31 ? 0 : 2 ** (32 - prefix) - 2,
    // RFC 1918, and the carriers' shared space (RFC 6598): neither is routed on the internet
    private: within(10, 0, 8) || within(172, 16, 12) || within(192, 168, 16) || within(100, 64, 10),
    // the documentation ranges (RFC 5737): 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24
    doc: [[192, 0, 2], [198, 51, 100], [203, 0, 113]].some(([a, b, c]) => prefix >= 24 && (base & mask(24)) >>> 0 === (((a << 24) >>> 0) + (b << 16) + (c << 8)) >>> 0),
  };
}
const overlap = (a: Pool, b: Pool) => {
  const p = Math.min(a.prefix, b.prefix);
  const m = (0xffffffff << (32 - p)) >>> 0;
  return (a.base & m) >>> 0 === (b.base & m) >>> 0;
};
/** what a UE pool needs before the deploy agent is asked (error) and what is worth knowing about it (warnings) */
function poolNotes(s: string): { error?: string; warn: string[] } {
  const p = poolOf(s);
  if (!p) return { error: "must be an IPv4 network, such as 10.45.0.0/16", warn: [] };
  if (p.prefix < 8 || p.prefix > 30) return { error: "must be between /8 and /30", warn: [] };
  const warn: string[] = [];
  if (p.hostBits) warn.push(`${s} has host bits set: the network it names is ${p.net}. Enter ${p.net}, or the intended smaller pool.`);
  if (p.doc) warn.push(`${p.net} is a documentation range: lab only.`);
  else if (!p.private)
    warn.push(`${p.net} is public space. Use 10.0.0.0/8, 172.16.0.0/12 or 192.168.0.0/16 unless the operator owns this range.`);
  if (p.prefix > 24) warn.push(`A /${p.prefix} gives ${p.size} UE addresses.`);
  return { warn };
}
// A server named after its address (10-10-1-113) needs the address shown once only.
const sameAddr = (t: { name: string; address?: string }) => !!t.address && t.name.replace(/-/g, ".") === t.address;

function simError(s: Sim, plmn: string): string {
  if (!imsiOk(s.imsi)) return "The IMSI must be 15 digits.";
  if (!s.imsi.startsWith(plmn)) return `The IMSI must start with the network PLMN (${plmn}).`;
  if (!hex32(s.key)) return "The key (K) must be 32 hexadecimal characters.";
  if (!hex32(s.opc)) return "The OPc must be 32 hexadecimal characters.";
  return "";
}

function SimFields({ sim, onChange, label, plmn = "00101" }: { sim: Sim; onChange: (s: Sim) => void; label?: string; plmn?: string }) {
  return (
    <div className="t-deploy-fields" style={{ gridTemplateColumns: "1fr 1.4fr 1.4fr", gap: 10 }}>
      <Field label={label ? `${label}: IMSI` : "IMSI"}>
        <input className="t-input t-mono" inputMode="numeric" maxLength={15} placeholder={(plmn + "0000000001").slice(0, 15)} value={sim.imsi} onChange={(e) => onChange({ ...sim, imsi: e.target.value.replace(/\D/g, "") })} />
      </Field>
      <Field label="Key (K)">
        <input className="t-input t-mono" maxLength={32} placeholder="32 hex characters" value={sim.key} onChange={(e) => onChange({ ...sim, key: e.target.value.trim() })} />
      </Field>
      <Field label="OPc">
        <input className="t-input t-mono" maxLength={32} placeholder="32 hex characters" value={sim.opc} onChange={(e) => onChange({ ...sim, opc: e.target.value.trim() })} />
      </Field>
    </div>
  );
}

function Count({ value, onChange, max, label }: { value: number; onChange: (n: number) => void; max: number; label: string }) {
  const clamp = (n: number) => Math.max(0, Math.min(max, n));
  return (
    <span className="t-count-step">
      <button type="button" aria-label={`Fewer SIMs: ${label}`} onClick={() => onChange(clamp(value - 1))} disabled={value <= 0}>
        −
      </button>
      <input inputMode="numeric" aria-label={`How many SIMs: ${label}`} value={value} onChange={(e) => onChange(clamp(Number(e.target.value.replace(/\D/g, "")) || 0))} />
      <button type="button" aria-label={`More SIMs: ${label}`} onClick={() => onChange(clamp(value + 1))} disabled={value >= max}>
        +
      </button>
    </span>
  );
}

// what kind of datapath each user-plane mode is, at a glance (beside what it needs from the server)
const UPF_MODE_TAG: Record<string, Record<string, string>> = {
  bess: { af_packet: "Kernel sockets, any NIC", af_xdp: "XDP sockets, two whole NICs", dpdk: "Kernel bypass, SR-IOV VFs",
    cndp: "AF_XDP and hugepages, two whole NICs" },
  eupf: { af_xdp: "XDP in the NIC driver", af_packet: "Generic XDP, any NIC" },
};

const VERDICT: Record<string, { cls: string; word: string }> = {
  ready: { cls: "t-banner--ok", word: "Ready." },
  prepare: { cls: "t-banner--warn", word: "Ready after preparation." },
  incompatible: { cls: "t-banner--down", word: "Not compatible." },
};

// The deploy agent's log, as a clean step-by-step record (operator 2026-11-27: "make it clear, clean, formatted,
// professional, and end with a clear DONE"). The agent writes "HH:MM:SS  <step> …" when a step starts, its own lines
// indented below it, and "<step>: done" / "<step>: already in place" when it ends; a whole run ends with "done".
// Ansible's own noise (gathering facts, a loop's title repeated before each item) is left out.
// The core deploy agent not answering never hides a running core (operator 2026-12-04: "pages show nothing till the
// deploy agents run: a single point of failure"). TOSSI Agents watch every server on their own; where they find
// TOSSI Core running, it is said here with its pods, read only. Deploying waits for the deploy agent (its switch above).
function SeenRunning() {
  const q = useAgents();
  const seen = (q.data?.sites ?? []).flatMap((x) =>
    x.stacks.filter((k) => k.id === "tossicore" && (k.count ?? 0) > 0).map((k) => ({ server: x.address, host: !!x.host, k })));
  if (!q.data) return null;
  return (
    <Card className="t-deploycard t-boxcard" style={{ marginTop: 16 }}>
      <CardHead title="Running" meta="Seen by TOSSI Agents while the deploy agent does not answer" />
      <div className="t-card__body" style={{ display: "grid", gap: 8 }}>
        {seen.length === 0 ? (
          <span className="t-muted">TOSSI Agents see no TOSSI Core running on the servers they watch.</span>
        ) : (
          seen.map(({ server, host, k }) => (
            <div key={server} className="t-deploystep">
              <span className={`t-deploystep__mark is-${k.running === k.count ? "done" : "failed"}`}>
                {k.running === k.count ? <Icon.check size={14} width={2.8} /> : null}
              </span>
              <span style={{ flex: 1, minWidth: 0, fontWeight: 600 }}>TOSSI Core on {server}{host ? " (this server)" : ""}</span>
              <span className="t-faint" style={{ fontSize: 13 }}>{k.running}/{k.count} pods running</span>
            </div>
          ))
        )}
      </div>
    </Card>
  );
}

// Stop for a running deploy: asked once, then the deploy agent ends the running step; what is done stays, and Deploy
// again goes on from there (operator 2026-12-03: "I don't even have a cancel option in my UI")
function StopDeploy({ target }: { target: string }) {
  const qc = useQueryClient();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const stop = async () => {
    setBusy(true);
    setErr("");
    try {
      await stopDeploy();
      setAsk(false);
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
    qc.invalidateQueries({ queryKey: ["deploy", "status", target] });
  };
  if (!ask)
    return (
      <button className="t-btn t-btn--sm" onClick={() => setAsk(true)}>
        <Icon.x size={15} /> Stop
      </button>
    );
  return (
    <span className="t-row" style={{ gap: 6, alignItems: "center" }}>
      <span className="t-muted" style={{ fontSize: 13.5 }}>{err || "Stop the deploy? The current step ends; completed steps are kept."}</span>
      <button className="t-btn t-btn--danger t-btn--sm" disabled={busy} onClick={stop}>{busy ? "Stopping…" : "Stop deploy"}</button>
      <button className="t-btn t-btn--sm" disabled={busy} onClick={() => setAsk(false)}>Continue</button>
    </span>
  );
}

// While a deploy runs: its pods in one line, every 5 s (Q244, operator 2026-12-02: a first core deploy downloads its
// images for minutes and the page said nothing). Each pod downloads its own image as it starts (images.yml), so the
// pods still being created are the downloads. Read-only, the same light read as the network functions panel.
function DeployPods({ target }: { target: string }) {
  const q = useQuery({ queryKey: ["deploy", "pods-progress", target], queryFn: () => getWorkloads(target), refetchInterval: 5000, retry: false });
  const nfs = q.data?.nfs ?? [];
  if (!nfs.length) return null;
  const ready = nfs.filter((n) => n.containers > 0 && n.ready === n.containers).length;
  const pulling = nfs.filter((n) => n.ready < n.containers && /ContainerCreating|PodInitializing|^$/.test(n.reason) && n.phase === "Pending");
  const stuck = nfs.filter((n) => /ErrImagePull|ImagePullBackOff|CrashLoopBackOff|CreateContainerConfigError/.test(n.reason));
  const names = (l: typeof nfs) => Array.from(new Set(l.map((n) => n.nf))).slice(0, 6).join(", ") + (l.length > 6 ? ", …" : "");
  return (
    <div className="t-muted" style={{ fontSize: 14 }} role="status">
      Pods: {ready} of {nfs.length} ready
      {pulling.length > 0 && `; ${pulling.length} downloading their images (${names(pulling)})`}
      {stuck.length > 0 && <span style={{ color: "var(--danger, #b42318)" }}>{`; ${stuck.length} not starting (${stuck.map((n) => `${n.nf}: ${n.reason}`).slice(0, 3).join(", ")})`}</span>}
    </div>
  );
}

function DeployTerminal({ lines, title, live, stopped = false, stale = false }: { lines: string[]; title: string; live: boolean; stopped?: boolean; stale?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [lines.length]);
  const run = parseRun(lines);
  const changed = run.steps.filter((x) => x.result === "ok").length;
  const kept = run.steps.filter((x) => x.result === "kept").length;
  const bad = run.steps.filter((x) => x.result === "bad");
  const finished = !live && (run.end === "done" || run.end === "stopped" || stopped);
  const failed = stopped || run.end === "stopped" || bad.length > 0;
  return (
    <div className="t-term t-term--run">
      <div className="t-term__head">
        <span>{title}</span>
        {/* the lines' times come from the deploy agent's clock, which need not be in this browser's zone */}
        <span className="t-term__state">{stale ? "Last known" : live ? "Running" : stopped ? "Stopped" : "Finished"}. Times are on the agent&apos;s clock.</span>
      </div>
      <div ref={ref} className="t-term__body">
        {run.loose.map((l, i) => (
          <div key={`l${i}`} className="t-run__line">
            <span className="t-term__time">{l.t}</span>
            {l.text}
          </div>
        ))}
        {run.steps.map((st) => (
          <div key={st.n} className={`t-run__step${st.result ? ` is-${st.result}` : " is-run"}`}>
            <div className="t-run__head">
              <span className="t-term__time">{st.at}</span>
              <span className="t-run__n">{String(st.n).padStart(2, "0")}</span>
              <span className="t-run__title">{st.title}</span>
              <span className="t-run__res">
                {!st.result ? (live ? "running…" : "") : st.result === "kept" ? "already in place" : st.result === "later" ? (st.words || "not up yet") : st.result === "bad" ? `FAILED${st.words ? `: ${st.words}` : ""}` : `done${took(st.at, st.end) ? ` in ${took(st.at, st.end)}` : ""}`}
              </span>
            </div>
            {st.lines.map((l, i) => (
              <div key={i} className={`t-run__line${/fail|error|cannot/i.test(l.text) ? " is-bad" : ""}`}>
                <span className="t-term__time">{l.t}</span>
                {l.text}
              </div>
            ))}
          </div>
        ))}
        {finished && (
          <div className={`t-run__end${failed ? " is-bad" : ""}`}>
            <b>{failed ? "STOPPED" : "DONE"}</b>
            <span>
              {failed
                ? `${bad.length ? `${bad[0].title} failed` : "The run stopped"} after ${changed} step${changed === 1 ? "" : "s"}`
                : `${run.steps.length} steps: ${changed} changed, ${kept} already in place`}
              {run.first && run.last ? `, in ${took(run.first, run.last)} (${run.first} to ${run.last})` : ""}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

// what was filled in, kept in this browser so a deploy can be repeated after leaving the page; SIM keys are never kept
const DRAFT = "tossi-deploy-draft";
type Draft = { req: DeployRequest; ownPlmn: boolean; firstImsi: string; ownCount: number; target: string; step: number; at?: number };
function loadDraft(): Draft | null {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT) || "null");
    return d && d.req ? (d as Draft) : null;
  } catch {
    return null;
  }
}
// SIM keys never leave the form: a kept draft has the IMSIs only
const keyless = (d: Draft): Draft => ({ ...d, req: { ...d.req, subscribers: { ...d.req.subscribers, extra: d.req.subscribers.extra.map((x) => ({ imsi: x.imsi, key: "", opc: "" })) } } });
// ... but the keys typed in this tab stay with this tab: sessionStorage (this tab only, emptied when it closes; never
// localStorage, which stays on the disk), per window, so going to another page or reloading never empties them
// (operator 2026-11-13: "my key opc getting vanished")
const TAB_KEYS = "tossi-deploy-keys";
type KeyPair = { key: string; opc: string };
type TabKeys = { first?: KeyPair; extra?: KeyPair[] };
function tabKeys(win: string): TabKeys {
  try {
    return (JSON.parse(sessionStorage.getItem(TAB_KEYS) || "{}") as Record<string, TabKeys>)[win] ?? {};
  } catch {
    return {};
  }
}
function keepTabKeys(win: string, k: TabKeys | null): void {
  try {
    const all = JSON.parse(sessionStorage.getItem(TAB_KEYS) || "{}") as Record<string, TabKeys>;
    if (k) all[win] = k;
    else delete all[win];
    sessionStorage.setItem(TAB_KEYS, JSON.stringify(all));
  } catch {
    // no storage: the keys last as long as the page
  }
}
const withTabKeys = (r: DeployRequest, k: TabKeys): DeployRequest => ({
  ...r,
  subscribers: { ...r.subscribers, extra: r.subscribers.extra.map((x, i) => ({ ...x, key: k.extra?.[i]?.key ?? x.key, opc: k.extra?.[i]?.opc ?? x.opc })) },
});

// Each deploy is a window of its own: its form, its server, and (once it ran) its progress. "Start a new deploy" opens a
// new window; the earlier ones stay a click away, as they were left.
const WINDOWS = "tossi-deploy-windows";
type Win = { id: string; draft: Draft | null; ran: boolean };
type Wins = { list: Win[]; active: string };
function loadWins(): Wins {
  try {
    const w = JSON.parse(localStorage.getItem(WINDOWS) || "null");
    if (w && Array.isArray(w.list) && w.list.length && w.list.some((x: Win) => x.id === w.active)) return w as Wins;
  } catch {
    // nothing kept
  }
  const d = loadDraft();                                 // the single form an earlier NMS kept: window 1
  return { list: [{ id: "1", draft: d, ran: !!d }], active: "1" };
}
function saveWins(w: Wins): void {
  try {
    localStorage.setItem(WINDOWS, JSON.stringify({ ...w, list: w.list.map((x) => ({ ...x, draft: x.draft && keyless(x.draft) })) }));
    localStorage.removeItem(DRAFT);
  } catch {
    // no storage (private window): the windows last as long as the page
  }
}

// what each part of the core is, in a few words
const NF_INFO: Record<string, [string, string, string]> = {
  amf: ["AMF", "access and mobility", "Control plane"],
  smf: ["SMF", "sessions", "Control plane"],
  ausf: ["AUSF", "authentication", "Control plane"],
  udm: ["UDM", "subscriber data", "Control plane"],
  udr: ["UDR", "data repository", "Control plane"],
  pcf: ["PCF", "policy", "Control plane"],
  nssf: ["NSSF", "slice selection", "Control plane"],
  nrf: ["NRF", "function registry", "Control plane"],
  nef: ["NEF", "network exposure", "Control plane"],
  senf: ["SenF", "sensing (objects around the gNBs, for AFs through the NEF)", "Control plane"],
  lmf: ["LMF", "UE positioning", "Control plane"],
  nwdaf: ["NWDAF", "network data analytics", "Control plane"],
  upf: ["UPF", "user plane", "User plane"],
  eupf: ["eUPF", "user plane (eBPF/XDP)", "User plane"],
  webui: ["Core NMS", "the core's own configuration", "Management"],
  mongodb: ["MongoDB", "the core's database (a replica set)", "Data"],
  "mongodb-arbiter": ["MongoDB arbiter", "database quorum", "Data"],
  "kafka-controller": ["Kafka", "event bus", "Data"],
  mcx: ["MCX", "mission-critical push-to-talk, messages and video", "Services"],
  // our IMS, in its own namespace beside the core (Q270)
  pcscf: ["P-CSCF", "the phones' first SIP hop (voice over 5G)", "IMS"],
  icscf: ["I-CSCF", "finds the S-CSCF for a subscriber", "IMS"],
  scscf: ["S-CSCF", "registers subscribers and routes calls", "IMS"],
  rtpengine: ["RTPengine", "carries the calls' voice", "IMS"],
  setu: ["SETU", "IMS subscriber store and its web console", "IMS"],
  "ims-mysql": ["IMS database", "the CSCFs' data", "IMS"],
};
const GROUPS = ["Control plane", "User plane", "Data", "Services", "IMS", "Management", "Other"];
// the user plane a deploy record names, in words ("eUPF, Native XDP", "BESS, AF_PACKET")
const upfOf = (rec: Record<string, unknown>): string => {
  const mode = String(rec.upf_mode ?? "");
  // a record from before the user plane had a type: AF_XDP then meant the eUPF (as withUpfType and the form's prefill)
  const type = String(rec.upf_type || (mode === "af_xdp" ? "eupf" : "bess"));
  return mode ? `${type === "eupf" ? "eUPF" : "BESS"}, ${(type === "eupf" && EUPF_MODE_LABEL[mode as UpfMode]) || mode.toUpperCase()}` : "";
};
const sims = (n: number) => `${n} SIM${n === 1 ? "" : "s"}`;
// a bit rate in Mbit/s: whole, as the form takes it, or with the decimals a finer limit in the core has
const mbit = (n: number) => String(Math.round(n * 1000) / 1000);
// a data network's QoS in a line, as the review lists it
const qosText = (q: DeployQos) => `5QI ${q.five_qi}, ARP ${q.arp}, ${mbit(q.downlink_mbps)}/${mbit(q.uplink_mbps)} Mbit/s down/up`;
// a device group's bit-rate unit, in Mbit/s
const PER_MBIT: Record<string, number> = { bps: 1e-6, kbps: 1e-3, mbps: 1, gbps: 1e3 };
// what a server already runs, in a line: the core this deploy applies again
const runsWhat = (t: DeployTarget) => {
  const rec = (t.record ?? {}) as Record<string, unknown>;
  const at = typeof rec.deployed_at === "number" ? ago(new Date(rec.deployed_at * 1000).toISOString()) : "";
  // the SIMs it was deployed with: the core may hold more since (Subscribers)
  const with_ = rec.subscribers !== undefined ? ` with ${sims(Number(rec.subscribers))}` : "";
  return [upfOf(rec), (at || with_) && `deployed${at ? ` ${at}` : ""}${with_}`].filter(Boolean).join(", ");
};
const deployedHere = (t: DeployTarget) => {
  const what = runsWhat(t);
  return `TOSSI Core runs here${what ? `: ${what}` : ""}.`;
};
// a server as TOSSI Agents found it
const siteOf = (t: DeployTarget | undefined, sites: Site[]) => t && sites.find((x) => (t.host ? x.host : !x.host && ((x.key ?? x.id) === t.name || x.address === t.address)));
const isCoreStack = (id?: string) => id === "tossicore";
// a core TOSSI Agents find on a server the deploy agent has no record of deploying there (put there another way, or its
// record lost): it may serve UEs, and a deploy there replaces it, though the deploy agent's answers say no core
type FoundCore = { name: string; text: string };
const coreFound = (t: DeployTarget | undefined, sites: Site[]): FoundCore | null => {
  if (!t || t.deployed) return null;
  const k = (siteOf(t, sites)?.stacks ?? []).find((x) => isCoreStack(x.id) && x.count !== 0);
  return k ? { name: k.name, text: `${k.name}${k.count ? ` (${k.running ?? 0} of ${k.count} workloads running)` : ""}` } : null;
};
const notHere = (t: DeployTarget, sites: Site[]): string => {
  const core = coreFound(t, sites);
  return core ? `The deploy agent has no record of a core here, but TOSSI Agents find ${core.text}: a deploy replaces it.` : "Nothing deployed yet.";
};
const nfState = (n: LiveNf): "ok" | "warn" | "bad" =>
  n.reason || n.phase === "Failed" ? "bad" : n.phase === "Running" && n.ready === n.containers ? "ok" : "warn";
// one network function, all its replicas (pods) together: a replica set (MongoDB) or a scaled NF is one box
type NfRow = { nf: string; pods: LiveNf[]; state: "ok" | "warn" | "bad" };
function byNf(nfs: LiveNf[]): NfRow[] {
  const m = new Map<string, LiveNf[]>();
  for (const n of nfs) m.set(n.nf, [...(m.get(n.nf) ?? []), n]);
  return Array.from(m.entries()).map(([nf, pods]) => {
    const st = pods.map(nfState);
    return { nf, pods, state: st.includes("bad") ? "bad" : st.includes("warn") ? "warn" : "ok" };
  });
}
function upFor(since?: string | null): string {
  const t = since ? new Date(since).getTime() : NaN;
  if (!Number.isFinite(t)) return "";
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 60 ? `up ${m} min` : m < 2880 ? `up ${Math.round(m / 60)} h` : `up ${Math.round(m / 1440)} d`;
}

// one deployed core, live: every network function with its state, restarts, uptime and version, and what was deployed
function CoreDrawer({ t, onClose }: { t: DeployTarget | null; onClose: () => void }) {
  const q = useQuery({ queryKey: ["deploy", "workloads", t?.name], queryFn: () => getWorkloads(t!.name), enabled: !!t, refetchInterval: 5000, retry: false });
  const nfs = byNf(q.data?.nfs ?? []);
  const up = nfs.filter((n) => n.state === "ok").length;
  // the read failed after one that worked: what shows is that last reading, not the state now
  const stale = !!q.data && q.isError;
  const rec = (t?.record ?? {}) as Record<string, unknown>;
  const sl = (rec.slice ?? {}) as { name?: string; sst?: number; sd?: string };
  const at = typeof rec.deployed_at === "number" ? new Date(rec.deployed_at * 1000) : null;
  const ports = String(rec.upf_ports ?? "").split(",").filter(Boolean).join(", ") || (rec.upf_nic && rec.upf_nic !== "auto" ? String(rec.upf_nic) : "");
  const byGroup = GROUPS.map((g) => [g, nfs.filter((n) => (NF_INFO[n.nf]?.[2] ?? "Other") === g)] as const).filter(([, l]) => l.length);
  return (
    <Drawer
      open={!!t}
      onClose={onClose}
      wide
      tone="core"
      title={<>TOSSI Core on {t?.name}</>}
      head={
        <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          {q.data?.ok && (
            <Pill tone={!stale && nfs.length && up === nfs.length ? "ok" : "warn"} dot={false}>
              {stale ? "Last known: " : ""}
              {up} of {nfs.length} running
            </Pill>
          )}
          {q.data?.namespace && <span className="t-mono t-faint">namespace {q.data.namespace}</span>}
        </div>
      }
    >
      <div style={{ display: "grid", gap: 18 }}>
        {Object.keys(rec).length > 0 && (
          <section className="t-box" style={{ padding: "12px 16px" }}>
            <div className="t-nfgroup__title">What was deployed</div>
            <Kv
              rows={[
                ["PLMN", plmnText(rec.plmn)],
                ["Slice", sl.name ? `${sl.name} (SST ${sl.sst}, SD ${sl.sd})` : "—"],
                ["Data network", `${rec.dnn ?? "—"}, UE pool ${rec.ue_pool ?? "—"}`],
                ["Subscribers", sims(Number(rec.subscribers ?? 0))],
                // the ports the UPF took ("auto" is how they were picked, not a port)
                ["User plane", `${upfOf(rec) || "—"}${ports ? ` on ${ports}` : ""}${(rec.upf_fallback as { wanted?: string } | null)?.wanted ? ` (${(rec.upf_fallback as { wanted: string }).wanted} could not run: ${(rec.upf_fallback as { why: string }).why})` : ""}`],
                ["Deployed", at ? stampZ(at) : "—"],
              ]}
            />
          </section>
        )}
        {q.isLoading && <div className="t-muted">Reading the network functions on {t?.name} …</div>}
        {(q.isError || (q.data && !q.data.ok)) && (
          <div className="t-banner t-banner--down">
            Could not read the network functions on {t?.name}: {q.isError ? (q.error as Error).message : q.data?.why}
            {stale && ` What shows below is the last reading, from ${stampZ(q.dataUpdatedAt)}, not the state now.`}
          </div>
        )}
        {byGroup.map(([g, list]) => (
          <section key={g}>
            <div className="t-nfgroup__title">{g}</div>
            <div className="t-nfgrid">
              {list.map((g) => {
                const [label, what] = NF_INFO[g.nf] ?? [g.nf, ""];
                const one = g.pods.length === 1 ? g.pods[0] : null;
                const bad = g.pods.find((p) => nfState(p) !== "ok");
                const running = g.pods.filter((p) => nfState(p) === "ok").length;
                const restarts = g.pods.reduce((a, p) => a + p.restarts, 0);
                // the youngest replica's uptime: when the NF last (re)started anywhere
                const since = g.pods.map((p) => p.since).filter(Boolean).sort().slice(-1)[0];
                const versions = Array.from(new Set(g.pods.map((p) => p.version).filter(Boolean)));
                return (
                  <div key={g.nf} className={`t-nf is-${g.state}`} title={g.pods.map((p) => p.pod).join("\n")}>
                    <div className="t-nf__name">{label}</div>
                    {what && <div className="t-nf__what">{what}</div>}
                    <div className="t-nf__state">
                      {g.state === "ok" ? "Running" : bad?.reason || bad?.phase || "Starting"}
                      {one ? (one.containers > 1 ? `, ${one.ready} of ${one.containers} ready` : "") : `, ${running} of ${g.pods.length} replicas running`}
                    </div>
                    <div className="t-nf__meta">
                      {[upFor(since), `${restarts} restart${restarts === 1 ? "" : "s"}`].filter(Boolean).join(", ")}
                    </div>
                    {versions.length > 0 && <div className="t-nf__ver t-mono">{versions.join(", ")}</div>}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </Drawer>
  );
}

const NF_TONE: Record<NfRow["state"], ConPartTone> = { ok: "ok", warn: "warn", bad: "danger" };
// a step of the last deploy: changed this time (teal), already in place (green), or stopped (red)
const stepTone = (result: string): ConPartTone =>
  /fail|error|stop/i.test(result) ? "danger" : /already|unchanged/i.test(result) ? "ok" : /applied|changed|done/i.test(result) ? "teal" : "idle";
const planTone = (status: string): ConPartTone => (status === "done" ? "ok" : status === "not-configured" ? "danger" : "idle");
const ACRONYM = /^(upf|nms|nef|ran|amf|smf|dnn)$/;
// the deploy agent's step ids that say little on their own, by a short name (the plan's titles say the rest)
const STEP_WORD: Record<string, string> = { target: "Server inventory", carry: "Subscriber carry-over", core: "Core functions" };
const stepName = (step: string) =>
  STEP_WORD[step] ??
  step
    .split("-")
    .map((w, i) => (ACRONYM.test(w) ? w.toUpperCase() : i ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
const sinceOf = (s: number): { value: number; unit: string } =>
  s < 3600 ? { value: Math.floor(s / 60), unit: "min" } : s < 172800 ? { value: Math.floor(s / 3600), unit: "h" } : { value: Math.floor(s / 86400), unit: "d" };

// the deployed core at a glance, on the page console: its network functions live, what was deployed, and how the
// last deploy went step by step. The network functions are the same reading as the core's drawer and the Overview.
// `found`: the cores TOSSI Agents find on servers where the deploy agent has none on record ("TOSSI Core (15 of 15
// workloads running) on this server"), which a deploy there replaces
// `stale`: the status read failed after one that worked, so a deploy shown running is as the deploy agent last reported it
function DeployView() {
  const only = useContext(DeployOnly);
  const [asked, setView] = useView();
  // a product's own Deploy page (TOSSI CORE › Deploy, TOSSI RAN › Deploy) shows only its part, without the product tabs
  const view = only === "main" || asked === "core" ? "main" : only === "ran" && !["ran", "isac", "dapp"].includes(asked) ? "ran" : asked;
  // ISAC is part of TOSSI RAN: its stacks are a second row under the TOSSI RAN tab (?view=isac)
  const tabs = only ? null : (
    <ViewSwitch
      primary
      value={view === "isac" || view === "dapp" ? "ran" : view}
      onChange={setView}
      options={[
        { value: "core", label: "TOSSI Core" },
        { value: "ran", label: "TOSSI RAN" },
        { value: "smo", label: "TOSSI SMO" },
        { value: "ric", label: "TOSSI NRT RIC" },
      ]}
    />
  );
  const ranTabs = (
    <>
      {tabs}
      <ViewSwitch
        value={view}
        onChange={setView}
        options={[
          { value: "ran", label: "RAN stacks" },
          { value: "isac", label: "ISAC" },
          { value: "dapp", label: "dApps" },
        ]}
      />
      <CoreRanLinks />
    </>
  );
  const { user } = useAuth();
  const isAdmin = user?.role === 1;
  // the deploy agent's questions, read once; while that read fails (the agent not answering when the page opened, or a
  // tab switch's read failing) asked again every 15 s, so the page notices by itself when the agent answers again.
  // Both reads keep their last failure while they are asked again (standing): a retry goes back to "pending", and one a
  // hung agent never answers takes its 15 s, so the console, the banner and Deploy's reason would blink to "Reading"
  const opts = standing(["deploy", "options"], useQuery<DeployOptions, Error>({ queryKey: ["deploy", "options"], queryFn: getDeployOptions, retry: false, refetchInterval: (q) => (q.state.status === "error" ? 15000 : false) }));
  const targets = standing(["deploy", "targets"], useQuery<DeployTarget[], Error>({ queryKey: ["deploy", "targets"], queryFn: getTargets, retry: false, refetchInterval: 10000 }));
  // Q127: the agent card reads the agent list every 5 s; when the agent answers there again (after a restart: ./tossi
  // install), the reads that failed meanwhile are asked again at once, so the banner and the card never disagree
  const agentList = useServices();
  const optsFailed = opts.isError, targetsFailed = targets.isError;
  const { refetch: refetchOpts } = opts, { refetch: refetchTargets } = targets;
  useEffect(() => {
    if (!agentList.dataUpdatedAt) return;
    if (optsFailed) refetchOpts();
    if (targetsFailed) refetchTargets();
  }, [agentList.dataUpdatedAt, optsFailed, targetsFailed, refetchOpts, refetchTargets]);
  const [target, setTarget] = useState("");
  // every 2 s while a deploy runs here, 5 s while one runs on another server (it holds this one until it ends), else
  // 15 s, so a deploy started from another browser shows here too
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: ["deploy", "status", target],
    // an agent restarting (./tossi install) can answer without its log lines: none, not a page that stops
    queryFn: async () => {
      // while a deploy runs: the light answer (its lines, nothing re-checked on the server) every 2 s, the plan kept from
      // the last full one. The full status checks every step and, under a running deploy, took longer than the page
      // waited: the page showed one line for 11 minutes (live 2026-12-03 three). Once it ends, the full status again
      const prev = queryClient.getQueryData<DeployStatus & { lines: string[] }>(["deploy", "status", target]);
      if (prev?.running) {
        const p = await getDeployProgress(target);
        if (p?.running) return { ...prev, ...p, lines: Array.isArray(p.lines) ? p.lines : prev.lines };
      }
      const d = await getDeployStatus(target);
      return { ...d, lines: Array.isArray(d?.lines) ? d.lines : [] };
    },
    enabled: !!target,
    retry: false,
    refetchInterval: (q) => (q.state.data?.running ? 2000 : q.state.data?.busy_on ? 5000 : 15000),
  });
  const connected = opts.isSuccess;
  const o: DeployOptions = opts.data ?? FALLBACK;
  // where TOSSI Core goes: this server unless another one is picked
  const tlist: DeployTarget[] = targets.data ?? [];
  // a window kept from an earlier visit can name a server the deploy agent no longer lists: that window has no server
  // until one is picked, never another one in its place, so what shows is what every call names
  // "host" is the deploy agent's own word for its server (a destroy or deploy asked as "host"): the server it lists
  // with host set, never "no longer one of its servers" (operator 2026-12-05: Deploy greyed out after a destroy)
  const hostName = tlist.find((t) => t.host)?.name;
  const named = target === "host" && hostName ? hostName : target;
  const gone = named && targets.data && !tlist.some((t) => t.name === named) ? named : "";
  const tgt = gone ? undefined : tlist.find((t) => t.name === named) ?? tlist.find((t) => t.host);
  const tname = tgt ? tgt.name : gone || "this server";
  const unreached = !!tgt && !tgt.host && !tgt.connected;

  const [step, setStepRaw] = useState(0);
  const [seen, setSeen] = useState<Set<number>>(() => new Set([0]));
  // the SIMs the core already has (IMSIs only, never a key), read on the Subscribers and Review steps: a deploy keeps
  // them and adds the ones chosen here
  const haveSims = useQuery({
    queryKey: ["deploy", "have-sims", tgt?.name],
    queryFn: () => apiGetAllSubscribersIds(user?.authToken ?? ""),
    enabled: !!tgt?.host && !!tgt?.deployed && (step === 2 || step === 5),
    retry: false,
  });
  const haveN = haveSims.data?.length ?? Number((tgt?.record as Record<string, unknown> | null | undefined)?.subscribers ?? 0);
  // the TACs the running core serves: the deploy writes its TAC into the core's slice (gNB inventory reads it there) and
  // its record keeps none. null: not known (nothing deployed there, or the slices not read)
  const slicesQ = useQuery<NetworkSlice[], Error>({
    queryKey: [queryKeys.networkSlices, user?.authToken ?? ""],
    queryFn: () => getNetworkSlices(user?.authToken ?? ""),
    enabled: !!user?.authToken && !!tgt?.deployed,
    retry: false,
  });
  const runSlice = String(((tgt?.record ?? {}) as { slice?: { name?: string } }).slice?.name ?? "");
  const runTacs = useMemo<number[] | null>(() => {
    if (!tgt?.deployed || !slicesQ.data) return null;
    const mine = slicesQ.data.filter((s) => (s["slice-name"] || s.name) === runSlice);
    const tacs = (mine.length ? mine : slicesQ.data).flatMap((s) => (s["site-info"]?.gNodeBs ?? []).map((g) => Number(g.tac)));
    return Array.from(new Set(tacs.filter((n) => Number.isInteger(n))));
  }, [tgt?.deployed, slicesQ.data, runSlice]);
  // the QoS the running core gives its data network (5QI, ARP, AMBR): the deploy writes it into that data network's
  // device group and its record keeps none, so it is read there, as Subscribers reads it. null: not known
  const groupsQ = useQuery<DeviceGroup[], Error>({
    queryKey: [queryKeys.deviceGroups, "all", user?.authToken ?? ""],
    queryFn: () => getDeviceGroups(user?.authToken ?? ""),
    enabled: !!user?.authToken && !!tgt?.deployed,
    retry: false,
  });
  const runDnn = String(((tgt?.record ?? {}) as { dnn?: string }).dnn ?? "");
  const runQos = useMemo<DeployQos | null>(() => {
    if (!tgt?.deployed || !groupsQ.data || !runDnn) return null;
    const mine = groupsQ.data.filter((g) => g["ip-domain-expanded"]?.dnn === runDnn);
    const q = (mine.find((g) => g["network-slice"] === runSlice) ?? mine[0])?.["ip-domain-expanded"]?.["ue-dnn-qos"];
    const per = PER_MBIT[String(q?.["bitrate-unit"] ?? "").toLowerCase()];
    if (!q?.["traffic-class"] || per === undefined) return null;
    const v = {
      five_qi: Number(q["traffic-class"].qci),
      arp: Number(q["traffic-class"].arp),
      uplink_mbps: Number(q["dnn-mbr-uplink"]) * per,
      downlink_mbps: Number(q["dnn-mbr-downlink"]) * per,
    };
    return Object.values(v).every((n) => Number.isFinite(n)) ? v : null;
  }, [tgt?.deployed, groupsQ.data, runDnn, runSlice]);
  // what else runs on each server, as TOSSI Agents found it: a deploy there changes the server under it. Only their
  // servers listing (it needs their operator token) names everything that runs there
  const agentsQ = useAgents();
  const sites = agentsQ.data?.sites ?? [];
  const setStep = (i: number) => {
    setStepRaw(i);
    setSeen((v) => new Set(v).add(i));
  };
  const [req, setReq] = useState<DeployRequest>(FALLBACK.defaults);
  const [ownPlmn, setOwnPlmn] = useState(false);
  const [first, setFirst] = useState<Sim>({ imsi: "", key: "", opc: "" });
  const [ownCount, setOwnCount] = useState(0);
  const [check, setCheck] = useState<DeployCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkErr, setCheckErr] = useState("");
  const [checkWait, setCheckWait] = useState("");     // the deploy agent restarting: the check is asked again by itself
  const checkRetries = useRef(0);
  const [consent, setConsent] = useState(false);
  const [sent, setSent] = useState("");
  const [sendErr, setSendErr] = useState("");
  const [sending, setSending] = useState(false);
  // Deploy was pressed and the review's foot asks first (a deploy that can interrupt service)
  const [confirming, setConfirming] = useState(false);
  const deployBtn = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  const progressRef = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(false);
  const [removal, setRemoval] = useState<string[] | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeMsg, setRemoveMsg] = useState("");
  const [removeErr, setRemoveErr] = useState("");
  // Destroy asks for the server's name to be typed, then Continue, then Yes: a core serving UEs never goes on one
  // stray click or a held Enter
  const [typed, setTyped] = useState("");
  const [destroyArmed, setDestroyArmed] = useState(false);

  useEffect(() => {
    if ((!target || (target === "host" && hostName)) && tgt) setTarget(tgt.name);
  }, [target, tgt, hostName]);

  const pickTarget = (name: string) => {
    setTarget(name);
    setCheck(null);
    setConsent(false);
    setSent("");
    setSendErr("");
    setRemoval(null);
    setRemoveMsg("");
    setRemoveErr("");
  };

  // the windows: what was filled in each comes back; a window with nothing kept starts from the agent's defaults
  const restored = useRef(false);
  // the parts of this window's form the operator changed ("plmn", "tac", "upf", "dnns" for the networks chosen,
  // "dnns.ue_pool" and "dnns.qos" for a network's pool or QoS): what runs on the server, when it is read only after
  // they were changed (the deploy agent not answering when the page opened), goes onto the other parts only, so a change
  // prepared meanwhile is never put back to what runs without a word (the review shows both)
  const touched = useRef<Set<string>>(new Set());
  // when the kept form was last changed here (ms): one older than the server's last deploy is out of date
  const restoredAt = useRef(0);
  const draftAt = useRef(0);
  const [wins, setWins] = useState<Wins | null>(null);
  const [wasRestored, setWasRestored] = useState(false);
  const win = wins?.list.find((w) => w.id === wins.active) ?? null;
  const show = (d: Draft | null, win = "") => {
    restored.current = !!d;
    restoredAt.current = d?.at ?? 0;
    draftAt.current = d?.at ?? 0;
    touched.current = new Set();
    setWasRestored(!!d);
    const k = win ? tabKeys(win) : {};
    setReq(d ? withTabKeys(withUpfType(d.req), k) : opts.data?.defaults ?? FALLBACK.defaults);
    setOwnPlmn(d ? d.ownPlmn : false);
    setFirst({ imsi: d ? d.firstImsi : "", key: k.first?.key ?? "", opc: k.first?.opc ?? "" });
    setOwnCount(d ? d.ownCount : 0);
    setTarget(d?.target ?? "");
    const at = d ? Math.min(Math.max(d.step, 0), STEPS.length - 1) : 0;
    setStep(at);
    setSeen(new Set(Array.from({ length: at + 1 }, (_, i) => i)));
    setCheck(null);
    setConsent(false);
    setSent("");
    setSendErr("");
    setRemoval(null);
    setRemoveMsg("");
    setRemoveErr("");
  };
  useEffect(() => {
    const w = loadWins();
    setWins(w);
    show(w.list.find((x) => x.id === w.active)?.draft ?? null, w.active);
    // once, on mount; the agent's defaults (opts.data) arrive later and have the effect below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // ... onto a form nothing was changed in yet (it holds the fallback defaults it started with): questions that arrive
  // late, the agent having not answered when the page opened, never reset what was prepared meanwhile
  useEffect(() => {
    const d = opts.data?.defaults;
    if (d && !restored.current) setReq((q) => (q === FALLBACK.defaults ? d : q));
  }, [opts.data]);
  // a new form for a server TOSSI Core already runs on starts from what is deployed there, not the defaults
  // (operator 2026-10-29: "if my core is deployed ... it should show those data"); a kept form is never overwritten.
  // Once per window and server, so a window opened with "Start a new deploy" starts from what runs there too
  const fillKey = wins && tgt ? `${wins.active}:${tgt.name}` : "";
  const prefilled = useRef("");
  useEffect(() => {
    if (!fillKey || !opts.data || !tgt?.deployed || prefilled.current === fillKey) return;
    const r = (tgt.record ?? {}) as Record<string, unknown>;
    // a kept form is the operator's, unless it was last changed before this server's last deploy: then it is out of date
    // and the form starts from what runs there (a click on Deploy never puts back an older core)
    if (restored.current) {
      if (restoredAt.current >= Number(r.deployed_at ?? 0) * 1000) {
        // ... but the user plane always starts from what runs there: a mode kept in this browser from an earlier visit
        // never switches a running UPF (live 2026-11-28: a kept CNDP planned "stop the DPDK UPF" on a plain redeploy);
        // a mode changed on this visit (touched) is the operator's choice
        prefilled.current = fillKey;
        const mode = String(r.upf_mode ?? "");
        if (mode && !touched.current.has("upf"))
          setReq((q) => (q.upf.mode === mode ? q : { ...q, upf: { type: (r.upf_type as UpfType) || (mode === "af_xdp" ? "eupf" : "bess"), mode: mode as UpfMode } }));
        return;
      }
      restored.current = false;
      setWasRestored(false);
    }
    const [, mcc, mnc] = String(r.plmn ?? "").match(/^(\d{3})[/-]?(\d{2,3})$/) ?? [];
    prefilled.current = fillKey;
    const d = opts.data.defaults;
    // ... onto the parts the operator has not changed here
    const kept = touched.current;
    // the answers it was made from: every data network with its QoS, the PLMN, the TAC and the user plane
    if (tgt.answers) {
      const live = fromAnswers(tgt.answers, d);
      const dnnsToo = !kept.has("dnns") && !kept.has("dnns.ue_pool") && !kept.has("dnns.qos");
      setReq((q) => ({
        ...q,
        ...(!kept.has("plmn") ? { plmn: live.plmn } : {}),
        ...(!kept.has("upf") ? { upf: live.upf } : {}),
        ...(!kept.has("tac") ? { tac: live.tac } : {}),
        ...(dnnsToo ? { dnns: live.dnns } : {}),
        ...(!kept.has("core_gateway") ? { core_gateway: live.core_gateway } : {}),
      }));
      tacFilled.current = fillKey; // the answers hold the TAC and every network's QoS
      qosFilled.current = fillKey;
      if (!kept.has("plmn") && (live.plmn.mcc !== d.plmn.mcc || live.plmn.mnc !== d.plmn.mnc)) setOwnPlmn(true);
      setCheck(null);
      return;
    }
    const plmnToo = !!(mcc && mnc) && !kept.has("plmn");
    const upfToo = !!r.upf_mode && !kept.has("upf");
    const dnnToo = !!r.dnn && !kept.has("dnns") && !kept.has("dnns.ue_pool");
    setReq((q) => ({
      ...q,
      ...(plmnToo ? { plmn: { mcc, mnc } } : {}),
      ...(upfToo ? { upf: { type: (r.upf_type as UpfType) || (r.upf_mode === "af_xdp" ? "eupf" : "bess"), mode: r.upf_mode as UpfMode } } : {}),
      dnns: q.dnns.map((x, i) => (i === 0 && dnnToo ? { ...x, name: String(r.dnn), ue_pool: String(r.ue_pool ?? x.ue_pool) } : x)),
    }));
    if (plmnToo && (mcc !== d.plmn.mcc || mnc !== d.plmn.mnc)) setOwnPlmn(true);
  }, [tgt, opts.data, fillKey]);
  // ... with the TAC it serves, once its slice is read (the deploy record keeps no TAC)
  const tacFilled = useRef("");
  useEffect(() => {
    if (!fillKey || restored.current || !opts.data || !tgt?.deployed || !runTacs?.length || tacFilled.current === fillKey) return;
    tacFilled.current = fillKey;
    if (touched.current.has("tac")) return;
    setReq((q) => ({ ...q, tac: runTacs[0] }));
    setCheck(null);
  }, [tgt, opts.data, runTacs, fillKey]);
  // ... and with the QoS of its data network, once its device group is read (the record keeps no QoS either), so a
  // redeploy keeps it unless it is changed here. A value the form cannot take stays as it is: the review shows both
  const qosFilled = useRef("");
  useEffect(() => {
    if (!fillKey || restored.current || !opts.data || !tgt?.deployed || !runQos || qosFilled.current === fillKey) return;
    qosFilled.current = fillKey;
    if (touched.current.has("dnns.qos")) return;
    const whole = (n: number, lo: number, hi: number) => Number.isInteger(n) && n >= lo && n <= hi;
    const fiveQis = opts.data.five_qi.map((x) => x.v);
    setReq((q) => ({
      ...q,
      dnns: q.dnns.map((x, i) =>
        i === 0 && x.name === runDnn
          ? {
              ...x,
              qos: {
                five_qi: fiveQis.includes(runQos.five_qi) ? runQos.five_qi : x.qos.five_qi,
                arp: whole(runQos.arp, 1, 15) ? runQos.arp : x.qos.arp,
                uplink_mbps: whole(runQos.uplink_mbps, 1, 999999) ? runQos.uplink_mbps : x.qos.uplink_mbps,
                downlink_mbps: whole(runQos.downlink_mbps, 1, 999999) ? runQos.downlink_mbps : x.qos.downlink_mbps,
              },
            }
          : x,
      ),
    }));
    setCheck(null);
  }, [tgt, opts.data, runQos, runDnn, fillKey]);
  // the open window keeps what is in its form
  useEffect(() => {
    if (!wins) return;
    const draft: Draft = { req, ownPlmn, firstImsi: first.imsi, ownCount, target, step, at: draftAt.current || undefined };
    const next = { ...wins, list: wins.list.map((w) => (w.id === wins.active ? { ...w, draft } : w)) };
    saveWins(next);
    setWins(next);
    // wins is left out: this effect writes it (it is read at the render the form changed in, so it is current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req, ownPlmn, first.imsi, ownCount, target, step]);
  useEffect(() => {
    if (!wins) return;
    keepTabKeys(wins.active, { first: { key: first.key, opc: first.opc }, extra: req.subscribers.extra.map((x) => ({ key: x.key, opc: x.opc })) });
    // wins.active only: the keys belong to the window open now
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first.key, first.opc, req.subscribers.extra, wins?.active]);
  const openWin = (id: string) => {
    if (!wins || id === wins.active) return;
    const next = { ...wins, active: id };
    saveWins(next);
    setWins(next);
    show(next.list.find((w) => w.id === id)?.draft ?? null, id);
  };
  // a new window, the earlier ones kept as they are
  const startOver = () => {
    if (!wins) return;
    const id = String(Math.max(0, ...wins.list.map((w) => Number(w.id) || 0)) + 1);
    const next = { list: [...wins.list, { id, draft: null, ran: false }], active: id };
    saveWins(next);
    setWins(next);
    show(null);
  };
  // the window open when the page opened is for a server the deploy agent no longer has (a draft kept in this browser):
  // a window with a server it has is opened instead, once, so the page never opens on a deploy that cannot run
  const movedOff = useRef(false);
  useEffect(() => {
    if (movedOff.current || !wins || !targets.data) return;
    movedOff.current = true;
    const has = (w: Win) => !w.draft?.target || tlist.some((t) => t.name === w.draft?.target);
    const cur = wins.list.find((w) => w.id === wins.active);
    if (!cur || has(cur)) return;
    const ok = [...wins.list].reverse().find(has);
    if (ok) openWin(ok.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wins, targets.data]);
  const closeWin = (id: string) => {
    if (!wins || wins.list.length < 2) return;
    const list = wins.list.filter((w) => w.id !== id);
    const active = id === wins.active ? list[list.length - 1].id : wins.active;
    const next = { list, active };
    saveWins(next);
    setWins(next);
    keepTabKeys(id, null);
    if (id === wins.active) show(list[list.length - 1].draft, list[list.length - 1].id);
  };

  const plmn = req.plmn.mcc + req.plmn.mnc;
  // `what`: the parts changed, as touched keeps them (the keys set, unless a call names finer ones)
  const set = (p: Partial<DeployRequest>, what: string[] = Object.keys(p)) => {
    draftAt.current = Date.now();
    what.forEach((k) => touched.current.add(k));
    setReq((r) => ({ ...r, ...p }));
    // another user-plane mode of the same type keeps the check: it already holds every mode's verdict (operator
    // 2026-12-05: "it checks again and again"); the review checks again only if what was checked has changed
    const modeOnly = what.length === 1 && what[0] === "upf" && !!p.upf && p.upf.type === req.upf.type;
    if (!modeOnly) setCheck(null);
    setConsent(false);
  };
  const subs = req.subscribers;
  const setSubs = (p: Partial<DeployRequest["subscribers"]>) => set({ subscribers: { ...subs, ...p } });
  const countOf = (id: string) => subs.sets.find((x) => x.preset === id)?.count ?? 0;
  const setCount = (id: string, n: number) => setSubs({ sets: o.presets.map((p) => ({ preset: p.id, count: p.id === id ? n : countOf(p.id) })).filter((x) => x.count > 0) });
  const own = ownCount > 0 ? { first, count: ownCount } : null;
  // the networks the core runs that the operator unticked here: removed on purpose (the deploy agent refuses a deploy
  // that leaves a running network out without naming it, so an older or stale form never cuts phones off)
  const running = ((tgt?.answers?.dnns ?? (tgt?.record as Record<string, unknown> | null | undefined)?.dnns ?? []) as { dnn?: string }[])
    .map((x) => String(x.dnn ?? ""))
    .filter(Boolean);
  const answers = { ...toAnswers(req, own, o.presets), remove_dnns: running.filter((n) => !req.dnns.some((d) => d.name === n)) };

  // every block of SIMs that will be added, in order
  const ranges = [
    ...o.presets.map((p) => ({ id: p.id, label: p.label, first: onPlmn(p.imsi, plmn), count: countOf(p.id), key: p.key, opc: p.opc, own: false })),
    { id: "own", label: "My SIMs", first: first.imsi, count: ownCount, key: first.key, opc: first.opc, own: true },
    ...subs.extra.map((x, i) => ({ id: `extra${i}`, label: `SIM ${i + 1} with its own keys`, first: x.imsi, count: 1, key: x.key, opc: x.opc, own: true })),
  ].filter((r) => r.count > 0);
  const total = ranges.reduce((n, r) => n + r.count, 0);
  // chosen blocks that take IMSIs the core already has (the deploy writes those SIMs with the key and OPc chosen here)
  const have = useMemo(() => (haveSims.data ?? []).map((x) => x.ueId.replace(/^imsi-/, "")).filter(imsiOk), [haveSims.data]);
  const retaken = ranges.flatMap((r) => {
    if (!imsiOk(r.first) || !have.length) return [];
    const a = BigInt(r.first);
    const b = a + BigInt(r.count - 1);
    const hit = have.filter((i) => BigInt(i) >= a && BigInt(i) <= b);
    return hit.length ? [{ r, hit }] : [];
  });
  const retakenNotes = retaken.map(({ r, hit }) => (
    <div key={`again-${r.id}`} className="t-banner t-banner--warn">
      <Icon.info size={18} style={{ flex: "0 0 auto" }} />
      <span>
        <b>{r.label}: </b>
        {hit.length === 1 ? `${hit[0]} is` : `${hit.length} of these IMSIs are`} already in the core. The deploy writes {hit.length === 1 ? "it" : "them"} with
        the key and OPc chosen here: a SIM programmed with other keys stops working.
      </span>
    </div>
  ));

  // quick checks while typing, per step; the deploy agent's own check is the final word
  const stepErrors = useMemo(() => {
    const net: string[] = [];
    const sims: string[] = [];
    const nets: string[] = [];
    if (!/^\d{3}$/.test(req.plmn.mcc)) net.push("The MCC must be 3 digits.");
    if (!/^\d{2,3}$/.test(req.plmn.mnc)) net.push("The MNC must be 2 or 3 digits.");
    if (!(Number.isInteger(req.tac) && req.tac >= 1 && req.tac <= 16777215)) net.push("The TAC must be a number from 1 to 16777215.");
    for (const r of ranges) {
      if (r.own) {
        const m = simError({ imsi: r.first, key: r.key, opc: r.opc }, plmn);
        if (m) sims.push(`${r.label}: ${m}`);
      }
      if (r.count > 1 && imsiOk(r.first) && !imsiPlus(r.first, r.count - 1)) sims.push(`${r.label}: the IMSIs run past 15 digits; start from a lower IMSI.`);
    }
    if (total > o.max_subscribers) sims.push(`At most ${o.max_subscribers} SIMs in one deploy (now ${total}).`);
    const spans = ranges.filter((r) => imsiOk(r.first)).map((r) => ({ r, a: BigInt(r.first), b: BigInt(r.first) + BigInt(r.count - 1) }));
    for (let i = 0; i < spans.length; i++)
      for (let j = i + 1; j < spans.length; j++)
        if (spans[i].a <= spans[j].b && spans[j].a <= spans[i].b) sims.push(`${spans[i].r.label} and ${spans[j].r.label} share IMSIs. Change a starting IMSI or a count.`);
    if (!req.dnns.length) nets.push("Choose a data network.");
    for (const d of req.dnns) {
      const pe = poolNotes(d.ue_pool).error;
      if (pe) nets.push(`${d.name}: the UE address pool ${pe}.`);
      if (!(d.qos.arp >= 1 && d.qos.arp <= 15)) nets.push(`${d.name}: the priority (ARP) must be 1 to 15.`);
      if (!(d.qos.uplink_mbps >= 1 && d.qos.downlink_mbps >= 1)) nets.push(`${d.name}: the max upload and download must be at least 1 Mbit/s.`);
    }
    const pools = req.dnns.map((d) => ({ d, p: poolOf(d.ue_pool) }));
    for (let i = 0; i < pools.length; i++)
      for (let j = i + 1; j < pools.length; j++) {
        const a = pools[i], b = pools[j];
        if (a.p && b.p && overlap(a.p, b.p)) nets.push(`${a.d.name} and ${b.d.name} share UE addresses: each data network needs a pool of its own.`);
      }
    return [net, sims, nets];
    // ranges and total are rebuilt on every render from exactly these
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req, first, ownCount, plmn, o]);
  const errors = useMemo(() => stepErrors.flat(), [stepErrors]);

  // the answers and server a check was asked for. A check takes minutes: a result that comes back after the form
  // changed is dropped and the check runs again with the form as it is now (live 2026-11-04: the check of the running
  // eUPF, started when the page opened, came back after BESS + DPDK was chosen and was shown as the BESS answer)
  const checkKey = JSON.stringify([answers, target]);
  const latestKey = useRef(checkKey);
  latestKey.current = checkKey;
  const checkedKey = useRef("");                     // the answers the check on screen was made for
  const rerunCheck = useRef<() => void>(() => {});

  const runCheck = async () => {
    setCheckErr("");
    setCheckWait("");
    if (!connected || !tgt) return;
    const asked = checkKey;
    setChecking(true);
    try {
      const res = await checkDeploy(answers, target);
      if (asked !== latestKey.current) {
        setChecking(false);
        rerunCheck.current(); // the form changed meanwhile: check what it says now
        return;
      }
      setCheck(res);
      checkedKey.current = asked;
      checkRetries.current = 0;
    } catch (e) {
      const msg = (e as Error).message;
      if (asked === latestKey.current) {
        // a deploy agent restarting (its update right after a deploy) answers 502 for a few seconds: the check is asked
        // again by itself, for up to a minute (live 2026-12-05 seven: "The deploy agent answered 502" stayed until a reload)
        if (/\b50[234]\b|did not answer|failed to fetch|networkerror/i.test(msg) && checkRetries.current < 12) {
          checkRetries.current += 1;
          setCheckWait("The deploy agent is restarting: checking again in a few seconds …");
          setTimeout(() => rerunCheck.current(), 5000);
        } else {
          setCheckErr(msg);
        }
      }
    }
    setChecking(false);
  };
  rerunCheck.current = () => void runCheck();

  // the agent checks the server when the user plane or the review is opened
  useEffect(() => {
    // the review checks once more only when the answers changed since the check shown (another mode, say)
    const due = !check || (step === 5 && checkedKey.current !== checkKey);
    if ((step === 4 || step === 5) && connected && !!tgt && due && !checking && errors.length === 0) runCheck();
    // every change to the answers or the server clears check, so runCheck reads current answers; checking is left
    // out so a check that failed is not retried in a loop
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, connected, check, errors.length, tgt?.name, checkKey]);

  const deploy = async () => {
    setSendErr("");
    setSending(true);
    try {
      const r = await startDeploy(answers, consent, target);
      if (wins) {
        const next = { ...wins, list: wins.list.map((w) => (w.id === wins.active ? { ...w, ran: true } : w)) };
        saveWins(next);
        setWins(next);
      }
      setSent(`The deploy on ${tname} has started${r.subscribers ? ` with ${r.subscribers} SIM${r.subscribers === 1 ? "" : "s"}` : ""}. Progress shows below.`);
      setFollow(true);
      status.refetch();
      targets.refetch();
    } catch (e) {
      setSendErr((e as Error).message);
    }
    setSending(false);
  };

  // Remove: first what would go (nothing changes), then the operator's yes
  const [removeOn, setRemoveOn] = useState("");
  const [nfsOf, setNfsOf] = useState("");
  const destroyId = useId();
  // the button that opened the destroy box: focus goes back to it when the box is cancelled
  const removeBtn = useRef<HTMLElement | null>(null);
  const askRemove = async (name: string = target) => {
    removeBtn.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setRemoveErr("");
    setRemoveMsg("");
    setTyped("");
    setDestroyArmed(false);
    setRemoveOn(name);
    try {
      setRemoval((await removeDeploy(name, false)).would_remove ?? []);
    } catch (e) {
      setRemoveErr((e as Error).message);
    }
  };
  const doRemove = async () => {
    setRemoving(true);
    setRemoveErr("");
    setRemoveMsg("");
    try {
      await removeDeploy(removeOn, true);          // started: the agent removes it in the background, its lines below
      setRemoval(null);
      setTarget(removeOn);                          // the progress shown is that server's
      setFollow(true);
    } catch (e) {
      setRemoveErr((e as Error).message);
    }
    setRemoving(false);
    status.refetch();
    targets.refetch();
  };
  const cancelRemove = () => {
    setRemoval(null);
    setTimeout(() => {
      if (removeBtn.current?.isConnected) removeBtn.current.focus();
    }, 0);
  };

  // What Destroy does, before anything is done: the service lost, what the deploy agent removes (its own dry run) and
  // what stays. The server's name typed in full opens the shared confirm; Esc backs out at any point.
  const removeDeployed = tlist.some((t) => t.name === removeOn && t.deployed);
  // a core TOSSI Agents find there that the deploy agent has no record of serves UEs too
  const serving = removeDeployed || !!coreFound(tlist.find((t) => t.name === removeOn), sites);
  const confirmBox = removal && (
    <div
      className="t-box t-destroy"
      role="group"
      aria-labelledby={`${destroyId}-q`}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !removing) {
          e.stopPropagation();
          cancelRemove();
        }
      }}
    >
      <b id={`${destroyId}-q`}>Destroy TOSSI Core on {removeOn}</b>
      <dl className="t-destroy__what">
        <dt>Service</dt>
        <dd>
          {serving
            ? "Every UE on this core loses service until it is deployed again."
            : "Removes what a stopped deploy left behind."}
        </dd>
        <dt>Removed</dt>
        <dd>
          {removal.length === 0 ? (
            "Nothing left to remove."
          ) : (
            <ul>
              {removal.map((w) => (
                <li key={w}>{plain(w)}</li>
              ))}
            </ul>
          )}
        </dd>
        <dt>Stays</dt>
        <dd>Kubernetes, this NMS and TOSSI Agents. Subscribers are backed up first.</dd>
      </dl>
      <Field label={`Type ${removeOn} to go on`}>
        <input
          className="t-input t-mono"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          aria-describedby={`${destroyId}-q`}
          value={typed}
          disabled={removing || destroyArmed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && typed.trim() === removeOn) setDestroyArmed(true);
          }}
        />
      </Field>
      {destroyArmed ? (
        <ConfirmBox
          question={`Destroy TOSSI Core on ${removeOn} now?`}
          detail="The NMS cannot undo this: to bring the core back, deploy it again."
          yes={`Yes, destroy it on ${removeOn}`}
          busy={removing}
          onYes={doRemove}
          onCancel={cancelRemove}
        />
      ) : (
        <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
          <button type="button" className="t-btn t-btn--danger t-btn--sm" disabled={typed.trim() !== removeOn} onClick={() => setDestroyArmed(true)}>
            Continue
          </button>
          <button type="button" className="t-btn t-btn--sm" onClick={cancelRemove}>
            Cancel
          </button>
          {typed.trim() !== removeOn && (
            <span className="t-faint" style={{ fontSize: 14.5 }}>
              Continue turns on once the name matches.
            </span>
          )}
        </div>
      )}
    </div>
  );

  const dnn = req.dnns[0];
  const dnnOn = (name: string) => req.dnns.some((d) => d.name === name);
  // tick or untick a data network; at least one stays
  const pickDnn = (name: string) => {
    if (dnnOn(name)) {
      if (req.dnns.length > 1) set({ dnns: req.dnns.filter((d) => d.name !== name) });
      return;
    }
    const t = o.dnns.find((d) => d.name === name);
    if (!t || t.tbd) return;                          // a planned (To be done) network is never picked
    set({ dnns: [...req.dnns, { name: t.name, ue_pool: t.ue_pool, qos: { ...t.qos } }] });
  };
  const setDnnOf = (name: string, p: Partial<DeployDnn>) => set({ dnns: req.dnns.map((d) => (d.name === name ? { ...d, ...p } : d)) }, Object.keys(p).map((k) => `dnns.${k}`));

  const mode = check?.upf_modes?.[req.upf.mode];
  // a step's own problems: its fields, or for the user plane a mode this server cannot run
  const problemsOf = (i: number): string[] =>
    i === 0
      ? unreached ? [`TOSSI Agents have not reached ${tname} yet.`] : []
      : i < 4 ? stepErrors[i - 1] : i === 4 && mode?.verdict === "incompatible" && !check?.upf_fallback ? [`${tname} cannot run the chosen user plane mode.`] : [];
  // a step is red only when something in it is wrong: one passed over keeps its working defaults
  const stepState = (i: number): "ok" | "bad" | "todo" => {
    if (i === step || i === STEPS.length - 1) return "todo";
    if (problemsOf(i).length) return "bad";
    if (i === 2 && total === 0) return "todo";          // no SIM chosen: nothing done there, so no tick (operator 2026-11-14)
    return seen.has(i) || i < step ? "ok" : "todo";
  };
  const stepTitle = (i: number) => (stepState(i) === "bad" ? problemsOf(i).join(" ") : undefined);
  const needsGateway = !!check?.network?.needs?.includes("core_gateway");
  // the status read failed after one that worked: a deploy shown running is as the deploy agent last reported it (it may
  // have ended or stopped since); Deploy and Destroy stay off until the agent says it ended
  const stStale = !!status.data && status.isError;
  // one deploy at a time: one running on another server holds this one until it ends
  const busyElsewhere = status.data?.busy_on && status.data.busy_on !== target ? status.data.busy_on : null;
  // the server a deploy runs on now, as the deploy agent says: its core is not destroyed under that deploy
  const deployingOn = status.data?.running ? target : status.data?.busy_on || null;
  const hostSteps = check?.host_steps ?? [];
  // a wanted step the agent cannot do yet would stop the deploy half-way: say so instead
  const missing = (check?.plan ?? []).filter((s) => s.status === "not-configured");
  // why the deploy agent's check says "not yet", in its own words (problems, the host network, the user plane)
  const blockedBy = check && !check.ok
    ? [...(check.problems ?? []), check.network && !check.network.ok ? check.network.why : "",
       check.upf?.verdict === "incompatible" && !check.upf_fallback ? check.upf.summary : ""].filter((x): x is string => !!x)
    : [];
  // no server named: the deploy agent has not listed its servers, so what runs where, and so the impact, is not known,
  // and a deploy sent now would name none (the agent would pick one itself)
  const noServer = !tgt;
  const blocked = !connected || noServer || !isAdmin || unreached || errors.length > 0 || !check || !check.ok || missing.length > 0 || (hostSteps.length > 0 && !consent) || !!status.data?.running || !!busyElsewhere;
  // why Deploy is off, on its button: the first reason that holds
  const whyOff = (
    [
      [!connected, opts.isPending ? "Reading the deploy agent's questions" : "The deploy agent is not answering this NMS"],
      [!!gone, `${gone} is no longer one of the deploy agent's servers: select a server`],
      [noServer, targets.data ? "Select a server on the Server step first" : "The deploy agent has not listed its servers: no server is named, and what runs there is not known"],
      [unreached, `TOSSI Agents have not reached ${tname} yet`],
      [!isAdmin, "Only admins can deploy"],
      [!!status.data?.running, stStale ? `The deploy agent last reported a deploy running on ${tname}, and has not answered since` : `A deploy is running on ${tname}`],
      [!!busyElsewhere, `A deploy is running on ${busyElsewhere}`],
      [errors.length > 0, "Fix what is listed above first"],
      [!check, checking ? "The deploy agent is checking this deploy" : "The deploy agent has not checked this deploy: press Check again"],
      [!!check && !check.ok, "The deploy agent's check found what is listed above"],
      [missing.length > 0, "The deploy agent cannot do every step yet"],
      [hostSteps.length > 0 && !consent, "Allow the server changes first"],
    ] as [boolean, string][]
  ).find(([off]) => off)?.[1];
  const st = status.data;
  const runningOn = tlist.filter((t) => t.deployed);
  // a destroy that ended is said for 30 s at the top of the page, when the agent reports it (not when it was asked)
  const destroyEnd = st && !st.running && st.last?.action === "destroy" ? st.last.ended_at ?? 0 : 0;
  useEffect(() => {
    if (!destroyEnd || !st?.last?.ok) return;
    const left = 30_000 - (Date.now() - destroyEnd * 1000);
    if (left <= 0) return;
    setRemoveMsg(`TOSSI Core was removed from ${target}. To redeploy it, use the steps below.`);
    targets.refetch();
    const t = setTimeout(() => setRemoveMsg(""), left);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destroyEnd]);
  // On a server where TOSSI Core runs: each setting now and after this deploy (the deploy record keeps no TAC).
  const runRec = (tgt?.deployed ? tgt.record ?? {} : {}) as Record<string, unknown>;
  // a user-plane mode in the chosen UPF's words: the eUPF's AF_XDP is Native XDP and its AF_PACKET Generic XDP
  const modeName = (m: string) => (req.upf.type === "eupf" && EUPF_MODE_LABEL[m as UpfMode]) || o.upf_modes.find((x) => x.mode === m)?.label || m.toUpperCase();
  // the mode the deploy runs: the one chosen, or the deploy agent's fallback when this server cannot run it
  const runMode = check?.upf_fallback ? check.upf_fallback.mode || "af_packet" : req.upf.mode;
  const upfNext = `${req.upf.type === "eupf" ? "eUPF" : "BESS"}, ${modeName(runMode)}`;
  const diffRows: [string, string, string][] = tgt?.deployed
    ? [
        ["PLMN", plmnText(runRec.plmn), `${req.plmn.mcc}-${req.plmn.mnc}`],
        // the TAC from the core's slice, once it is read
        ...(runTacs ? ([["TAC", runTacs.join(", ") || "none", String(req.tac)]] as [string, string, string][]) : []),
        ["Data network", `${runRec.dnn ?? "—"}, ${runRec.ue_pool ?? "—"}`, dnn ? `${dnn.name}, ${dnn.ue_pool}` : "—"],
        // the QoS from the data network's device group, once it is read
        ...(runQos ? ([["QoS", qosText(runQos), dnn ? qosText(dnn.qos) : "—"]] as [string, string, string][]) : []),
        ["User plane", upfOf(runRec) || "—", upfNext],
        ["Subscribers", sims(haveN), total ? `${sims(haveN + total)} (${total} added)` : sims(haveN)],
      ]
    : [];
  const changes = (k: string) => diffRows.some(([n, a, b]) => n === k && a !== b);
  // what the deploy does to service, said before Deploy is pressed: a running core may restart, a changed PLMN shuts
  // out the SIMs programmed for the old one, a UPF that changes mode stops all data while it does
  const impact: { key: string; tone: "ok" | "warn" | "bad"; text: ReactNode }[] = [];
  // a core TOSSI Agents find there that the deploy agent has no record of: what it runs is not compared here
  const found = coreFound(tgt, sites);
  // the other stacks there, for a redeploy: the steps that run again change the server under them too. Without TOSSI
  // Agents' servers listing what else runs there is not known (the stacks named are only those they watch), and the
  // review and the confirm say so, as for a server with no core yet
  if (!targets.data) impact.push({ key: "new", tone: "warn", text: "Deploy agent not answering: impact not known." });
  else if (gone) impact.push({ key: "new", tone: "warn", text: `${gone} is no longer a deploy server. Select one on the Server step.` });
  else if (found) impact.push({ key: "new", tone: "bad", text: `${found.text} runs on ${tname}, not deployed from here: the deploy replaces it.` });
  else if (!tgt?.deployed) impact.push({ key: "new", tone: "ok", text: `First deploy on ${tname}: no core service is interrupted.` });
  else impact.push({ key: "rerun", tone: "warn", text: "Network functions may restart: connected UEs register again." });
  // a user plane of another type or mode replaces the running one, however the agent's check words it
  if (changes("User plane"))
    impact.push({
      key: "upf",
      tone: "bad",
      text: `User plane ${upfOf(runRec) ? `${upfOf(runRec)} → ` : "→ "}${upfNext}${check?.upf_fallback ? ` (${tname} cannot run ${modeName(check.upf_fallback.wanted || req.upf.mode)})` : ""}: no UE data until the new UPF is up.`,
    });
  else if (/stop the running UPF/i.test(check?.upf_modes?.[runMode]?.summary ?? "")) impact.push({ key: "upf", tone: "bad", text: "The UPF restarts in its new mode: no UE data until it is up." });
  if (changes("PLMN")) impact.push({ key: "plmn", tone: "bad", text: `The PLMN changes from ${plmnText(runRec.plmn)} to ${req.plmn.mcc}-${req.plmn.mnc}: SIMs programmed for the old PLMN stop registering.` });
  // the AMF takes a gNB only in a TAC the core's slice has, and the deploy writes its TAC there
  const tacGone = (runTacs ?? []).filter((x) => x !== req.tac);
  if (tacGone.length)
    impact.push({ key: "tac", tone: "bad", text: `The TAC changes from ${(runTacs ?? []).join(", ")} to ${req.tac}: a gNB set up for TAC ${tacGone.join(" or ")} fails NG Setup and carries no UEs until it is set to ${req.tac}.` });
  else if (tgt?.deployed && slicesQ.isError)
    impact.push({ key: "tac", tone: "warn", text: "Current TAC not read. A TAC not configured on the gNBs prevents them from connecting." });
  // a UE asks for its data network by name: one set up for the old name has no data once the core serves another
  if (changes("Data network") && dnn && runDnn && dnn.name !== runDnn)
    impact.push({
      key: "dnn",
      tone: "bad",
      text: `The data network changes from ${runDnn} to ${dnn.name}: a UE set up to use ${runDnn} gets no data until it is set to ${dnn.name}, and the others get addresses from ${dnn.ue_pool} when they reconnect.`,
    });
  else if (changes("Data network")) impact.push({ key: "dnn", tone: "warn", text: `The data network changes: UEs get addresses from ${dnn?.ue_pool} when they reconnect.` });
  // the deploy writes its QoS over the one the core gives now
  if (changes("QoS") && runQos && dnn)
    impact.push({ key: "qos", tone: "warn", text: `The QoS changes from ${qosText(runQos)} to ${qosText(dnn.qos)}: each UE gets the new priority and bit-rate limit from its next session.` });
  else if (tgt?.deployed && groupsQ.isError && dnn)
    impact.push({ key: "qos", tone: "warn", text: `The QoS the core gives ${runDnn || dnn.name} now could not be read: this deploy sets ${qosText(dnn.qos)} in its place.` });
  if (hostSteps.length) impact.push({ key: "host", tone: "warn", text: "Server changes first (listed below)." });
  // a deploy that can interrupt service asks first (the shared confirm), saying what it does: over a running core, the
  // restart and each outage the review lists; on a server where other stacks run, or where what runs is not known, what
  // it changes under them. One effect per line (d)
  const askKnown = tgt?.deployed
    ? {
        q: `Deploy over the core that runs on ${tname} now?`,
        d: ["Network functions may restart: connected UEs register again.", ...impact.filter((x) => x.tone === "bad" && typeof x.text === "string").map((x) => x.text as string)],
      }
    : null;
  // over a core TOSSI Agents find that the deploy agent has no record of, it asks as over its own
  const ask = found ? { q: `Deploy over the ${found.name} that runs on ${tname} now?`, d: [`${found.text} runs there, not deployed from here: the deploy replaces it.`] } : askKnown;
  // the confirm closes when Deploy stops being allowed under it (the check changed, a deploy started), so its Yes never
  // acts past the button's rule, or when the operator opens another step; then focus goes back on Deploy, where it was
  const canAsk = !!ask && !blocked;
  useEffect(() => {
    if (!canAsk) setConfirming(false);
  }, [canAsk, step]);
  useEffect(() => {
    if (!confirming && wasConfirming.current) deployBtn.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);
  // a deploy that starts on the server while its Destroy box is open closes the box
  useEffect(() => {
    if (removal && !removing && deployingOn && deployingOn === removeOn) setRemoval(null);
  }, [removal, removing, deployingOn, removeOn]);
  useEffect(() => {
    if (follow && progressRef.current) {
      progressRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
      setFollow(false);
    }
  }, [follow, confirming, st?.running, st?.lines.length]);

  if (view === "ran" || view === "isac") return <RanStacks key={view} tabs={ranTabs} isac={view === "isac"} />;
  // the dApp variants of the RAN stacks: the dApps page's Deploy view (dApps > Deploy), here beside the RAN stacks
  if (view === "dapp")
    return (
      <div className="t-ran-tabs t-ai">
        {ranTabs}
        <DappDeploy />
      </div>
    );
  // the O-RAN SC SMO and Near-RT RIC are deployed by their own agents: their pages are these tabs
  if (view === "smo") return <SmoDeploy tabs={tabs} />;
  if (view === "ric") return <RicDeploy tabs={tabs} />;
  return (
    <div className="t-core-deploy">
      <PageHead
        title="Deploy"
        sub={SUB}
        actions={
          <button className="t-btn" onClick={startOver} title="Opens a new deploy; this one stays as it is">
            <Icon.plus size={16} /> Start a new deploy
          </button>
        }
      />
      <PlanBanner parts={["TOSSI CORE"]} name="TOSSI Core" />

      {tabs}
      {/* the summary every TOSSI Core page opens with (redesign 2026-12-05, tossi-nms-ui-research/CORE-DESIGN.md): what
          runs where, then the deploy agent with its switch; a core found on a server is said where the server is picked */}
      <Summary
        id="cd-head"
        title={
          targets.isError ? "The deploy agent is not answering"
            : !targets.data ? "Reading the servers…"
            : st?.running ? `${st.action === "destroy" ? "Destroying" : "Deploying"} TOSSI Core on ${tname}`
            : runningOn.length === 1 ? `TOSSI Core is running on ${runningOn[0].name}`
            : runningOn.length ? `TOSSI Core is running on ${runningOn.length} servers`
            : "No TOSSI Core deployed yet"
        }
        lines={[
          targets.isError && `${(targets.error as Error).message.replace(/\.?$/, ".")}`,
          ...runningOn.slice(0, 3).map((t) => `${t.name}${t.host ? " (this server)" : ""}: ${runsWhat(t) || "running"}.`),
          targets.data && !runningOn.length && "Choose the settings in the six steps below, then deploy to a server.",
        ]}
        source="From the TOSSI Core deploy agent."
        tallies={[
          { k: "servers", label: "Servers", n: targets.data ? tlist.length : null, means: "Reached by the deploy agent" },
          { k: "running", label: "Running TOSSI Core", n: targets.data ? runningOn.length : null, tone: runningOn.length ? "ok" : undefined, means: runningOn.length ? "See the list below" : undefined },
          { k: "sims", label: "SIMs in the core", n: tgt?.deployed ? haveN : null, href: "/core/subscribers", means: tgt?.deployed ? `On ${tname}` : "No core on this server" },
          { k: "step", label: "This deploy", n: step + 1, text: `Step ${step + 1} of ${STEPS.length}`, means: STEPS[step] },
        ]}
      />
      <div className="t-core-agent"><CoreAgentTile /></div>
      {targets.isSuccess && <CoreRanLinks />}

      <CoreDrawer t={tlist.find((t) => t.name === nfsOf) ?? null} onClose={() => setNfsOf("")} />

      {wins && wins.list.length > 1 && (
        <div className="t-wintabs" role="tablist" aria-label="Deploys">
          {wins.list.map((w, i) => {
            const on = w.id === wins.active;
            const tn = w.draft?.target || "";
            // never "ran" (read as RAN on this page, operator 2026-12-06): what the window is now, in words
            const known = tlist.find((t) => t.name === tn);
            const state = on && st?.running ? "deploying" : tn && targets.data && !known ? "server gone"
              : w.ran ? (known?.deployed ? "deployed" : "not deployed") : "new";
            return (
              <div key={w.id} className={`t-wintab${on ? " is-on" : ""}`}>
                <button type="button" role="tab" aria-selected={on} className="t-wintab__btn" onClick={() => openWin(w.id)}>
                  <span className="t-wintab__n">{i + 1}</span>
                  <span className="t-wintab__name">{tn || "New deploy"}</span>
                  <span className="t-wintab__state">{state}</span>
                </button>
                <button type="button" className="t-wintab__x" aria-label={`Close deploy ${i + 1}`} title="Close this window (nothing is removed from the server)" onClick={() => closeWin(w.id)}>
                  <Icon.x size={13} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {busyElsewhere && (
        <div className="t-banner" style={{ marginBottom: 16 }}>
          <Icon.info size={18} style={{ flex: "0 0 auto" }} />
          A deploy is running on {busyElsewhere}. This one can start when it ends.
        </div>
      )}

      {!isAdmin && (
        <div className="t-banner" style={{ marginBottom: 16 }}>
          <Icon.shield size={18} style={{ flex: "0 0 auto" }} />
          Only admins can deploy or destroy a core. The steps remain available for review.
        </div>
      )}

      {wasRestored && (
        <div className="t-banner" style={{ marginBottom: 16 }}>
          <Icon.info size={18} style={{ flex: "0 0 auto" }} />
          Previous entries restored{req.ims_stack || req.mcx ? `, with these add-ons: ${[req.ims_stack ? "IMS (Kamailio + SETU)" : "", req.mcx ? "MCX" : ""].filter(Boolean).join(", ")}` : ""}. SIM keys are not stored: enter them again.
        </div>
      )}

      {opts.isError && (
        <div className="t-banner" style={{ marginBottom: 16 }}>
          <Icon.info size={18} style={{ flex: "0 0 auto" }} />
          The deploy agent is not answering this NMS{opts.data ? " now" : ""}. The deploy can be prepared here; Deploy is enabled once the agent responds.
        </div>
      )}

      {removeMsg && (
        <div className="t-banner t-banner--ok" role="status" style={{ marginBottom: 16 }}>
          <Icon.check size={18} style={{ flex: "0 0 auto" }} />
          <b>{removeMsg}</b>
        </div>
      )}

      <div className="t-wizard">
        <ol className="t-wizard__steps">
          {STEPS.map((s, i) => (
            <li key={s}>
              <button className={`t-wizard__step${i === step ? " is-on" : ""} is-${stepState(i)}`} aria-current={i === step ? "step" : undefined} onClick={() => setStep(i)} title={stepTitle(i)}>
                <span className="t-wizard__n">{stepState(i) === "ok" ? <Icon.check size={13} width={3} /> : stepState(i) === "bad" ? "!" : i + 1}</span>
                {s}
              </button>
            </li>
          ))}
        </ol>

        <Card>
          {step === 0 && (
            <>
              <CardHead title="Server" meta="The server TOSSI Core runs on. The next steps are checked against it." />
              <div className="t-card__body" style={{ display: "grid", gap: 16 }}>
                {connected && tlist.length > 0 && (
                  <div style={{ display: "grid", gap: 10 }}>
                    <div className="t-section-title" style={{ margin: 0 }}>Server</div>
                    <div className="t-choices">
                      {tlist.map((t) => (
                        <button key={t.name} className={`t-choice${t.name === tgt?.name ? " is-on" : ""}`} disabled={!t.host && !t.connected} onClick={() => pickTarget(t.name)}>
                          <b>
                            <span className="t-mono">{t.name}</span>
                            {t.host && <span className="t-faint" style={{ fontWeight: 500 }}> (this server)</span>}
                          </b>
                          {t.address && !sameAddr(t) && <span className="t-mono">{t.address}</span>}
                          <span>
                            {!t.host && !t.connected
                              ? "Not reached yet. TOSSI Agents reach it once its SSH key is in."
                              : `${t.deployed ? deployedHere(t) : notHere(t, sites)}${!t.host && t.reachable === false ? " Not reachable now." : ""}`}
                          </span>
                        </button>
                      ))}
                    </div>
                    <div className="t-muted" style={{ fontSize: 14.5 }}>
                      To deploy on another server, add it on the{" "}
                      <Link href="/system/servers">
                        Servers
                      </Link>{" "}
                      page first.
                    </div>
                  </div>
                )}

                {!connected && <div className="t-muted" style={{ fontSize: 14.5 }}>The servers show here once the deploy agent answers.</div>}
                {gone && (
                  <div className="t-banner t-banner--warn">
                    <Icon.info size={18} style={{ flex: "0 0 auto" }} />
                    <span>
                      This deploy was for <span className="t-mono">{gone}</span>, which is no longer one of the deploy agent&apos;s servers. Select a server: nothing is
                      checked or deployed until one is selected.
                    </span>
                  </div>
                )}
                {connected && !targets.data && (
                  <div className="t-muted" style={{ fontSize: 14.5 }}>
                    {targets.isError ? `The deploy agent has not listed its servers (${(targets.error as Error).message}): they show here, and Deploy turns on, once it does.` : "Reading the servers…"}
                  </div>
                )}
              </div>
            </>
          )}

          {step === 1 && (
            <>
              <CardHead title="Network" meta={<>The network&apos;s <Term t="PLMN" /> and <Term t="TAC" /></>} />
              <div className="t-card__body" style={{ display: "grid", gap: 16 }}>
                <div className="t-choices">
                  <button className={`t-choice${!ownPlmn ? " is-on" : ""}`} onClick={() => { setOwnPlmn(false); set({ plmn: o.defaults.plmn }); }}>
                    <b>Test network, {o.defaults.plmn.mcc}-{o.defaults.plmn.mnc}</b>
                    <span>Standard test PLMN, for test SIMs in lab networks.</span>
                  </button>
                  <button className={`t-choice${ownPlmn ? " is-on" : ""}`} onClick={() => setOwnPlmn(true)}>
                    <b>My own PLMN</b>
                    <span>Use the MCC and MNC programmed on the SIMs.</span>
                  </button>
                </div>
                {ownPlmn && (
                  <div className="t-deploy-fields" style={{ gridTemplateColumns: "160px 160px", gap: 12 }}>
                    <Field label="MCC" hint="3 digits">
                      <input className="t-input t-mono" maxLength={3} value={req.plmn.mcc} onChange={(e) => set({ plmn: { ...req.plmn, mcc: e.target.value.replace(/\D/g, "") } })} />
                    </Field>
                    <Field label="MNC" hint="2 or 3 digits">
                      <input className="t-input t-mono" maxLength={3} value={req.plmn.mnc} onChange={(e) => set({ plmn: { ...req.plmn, mnc: e.target.value.replace(/\D/g, "") } })} />
                    </Field>
                  </div>
                )}
                <div className="t-deploy-fields" style={{ gridTemplateColumns: "280px 1fr", gap: 12, alignItems: "start" }}>
                  <Field label="TAC (tracking area code)" hint={runTacs?.length ? `The core serves TAC ${runTacs.join(", ")} now. Must match the gNBs.` : "Default 1. Must match the gNBs."}>
                    <input className="t-input t-mono" inputMode="numeric" value={req.tac || ""} onChange={(e) => set({ tac: Number(e.target.value.replace(/\D/g, "")) || 0 })} />
                  </Field>
                </div>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <CardHead title="Subscribers" meta={<>The <Term t="SIM">SIMs</Term> allowed on the network, each with its <Term t="IMSI" />, <Term t="Ki">key (K)</Term> and <Term t="OPc" /></>} />
              <div className="t-card__body" style={{ display: "grid", gap: 16 }}>
                {tgt?.deployed && (
                  <div className="t-box" style={{ padding: "12px 16px", display: "grid", gap: 8 }}>
                    <b>
                      Already in the core on {tname}: {haveN} SIM{haveN === 1 ? "" : "s"}
                    </b>
                    <span className="t-muted" style={{ fontSize: 14.5 }}>
                      A new deploy keeps them. The SIMs selected below are added to them.
                    </span>
                    {(haveSims.data ?? []).length > 0 && (
                      <div className="t-row" style={{ gap: 6, flexWrap: "wrap" }}>
                        {(haveSims.data ?? []).map((s) => (
                          <code key={s.ueId} className="t-tag t-mono">{s.ueId.replace(/^imsi-/, "")}</code>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                <div className="t-choices">
                  {o.presets.map((p) => (
                    <div key={p.id} className={`t-choice t-simcard${countOf(p.id) > 0 ? " is-on" : ""}`}>
                      <b>{p.label}</b>
                      <span className="t-simcard__kv">
                        <i>IMSI from</i> <code>{onPlmn(p.imsi, plmn)}</code>
                        <i>K</i> <code>{p.key}</code>
                        <i>OPc</i> <code>{p.opc}</code>
                      </span>
                      <Count value={countOf(p.id)} max={o.max_subscribers} label={p.label} onChange={(n) => setCount(p.id, n)} />
                    </div>
                  ))}
                  <div className={`t-choice t-simcard${ownCount > 0 ? " is-on" : ""}`}>
                    <b>My SIMs</b>
                    <span>Operator IMSI, key and OPc, as supplied with the SIM cards.</span>
                    <Count value={ownCount} max={o.max_subscribers} label="My SIMs" onChange={(n) => { setOwnCount(n); setCheck(null); }} />
                  </div>
                </div>

                {subs.sets.some((x) => x.count > 0 && o.presets.some((p) => p.id === x.preset)) && (
                  <div className="t-banner t-banner--warn">
                    <Icon.shield size={18} style={{ flex: "0 0 auto" }} />
                    Test SIM keys are public. Any SIM programmed with them can join, so use them only in a lab.
                  </div>
                )}
                {retakenNotes}

                {ranges
                  .filter((r) => !r.id.startsWith("extra"))
                  .map((r) => (
                    <div key={r.id} className="t-box" style={{ display: "grid", gap: 12, padding: 16 }}>
                      <div style={{ fontWeight: 600 }}>
                        {r.label}: {r.count} SIM{r.count === 1 ? "" : "s"}
                      </div>
                      {r.own && <SimFields sim={first} onChange={(s) => { draftAt.current = Date.now(); setFirst(s); setCheck(null); }} label="First SIM" plmn={plmn} />}
                      <Kv
                        rows={[
                          ["IMSIs", imsiOk(r.first) ? (r.count > 1 ? `${r.first} to ${imsiPlus(r.first, r.count - 1) || "…"}` : r.first) : "Enter the first IMSI"],
                          ...(r.own ? [] : ([["K", r.key], ["OPc", r.opc]] as [string, string][])),
                          ...(r.count > 1 ? ([["Keys", `The same key and OPc for all ${r.count} SIMs`]] as [string, string][]) : []),
                        ]}
                      />
                    </div>
                  ))}

                <div style={{ display: "grid", gap: 10 }}>
                  <div className="t-row" style={{ justifyContent: "space-between" }}>
                    <div>
                      <div style={{ fontWeight: 600 }}>SIMs with their own keys</div>
                      <div className="t-muted" style={{ fontSize: 14.5 }}>Optional, up to {o.max_custom}. Add SIMs that do not follow a block above, one by one.</div>
                    </div>
                    <button className="t-btn t-btn--sm" onClick={() => setSubs({ extra: [...subs.extra, { imsi: "", key: "", opc: "" }] })} disabled={subs.extra.length >= o.max_custom}>
                      <Icon.plus size={15} /> Add SIM
                    </button>
                  </div>
                  {subs.extra.map((x, i) => (
                    <div key={i} className="t-row" style={{ gap: 10, alignItems: "end" }}>
                      <div style={{ flex: 1 }}>
                        <SimFields sim={x} label={`SIM ${i + 1}`} plmn={plmn} onChange={(n) => setSubs({ extra: subs.extra.map((y, k) => (k === i ? n : y)) })} />
                      </div>
                      <button className="t-btn t-btn--ghost t-btn--sm" aria-label={`Remove SIM ${i + 1}`} onClick={() => setSubs({ extra: subs.extra.filter((_, k) => k !== i) })} style={{ marginBottom: 6 }}>
                        <Icon.x size={16} />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="t-simtotal">
                  {total === 0
                    ? haveN > 0
                      ? `No new SIMs chosen. The ${haveN} already in the core stay.`
                      : "No SIMs added. Deployment is possible without SIMs; add them later on the Subscribers page."
                    : `${total} SIM${total === 1 ? "" : "s"} will be added${haveN > 0 ? ` to the ${haveN} already in the core` : ""}.`}
                </div>
              </div>
            </>
          )}

          {step === 3 && dnn && (
            <>
              <CardHead title="Data networks" meta={<>Where devices connect (<Term t="DNN" />), their addresses (<Term t="UE pool" />) and speed (<Term t="AMBR" />, <Term t="5QI" />, <Term t="ARP" />)</>} />
              <div className="t-card__body" style={{ display: "grid", gap: 16 }}>
                <div className="t-choices">
                  {o.dnns.map((d) => (
                    <button key={d.name} className={`t-choice${dnnOn(d.name) ? " is-on" : ""}${d.tbd ? " is-tbd" : ""}`} disabled={d.tbd}
                      title={d.tbd ? d.why ?? "To be done: TOSSI Core does not serve this data network yet" : undefined} onClick={() => pickDnn(d.name)}>
                      <b>
                        {d.label} <span className="t-mono" style={{ fontWeight: 500 }}>({d.name})</span>
                      </b>
                      {d.tbd && <span className="t-choice__tag">Planned</span>}
                      <span>{d.tbd ? d.why ?? "To be done: not in TOSSI Core yet." : d.name === "internet" ? "UE internet access (default)" : d.name === "ims" ? "Voice over 5G (needs an IMS core). TOSSI Core MCX phones use it too." : "For dedicated devices."}</span>
                      <span style={{ fontWeight: 600, color: dnnOn(d.name) ? "var(--ink)" : "var(--text-faint)" }}>{d.tbd ? "Not available" : dnnOn(d.name) ? "Included" : "Not included"}</span>
                    </button>
                  ))}
                </div>
                <div className="t-muted" style={{ fontSize: 14.5 }}>Select one or more. Each network has its own address pool and bit rate.</div>
                {/* Q241: the add-ons the End-to-End deploy offers, here too */}
                <div style={{ display: "grid", gap: 8 }}>
                  <div style={{ fontWeight: 600 }}>Add-ons</div>
                  <div className="t-choices" role="group" aria-label="Add-ons">
                    <button type="button" aria-pressed={!!req.ims_stack} className={`t-choice${req.ims_stack ? " is-on" : ""}`}
                      onClick={() => { const on = !req.ims_stack; set({ ims_stack: on }); if (on && !dnnOn("ims")) pickDnn("ims"); }}>
                      <b>IMS (Kamailio + SETU)</b>
                      <span>TOSSI&apos;s IMS for voice and SMS, deployed on the core&apos;s server. Adds the ims data network.</span>
                      <span style={{ fontWeight: 600, color: req.ims_stack ? "var(--ink)" : "var(--text-faint)" }}>{req.ims_stack ? "Included" : "Not included"}</span>
                    </button>
                    <button type="button" aria-pressed={!!req.mcx} className={`t-choice${req.mcx ? " is-on" : ""}`} onClick={() => set({ mcx: !req.mcx })}>
                      <b>MCX</b>
                      <span>Mission-critical push-to-talk, messaging and video, deployed with the core. Phones sign in with users from the MCX page.</span>
                      <span style={{ fontWeight: 600, color: req.mcx ? "var(--ink)" : "var(--text-faint)" }}>{req.mcx ? "Included" : "Not included"}</span>
                    </button>
                  </div>
                </div>
                {/* the IMS add-on above says it: on = our IMS here, off with the ims network = another IMS (its P-CSCF) */}
                {!o.multi_dnn && req.dnns.length > 1 && (
                  <div className="t-banner t-banner--warn">
                    <Icon.info size={18} style={{ flex: "0 0 auto" }} />
                    <span>
                      The deploy agent connected to this NMS sets up one data network today, so this deploy sets up <b>{dnn.name}</b>. Add the
                      others ({req.dnns.slice(1).map((d) => d.name).join(", ")}) once the agent handles several.
                    </span>
                  </div>
                )}
                {req.dnns.map((x) => (
                  <div key={x.name} className="t-box" style={{ display: "grid", gap: 12, padding: 16 }}>
                    <div style={{ fontWeight: 600 }}>
                      Data network <span className="t-mono">{x.name}</span>
                    </div>
                    <div className="t-deploy-fields" style={{ gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                      <Field label="UE address pool" hint="Addresses given to devices, /24 or larger">
                        <input className="t-input t-mono" value={x.ue_pool} onChange={(e) => setDnnOf(x.name, { ue_pool: e.target.value.trim() })} />
                      </Field>
                      <Field label="QoS class (5QI)">
                        <select className="t-input" value={x.qos.five_qi} onChange={(e) => setDnnOf(x.name, { qos: { ...x.qos, five_qi: Number(e.target.value) } })}>
                          {o.five_qi.map((q) => (
                            <option key={q.v} value={q.v}>
                              {/* the agent's labels read "9 · default internet": shown as "9: default internet" */}
                              {q.t.replace(/^(\d+) · /, "$1: ")}
                            </option>
                          ))}
                        </select>
                      </Field>
                    </div>
                    <div className="t-deploy-fields" style={{ gridTemplateColumns: "0.8fr 1fr 1fr", gap: 12 }}>
                      <Field label="Priority (ARP)" hint="1 is highest">
                        <input className="t-input" inputMode="numeric" maxLength={2} value={x.qos.arp || ""} onChange={(e) => setDnnOf(x.name, { qos: { ...x.qos, arp: Math.min(15, Number(e.target.value.replace(/\D/g, "")) || 0) } })} />
                      </Field>
                      <Field label="Max upload (AMBR)" hint="Mbit/s per device">
                        <input className="t-input" inputMode="numeric" maxLength={6} value={x.qos.uplink_mbps || ""} onChange={(e) => setDnnOf(x.name, { qos: { ...x.qos, uplink_mbps: Number(e.target.value.replace(/\D/g, "")) || 0 } })} />
                      </Field>
                      <Field label="Max download (AMBR)" hint="Mbit/s per device">
                        <input className="t-input" inputMode="numeric" maxLength={6} value={x.qos.downlink_mbps || ""} onChange={(e) => setDnnOf(x.name, { qos: { ...x.qos, downlink_mbps: Number(e.target.value.replace(/\D/g, "")) || 0 } })} />
                      </Field>
                    </div>
                    {poolNotes(x.ue_pool).warn.map((w) => (
                      <div key={w} className="t-banner t-banner--warn">
                        <Icon.info size={18} style={{ flex: "0 0 auto" }} />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </>
          )}

          {step === 4 && (
            <>
              <CardHead title="User plane" meta={<>How the <Term t="UPF" /> forwards user traffic</>} />
              <div className="t-card__body" style={{ display: "grid", gap: 16 }}>
                <div className="t-choices">
                  {([
                    ["bess", "BESS UPF", "The TOSSI Core UPF: AF_PACKET, AF_XDP, DPDK or CNDP packet I/O."],
                    ["eupf", "eUPF", "eBPF/XDP user plane in the kernel: native XDP (an XDP-capable NIC) or generic XDP."],
                  ] as [UpfType, string, string][]).map(([t, label, what]) => (
                    <button key={t} className={`t-choice t-choice--rich${req.upf.type === t ? " is-on" : ""}`} aria-pressed={req.upf.type === t}
                      onClick={() => set({ upf: { type: t, mode: UPF_TYPE_MODES[t].includes(req.upf.mode) ? req.upf.mode : UPF_TYPE_MODES[t][0] } })}>
                      <span className="t-choice__mark" aria-hidden><Icon.check size={13} /></span>
                      <b>
                        {label}
                        {t === "bess" && <span className="t-faint" style={{ fontWeight: 500 }}> (default)</span>}
                      </b>
                      <span>{what}</span>
                    </button>
                  ))}
                </div>
                <div className="t-choices">
                  {o.upf_modes.filter((m) => (UPF_TYPE_MODES[req.upf.type] ?? []).includes(m.mode)).map((m) => {
                    const v = check?.upf_modes?.[m.mode]?.verdict;
                    return (
                      <button key={m.mode} className={`t-choice t-choice--rich${req.upf.mode === m.mode ? " is-on" : ""}`} aria-pressed={req.upf.mode === m.mode}
                        onClick={() => set({ upf: { type: req.upf.type, mode: m.mode as UpfMode } })}>
                        <span className="t-choice__mark" aria-hidden><Icon.check size={13} /></span>
                        <b>
                          {modeName(m.mode)}
                          {m.mode === "af_packet" && req.upf.type === "bess" && <span className="t-faint" style={{ fontWeight: 500 }}> (default)</span>}
                        </b>
                        {UPF_MODE_TAG[req.upf.type]?.[m.mode] && <span className="t-choice__tag">{UPF_MODE_TAG[req.upf.type][m.mode]}</span>}
                        <span>{m.needs}</span>
                        {v && <span className={`t-verdict t-verdict--${v}`}>{v === "ready" ? `Ready on ${tname}` : v === "prepare" ? "Ready after preparation" : `Not on ${tname}`}</span>}
                      </button>
                    );
                  })}
                </div>
                <div className="t-box" style={{ padding: 16, display: "grid", gap: 10 }}>
                  <div className="t-row" style={{ justifyContent: "space-between" }}>
                    <b>
                      Can {tname} run {req.upf.type === "eupf" ? "the eUPF" : "BESS"} with {modeName(req.upf.mode)}?
                    </b>
                    <button className="t-btn t-btn--sm" disabled={!connected || !tgt || checking || errors.length > 0} onClick={runCheck}>
                      <Icon.search size={15} /> {checking ? "Checking" : "Check again"}
                    </button>
                  </div>
                  {!connected && <div className="t-muted" style={{ fontSize: 14.5 }}>The deploy agent checks the server once it answers.</div>}
                  {checkErr && <div className="t-banner t-banner--down">{checkErr}</div>}
                  {checkWait && <div className="t-banner" role="status">{checkWait}</div>}
                  {mode && (
                    <div className={`t-banner ${VERDICT[mode.verdict]?.cls ?? ""}`}>
                      <span>
                        <b>{VERDICT[mode.verdict]?.word} </b>
                        {mode.summary}
                        {mode.ports?.length ? ` Ports: ${mode.ports.join(", ")}.` : ""}
                      </span>
                    </div>
                  )}
                  {check?.upf_fallback && (
                    <div className="t-banner t-banner--warn">
                      <span>
                        <b>The deploy agent will use {modeName(check.upf_fallback.mode || "af_packet")}. </b>
                        It runs on any server, on the network port {tname} already has. Fix what is named above and deploy again to get{" "}
                        {modeName(check.upf_fallback.wanted)}.
                      </span>
                    </div>
                  )}
                  {check?.network && !check.network.ok && check.network.why && <div className="t-banner t-banner--down">{check.network.why}</div>}
                  {check?.network?.warn && <div className="t-muted" style={{ fontSize: 14.5 }}>{check.network.warn}</div>}
                  {mode?.verdict === "incompatible" && req.upf.mode !== "af_packet" && (
                    <div>
                      <button className="t-btn t-btn--primary t-btn--sm" onClick={() => set({ upf: { type: req.upf.type, mode: "af_packet" } })}>
                        Use {modeName("af_packet")} instead
                      </button>
                    </div>
                  )}
                  {needsGateway && (
                    <Field label="Router on the core link (N6 next hop)" hint="The UPF takes whole network ports, so its core port sends to this router.">
                      <input className="t-input t-mono" placeholder="10.0.50.1" value={req.core_gateway} onChange={(e) => set({ core_gateway: e.target.value.trim() })} />
                    </Field>
                  )}
                </div>
              </div>
            </>
          )}

          {step === 5 && (
            <>
              <CardHead title="Review" meta="What will be deployed" />
              <div className="t-card__body" style={{ display: "grid", gap: 16 }}>
                <Kv
                  rows={[
                    ["PLMN", `${req.plmn.mcc}-${req.plmn.mnc}`],
                    ["TAC", `${req.tac}`],
                    ["Subscribers", total ? `${total} SIM${total === 1 ? "" : "s"}${haveN ? `, added to the ${haveN} in the core` : ""}` : haveN ? `None added: the ${haveN} in the core stay` : "None now; add them later"],
                    ...ranges.map((r): [string, string] => [r.label, `${r.count}: ${imsiOk(r.first) ? (r.count > 1 ? `${r.first} to ${imsiPlus(r.first, r.count - 1)}` : r.first) : "—"}`]),
                    ...req.dnns.map((x, i): [string, string] => [`Data network ${x.name}`, `${x.ue_pool}, 5QI ${x.qos.five_qi}, ARP ${x.qos.arp}, ${x.qos.downlink_mbps}/${x.qos.uplink_mbps} Mbit/s down/up${!o.multi_dnn && i > 0 ? " (not in this deploy yet)" : ""}`]),
                    ["User plane", `${req.upf.type === "eupf" ? "eUPF" : "BESS"}, ${modeName(req.upf.mode)}${check?.upf_fallback ? `; ${modeName(check.upf_fallback.mode || "af_packet")} on ${tname}` : ""}`],
                    ["Add-ons", [req.ims_stack && dnnOn("ims") ? "IMS (Kamailio + SETU)" : "", req.mcx ? "MCX" : ""].filter(Boolean).join(", ") || "None"],
                    ["Runs on", tgt ? `${tgt.name}${tgt.host ? " (this server)" : ""}${tgt.address && !sameAddr(tgt) ? ` at ${tgt.address}` : ""}` : gone ? `${gone}: no longer one of the deploy agent's servers` : targets.data ? "No server picked yet" : "Not known yet: the deploy agent has not listed its servers"],
                  ]}
                />

                {diffRows.length > 0 && (
                  <div>
                    <div className="t-section-title">Changes from what runs on {tname} now</div>
                    <div className="t-box" style={{ padding: 0, overflowX: "auto" }}>
                      <table className="t-table t-deploy-diff">
                        <thead>
                          <tr>
                            <th scope="col">Setting</th>
                            <th scope="col">Runs now</th>
                            <th scope="col">After this deploy</th>
                          </tr>
                        </thead>
                        <tbody>
                          {diffRows.map(([k, a, b]) => (
                            <tr key={k} className={a !== b ? "is-changed" : undefined}>
                              <th scope="row">{k}</th>
                              <td>{a}</td>
                              <td>
                                {b}
                                {a !== b && <span className="t-deploy-diff__tag">changes</span>}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                <div>
                  <div className="t-section-title">Impact on service</div>
                  <ul className="t-deploy-impact">
                    {impact.map((x) => (
                      <li key={x.key} className={`is-${x.tone}`}>
                        {x.tone === "ok" ? <Icon.check size={16} /> : <Icon.info size={16} />}
                        <span>{x.text}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {(dnn ? poolNotes(dnn.ue_pool).warn : []).map((w) => (
                  <div key={`pool-${w}`} className="t-banner t-banner--warn">
                    <Icon.info size={18} style={{ flex: "0 0 auto" }} />
                    <span>{w}</span>
                  </div>
                ))}

                {checking && <div className="t-muted">The deploy agent is checking this deploy…</div>}
                {checkErr && <div className="t-banner t-banner--down">{checkErr}</div>}
                  {checkWait && <div className="t-banner" role="status">{checkWait}</div>}

                {check && check.problems.length > 0 && (
                  <div className="t-banner t-banner--warn" style={{ alignItems: "flex-start" }}>
                    <Icon.info size={18} style={{ flex: "0 0 auto" }} />
                    <span>
                      <b>The deploy agent found:</b>
                      {check.problems.map((p) => (
                        <span key={p} style={{ display: "block" }}>{p}</span>
                      ))}
                    </span>
                  </div>
                )}


                {retakenNotes}

                {missing.length > 0 && (
                  <div className="t-banner t-banner--warn" style={{ alignItems: "flex-start" }}>
                    <Icon.info size={18} style={{ flex: "0 0 auto" }} />
                    <span>
                      <b>The deploy agent cannot do this deploy yet.</b> It has no install step for: {missing.map((s) => s.title).join("; ")}. Deploy turns on once the agent can do every step.
                    </span>
                  </div>
                )}

                {check && !check.ok && blockedBy.length > 0 && (
                  <div className="t-banner t-banner--warn" style={{ alignItems: "flex-start" }}>
                    <span>
                      <b>Deploy is off until this is answered. </b>
                      {blockedBy.join(" ")}
                    </span>
                  </div>
                )}

                {hostSteps.length > 0 && (
                  <div className={`t-consent${consent ? " is-on" : ""}`}>
                    <div className="t-consent__head">
                      <Icon.shield size={18} />
                      <b>The deploy agent needs to change {tname} first</b>
                    </div>
                    <ol className="t-consent__steps">
                      {hostSteps.map((h) => (
                        <li key={h}>{h}</li>
                      ))}
                    </ol>
                    <label className="t-consent__ok">
                      <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                      <span>
                        <b>Let the agent make these changes</b>
                        <span>{consent ? "The agent applies these changes when Deploy is pressed." : "Deploy is disabled until this is selected."}</span>
                      </span>
                    </label>
                  </div>
                )}

                {errors.length > 0 && (
                  <div className="t-banner t-banner--warn" style={{ alignItems: "flex-start" }}>
                    <Icon.info size={18} style={{ flex: "0 0 auto" }} />
                    <span>
                      <b>Fix these first:</b>
                      {errors.map((e) => (
                        <span key={e} style={{ display: "block" }}>{e}</span>
                      ))}
                    </span>
                  </div>
                )}
                {/* the core deploy agent, live (operator 2026-11-29: not a fixed sentence) */}
                {!connected ? (
                  <div className="t-banner t-banner--down" role="status">
                    <span><b>The core deploy agent is not running.</b> Start it on TOSSI Agents › Control, or on this server: <span className="t-mono">sudo systemctl start tossi-deploy</span></span>
                  </div>
                ) : checking ? (
                  <div className="t-banner" role="status"><b>The core deploy agent is checking this deploy…</b></div>
                ) : !check ? (
                  <div className="t-banner" role="status"><span><b>The core deploy agent is running.</b> It has not checked this deploy yet: press Check again.</span></div>
                ) : !check.ok || missing.length > 0 ? (
                  <div className="t-banner t-banner--warn" role="status"><span><b>The core deploy agent checked this deploy:</b> fix what is listed above.</span></div>
                ) : (
                  <div className="t-banner t-banner--ok" role="status"><b>The core deploy agent is ready to deploy.</b></div>
                )}
                {sendErr && <div className="t-banner t-banner--down" role="alert">{sendErr}</div>}
                {sent && <div className="t-banner t-banner--ok" role="status">{sent}</div>}
              </div>
            </>
          )}

          {confirming && ask && step === STEPS.length - 1 ? (
            // it can interrupt service: the whole foot asks first, one effect per line, and only its Yes deploys
            <div className="t-wizard__foot is-confirm">
              <ConfirmBox
                question={ask.q}
                detail={
                  <ul className="t-deployask">
                    {ask.d.map((x) => (
                      <li key={x}>{x}</li>
                    ))}
                  </ul>
                }
                // the operator chose this deploy: what it does is said, never shown as an error (red means
                // something failed — here nothing has)
                danger={false}
                yes={`Yes, deploy on ${tname}`}
                busy={sending}
                onYes={async () => {
                  await deploy();
                  setConfirming(false);
                }}
                onCancel={() => setConfirming(false)}
              />
            </div>
          ) : (
            <div className="t-wizard__foot">
              <button className="t-btn" disabled={step === 0} onClick={() => setStep(step - 1)}>
                <Icon.chevronLeft size={16} /> Back
              </button>
              {step < STEPS.length - 1 ? (
                <button className="t-btn t-btn--primary" onClick={() => setStep(step + 1)}>
                  Next <Icon.chevronRight size={16} />
                </button>
              ) : (
                <span className="t-wizard__actions">
                  {connected && (
                    <button className="t-btn" disabled={!tgt || checking || errors.length > 0} onClick={runCheck}>
                      <Icon.search size={15} /> Check again
                    </button>
                  )}
                  <button
                    ref={deployBtn}
                    className="t-btn t-btn--primary"
                    disabled={blocked || sending}
                    title={whyOff}
                    onClick={canAsk ? () => setConfirming(true) : deploy}
                  >
                    <Icon.play size={16} /> {sending ? "Starting" : "Deploy"}
                  </button>
                </span>
              )}
            </div>
          )}
        </Card>
      </div>

      {/* this window's deploy, one running on its server right now, or how the last one there stopped (not while the
          foot asks about the next one) */}
      {!confirming && st && (win?.ran || st.running || st.last?.ok === false) && (st.running || st.deployed || st.lines.length > 0 || st.last?.ok === false) && (
        <div ref={progressRef} style={{ scrollMarginTop: 16, marginTop: 16 }}>
        <Card className="t-deploycard" bar={st.last?.ok === false && !st.running ? "rose" : "sea"}>
          <CardHead
            title={
              st.running
                ? st.action === "destroy" ? `Destroying TOSSI Core on ${tname}` : "Deploying"
                : st.last?.ok === false
                  ? st.last?.action === "destroy" ? "The destroy stopped" : "The last deploy stopped"
                  : st.last?.action === "destroy" ? `TOSSI Core removed from ${tname}` : st.deployed ? `Deploy on ${tname}` : "Deploy"
            }
            meta={st.running ? (stStale ? "Last known" : "In progress") : st.last?.stopped_at ? `Stopped at ${/^[a-z0-9-]+$/.test(st.last.stopped_at) ? stepName(st.last.stopped_at) : st.last.stopped_at}` : undefined}
            actions={
              // a running deploy can be stopped (Q260: as Ctrl+C, what is done stays); a deployed core is destroyed from
              // Running; here only what a stopped run left behind
              isAdmin && st.running && !stStale && st.action !== "destroy" ? (
                <StopDeploy target={target} />
              ) : isAdmin && !st.running && !st.deployed && st.last?.ok === false && !removal ? (
                <button className="t-btn t-btn--sm" onClick={() => askRemove(target)}>
                  <Icon.x size={15} /> Remove what it left
                </button>
              ) : undefined
            }
          />
          <div className="t-card__body" style={{ display: "grid", gap: 10 }}>
            {stStale && st.running && (
              <div className="t-banner t-banner--warn" role="status">
                <Icon.info size={18} style={{ flex: "0 0 auto" }} />
                <span>
                  No answer from the deploy agent since {stampZ(status.dataUpdatedAt)} ({(status.error as Error).message.replace(/\.$/, "")}). This is its last
                  report; it updates when the agent answers.
                </span>
              </div>
            )}
            {/* after a destroy that went through, only a later deploy (its last action) deploys it again (live
                2026-11-14: "TOSSI Core removed" and "TOSSI Core is deployed" showed together) */}
            {!st.running && st.deployed && st.last?.ok !== false && !(st.last?.action === "destroy" && st.last?.ok) && (
              <div className="t-deployed">
                <div className="t-deployed__title">TOSSI Core is deployed</div>
                <div className="t-deployed__sub">
                  on {tname}
                  {st.record && typeof (st.record as Record<string, unknown>).subscribers === "number" && `, with ${sims((st.record as Record<string, unknown>).subscribers as number)}`}.{" "}
                  <button type="button" className="t-linkbtn" onClick={() => setNfsOf(target)}>
                    See its network functions
                  </button>
                </div>
              </div>
            )}
            {st.running && st.action !== "destroy" && <DeployPods target={target} />}
            {(st.lines.length > 0 || st.running) && (
              <DeployTerminal lines={st.lines.length ? st.lines : ["waiting for the deploy agent's first line"]} live={st.running && !stStale} stopped={st.last?.ok === false} stale={stStale && st.running} title={`Deploy agent on ${tname}`} />
            )}
            {!st.running && st.last?.ok === false && st.last.why && <div className="t-banner t-banner--down">{st.last.why}</div>}
            {removal && removeOn === target && !tlist.some((t) => t.name === target && t.deployed) && confirmBox}
            {removeErr && !removeDeployed && <div className="t-banner t-banner--down" role="alert">{removeErr}</div>}
          </div>
        </Card>
        </div>
      )}
      {/* what runs, with its Destroy: at the bottom, as on every other page (operator 2026-11-30) */}
      {targets.isError && !targets.data && <SeenRunning />}
      {runningOn.length > 0 && (
        <section className="t-alm-list t-core-sec" aria-labelledby="cd-running">
          <div className="t-core-sec__head">
            <h2 id="cd-running">Running</h2>
            <p>TOSSI Core deployed by this NMS.</p>
          </div>
          <div className="t-alm-scroll">
            <table className="t-alm-table">
              <thead>
                <tr>
                  <th scope="col">Server</th>
                  <th scope="col">Address</th>
                  <th scope="col">State</th>
                  <th scope="col">What runs</th>
                  <th scope="col"><span className="u-off-screen">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {runningOn.map((t) => (
                  <Fragment key={t.name}>
                    <tr>
                      <td>
                        <span className="t-mono">{t.name}</span>
                        {t.host && <span className="t-faint"> (this server)</span>}
                      </td>
                      <td className="t-mono">{t.address || <span className="t-faint">Unknown</span>}</td>
                      <td>{deployingOn === t.name ? <State tone="warn">Deploying</State> : <State tone="ok">Running</State>}</td>
                      <td>{runsWhat(t) || <span className="t-faint">Not recorded</span>}</td>
                      <td className="t-cd-acts">
                        <button type="button" className="t-btn t-btn--sm" onClick={() => setNfsOf(t.name)} title="Its network functions, live">
                          Network functions
                        </button>
                        {isAdmin && (
                          <button
                            className="t-btn t-btn--danger t-btn--sm"
                            disabled={removing || (!!removal && removeOn === t.name) || deployingOn === t.name}
                            title={deployingOn === t.name ? `A deploy is running on ${t.name}: Destroy turns on when it ends` : undefined}
                            onClick={() => askRemove(t.name)}
                          >
                            Destroy
                          </button>
                        )}
                      </td>
                    </tr>
                    {removal && removeOn === t.name && (
                      <tr className="t-cd-confirm">
                        <td colSpan={5}>{confirmBox}</td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {removeErr && removeDeployed && <div className="t-banner t-banner--down" role="alert" style={{ margin: 16 }}>{removeErr}</div>}
        </section>
      )}
    </div>
  );
}

// ?view=ran, smo or ric (the other tabs) is read with useSearchParams, which needs a Suspense boundary
// Deploy (Q104): the whole-network builder, unless a product's own page (DeployOnly) or tab (?view=) is asked for
function DeployOrBuilder() {
  const only = useContext(DeployOnly);
  const [asked] = useView();
  return !only && asked === "main" ? <NetworkBuilder /> : <DeployView />;
}

export default function DeployPage() {
  return (
    <Suspense fallback={null}>
      <DeployOrBuilder />
    </Suspense>
  );
}
