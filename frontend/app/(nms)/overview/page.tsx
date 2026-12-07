// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// Overview: is the network OK, where along the service path does it break, and what waits for the operator.
// Everything here is read live from the deploy agent, the NMS backend, TOSSI Agents and the TOSSI RAN backend; nothing
// is made up. Health counts only when it is measured: a silent agent gives "Not measured", never "Healthy". The console
// leads with the service (active alarms, UEs, traffic, gNBs on N2, core functions); the NMS's own counts are below.

import Link from "next/link";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";
import { queryKeys } from "@/utils/queryKeys";
import { getNetworkSlices } from "@/utils/networkSliceOperations";
import { apiGetAllSubscribersIds } from "@/utils/subscriberOperations";
import { ALL_SITES, standing, useAgents, useSite } from "@/utils/agents/hooks";
import { agentsGet } from "@/utils/agents/live";
import type { Agent, AgentsSnapshot, ChangeRecord, Domain, Incident, KpiReading, PartUnread, Site } from "@/utils/agents/types";
import { EUPF_MODE_LABEL, getDeployStatus, getTargets, getWorkloads, type DeployStatus, type DeployTarget, type LiveNf, type UpfMode } from "@/utils/deploy";
import { gateCheck, inUseOf, isStale, lastReportAt, runSilentFor, useMlDatasets, useMlEvaluations, useMlRuns } from "@/utils/ml";
import type { NetworkSlice } from "@/components/types";
import { Card, CardHead, Empty, Kv, PageHead, Pill, Term, ago, clock, dur, stamp, stampZ, useNow, zoneOf, type Tone as PillTone } from "@/components/tossi/ui";
import { AgentChip, DOMAIN_LABEL, IncidentPill, SeverityTag, occurrencesText } from "@/components/tossi/agentsUi";
import { Icon, type IconName } from "@/components/tossi/Icon";
import { MissionControl, type McCounter } from "@/components/tossi/overview/MissionControl";
import { RunningStacks } from "@/components/tossi/overview/RunningStacks";
import { useDomainRows, type DomainRow } from "@/components/tossi/overview/CoreFramework";
import { useStacks } from "@/components/tossi/overview/StacksPanel";
import { useServers as useSmoServers } from "@/utils/smo/api";
import { useServers as useRicServers } from "@/utils/ric/api";
import { formatReading, readingLabel } from "@/app/(nms)/kpis/KpiView";
import { RanUnauthorized, useRanPoll, type Pending } from "@/utils/ran/api";
import { SEVERITIES, SEVERITY_LABEL, useAlarms } from "@/utils/alarms";
import { ConBars, Counter, buckets } from "@/components/tossi/console/Console";
import { PAGES as NAV_PAGES } from "@/components/tossi/Sidebar";
import type { UeInfo } from "@/components/tossi/ran/net/UeExplorer";
import { usePlanJob, type PlanStep } from "@/utils/plan";
import { GlassBackdrop, GlassPane } from "./glass";

// ------------------------------------------------------------------ pure rules

type T = "ok" | "warn" | "danger" | "info" | "idle" | "none";
type Json = Record<string, any>;
type R = KpiReading & { agent: Agent; fresh: boolean };
/** `href`: where the cause itself is (an incident, a server); without one, a link goes to the element's page */
type Cause = { text: string; tone: "danger" | "warn"; detail?: string; pod?: boolean; href?: string };

const CP = ["tossicore-cp-agent"];
const UP = ["tossicore-upf-agent"];
// ponytail: the CU's and the DU's readings come from the CU and DU agents; when the RAN layers agent takes over from them
// (phase 5) these read its readings, split by name (it reports both halves', so listing it under both doubles them)
const CU = ["cu-agent"];
const DU = ["du-agent"];

// readings by element, by the exact names live.ts humanize() produces
const UU_DU = ["UL BLER", "DL HARQ success", "UL HARQ success"];
const UU_CU = ["RRC setup success rate"];
const N2_CU = "AMF connected";
const N2_CP = "Connected GNB count";
const N4_STABLE = "N4 association stable";
const N4_PFCP = "PFCP failure rate";
const CP_HOST = ["AMF serving", "NRF profiles ok", "Dead peers cleared", "SMF instance one"];
const UP_HOST = ["UPF stable", "UPF routes ok", "UPF config applied", "UE sessions ok", "UPF subnet route ok", "UPF l2 adjacency ok", "UPF l2 neighbors ok"];
const N6_HOST = ["UE pool route ok", "UE pool nat ok", "IP forward ok"];
const AVAIL: Record<string, string> = {
  "Cells on air": "No cell on air",
  [N2_CU]: "The CU has no NG link to the AMF",
  [N2_CP]: "No gNB connected to the AMF",
  "AMF serving": "AMF is not serving",
  [N4_STABLE]: "N4 association unstable",
  "UPF stable": "UPF keeps restarting",
  "UE pool route ok": "No route to the UE pool",
  "UE pool nat ok": "No NAT for the UE pool",
  "IP forward ok": "IP forwarding is off",
};
// what a failing non-availability check means, in operator words; the agents' detail stays in the title
const CHECK_LABEL: Record<string, string> = {
  "SMF instance one": "SMF not running as instance 1",
  "NRF profiles ok": "NRF profiles point at a dead NF",
  "Dead peers cleared": "NFs calling a dead address",
  "UPF routes ok": "UPF routes missing",
  "UPF config applied": "UPF config not applied",
  "UE sessions ok": "UE sessions not healthy in the UPF",
  "UPF subnet route ok": "Host has no route to the UPF subnets",
  "UPF l2 adjacency ok": "UPF has no L2 path to the host",
  "UPF l2 neighbors ok": "Wrong host neighbour entries for the UPF",
  [N4_PFCP]: "PFCP failures on N4",
  "UL BLER": "UL BLER too high",
  "DL HARQ success": "DL HARQ success too low",
  "UL HARQ success": "UL HARQ success too low",
  "RRC setup success rate": "RRC setup success too low",
  "Registration success rate": "Registration success too low",
  "PDU session success rate": "PDU session success too low",
};
const checkLabel = (name: string) => CHECK_LABEL[name] ?? `${readingLabel(name)} failing`;

// what the operator builds and grows the network with, always at hand (operator 2026-11-13: options stay available even
// when something runs, another stack may be added; no numbering, no ticks; the whole row opens its page)
// Build your network: what the operator deploys first (TOSSI Core, TOSSI RAN), then the setup the agents need
const PRODUCTS = [
  { key: "core", name: "TOSSI Core", tag: "TOSSI Core Stack", href: "/core/deploy" },
  { key: "ran", name: "TOSSI RAN", tag: "TOSSI RAN Stacks", href: "/ran/deploy" },
  { key: "smo", name: "TOSSI SMO", tag: "Service management and orchestration", href: "/smo/deploy" },
  { key: "ric", name: "TOSSI NRT RIC", tag: "Near-RT RIC and xApps", href: "/ric/deploy" },
];

const norm = (a?: string) => (a && /^\d+-\d+-\d+-\d+$/.test(a) ? a.replace(/-/g, ".") : a ?? "");
const where = (target: string) => norm(target.split(" / ")[0]);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
const upperFirst = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const latest = (xs: (string | undefined)[]) => xs.filter((x): x is string => !!x).sort().slice(-1)[0];
// times in the NMS's one 24-hour form, in the zone the operator chose (ui's clock and stamp: "18:05", "1 Nov, 18:05:12")
const hhmm = (t: string | number) => clock(t).slice(0, 5);
const dayMonth = (t: string | number) => stamp(t).split(",")[0];
const sameDay = (t: string | number, now: number) => dayMonth(t) === dayMonth(now);
/** a PLMN as MCC-MNC, "001-01", whether it comes as "001/01" or "00101" */
const plmnText = (p: string) => p.replace(/^(\d{3})[/-]?(\d{2,3})$/, "$1-$2");
/** ago(), but "just now" under 10 s */
const agoNow = (iso: string, now: number) => (now - Date.parse(iso) < 10_000 ? "just now" : ago(iso, now));

// Incident titles as shown. The agents put a raw "(since <ISO>)" in some titles; the row already says how long it has
// been open, so it is dropped from the visible text (the full title stays in `title`). Some titles are a check id the
// agents humanized ("Du harq 1", "Sbi ausf"); those get their acronyms back. Nothing is reworded beyond that.
const ACRONYM = /\b(du|cu|harq|sbi|ausf|amf|smf|upf|eupf|nrf|udm|udr|pcf|nssf|kpi|ul|dl|bler|pfcp|pdu|ue|rrc|gnb|nat|n2|n3|n4|n6|xdp|ip)\b/gi;
const SINCE_ISO = /\s*\(since \d{4}-\d\d-\d\dT[^)]*\)/;
const isIdTitle = (t: string) => /^[A-Z][a-z]*( [a-z0-9]+)+$/.test(t);
const showTitle = (t: string) => {
  const s = t.replace(SINCE_ISO, "");
  return isIdTitle(s) ? s.replace(ACRONYM, (w) => (w.toLowerCase() === "eupf" ? "eUPF" : w.toUpperCase())) : s;
};

// The gist of a status sentence for a small box: a leading "Section: " label is dropped, then the sentence ends at its
// first detail (": ", " (", " since ", " · ", " — ", "; "), so it reads in whole words with no "…". The full sentence
// stays in the element's title (hover).
const DETAIL = /: | \(| since | · | — |; /;
const brief = (t: string) => {
  const s = t.trim().replace(/^[A-Z][A-Za-z ]{1,18}: /, "");
  const at = s.search(DETAIL);
  return at >= 12 ? s.slice(0, at) : s;
};

// same rule as deploy/page.tsx
const nfState = (n: LiveNf): "ok" | "warn" | "bad" => (n.reason || n.phase === "Failed" ? "bad" : n.phase === "Running" && n.ready === n.containers ? "ok" : "warn");
type NfRow = { nf: string; label: string; pods: LiveNf[]; state: "ok" | "warn" | "bad" };
const nfLabel = (nf: string) => (nf === "mongodb" ? "MongoDB" : nf === "eupf" ? "eUPF" : nf.toUpperCase());
const isUserPlane = (nf: string) => /^(upf|eupf|bess)/.test(nf);
const CRITICAL = ["amf", "smf", "ausf", "udm", "udr", "pcf", "nssf", "nrf", "mongodb"];
// the 5G core's network-function types (3GPP TS 23.501 section 6.2, the LMF of TS 23.273, the SenF of TS 23.137); any other workload of the core's
// namespace (its database, message bus, helpers) supports the NFs and is not counted as one
const NF_TYPES = new Set(["amf", "smf", "upf", "nrf", "ausf", "udm", "udr", "pcf", "nssf", "nef", "nwdaf", "lmf", "senf", "chf", "bsf", "scp", "sepp", "smsf", "n3iwf", "nssaaf", "udsf", "gmlc", "tngf", "twif", "nsacf", "easdf", "mbsmf", "mbsf", "dccf", "adrf", "mfaf", "eir"]);
const isNf = (r: NfRow) => NF_TYPES.has(r.nf.toLowerCase().replace(/-\d+$/, ""));

function nfRows(nfs: LiveNf[]): NfRow[] {
  const by: Record<string, LiveNf[]> = {};
  const order: string[] = [];
  for (const n of nfs) {
    if (!by[n.nf]) {
      by[n.nf] = [];
      order.push(n.nf);
    }
    by[n.nf].push(n);
  }
  return order.map((nf) => {
    const st = by[nf].map(nfState);
    return { nf, label: nfLabel(nf), pods: by[nf], state: st.includes("bad") ? "bad" : st.includes("warn") ? "warn" : "ok" };
  });
}

// same rule as servers/page.tsx healthOf
type Health = "ok" | "warn" | "down" | "pending" | "available";
const healthOf = (s: Site): Health =>
  s.state === "offline" ? "down" : s.state === "available" ? "available" : s.state === "not-connected" ? "pending" : (s.causes ?? []).length ? "warn" : "ok";

/** a reading's value as shown; the page never re-judges it (healthy is the agents' own verdict) */
type Num = { text: string; cls: string; title: string; mono?: boolean };
function fmt(r: R | undefined, now: number): Num {
  if (!r) return { text: "—", cls: "is-none", title: "Not measured" };
  const stale = r.fresh ? "" : " is-stale";
  const asOf = r.agent.lastSeen ? `As of ${ago(r.agent.lastSeen, now)}` : "Not reporting";
  // an idle rate (no attempts) has no value: it shows as "—", and says why in the title
  if (r.value === null) return { text: "—", cls: `is-none${stale}`, title: r.fresh ? (/^idle\b/i.test(r.detail) ? `Idle: ${r.detail.replace(/^idle\s*[—-]?\s*/i, "")}` : r.detail || "No reading") : asOf };
  // the KPI pages' reading of the value, so a number reads the same everywhere; a share carries " %", and the label
  // beside a bitrate says Mbit/s
  const f = formatReading(r);
  const text = f.unit === "%" ? `${f.text} %` : f.text;
  return { text, cls: stale.trim(), title: r.fresh ? r.detail : asOf };
}
const zeroOrNull = (r?: R) => !r || r.value === null || r.value === 0;

/** failing readings as causes: an availability reading is danger, any other failing one is warn */
function judge(list: R[]): Cause[] {
  const danger: Cause[] = [];
  for (const r of list)
    if (r.healthy === false && AVAIL[r.name] && !danger.some((c) => c.text === AVAIL[r.name])) danger.push({ text: AVAIL[r.name], tone: "danger", detail: r.detail });
  const perf = list.filter((r) => r.healthy === false && !AVAIL[r.name]);
  const names = Array.from(new Set(perf.map((r) => r.name)));
  const warn: Cause[] =
    names.length === 0
      ? []
      : names.length === 1
        ? [{ text: checkLabel(names[0]), tone: "warn", detail: `${readingLabel(names[0])}: ${perf[0].detail}` }]
        : [{ text: `${names.length} checks failing`, tone: "warn", detail: names.map((n) => checkLabel(n)).join(", ") }];
  return [...danger, ...warn];
}

/** one incident opens that incident; several open the incidents list */
const incHref = (list: Incident[]) => (list.length === 1 ? `/agents/incidents?id=${encodeURIComponent(list[0].id)}` : "/agents/incidents");

/** open incidents as causes, by what they ask of the operator; each links to the incidents it names */
function incCauses(list: Incident[]): Cause[] {
  // a fix that did not work leaves the element as bad as the incident's severity, as Alarms rates it: only a critical
  // one takes it down
  const failed: Cause[] = list
    .filter((i) => i.status === "failed")
    .map((i) => ({ text: `Not fixed: ${showTitle(i.title)}`, tone: i.severity === "critical" ? "danger" : "warn", href: incHref([i]) }));
  const stuck = list.filter((i) => i.status === "needs-you");
  const fixing = list.filter((i) => i.status === "fixing" && !i.parked);
  return [
    ...failed,
    ...(stuck.length
      ? [{ text: `${plural(stuck.length, "incident")} the agents could not fix`, tone: "warn" as const, detail: stuck.map((i) => showTitle(i.title)).join("\n"), href: incHref(stuck) }]
      : []),
    ...(fixing.length ? [{ text: `${plural(fixing.length, "incident")} being fixed`, tone: "warn" as const, href: incHref(fixing) }] : []),
  ];
}

type El = {
  key: string;
  name: string;
  href: string;
  tone: T;
  word: string;
  short: string;
  causes: Cause[];
  why: string;
  note?: string;
  stale: boolean;
  lastKnown?: string;
  readings: R[];
  /** measured in part: what is not measured, as its section names it ("RAN in part") */
  part?: string;
};

function settle(o: {
  key: string;
  name: string;
  href: string;
  causes: Cause[];
  info?: boolean;
  idle?: { word: string; note?: string } | null;
  verdict: boolean;
  okWord: string;
  readings: R[];
  stale: boolean;
  /** some of the agents that measure it report and some are silent: OK where measured at best, never healthy, and what
   *  the silent ones last said is last known */
  partial?: boolean;
}): El {
  const lastKnown = o.stale || o.partial ? judge(o.readings.filter((r) => !r.fresh))[0]?.text : undefined;
  // a failure a silent agent last reported stays raised on Alarms (no clear has come): while the element's other agents
  // report, it is degraded at that last report, never "OK where measured" in green beside the alarm
  const held: Cause[] = o.partial && lastKnown ? [{ text: `Last known: ${lowerFirst(lastKnown)}`, tone: "warn", detail: "Its agent stopped reporting, so no clear has come: Alarms keeps the alarm raised" }] : [];
  const causes = [...o.causes.filter((c) => c.tone === "danger"), ...o.causes.filter((c) => c.tone === "warn"), ...held];
  let tone: T, word: string, short: string;
  if (causes[0]?.tone === "danger") [tone, word, short] = ["danger", "Down", "Down"];
  else if (causes.length) [tone, word, short] = ["warn", "Degraded", "Degraded"];
  else if (o.info) [tone, word, short] = ["info", "Deploying", "Deploying"];
  // the compact path node has room for about 10 characters: a silent agent reads "Silent"
  else if (o.idle) [tone, word, short] = ["idle", o.idle.word, o.stale ? "Silent" : o.idle.word.length > 14 ? "Not measured" : o.idle.word];
  else if (!o.verdict) [tone, word, short] = ["none", "No verdict yet", "No verdict"];
  else if (o.partial) [tone, word, short] = ["ok", PARTIAL, "Part measured"];
  else [tone, word, short] = ["ok", o.okWord, o.okWord];
  const href = causes[0]?.pod ? deployFor(o.href) : o.href;
  const part = o.partial ? `${o.name} in part` : undefined;
  const note = o.idle?.note;
  return { key: o.key, name: o.name, href, tone, word, short, causes, why: causes[0]?.text ?? word, note, stale: o.stale, lastKnown, readings: o.readings, part };
}

type Link_ = { key: string; label: string; between: string; tone: T; causes: Cause[]; readings: R[] };
function linkOf(key: string, label: string, between: string, readings: R[], anyFresh: boolean, extra?: { danger?: string; ok?: boolean }): Link_ {
  const freshR = readings.filter((r) => r.fresh);
  const causes = [...(extra?.danger ? [{ text: extra.danger, tone: "danger" as const }] : []), ...judge(freshR)];
  const tone: T = causes.some((c) => c.tone === "danger")
    ? "danger"
    : causes.length
      ? "warn"
      : freshR.some((r) => r.healthy === true) || extra?.ok
        ? "ok"
        : !anyFresh
          ? "idle"
          : "none";
  return { key, label, between, tone, causes: [...causes.filter((c) => c.tone === "danger"), ...causes.filter((c) => c.tone === "warn")], readings };
}

type Fact = { node: ReactNode; text: string };
type Sec = {
  key: string;
  name: string;
  icon: IconName;
  href: string;
  page: string;
  tone: T;
  word: string;
  loading?: boolean;
  cause?: { text: string; short: string; href: string; title?: string };
  facts: Fact[];
  attention?: { n: number; text: string };
  lastKnown?: string;
  title?: string;
  /** the facts are from an earlier answer: shown faint */
  stale?: boolean;
};
const fact = (text: string, node?: ReactNode): Fact => ({ text, node: node ?? text });
// a link's page by its name in the menu ("Open Evaluations"), whatever its query
const pageOf = (href: string) => NAV_PAGES.find((p) => p.href === href.split(/[?#]/)[0])?.label ?? "the page";

// a product's own Deploy page, from the page its element opens (operator 2026-12-06: the SMO and NRT RIC cards opened the
// all-in-one Deploy page with its product switch, not their own)
const deployFor = (href?: string) =>
  /^\/(ran|isac|dapps?)\b/.test(href ?? "") ? "/ran/deploy" : /^\/smo\b/.test(href ?? "") ? "/smo/deploy"
    : /^\/(ric|apps)\b/.test(href ?? "") ? "/ric/deploy" : "/core/deploy";

/** a section whose measured parts are OK while another part is not measured: never "healthy", on its tile or in the verdict */
const PARTIAL = "OK where measured";
function rollup(els: El[]): Pick<Sec, "tone" | "word" | "cause" | "lastKnown"> & { href?: string } {
  const xs = els.filter((e) => e.tone !== "none");
  const lastKnown = els.find((e) => e.lastKnown)?.lastKnown;
  if (!xs.length) return { tone: "idle", word: "Not measured", lastKnown };
  const worst = xs.find((e) => e.tone === "danger") ?? xs.find((e) => e.tone === "warn");
  if (worst) {
    const c = worst.causes[0];
    // the link goes where the cause is (the incident it names), else to the element's page
    return { tone: worst.tone, word: worst.tone === "danger" ? "Down" : "Degraded", cause: { text: `${worst.name}: ${c.text}`, short: c.text, href: c.href ?? worst.href, title: c.detail }, lastKnown };
  }
  if (xs.some((e) => e.tone === "info")) {
    const e = xs.find((x) => x.tone === "info")!;
    return { tone: "info", word: "Deploying", cause: { text: `${e.name}: deploying`, short: "deploying", href: deployFor(e.href) } };
  }
  const idle = xs.filter((e) => e.tone === "idle");
  if (idle.length === xs.length) {
    const why = idle[0].note ?? idle[0].word;
    return { tone: "idle", word: "Not measured", cause: { text: why, short: why, href: idle[0].href }, lastKnown };
  }
  // healthy only when every part is measured: with a part not measured, or measured by only some of its agents (one is
  // silent), the parts that are measured are OK, no more, and what the silent agents last said is the last known
  const part = xs.filter((e) => e.tone === "ok" && e.word === PARTIAL);
  const unmeasured = [...idle.map((e) => e.name), ...part.map((e) => e.part ?? `${e.name} in part`)];
  return {
    tone: "ok",
    word: unmeasured.length ? PARTIAL : "Healthy",
    cause: unmeasured.length ? { text: `Not measured: ${unmeasured.join(", ")}`, short: "", href: (idle[0] ?? part[0]).href } : undefined,
    lastKnown,
  };
}

const TONE_ICON: Record<T, (p: { size?: number; width?: number; className?: string }) => JSX.Element> = {
  ok: Icon.check,
  warn: Icon.info,
  danger: Icon.x,
  info: Icon.bolt,
  idle: Icon.clock,
  none: Icon.clock,
};

// ------------------------------------------------------------------ the page

export default function OverviewPage() {
  const { user } = useAuth();
  const token = user?.authToken ?? "";
  const isAdmin = user?.role === 1;
  const { site, setSite } = useSite();
  const now = useNow(5000);
  // layout B is the Overview (operator 2026-12-04); ?v=a, ?v=c and ?v=old (the earlier page) stay for comparison
  const [layout, setLayout] = useState("b");
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setLayout(q.get("v") ?? "b");
  }, []);
  const since = (iso?: string) => (iso ? ago(iso, now).replace(/ ago$/, "") : "");

  // ---- queries (every key is shared with another page, so caches are reused)
  const aq = useAgents();
  // a deploy-agent read that never answered keeps its last failure while it is asked again (standing: react-query puts it
  // back to "pending" at each retry), so a hung deploy agent reads "not answering" throughout, never "reading" in between
  const targetsQ = standing(["deploy", "targets"], useQuery({ queryKey: ["deploy", "targets"], queryFn: getTargets, retry: false, refetchInterval: 30000 }));
  const targets = targetsQ.data ?? [];
  const cores = targets.filter((t) => t.deployed).sort((a, b) => Number(b.host) - Number(a.host)); // TopBar rule
  const core: DeployTarget | undefined = cores[0];
  const statusTarget = core?.name ?? targets.find((t) => t.host)?.name;
  const statusQ = standing(
    ["deploy", "status", statusTarget],
    useQuery<DeployStatus>({
      queryKey: ["deploy", "status", statusTarget],
      queryFn: () => getDeployStatus(statusTarget as string),
      enabled: !!statusTarget,
      retry: false,
      refetchInterval: (q) => (q.state.data?.running ? 2000 : 30000),
    }),
  );
  const workQ = standing(
    ["deploy", "workloads", core?.name],
    useQuery({ queryKey: ["deploy", "workloads", core?.name], queryFn: () => getWorkloads(core!.name), enabled: !!core, retry: false, refetchInterval: 15000 }),
  );
  const ranUes = useRanPoll<{ ues: UeInfo[] }>("/api/ues", 10_000);
  // the TOSSI RAN agents' decisions waiting for an operator to approve or decline (the sidebar's Agents badge; Agents, RAN
  // agents tab acts on them). After a failed read the last answer stays: no answer has decided them, so they still count,
  // said as last known on their row.
  const ranAgentsQ = useRanPoll<{ pending?: Pending[] }>("/api/agents", 5000);
  const ranPending = ranAgentsQ.data?.pending ?? [];
  // every source's alarms, as the top bar and the Alarms page count them
  const alarms = useAlarms();
  const stacksSum = useStacks();
  const domainRows = useDomainRows();
  const slicesQ = useQuery<NetworkSlice[]>({ queryKey: [queryKeys.networkSlices, token], queryFn: () => getNetworkSlices(token), enabled: !!token });
  const simsQ = useQuery({ queryKey: [queryKeys.subscribers, "ids", token], queryFn: () => apiGetAllSubscribersIds(token), enabled: !!token, retry: false, refetchInterval: 60000 });
  const modelQ = useQuery<Json>({ queryKey: ["agents", "models"], queryFn: () => agentsGet("models"), retry: false, refetchInterval: 30000 });
  const runsQ = useMlRuns();
  const evalsQ = useMlEvaluations();
  const dsQ = useMlDatasets();

  // ---- the agents snapshot
  const A: AgentsSnapshot | undefined = aq.data;
  const live = aq.status === "success"; // after a failed refetch, every agent counts as stale
  // nothing read from TOSSI Agents yet: "not connected" only when the NMS has no link to them (its backend answers 503,
  // AgentsOffline's rule); any other failure is an outage that began before this page opened: "not answering", down, as
  // when they stop answering with the page open, never a setup step
  const offline = !A && aq.isError;
  const notConnected = offline && /: 503$/.test(aq.error instanceof Error ? aq.error.message : "");
  const agentsDown = offline && !notConnected;
  const agentsPending = aq.isPending;
  const updatedIso = aq.dataUpdatedAt ? new Date(aq.dataUpdatedAt).toISOString() : undefined;
  const fresh = (a: Agent) => live && a.state !== "unreachable";
  const ag = A?.agents ?? [];
  const of = (ids: string[]) => ag.filter((a) => ids.includes(a.id));
  const rs = (agents: Agent[]): R[] => agents.flatMap((a) => (a.checks ?? []).map((r) => ({ ...r, agent: a, fresh: fresh(a) })));
  const pick = (list: R[], name: string) => list.find((r) => r.name === name && r.fresh) ?? list.find((r) => r.name === name);

  // Retry asks TOSSI Agents again for everything read from them (the snapshot, ML runs, datasets, evaluations, model).
  // The agent hooks stop polling after an error, so when the snapshot comes back on its own, the ones still in error
  // are asked once more; otherwise the ML tile would stay "Not connected" until a reload.
  const qc = useQueryClient();
  const retryAgents = () => void qc.refetchQueries({ queryKey: ["agents"], type: "active" });
  const prevStatus = useRef(aq.status);
  useEffect(() => {
    if (prevStatus.current === "error" && aq.status === "success") for (const q of [runsQ, evalsQ, dsQ, modelQ]) if (q.isError) void q.refetch();
    prevStatus.current = aq.status;
  }, [aq.status, runsQ, evalsQ, dsQ, modelQ]);

  // Dev only: the path reads checks by the exact names live.ts humanize() gives them. If a fresh agent stops sending
  // one (renamed key), the element would quietly read "Not measured"; say so in the console.
  const missingNames = (() => {
    if (process.env.NODE_ENV === "production" || !live) return "";
    const want: [string[], string[]][] = [
      [CP, [N2_CP, N4_STABLE, N4_PFCP, "Registration success rate"]],
      [UP, ["Active PFCP sessions", "UPF throughput bps"]],
      [DU, [...UU_DU, "Cells on air", "UES connected", "DL throughput mbps"]],
      [CU, [...UU_CU, N2_CU]],
      [["infra-agent"], [...CP_HOST, ...UP_HOST, ...N6_HOST]],
    ];
    const miss: string[] = [];
    for (const [ids, names] of want)
      for (const a of of(ids).filter((x) => x.state !== "unreachable" && (x.checks ?? []).length))
        for (const n of names) if (!(a.checks ?? []).some((r) => r.name === n)) miss.push(`${a.id}: ${n}`);
    return miss.join(", ");
  })();
  useEffect(() => {
    if (missingNames) console.warn(`Overview: readings not found by name, so shown as not measured: ${missingNames}`);
  }, [missingNames]);

  // ---- site filter (lists only; health and attention stay network-wide)
  const selected = site !== ALL_SITES;
  const siteObj = selected ? A?.sites.find((s) => s.id === site) : undefined;
  const siteAddrs = [site, norm(siteObj?.address), norm(siteObj?.key)].filter(Boolean);
  const here = (target: string) => !selected || siteAddrs.includes(where(target));

  // ---- deploy and configuration
  const rec = (core?.record ?? statusQ.data?.record ?? null) as Json | null;
  const slices = slicesQ.data ?? [];
  const deployed: boolean | undefined = targetsQ.isSuccess ? cores.length > 0 : slicesQ.isSuccess ? slices.length > 0 : undefined; // undefined = unknown
  const deployLoading = deployed === undefined && (targetsQ.isPending || !token || slicesQ.isPending);
  const deployUnknown = deployed === undefined && !deployLoading;
  const deploying = !!statusQ.data?.running || !!statusQ.data?.busy_on;
  const busyOn = statusQ.data?.busy_on ?? statusTarget ?? "";
  const deployingCore = deploying && [core?.name, core?.address].includes(statusQ.data?.busy_on ?? core?.name);
  const s0 = slices[0];
  const plmn = s0?.["site-info"]?.plmn ? `${s0["site-info"].plmn.mcc}-${s0["site-info"].plmn.mnc}` : rec?.plmn ? plmnText(String(rec.plmn)) : "";
  const tacs = Array.from(new Set(slices.flatMap((s) => s["site-info"]?.gNodeBs ?? []).map((g) => String(g.tac))));
  const sims = simsQ.data;

  // ---- where things run
  // the core's server is the deploy agent's target; while the deploy agent has never answered, it is where the core agents
  // run, so the core server's own checks (its infra agent: AMF serving, SMF instance, N4, the UE pool's route) still count
  const coreServer = norm(core?.address) || (targetsQ.data ? "" : norm(of([...CP, ...UP]).find((a) => a.server)?.server));
  const coreInfra = ag.find((a) => a.domain === "infra" && !!coreServer && norm(a.server) === coreServer) ?? (core?.host ? ag.find((a) => a.id === "infra-agent") : undefined);
  const hostR = coreInfra ? rs([coreInfra]) : [];
  const ranAgents = of([...CU, ...DU]);
  const ranServer = norm(ranAgents[0]?.server);
  const siteOf = (addr: string) => (addr ? A?.sites.find((s) => norm(s.address) === addr || norm(s.key) === addr || s.id === addr) : undefined);
  const coreSite = siteOf(coreServer);
  const ranSite = siteOf(ranServer);
  // only the RAN stacks the operator watches (chosen on Servers) or deployed count: one the agents merely detected (an
  // old test RAN) is never shown as the network's RAN (live 2026-11-13: "OAI on 192.168.1.111" and a "Healthy" RAN tile)
  const ranStacks = (A?.sites ?? []).flatMap((s) => s.stacks.filter((k) => k.domain === "ran" && k.watched).map((k) => ({ name: k.name, address: s.address || s.name })));

  // the UEs TOSSI RAN's backend sees connected now (RAN overview's count), while it answers. After a failed read the
  // query keeps its last answer, which is no longer "now": the DU agent's readings stand in, as when it never answered.
  const ranLiveUes = ranStacks.length && ranUes.data && !ranUes.isError ? (ranUes.data.ues ?? []).filter((u) => u.live) : undefined;

  const gnbMeasured = A?.gnb?.source === "amf-kernel-sctp";
  const gnbCount = A?.gnb?.count ?? 0;
  // The AMF is read by a core agent, but live.ts drops gnb.reader and gnb.ts.
  const gnbFresh = gnbMeasured && of([...CP, ...UP]).some(fresh);

  // ---- core network functions (deploy agent)
  const rows = workQ.data?.ok ? nfRows(workQ.data.nfs) : null;
  // a read that failed after one that worked leaves that last answer: the pods as they were then, not now (Alarms raises
  // the deploy agent), so they count as last known, as on Deploy
  const rowsOld = !!rows && workQ.isError;
  const cpRows = rows?.filter((r) => !isUserPlane(r.nf)) ?? null;
  const upRows = rows?.filter((r) => isUserPlane(r.nf)) ?? null;
  const workWhy = workQ.isError ? (workQ.error as Error).message : workQ.data && !workQ.data.ok ? workQ.data.why || "not read" : "";

  const incOf = (ids: string[]) => (A?.incidents ?? []).filter((i) => i.status !== "fixed" && ids.includes(i.agentId ?? ""));
  const serverDown = (s: Site | undefined, addr: string): Cause[] =>
    s && healthOf(s) === "down"
      ? [{ text: `Server ${addr} is down`, tone: "danger", href: "/system/servers" }]
      : !A && core && addr === coreServer && core.reachable === false
        ? [{ text: `Server ${addr} is unreachable`, tone: "danger", href: "/system/servers" }]
        : [];
  const silentFor = (agents: Agent[]) => since(latest(agents.map((a) => a.lastSeen)));

  // ---- service path elements
  const cpAgents = [...of(CP), ...(coreInfra ? [coreInfra] : [])];
  const upAgents = [...of(UP), ...(coreInfra ? [coreInfra] : [])];
  const cpFresh = cpAgents.some(fresh);
  const upFresh = upAgents.some(fresh);
  const coreIdle = (fresh_: boolean, agents: Agent[], podsOk: boolean | null) =>
    fresh_ ? null : { word: podsOk ? "Pods running" : "Not measured", note: !A ? (agentsDown ? "Live checks not answering" : "Live checks not connected") : agents.length ? `Live checks silent for ${silentFor(agents)}` : "No core agent reports" };

  const cpReadings = [...rs(of(CP)).filter((r) => ![N2_CP, N4_STABLE, N4_PFCP].includes(r.name)), ...hostR.filter((r) => CP_HOST.includes(r.name))];
  const cpPods: Cause[] = [];
  if (cpRows && !deployingCore) {
    for (const nf of ["amf", "smf"]) if (!cpRows.some((r) => r.nf === nf)) cpPods.push({ text: `${nf.toUpperCase()} is not running`, tone: "danger", pod: true });
    for (const r of cpRows)
      if (r.state === "bad" && CRITICAL.includes(r.nf)) {
        const p = r.pods.find((x) => nfState(x) === "bad")!;
        cpPods.push({ text: `${r.label} not running: ${p.reason || p.phase}`, tone: "danger", pod: true });
      }
    for (const r of cpRows)
      if (r.state === "warn") {
        const p = r.pods.find((x) => nfState(x) === "warn")!;
        cpPods.push({ text: `${r.label} not ready (${p.ready}/${p.containers})`, tone: "warn", pod: true });
      }
    for (const r of cpRows) if (r.state === "bad" && !CRITICAL.includes(r.nf)) cpPods.push({ text: `${r.label} failed`, tone: "warn", pod: true });
  }
  const cpOk = cpRows ? cpRows.filter((r) => r.state === "ok").length : 0;
  // the deploy agent no longer reads the core's functions (a major alarm on Alarms): said on the control plane, after what
  // the agents measure, so the core never reads healthy over it (not while a deploy restarts them)
  // (Alarms' rule for the deploy agent as a source, on this page's own reads, which keep a failure through each retry)
  const deployLost = !!core && !deployingCore && (workQ.isError || (!!workQ.data && !workQ.data.ok));
  const deployLostCause: Cause[] = deployLost ? [{ text: `Core functions not read now${workWhy ? `: ${workWhy.replace(/\.$/, "")}` : ""}`, tone: "warn", pod: true }] : [];
  // the deploy agent has never answered while the core is deployed: Alarms raises it (major) as when it stops answering
  // with the page open, so the control plane reads degraded the same way, never "OK where measured" beside that alarm
  const deployNone = deployed === true && !core && !targetsQ.data && targetsQ.isError;
  const deployNoneCause: Cause[] = deployNone ? [{ text: "Deploy agent not answering since this page opened", tone: "warn", pod: true }] : [];
  const elCP = settle({
    key: "cp",
    name: "Control plane",
    href: "/core/kpis",
    causes: [...serverDown(coreSite, coreServer), ...cpPods, ...judge(cpReadings.filter((r) => r.fresh)), ...incCauses(incOf(CP)), ...deployLostCause, ...deployNoneCause],
    info: deployingCore,
    idle: coreIdle(cpFresh, cpAgents, cpRows && !rowsOld ? cpRows.length > 0 && cpOk === cpRows.length : null),
    verdict: cpReadings.some((r) => r.fresh && r.healthy !== null) || (!rowsOld && !!cpRows?.length),
    okWord: "Healthy",
    readings: cpReadings,
    stale: cpAgents.length > 0 && !cpFresh,
    partial: cpFresh && cpAgents.some((a) => !fresh(a)),
  });

  const upReadings = [...rs(of(UP)), ...hostR.filter((r) => UP_HOST.includes(r.name))];
  const upPods: Cause[] = [];
  if (upRows && !deployingCore) {
    if (!upRows.length) upPods.push({ text: "No UPF running", tone: "danger", pod: true });
    for (const r of upRows) {
      const p = r.pods.find((x) => nfState(x) !== "ok");
      if (r.state === "bad" && p) upPods.push({ text: `UPF not running: ${p.reason || p.phase}`, tone: "danger", pod: true });
      if (r.state === "warn") upPods.push({ text: "UPF not ready", tone: "warn", pod: true });
    }
  }
  const upR = rs(of(UP));
  const elUP = settle({
    key: "up",
    name: "User plane",
    href: "/core/kpis",
    causes: [...serverDown(coreSite, coreServer), ...upPods, ...judge(upReadings.filter((r) => r.fresh)), ...incCauses(incOf(UP))],
    info: deployingCore,
    idle: coreIdle(upFresh, upAgents, upRows && !rowsOld ? upRows.length > 0 && upRows.every((r) => r.state === "ok") : null),
    verdict: upReadings.some((r) => r.fresh && r.healthy !== null) || (!rowsOld && !!upRows?.length),
    okWord: zeroOrNull(pick(upR, "Active PFCP sessions")) && zeroOrNull(pick(upR, "UPF throughput bps")) ? "No traffic" : "Healthy",
    readings: upReadings,
    stale: upAgents.length > 0 && !upFresh,
    partial: upFresh && upAgents.some((a) => !fresh(a)),
  });

  const duR = rs(of(DU));
  const cuR = rs(of(CU));
  const ranFresh = ranAgents.some(fresh);
  const ranReadings = [...duR.filter((r) => !UU_DU.includes(r.name)), ...cuR.filter((r) => !UU_CU.includes(r.name) && r.name !== N2_CU)];
  // The RAN backend's own critical and major alarms (a process that exited, a link that dropped, a UE's BLER past its
  // threshold) are part of the RAN's state: the agents' CU and DU readings do not carry them. They are causes of the RAN
  // element itself, so its node on the service path and the TOSSI RAN tile say the same. Minor alarms and warnings are
  // counted in the console, not here.
  const ranHard = alarms.active.filter((a) => a.reporter === "TOSSI RAN" && (a.severity === "critical" || a.severity === "major"));
  // the RAN backend answered and has stopped (a major alarm on Alarms): the NMS no longer sees the RAN's own faults, and the
  // alarms it last reported are last known, not the state now
  const ranLost = alarms.sources.some((s) => s.name === "TOSSI RAN" && s.state === "lost");
  // the RAN backend has never answered: Alarms raises it (major) as when it stops answering with the page open, so the RAN
  // reads degraded the same way, never "OK where measured" beside that alarm
  const ranNone = alarms.sources.some((s) => s.name === "TOSSI RAN" && s.state === "none");
  // a RAN backend that refuses this browser's access token (401) is up: it needs its token, which RAN overview asks for,
  // as the alarm bar says it, never "not answering" (an operator would look for an outage that is not there)
  const ranToken = alarms.sources.some((s) => s.name === "TOSSI RAN" && !!s.token);
  const ranLostCause: Cause[] = ranLost
    ? [{ text: ranToken ? "RAN backend refuses this browser's access token: RAN alarms are last known" : "RAN backend not answering: RAN alarms are last known", tone: "warn", href: "/ran/overview" }]
    : ranNone
      ? [{ text: ranToken ? "RAN backend needs its access token: RAN alarms not read" : "RAN backend not answering since this page opened: RAN alarms not read", tone: "warn", href: "/ran/overview" }]
      : [];
  const ranAlarms: Cause[] = ranHard.length
    ? [
        {
          text: `${ranLost ? "Last known: " : ""}${ranHard.length === 1 ? `${ranHard[0].problem} on ${ranHard[0].object}` : `${ranHard.length} RAN alarms, worst: ${ranHard[0].problem} on ${ranHard[0].object}`}`,
          tone: ranHard.some((a) => a.severity === "critical") ? "danger" : "warn",
          detail: ranHard.map((a) => `${a.severity}: ${a.problem} on ${a.object}`).join("\n"),
          href: "/ran/alarms",
        },
      ]
    : [];
  const elRAN = settle({
    key: "ran",
    name: "RAN",
    href: "/ran/kpis",
    causes: [...(ranServer ? serverDown(ranSite, ranServer) : []), ...judge(ranReadings.filter((r) => r.fresh)), ...ranLostCause, ...ranAlarms, ...incCauses(incOf([...CU, ...DU]))],
    idle: !A
      ? { word: "Not measured", note: agentsDown ? "TOSSI Agents not answering" : "TOSSI Agents not connected" }
      : ranAgents.length === 0
        ? { word: gnbMeasured && gnbCount > 0 ? "Not monitored" : "No gNB" }
        : !ranFresh
          ? { word: `Not reporting for ${silentFor(ranAgents)}` }
          : null,
    verdict: ranReadings.some((r) => r.fresh && r.healthy !== null),
    okWord: zeroOrNull(pick(duR, "UES connected")) && zeroOrNull(pick(duR, "DL throughput mbps")) ? "No traffic" : "Healthy",
    readings: ranReadings,
    stale: ranAgents.length > 0 && !ranFresh,
    partial: ranFresh && ranAgents.some((a) => !fresh(a)),
  });

  const lkUu = linkOf("uu", "Uu", "the UEs and the RAN", [...duR.filter((r) => UU_DU.includes(r.name)), ...cuR.filter((r) => UU_CU.includes(r.name))], ranFresh);
  const lkN2 = linkOf(
    "n2",
    "N2",
    "RAN and control plane",
    [...cuR.filter((r) => r.name === N2_CU), ...rs(of(CP)).filter((r) => r.name === N2_CP)],
    [...of(CU), ...of(CP)].some(fresh) || gnbFresh,
    { danger: gnbFresh && gnbCount === 0 && ranAgents.length > 0 ? "No gNB connected to the AMF" : undefined, ok: gnbFresh && gnbCount > 0 },
  );
  const lkN4 = linkOf("n4", "N4", "control plane and user plane", [...rs(of(CP)).filter((r) => [N4_STABLE, N4_PFCP].includes(r.name)), ...hostR.filter((r) => r.name === N4_STABLE)], cpFresh);
  const lkN6 = linkOf("n6", "N6", "user plane and the data network", hostR.filter((r) => N6_HOST.includes(r.name)), !!coreInfra && fresh(coreInfra));
  const asEl = (l: Link_, href: string): El => ({
    key: l.key,
    name: l.label,
    href,
    tone: l.tone,
    word: "",
    short: "",
    causes: l.causes,
    why: l.causes[0]?.text ?? "",
    stale: l.tone === "idle",
    lastKnown: l.tone === "idle" ? judge(l.readings.filter((r) => !r.fresh))[0]?.text : undefined,
    readings: l.readings,
  });

  const simsEl: { tone: T; word: string } = simsQ.isPending ? { tone: "none", word: "Reading…" } : !sims ? { tone: "none", word: "Not read" } : sims.length === 0 ? { tone: "idle", word: "No SIMs yet" } : { tone: "none", word: "Provisioned" };

  // ---- sections, in sidebar order
  // an incident without a known section (the master agent's, or no agent) is counted under Agents
  const secOf = (i: Incident): Domain => (i.domain === "core" || i.domain === "ran" || i.domain === "infra" ? i.domain : "master");
  const openInc = (d: Domain) => (A?.incidents ?? []).filter((i) => secOf(i) === d && i.status !== "fixed").length;
  const needInc = (d: Domain) => (A?.incidents ?? []).filter((i) => secOf(i) === d && (i.status === "needs-you" || i.status === "failed")).length;
  const needs = (n: number) => (n > 0 ? { n, text: `${n} awaiting operator` } : undefined);
  const incFact = (d: Domain) => fact(openInc(d) ? plural(openInc(d), "open incident") : "No open incidents");

  const coreSec: Sec = (() => {
    // attention is never hidden: every branch carries it, so the tile pills add up to the verdict pill
    const base = { key: "core", name: "TOSSI Core", icon: "core" as IconName, href: "/core/kpis", page: "Core KPIs", attention: needs(needInc("core")) };
    // the slices can show a deployed network while the deploy agent does not answer: the core is there, its
    // functions are just not read. "No core deployed" only when the deploy agent answered with none.
    const nfs = rows ? rows.filter(isNf) : null;
    const fnFact = nfs
      ? fact(`${nfs.filter((r) => r.state === "ok").length} of ${nfs.length} network functions up${rowsOld ? ", last known" : ""}`, undefined)
      : workWhy
        ? fact(`Functions not read: ${workWhy}`)
        : targetsQ.isError
          ? fact("Functions not read: the deploy agent did not answer")
          : core || !targetsQ.isSuccess
            ? fact("Reading the functions…")
            : fact("No core deployed");
    if (deployLoading || (agentsPending && deployed !== false)) return { ...base, tone: "idle", word: "Checking…", loading: true, facts: [] };
    if (deployUnknown) return { ...base, tone: "idle", word: "Not measured", cause: { text: "The deploy agent and the NMS backend did not answer", short: "", href: "/deploy" }, facts: [fact("Network state unknown")] };
    if (deployed === false) return { ...base, href: "/core/deploy", page: "Deploy", tone: "idle", word: "Not deployed", facts: [fact("Deploy TOSSI Core to start"), fact("From Deploy, in one step")] };
    const r = rollup([elCP, asEl(lkN4, "/core/kpis"), elUP, asEl(lkN6, "/core/kpis")]);
    return { ...base, ...r, href: base.href, facts: [fnFact, A ? incFact("core") : fact("Incidents not measured")] };
  })();

  const ranSec: Sec = (() => {
    // the RAN's incidents that need you and the TOSSI RAN agents' decisions waiting for approval, as Needs you lists them
    const nInc = needInc("ran");
    const nWait = nInc + ranPending.length;
    const attention = ranPending.length
      ? { n: nWait, text: `${[nInc ? plural(nInc, "incident") : "", plural(ranPending.length, "decision")].filter(Boolean).join(" · ")} pending` }
      : needs(nInc);
    const base = { key: "ran", name: "TOSSI RAN", icon: "radio" as IconName, href: "/ran/overview", page: "RAN overview", attention };
    const stackText = ranStacks[0] ? `${ranStacks[0].name} on ${ranStacks[0].address}` : ranServer ? `CU and DU on ${ranServer}` : "No RAN stack found";
    // the RAN backend's own count when it answers (what RAN overview shows), else where the stack runs
    const ranLive = ranLiveUes;
    const cells = new Set((ranLive ?? []).map((u) => `${u.endpoint}/${u.pci}`)).size;
    const stackFact = ranLive ? fact(ranLive.length ? `${plural(ranLive.length, "UE")} on ${plural(cells, "cell")} now` : "No UE on the cells now") : fact(stackText);
    if (deployed === false) return { ...base, href: "/core/deploy", page: "Deploy", tone: "idle", word: "Not deployed", facts: [fact("The core comes first"), fact("Then connect a gNB")] };
    if (agentsPending) return { ...base, tone: "idle", word: "Checking…", loading: true, facts: [] };
    // without TOSSI Agents, the RAN backend's alarms are still measured
    if (!A) {
      const agentsFact = fact(agentsDown ? "TOSSI Agents not answering" : "TOSSI Agents not connected");
      return ranAlarms.length || ranLost || ranNone
        ? { ...base, ...rollup([elRAN]), href: base.href, facts: ranLive ? [stackFact, agentsFact] : [agentsFact] }
        : { ...base, tone: "idle", word: "Not measured", facts: [fact(tacs.length ? `TAC ${tacs.join(", ")} configured` : "No TAC configured yet"), agentsFact] };
    }
    // no RAN watched or deployed: nothing to rate (a RAN the agents only detected is not the network's); a gNB that is
    // connected to the core is a fact of the core, said as such
    if (ranAgents.length === 0 && !ranStacks.length)
      return { ...base, href: "/system/servers", page: "Servers", tone: "idle", word: "No RAN monitored", facts: [fact(gnbMeasured && gnbCount > 0 ? `${plural(gnbCount, "gNB")} connected to the core (N2)` : "No RAN deployed or watched"), fact("Deploy one from Deploy, or watch one on Servers")] };
    if (ranAgents.length === 0 && (!gnbMeasured || gnbCount === 0) && !ranLive?.length && !ranAlarms.length && !ranLost)
      return { ...base, href: "/core/inventory", page: "gNB inventory", tone: "idle", word: "No RAN yet", facts: [fact("A gNB shows up once it completes NG Setup"), fact(tacs.length ? `TAC ${tacs.join(", ")} configured` : "No TAC configured yet")] };
    const r = rollup([elRAN, asEl(lkN2, "/ran/kpis"), asEl(lkUu, "/ran/kpis")]);
    return { ...base, ...r, href: base.href, facts: [stackFact, incFact("ran")], title: ranLive ? `TOSSI RAN reports ${plural(ranLive.length, "UE")} live · ${stackText}` : undefined };
  })();

  const dom = ag.filter((a) => a.domain !== "master");
  const silent = dom.filter((a) => !fresh(a));
  const awaiting = (A?.changes ?? []).filter((c) => c.status === "awaiting-approval" || c.status === "paused");
  // TOSSI Agents answer without their change list (live.ts part()): a change that waits may be missing, so "nothing waits"
  // is not known; while it never came, Needs you says so, as the sidebar's Changes badge does ("?")
  const changesUnread = A?.changesUnread;
  const changesNever = changesUnread && !changesUnread.since ? changesUnread.why : "";
  const approvals = A?.needsYou ?? [];
  const agentsSec: Sec = (() => {
    const base = { key: "agents", name: "TOSSI Agents", icon: "agents" as IconName, href: "/agents", page: "Agents" };
    if (agentsPending) return { ...base, tone: "idle", word: "Checking…", loading: true, facts: [] };
    if (agentsDown) return { ...base, tone: "danger", word: "Down", cause: { text: "TOSSI Agents not answering this NMS", short: "not answering", href: "/agents" }, facts: [fact("No answer since this page opened")] };
    // a 503: the NMS backend has no link to TOSSI Agents, and until it has one Servers can neither list nor add servers
    if (!A)
      return { ...base, tone: "idle", word: "Not connected", cause: { text: "The NMS backend has no link to TOSSI Agents", short: "", href: "/agents" }, facts: [fact("Once linked, they monitor the core, the RAN and the servers")] };
    const lastSeen = latest(dom.map((a) => a.lastSeen));
    const working = ag.filter((a) => a.state === "working").length;
    // reporting is counted over the agents that watch something (the master has no readings of its own)
    const reporting = dom.filter(fresh).length;
    const facts = [fact(`${reporting} of ${dom.length} reporting`), fact(working > 0 ? `${working} working on incidents` : lastSeen ? `Last report ${agoNow(lastSeen, now)}` : "No report yet")];
    const nInc = needInc("master");
    const nWait = awaiting.length + approvals.length + nInc;
    const parts = [
      awaiting.length ? plural(awaiting.length, "change") : "",
      approvals.length ? plural(approvals.length, "approval") : "",
      nInc ? plural(nInc, "incident") : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const attention = nWait ? { n: nWait, text: `${parts} pending` } : undefined;
    const cause = (text: string, short = text) => ({ text, short, href: "/agents" });
    if (!live) return { ...base, tone: "danger", word: "Down", cause: cause(`TOSSI Agents not answering for ${since(updatedIso)}`), facts, attention, stale: true };
    if (dom.length > 0 && silent.length === dom.length)
      return { ...base, tone: "danger", word: "Down", cause: cause(`No agent has reported for ${since(lastSeen)}`, `none reported for ${since(lastSeen)}`), facts, attention };
    if (silent.length > 0) return { ...base, tone: "warn", word: "Degraded", cause: cause(`${silent.length} of ${dom.length} not reporting`), facts, attention };
    if (A.changesUnread) return { ...base, tone: "warn", word: "Degraded", cause: { text: "Change list not read: a change that waits may be missing", short: "change list not read", href: "/agents/changes" }, facts, attention };
    if (A.journalUnread) return { ...base, tone: "warn", word: "Degraded", cause: { text: "Journal not read: the agents' actions are last known", short: "journal not read", href: "/agents/changes?view=history" }, facts, attention };
    return { ...base, tone: "ok", word: "Healthy", facts, attention };
  })();

  const mlWaiting = (evalsQ.data ?? []).filter((m) => m.decision?.state === "awaiting-approval");
  const mlSec: Sec = (() => {
    // attention is never hidden: every branch carries it, so the tile counts add up to the queue
    const attention = mlWaiting.length ? { n: mlWaiting.length, text: `${plural(mlWaiting.length, "model")} pending approval` } : undefined;
    const base = { key: "ml", name: "ML Training", icon: "trainRun" as IconName, href: "/ml/runs", page: "Training runs", attention };
    if (runsQ.isPending) return { ...base, tone: "idle", word: "Checking…", loading: true, facts: [] };
    // an error after an earlier answer keeps that answer, shown as stale; only an error with nothing read is "Not connected"
    if (runsQ.isError && runsQ.data === undefined)
      return { ...base, tone: "idle", word: /: 503$/.test(runsQ.error instanceof Error ? runsQ.error.message : "") ? "Not connected" : "Not answering", cause: { text: "Runs and datasets come from TOSSI Agents", short: "", href: "/ml/runs" }, facts: [fact("Nothing read yet")] };
    if (runsQ.data === null && !evalsQ.data) return { ...base, tone: "idle", word: "Not reported", facts: [fact("TOSSI Agents report no ML training")] };
    const runs = runsQ.data?.runs ?? [];
    const running = runs.filter((r) => r.status === "running");
    const queued = runs.filter((r) => r.status === "queued").length;
    // a running run that stopped reporting is judged as /ml/runs judges it; its ETA no longer means anything
    const silentRun = running.find((r) => runSilentFor(r, now) !== null);
    // the next run to finish, from the estimates still ahead (a passed ETA would read "0 s") of runs that still report
    const next = running
      .filter((r) => runSilentFor(r, now) === null)
      .map((r) => r.etaAt)
      .filter((x): x is string => !!x && Date.parse(x) > now)
      .sort()[0];
    const nextText = next ? ` · next done in ${dur((Date.parse(next) - now) / 1000)}` : "";
    const failed = runs.find((r) => r.status === "failed" && r.endedAt && now - Date.parse(r.endedAt) < 86_400_000);
    const staleDs = (dsQ.data ?? []).find((d) => isStale(d, now));
    const silentText = silentRun ? `Run ${silentRun.name}: no progress for ${since(lastReportAt(silentRun))}` : "";
    // A model the agents use now that fails one of its own promotion gates comes first: it shapes what the agents do
    // now, while a failed or silent run only delays the next version.
    const OP: Record<string, string> = { ">=": "≥", "<=": "≤" };
    const gateFail = (evalsQ.data ?? []).flatMap((m) => {
      const v = inUseOf(m);
      const g = v ? gateCheck(m, v) : null;
      return v && g && g.failed.length ? [{ m, v, g }] : [];
    })[0];
    const cause = gateFail
      ? {
          text: `In use, failing its gate: ${gateFail.m.task} ${gateFail.v.version}`,
          short: `a model in use fails its gate (${gateFail.m.task} ${gateFail.v.version})`,
          href: `/ml/evaluations?model=${encodeURIComponent(gateFail.m.id)}`,
          title: gateFail.g.failed.map((f) => `${f.label}: ${gateFail.v.results[f.key] ?? "—"}${f.unit ? ` ${f.unit}` : ""}, needs ${OP[f.op] ?? f.op} ${f.threshold}${f.unit ? ` ${f.unit}` : ""}`).join("\n"),
        }
      : failed
      ? { text: `Run ${failed.name} failed`, short: `run ${failed.name} failed`, href: `/ml/runs?id=${encodeURIComponent(failed.id)}`, title: failed.error }
      : silentRun
        ? { text: silentText, short: lowerFirst(silentText), href: `/ml/runs?id=${encodeURIComponent(silentRun.id)}` }
        : staleDs
          ? { text: `${staleDs.name} not collecting`, short: `${staleDs.name} not collecting`, href: `/ml/datasets?id=${encodeURIComponent(staleDs.id)}`, title: staleDs.staleWhy }
          : modelQ.data?.ok === false
            ? { text: "AI model not answering", short: "AI model not answering", href: "/system/models" }
            : undefined;
    const model = modelQ.data?.main?.model ? String(modelQ.data.main.model) : "";
    const facts = [
      fact(running.length || queued ? `${running.length} training · ${queued} queued` : "Nothing training"),
      ...(model ? [fact(`AI model ${model}`, <>AI model <span className="t-mono">{model}</span></>)] : []),
    ];
    const title = nextText ? `${facts[0].text}${nextText}` : undefined;
    if (runsQ.isError) {
      const asOf = runsQ.dataUpdatedAt ? since(new Date(runsQ.dataUpdatedAt).toISOString()) : "";
      return {
        ...base,
        tone: "idle",
        word: "Not updated",
        cause: { text: asOf ? `Not updated for ${asOf}` : "Not updated", short: "", href: "/ml/runs" },
        lastKnown: cause ? lowerFirst(cause.text) : undefined,
        facts,
        title,
        stale: true,
      };
    }
    return { ...base, tone: cause ? "warn" : "ok", word: cause ? "Degraded" : "Healthy", cause, facts, title };
  })();

  // a server whose infra agent stopped reporting (Alarms raises the agent) has its own checks last known: it needs
  // attention, the Servers page's rule
  const infraOf = (s: Site) => ag.find((a) => a.id === (s.host ? "infra-agent" : `infra-agent-${(s.address || s.name).replace(/\./g, "-")}`));
  const servers = (A?.sites ?? [])
    .filter((s) => s.state !== "available")
    .map((s): Site => {
      const a = infraOf(s);
      if (!a || a.state !== "unreachable" || (s.causes ?? []).some((c) => /infra agent/i.test(c.what))) return s;
      return { ...s, causes: [...(s.causes ?? []), { what: "Its infra agent stopped reporting", detail: `${a.name} sends no report: the server checks are last known, not the state now.`, at: a.lastSeen }] };
    });
  const lanMore = (A?.sites ?? []).filter((s) => s.state === "available").length;
  // A server's state counts only while its watch is recent: older than live.ts's SILENT_S (180 s), or anything from a
  // snapshot TOSSI Agents no longer refresh, is what it was then, not what it is. Not-connected servers are not watched.
  const siteFresh = (s: Site) => live && !!s.checkedAt && now - Date.parse(s.checkedAt) <= 180_000;
  const watchedSites = servers.filter((s) => healthOf(s) !== "pending");
  const freshSites = watchedSites.filter(siteFresh);
  const staleSites = watchedSites.filter((s) => !siteFresh(s));
  const downSites = freshSites.filter((s) => healthOf(s) === "down");
  const warnSites = freshSites.filter((s) => healthOf(s) === "warn");
  const unreachable = targets.filter((t) => t.reachable === false);
  const siteDown = (s: Site) => `${s.name} is down${s.downSince ? ` for ${since(s.downSince)}` : ""}`;
  const siteWarn = (s: Site) => `${s.name}: ${s.causes?.[0]?.what ?? "needs attention"}`;
  const sysSec: Sec = (() => {
    const base = { key: "system", name: "System", icon: "servers" as IconName, href: "/system/servers", page: "Servers" };
    const attention = needs(needInc("infra"));
    if (A) {
      const lan = A.serversFull && lanMore > 0 ? [fact(`${lanMore} more found on the LAN`)] : [];
      const lastChecked = latest(staleSites.map((s) => s.checkedAt));
      // nothing watched recently: the counts are from the last watch, shown faint, and a problem then is the last known
      if (watchedSites.length && !freshSites.length) {
        const ok = watchedSites.filter((s) => ["ok", "warn"].includes(healthOf(s))).length;
        const was = staleSites.find((s) => healthOf(s) === "down") ?? staleSites.find((s) => healthOf(s) === "warn");
        return {
          ...base,
          tone: "idle",
          word: "Not measured",
          cause: { text: lastChecked ? `Servers last checked ${since(lastChecked)} ago` : "Servers not checked yet", short: "", href: "/system/servers" },
          facts: [fact(`${ok} of ${servers.length} servers up`), ...lan],
          lastKnown: was ? (healthOf(was) === "down" ? siteDown(was) : siteWarn(was)) : undefined,
          attention,
          stale: true,
        };
      }
      const ok = freshSites.filter((s) => ["ok", "warn"].includes(healthOf(s))).length;
      const facts = [fact(staleSites.length ? `${ok} of ${servers.length} up · ${staleSites.length} not checked` : `${ok} of ${servers.length} servers up`), ...lan];
      const title = staleSites.length ? `${lastChecked ? `Last checked ${since(lastChecked)} ago` : "Not checked yet"}: ${staleSites.map((s) => s.name).join(", ")}` : undefined;
      if (downSites.length) {
        const s = downSites[0];
        return { ...base, tone: "danger", word: "Down", cause: { text: siteDown(s), short: "", href: "/system/servers" }, facts, attention, title };
      }
      if (warnSites.length) {
        const s = warnSites[0];
        return { ...base, tone: "warn", word: "Degraded", cause: { text: siteWarn(s), short: "", href: "/system/servers", title: s.causes?.[0]?.detail }, facts, attention, title };
      }
      if (servers.length && servers.every((s) => healthOf(s) === "pending")) return { ...base, tone: "idle", word: "Not connected", facts, attention };
      return { ...base, tone: "ok", word: "Healthy", facts, attention, title };
    }
    if (targetsQ.isPending || agentsPending) return { ...base, tone: "idle", word: "Checking…", loading: true, facts: [] };
    if (!targetsQ.data) return { ...base, tone: "idle", word: "Not measured", facts: [fact("The deploy agent did not answer")] };
    const facts = [fact(`${targets.filter((t) => t.reachable === true).length} of ${targets.length} reachable`), fact("From the deploy agent")];
    if (unreachable.length) return { ...base, tone: "danger", word: "Down", cause: { text: `${unreachable[0].name} unreachable`, short: "", href: "/system/servers" }, facts };
    if (targets.length && targets.every((t) => t.reachable === true)) return { ...base, tone: "ok", word: "Healthy", facts };
    return { ...base, tone: "idle", word: "Not measured", facts };
  })();

  const sections = [coreSec, ranSec, agentsSec, mlSec, sysSec];

  // ---- do the agents' fixes hold? (network-wide, last 24 h; the Agents at work tile's rule, over the agents' fixes
  // alone: the tile counts every resolved incident, cleared ones too)
  const fixed24All = (A?.incidents ?? []).filter((i) => i.status === "fixed" && !i.cleared && i.resolvedAt && now - Date.parse(i.resolvedAt) < 86_400_000);
  const recurredAll = fixed24All.filter((i) => (i.occurrences ?? 1) > 1).length;
  const notHolding = recurredAll >= 3 && recurredAll >= fixed24All.length * 0.25;

  // ---- verdict (ML is left out of the headline: it does not carry traffic; its problems show as a muted note)
  const vSecs = [coreSec, ranSec, agentsSec, sysSec];
  const fragment = (s: Sec): string => {
    if (s.key === "core" || s.key === "ran") return `${s.name} is ${s.tone === "danger" ? "down" : s.tone === "warn" ? "degraded" : "deploying"}`;
    // degraded with every agent reporting: one of their lists is not read, the tile's cause (never "0 agents are not reporting")
    if (s.key === "agents")
      return s.tone === "danger"
        ? !A
          ? "TOSSI Agents are not answering"
          : live
            ? "the agents are silent"
            : "TOSSI Agents stopped answering"
        : silent.length
          ? `${silent.length} ${silent.length === 1 ? "agent is" : "agents are"} not reporting`
          : A?.changesUnread
            ? "TOSSI Agents' change list is not read"
            : "TOSSI Agents' journal is not read";
    if (A) return s.tone === "danger" ? (downSites.length === 1 ? `${downSites[0].name} is down` : `${downSites.length} servers are down`) : `${warnSites[0]?.name ?? "a server"} needs attention`;
    return unreachable.length === 1 ? `${unreachable[0].name} is down` : `${unreachable.length} servers are down`;
  };
  const verdict = (() => {
    const loading = agentsPending || deployLoading;
    const bad = [...vSecs.filter((s) => s.tone === "danger"), ...vSecs.filter((s) => s.tone === "warn"), ...vSecs.filter((s) => s.tone === "info")];
    const tone: T = deployUnknown ? "idle" : bad[0] ? (bad[0].tone === "info" ? "info" : bad[0].tone) : vSecs.every((s) => s.tone === "idle") || notConnected ? "idle" : "ok";
    // the head is a live region: it holds no ticking time, so a refetch re-announces nothing (the banner carries the time)
    let head: string;
    if (deployUnknown) head = "Network state unknown";
    else if (A && !live) head = "TOSSI Agents stopped answering: live health not measured";
    else if (bad.length) {
      // core and RAN in the same state share one verb: "TOSSI Core and TOSSI RAN are degraded" (2026-12-05)
      const out: { w: string; names: string[]; text: string }[] = [];
      for (const s of bad) {
        const w = s.key === "core" || s.key === "ran" ? fragment(s).slice(s.name.length + 4) : "";
        const g = w ? out.find((o) => o.w === w) : undefined;
        if (g) g.names.push(s.name);
        else out.push({ w, names: [s.name], text: fragment(s) });
      }
      head = upperFirst(out.map((o) => (o.names.length > 1 ? `${andList(o.names)} are ${o.w}` : o.text)).join(", "));
    }
    else if (notConnected || vSecs.every((s) => s.tone === "idle")) head = "Live health not measured";
    else if (vSecs.some((s) => s.tone === "idle" || s.word === PARTIAL)) head = "No faults in measured domains";
    else head = "The network is healthy";
    const causes = bad.filter((s) => s.cause && s.tone !== "info").map((s) => ({ key: s.key, label: s.name, text: lowerFirst(s.cause!.short || s.cause!.text), href: s.cause!.href }));
    // muted notes: what is wrong outside the traffic path, and whether the agents' fixes hold
    const notes: { key: string; text: string; href?: string }[] = [];
    if (!bad.length && (mlSec.tone === "warn" || mlSec.tone === "danger") && mlSec.cause) notes.push({ key: "ml", text: `ML Training: ${lowerFirst(mlSec.cause.short || mlSec.cause.text)}`, href: mlSec.cause.href });
    if (live && notHolding) notes.push({ key: "recur", text: `Fixes are not holding: ${recurredAll} of ${fixed24All.length} fixes came back within a day`, href: "/agents/incidents" });
    // what silent agents last said, for a section they leave not measured or measured in part
    const last = vSecs
      .filter((s) => (s.tone === "idle" || s.word === PARTIAL) && s.lastKnown)
      .map((s) => `${s.name} ${lowerFirst(s.lastKnown!)}`)
      .join(", ");
    const passing = rs(ag).filter((r) => r.fresh && r.healthy === true).length;
    const note = deployUnknown
      ? "The deploy agent and the NMS backend did not answer."
      : notConnected
        ? "TOSSI Agents not connected: RAN, KPIs and incidents not measured."
        : agentsDown
          ? "TOSSI Agents not answering: KPIs and incidents not measured."
        : vSecs.every((s) => s.tone === "ok")
          ? `${plural(passing, "live reading")} OK`
          : "";
    return { loading, tone, head, causes: causes.slice(0, 3), more: Math.max(0, causes.length - 3), last, note, notes };
  })();

  // ---- attention queue (never site-filtered)
  type QItem = { key: string; tier: number; at: string; id: string; pill: { tone: PillTone; text: string }; title: string; full?: string; ctx: ReactNode[]; verb: string; href: string };
  const adminNote = isAdmin ? [] : ["An admin must approve"];
  const queue: QItem[] = [];
  for (const i of A?.incidents ?? []) {
    if (i.status !== "failed" && i.status !== "needs-you") continue;
    queue.push({
      key: `i-${i.id}`,
      tier: i.status === "failed" ? 1 : 2,
      at: i.detectedAt,
      id: i.id,
      // the card is "Needs you", so the pill names the action: the agents could not fix it, the operator investigates
      pill: i.status === "failed" ? { tone: "danger", text: "Not fixed" } : { tone: "rose", text: "Investigate" },
      title: showTitle(i.title),
      full: i.title,
      ctx: [
        i.agent,
        <span key="t" className="t-mono">{i.target}</span>,
        `open ${since(i.detectedAt)}`,
        ...((i.occurrences ?? 1) > 1 ? [occurrencesText(i)] : []),
        ...(i.severity !== "minor" ? [<SeverityTag key="s" severity={i.severity} />] : []),
      ],
      verb: "Open incident",
      href: `/agents/incidents?id=${encodeURIComponent(i.id)}`,
    });
  }
  for (const n of approvals)
    queue.push({ key: `n-${n.id}`, tier: 3, at: n.at, id: n.id, pill: { tone: "rose", text: "Approve" }, title: n.title, ctx: [n.detail, `waiting ${since(n.at)}`, ...adminNote], verb: isAdmin ? "Review" : "View", href: n.href });
  // the TOSSI RAN agents' decisions waiting for approval: one row, counted as the sidebar's Agents badge counts them; the
  // RAN agents tab shows each with what it changes and its impact
  if (ranPending.length) {
    const at = new Date(Math.min(...ranPending.map((p) => p.created)) * 1000).toISOString();
    const pcis = Array.from(new Set(ranPending.map((p) => p.args.pci ?? p.expected_effect?.scope.pci).filter((x): x is number => typeof x === "number"))).sort((a, b) => a - b);
    queue.push({
      key: "ran-pending",
      tier: 3,
      at,
      id: "ran-pending",
      pill: { tone: "rose", text: "Approve" },
      title: `RAN agents: ${plural(ranPending.length, "decision")} waiting for approval`,
      ctx: [
        ...(pcis.length ? [pcis.map((n) => `PCI ${n}`).join(", ")] : []),
        `waiting ${since(at)}`,
        ...(ranAgentsQ.isError ? [ranAgentsQ.error instanceof RanUnauthorized ? "last known: the RAN backend needs its access token" : "last known: the RAN backend is not answering"] : []),
        ...adminNote,
      ],
      verb: isAdmin ? "Review" : "View",
      href: "/agents?view=ran",
    });
  }
  const NEEDS = ["answer", "approve", "resume-or-cancel", "check", ""];
  const NEEDS_UI: Record<string, { pill: string; verb: string }> = {
    answer: { pill: "Answer", verb: "Answer" },
    approve: { pill: "Approve", verb: "Review" },
    "resume-or-cancel": { pill: "Paused", verb: "Resume or cancel" },
    check: { pill: "Check", verb: "Check result" },
    "": { pill: "Planned", verb: "Review plan" },
  };
  const groups: { title: string; list: ChangeRecord[] }[] = [];
  for (const c of awaiting) {
    const g = groups.find((x) => x.title === c.title);
    if (g) g.list.push(c);
    else groups.push({ title: c.title, list: [c] });
  }
  for (const g of groups) {
    const rank = (c: ChangeRecord) => (NEEDS.indexOf(c.needs ?? "") === -1 ? 1 : NEEDS.indexOf(c.needs ?? ""));
    const top = [...g.list].sort((a, b) => rank(a) - rank(b))[0];
    const need = top.status === "paused" ? "resume-or-cancel" : NEEDS.indexOf(top.needs ?? "") === -1 ? "approve" : top.needs ?? "";
    const oldest = g.list.map((c) => c.at).sort()[0];
    const one = g.list.length === 1;
    queue.push({
      key: `c-${top.id}`,
      tier: need === "" ? 6 : 4,
      at: oldest,
      id: top.id,
      pill: { tone: need === "" ? "idle" : "rose", text: NEEDS_UI[need].pill },
      title: g.title,
      ctx: [
        one ? <span key="id" className="t-mono">Change {top.id}</span> : `${g.list.length} change requests`,
        ...(g.list.some((c) => c.risk !== "low") ? ["may interrupt service"] : []),
        `waiting ${since(oldest)}`,
        <span key="t" className="t-mono">{top.target}</span>,
        ...adminNote,
      ],
      verb: NEEDS_UI[need].verb,
      href: one ? `/agents/changes?id=${encodeURIComponent(top.id)}` : "/agents/changes",
    });
  }
  for (const m of mlWaiting) {
    const d = m.decision!;
    const cv = m.versions.find((v) => v.version === d.version);
    const gc = cv ? gateCheck(m, cv) : null;
    const gates = (n: number) => (n === 1 ? "a promotion gate" : `${n} promotion gates`);
    const block = gc?.failed.length ? `fails ${gates(gc.failed.length)}` : gc?.unmeasured.length ? `has no result for ${gates(gc.unmeasured.length)}` : "";
    queue.push({
      key: `m-${m.id}`,
      tier: 5,
      at: d.since ?? "",
      id: m.id,
      pill: { tone: "rose", text: block ? "Decide" : "Approve" },
      title: `${m.task}: ${d.version} ${block ? `${block}, so it cannot replace ${d.replaces}` : `ready to replace ${d.replaces}`}`,
      ctx: [`waiting ${since(d.since)}`, ...adminNote],
      verb: isAdmin ? "Review" : "View",
      href: `/ml/evaluations?model=${encodeURIComponent(m.id)}`,
    });
  }
  queue.sort((a, b) => a.tier - b.tier || a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  const qCounts = {
    incidents: (A?.incidents ?? []).filter((i) => i.status === "failed" || i.status === "needs-you").length,
    changes: awaiting.length,
    approvals: approvals.length,
    ran: ranPending.length,
    models: mlWaiting.length,
  };
  // one count for the verdict, the queue head and the screen-reader status, taken from the lists the queue shows
  const waitingTotal = qCounts.incidents + qCounts.changes + qCounts.approvals + qCounts.ran + qCounts.models;

  // ---- setup steps
  const showGetStarted = deployed === false;

  // ---- head
  const sliceText = (s: NetworkSlice) => s["slice-name"] || s.name;
  const ident: ReactNode = (() => {
    if (deployed === false) return "No network yet. Deploy TOSSI Core to start.";
    if (deployLoading) return "Reading the network…";
    const parts: ReactNode[] = [];
    if (core)
      parts.push(
        <span key="core">
          TOSSI Core {rec?.release && <span className="t-mono">{String(rec.release)}</span>} on <span className="t-mono">{core.address || core.name}</span>
          {cores.length > 1 && ` +${plural(cores.length - 1, "more core")}`}
        </span>,
      );
    if (plmn)
      parts.push(
        <span key="plmn">
          <Term t="PLMN" /> <span className="t-mono">{plmn}</span>
        </span>,
      );
    if (slices.length > 1) parts.push(<span key="sl">{slices.length} slices</span>);
    else if (s0)
      parts.push(
        <span key="sl">
          Slice {sliceText(s0)} (<Term t="S-NSSAI" /> <span className="t-mono">{s0["slice-id"]?.sst}{s0["slice-id"]?.sd ? `/${s0["slice-id"].sd}` : ""}</span>)
        </span>,
      );
    if (!parts.length) return deployUnknown ? "Network state unknown: the deploy agent and the NMS backend did not answer." : "";
    return parts.reduce<ReactNode[]>((acc, p, i) => (i ? [...acc, " · ", p] : [p]), []);
  })();

  // ---- mission control: the numbers an operator watches, and the last 24 hours by the hour
  const hourOf = (iso?: string) => {
    if (!iso) return -1;
    const h = Math.floor((now - Date.parse(iso)) / 3_600_000);
    return h >= 0 && h < 24 ? 23 - h : -1;
  };
  const hours = A
    ? (() => {
        const opened = Array<number>(24).fill(0);
        // resolved: fixed by the agents or cleared with no fix, as the Agents at work tile counts them
        const resolved = Array<number>(24).fill(0);
        for (const i of A.incidents) {
          if (!here(i.target)) continue;
          const o = hourOf(i.detectedAt);
          if (o >= 0) opened[o]++;
          const f = hourOf(i.resolvedAt);
          if (f >= 0) resolved[f]++;
        }
        return { opened, resolved };
      })()
    : null;
  // alarms are health: network-wide, never filtered by site
  const alarmsKnown = alarms.sources.some((s) => s.state === "ok" || s.state === "lost");
  const alarmsLost = alarms.sources.filter((s) => s.state === "lost").map((s) => s.name);
  const alarmsOff = alarms.sources.filter((s) => s.state === "none").map((s) => s.name);
  // each source with no answer since the page opened, as the alarm bar names it (TOSSI Agents' 503: no link, not connected)
  const offText = alarmsOff
    .map((n) => (n === "TOSSI Agents" && notConnected ? "TOSSI Agents not connected" : n === "TOSSI RAN" && ranToken ? "TOSSI RAN needs its access token" : `${n} not answering since the page opened`))
    .join(", ");
  const lostText = alarmsLost.map((n) => (n === "TOSSI RAN" && ranToken ? "TOSSI RAN refuses this browser's access token" : `${n} not answering`)).join(", ");
  const alarmHours = alarmsKnown
    ? { raised: buckets(alarms.list.map((a) => a.raised), 24, 3600e3, now), cleared: buckets(alarms.list.map((a) => a.cleared), 24, 3600e3, now) }
    : null;
  const nfRowsOnly = rows ? rows.filter(isNf) : null;           // network functions only (not MongoDB, Kafka, helpers)
  const fnOk = nfRowsOnly ? nfRowsOnly.filter((r) => r.state === "ok").length : null;
  const worstSev = SEVERITIES.find((s) => alarms.count[s] > 0);
  // UEs and traffic from the RAN backend when it answers (what RAN overview shows), else the DU agent's readings
  const duUes = pick(duR, "UES connected");
  const duDl = pick(duR, "DL throughput mbps");
  const ueCount = ranLiveUes ? ranLiveUes.length : duUes && duUes.value !== null ? duUes.value : null;
  const dlNow = ranLiveUes ? ranLiveUes.reduce((s, u) => s + (u.metrics.dl_brate ?? 0), 0) / 1e6 : duDl && duDl.value !== null ? duDl.value : null;
  const ranSource = ranLiveUes ? "the TOSSI RAN backend, now" : duUes ? `the DU agent${duUes.fresh ? "" : ", last known"}` : "";
  const mcCounters: McCounter[] = [
    {
      key: "alarms",
      label: alarms.active.length === 1 ? "active alarm" : "active alarms",
      // with no source heard yet, the active alarms are the NMS's own "not answering" ones: counted, as the alarm bar does
      value: alarmsKnown || alarms.active.length ? alarms.active.length : null,
      // X.733: critical and major are service down or degraded; minor may degrade it. None is green only when every
      // source answered: one not connected is not covered.
      tone:
        worstSev === "critical" || worstSev === "major" ? "danger" : worstSev === "minor" ? "warn" : alarmsKnown && !alarmsLost.length && !alarmsOff.length && !alarms.active.length ? "ok" : "none",
      stale: alarmsLost.length > 0,
      href: "/alarms",
      title:
        alarmsKnown || alarms.active.length
          ? `${SEVERITIES.map((s) => `${alarms.count[s]} ${s}`).join(", ")}${lostText ? `. ${lostText}` : ""}${offText ? `. ${offText}` : ""}`
          : "No alarm source has answered yet",
    },
    {
      key: "ues",
      label: ueCount === 1 ? "UE connected" : "UEs connected",
      value: ueCount,
      stale: !ranLiveUes && !!duUes && !duUes.fresh,
      href: "/ran/ues",
      title: ranSource ? `From ${ranSource}` : "Not measured: neither the RAN backend nor a DU agent answers",
    },
    {
      key: "dl",
      label: "downlink, all UEs",
      value: dlNow,
      decimals: 1,
      unit: " Mbit/s",
      stale: !ranLiveUes && !!duDl && !duDl.fresh,
      href: "/ran/overview",
      title: ranSource ? `Downlink bitrate summed over the connected UEs, from ${ranSource}` : "Not measured",
    },
    {
      key: "gnb",
      label: gnbCount === 1 ? "gNB on N2" : "gNBs on N2",
      value: gnbMeasured ? gnbCount : null,
      stale: gnbMeasured && !gnbFresh,
      href: "/core/inventory",
      title: gnbMeasured ? (gnbFresh ? "gNBs with an N2 (NGAP) association to the AMF, read on the AMF by TOSSI Agents" : "Last known: the core agents are not reporting") : "Not measured yet",
    },
    {
      key: "nf",
      label: "network functions up",
      value: fnOk,
      of: nfRowsOnly ? nfRowsOnly.length : null,
      tone: nfRowsOnly && fnOk !== null && fnOk < nfRowsOnly.length ? (nfRowsOnly.some((r) => r.state === "bad") ? "danger" : "warn") : "none",
      stale: rowsOld,
      href: "/core/deploy",
      title: rows
        ? [rowsOld ? `Last known: the deploy agent's latest read failed (${(workQ.error as Error).message})` : "", rows.filter((r) => r.state !== "ok").map((r) => r.label).join(", ") || "All running"].filter(Boolean).join("\n")
        : "Not read from the deploy agent",
    },
    {
      key: "wait",
      label: "awaiting action",
      // the change list never read: none waiting is not known ("—"); a count is what the other lists hold
      value: (A && !changesNever) || waitingTotal > 0 ? waitingTotal : null,
      tone: waitingTotal > 0 ? "attn" : "none",
      stale: !!changesUnread,
      title: !A
        ? "TOSSI Agents do not answer: their incidents, changes and approvals are not counted"
        : changesUnread
          ? `TOSSI Agents' change list ${changesUnread.since ? `was last read ${ago(changesUnread.since, now)}` : "cannot be read"} (${changesUnread.why}): a change waiting for approval or paused may be missing`
          : undefined,
      // the Needs you card is left out when nothing waits and nothing is missing
      href: waitingTotal > 0 || changesNever ? "#ov-queue" : undefined,
    },
  ];

  // H2 (operator 2026-12-03: "I don't like the overview at all"): a glance strip (the stacks' state in one line, the
  // numbers an operator watches), the Domains table (every part of the network: its state, what is wrong, what waits,
  // its details), then what runs and how to build the network. What waits for the operator and what happened lately sit
  // in the right-hand pane, beside it. The service path, agents at work and network configuration stay off (2026-11-26).
  const { queueCard, queueWide, activity, path } = (() => {
        const path =
          deployed !== false ? (
            <ServicePath
              key="path"
              diagram={layout === "b" || layout === "glass"}
              loading={deployLoading || agentsPending}
              nodes={[
                {
                  key: "sims",
                  name: "SIMs and UEs",
                  tone: simsEl.tone,
                  word: simsEl.word,
                  short: simsEl.word,
                  why: simsEl.word,
                  causes: [],
                  stale: false,
                  href: "/core/subscribers",
                  n1: { v: sims ? { text: String(sims.length), cls: "", title: "SIMs provisioned in the NMS" } : { text: "—", cls: "is-none", title: simsQ.isError ? "Not read from the NMS backend" : "Reading…" }, l: "SIMs" },
                  n2: ranLiveUes
                    ? { v: { text: String(ranLiveUes.length), cls: "", title: "UEs the TOSSI RAN backend sees connected now" }, l: "UEs connected" }
                    : { v: fmt(pick(duR, "UES connected") ?? pick(cuR, "RRC connected UES"), now), l: "UEs connected" },
                  where: "",
                  whereText: "",
                },
                {
                  ...elRAN,
                  // the gNB count is read from the AMF by a core agent, so it is as fresh as the core agents
                  n1: { v: gnbMeasured ? { text: String(gnbCount), cls: gnbFresh ? "" : "is-stale", title: "gNBs with an N2 association to the AMF" } : { text: "—", cls: "is-none", title: "not measured yet" }, l: gnbCount === 1 ? "gNB on N2" : "gNBs on N2" },
                  n2: { v: fmt(pick(duR, "Cells on air"), now), l: "cells on air" },
                  where: ranServer ? <>on <span className="t-mono">{ranServer}</span></> : "no RAN server",
                  whereText: ranServer ? `on ${ranServer}` : "no RAN server",
                  // a RAN alarm, an incident or a server down opens where it is; otherwise the RAN agents' KPIs
                  href: elRAN.causes[0]?.href ?? elRAN.href,
                },
                {
                  ...elCP,
                  // the UPF is counted under the user plane, so this is the control plane's share of the core functions
                  n1: {
                    v: cpRows ? { text: `${cpOk}/${cpRows.length}`, cls: rowsOld ? "is-stale" : "", title: `${rowsOld ? "Last known: the deploy agent's latest read failed. " : ""}${cpRows.filter((r) => r.state !== "ok").map((r) => r.label).join(", ") || "All running"}` } : { text: "—", cls: "is-none", title: workWhy || "Not read from the deploy agent" },
                    l: "control-plane functions",
                    ls: "CP functions",
                  },
                  n2: { v: fmt(pick(rs(of(CP)), "Registration success rate"), now), l: "registration success" },
                  where: coreServer ? <>on <span className="t-mono">{coreServer}</span></> : "",
                  whereText: coreServer ? `on ${coreServer}` : "",
                  href: elCP.href,
                },
                {
                  ...elUP,
                  n1: { v: fmt(pick(upR, "Active PFCP sessions"), now), l: "PFCP sessions" },
                  n2: { v: fmt(pick(upR, "UPF throughput bps"), now), l: "Mbit/s, DL + UL", ls: "Mbit/s" },
                  where: coreServer ? <>on <span className="t-mono">{coreServer}</span></> : "",
                  whereText: coreServer ? `on ${coreServer}` : "",
                  href: elUP.href,
                },
                {
                  key: "dn",
                  name: "Data network",
                  tone: "none",
                  word: rec?.dnn ? "Configured" : "Not known",
                  short: rec?.dnn ? "Configured" : "Not known",
                  why: rec?.dnn ? "Configured" : "Not known",
                  causes: [],
                  stale: false,
                  href: "/core/deploy",
                  n1: { v: rec?.dnn ? { text: String(rec.dnn), cls: "", title: "DNN", mono: true } : { text: "—", cls: "is-none", title: "Not read from the deploy agent" }, l: "" },
                  n2: { v: rec?.ue_pool ? { text: String(rec.ue_pool), cls: "", title: "UE pool", mono: true } : { text: "—", cls: "is-none", title: "Not read from the deploy agent" }, l: "" },
                  where: "",
                  whereText: "",
                },
              ]}
              links={[lkUu, lkN2, lkN4, lkN6]}
              now={now}
            />
          ) : null;
        const queueCard = (
          <NeedsYou
            key="q"
            lean={layout === "b" || layout === "glass"}
            items={queue}
            total={waitingTotal}
            counts={qCounts}
            pending={agentsPending}
            offline={notConnected ? "not connected" : agentsDown ? "not answering" : null}
            unread={changesNever}
            checked={updatedIso ? agoNow(updatedIso, now) : ""}
            primary={!showGetStarted}
          />
        );
        const activity = A ? <Activity key="a" journal={A.journal} unread={A.journalUnread} here={here} site={selected ? site : ""} now={now} /> : agentsPending ? <Activity key="a" journal={null} here={here} site="" now={now} /> : null;
        const work = !offline ? (
          <AgentsAtWork
            key="w"
            incidents={A ? A.incidents.filter((i) => here(i.target)) : null}
            site={selected ? site : ""}
            now={now}
            waiting={live ? qCounts.incidents : 0}
          />
        ) : null;
        const config = (
          <NetworkConfig
            key="c"
            loading={deployLoading || (targetsQ.isPending && !core)}
            core={core}
            more={cores.length - 1}
            rec={rec}
            targetsFailed={targetsQ.isError}
            slices={slicesQ.isError ? null : slices}
            plmn={plmn}
            tacs={tacs}
            sims={sims ? sims.length : simsQ.isError ? null : undefined}
            gnb={gnbMeasured ? A?.gnb?.list ?? [] : null}
            ranStacks={ranStacks}
          />
        );
        const queueWide = layout === "c" ? (
          <NeedsYou
            key="qw"
            wide
            items={queue}
            total={waitingTotal}
            counts={qCounts}
            pending={agentsPending}
            offline={notConnected ? "not connected" : agentsDown ? "not answering" : null}
            unread={changesNever}
            checked={updatedIso ? agoNow(updatedIso, now) : ""}
            primary={!showGetStarted}
          />
        ) : null;
        void work; void config;
        return { queueCard, queueWide, activity, path };
  })();
  const byKey = (k: string) => mcCounters.find((c) => c.key === k);
  // two levels of numbers: what the operator acts on (alarms, what waits, core functions, UEs), then the rest
  const glanceMain = [byKey("alarms"), byKey("wait"), byKey("nf"), byKey("ues")].filter((c): c is McCounter => !!c);
  const glanceMore = [
    stacksSum.healthy,
    // the core's own count of connected gNBs; the core agents' N2 count when the core status does not answer
    stacksSum.gnbs.value === null ? byKey("gnb") ?? stacksSum.gnbs : stacksSum.gnbs,
    stacksSum.sessions,
    byKey("dl"),
  ].filter((c): c is McCounter => !!c);
  const doms = domRowsOf(sections, domainRows);

  if (layout === "a" || layout === "b" || layout === "c" || layout === "glass") {
    const siteChip = selected && (
      <button
        type="button"
        className="t-chipbtn is-on"
        onClick={() => setSite(ALL_SITES)}
        aria-label={`Lists show ${site} only. Show all sites`}
        title="Activity and the agents' work are filtered. Health and actions stay network-wide."
      >
        {site}
        <Icon.x size={12} />
      </button>
    );
    const waitParts = [
      qCounts.incidents ? plural(qCounts.incidents, "incident") : "",
      qCounts.changes ? plural(qCounts.changes, "change") : "",
      qCounts.approvals ? plural(qCounts.approvals, "approval") : "",
      qCounts.ran ? plural(qCounts.ran, "RAN decision") : "",
      qCounts.models ? plural(qCounts.models, "model") : "",
    ].filter(Boolean).join(" · ");
    const gnbC = stacksSum.gnbs.value === null ? byKey("gnb") ?? stacksSum.gnbs : stacksSum.gnbs;
    type KpiIn = { c: McCounter | undefined; sub: ReactNode };
    const kpis = ([
      { c: byKey("alarms"), sub: <SevSplit count={alarms.count} /> },
      { c: byKey("wait"), sub: waitParts ? <span title={waitParts}>{waitParts}</span> : "Nothing waiting" },
      { c: byKey("nf"), sub: rows && fnOk !== null && nfRowsOnly && fnOk < nfRowsOnly.length ? `Down: ${nfRowsOnly.filter((r) => r.state !== "ok").map((r) => r.label).join(", ")}` : coreServer ? `On ${coreServer}` : "" },
      { c: byKey("ues"), sub: ranLiveUes ? "Read from TOSSI RAN" : ranSource ? "Read from the DU agent" : "" },
      { c: gnbC && { ...gnbC, label: gnbC.value === 1 ? "gNB on N2" : "gNBs on N2" }, sub: "Associated with the AMF" },
      { c: stacksSum.sessions, sub: "Read from the core" },
      { c: byKey("dl"), sub: "Downlink, all UEs" },
      { c: stacksSum.healthy, sub: "Deployed by this NMS" },
    ] as KpiIn[]).filter((x): x is { c: McCounter; sub: ReactNode } => !!x.c);
    // the downlink figure's label is its context line: the tile says the measure
    const kpiList = kpis.map((x) => (x.c.key === "dl" ? { ...x, c: { ...x.c, label: "throughput" } } : x));
    const fresh = (
      <Freshness status={aq.status} updatedAt={aq.dataUpdatedAt} pending={agentsPending} lastReport={latest(dom.map((a) => a.lastSeen))} tone={agentsSec.tone} silent={silent.length} />
    );
    const status = (compact?: boolean) => (
      <StatusHead v={verdict} waitingTotal={waitingTotal} nothingWaits={!!A && live && !changesNever && waitingTotal === 0} stacks={stacksSum.title} fresh={fresh} compact={compact} />
    );
    const banner = (
      <Banner
        stale={aq.isError && !!A ? { when: updatedIso ? ago(updatedIso, now) : "a while ago", retry: retryAgents } : null}
        deploying={deploying ? busyOn : null}
        failed={statusQ.data?.last?.ok === false ? { on: core?.name ?? statusTarget ?? "", why: statusQ.data.last.why ?? "no reason given" } : null}
      />
    );
    // with no core here the stacks that do run (RAN, SMO, Near-RT RIC, xApps) are still shown (operator 2026-12-01)
    const running = <RunningStacks core={deployed === true ? { server: coreServer, parts: rows ? rows.map((r) => ({ name: r.label, state: r.state })) : null } : null} />;
    const setup = <Setup compact deploying={deploying ? busyOn : null} coreOn={deployed === true ? coreServer || "this server" : ""} servers={servers.length} />;
    // the Running fold's line: the core's parts, as the Running card counts them
    const runningSum =
      deployed === true
        ? `TOSSI Core on ${coreServer || "this server"}${rows ? `, ${rows.filter((r) => r.state === "ok").length} of ${rows.length} parts running` : ""}`
        : "Stacks deployed by this NMS, monitored by TOSSI Agents";
    const trends = (row?: boolean) => <Trends alarms={alarmHours} incidents={hours} row={row} />;
    // ?v=glass: each pane of B on Liquid Glass; B itself renders the node as it is
    const pane = (node: ReactNode, hero?: boolean) => (layout === "glass" ? <GlassPane hero={hero}>{node}</GlassPane> : node);
    return (
      <>
        {/* ?v=glass: layout B on Liquid Glass over a photograph (./glass.tsx, styles/_overview-glass.scss) */}
        {layout === "glass" && <GlassBackdrop />}
        <PageHead title="Overview" actions={siteChip || undefined} />
        {banner}
        {layout === "a" && (
          <div className="t-ov3 t-ov3--a">
            {status()}
            <KpiBand list={kpiList} />
            <div className="t-ov3__split">
              <div className="t-ov3__main">
                <Domains list={doms} fold />
                {trends(true)}
                {running}
                {setup}
              </div>
              <aside className="t-ov3__rail" aria-label="Action required and recent activity">
                {queueCard}
                {activity}
              </aside>
            </div>
          </div>
        )}
        {(layout === "b" || layout === "glass") && (
          <div className={`t-ov3 t-ov3--b${layout === "glass" ? " t-ov3--glass" : ""}`}>
            {pane(
              <Summary
                v={verdict}
                fresh={fresh}
                stacks={stacksSum.title}
                sev={alarms.count}
                path={path}
                ledger={[
                  byKey("alarms"),
                  byKey("wait"),
                  byKey("nf"),
                  byKey("dl") && { ...byKey("dl")!, label: "downlink", unit: " Mbit/s" },
                  stacksSum.sessions,
                  stacksSum.healthy,
                ].filter((c): c is McCounter => !!c)}
              />,
              true,
            )}
            <div className="t-ov3__cols2">
              {pane(<DomainsLean list={doms} />)}
              <div className="t-ov3__stack">
                {pane(queueCard)}
                {pane(activity)}
              </div>
            </div>
            {pane(trends(true))}
            {pane(
              <div className="t-ovb-folds">
                {running && (
                  <Fold title="Running" summary={runningSum}>
                    {running}
                  </Fold>
                )}
                <Fold title="Network deployment" summary={deployed === true ? <PlanLine /> : "Deploy the 5G network and configure supporting services"}>
                  {setup}
                </Fold>
              </div>,
            )}
          </div>
        )}
        {layout === "c" && (
          <div className="t-ov3 t-ov3--c">
            <aside className="t-ov3__health" aria-label="Network health">
              {status(true)}
              <KpiBand list={kpiList} vertical />
              <DomainList list={doms} />
            </aside>
            <div className="t-ov3__work">
              {queueWide}
              {trends(true)}
              {activity}
              {running}
              {setup}
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <PageHead
        title="Overview"
        actions={
          <>
            {selected && (
              <button
                type="button"
                className="t-chipbtn is-on"
                onClick={() => setSite(ALL_SITES)}
                aria-label={`Lists show ${site} only. Show all sites`}
                title="Activity and the agents' work are filtered. Health and actions stay network-wide."
              >
                {site}
                <Icon.x size={12} />
              </button>
            )}
          </>
        }
      />

      <Banner
        stale={aq.isError && !!A ? { when: updatedIso ? ago(updatedIso, now) : "a while ago", retry: retryAgents } : null}
        deploying={deploying ? busyOn : null}
        failed={statusQ.data?.last?.ok === false ? { on: core?.name ?? statusTarget ?? "", why: statusQ.data.last.why ?? "no reason given" } : null}
      />

      <div className="t-ov2">
        <div className="t-ov2__main">
          <section className={`t-ov2-glance t-ov2-glance--${verdict.tone}`} aria-labelledby="ov-glance-h">
            <h2 className="u-off-screen" id="ov-glance-h">
              Network at a glance
            </h2>
            <div className="t-ov2-glance__head">
              <div className="t-ov2-glance__verdict">
                <Verdict v={verdict} waitingTotal={waitingTotal} nothingWaits={!!A && live && !changesNever && waitingTotal === 0} />
              </div>
              <span className="t-ov2-glance__fresh">
                <Freshness
                  status={aq.status}
                  updatedAt={aq.dataUpdatedAt}
                  pending={agentsPending}
                  lastReport={latest(dom.map((a) => a.lastSeen))}
                  tone={agentsSec.tone}
                  silent={silent.length}
                />
              </span>
            </div>
            <p className="t-ov2-glance__stacks">
              <b>Stacks</b> {stacksSum.title}
            </p>
            <div className="t-ov2-glance__counts">
              {glanceMain.map((c) => (
                <Counter key={c.key} c={c} />
              ))}
            </div>
            <div className="t-ov2-glance__more">
              {glanceMore.map((c) => (
                <Counter key={c.key} c={c} />
              ))}
            </div>
          </section>

          <Domains list={doms} />

          {/* one level down: what runs, part by part, and building the network (a starting point) */}
          <div className="t-ov2__lower">
            {deployed !== false && <RunningStacks core={deployed === true ? { server: coreServer, parts: rows ? rows.map((r) => ({ name: r.label, state: r.state })) : null } : null} />}
            <Setup deploying={deploying ? busyOn : null} coreOn={deployed === true ? coreServer || "this server" : ""} servers={servers.length} />
          </div>
        </div>
        <aside className="t-ov2__rail" aria-label="Action required and recent activity">
          {queueCard}
          {activity}
        </aside>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ blocks

// ------------------------------------------------------------------ the 2026-12-04 layouts' blocks (?v=a|b|c)

/** B's head (2026-12-04, "only what is necessary at first glance"): the verdict, its causes, the five figures watched,
 *  and the rest of the figures on one quiet line. Everything else is a click away. */
/** "a, b and c" */
// a figure the ledger has no value for is named on the "Not measured" line, as a noun
const known = (c: McCounter) => c.value !== null && c.value !== undefined;
const UNMEASURED: Record<string, string> = { healthy: "stack health" };
// the agents' texts join their details with a middle dot: on the page they read as a list
const dots = (t: string) => t.replace(/ · /g, ", ");
const andList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** B's hero (2026-12-04, frontend-design pass): the network's state in one sentence, its causes, a ledger of the
 *  figures that span the network, and the service path, whose nodes carry each part's own figures */
function Summary({ v, fresh, ledger, sev, stacks, path }: { v: VerdictModel; fresh: ReactNode; ledger: McCounter[]; sev: Record<string, number>; stacks: string; path: ReactNode }) {
  const MAX = 3;
  const extra = v.causes.length - MAX + v.more;
  const muted = [v.note, ...v.notes.map((n) => n.text), v.last ? `Last known: ${v.last}` : ""].filter(Boolean);
  const sevText = andList(SEVERITIES.filter((x) => sev[x] > 0).map((x) => `${sev[x]} ${SEVERITY_LABEL[x].toLowerCase()}`));
  const unmeasured = ledger.filter((c) => !known(c));
  return (
    <section className={`t-ovb-sum t-ovb-sum--${v.loading ? "idle" : v.tone}`} aria-labelledby="ovb-sum-h">
      <div className="t-ovb-sum__status">
        <div className="t-ovb-sum__top">
          <h2 className="t-ovb-sum__head" id="ovb-sum-h" role="status">
            <i className="t-ovb-dot" aria-hidden />
            {v.loading ? "Reading the network's state…" : v.head}
          </h2>
          <span className="t-ovb-sum__fresh">{fresh}</span>
        </div>
        {!v.loading && (v.causes.length > 0 || muted.length > 0) && (
          <ul className="t-ovb-sum__causes">
            {v.causes.slice(0, MAX).map((c) => (
              <li key={c.key}>
                <Link href={c.href}>
                  {/* the hidden ":" and space make it read (aloud, and by the copilot) "TOSSI Core: SMF ...", never "TOSSI CoreSMF ..." */}
                  <span className="t-ovb-sum__where">{c.label}<span className="t-readsep">{":\u00a0"}</span></span>
                  {upperFirst(dots(c.text))}
                </Link>
              </li>
            ))}
            {extra > 0 && <li className="is-muted">{plural(extra, "more cause")}</li>}
            {muted.length > 0 && <li className="is-muted">{muted.join(". ")}</li>}
          </ul>
        )}
        <ul className="t-ovb-ledger" aria-label="Network-wide figures">
          {ledger.filter(known).map((c) => {
            const label = c.label;
            const n = c.decimals ? (c.value as number).toFixed(c.decimals) : String(c.value);
            const title = c.key === "healthy" ? [stacks, c.title].filter(Boolean).join("\n") : c.title;
            const body = (
              <>
                <b>{n}</b>
                {c.of != null && <> of {c.of}</>}
                {c.unit ? ` ${c.unit.trim()} ` : " "}
                {label}
                {c.key === "alarms" && sevText && <span className="t-ovb-ledger__sub"> ({sevText})</span>}
                {c.stale && <span className="t-ovb-ledger__sub"> (last known)</span>}
              </>
            );
            return (
              <li key={c.key} className={`is-${c.tone ?? "none"}`}>
                {c.href ? (
                  <Link href={c.href} title={title}>
                    {body}
                  </Link>
                ) : (
                  <span title={title}>{body}</span>
                )}
              </li>
            );
          })}
        </ul>
        {unmeasured.length > 0 && (
          <p className="t-ovb-ledger__unmeasured" title={unmeasured.map((c) => c.title).filter(Boolean).join("\n") || undefined}>
            Not measured: {andList(unmeasured.map((c) => UNMEASURED[c.key] ?? c.label))}
          </p>
        )}
      </div>
      {path}
    </section>
  );
}

/** B's domains: one line each (state, the problem, what waits); its details open in place; the quiet ones on one line */
function DomainsLean({ list }: { list: DomRow[] }) {
  const [open, setOpen] = useState("");
  const loud = list.filter((r) => (r.tone !== "idle" && r.tone !== "none") || r.attention || r.live?.details);
  const quiet = list.filter((r) => !loud.includes(r));
  const rank = (r: DomRow) => (r.tone === "danger" ? 0 : r.tone === "warn" ? 1 : r.tone === "info" ? 2 : 3);
  const rows = [...loud].sort((a, b) => rank(a) - rank(b));
  const problems = list.filter((r) => r.tone === "danger" || r.tone === "warn").length;
  const byWhy = new Map<string, DomRow[]>();
  for (const r of quiet) byWhy.set(r.word, [...(byWhy.get(r.word) ?? []), r]);
  return (
    <Card className="t-ovb-card t-ovb-doms">
      <CardHead title={<span role="heading" aria-level={2}>Domains</span>} meta={problems ? `${problems} of ${list.length} need attention` : `${list.length}`} />
      <ul className="t-ovb-doms__list">
        {rows.map((r) => {
          const isOpen = open === r.key;
          const id = `ovb-dom-${r.key}`;
          const bad = r.tone === "danger" || r.tone === "warn";
          return (
            <li key={r.key} className={`t-ovb-dom is-${r.tone}${isOpen ? " is-open" : ""}${r.stale ? " is-stale" : ""}`}>
              <button type="button" className="t-ovb-dom__row" aria-expanded={isOpen} aria-controls={id} onClick={() => setOpen(isOpen ? "" : r.key)} title={r.title}>
                <span className="t-ovb-dom__name">{r.name}</span>
                <span className="t-ovb-dom__state">
                  <i className="t-ovb-dot" aria-hidden />
                  {r.loading ? "Reading…" : r.word}
                </span>
                <span className="t-ovb-dom__issue">{bad && r.cause ? brief(r.cause.text) : ""}</span>
                <span className="t-ovb-dom__wait">{r.attention ? r.attention.text : ""}</span>
                <Icon.chevronDown size={14} className="t-ovb-dom__chev" />
              </button>
              {isOpen && (
                <div className="t-ovb-dom__more" id={id}>
                  {r.cause && <p className="t-ovb-dom__cause" title={r.cause.title}>{dots(r.cause.text)}</p>}
                  {r.facts.length > 0 && (
                    <p>
                      {r.facts.map((x, i) => (
                        <span key={i} className="t-ovb-dom__fact">
                          {x.node}
                        </span>
                      ))}
                    </p>
                  )}
                  {r.live && (
                    <p>
                      <span className="t-ovb-dom__k">{r.live.key === "services" ? "Services" : "Direct check"}</span> {r.live.line}
                    </p>
                  )}
                  {r.live?.bad.map((b) => (
                    <p key={b} className="is-bad">
                      {b}
                    </p>
                  ))}
                  {r.live?.details && <div className="t-corefw__detail">{r.live.details}</div>}
                  <Link href={r.href} className="t-ovb-dom__open">
                    Open {pageOf(r.href)}
                  </Link>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {quiet.length > 0 && (
        <div className="t-ovb-doms__quiet">
          {Array.from(byWhy.entries()).map(([word, rs]) => (
            <p key={word}>
              <span className="t-ovb-dom__k">{word}</span>
              <span>
                {rs.map((r, i) => (
                  <Fragment key={r.key}>
                    {i > 0 && (i === rs.length - 1 ? " and " : ", ")}
                    <Link href={r.href} title={[r.name, r.live?.line].filter(Boolean).join(": ")}>
                      {r.name}
                    </Link>
                  </Fragment>
                ))}
                {/* the agents' line, when it says something: "—" (nothing read) is not shown */}
                {/[a-z0-9]/i.test(rs[0].live?.line ?? "") && <span className="t-ovb-doms__why">{`. ${upperFirst(rs[0].live!.line.replace(/\.$/, ""))}.`}</span>}
              </span>
            </p>
          ))}
        </div>
      )}
    </Card>
  );
}

/** a section that is rarely needed at a glance: its title and one line, opened on demand */
function Fold({ title, summary, children }: { title: string; summary: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = `ovb-fold-${title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <section className={`t-ovb-fold${open ? " is-open" : ""}`}>
      <h2 className="t-ovb-fold__h">
      <button type="button" className="t-ovb-fold__head" aria-expanded={open} aria-controls={id} onClick={() => setOpen((x) => !x)}>
        <span className="t-ovb-fold__title">{title}</span>
        <span className="t-ovb-fold__sum">{summary}</span>
        <span className="t-ovb-fold__act">
          {open ? "Hide" : "Show"}
          <Icon.chevronDown size={14} aria-hidden />
        </span>
      </button>
      </h2>
      {open && (
        <div className="t-ovb-fold__body" id={id}>
          {children}
        </div>
      )}
    </section>
  );
}

/** the page's one status voice: the verdict, its causes one per line, how fresh it is, and what waits */
function StatusHead({ v, waitingTotal, nothingWaits, stacks, fresh, compact }: { v: VerdictModel; waitingTotal: number; nothingWaits: boolean; stacks: string; fresh: ReactNode; compact?: boolean }) {
  const I = TONE_ICON[v.tone];
  return (
    <section className={`t-ov3-status t-ov3-status--${v.loading ? "idle" : v.tone}${compact ? " is-compact" : ""}`} aria-labelledby="ov3-status-h">
      <div className="t-ov3-status__top">
        <span className="t-ov3-status__eyebrow" id="ov3-status-h">Network status</span>
        <span className="t-ov3-status__fresh">{fresh}</span>
      </div>
      {v.loading ? (
        <div aria-busy="true">
          <span className="t-ov-skel t-ov-skel--head" />
          <span className="t-ov-skel t-ov-skel--short" style={{ marginTop: 8, maxWidth: 360 }} />
          <span className="u-off-screen">Loading</span>
        </div>
      ) : (
        <>
          <p className="t-ov3-status__head" role="status">
            <I size={22} width={2.4} className="t-ov3-status__icon" />
            <span>{v.head}</span>
          </p>
          {(v.causes.length > 0 || v.notes.length > 0 || v.note || v.last) && (
            <ul className="t-ov3-status__causes">
              {v.causes.map((c) => (
                <li key={c.key}>
                  <Link href={c.href}>
                    <b>{c.label}<span className="t-readsep">{":\u00a0"}</span></b>
                    <span>{c.text}</span>
                    <Icon.chevronRight size={14} />
                  </Link>
                </li>
              ))}
              {v.more > 0 && <li className="is-muted">+{v.more} more</li>}
              {v.note && <li className="is-muted">{v.note}</li>}
              {v.notes.map((n) => (
                <li key={n.key} className="is-muted">
                  {n.href ? <Link href={n.href}>{n.text}</Link> : n.text}
                </li>
              ))}
              {v.last && <li className="is-muted">Last known: {v.last}</li>}
            </ul>
          )}
        </>
      )}
      <div className="t-ov3-status__foot">
        <span>
          <b>Stacks</b> {stacks}
        </span>
        {waitingTotal > 0 ? (
          <a href="#ov-queue" className="t-ov3-status__wait" aria-label={`${waitingTotal} ${waitingTotal === 1 ? "item" : "items"} awaiting action. Go to Action required`}>
            <Icon.bell size={14} width={2.4} />
            {waitingTotal} awaiting action
          </a>
        ) : nothingWaits ? (
          <span className="t-ov3-status__none">No pending actions</span>
        ) : null}
      </div>
    </section>
  );
}

/** one figure: label, value, one line of context; a missing value says why in its title */
function Kpi({ c, sub }: { c: McCounter; sub?: ReactNode }) {
  const shown = c.text ?? (c.value === null || c.value === undefined ? null : c.decimals ? c.value.toFixed(c.decimals) : String(c.value));
  const body = (
    <>
      <span className="t-ov3-kpi__label">{/^gNB/.test(c.label) ? c.label : upperFirst(c.label)}</span>
      <span className="t-ov3-kpi__value">
        {c.tone === "attn" && !!c.value && <Icon.bell size={18} width={2.4} />}
        {shown ?? "—"}
        {shown !== null && c.of != null && <span className="t-ov3-kpi__unit">of {c.of}</span>}
        {shown !== null && c.unit && <span className="t-ov3-kpi__unit">{c.unit.trim()}</span>}
      </span>
      <span className="t-ov3-kpi__sub">
        {c.stale ? "Last known" : shown === null ? "Not measured" : sub}
      </span>
    </>
  );
  const cls = `t-ov3-kpi is-${c.tone ?? "none"}${c.stale ? " is-stale" : ""}`;
  return c.href ? (
    <Link href={c.href} className={cls} title={c.title}>
      {body}
    </Link>
  ) : (
    <div className={cls} title={c.title}>
      {body}
    </div>
  );
}

function KpiBand({ list, vertical }: { list: { c: McCounter; sub?: ReactNode }[]; vertical?: boolean }) {
  return (
    <section className={`t-ov3-kpis${vertical ? " is-vertical" : ""}`} aria-label="Key figures">
      {list.map((x) => (
        <Kpi key={x.c.key} c={x.c} sub={x.sub} />
      ))}
    </section>
  );
}

/** the alarm figure's context: how many of each severity */
function SevSplit({ count }: { count: Record<string, number> }) {
  const xs = SEVERITIES.filter((s) => count[s] > 0);
  if (!xs.length) return <>None active</>;
  return (
    <span className="t-ov3-sev">
      {xs.map((s) => (
        <span key={s} className={`t-ov3-sev__i is-${s}`}>
          <i />
          {count[s]} {SEVERITY_LABEL[s].toLowerCase()}
        </span>
      ))}
    </span>
  );
}

/** the domains as a short list (layouts B and C): state, what is wrong, what waits; the quiet ones folded */
function DomainList({ list }: { list: DomRow[] }) {
  const loud = list.filter((r) => r.tone !== "idle" && r.tone !== "none" || r.attention || r.live?.details);
  const quiet = list.filter((r) => !loud.includes(r));
  const problems = list.filter((r) => r.tone === "danger" || r.tone === "warn").length;
  return (
    <Card className="t-ov3-doms">
      <CardHead title={<span role="heading" aria-level={2}>Domains</span>} meta={[`${list.length}`, problems ? `${problems} with a problem` : ""].filter(Boolean).join(" · ")} />
      <ul className="t-ov3-doms__list">
        {loud.map((r) => {
          const I = Icon[r.icon];
          const S = TONE_ICON[r.tone];
          const line = r.cause ? brief(r.cause.text) : r.facts.map((x) => x.text).join(" · ") || r.live?.line || "";
          const sub = r.cause ? r.facts.map((x) => x.text).join(" · ") : "";
          return (
            <li key={r.key}>
              <Link href={r.href} className={`t-ov3-dom is-${r.tone}${r.stale ? " is-stale" : ""}`} title={[r.title, r.cause?.title ?? r.cause?.text, r.live ? `${r.live.key === "services" ? "Services" : "Direct check"}: ${r.live.line}` : "", ...(r.live?.bad ?? [])].filter(Boolean).join("\n")}>
                <span className="t-ov3-dom__name">
                  <I size={16} />
                  {r.name}
                </span>
                <span className="t-ov3-dom__state">
                  {!r.loading && <S size={14} width={2.4} />}
                  {r.word}
                </span>
                <span className="t-ov3-dom__line">
                  <span className={r.cause ? "is-cause" : undefined}>{line}</span>
                  {sub && <span className="t-ov3-dom__sub">{sub}</span>}
                  {r.live && (r.cause || r.facts.length > 0) && (
                    <span className="t-ov3-dom__sub">
                      {r.live.key === "services" ? "Services" : "Direct check"}: {r.live.line}
                    </span>
                  )}
                  {r.live?.bad.map((b) => (
                    <span key={b} className="t-ov3-dom__sub is-bad">
                      {b}
                    </span>
                  ))}
                </span>
                {r.attention && (
                  <span className="t-ov3-dom__wait">
                    <Icon.bell size={12} width={2.4} />
                    {r.attention.text}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
      {quiet.length > 0 && (
        <div className="t-ov3-doms__quiet">
          <FoldedRows rows={quiet} />
        </div>
      )}
    </Card>
  );
}

/** the last 24 hours by the hour: alarms from every source and the agents' incidents */
function Trends({ alarms, incidents, row }: { alarms: { raised: number[]; cleared: number[] } | null; incidents: { opened: number[]; resolved: number[] } | null; row?: boolean }) {
  return (
    <Card className={`t-ov3-trends${row ? " is-row" : ""}`}>
      <CardHead title={<span role="heading" aria-level={2}>Last 24 hours</span>} meta={`Per hour, times in ${zoneOf()}`} actions={<span className="t-ov-links"><Link href="/alarms">Alarms</Link><Link href="/agents/incidents">Incidents</Link></span>} />
      <div className="t-ov3-trends__charts">
        {alarms ? <ConBars title="Alarms, every source" a={alarms.raised} aName="raised" b={alarms.cleared} bName="cleared" /> : <p className="t-ov3-trends__none">Alarms: no source has answered yet</p>}
        {incidents ? <ConBars title="Incidents" a={incidents.opened} aName="opened" b={incidents.resolved} bName="resolved" /> : <p className="t-ov3-trends__none">Incidents: TOSSI Agents do not answer</p>}
      </div>
    </Card>
  );
}

/**
 * How current the health below is. It follows the newest agent report, not the NMS poll: the NMS can ask every 5 s
 * while every agent has been silent for an hour. The poll time stays in the title. Its own clock, so only it
 * re-renders every second.
 */
function Freshness({ status, updatedAt, pending, lastReport, tone, silent }: { status: string; updatedAt: number; pending: boolean; lastReport?: string; tone: T; silent: number }) {
  const now = useNow(1000);
  if (pending) return <span className="t-ov-live">Connecting to TOSSI Agents…</span>;
  if (!updatedAt) return null;
  const iso = new Date(updatedAt).toISOString();
  const title = `Last answer from TOSSI Agents: ${stampZ(updatedAt)}${lastReport ? `\nNewest agent report: ${stampZ(lastReport)}` : ""}`;
  if (status !== "success")
    return (
      <span className="t-ov-live is-stale" title={title}>
        Not updated for {ago(iso, now).replace(/ ago$/, "")}
      </span>
    );
  if (!lastReport) return <span className="t-ov-live" title={title}>Checked {agoNow(iso, now)}</span>;
  if (tone === "danger")
    return (
      <span className="t-ov-live is-stale" title={title}>
        Agents silent for {ago(lastReport, now).replace(/ ago$/, "")}
      </span>
    );
  // degraded with every agent reporting (one of their lists not read): the reports themselves are current
  const someSilent = tone === "warn" && silent > 0;
  return (
    <span className={`t-ov-live${someSilent ? " is-stale" : ""}`} title={title}>
      Agents reported {agoNow(lastReport, now)}
      {someSilent && `, ${silent} silent`}
    </span>
  );
}

function Banner({ stale, deploying, failed }: { stale: { when: string; retry: () => void } | null; deploying: string | null; failed: { on: string; why: string } | null }) {
  if (stale)
    return (
      <div className="t-banner t-banner--warn t-ov-banner">
        <Icon.info size={16} />
        {/* only the fixed sentence is announced; the time ticks, so it stays outside the alert */}
        <span style={{ flex: 1, minWidth: 0 }}>
          <span role="alert">TOSSI Agents stopped answering.</span> Last answer {stale.when}; everything from them below is from then.
        </span>
        <button type="button" className="t-btn t-btn--sm" onClick={stale.retry}>
          Retry
        </button>
      </div>
    );
  if (deploying !== null)
    return (
      <div className="t-banner t-ov-banner" role="status">
        <Icon.bolt size={16} />
        <span style={{ flex: 1, minWidth: 0 }}>
          Deploying TOSSI Core on <span className="t-mono">{deploying}</span>. Core functions may restart until it finishes.
        </span>
        <Link href="/core/deploy">Open Deploy</Link>
      </div>
    );
  if (failed)
    return (
      <div className="t-banner t-banner--down t-ov-banner" role="alert">
        <Icon.x size={16} />
        <span style={{ flex: 1, minWidth: 0 }}>
          The last deploy on <span className="t-mono">{failed.on}</span> stopped: {failed.why}.
        </span>
        <Link href="/core/deploy">Open Deploy</Link>
      </div>
    );
  return null;
}

type VerdictModel = {
  loading: boolean;
  tone: T;
  head: string;
  causes: { key: string; label: string; text: string; href: string }[];
  more: number;
  last: string;
  note: string;
  notes: { key: string; text: string; href?: string }[];
};
function Verdict({ v, waitingTotal, nothingWaits }: { v: VerdictModel; waitingTotal: number; nothingWaits: boolean }) {
  if (v.loading)
    return (
      <div className="t-ov-verdict t-ov-verdict--idle" aria-busy="true">
        <div className="t-ov-verdict__main">
          <span />
          <span className="t-ov-skel t-ov-skel--head" />
          <span />
          <span className="t-ov-skel t-ov-skel--short" style={{ marginTop: 4, maxWidth: 360 }} />
          <span className="u-off-screen">Loading</span>
        </div>
      </div>
    );
  const I = TONE_ICON[v.tone];
  // one line of reasons: the causes (links), then muted notes, the healthy summary, the last known state and the queue
  const bits: ReactNode[] = [
    ...v.causes.map((c) => (
      <Link key={c.key} href={c.href}>
        {c.label}: {c.text}
      </Link>
    )),
    ...(v.more > 0 ? [<span key="more">+{v.more} more</span>] : []),
    ...(v.note ? [<span key="note" className={v.causes.length ? "t-ov-verdict__last" : undefined}>{v.note}</span>] : []),
    ...v.notes.map((n) =>
      n.href ? (
        <Link key={n.key} href={n.href} className="t-ov-verdict__muted">
          {n.text}
        </Link>
      ) : (
        <span key={n.key} className="t-ov-verdict__last">
          {n.text}
        </span>
      ),
    ),
    ...(v.last ? [<span key="last" className="t-ov-verdict__last">last known: {v.last}</span>] : []),
    ...(nothingWaits ? [<span key="nw" className="t-ov-verdict__last">No pending actions</span>] : []),
  ];
  return (
    <div className={`t-ov-verdict t-ov-verdict--${v.tone}`}>
      <div className="t-ov-verdict__main">
        <I size={20} width={2.4} className="t-ov-verdict__icon" />
        <p className="t-ov-verdict__head" role="status">
          {v.head}
        </p>
        {bits.length > 0 && (
          <div className="t-ov-verdict__causes">
            {bits.map((b, i) => (
              <span key={i} className="t-ov-verdict__bit">
                {/* a no-break space before the dot keeps it at the end of a line, never at the start of the next */}
                {i > 0 && <span className="t-ov-verdict__sep">{" · "}</span>}
                {b}
              </span>
            ))}
          </div>
        )}
      </div>
      {waitingTotal > 0 && (
        <div className="t-ov-verdict__acts">
          <a href="#ov-queue" aria-label={`${waitingTotal} ${waitingTotal === 1 ? "item" : "items"} awaiting action. Go to Action required`}>
            <Pill tone="rose">{waitingTotal} awaiting action</Pill>
          </a>
        </div>
      )}
    </div>
  );
}

/** the whole network's tile (Q149, operator 2026-11-30: a wide tile on top): the main Deploy page and its last plan */
function planState(j: { kind?: string; state: string; steps: PlanStep[] } | null | undefined): string {
  if (!j) return "Nothing deployed from here yet";
  const name = (x: PlanStep) => x.part || x.title;
  const real = j.steps.filter((x) => x.id !== "agents" && x.id !== "check");
  const what = j.kind === "destroy" ? "destroy" : "deploy";
  if (j.state === "running") {
    const i = j.steps.findIndex((x) => x.state === "running");
    return `${what === "destroy" ? "Destroying" : "Deploying"} now: step ${i + 1} of ${j.steps.length}${i >= 0 ? ` · ${name(j.steps[i])}` : ""}`;
  }
  const bad = j.steps.filter((x) => x.state === "failed");
  if (bad.length) return `Last ${what} failed in ${bad.map(name).join(", ")}`;
  const ok = Array.from(new Set(real.filter((x) => x.state === "ok").map(name)));
  // a step's part ("TOSSI RAN"); an older job without parts is said by its count, never by its raw step titles
  const parts = real.filter((x) => x.state === "ok" && x.part).map((x) => x.part as string);
  if (j.kind === "destroy") return parts.length ? `Last destroy: ${Array.from(new Set(parts)).join(", ")} taken down` : "Last destroy: done";
  return `Last deploy: everything is deployed${ok.length && parts.length ? ` (${Array.from(new Set(parts)).join(", ")})` : ""}`;
}

/** the deployment fold's line once a network runs: the last plan's outcome, from the Deploy page's own job (none yet:
 *  what the section is for) */
function PlanLine() {
  const job = usePlanJob().data?.job;
  return <>{job ? planState(job) : "Deploy the 5G network and configure supporting services"}</>;
}

function Setup({ deploying, coreOn, servers, compact }: { deploying: string | null; coreOn: string; servers: number; compact?: boolean }) {
  const planJob = usePlanJob().data?.job;
  // where each product runs now (the same reads as the Running section below; one request each, shared)
  const ranQ = useRanPoll<{ running: { server: string; address: string }[] }>("/api/deploy/running", 15000);
  const smoQ = useSmoServers();
  const ricQ = useRicServers();
  const on = (xs: string[]) => (xs.length ? `Running on ${Array.from(new Set(xs)).join(", ")}` : "");
  const upOn = (d?: { servers: { name: string; address?: string; facts?: { phase?: string } }[] }) =>
    (d?.servers ?? []).filter((x) => x.facts?.phase && x.facts.phase !== "idle").map((x) => x.address || x.name);
  const state = (k: string) =>
    k === "core" ? (deploying !== null ? `Deploying on ${deploying}` : coreOn ? `Running on ${coreOn}` : "")
      : k === "ran" ? on((ranQ.data?.running ?? []).map((r) => r.address || norm(r.server)))
      : k === "smo" ? on(upOn(smoQ.data)) : k === "ric" ? on(upOn(ricQ.data)) : "";
  const setups = [
    { key: "servers", name: "Servers", text: servers > 0 ? `${servers} connected` : "Add the servers that host the network", href: "/system/servers" },
    { key: "model", name: "AI model", text: "Language model used by the agents", href: "/system/models" },
    { key: "kb", name: "Knowledge base", text: "3GPP and O-RAN references", href: "/system/knowledge" },
    // Intelligent RAN Apps (Q129, operator 2026-11-29): xApps, dApps and UNMS (the rApps) each open their page
    { key: "xapps", name: "xApps", text: "Apps on the Near-RT RIC", href: "/apps/xapps" },
    { key: "dapps", name: "dApps", text: "Real-time apps beside the DU", href: "/apps/dapps" },
    { key: "unms", name: "UNMS", text: "rApps on the SMO: the unified NMS", href: "/apps/unms" },
  ];
  if (compact) {
    const whole = { key: "whole", name: "End-to-End Network", tag: "Core and RAN in one deployment, with optional SMO, Near-RT RIC and xApps. All parts are configured and interconnected.", href: "/deploy" };
    return (
      <Card className="t-ov3-setup">
        <CardHead title={<span role="heading" aria-level={2}>Network deployment</span>} meta="Deploy the 5G network and configure supporting services" />
        <table className="t-table t-ov3-setup__table">
          <thead>
            <tr>
              <th scope="col">Deployment</th>
              <th scope="col">Status</th>
              <th scope="col"><span className="u-off-screen">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {[whole, ...PRODUCTS].map((p) => {
              const st = p.key === "whole" ? planState(planJob) : state(p.key);
              return (
                <tr key={p.key}>
                  <td>
                    <span className="t-ov3-setup__name">{p.name}</span>
                    <span className="t-ov3-setup__tag">{p.tag}</span>
                  </td>
                  <td className={`t-ov3-setup__state${p.key === "whole" && planJob?.state === "failed" ? " is-bad" : st ? "" : " is-none"}`}>{st || "Not deployed from here"}</td>
                  <td className="t-ov3-setup__go">
                    <Link href={p.href} aria-label={`Deploy ${p.name}`}>
                      Deploy <Icon.chevronRight size={14} />
                    </Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="t-ov3-setup__links" role="list" aria-label="Configure">
          {setups.map((x) => (
            <Link key={x.key} href={x.href} role="listitem" className="t-ov3-setup__link">
              <span className="t-ov3-setup__lname">{x.name}</span>
              <span className="t-ov3-setup__ltext">{x.text}</span>
            </Link>
          ))}
        </div>
      </Card>
    );
  }
  return (
    <Card className="t-ov-setup">
      <CardHead title={<span role="heading" aria-level={2}>Network deployment</span>} meta="Deploy the 5G network and configure supporting services" />
      <div className="t-card__body">
        <Link href="/deploy" className="t-ov-product t-ov-product--whole">
          <span style={{ minWidth: 0 }}>
            <span className="t-ov-product__name">End-to-End Network</span>
            <span className="t-ov-product__tag">Core and RAN in one deployment, with optional SMO, Near-RT RIC and xApps. All parts are configured and interconnected.</span>
            <span className={`t-ov-product__state${planJob?.state === "failed" ? " is-bad" : ""}`}>{planState(planJob)}</span>
          </span>
          <span className="t-ov-product__go">
            Deploy <Icon.chevronRight size={15} />
          </span>
        </Link>
        <div className="t-ov-products">
          {PRODUCTS.map((p) => (
            <Link key={p.key} href={p.href} className="t-ov-product">
              <span style={{ minWidth: 0 }}>
                <span className="t-ov-product__name">{p.name}</span>
                <span className="t-ov-product__tag">{p.tag}</span>
                {state(p.key) && <span className="t-ov-product__state">{state(p.key)}</span>}
              </span>
              <span className="t-ov-product__go">
                Deploy <Icon.chevronRight size={15} />
              </span>
            </Link>
          ))}
        </div>
        <div className="t-ov-setups">
          {[
            { key: "servers", name: "Servers", text: servers > 0 ? `${servers} connected` : "Add the servers that host the network", href: "/system/servers" },
            { key: "model", name: "AI model", text: "Language model used by the agents", href: "/system/models" },
            { key: "kb", name: "Knowledge base", text: "3GPP and O-RAN references", href: "/system/knowledge" },
            // Intelligent RAN Apps (Q129, operator 2026-11-29): xApps, dApps and UNMS (the rApps) each open their page
            { key: "xapps", name: "xApps", text: "Apps on the Near-RT RIC", href: "/apps/xapps" },
            { key: "dapps", name: "dApps", text: "Real-time apps beside the DU", href: "/apps/dapps" },
            { key: "unms", name: "UNMS", text: "rApps on the SMO: the unified NMS", href: "/apps/unms" },
          ].map((x) => (
            <Link key={x.key} href={x.href} className="t-ov-setupbox">
              <span style={{ minWidth: 0 }}>
                <span className="t-ov-setupbox__name">{x.name}</span>
                <span className="t-ov-setupbox__text">{x.text}</span>
              </span>
              <Icon.chevronRight size={15} />
            </Link>
          ))}
        </div>
      </div>
    </Card>
  );
}

/**
 * The Domains table (H2, operator 2026-12-03): every part of the network on one row. The section tiles (TOSSI Core,
 * TOSSI RAN, TOSSI Agents, ML Training, System) are joined with what the NMS reads from each part's own interface
 * (TOSSI Core, RAN, dApps, SMO, Near-RT RIC, O1, the services); nothing the tiles or the Core and domains card said is
 * left out. A row says its state in a word, what is wrong, what waits for the operator, and opens to its details.
 */
type DomRow = {
  key: string;
  name: string;
  icon: IconName;
  href: string;
  tone: T;
  word: string;
  loading?: boolean;
  stale?: boolean;
  title?: string;
  cause?: Sec["cause"];
  facts: Fact[];
  attention?: Sec["attention"];
  /** what the NMS reads from the part's own interface */
  live?: DomainRow;
};
const LIVE_ICON: Record<DomainRow["key"], IconName> = { core: "core", ran: "radio", dapps: "bolt", smo: "coordinator", ric: "servers", o1: "link", services: "servers" };

/** every part of the network, in the menu's order: the section tiles joined with what each interface says */
function domRowsOf(sections: Sec[], rows: DomainRow[]): DomRow[] {
  const sec = (k: string) => sections.find((x) => x.key === k);
  const live = (k: DomainRow["key"]) => rows.find((r) => r.key === k);
  const fromSec = (x: Sec, l?: DomainRow): DomRow => ({
    key: x.key, name: x.name, icon: x.icon, tone: x.tone, word: x.word, loading: x.loading, stale: x.stale, title: x.title,
    cause: x.cause, facts: x.facts, attention: x.attention, live: l,
    // a problem opens where it is; otherwise the section's page
    href: x.cause && x.tone !== "ok" && x.tone !== "idle" ? x.cause.href : x.href,
  });
  const fromLive = (r: DomainRow): DomRow => ({ key: r.key, name: r.name, icon: LIVE_ICON[r.key], href: r.href, tone: r.tone, word: r.word, facts: [], live: r });
  const order: DomRow[] = [];
  const add = (x: DomRow | undefined) => x && order.push(x);
  const core = sec("core"), ran = sec("ran"), agents = sec("agents"), ml = sec("ml"), system = sec("system");
  add(core ? fromSec(core, live("core")) : live("core") && fromLive(live("core")!));
  add(ran ? fromSec(ran, live("ran")) : live("ran") && fromLive(live("ran")!));
  for (const k of ["dapps", "smo", "ric", "o1"] as const) add(live(k) && fromLive(live(k)!));
  add(agents && fromSec(agents));
  add(ml && fromSec(ml));
  add(system ? fromSec(system, live("services")) : live("services") && fromLive(live("services")!));
  return order;
}

// the table's three groups (operator 2026-12-03, "everything is on the same depth"): what needs attention first and
// marked, what runs plainly, what is not deployed or not read dimmed at the end
const GROUPS: { key: string; label: string; has: (r: DomRow) => boolean }[] = [
  { key: "attn", label: "Needs attention", has: (r) => r.tone === "danger" || r.tone === "warn" || r.tone === "info" },
  { key: "ok", label: "Running", has: (r) => r.tone === "ok" },
  { key: "rest", label: "Not deployed or not read", has: (r) => r.tone === "idle" || r.tone === "none" },
];

/** the rows that only say "not deployed" or "not read", with the same reason: one line, each name a link */
function FoldedRows({ rows }: { rows: DomRow[] }) {
  const why = new Map<string, DomRow[]>();
  for (const r of rows) {
    const k = `${r.word}|${r.live?.line ?? r.cause?.text ?? ""}`;
    why.set(k, [...(why.get(k) ?? []), r]);
  }
  return (
    <>
      {Array.from(why.entries()).map(([k, rs]) => {
        const [word, line] = k.split("|");
        const S = TONE_ICON[rs[0].tone];
        return (
          <div key={k} className="t-ov3-fold">
            <span className="t-ov3-fold__names">
              {rs.map((r) => {
                const I = Icon[r.icon];
                return (
                  <Link key={r.key} href={r.href} className="t-ov3-fold__name" title={r.title ?? `${r.name}: ${word}. Open ${pageOf(r.href)}`}>
                    <I size={14} />
                    {r.name}
                  </Link>
                );
              })}
            </span>
            <span className="t-ov3-fold__why">
              <S size={14} width={2.4} />
              <b>{word}</b>
              {line && <span>{line}</span>}
            </span>
          </div>
        );
      })}
    </>
  );
}

function Domains({ list, fold }: { list: DomRow[]; fold?: boolean }) {
  const [open, setOpen] = useState("");
  const order = list;
  const problems = order.filter((r) => r.tone === "danger" || r.tone === "warn").length;
  const waits = order.reduce((n, r) => n + (r.attention?.n ?? 0), 0);
  return (
    <Card className="t-ovd">
      <CardHead
        title={<span role="heading" aria-level={2}>Domains</span>}
        meta={[`${order.length}`, problems ? `${problems} with a problem` : "", waits ? `${waits} awaiting action` : ""].filter(Boolean).join(" · ")}
      />
      <table className="t-table t-ovd__table">
        <colgroup>
          <col className="t-ovd__c-name" />
          <col className="t-ovd__c-state" />
          <col />
          <col className="t-ovd__c-wait" />
          <col className="t-ovd__c-acts" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Domain</th>
            <th scope="col">State</th>
            <th scope="col">Summary</th>
            <th scope="col">Pending actions</th>
            <th scope="col"><span className="u-off-screen">Actions</span></th>
          </tr>
        </thead>
        {GROUPS.map((g) => {
          const rowsOf = order.filter(g.has);
          if (!rowsOf.length) return null;
          if (fold && g.key === "rest" && rowsOf.every((r) => !r.live?.details && !r.attention))
            return (
              <tbody key={g.key} className={`t-ovd__body t-ovd__body--${g.key}`}>
                <tr className="t-ovd__group">
                  <th scope="colgroup" colSpan={5}>
                    {g.label} <span>{rowsOf.length}</span>
                  </th>
                </tr>
                <tr>
                  <td colSpan={5} className="t-ov3-foldcell">
                    <FoldedRows rows={rowsOf} />
                  </td>
                </tr>
              </tbody>
            );
          return (
        <tbody key={g.key} className={`t-ovd__body t-ovd__body--${g.key}`}>
          <tr className="t-ovd__group">
            <th scope="colgroup" colSpan={5}>
              {g.label} <span>{rowsOf.length}</span>
            </th>
          </tr>
          {rowsOf.map((r) => {
            const I = Icon[r.icon];
            const S = TONE_ICON[r.tone];
            const details = r.live?.details;
            const isOpen = open === r.key && !!details;
            const label = [`${r.name}: ${r.word}`, r.cause?.text ?? "", r.facts.map((x) => x.text).join(", "), r.attention?.text ?? "", `Open ${pageOf(r.href)}`].filter(Boolean).join(". ") + ".";
            return (
              <Fragment key={r.key}>
                <tr className={`t-ovd__row t-ovd__row--${r.tone}${r.stale ? " is-stale" : ""}${isOpen ? " is-open" : ""}`}>
                  <td>
                    <Link href={r.href} className="t-ovd__name" aria-label={label} title={r.title}>
                      <I size={16} />
                      <span>{r.name}</span>
                    </Link>
                  </td>
                  <td>
                    <span className="t-ovd__state">
                      {!r.loading && <S size={16} width={2.4} />}
                      <span>{r.word}</span>
                    </span>
                  </td>
                  <td className="t-ovd__sum">
                    {r.loading ? (
                      <>
                        <span className="t-ov-skel" />
                        <span className="t-ov-skel t-ov-skel--short" />
                      </>
                    ) : (
                      <>
                        {(r.cause || r.facts.length > 0) && (
                          <span className="t-ovd__main">
                            {r.cause && (
                              <span className="t-ovd__cause" title={r.cause.title ?? r.cause.text}>
                                {brief(r.cause.text)}
                              </span>
                            )}
                            {r.facts.map((x, i) => (
                              <span key={i} className="t-ovd__fact">
                                {x.node}
                              </span>
                            ))}
                          </span>
                        )}
                        {r.live && (
                          <span className="t-ovd__live" title="What the NMS reads from this part's own interface">
                            {r.cause || r.facts.length ? <b>{r.live.key === "services" ? "Services" : "Direct check"}: </b> : null}
                            {r.live.line}
                          </span>
                        )}
                        {r.live?.bad.map((b) => (
                          <span key={b} className="t-ovd__bad">
                            {b}
                          </span>
                        ))}
                      </>
                    )}
                  </td>
                  <td>
                    {r.attention && (
                      <span className="t-ovd__wait">
                        <Icon.bell size={12} width={2.4} />
                        {r.attention.text}
                      </span>
                    )}
                  </td>
                  <td className="t-ovd__acts">
                    {details && (
                      <button type="button" className="t-linkbtn" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? "" : r.key)}>
                        {isOpen ? "Hide" : "Details"}
                      </button>
                    )}
                    <Link href={r.href} className="t-ovd__open" aria-hidden tabIndex={-1}>
                      Open <Icon.chevronRight size={14} />
                    </Link>
                  </td>
                </tr>
                {isOpen && (
                  <tr className="t-ovd__detail">
                    <td colSpan={5}>
                      <div className="t-corefw__detail">{details}</div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
          );
        })}
      </table>
    </Card>
  );
}

type PathNode = Pick<El, "key" | "name" | "tone" | "word" | "short" | "why" | "causes" | "stale" | "href"> & {
  /** `ls` is the label in the compact path (≤1180), when the full one is long */
  n1: { v: Num; l: string; ls?: string };
  n2: { v: Num; l: string; ls?: string };
  where: ReactNode;
  whereText: string;
  readings?: R[];
  note?: string;
};

// The card has no meta line: PLMN, TAC and DNN are in the page head and the configuration card already.
// the node diagram (B, 2026-12-04): each part of the service path a node, the 3GPP interfaces between them links
const NODE_KIND: Record<string, string> = { sims: "Subscribers", ran: "Radio access", cp: "5G core", up: "5G core", dn: "Internet and services" };
// the diagram's field names (2026-12-05): one name per field, as in a table, the same in the node and the panel
const FIELDS: Record<string, [string, string]> = {
  sims: ["SIMs", "UEs connected"],
  ran: ["gNBs on N2", "Cells on air"],
  cp: ["CP functions", "Registration success"],
  up: ["PFCP sessions", "Throughput, Mbit/s"],
  dn: ["DNN", "UE pool"],
};
const field = (n: PathNode, j: number) => FIELDS[n.key]?.[j] ?? (j === 0 ? n.n1.l : n.n2.l);
function PathDiagram({ loading, nodes, links, now, bare }: { loading: boolean; nodes: PathNode[]; links: Link_[]; now: number; bare?: boolean }) {
  // the selected node or link: its checks open in the panel under the diagram (click or keyboard, never hover only)
  const [sel, setSel] = useState("");
  const pick = (k: string) => setSel((x) => (x === k ? "" : k));
  const items: ReactNode[] = [];
  nodes.forEach((n, i) => {
    const tone = loading ? "none" : n.tone;
    const bad = tone === "danger" || tone === "warn";
    const on = sel === n.key;
    // three rows in every node (name, state, fields), held at one height across the strip by the grid
    items.push(
      <li key={n.key} className="t-pd__cell">
        <button
          type="button"
          className={`t-pd__node is-${tone}${n.stale ? " is-stale" : ""}${on ? " is-sel" : ""}`}
          aria-expanded={on}
          aria-controls="ovb-pd-panel"
          disabled={loading}
          onClick={() => pick(n.key)}
        >
          <span className="t-pd__head">
            <span className="t-pd__name">{n.name}</span>
            {NODE_KIND[n.key] && <span className="t-pd__kind">{NODE_KIND[n.key]}</span>}
          </span>
          {loading ? (
            <>
              <span className="t-pd__state">
                <span className="t-ov-skel t-ov-skel--short" />
              </span>
              <span className="t-pd__props">
                <span className="t-ov-skel" />
                <span className="t-ov-skel" />
              </span>
            </>
          ) : (
            <>
              <span className="t-pd__state">
                <span className="t-pd__word">
                  <i className="t-ovb-dot" aria-hidden />
                  {n.word}
                </span>
                {bad && n.causes[0] && <span className="t-pd__cause">{brief(n.causes[0].text)}</span>}
              </span>
              <span className="t-pd__props">
                {[n.n1, n.n2].map((x, j) => (
                  <span key={j} className="t-pd__prop">
                    <span>{field(n, j)}</span>
                    <b className={`${x.v.cls}${x.v.mono ? " t-mono" : ""}`} title={x.v.title}>
                      {x.v.text}
                    </b>
                  </span>
                ))}
                {n.whereText && (
                  <span className="t-pd__prop">
                    <span>Server</span>
                    {/^on /.test(n.whereText) ? <b className="t-mono">{n.whereText.slice(3)}</b> : <b className="is-none">None</b>}
                  </span>
                )}
              </span>
            </>
          )}
        </button>
      </li>,
    );
    const l = links[i];
    if (l) {
      const lt = loading ? "idle" : l.tone;
      const word = lt === "danger" || lt === "warn" ? "Failing" : lt === "ok" ? "Up" : loading ? "" : "Not measured";
      items.push(
        <li key={l.key} className={`t-pd__link is-${lt}`}>
          <span className="t-pd__wire">
            <button type="button" className={`t-pd__if${sel === l.key ? " is-sel" : ""}`} aria-expanded={sel === l.key} aria-controls="ovb-pd-panel" disabled={loading} onClick={() => pick(l.key)}>
              {l.label}
              <span className="u-off-screen">{`, between ${l.between}: ${word || "loading"}`}</span>
            </button>
            <span className="t-pd__line" aria-hidden />
            <span className="t-pd__lstate" aria-hidden>
              {word}
            </span>
          </span>
        </li>,
      );
    }
  });

  // the panel: what the selected node or link is, its figures, its causes and every check behind its state
  const node = nodes.find((n) => n.key === sel);
  const link = links.find((l) => l.key === sel);
  const mark = (r: R) => (r.healthy === true ? "OK" : r.healthy === false ? "Failing" : "Not judged");
  const checks = (rs: R[]) =>
    rs.length > 0 ? (
      <table className="t-pd-checks">
        <caption className="u-off-screen">Checks</caption>
        <thead>
          <tr>
            <th scope="col">Check</th>
            <th scope="col">Result</th>
            <th scope="col">Reading</th>
            <th scope="col">As of</th>
          </tr>
        </thead>
        <tbody>
          {rs.map((r, j) => (
            <tr key={j} className={r.healthy === false ? "is-bad" : undefined}>
              <td>{readingLabel(r.name)}</td>
              <td className={`t-pd-checks__res is-${r.healthy === true ? "ok" : r.healthy === false ? "bad" : "none"}`}>{mark(r)}</td>
              <td>{r.detail || "—"}</td>
              <td className="t-pd-checks__at">{r.fresh ? "now" : r.agent.lastSeen ? ago(r.agent.lastSeen, now) : "earlier"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    ) : (
      <p className="t-pd-panel__none">No agent check reports on this part yet.</p>
    );
  const panel = node ? (
    <>
      <div className="t-pd-panel__head">
        <h3>
          {node.name}
          <span>{NODE_KIND[node.key]}</span>
        </h3>
        <span className={`t-pd-panel__state is-${node.tone}`}>
          <i className="t-ovb-dot" aria-hidden />
          {node.word}
        </span>
        <Link href={node.href} className="t-pd-panel__open">
          Open {pageOf(node.href)}
        </Link>
        <button type="button" className="t-pd-panel__close" onClick={() => setSel("")} aria-label="Close details">
          <Icon.x size={14} />
        </button>
      </div>
      <dl className="t-pd-panel__facts">
        {[node.n1, node.n2].map((x, j) => (
          <div key={j}>
            <dt>{field(node, j)}</dt>
            <dd className={x.v.mono ? "t-mono" : undefined} title={x.v.title}>
              {x.v.text}
            </dd>
          </div>
        ))}
        {node.whereText && (
          <div>
            <dt>Server</dt>
            <dd className="t-mono">{node.whereText.replace(/^on /, "")}</dd>
          </div>
        )}
      </dl>
      {(node.causes.length > 0 || node.note) && (
        <ul className="t-pd-panel__causes">
          {node.causes.map((c, j) => (
            <li key={j}>
              {dots(c.text)}
              {c.detail && <span>{dots(c.detail)}</span>}
            </li>
          ))}
          {node.note && <li className="is-note">{node.note}</li>}
        </ul>
      )}
      {node.readings !== undefined && checks((node.readings ?? []).filter((r) => r.healthy !== null || r.fresh))}
    </>
  ) : link ? (
    <>
      <div className="t-pd-panel__head">
        <h3>
          {link.label}
          <span>between {link.between}</span>
        </h3>
        <span className={`t-pd-panel__state is-${link.tone}`}>
          <i className="t-ovb-dot" aria-hidden />
          {link.tone === "danger" || link.tone === "warn" ? "Failing" : link.tone === "ok" ? "Up" : "Not measured"}
        </span>
        <button type="button" className="t-pd-panel__close" onClick={() => setSel("")} aria-label="Close details">
          <Icon.x size={14} />
        </button>
      </div>
      {link.causes.length > 0 && (
        <ul className="t-pd-panel__causes">
          {link.causes.map((c, j) => (
            <li key={j}>{dots(c.text)}</li>
          ))}
        </ul>
      )}
      {checks(link.readings)}
    </>
  ) : null;

  const body = (
    <>
      <ol className="t-pd" aria-label="Service path, from SIMs to the data network" aria-busy={loading || undefined}>
        {items}
      </ol>
      <div id="ovb-pd-panel" className="t-pd-panel" hidden={!panel} onKeyDown={(e) => e.key === "Escape" && setSel("")}>
        {panel}
      </div>
    </>
  );
  // in the hero (B): a sub-section of the network's state, under its own small heading
  if (bare)
    return (
      <section className="t-pd-card t-pd-card--bare" aria-labelledby="ov-path-h">
        <div className="t-pd-bar">
          <h3 id="ov-path-h">Service path</h3>
          <span className="t-pd-bar__hint">Select a part or an interface to see its checks.</span>
          <span className="t-pd-bar__links">
            <Link href="/core/kpis">Core KPIs</Link>
            <Link href="/ran/kpis">RAN KPIs</Link>
          </span>
        </div>
        {body}
      </section>
    );
  return (
    <section aria-labelledby="ov-path-h">
      <Card className="t-pd-card">
        <CardHead
          title={
            <span role="heading" aria-level={2} id="ov-path-h">
              Service path
            </span>
          }
          meta="Select a part or an interface to see its checks"
          actions={
            <span className="t-ov-links">
              <Link href="/core/kpis">Core KPIs</Link>
              <Link href="/ran/kpis">RAN KPIs</Link>
            </span>
          }
        />
        {body}
      </Card>
    </section>
  );
}

function ServicePath({ loading, nodes, links, now, diagram }: { loading: boolean; nodes: PathNode[]; links: Link_[]; now: number; diagram?: boolean }) {
  if (diagram) return <PathDiagram loading={loading} nodes={nodes} links={links} now={now} bare />;
  const items: ReactNode[] = [];
  nodes.forEach((n, i) => {
    const I = TONE_ICON[n.tone];
    const details = [
      // the step's second figure and its server: the lean path (B) shows neither
      `${n.n2.v.text}${n.n2.l ? ` ${n.n2.l}` : ""}${n.whereText ? ` · ${n.whereText}` : ""}`,
      ...n.causes.map((c) => (c.detail ? `${c.text}: ${c.detail}` : c.text)),
      ...(n.note ? [n.note] : []),
      ...(n.readings ?? []).filter((r) => r.healthy !== null || r.fresh).slice(0, 12).map((r) => `${r.healthy === true ? "✓" : r.healthy === false ? "✕" : "–"} ${readingLabel(r.name)}${r.detail ? `: ${r.detail}` : ""}${r.fresh ? "" : " (stale)"}`),
    ];
    const num = (x: { v: Num; l: string }) => `${x.v.text}${x.l ? ` ${x.l}` : ""}`;
    const aria = `${n.name}. ${n.causes[0] ? `${n.word}: ${n.causes[0].text}` : n.word}. ${num(n.n1)}, ${num(n.n2)}.${n.whereText ? ` ${upperFirst(n.whereText)}.` : ""}`;
    items.push(
      <li key={n.key}>
        <Link href={n.href} className={`t-ov-node t-ov-node--${loading ? "none" : n.tone}${n.stale ? " is-stale" : ""}`} title={loading ? undefined : details.join("\n")} aria-label={loading ? `${n.name}. Loading.` : aria}>
          <span className="t-ov-node__name">{n.name}</span>
          {loading ? (
            <>
              <span className="t-ov-skel" />
              <span className="t-ov-skel t-ov-skel--short" />
            </>
          ) : (
            <>
              <span className="t-ov-node__state">
                {n.tone !== "none" && <I size={14} width={2.4} />}
                <span className="t-ov-node__why" title={n.why}>{brief(n.why)}</span>
                <span className="t-ov-node__short">{n.short}</span>
              </span>
              <span className="t-ov-nums">
                {[n.n1, n.n2].map((x, k) => (
                  <span key={k} className="t-ov-num" title={x.v.title}>
                    <b className={`t-ov-num__v ${x.v.cls}${x.v.mono ? " t-mono" : ""}`}>{x.v.text}</b>
                    {x.l && (
                      <span className="t-ov-num__l">
                        {x.ls ? (
                          <>
                            <span className="t-ov-num__lf">{x.l}</span>
                            <span className="t-ov-num__ls" aria-hidden>
                              {x.ls}
                            </span>
                          </>
                        ) : (
                          x.l
                        )}
                      </span>
                    )}
                  </span>
                ))}
              </span>
              {n.where && <span className="t-ov-node__where">{n.where}</span>}
            </>
          )}
        </Link>
      </li>,
    );
    const l = links[i];
    if (l) {
      // while loading, a link is unknown: drawn dashed like "not measured", never solid like "measured and quiet"
      const tone = loading ? "idle" : l.tone;
      const state = loading ? "loading" : tone === "danger" || tone === "warn" ? `failing: ${l.causes[0]?.text ?? "check failing"}` : tone === "ok" ? "up" : "not measured";
      const LI = tone === "danger" ? Icon.x : Icon.info;
      const title = [
        `${l.label}: ${state}`,
        ...l.readings.map((r) => `${r.healthy === true ? "✓" : r.healthy === false ? "✕" : "–"} ${readingLabel(r.name)}${r.detail ? `: ${r.detail}` : ""}${r.fresh ? "" : ` (as of ${r.agent.lastSeen ? ago(r.agent.lastSeen, now) : "earlier"})`}`),
      ].join("\n");
      items.push(
        <li key={l.key} className={`t-ov-link t-ov-link--${tone}`} title={title}>
          <span className="t-ov-link__label" aria-hidden>
            {l.label}
          </span>
          {(tone === "danger" || tone === "warn") && (
            <span className="t-ov-link__mark" aria-hidden>
              <LI size={12} width={2.6} />
            </span>
          )}
          <span className="t-ov-link__state" aria-hidden>
            · {tone === "danger" || tone === "warn" ? l.causes[0]?.text ?? "failing" : state}
          </span>
          <span className="u-off-screen">{`${l.label}, between ${l.between}: ${state}`}</span>
        </li>,
      );
    }
  });
  return (
    <section aria-labelledby="ov-path-h">
      <Card className="t-ov-path">
        <CardHead
          title={
            <span role="heading" aria-level={2} id="ov-path-h">
              Service path
            </span>
          }
          actions={
            <span className="t-ov-links">
              <Link href="/core/kpis">Core KPIs</Link>
              <Link href="/ran/kpis">RAN KPIs</Link>
            </span>
          }
        />
        <ol className="t-ov-track" aria-label="Service path, from SIMs to the data network" aria-busy={loading || undefined}>
          {items}
        </ol>
      </Card>
    </section>
  );
}

type QItemView = { key: string; tier: number; pill: { tone: PillTone; text: string }; title: string; full?: string; ctx: ReactNode[]; verb: string; href: string };
function NeedsYou({
  items,
  total,
  counts,
  pending,
  offline,
  unread,
  checked,
  primary,
  wide,
  lean,
}: {
  /** a full-width table (layout C) */
  wide?: boolean;
  /** B: no tags; the kind of request leads the context line */
  lean?: boolean;
  items: QItemView[];
  total: number;
  counts: { incidents: number; changes: number; approvals: number; ran: number; models: number };
  pending: boolean;
  /** nothing read from TOSSI Agents: no link to them (503), or an outage since the page opened */
  offline: "not connected" | "not answering" | null;
  /** TOSSI Agents' change list did not come since the page opened (why): a change that waits may be missing */
  unread: string;
  checked: string;
  primary: boolean;
}) {
  const [all, setAll] = useState(false);
  const cap = wide ? 10 : lean ? 4 : 6;
  const shown = all ? items : items.slice(0, cap);
  const firstAct = primary ? items.findIndex((x) => x.tier <= 5) : -1;
  const parts = [
    counts.incidents ? plural(counts.incidents, "incident") : "",
    counts.changes ? plural(counts.changes, "change") : "",
    counts.approvals ? plural(counts.approvals, "approval") : "",
    counts.ran ? plural(counts.ran, "RAN decision") : "",
    counts.models ? plural(counts.models, "model") : "",
  ].filter(Boolean);
  return (
    <Card className={`t-ov2-needs${total > 0 ? " is-waiting" : ""}${wide ? " t-ov3-needs--wide" : ""}${lean ? " t-ovb-card t-ovb-needs" : ""}`}>
      <div id="ov-queue" className="t-ov-anchor" />
      {/* the count is plain text here: the filled amber pills are the rows' own actions */}
      <CardHead title={<span role="heading" aria-level={2}>Action required</span>} meta={total > 0 ? <span className="t-ov-qmeta">{lean ? upperFirst(andList(parts)) || String(total) : [String(total), ...parts].join(" · ")}</span> : undefined} />
      <span className="u-off-screen" role="status">
        {pending ? "" : `${total} ${total === 1 ? "item requires" : "items require"} action${offline ? `; TOSSI Agents ${offline}: theirs are not counted` : unread ? "; TOSSI Agents' change list cannot be read" : ""}`}
      </span>
      {pending ? (
        <div className="t-ov-q" aria-busy="true">
          <span className="u-off-screen">Loading</span>
          {[0, 1, 2].map((k) => (
            <div key={k} className="t-ov-qrow t-ov-qrow--skel">
              <span className="t-ov-skel t-ov-skel--pill" />
              <span>
                <span className="t-ov-skel" />
                <span className="t-ov-skel t-ov-skel--short" style={{ marginTop: 8 }} />
              </span>
              <span />
            </div>
          ))}
        </div>
      ) : offline === "not answering" && items.length === 0 ? (
        <Empty
          icon="agents"
          title="TOSSI Agents not answering"
          action={
            <Link className="t-btn" href="/alarms">
              Go to Alarms
            </Link>
          }
        >
          Pending actions are listed once TOSSI Agents respond. No response yet.
        </Empty>
      ) : offline === "not connected" && items.length === 0 ? (
        <Empty icon="agents" title="TOSSI Agents not connected">
          Pending actions are listed once the NMS is linked to TOSSI Agents. Not linked yet.
        </Empty>
      ) : items.length === 0 && unread ? (
        <Empty icon="info" title="No pending actions listed" action={<Link className="t-btn" href="/agents/changes">Go to Changes</Link>}>
          {`TOSSI Agents' change list cannot be read (${unread}): a change waiting for approval or paused may be missing here.`}
        </Empty>
      ) : items.length === 0 ? (
        <Empty icon="check" title="No pending actions">
          No questions, approvals or incidents are pending.{checked ? ` Checked ${checked}.` : ""}
        </Empty>
      ) : (
        <>
          {unread && (
            <p className="t-faint" style={{ margin: "0 0 10px", fontSize: 14.5, lineHeight: "18px" }}>
              {`TOSSI Agents' change list cannot be read (${unread}): a change waiting for approval or paused may be missing below.`}{" "}
              <Link href="/agents/changes">Changes</Link>
            </p>
          )}
          <ol className="t-ov-q" id="ov-queue-list" aria-label="Action required, most urgent first">
            {shown.map((q, i) => (
              <li key={q.key}>
                <Link href={q.href} className="t-ov-qrow">
                  {!lean && (
                    <span className="t-ov-qrow__pill">
                      <Pill tone={q.pill.tone}>{q.pill.text}</Pill>
                    </span>
                  )}
                  <span style={{ minWidth: 0 }}>
                    <span className="t-ov-qrow__title" title={q.full ?? q.title}>
                      {q.title}
                    </span>
                    <span className="t-ov-qrow__ctx">
                      {lean && <span className={`t-ovb-kind is-${q.pill.tone}`}>{q.pill.text}</span>}
                      {q.ctx.map((c, k) => (
                        <span key={k}>{c}</span>
                      ))}
                    </span>
                  </span>
                  {i === firstAct ? <span className="t-btn t-btn--primary t-btn--sm t-ov-qrow__btn">{q.verb}</span> : <span className="t-ov-qrow__verb">{q.verb}</span>}
                </Link>
              </li>
            ))}
          </ol>
          {items.length > cap && (
            <div className="t-ov-qmore">
              <button type="button" className="t-linkbtn" aria-expanded={all} aria-controls="ov-queue-list" onClick={() => setAll((x) => !x)}>
                {all ? "Show fewer" : `Show ${items.length - cap} more`}
              </button>
            </div>
          )}
          {/* the RAN agents' decisions list without TOSSI Agents: what they would add is not known, never "nothing" */}
          {offline && (
            <div className="t-ov-qmore t-muted">
              {offline === "not answering"
                ? "TOSSI Agents not answering: their requests are not listed."
                : "TOSSI Agents not connected: their requests are not listed."}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function AgentsAtWork({ incidents, site, now, waiting }: { incidents: Incident[] | null; site: string; now: number; waiting: number }) {
  const head = (
    <CardHead
      title={<span role="heading" aria-level={2}>Agents at work</span>}
      meta={`last 24 h${site ? ` · on ${site}` : ""} · times in ${zoneOf()}`}
      actions={
        <span className="t-ov-links">
          <Link href="/agents/incidents">All incidents</Link>
        </span>
      }
    />
  );
  if (!incidents)
    return (
      <Card>
        {head}
        <div className="t-grid t-ov-metrics" aria-busy="true">
          {["came back within a day", "median time to resolve", "resolved", "with a learned fix"].map((l) => (
            <span key={l} className="t-mini">
              <span className="t-mini__value">…</span>
              <span className="t-mini__label">{l}</span>
            </span>
          ))}
        </div>
      </Card>
    );
  const day = 86_400_000;
  const hour = 3_600_000;
  const fixed24 = incidents.filter((i) => i.status === "fixed" && i.resolvedAt && now - Date.parse(i.resolvedAt) < day);
  const ttf = (i: Incident) => Math.max(0, Date.parse(i.resolvedAt!) - Date.parse(i.detectedAt)) / 1000;
  const sorted = fixed24.map(ttf).sort((a, b) => a - b);
  const median = sorted.length ? (sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2) : null;
  const learned = fixed24.filter((i) => i.fixedBy === "Learned fix").length;
  const cleared24 = fixed24.filter((i) => i.cleared).length;
  const recurred = fixed24.filter((i) => (i.occurrences ?? 1) > 1).length;
  const recurWarn = recurred >= 3 && recurred >= fixed24.length * 0.25;
  const fixing = incidents.filter((i) => i.status === "fixing" && !i.parked).sort((a, b) => b.detectedAt.localeCompare(a.detectedAt)).slice(0, 4);
  const recent = [...fixed24].sort((a, b) => (b.resolvedAt ?? "").localeCompare(a.resolvedAt ?? "")).slice(0, 2);

  // 24 hourly bins over [now − 24 h, now]; the last bin is the hour up to now
  const bins = new Array(24).fill(0) as number[];
  for (const i of incidents) {
    const age = now - Date.parse(i.detectedAt);
    if (age >= 0 && age < day) bins[23 - Math.floor(age / hour)] += 1;
  }
  const total = bins.reduce((a, b) => a + b, 0);
  const max = Math.max(0, ...bins);
  const binFrom = (k: number) => now - (24 - k) * hour;
  // when everything happened in the last few hours, 24 bars say less than one sentence
  const firstBin = bins.findIndex((n) => n > 0);
  const busiest = bins.indexOf(max);
  const recentOnly = total > 0 && firstBin >= 18;

  const byDomain = (["core", "ran", "infra", "master"] as Domain[]).map((d) => [d, fixed24.filter((i) => (i.domain ?? "master") === d).length] as const).filter(([d, n]) => d !== "master" || n > 0);
  const nothing = total === 0 && fixed24.length === 0;

  return (
    <Card>
      {head}
      {nothing ? (
        <>
          {site ? (
            <div className="t-ov-none">No incident on {site} in the last 24 h.</div>
          ) : (
            <Empty icon="shield" title="Nothing resolved in the last 24 h">
              The agents opened no incident in this time.
            </Empty>
          )}
          <WorkingNow list={fixing} now={now} waiting={waiting} />
        </>
      ) : (
        <>
          {/* whether the fixes hold comes first: a fix that comes back is not a fix */}
          <div className="t-grid t-ov-metrics">
            <Link href="/agents/incidents" className={`t-mini${recurWarn ? " is-warn" : ""}`}>
              <span className="t-mini__value">{recurred}</span>
              <span className="t-mini__label">{fixed24.length ? `of ${fixed24.length} came back within a day` : "came back within a day"}</span>
            </Link>
            <Link href="/agents/incidents" className="t-mini">
              <span className="t-mini__value">{median === null ? "—" : dur(median)}</span>
              <span className="t-mini__label">median time to resolve</span>
            </Link>
            <Link href="/agents/incidents" className="t-mini" title={`${fixed24.length - cleared24} fixed by the agents, ${cleared24} cleared with no fix recorded`}>
              <span className="t-mini__value">{fixed24.length}</span>
              <span className="t-mini__label">resolved</span>
            </Link>
            <Link href="/agents/changes?view=learned" className="t-mini">
              <span className="t-mini__value">{learned}</span>
              <span className="t-mini__label">with a learned fix</span>
            </Link>
          </div>
          {total > 0 &&
            (recentOnly ? (
              <p className="t-ov-hist__line" title="A problem that comes back counts once, at its latest open time">
                {plural(total, "incident")} opened in the last 24 h, all in the last {24 - firstBin} h · busiest hour {hhmm(binFrom(busiest))}–{hhmm(binFrom(busiest + 1))}: {max} opened
              </p>
            ) : (
              <div className="t-ov-hist">
                <div className="t-ov-hist__head">
                  <span>Opened per hour</span>
                  <span>max {max}/h</span>
                </div>
                <div
                  className="t-ov-hist__bars"
                  role="img"
                  aria-label={`${plural(total, "incident")} opened in the last 24 hours, at most ${max} in one hour`}
                  title="A problem that comes back counts once, at its latest open time"
                >
                  {bins.map((n, k) => (
                    <span key={k} className="t-ov-hist__bin" title={`${hhmm(binFrom(k))}–${hhmm(binFrom(k + 1))} · ${n} opened`}>
                      {n > 0 && <span className="t-ov-hist__bar" style={{ height: Math.max(2, Math.round((n / max) * 32)) }} />}
                    </span>
                  ))}
                </div>
                <div className="t-ov-hist__axis" aria-hidden>
                  <span>24 h ago</span>
                  <span>12 h ago</span>
                  <span>now</span>
                </div>
              </div>
            ))}
          <WorkingNow list={fixing} now={now} waiting={waiting} />
          {recent.length > 0 && (
            <>
              <div className="t-ov-sub">Resolved recently</div>
              <ul className="t-ov-rows">
                {recent.map((i) => {
                  const occ = i.occurrences ?? 1;
                  // a problem that came back three times or more is not fixed for good: no green check for it
                  const back = occ >= 3;
                  return (
                    <li key={i.id}>
                      <Link href={`/agents/incidents?id=${encodeURIComponent(i.id)}`} className={`t-ov-row${back ? " is-back" : ""}`}>
                        {back ? <Icon.info size={16} width={2.4} /> : <Icon.check size={16} width={2.4} />}
                        <span style={{ minWidth: 0 }}>
                          <span className="t-ov-row__title" title={i.title}>
                            {brief(showTitle(i.title))}
                          </span>
                          <span className="t-ov-row__meta">
                            <span>{i.agent}</span>
                            <span className="t-mono">{i.target}</span>
                            <span>{i.cleared ? "cleared after" : "took"} {dur(ttf(i))}</span>
                            {back ? <span className="t-ov-row__back">keeps coming back: {occurrencesText(i)}</span> : occ > 1 && <span>{occurrencesText(i)}</span>}
                            {i.fixedBy === "Learned fix" && <span className="t-tag">Learned fix</span>}
                          </span>
                        </span>
                        <span className="t-ov-row__time" title={stampZ(i.resolvedAt!)}>
                          {ago(i.resolvedAt!, now)}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {fixed24.length > 0 && (
            <div className="t-ov-foot" title={`Resolved in the last 24 h: ${fixed24.length - cleared24} fixed by the agents, ${cleared24} cleared with no fix recorded`}>
              <span>{byDomain.map(([d, n]) => `${DOMAIN_LABEL[d]} ${n}`).join(" · ")}</span>
              <span>resolved by domain</span>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

/** what the agents are fixing now; `waiting` is the open incidents in Needs you, which are not theirs to fix any more */
function WorkingNow({ list, now, waiting }: { list: Incident[]; now: number; waiting: number }) {
  return (
    <>
      <div className="t-ov-sub">Working on now</div>
      {list.length === 0 ? (
        <div className="t-ov-none">
          {waiting > 0 ? (
            <>
              Nothing in progress ·{" "}
              <a href="#ov-queue" className="t-ov-inline">
                {plural(waiting, "open incident")} awaiting action
              </a>
            </>
          ) : (
            "The agents are not fixing anything right now."
          )}
        </div>
      ) : (
        <div>
          {list.map((i) => (
            <Link key={i.id} href={`/agents/incidents?id=${encodeURIComponent(i.id)}`} className={`t-inc t-ov-work t-dom--${i.domain ?? "master"} t-sev--${i.severity}`}>
              <span className="t-inc__edge" />
              <span className="t-ov-inc">
                <span className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
                  <AgentChip name={i.agent} domain={i.domain ?? "master"} />
                  <span className="t-faint" style={{ fontSize: 14.5 }}>
                    {ago(i.detectedAt, now)}
                  </span>
                </span>
                <span className="t-ov-inc__title" title={i.title}>
                  {brief(showTitle(i.title))}
                </span>
                <span className="t-tag t-mono">{i.target}</span>
              </span>
              <span className="t-ov-inc__pill">
                <IncidentPill status={i.status} cleared={i.cleared} />
              </span>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

// Journal entries are "<action-key>: <detail>", where the detail is often raw command output. A row shows the action as
// a sentence and keeps the command in its title. Checks that found nothing to change are counted, not listed.
const ACTION_VERB: Record<string, [ok: string, failed: string]> = {
  fix: ["Repaired", "Could not repair"],
  restart: ["Restarted", "Could not restart"],
  mount: ["Mounted", "Could not mount"],
};
const ACTION_OBJ: Record<string, string> = {
  "upf-neighbor": "UPF neighbour entries",
  "upf-gateway-neighbor": "UPF gateway neighbour entries",
  "upf-l2-adjacency": "UPF L2 adjacency",
  "upf-subnet-route": "UPF subnet routes",
  "upf-xdp-queues": "UPF XDP queues",
  "upf-config": "UPF config",
  "n3-route": "N3 routes",
};
const words = (s: string) => s.replace(/-/g, " ").replace(ACRONYM, (w) => (w.toLowerCase() === "eupf" ? "eUPF" : w.toUpperCase()));
function actionOf(action: string, failed: boolean, partly: boolean) {
  const m = /^([a-z0-9][a-z0-9-]*):\s*([\s\S]*)$/.exec(action);
  if (!m) return { key: action, text: action, detail: "" };
  const [, key, detail] = m;
  const [verb, ...rest] = key.split("-");
  const objKey = rest.join("-");
  const v = ACTION_VERB[verb];
  const done = failed ? (partly && v ? `Partly ${v[0].toLowerCase()}` : v?.[1]) : v?.[0];
  const text = v && objKey ? `${done} ${ACTION_OBJ[objKey] ?? words(objKey)}` : upperFirst(words(key));
  return { key, text, detail };
}

type FeedRow = { at: string; who: string; target: string; key: string; text: string; failed: boolean; n: number; details: string[] };
function feedOf(journal: AgentsSnapshot["journal"], keep: (j: AgentsSnapshot["journal"][number]) => boolean, size: number) {
  const rows: FeedRow[] = [];
  let noops = 0;
  for (const j of [...journal].filter(keep).sort((a, b) => b.at.localeCompare(a.at))) {
    const who = j.actorKind === "user" ? "Operator" : j.actor;
    // the entry's own outcome (live.ts, as on the Journal): a no-op only when every step it reports is one
    const failed = j.result !== "ok";
    const a = actionOf(j.action, failed, !!j.partly);
    if (j.noop && j.actorKind !== "user") {
      if (rows.length < size) noops += 1;
      continue;
    }
    const prev = rows[rows.length - 1];
    // consecutive entries of the same action by the same actor read as one row, "×n"
    if (prev && prev.who === who && prev.key === a.key && prev.text === a.text && prev.failed === failed && prev.target === j.target) {
      prev.n += 1;
      prev.details.push(`${hhmm(j.at)}  ${a.detail || j.action}`);
      continue;
    }
    if (rows.length === size) break;
    rows.push({ at: j.at, who, target: j.target, key: a.key, text: a.text, failed, n: 1, details: [`${hhmm(j.at)}  ${a.detail || j.action}`] });
  }
  return { rows, noops };
}

function Activity({ journal, unread, here, site, now }: { journal: AgentsSnapshot["journal"] | null; unread?: PartUnread; here: (t: string) => boolean; site: string; now: number }) {
  const head = (
    <CardHead
      title={<span role="heading" aria-level={2}>Recent activity</span>}
      meta={`${site ? `on ${site} · ` : ""}times in ${zoneOf()}`}
      actions={
        <span className="t-ov-links">
          <Link href="/agents/changes?view=history">Journal</Link>
        </span>
      }
    />
  );
  if (!journal)
    return (
      <Card className="t-ov2-feed">
        {head}
        <ul className="t-ov-feed" aria-busy="true">
          <li className="u-off-screen">Loading</li>
          {[0, 1, 2, 3].map((k) => (
            <li key={k} className="t-ov-feed__row">
              <span className="t-ov-skel" />
              <span>
                <span className="t-ov-skel t-ov-skel--short" />
                <span className="t-ov-skel" style={{ marginTop: 6 }} />
              </span>
            </li>
          ))}
        </ul>
      </Card>
    );
  // an agent's entry names what it touched as its target ("host · upf") and its server apart: either puts it on the
  // site, as on the Journal
  const { rows, noops } = feedOf(journal, (j) => !site || (!!j.target && here(j.target)) || (!!j.server && here(j.server)), 4);
  const noopNote = noops > 0 ? `${plural(noops, "check")} found nothing to change` : "";
  // TOSSI Agents answer without their journal (live.ts part()): what shows is its last answer, or nothing has been read,
  // never "no activity"
  const unreadNote = unread
    ? unread.since
      ? `The journal was last read ${ago(unread.since, now)} (${unread.why}): newer actions may be missing.`
      : `The journal cannot be read (${unread.why}): the agents' actions are not shown.`
    : "";
  return (
    <Card className="t-ov2-feed">
      {head}
      {rows.length === 0 && unread ? (
        <Empty
          icon="info"
          title="Journal not read"
          action={
            <Link className="t-btn" href="/agents/changes?view=history">
              Go to Journal
            </Link>
          }
        >
          {unreadNote}
        </Empty>
      ) : rows.length === 0 ? (
        noops > 0 ? (
          <div className="t-ov-none">No change recently. {noopNote}.</div>
        ) : (
          <Empty icon="journal" title={site ? `No activity on ${site}` : "No activity yet"}>
            Agent actions and operator changes show here.
          </Empty>
        )
      ) : (
        <ul className="t-ov-feed">
          {rows.map((r, k) => {
            // the actor is printed once for a run of rows by the same actor
            const showWho = k === 0 || rows[k - 1].who !== r.who;
            return (
              <li key={`${r.at}-${k}`} className="t-ov-feed__row">
                <span className="t-ov-feed__time" title={stampZ(r.at)}>
                  {/* today's entries by the time, older ones by the date (the title has both) */}
                  {sameDay(r.at, now) ? hhmm(r.at) : dayMonth(r.at)}
                </span>
                <span style={{ minWidth: 0 }}>
                  {(showWho || r.target) && (
                    <span className="t-ov-feed__line">
                      {showWho && <b className="t-ov-feed__who">{dots(r.who)}</b>}
                      {r.target && <span className="t-mono t-ov-feed__target">{r.target.replace(/ · /g, "/")}</span>}
                    </span>
                  )}
                  <span className={`t-ov-feed__what${r.failed ? " is-failed" : ""}`} title={r.details.slice(0, 4).join("\n") + (r.details.length > 4 ? `\n+${r.details.length - 4} more` : "")}>
                    {r.text}
                    {r.n > 1 && <span className="t-ov-feed__n"> ×{r.n}</span>}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {rows.length > 0 && noopNote && <div className="t-ov-feed__note">{noopNote}</div>}
      {rows.length > 0 && unreadNote && <div className="t-ov-feed__note">{unreadNote}</div>}
      {site && <div className="t-ov-feed__note">Entries without a server show under All sites.</div>}
    </Card>
  );
}

function NetworkConfig({
  loading,
  core,
  more,
  rec,
  targetsFailed,
  slices,
  plmn,
  tacs,
  sims,
  gnb,
  ranStacks,
}: {
  loading: boolean;
  core: DeployTarget | undefined;
  more: number;
  rec: Json | null;
  targetsFailed: boolean;
  slices: NetworkSlice[] | null;
  plmn: string;
  tacs: string[];
  sims: number | null | undefined;
  gnb: { name: string; addr?: string }[] | null;
  ranStacks: { name: string; address: string }[];
}) {
  const head = (
    <CardHead
      title={<span role="heading" aria-level={2}>Network configuration</span>}
      meta={
        <>
          Network-wide
          {more > 0 && (
            <>
              {" · "}
              <Link href="/core/deploy">+{plural(more, "more core")}</Link>
            </>
          )}
        </>
      }
    />
  );
  if (loading)
    return (
      <Card>
        {head}
        <div className="t-card__body" aria-busy="true">
          <span className="u-off-screen">Loading</span>
          {[0, 1, 2, 3, 4].map((k) => (
            <span key={k} className="t-ov-skel" style={{ marginBottom: 12 }} />
          ))}
        </div>
      </Card>
    );
  const noDeploy = <span className="t-faint" title="Not read from the deploy agent">—</span>;
  const noNms = <span className="t-faint" title="Not read from the NMS backend">—</span>;
  const r = rec ?? {};
  const deployedAt = typeof r.deployed_at === "number" ? new Date(r.deployed_at * 1000).toISOString() : "";
  const sep = <span className="t-faint"> · </span>;
  const coreRows: [string, ReactNode][] = [
    // one spelling of the server: the dotted address; the deploy agent's dashed name is in the title
    [
      "Server",
      core ? (
        <span className="t-mono" title={core.address && core.address !== core.name ? `Deploy target ${core.name}` : undefined}>
          {core.address || core.name}
        </span>
      ) : targetsFailed ? (
        noDeploy
      ) : (
        <span className="t-faint">No core deployed</span>
      ),
    ],
    ["Release", r.release ? <><span className="t-mono">{String(r.release)}</span>{deployedAt && <>{sep}deployed {ago(deployedAt)}</>}</> : noDeploy],
    ["PLMN", plmn ? <span className="t-mono">{plmn}</span> : slices === null ? noNms : noDeploy],
    [
      "Slice",
      slices === null ? (
        noNms
      ) : slices.length ? (
        <>
          {slices.slice(0, 2).map((s, k) => (
            <span key={s.name || k} style={{ display: "block" }}>
              {s["slice-name"] || s.name}
              {sep}<Term t="S-NSSAI" /> <span className="t-mono">{s["slice-id"]?.sst}{s["slice-id"]?.sd ? `/${s["slice-id"].sd}` : ""}</span>
            </span>
          ))}
          {slices.length > 2 && <span className="t-faint">+{slices.length - 2} more</span>}
        </>
      ) : (
        <span className="t-faint">No slice yet</span>
      ),
    ],
    ["TAC", slices === null ? noNms : tacs.length ? <span className="t-mono">{tacs.join(", ")}</span> : <span className="t-faint">None configured</span>],
    ["Data network", r.dnn ? <>{String(r.dnn)}{r.ue_pool && <>{sep}<span className="t-mono">{String(r.ue_pool)}</span></>}</> : noDeploy],
    [
      "User plane",
      r.upf_type || r.upf_mode ? (
        <span title={r.upf_ports ? `Ports ${r.upf_ports}` : undefined}>
          {r.upf_type === "eupf" ? "eUPF" : "BESS"}
          {r.upf_mode && <>{sep}{EUPF_MODE_LABEL[r.upf_mode as UpfMode] ?? String(r.upf_mode)}</>}
        </span>
      ) : (
        noDeploy
      ),
    ],
    ["Subscribers", sims === undefined ? <span className="t-faint">…</span> : sims === null ? noNms : <Link href="/core/subscribers">{sims}</Link>],
  ];
  const ranRows: [string, ReactNode][] = [
    [
      "gNBs on N2",
      gnb === null ? (
        <span className="t-faint" title="TOSSI Agents read the AMF's N2 connections">Not measured</span>
      ) : gnb.length ? (
        gnb.map((g, k) => (
          <span key={k} style={{ display: "block" }}>
            <span className="t-mono">{g.name}</span>
            {g.addr && <>{sep}<span className="t-mono">{g.addr}</span></>}
          </span>
        ))
      ) : (
        <span className="t-faint">None connected</span>
      ),
    ],
    ...(ranStacks.length
      ? ([["RAN stack", ranStacks.map((s, k) => <span key={k} style={{ display: "block" }}>{s.name} on <span className="t-mono">{s.address}</span></span>)]] as [string, ReactNode][])
      : []),
  ];
  return (
    <Card>
      {head}
      <div className="t-card__body t-ov-config">
        <div className="t-ov-sub">TOSSI Core</div>
        <Kv rows={coreRows} />
        <div className="t-ov-sub">TOSSI RAN</div>
        <Kv rows={ranRows} />
      </div>
    </Card>
  );
}
