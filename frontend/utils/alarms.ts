// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useQuery } from "@tanstack/react-query";
import { standing, useAgents } from "@/utils/agents/hooks";
import type { Agent, Domain, Incident, IncidentStatus, KpiReading } from "@/utils/agents/types";
import { getTargets, getWorkloads, type LiveNf } from "@/utils/deploy";
import { RanUnauthorized, useRanPoll, type Alarm } from "@/utils/ran/api";
import { useAifAlarms, type AifAlarm } from "@/utils/platform";

// One alarm list for the whole network, the way a NOC works it: every source's faults in one place, the worst first,
// each with the page that acts on it. Nothing is made up here: every row is something a source reports. A source that
// stops answering is an alarm itself, so a quiet list means "nothing wrong", never "nothing heard".
//   TOSSI RAN      the RAN backend's alarms: a UE's BLER, CQI or SNR past its threshold, a process that exited, a
//                  remote-control link that dropped, the agent kill switch (its one-shot events stay on Alarms & events)
//   TOSSI Agents   the incidents they opened: being fixed, waiting for you, failed, or (history) closed;
//                  an agent that stopped reporting: its server's KPIs are last known until it is back
//   Deploy agent   a core network function that is not running or not ready
// Severities follow ITU-T X.733: critical when service is down, major when it is degraded, minor when it may degrade,
// warning before it becomes a fault. The RAN backend's "info" alarms read as warnings. Nothing here can acknowledge an
// alarm: no source keeps an acknowledgement, and one kept in this browser would be seen by no one else.

export type AlarmSeverity = "critical" | "major" | "minor" | "warning";
export type AlarmDomain = "Core" | "RAN" | "SMO" | "Servers";
export type AlarmState = "active" | "fixing" | "parked" | "waits for you" | "fix failed" | "set aside" | "cleared";
export type AlarmReporter = "TOSSI RAN" | "TOSSI Agents" | "Deploy agent" | "NMS";
export type NmsAlarm = {
  key: string;
  severity: AlarmSeverity;
  /** the part of the network at fault */
  domain: AlarmDomain;
  /** the managed object: what is at fault ("AMF on core-1", "UE 0x4601", "DU agent on 10.10.1.113") */
  object: string;
  /** the problem, in words */
  problem: string;
  reporter: AlarmReporter;
  /** epoch ms; null when the source does not say */
  raised: number | null;
  cleared: number | null;
  state: AlarmState;
  /** where to look at it and act on it */
  href: string;
  /** raised again back to back: one row, counted */
  count: number;
};

export const SEVERITIES: AlarmSeverity[] = ["critical", "major", "minor", "warning"];
export const SEVERITY_LABEL: Record<AlarmSeverity, string> = { critical: "Critical", major: "Major", minor: "Minor", warning: "Warning" };
/** what each severity means, for titles and the Alarms page's legend */
export const SEVERITY_MEANS: Record<AlarmSeverity, string> = {
  critical: "Service is down",
  major: "Service is degraded",
  minor: "May degrade service",
  warning: "Could become a fault",
};
const RANK: Record<AlarmSeverity, number> = { critical: 0, major: 1, minor: 2, warning: 3 };
/** the worst first, then the newest: the order a NOC works through them */
export const worstFirst = (xs: NmsAlarm[]) => [...xs].sort((a, b) => RANK[a.severity] - RANK[b.severity] || (b.raised ?? 0) - (a.raised ?? 0));
export const isActive = (a: NmsAlarm) => a.state !== "cleared" && a.state !== "set aside";

const DOMAIN: Record<Domain, AlarmDomain> = { core: "Core", ran: "RAN", infra: "Servers", smo: "SMO", master: "Servers" };
const INC_STATE: Record<IncidentStatus, AlarmState> = { fixing: "fixing", "needs-you": "waits for you", failed: "fix failed", fixed: "cleared" };
const ms = (iso?: string | null) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};

function fromRan(a: Alarm): NmsAlarm {
  return {
    key: `ran-${a.id}`,
    severity: a.severity === "info" ? "warning" : a.severity,
    domain: "RAN",
    object: a.source,
    problem: a.text,
    reporter: "TOSSI RAN",
    raised: a.raised * 1000,
    cleared: a.cleared == null ? null : a.cleared * 1000,
    state: a.cleared == null ? "active" : "cleared",
    href: "/ran/alarms",
    count: a.count,
  };
}

function fromIncident(i: Incident): NmsAlarm {
  return {
    key: `inc-${i.id}`,
    severity: i.severity,
    domain: DOMAIN[i.domain ?? "infra"],
    object: i.target,
    problem: i.title,
    reporter: "TOSSI Agents",
    raised: ms(i.detectedAt),
    cleared: i.status === "fixed" ? ms(i.resolvedAt) : null,
    state: i.parked && i.status !== "fixed" ? "parked" : INC_STATE[i.status],
    href: `/agents/incidents?id=${encodeURIComponent(i.id)}`,
    count: i.occurrences ?? 1,
  };
}

// An agent that stopped reporting (live.ts: no report for 3 min) leaves its server unwatched: the NMS is blind there.
function fromSilent(a: Agent): NmsAlarm {
  return {
    key: `agent-${a.id}`,
    severity: "major",
    domain: DOMAIN[a.domain],
    object: a.server ? `${a.name} on ${a.server}` : a.name,
    problem: "Stopped reporting: this server's KPIs and checks are last known",
    reporter: "TOSSI Agents",
    raised: ms(a.lastSeen),
    cleared: null,
    state: "active",
    href: "/agents",
    count: 1,
  };
}

// A check a reporting agent says is failing, with no incident open on it (an open incident is that alarm already). The
// availability checks (KpiView's DOWN_WHEN_FAILING) are critical: failing, the element is down. The core server's
// infra agent checks the core itself (AMF serving, N4, the UE pool's route), so its checks are the core's.
const DOWN_CHECKS = ["Cells on air", "AMF connected", "Connected GNB count", "AMF serving", "N4 association stable", "UPF stable", "UE pool route ok", "UE pool nat ok", "IP forward ok"];
const checkKey = (name: string) => name.toLowerCase().replace(/ /g, "_");
function fromCheck(a: Agent, r: KpiReading, coreInfra?: string): NmsAlarm {
  const domain: AlarmDomain = a.id === coreInfra ? "Core" : DOMAIN[a.domain];
  return {
    key: `check-${a.id}-${checkKey(r.name)}`,
    severity: DOWN_CHECKS.includes(r.name) ? "critical" : "major",
    domain,
    object: a.server ? `${a.name} on ${a.server}` : a.name,
    problem: `${r.name} failing${r.detail ? `: ${r.detail}` : ""}`,
    reporter: "TOSSI Agents",
    raised: null,
    cleared: null,
    state: "active",
    href: domain === "Core" ? "/core/kpis" : domain === "RAN" ? "/ran/kpis" : "/kpis",
    count: 1,
  };
}

// Same rule as the Deploy page and the Overview: a pod that failed or gives a reason is down; one not running or not
// ready yet is degraded. Without the vital ones no UE registers or no data flows.
const podState = (n: LiveNf) => (n.reason || n.phase === "Failed" ? "down" : n.phase === "Running" && n.ready === n.containers ? "up" : "degraded");
const VITAL = /^(amf|smf|ausf|udm|udr|pcf|nssf|nrf|mongodb|upf|eupf|bess)/;
const nfName = (nf: string) => (nf === "mongodb" ? "MongoDB" : nf === "eupf" ? "eUPF" : nf.toUpperCase());

function fromNfs(nfs: LiveNf[], core: string): NmsAlarm[] {
  const by = new Map<string, LiveNf[]>();
  for (const n of nfs) by.set(n.nf, [...(by.get(n.nf) ?? []), n]);
  const out: NmsAlarm[] = [];
  by.forEach((pods, nf) => {
    const bad = pods.find((p) => podState(p) === "down") ?? pods.find((p) => podState(p) === "degraded");
    if (!bad) return;
    const down = podState(bad) === "down";
    const vital = VITAL.test(nf);
    out.push({
      key: `nf-${core}-${nf}`,
      severity: down ? (vital ? "critical" : "major") : vital ? "major" : "minor",
      domain: "Core",
      object: `${nfName(nf)} on ${core}`,
      problem: down ? `Not running${bad.reason ? `: ${bad.reason}` : ""}` : `Not ready: ${bad.ready} of ${bad.containers} containers ready (${bad.phase || "unknown phase"})`,
      reporter: "Deploy agent",
      raised: ms(bad.since),
      cleared: null,
      state: "active",
      href: "/deploy",
      count: 1,
    });
  });
  return out;
}

const fromAif = (a: AifAlarm): NmsAlarm => ({
  key: a.key,
  severity: SEVERITIES.find((s) => s === a.severity) ?? "minor",
  domain: "Servers",
  object: a.object,
  problem: a.problem,
  reporter: "Deploy agent",
  raised: a.since ? a.since * 1000 : null,
  cleared: null,
  state: "active",
  href: "/agents?view=aif",
  count: 1,
});

// a source that answered before and has stopped: what it reported is now out of date
// `since`: the source's last good answer (epoch ms), 0 when it never answered well (the time is then not known)
const lost = (key: string, domain: AlarmDomain, object: string, problem: string, since: number, href: string): NmsAlarm => ({
  key,
  severity: "major",
  domain,
  object,
  problem,
  reporter: "NMS",
  raised: since || null,
  cleared: null,
  state: "active",
  href,
  count: 1,
});

/** `token`: TOSSI RAN answered, but refuses this browser's access token (the RAN pages ask for it) */
export type AlarmSource = { name: AlarmReporter; state: "ok" | "lost" | "none" | "reading"; at: number; token?: boolean };

/** Every source's alarms, active and history, with how each source answered. Shared by the sidebar, the top bar, the
 *  Overview and the Alarms page; the queries are the ones those pages already make, so nothing is asked twice. */
export function useAlarms() {
  const ran = useRanPoll<{ active: Alarm[]; history: Alarm[] }>("/api/alarms", 5000);
  const aq = useAgents();
  const targetsQ = standing(["deploy", "targets"], useQuery({ queryKey: ["deploy", "targets"], queryFn: getTargets, retry: false, refetchInterval: 30000 }));
  // the TopBar's and the Overview's rule for "the core"
  const core = (targetsQ.data ?? []).filter((t) => t.deployed).sort((a, b) => Number(b.host) - Number(a.host))[0];
  const workQ = standing(
    ["deploy", "workloads", core?.name],
    useQuery({ queryKey: ["deploy", "workloads", core?.name], queryFn: () => getWorkloads(core!.name), enabled: !!core, retry: false, refetchInterval: 15000 }),
  );

  const aif = useAifAlarms();

  const ranToken = ran.error instanceof RanUnauthorized;
  // the RAN backend's alarms (and its silence) count only for a RAN the operator watches (chosen on Servers) or deployed:
  // one the agents merely found, an old test RAN, never raises an alarm here (operator 2026-11-13)
  const ranOn = !!aq.data?.sites?.some((s) => s.stacks.some((k) => k.domain === "ran" && k.watched));
  const list: NmsAlarm[] = [];
  if (ran.data && ranOn) {
    const seen = new Set<number>();
    for (const a of [...(ran.data.active ?? []), ...(ran.data.history ?? [])])
      if (a.kind === "alarm" && !seen.has(a.id)) {
        seen.add(a.id);
        list.push(fromRan(a));
      }
    if (ran.isError)
      list.push(
        lost(
          "lost-ran",
          "RAN",
          "RAN backend",
          ranToken
            ? "Refuses this browser's access token: RAN data is last known"
            : "Not answering the NMS: RAN alarms and KPIs are last known",
          ran.dataUpdatedAt,
          "/ran/overview",
        ),
      );
  } else if (ran.isError && ranOn)
    list.push(
      lost(
        "lost-ran",
        "RAN",
        "RAN backend",
        ranToken
          ? "Needs the access token (RAN overview asks for it)"
          : "Not answering: no RAN alarm or KPI can be read",
        0,
        "/ran/overview",
      ),
    );
  if (aq.data) {
    for (const i of aq.data.incidents) list.push(fromIncident(i));
    // what the agents set aside as noise and is still open: on the list (Incidents shows the same), never active
    for (const i of aq.data.noise ?? []) if (i.status !== "fixed") list.push({ ...fromIncident(i), key: `noise-${i.id}`, state: "set aside" });
    for (const a of aq.data.agents) if (a.domain !== "master" && a.state === "unreachable") list.push(fromSilent(a));
    {
      // the Overview's rule for the core server's infra agent: the one on the core's address (where the core agents run
      // while the deploy agent has never answered), else the TOSSI host's
      const dots = (s?: string) => (s ?? "").replace(/^(\d+)-(\d+)-(\d+)-(\d+)$/, "$1.$2.$3.$4");
      const coreAddr = core?.address ?? (targetsQ.data ? undefined : aq.data.agents.find((a) => a.domain === "core" && a.server)?.server);
      const coreInfra = coreAddr
        ? (aq.data.agents.find((a) => a.domain === "infra" && !!a.server && dots(a.server) === dots(coreAddr))?.id ?? (core?.host ? "infra-agent" : undefined))
        : undefined;
      const onIncident = new Set(aq.data.incidents.filter((i) => i.status !== "fixed" && i.root).map((i) => i.root));
      // a failing check stays raised while its agent is silent or TOSSI Agents do not answer: no clear has come
      for (const a of aq.data.agents)
        if (a.domain !== "master")
          for (const r of a.checks ?? [])
            if (r.healthy === false && !onIncident.has(`kpi:${checkKey(r.name)}`)) {
              const x = fromCheck(a, r, coreInfra);
              list.push(aq.isError || a.state === "unreachable" ? { ...x, problem: `${x.problem} (last known: ${aq.isError ? "TOSSI Agents are not answering" : "its agent is not reporting"})` } : x);
            }
    }
    if (aq.isError) list.push(lost("lost-agents", "Servers", "TOSSI Agents", "Not answering the NMS: incidents, KPIs and checks are last known", aq.dataUpdatedAt, "/agents"));
    const partSince = (u?: { since?: string }) => (u?.since ? Date.parse(u.since) : 0);
    if (aq.data.changesUnread)
      list.push(
        lost(
          "lost-agents-changes",
          "Servers",
          "TOSSI Agents' change list",
          `Not read (${aq.data.changesUnread.why}): changes waiting for approval, running or paused are last known or missing`,
          partSince(aq.data.changesUnread),
          "/agents/changes",
        ),
      );
    if (aq.data.journalUnread)
      list.push({
        ...lost("lost-agents-journal", "Servers", "TOSSI Agents' journal", `Not read (${aq.data.journalUnread.why}): the agents' actions are last known or missing`, partSince(aq.data.journalUnread), "/journal"),
        severity: "minor",
      });
  } else if (aq.isError && !(aq.error instanceof Error && /: 503$/.test(aq.error.message)))
    list.push(lost("lost-agents", "Servers", "TOSSI Agents", "Not answering the NMS since this page opened: no incident, KPI or check can be read", 0, "/agents"));
  if (core && workQ.data?.ok) {
    list.push(...fromNfs(workQ.data.nfs, core.name));
    if (workQ.isError) list.push(lost("lost-deploy", "Core", "Deploy agent", "Not answering the NMS: the core functions' state is last known", workQ.dataUpdatedAt, "/deploy"));
  } else if (core && workQ.data && !workQ.data.ok)
    list.push(lost("lost-deploy", "Core", "Deploy agent", `Cannot read the core's network functions: ${workQ.data.why || "no reason given"}`, 0, "/deploy"));
  else if (core && workQ.isError)
    list.push(lost("lost-deploy", "Core", "Deploy agent", `Cannot read the core's network functions: ${(workQ.error as Error).message}`, 0, "/deploy"));
  else if (!targetsQ.data && targetsQ.isError)
    list.push(lost("lost-deploy", "Core", "Deploy agent", `Not answering the NMS since this page opened: ${(targetsQ.error as Error).message}`, 0, "/deploy"));

  list.push(...aif.map(fromAif));

  const sorted = worstFirst(list);
  const active = sorted.filter(isActive);
  const count = Object.fromEntries(SEVERITIES.map((s) => [s, active.filter((a) => a.severity === s).length])) as Record<AlarmSeverity, number>;
  const state = (q: { data?: unknown; isError: boolean; isPending: boolean }): AlarmSource["state"] =>
    q.data !== undefined ? (q.isError ? "lost" : "ok") : q.isPending ? "reading" : "none";
  const sources: AlarmSource[] = [
    ...(ranOn ? [{ name: "TOSSI RAN" as const, state: state(ran), at: ran.dataUpdatedAt, token: ranToken }] : []),
    { name: "TOSSI Agents", state: state(aq), at: aq.dataUpdatedAt },
    // with no core deployed, the deploy agent's answer (no core) is all it has to report
    { name: "Deploy agent", state: core ? (workQ.isError || (workQ.data && !workQ.data.ok) ? "lost" : state(workQ)) : state(targetsQ), at: core ? workQ.dataUpdatedAt : targetsQ.dataUpdatedAt },
  ];
  return { list: sorted, active, count, sources };
}
