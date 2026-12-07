// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { RanNetTabs } from "@/components/tossi/ran/tabs/RanTab";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Seg } from "@/components/tossi/ui";
import { useRanPoll } from "@/utils/ran/api";
import { useAgents } from "@/utils/agents/hooks";
import type { Agent, KpiGroup, KpiReading } from "@/utils/agents/types";
import { AgentsOffline, Card, Empty, PageHead, Term, ago, stampZ, useNow } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { ConCells, ConMeters, ConShare, Console, type ConCounter, type ConPart } from "@/components/tossi/console/Console";
import { State, Summary, type Tally } from "@/components/tossi/Summary";

// "all" is the /kpis page (every group, for old links); "core" and "ran" are the TOSSI Core and TOSSI RAN pages. Each
// shows the same data, filtered. Every value is a TOSSI Agents reading as its agent last sent it: per agent, the KPIs
// (rates, counts, bitrates) first, then its pass/fail health checks.
export type KpiScope = "all" | "core" | "ran";

// Pass/fail checks: the agent sends 1 when the check passes and 0 when it fails.
// "UEs connected" is a count, so only "AMF connected" counts as a check among the "connected" names.
const CHECK_NAME = / (ok|stable|serving|cleared|applied|ready)$/i;
const CHECK_NAMES = ["AMF connected", "SMF instance one"];
/** a pass/fail check by its name, with or without a value yet */
const isCheckName = (name: string) => CHECK_NAME.test(name) || CHECK_NAMES.includes(name);
export const isCheckReading = (r: Pick<KpiReading, "name" | "value">) => (r.value === 0 || r.value === 1) && isCheckName(r.name);

// What each reading is, in 3GPP words where there are some (TS 28.552 names the 5G core's and the NR cell's
// measurements), and what it means for the operator; keyed by the name live.ts humanize() gives the agent's key. A
// reading that is not listed keeps its own name, tidied by readingLabel.
type Info = { label: string; means: string };
const KPI_INFO: Record<string, Info> = {
  // the control plane (core agent)
  "Registration success rate": { label: "Registration success rate", means: "Registrations the AMF accepted, last 15 min." },
  "Connected GNB count": { label: "gNBs on N2", means: "gNBs with a live N2 (SCTP) association to the AMF." },
  "PDU session success rate": { label: "PDU session establishment success rate", means: "PDU sessions the SMF set up, last 15 min." },
  "PFCP failure rate": { label: "PFCP failures on N4", means: "PFCP messages between the SMF and the UPF that did not succeed, per second." },
  "NRF AUSF discovery failures": { label: "NRF registration and discovery failures", means: "Register or discovery requests to the NRF that failed, per second." },
  "N4 association stable": { label: "N4 association stable", means: "The SMF–UPF PFCP link has not reset." },
  "Nwdaf nf load": { label: "Highest NF load (NWDAF)", means: "The busiest core function's load, as the NWDAF reports it." },
  "Nwdaf slice load": { label: "Fullest slice (NWDAF)", means: "The fullest slice's PDU sessions, as a share of what the slice is sized for." },
  "Nwdaf nsi load": { label: "Fullest network slice instance", means: "The fullest network slice instance's load, as the NWDAF reports it." },
  "Nwdaf registered UES": { label: "Registered UEs", means: "UEs registered in every slice, as the AMF reports them to the NWDAF." },
  "Nwdaf slice DL bps": { label: "Slice DL throughput", means: "Downlink traffic of every slice, as the UPFs report it to the NWDAF." },
  "Nwdaf slice UL bps": { label: "Slice UL throughput", means: "Uplink traffic of every slice, as the UPFs report it to the NWDAF." },
  "Nwdaf slice sessions": { label: "Sessions with traffic", means: "PDU sessions the UPFs report user-plane traffic for." },
  "Nwdaf data sources": { label: "Data sources reporting", means: "Of the AMF, SMF and UPF, how many report their events to the NWDAF (3 is all)." },
  // the user plane (UPF agent)
  "Active PFCP sessions": { label: "Active PFCP sessions", means: "Sessions the UPF holds now: about one per PDU session." },
  "UPF throughput bps": { label: "UPF throughput", means: "Traffic through the UPF, downlink plus uplink." },
  // the gNB's central unit (CU agent)
  "AMF connected": { label: "N2 to the AMF", means: "Every CU-CP has its NGAP association to the AMF up." },
  "RRC setup success rate": { label: "RRC setup success rate", means: "RRC setups that succeeded, last 15 min." },
  "PDU session setup success rate": { label: "PDU session resource setup success rate", means: "PDU session resources the CU set up, last 15 min." },
  "RRC connected UES": { label: "RRC-connected UEs (mean)", means: "UEs in RRC connected state, all CUs." },
  "Handover success rate": { label: "Handover success rate", means: "Handovers that completed, as a share of attempts." },
  "PDCP DL mbps": { label: "PDCP DL throughput", means: "Downlink traffic through the CU-UP's PDCP layer, all CUs." },
  "PDCP UL mbps": { label: "PDCP UL throughput", means: "Uplink traffic through the CU-UP's PDCP layer, all CUs." },
  "CU CPU percent": { label: "CU CPU", means: "CPU used by the CU processes." },
  // the gNB's distributed unit (DU agent)
  "Cells on air": { label: "Cells on air", means: "Cells that report scheduler metrics: transmitting and able to serve UEs." },
  "UES connected": { label: "UEs connected", means: "UEs the DUs schedule now, all cells." },
  "DL throughput mbps": { label: "DL throughput (all UEs)", means: "Downlink bitrate summed over every UE on every DU." },
  "UL throughput mbps": { label: "UL throughput (all UEs)", means: "Uplink bitrate summed over every UE on every DU." },
  "DL HARQ success": { label: "DL HARQ success", means: "Downlink transport blocks the UEs acknowledged, as a share of all sent." },
  "UL HARQ success": { label: "UL HARQ success", means: "Uplink transport blocks the DU decoded, as a share of all received." },
  "Late harqs": { label: "Late HARQs", means: "HARQ feedback that came too late. Healthy below 1 %." },
  "UL BLER": { label: "UL BLER", means: "Uplink transport blocks that failed. Healthy at 10 % or less." },
  "OFH UL on time": { label: "Fronthaul UL on time", means: "Uplink fronthaul packets from the RU that arrived in time (split 7.2 only)." },
  "DU CPU percent": { label: "DU CPU", means: "CPU used by the DU processes." },
  // a server (infra agent)
  "Node ready": { label: "Kubernetes node ready", means: "The server's Kubernetes node reports Ready." },
};

export type ReadingText = { text: string; unit?: string; none: boolean; check?: "ok" | "failing"; /** the value in the unit shown, for a count-up */ num?: number };
const num = (v: number, digits = 1) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: digits }).format(v);

/** A reading's value as shown, for this page, the Overview and gNB inventory. A check reads "OK" or "Failing" (the
 *  agent's own verdict when it sends one). "* success rate" is a share, shown as % (×100 when the agent sends 0–1); a
 *  HARQ success, a time-on-time share or a BLER is in % when its detail says "%", else a 0–1 share; a reading counted
 *  per second ("msgs/s" in its detail) is msg/s, never %; "* bps" and "* mbps" are Mbit/s; "* percent" and a load
 *  whose detail is in % carry the % unit. Anything else is the plain number. */
export function formatReading(r: Pick<KpiReading, "name" | "value" | "detail"> & { healthy?: boolean | null }): ReadingText {
  const v = r.value;
  if (v === null) return { text: /^idle\b/i.test(r.detail) ? "Idle" : "—", none: true };
  const n = r.name.toLowerCase();
  if (isCheckReading({ name: r.name, value: v })) {
    const ok = typeof r.healthy === "boolean" ? r.healthy : v === 1;
    return { text: ok ? "OK" : "Failing", none: false, check: ok ? "ok" : "failing" };
  }
  const as = (x: number, unit: string, digits = 1): ReadingText => ({ text: x.toFixed(digits), unit, none: false, num: x });
  // below 1 Mbit/s in kbit/s: a few UEs' traffic would read 0.0 Mbit/s
  if (/ bps$/.test(n)) return v < 1e6 ? as(v / 1e3, "kbit/s") : as(v / 1e6, "Mbit/s");
  if (/ mbps$/.test(n)) return as(v, "Mbit/s");
  if (/\/s\b/.test(r.detail) && !/bit\/s/i.test(r.detail)) return { text: num(v, 2), unit: "msg/s", none: false, num: v };
  if (/ success rate$/.test(n)) return as(v <= 1 ? v * 100 : v, "%");
  if (/ (success|on time|bler)$/.test(n)) return as(/%/.test(r.detail) || v > 1 ? v : v * 100, "%");
  if (/ percent$/.test(n) || (/ load$/.test(n) && /%/.test(r.detail))) return { text: num(v), unit: "%", none: false, num: v };
  return { text: num(v), none: false, num: v };
}

/** A reading's name as shown: its 3GPP name where KPI_INFO has one. Otherwise the agents' keys arrive humanized
 *  ("UES connected", "Nwdaf nf load"), and this page and the Overview match readings by those names, so only the label
 *  is tidied: the unit goes (the value carries it), a check loses its "ok" (it reads OK or Failing), and acronyms get
 *  their case back. */
export function readingLabel(name: string): string {
  if (KPI_INFO[name]) return KPI_INFO[name].label;
  return name
    .replace(/ (bps|mbps|percent)$/i, "")
    .replace(/ ok$/i, "")
    .replace(/\bUES\b/g, "UEs")
    .replace(/\bGNB\b/g, "gNB")
    .replace(/\bharqs\b/gi, "HARQs")
    .replace(/\b(nwdaf|nf|nat|l2)\b/gi, (w) => w.toUpperCase());
}
/** what a reading means, for its title; undefined when KPI_INFO does not know it */
export const readingMeans = (name: string): string | undefined => KPI_INFO[name]?.means;

// Readings whose failure means the element is down, not just degraded (same list as the Overview's AVAIL).
const DOWN_WHEN_FAILING = ["Cells on air", "AMF connected", "Connected GNB count", "AMF serving", "N4 association stable", "UPF stable", "UE pool route ok", "UE pool nat ok", "IP forward ok"];
// The core server's own checks, read by the infra agent on that server; the Overview's
// control plane, user plane, N4 and N6 states use them (its CP_HOST, N4, UP_HOST and N6_HOST).
const CORE_HOST = [
  "AMF serving",
  "NRF profiles ok",
  "Dead peers cleared",
  "SMF instance one",
  "N4 association stable",
  "UPF stable",
  "UPF routes ok",
  "UPF config applied",
  "UE sessions ok",
  "UPF subnet route ok",
  "UPF l2 adjacency ok",
  "UPF l2 neighbors ok",
  "UE pool route ok",
  "UE pool nat ok",
  "IP forward ok",
];

const norm = (a?: string) => (a && /^\d+-\d+-\d+-\d+$/.test(a) ? a.replace(/-/g, ".") : a ?? "");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const since = (iso: string, now: number) => ago(iso, now).replace(/ ago$/, "");

const HEAD: Record<KpiScope, { title: string; sub: ReactNode; none: string; silent: (t: string) => string }> = {
  all: {
    title: "KPIs",
    sub: (
      <>
        Every agent&apos;s readings: core, user plane, RAN and servers.
      </>
    ),
    none: "No agent has sent a reading yet.",
    silent: (t) => `None of these agents has reported for ${t}.`,
  },
  core: {
    title: "Core KPIs",
    sub: (
      <>
        Readings from the core agents: <Term t="AMF" />, <Term t="SMF" />, <Term t="AUSF" />, <Term t="NRF" /> and <Term t="UPF" />.
      </>
    ),
    none: "No readings yet. The core agents send them once running.",
    silent: (t) => `The core agents have not reported for ${t}.`,
  },
  ran: {
    title: "RAN overview",
    sub: (
      <>
        Readings from the gNB&apos;s <Term t="CU" /> and <Term t="DU" /> agents. Per-cell radio KPIs: <Link href="/ran/cells">Cells</Link>.
      </>
    ),
    none: "No readings yet. The CU and DU agents send them once running.",
    silent: (t) => `The RAN agents have not reported for ${t}.`,
  },
};

type Shown = { key: string; title: string; meta: ReactNode; readings: KpiReading[]; agent?: Agent; stale: boolean; where?: string };

function Reading({ r, stale, asOf }: { r: KpiReading; stale: boolean; asOf: string }) {
  const f = formatReading(r);
  const failing = r.healthy === false;
  const tone = DOWN_WHEN_FAILING.includes(r.name) ? "danger" : "warn";
  const means = readingMeans(r.name);
  return (
    <div className="t-kpi" title={stale ? `${asOf}${r.detail ? `. ${r.detail}` : ""}` : r.detail}>
      <div className="t-kpi__label">
        {means ? (
          <abbr className="t-abbr" title={means}>
            {readingLabel(r.name)}
          </abbr>
        ) : (
          readingLabel(r.name)
        )}
      </div>
      <div className="t-kpi__valrow">
        {f.check ? (
          // a check says its result in words; its colour is the status, faded once the agent is silent
          <span className={`t-kpi__value t-kpi__value--check ${stale ? "is-stale" : f.check === "ok" ? "is-ok" : `is-${tone}`}`}>
            {f.check === "ok" ? <Icon.check size={16} width={2.6} /> : <Icon.x size={16} width={2.6} />}
            {f.check === "ok" ? (stale ? "OK at last report" : "OK") : stale ? "Failing at last report" : "Failing"}
          </span>
        ) : (
          <span className={`t-kpi__value${f.none ? " t-kpi__value--none" : ""}`}>
            {f.text}
            {f.unit && <span className="t-kpi__unit">{f.unit}</span>}
          </span>
        )}
        {failing && !f.check && (
          <span className={`t-kpi__state ${stale ? "is-stale" : `t-kpi__state--${tone}`}`}>
            <Icon.x size={12} width={2.6} />
            {stale ? "Failing at last report" : "Failing"}
          </span>
        )}
      </div>
      {r.detail && <div className="t-kpi__desc">{r.detail}</div>}
    </div>
  );
}

// the readings each page's console shows large, in order of preference; the first three the agents report are shown
// (names match case-insensitively: the agents' "ues" reads "UES")
const WATCH: Record<KpiScope, { name: string; label: string; href?: string }[]> = {
  all: [
    { name: "Connected GNB count", label: "gNBs on N2", href: "/core/inventory" },
    { name: "Cells on air", label: "cells on air", href: "/ran/cells" },
    { name: "UEs connected", label: "UEs connected", href: "/ran/ues" },
  ],
  core: [
    { name: "Connected GNB count", label: "gNBs on N2", href: "/core/inventory" },
    { name: "Active PFCP sessions", label: "active PFCP sessions" },
    { name: "UPF throughput bps", label: "UPF throughput" },
    { name: "Registration success rate", label: "registration success" },
    { name: "PDU session success rate", label: "PDU session success" },
  ],
  ran: [
    { name: "Cells on air", label: "cells on air", href: "/ran/cells" },
    { name: "UEs connected", label: "UEs connected", href: "/ran/ues" },
    { name: "DL throughput mbps", label: "DL throughput, all UEs" },
    { name: "RRC connected UEs", label: "RRC-connected UEs" },
    { name: "RRC setup success rate", label: "RRC setup success" },
  ],
};

// a reading as a console number: a share as %, bit/s as Mbit/s, so it can count up
function counterOf(r: KpiReading): Pick<ConCounter, "value" | "text" | "unit" | "decimals"> {
  const f = formatReading(r);
  // an idle rate (no attempts) says "Idle", as its tile does; a missing value shows as "—"
  if (f.none || f.check || f.num === undefined) return { value: null, text: f.none && f.text !== "Idle" ? undefined : f.text };
  return { value: f.num, decimals: Number.isInteger(f.num) ? 0 : 1, unit: f.unit ? ` ${f.unit}` : undefined };
}

// The console counts as the groups below do: a health check is a pass/fail check (by its name), any other reading is a
// KPI. A KPI its agent marks failing (past its limit) counts as failing too, though it is no check.
const failingNow = (r: KpiReading) => r.healthy === false || (r.healthy === null && isCheckReading(r) && r.value === 0);
const FAILING = "Health checks that fail, and KPIs their agent marks failing";

// what the console and the Core KPIs summary both show: the counts, the headline, the loads and the checks
function summarize(scope: KpiScope, shown: Shown[]) {
  const all = shown.flatMap((g) => g.readings.map((r) => ({ r, g })));
  const checks = all.filter(({ r }) => isCheckName(r.name));
  const kpis = all.filter(({ r }) => !isCheckName(r.name));
  const failing = all.filter(({ r }) => failingNow(r));
  const checksFailing = checks.filter(({ r }) => failingNow(r)).length;
  const kpisFailing = failing.length - checksFailing;
  const none = checks.filter(({ r }) => r.value === null && r.healthy === null);
  const passing = checks.length - checksFailing - none.length;
  // KPIs with a value that is not failing
  const values = kpis.filter(({ r }) => r.value !== null && !failingNow(r)).length;
  const reporting = all.filter(({ r }) => r.value !== null).length;
  const agentsUp = shown.filter((g) => !g.stale).length;
  const stale = shown.every((g) => g.stale);
  const noun = scope === "core" ? "core " : scope === "ran" ? "RAN " : "";

  const find = (name: string) => all.find(({ r }) => r.name.toLowerCase() === name.toLowerCase());
  // each number is as current as its own agent: one silent agent among several leaves its values last known
  const watched = WATCH[scope].flatMap((w) => {
    const x = find(w.name);
    return x ? [{ w, r: x.r, old: x.g.stale }] : [];
  });
  const picks = [...watched.filter((x) => x.r.value !== null), ...watched.filter((x) => x.r.value === null)].slice(0, 3);
  // checks whose agent is silent while others report: counted as they last read, and said so
  const checksOld = stale ? 0 : checks.filter(({ g }) => g.stale).length;
  // a failure is as current as its own agent: what a silent agent last sent is at last report, said apart from what the
  // reporting agents send now
  const failingOld = failing.filter(({ g }) => g.stale).length;
  const checksFailingOld = checks.filter(({ r, g }) => g.stale && failingNow(r)).length;
  const oldOf = (n: number, old: number) => (stale || !old ? "" : old === n ? " at last report" : ` (${old} at last report)`);

  // the KPIs an operator watches come first, then the health checks, then whether the agents report at all
  const counters: ConCounter[] = [
    ...picks.map(
      ({ w, r, old }): ConCounter => ({
        key: w.name,
        label: w.label,
        href: w.href,
        // each part a sentence of its own (the meanings end in a full stop; the agents' details do not)
        title: [readingMeans(r.name), r.detail, old ? "Last known: its agent is not reporting" : ""].filter((x): x is string => !!x).map((x) => x.replace(/\.?$/, ".")).join(" "),
        tone: r.healthy === false ? "danger" : "none",
        stale: old,
        ...counterOf(r),
      }),
    ),
    {
      key: "pass",
      label: `${noun}checks passing`,
      value: passing,
      of: checks.length,
      tone: failing.length ? "none" : "ok",
      stale,
      title: checksOld ? `${checksOld} of these ${checks.length} checks are as last reported: their agent is not reporting` : undefined,
    },
    {
      key: "fail",
      label: "failing",
      value: failing.length,
      title: failingOld ? `${FAILING}. ${failingOld === failing.length ? "All" : `${failingOld} of them`} as last reported: their agent is not reporting` : FAILING,
      tone: failing.some(({ r }) => DOWN_WHEN_FAILING.includes(r.name)) ? "danger" : failing.length ? "warn" : "none",
      stale: stale || (failing.length > 0 && failingOld === failing.length),
    },
    { key: "agents", label: "agents reporting", value: agentsUp, of: shown.length, tone: agentsUp < shown.length ? "warn" : "none", href: "/agents" },
  ];

  // every agent here has stopped reporting: the verdicts are the ones they last sent, and the title says so
  const atLast = stale ? " at last report" : "";
  const fails = [
    checksFailing ? `${checksFailing} of ${checks.length} ${noun}checks failing${oldOf(checksFailing, checksFailingOld)}` : "",
    kpisFailing ? `${plural(kpisFailing, "KPI")} failing${oldOf(kpisFailing, failingOld - checksFailingOld)}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  const allPass = passing === checks.length;
  const passed = `${allPass ? (passing === 1 ? `The ${noun}check` : `All ${passing} ${noun}checks`) : `${passing} of ${checks.length} ${noun}checks`} ${stale ? "passed" : allPass && passing === 1 ? "passes" : "pass"}`;
  const title = fails
    ? `${fails}${atLast}`
    : !checks.length
      ? `${plural(reporting, "reading")} from ${plural(shown.length, "agent")}`
      : none.length === checks.length
        ? `No ${noun}check has a reading yet`
        : `${passed}${atLast}${none.length ? `, ${none.length} without a reading` : ""}`;
  // with a failure, the headline says when each failure is from; with none, how many of the passing checks are old
  const headline = checksOld && !fails ? `${title} (${checksOld} at last report)` : title;
  const names = failing.map(({ r }) => readingLabel(r.name));
  const sub = names.length
    ? `Failing: ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`
    : `${plural(kpis.length, "KPI")} and ${plural(checks.length, "health check")} from ${plural(shown.length, "agent")}`;

  // shares and loads: the readings in %, a CPU or load past 75 % in amber, past 90 % in red
  const loads = all
    .filter(({ r }) => r.value !== null && formatReading(r).unit === "%")
    .map(({ r, g }) => {
      const v = counterOf(r).value ?? 0;
      const busy = /cpu|load/i.test(r.name);
      const tone = r.healthy === false || (busy && v >= 90) ? "danger" : busy && v >= 75 ? "warn" : "teal";
      return { key: `${g.key}-${r.name}`, label: readingLabel(r.name), value: v, unit: "%", decimals: Number.isInteger(v) ? 0 : 1, tone, title: `${g.title}${r.detail ? `: ${r.detail}` : ""}` } as const;
    });

  const cells: ConPart[] = checks.map(({ r, g }) => {
    const bad = failingNow(r);
    const empty = r.value === null && r.healthy === null;
    return {
      key: `${g.key}-${r.name}`,
      label: readingLabel(r.name),
      value: 1,
      tone: empty ? "idle" : bad ? (DOWN_WHEN_FAILING.includes(r.name) ? "danger" : "warn") : "ok",
      title: `${g.title}, ${readingLabel(r.name)}: ${empty ? "no reading" : bad ? "failing" : "OK"}${g.stale ? " at last report" : ""}${r.detail ? `. ${r.detail}` : ""}`,
    };
  });

  return { counters, headline, sub, loads, cells, passing, failing, values, checksFailing, none, all, noun };
}

function KpiConsole({ scope, shown, live, now, lastSeen }: { scope: KpiScope; shown: Shown[]; live: boolean; now: number; lastSeen?: string }) {
  const { counters, headline, sub, loads, cells, passing, failing, values, checksFailing, none, all, noun } = summarize(scope, shown);
  return (
    <Console
      label={`${HEAD[scope].title} at a glance`}
      title={headline}
      sub={sub}
      side={!live ? "TOSSI Agents not answering" : lastSeen ? `Last report ${ago(lastSeen, now)}` : "No report yet"}
      counters={counters}
    >
      <ConShare
        title="Readings"
        parts={[
          { key: "ok", label: "checks passing", value: passing, tone: "ok" },
          { key: "bad", label: "failing", value: failing.length, tone: "danger", title: FAILING },
          { key: "val", label: "KPI values", value: values, tone: "teal", title: "KPIs with a value that is not failing" },
          { key: "none", label: "no reading yet", value: all.length - passing - failing.length - values, tone: "idle" },
        ]}
        unit="readings"
      />
      {loads.length > 0 && <ConMeters title="Loads and success rates" rows={loads} />}
      {cells.length > 0 && <ConCells title={noun ? `${noun.charAt(0).toUpperCase()}${noun.slice(1)}health checks` : "Health checks"} cells={cells} meta={`${passing} passing, ${checksFailing} failing, ${none.length} without a reading`} wide />}
    </Console>
  );
}

// Core KPIs (redesign 2026-12-05, tossi-nms-ui-research/CORE-DESIGN.md): the summary card every Core page opens with,
// then one section per agent: its KPIs in a table, its health checks under them. RAN overview and /kpis keep the console.
const cap = (l: string) => (/^[a-z][A-Z]/.test(l) ? l : `${l.charAt(0).toUpperCase()}${l.slice(1)}`);

/** Core KPIs and RAN KPIs: the summary card, then one table per agent */
function CoreKpis({ scope, shown, live, now, lastSeen, staleNote }: { scope: "core" | "ran"; shown: Shown[]; live: boolean; now: number; lastSeen?: string; staleNote: string | null }) {
  const s = summarize(scope, shown);
  const who = scope === "core" ? "the core agents" : "the RAN agents";
  const tallies: Tally[] = s.counters.map((c) => ({
    k: c.key,
    label: cap(c.label),
    n: c.value === null ? null : Number(c.value.toFixed(c.decimals ?? 0)),
    text: c.value === null ? c.text : undefined,
    unit: c.unit?.trim() || undefined,
    means: [c.of != null && `Out of ${c.of}`, c.stale && "Last known"].filter(Boolean).join(", ") || undefined,
    tone: c.tone === "ok" || c.tone === "warn" || c.tone === "danger" ? c.tone : undefined,
    href: c.href,
    title: c.title,
  }));
  const empty = s.all.length - s.passing - s.failing.length - s.values;
  const lines = [s.sub, empty > 0 && `${plural(empty, "reading")} without a value yet.`, staleNote];
  const source = !live ? "TOSSI Agents are not answering." : lastSeen ? `From ${who}. Last report ${ago(lastSeen, now)}.` : `No report from ${who} yet.`;

  return (
    <>
      <Summary id="kpi-head" title={s.headline} lines={lines} source={source} tallies={tallies} />
      {shown.map((g) => {
        const seen = g.agent?.lastSeen;
        const kpis = g.readings.filter((r) => !isCheckName(r.name));
        const checks = g.readings.filter((r) => isCheckName(r.name));
        const okChecks = checks.filter((r) => !failingNow(r) && !(r.value === null && r.healthy === null)).length;
        const meta = [kpis.length ? plural(kpis.length, "KPI") : "", checks.length ? plural(checks.length, "health check") : ""].filter(Boolean).join(", ");
        const old = g.stale ? ", at last report" : "";
        return (
          <section key={g.key} className="t-alm-list t-core-sec" aria-labelledby={`kg-${g.key}`}>
            <div className="t-core-sec__head">
              <h2 id={`kg-${g.key}`}>{g.title}</h2>
              <p>
                {meta}
                {g.meta && <>, {g.meta}</>}.
              </p>
              <span className="t-senf-state" title={seen ? `Last report ${stampZ(seen)}` : undefined}>
                <State tone={g.stale ? "warn" : seen ? "ok" : "idle"}>
                  {seen ? `${g.stale ? "Not reporting, last report" : "Last report"} ${ago(seen, now)}` : "No report yet"}
                </State>
              </span>
            </div>
            <div className="t-alm-scroll">
              <table className="t-alm-table t-kpi-table">
                <thead>
                  <tr>
                    <th scope="col">{kpis.length ? "Reading" : "Check"}</th>
                    <th scope="col">{kpis.length ? "Value" : "Result"}</th>
                    <th scope="col">Detail from the agent</th>
                  </tr>
                </thead>
                {kpis.length > 0 && (
                  <tbody>
                    {kpis.map((r) => {
                      const f = formatReading(r);
                      const bad = r.healthy === false;
                      return (
                        <tr key={r.name}>
                          <th scope="row">
                            {readingLabel(r.name)}
                            {readingMeans(r.name) && <span>{readingMeans(r.name)}</span>}
                          </th>
                          <td className="t-num">
                            <b className={f.none ? "is-none" : undefined}>{f.text}</b>
                            {f.unit && ` ${f.unit}`}
                            {bad && (
                              <State tone={g.stale ? "idle" : DOWN_WHEN_FAILING.includes(r.name) ? "danger" : "warn"}>{`Failing${old}`}</State>
                            )}
                            {g.stale && !bad && <span className="t-faint">At last report</span>}
                          </td>
                          <td>{r.detail ? cap(r.detail) : <span className="t-faint">None</span>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                )}
                {checks.length > 0 && (
                  <tbody>
                    {kpis.length > 0 && (
                      <tr className="t-kpi-table__sub">
                        <th scope="colgroup" colSpan={3}>
                          Health checks, {okChecks} of {checks.length} passing{old}
                        </th>
                      </tr>
                    )}
                    {checks.map((r) => {
                      const empty = r.value === null && r.healthy === null;
                      const bad = failingNow(r);
                      return (
                        <tr key={r.name}>
                          <th scope="row">
                            {readingLabel(r.name)}
                            {readingMeans(r.name) && <span>{readingMeans(r.name)}</span>}
                          </th>
                          <td>
                            <State tone={empty ? "idle" : g.stale ? "idle" : bad ? (DOWN_WHEN_FAILING.includes(r.name) ? "danger" : "warn") : "ok"}>
                              {empty ? "No reading yet" : `${bad ? "Failing" : "OK"}${old}`}
                            </State>
                          </td>
                          <td>{r.detail ? cap(r.detail) : <span className="t-faint">None</span>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                )}
              </table>
            </div>
          </section>
        );
      })}
    </>
  );
}

export default function KpiView({ scope }: { scope: KpiScope }) {
  const q = useAgents();
  const { data } = q;
  const now = useNow(5000);
  // after a failed refetch the agents are not answering, so every reading is from before
  const live = q.status === "success";
  const agents = data?.agents ?? [];
  const agentOf = (id: string) => agents.find((a) => a.id === id);
  const isStale = (a?: Agent) => !live || a?.state === "unreachable";
  const head = HEAD[scope];
  const kpiGroups: KpiGroup[] = data?.kpiGroups ?? [];

  // every stack has its own agents (operator 2026-11-27: "two stacks, a third, a fourth ... I want all"): each group says
  // its stack, and the page shows All of them or the one picked
  const ranRun = useRanPoll<{ running: { stack: string; server: string; address: string }[] }>("/api/deploy/running", 30000);
  const [pick, setPick] = useState("all");
  const where = (a?: Agent) => norm(a?.server) || "";
  const stackName = (w: string) => {
    const names = (ranRun.data?.running ?? []).filter((r) => (r.address || norm(r.server)) === w).map((r) => r.stack);
    return names.length ? `${names.join(", ")} on ${w}` : w || "this TOSSI host";
  };
  // live readings: every agent's group on /kpis, else only the agents of this page's domain
  const all: Shown[] = kpiGroups
    .filter((g) => scope === "all" || g.domain === scope)
    .map((g) => {
      const agent = agentOf(g.agent);
      return { key: g.agent, title: g.title, meta: "", readings: g.readings, agent, stale: isStale(agent), where: where(agent) };
    });
  const stacks = Array.from(new Set(all.map((g) => g.where ?? ""))).sort();
  const many = stacks.length > 1;
  const shown: Shown[] = (many && pick !== "all" ? all.filter((g) => g.where === pick) : all).map((g) =>
    many ? { ...g, meta: <>{stackName(g.where ?? "")}</> } : g);

  // /core/kpis: the NWDAF's analytics and what it collects in a section of their own (the control-plane agent reads
  // them, so they come in its group)
  if (scope === "core") {
    const isNwdaf = (r: KpiReading) => /^Nwdaf /.test(r.name);
    const from = shown.find((g) => g.readings.some(isNwdaf));
    if (from) {
      shown.splice(shown.indexOf(from) + 1, 0, {
        key: `nwdaf-${from.key}`,
        title: "Network analytics (NWDAF)",
        meta: <>from the core&apos;s NWDAF</>,
        readings: from.readings.filter(isNwdaf),
        agent: from.agent,
        stale: from.stale,
      });
      from.readings = from.readings.filter((r) => !isNwdaf(r));
    }
  }

  // /core/kpis also shows the core server's own checks from its infra agent (the server the core agents run on)
  if (scope === "core") {
    const coreServers = new Set(agents.filter((a) => a.domain === "core" && a.server).map((a) => norm(a.server)));
    const host = agents.find((a) => a.domain === "infra" && !!a.server && coreServers.has(norm(a.server)));
    const hostGroup = host && kpiGroups.find((g) => g.agent === host.id);
    const readings = hostGroup ? CORE_HOST.map((n) => hostGroup.readings.find((r) => r.name === n)).filter((r): r is KpiReading => !!r) : [];
    if (host && readings.length)
      shown.push({
        key: `host-${host.id}`,
        title: "Core server checks",
        meta: (
          <>
            from the infra agent on <span className="t-mono">{norm(host.server)}</span>
          </>
        ),
        readings,
        agent: host,
        stale: isStale(host),
      });
  }

  // one line for the page when nothing on it is current
  const lastSeen = shown
    .map((g) => g.agent?.lastSeen)
    .filter((x): x is string => !!x)
    .sort()
    .slice(-1)[0];
  const allStale = shown.length > 0 && shown.every((g) => g.stale);
  const updated = q.dataUpdatedAt ? new Date(q.dataUpdatedAt).toISOString() : undefined;
  const staleNote = !allStale
    ? null
    : !live
      ? `TOSSI Agents are not answering${updated ? ` for ${since(updated, now)}` : ""}. The values below are from their last answer.`
      : lastSeen
        ? `${head.silent(since(lastSeen, now))} The values below are from their last report.`
        : "No report from these agents yet.";

  return (
    <>
      <PageHead title={head.title} sub={head.sub}
        actions={scope !== "all" ? <button type="button" className="t-btn" onClick={() => q.refetch()}>Refresh</button> : undefined} />
      {scope === "ran" && <RanNetTabs />}
      {many && (
        <div className="t-kpi-stacks">
          <span className="t-faint">Stack</span>
          <Seg options={[{ value: "all", label: `All (${stacks.length})` }, ...stacks.map((w) => ({ value: w, label: stackName(w) }))]}
            value={stacks.includes(pick) ? pick : "all"} onChange={setPick} />
        </div>
      )}
      {shown.length > 0 && scope === "all" && <KpiConsole scope={scope} shown={shown} live={live} now={now} lastSeen={lastSeen} />}
      {shown.length && scope !== "all" ? (
        <CoreKpis scope={scope} shown={shown} live={live} now={now} lastSeen={lastSeen} staleNote={staleNote} />
      ) : shown.length ? (
        <>
          {staleNote && (
            <div className="t-banner t-banner--warn" role="status" style={{ marginBottom: 16 }}>
              <Icon.clock size={18} />
              {staleNote}
            </div>
          )}
          <div className="t-stack t-kpigroups">
            {shown.map((g) => {
              const seen = g.agent?.lastSeen;
              const asOf = seen ? `As of ${ago(seen, now)}` : "Not reporting";
              // the KPIs first, then the pass/fail checks, so a rate is never read as a verdict
              const kpis = g.readings.filter((r) => !isCheckName(r.name));
              const checks = g.readings.filter((r) => isCheckName(r.name));
              const okChecks = checks.filter((r) => !failingNow(r) && !(r.value === null && r.healthy === null)).length;
              const meta = [kpis.length ? plural(kpis.length, "KPI") : "", checks.length ? plural(checks.length, "health check") : ""].filter(Boolean).join(", ");
              return (
                <section key={g.key} className={`t-kpigroup${g.stale ? " is-stale" : ""}`}>
                  <h2 className="t-kpigroup__title">
                    {g.title}{" "}
                    <span className="t-card__meta">
                      {meta}
                      {g.meta && <> {g.meta}</>}
                    </span>
                    {(seen || g.stale) && (
                      <span className={`t-kpigroup__age${g.stale ? " is-stale" : ""}`} title={seen ? `Last report ${stampZ(seen)}` : undefined}>
                        {g.stale && <Icon.clock size={14} width={2} />}
                        {seen ? `${g.stale ? "Not reporting, last report" : "Last report"} ${ago(seen, now)}` : "No report yet"}
                      </span>
                    )}
                  </h2>
                  {kpis.length > 0 && (
                    <div className="t-kpigroup__grid">
                      {kpis.map((r) => (
                        <Reading key={r.name} r={r} stale={g.stale} asOf={asOf} />
                      ))}
                    </div>
                  )}
                  {checks.length > 0 && (
                    <>
                      <h3 className="t-kpigroup__sub">
                        Health checks <span className="t-card__meta">{`${okChecks} of ${checks.length} passing${g.stale ? " at last report" : ""}`}</span>
                      </h3>
                      <div className="t-kpigroup__grid t-kpigroup__grid--checks">
                        {checks.map((r) => (
                          <Reading key={r.name} r={r} stale={g.stale} asOf={asOf} />
                        ))}
                      </div>
                    </>
                  )}
                </section>
              );
            })}
          </div>
        </>
      ) : q.isPending ? (
        <div className="t-banner" role="status" style={{ marginBottom: 16 }}>
          <Icon.clock size={18} style={{ flex: "0 0 auto" }} />
          Reading the KPIs from TOSSI Agents…
        </div>
      ) : !data ? (
        <AgentsOffline what="KPIs" />
      ) : (
        <Card>
          <Empty
            icon="kpis"
            title={scope === "all" ? "No readings yet" : `No ${scope === "core" ? "core" : "RAN"} agent reports yet`}
            action={
              <Link className="t-btn" href={scope === "ran" ? "/ran/overview" : "/agents"}>
                {scope === "ran" ? "Open RAN overview" : "Open Agents"}
              </Link>
            }
          >
            {head.none}
          </Empty>
        </Card>
      )}
    </>
  );
}
