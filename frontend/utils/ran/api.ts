// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// TOSSI RAN: the RAN backend (nms/run.sh in the OCUDU-RAN tree) that starts and stops the gNB / CU / DU processes, reads
// their live KPIs over remote control, raises alarms, reads the logs, runs the rfsim UEs, probes the RAN servers, builds
// and deploys RAN stacks and hosts the layer agents. Its routes are /api/...; the NMS reaches them under /api/ran/...
// (next.config.js sends those to TOSSI_RAN_URL, or to the mock's sample RAN when that is not set).

import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { ago, clock, stamp, stampZ } from "@/components/tossi/ui";

export type Ue = {
  rnti: number;
  pci: number;
  sst?: number;
  sd?: number;
  cqi?: number;
  dl_ri?: number;
  ul_ri?: number;
  dl_mcs?: number;
  ul_mcs?: number;
  dl_brate?: number;
  ul_brate?: number;
  dl_bler: number | null;
  ul_bler: number | null;
  pusch_snr_db?: number;
  pusch_rsrp_db?: number;
  bsr?: number;
  ta_ns?: number | null;
};

export type CellCfg = {
  pci: number;
  band: number;
  bw_mhz: number;
  scs_khz: number;
  dl_arfcn: number;
  dl_mhz: number | null;
  antennas_dl: number;
  antennas_ul: number;
  plmn?: string;
  tac?: number;
  duplex: "TDD" | "FDD";
  tdd?: { pattern: string; period_slots: number; dl_symbols: number; ul_symbols: number; default: boolean };
};

/** One scheduler report of a cell: throughput, load, quality and scheduler health, as the backend summarises it. */
export type Sample = { t: number; dl: number; ul: number; ues: number } & Record<string, number | null | undefined>;

export type Cell = {
  endpoint: string;
  pci: number;
  ts: number;
  stale: boolean;
  dl_bps: number;
  ul_bps: number;
  ues: Ue[];
  metrics: Record<string, number | number[]>;
  history: Sample[];
  config?: CellCfg | null;
};

export type Proc = {
  id: string;
  binary: string;
  config: string;
  pid: number;
  state: "running" | "stopping" | "stopped" | "failed";
  exit_code: number | null;
  started: number;
  endpoint: string | null;
  link_up: boolean | null;
  console: string;
  app_log: string;
  tmux: string;
  attach: string;
  sudo: boolean;
  external?: boolean;
  peers?: { amf: string | null; rus: string[]; sdr: string | null; cells: CellCfg[] };
};

export type Server = {
  id: string;
  name: string;
  host: string;
  user: string;
  port: number;
  role: string;
  endpoints: string[];
  local?: boolean;
  probe?: {
    ok: boolean;
    error?: string;
    t: number;
    rtt_ms?: number;
    hostname?: string;
    cpus?: number | null;
    load?: string;
    mem_total_mb?: number | null;
    mem_avail_mb?: number | null;
    uptime_s?: number | null;
    kernel?: string;
    ips?: string[];
    gpus?: string[];
    ran?: string[];
  };
};

export type TelemetryRecord = {
  t: number;
  endpoint: string;
  layer: string;
  kind: "cell" | "ue" | "event" | "proc";
  rnti?: number;
  ue?: number;
  summary: string;
  data: unknown;
};

export type LogEntry = { t: string; layer: string; level: string; text: string };

export type Alarm = {
  id: number;
  kind: "alarm" | "event";
  severity: "critical" | "major" | "minor" | "info";
  source: string;
  text: string;
  raised: number;
  cleared: number | null;
  count: number;
};

export type State = {
  ts: number;
  procs: Proc[];
  links: { endpoint: string; up: boolean }[];
  cells: Cell[];
  alarms: Alarm[];
};

export type Agent = {
  name: string;
  title: string;
  layer: string;
  description: string;
  llm: { name: string; provider: string; model: string };
  grant: 0 | 1 | 2;
  status: "idle" | "running" | "error";
  error: string;
  last_run: number;
  last_triggers: string[];
  last_summary: string;
  trust: { verified?: number; no_effect?: number; rolled_back?: number };
  tokens_today: number;
  tools: { name: string; ceiling: number; group: string }[];
};

export type Pending = {
  id: string;
  action_id: string;
  principal: string;
  tool: string;
  args: Record<string, unknown>;
  object: string | null;
  mode: "recommend" | "approval";
  reason: string;
  created: number;
  rationale?: string;
  confidence?: number;
  expected_effect?: { kpi: string; direction: "up" | "down"; within_s: number; scope: Record<string, unknown> };
};

export type LedgerRec = {
  t: number;
  kind: string;
  principal?: string;
  tool?: string;
  object?: string | null;
  outcome?: string;
  reason?: string;
  action_id?: string;
  rationale?: string;
  [k: string]: unknown;
};

export type Principal = {
  id: string;
  kind: "operator" | "system" | "agent" | "mcp";
  grant: 0 | 1 | 2;
  data_class: 1 | 2 | 3 | 4;
  name?: string;
  created: number;
};

export type Episode = {
  id: string;
  agent: string;
  t: number;
  triggers: string[];
  steps: { tool: string; status: string; reason?: string; input?: Record<string, unknown>; thought?: string }[];
  turn?: number;
  now?: { doing: "thinking" | "tool"; tool?: string; input?: Record<string, unknown>; since: number };
  summary: string;
  usage: { in: number; out: number };
  parent?: string | null;
  chat?: string;
};

export type LlmConn = { name: string; provider: string; model: string; base_url: string; key_set: boolean; file: string };
export type LlmView = {
  default: string;
  connections: LlmConn[];
  agents: Record<string, { connection: string; model: string }>;
  file: string;
};

export type Stage = {
  key: string;
  label: string;
  state: "done" | "active" | "waiting" | "pending" | "failed" | "skipped";
  detail?: string;
};
export type ChatMsg = {
  id: string;
  q: string;
  t: number;
  status: "queued" | "working" | "answered" | "error";
  answer: string;
  episode: string | null;
};

export type AgentsState = {
  agents: Agent[];
  pending: Pending[];
  assurance: {
    action_id: string;
    tool: string;
    principal: string;
    kpi: string;
    direction: string;
    pre: number | null;
    last: number | null;
    deadline: number;
  }[];
  intents: { id: string; text: string; created: number }[];
  live: Episode[];
  chat: ChatMsg[];
  progress: Record<string, Stage[]>;
  next: { why: string; at?: number; seeing?: string[] };
  killed: boolean;
  llm: LlmConn;
  episodes: Episode[];
  principals: Principal[];
};

export const GRANT_LABEL = ["Observe", "Recommend", "Act"] as const;

// The RAN backend's access token (printed by nms/run.sh, also in nms/var/token). The mock needs none.
const TOKEN_KEY = "tossi-ran-token";

export function getRanToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

export function setRanToken(t: string) {
  try {
    if (t) localStorage.setItem(TOKEN_KEY, t);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private window: the token lives for this page only */
  }
}

/** The RAN backend asked for its access token (401). */
export class RanUnauthorized extends Error {}

/** Calls the RAN backend: `path` is its own route ("/api/state"), sent as /api/ran/state. */
export async function ranApi<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const token = getRanToken();
  const r = await fetch(`/api/ran${path.replace(/^\/api(?=\/)/, "")}`, {
    ...rest,
    headers: {
      ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
    cache: "no-store",
  });
  if (r.status === 401) throw new RanUnauthorized("The RAN backend needs its access token");
  // an answer cut short or not JSON (a proxy's error page, a backend under load) is an error, never an empty answer:
  // a page reading `{}` as data crashes on its first field (the Logs page did on counts.phy)
  const raw = await r.text();
  let body: unknown = {};
  if (raw.trim()) {
    try {
      body = JSON.parse(raw);
    } catch {
      if (r.ok) throw new Error(`the RAN backend's answer was cut short or not JSON (${r.status}, ${raw.length} bytes)`);
    }
  }
  if (!r.ok) {
    // FastAPI sends a string, or for a request that fails validation (422) a list of { loc, msg }
    const d = (body as { detail?: unknown }).detail;
    const text = Array.isArray(d) ? d.map((x) => (x as { msg?: string })?.msg ?? JSON.stringify(x)).join("; ") : typeof d === "string" ? d : "";
    throw new Error(text || `${r.status} ${r.statusText}`);
  }
  return body as T;
}

/** The RAN backend did not answer a poll in time: the page reads it as not answering, never as its last answer. */
export class RanTimeout extends Error {}

// How long a poll waits for its answer (twice its interval, when that is longer). A backend that hangs leaves its
// requests open, and a proxy may never close them: without a limit every page would show its last answer as now.
const POLL_WAIT_MS = 15_000;

// a poll that waited its limit is not asked again at once (the next poll asks): it has waited long enough
const retry = (n: number, e: Error) => !(e instanceof RanUnauthorized) && !(e instanceof RanTimeout) && n < 2;

async function poll<T>(path: string, ms: number): Promise<T> {
  const wait = Math.max(POLL_WAIT_MS, 2 * ms);
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), wait);
  try {
    return await ranApi<T>(path, { signal: stop.signal });
  } catch (e) {
    throw stop.signal.aborted ? new RanTimeout(`no answer in ${Math.round(wait / 1000)} s`) : e;
  } finally {
    clearTimeout(timer);
  }
}

// the last failure of each RAN query that has not answered yet, for every page that reads it
const unanswered = new Map<string, Error>();

/**
 * Polls one RAN backend GET every `ms` while mounted (null `path`: not yet). A new path (another UE, window or filter)
 * starts with no data rather than the old path's: one UE's call flow or KPIs never show under another UE's name.
 */
export function useRanPoll<T>(path: string | null, ms: number): UseQueryResult<T, Error> {
  const q = useQuery<T, Error>({
    queryKey: ["ran", path],
    queryFn: () => poll<T>(path as string, ms),
    enabled: !!path,
    refetchInterval: ms,
    retry,
  });
  if (!path || q.data !== undefined) return q;
  if (q.error) unanswered.set(path, q.error);
  // react-query puts a query that failed before it ever answered back to "pending", without its error, at each
  // refetch: the pages would read "Reading" through every retry, the token form would come back empty at every poll
  // and the alarm bar would drop the backend's "not answering" in between. Until an answer comes, its failure stands.
  if (!q.isPending || !q.errorUpdateCount) return q;
  const error = q.failureReason ?? unanswered.get(path) ?? new Error("no answer yet");
  return { ...q, status: "error", error, isError: true, isPending: false, isLoading: false, isLoadingError: true } as UseQueryResult<T, Error>;
}

/** Processes, remote-control links, cells with their UEs and history, active alarms: once a second, as the RAN UI. */
export const useRanState = () => useRanPoll<State>("/api/state", 1000);

/** Reload every RAN query now (after a command or a change). */
export function useRanRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["ran"] });
}

// The RAN backend's times are epoch seconds. They read as everywhere in the NMS (components/tossi/ui): 24-hour, in this
// browser's time zone or in UTC, as the operator chose.
/** bits per second as Mbit/s: the number alone, the unit goes beside it */
export const mbps = (bps?: number | null) => (bps == null ? "—" : (bps / 1e6).toFixed(bps >= 1e8 ? 0 : 1));
export const pct = (x?: number | null) => (x == null ? "—" : `${(x * 100).toFixed(1)} %`);
/** "12 s ago", "3 min ago", "2 h ago", "1 d ago" for an epoch second: the NMS's one wording (ago in components/tossi/ui). */
export const agoS = (t: number, now = Date.now()) => (Number.isFinite(t) ? ago(new Date(t * 1000).toISOString(), now) : "—");
/** 13:40:02 */
export const clockS = (t: number) => clock(t * 1000);
/** 1 Nov, 13:40:02: in a list whose header names the zone */
export const stampS = (t: number) => stamp(t * 1000);
/** 1 Nov 2026, 13:40:02 IST: a time on its own */
export const stampZS = (t: number) => stampZ(t * 1000);
export const hex = (n: number) => `0x${n.toString(16).padStart(4, "0")}`;
/** A PLMN as a config writes it ("00101") the way operators read it: MCC-MNC, "001-01" (a 3-digit MCC, then the MNC). */
export const plmnText = (plmn?: string | null) => (plmn && /^\d{5,6}$/.test(plmn) ? `${plmn.slice(0, 3)}-${plmn.slice(3)}` : plmn || "—");
/** An NCI in hex, as operators and logs write it: its 36 bits are nine hex digits. */
export const nciHex = (nci: number) => `0x${nci.toString(16).toUpperCase().padStart(9, "0")}`;
