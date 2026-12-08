// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// One family of TOSSI Agents on its own tab (operator 2026-12-08: "one main tab as the overview with the topology, then
// dedicated tabs for each category"): the Core agents, the RAN agents, the Infrastructure agents. Each tab: how the family
// stands, its requests waiting for an admin (decided here), every agent with all its checks and recent actions, the
// family's open incidents and what it holds of the shared change lock. The RAN tab adds the RAN layers agent's own
// sections (its brakes, its layers, its change log).
import Link from "next/link";
import type { ReactNode } from "react";
import type { Agent, AgentsSnapshot, Domain } from "@/utils/agents/types";
import { Summary, type Tally } from "@/components/tossi/Summary";
import { IncidentPill, lastKnownTitle } from "@/components/tossi/agentsUi";
import { ago, stampZ } from "@/components/tossi/ui";
import { agentName } from "@/utils/agents/live";
import { AgentRequest } from "@/components/tossi/agents/AgentRequest";
import { AgentPanel, checkCounts, isRepair, plural } from "@/components/tossi/agents/agentParts";

type Json = Record<string, any>;
export type Family = Extract<Domain, "core" | "ran" | "infra">;

export const FAMILY: Record<Family, { tab: string; title: string; one: string; about: string; none: string; links: { href: string; label: string }[] }> = {
  core: {
    tab: "Core agents",
    title: "Core agents",
    one: "core agent",
    about: "Monitor and repair TOSSI Core: the control plane and the UPF.",
    none: "No core agents on this site. They start when a TOSSI Core is monitored (Servers).",
    links: [{ href: "/core/components", label: "Core components" }, { href: "/core/kpis", label: "Core KPIs" }],
  },
  ran: {
    tab: "RAN agents",
    title: "RAN agents",
    one: "RAN agent",
    about: "One per RAN stack. Monitors and repairs the CUs, DUs and radio layers.",
    none: "No RAN agents on this site. One starts for each monitored RAN stack (Servers).",
    links: [{ href: "/ran/overview", label: "RAN overview" }, { href: "/ran/kpis", label: "RAN KPIs" }],
  },
  infra: {
    tab: "Infrastructure agents",
    title: "Infrastructure agents",
    one: "infrastructure agent",
    about: "One per server. Monitors and repairs Kubernetes, networking and the host.",
    none: "No infrastructure agents on this site. Each monitored server gets one (Servers).",
    links: [{ href: "/system/servers", label: "Servers" }],
  },
};

export function FamilyAgents({ family, agents, data, live, now, isAdmin, held, onOpen, onDone, extra }: {
  family: Family;
  agents: Agent[];
  data: AgentsSnapshot;
  live: boolean;
  now: number;
  isAdmin: boolean;
  /** what this family's agents hold of the shared change lock now (the MDO's domain view) */
  held: Json[];
  onOpen: (a: Agent) => void;
  onDone: (text: string) => void;
  /** the RAN layers agent's own summary lines, figures and sections */
  extra?: { lines: string[]; tallies: Tally[]; failing: number; top: ReactNode; sections: ReactNode };
}) {
  const f = FAMILY[family];
  const names = new Set(agents.map((a) => a.name));
  const silent = agents.filter((a) => a.state === "unreachable").length;
  const { ok, bad, all } = checkCounts(agents.flatMap((a) => a.checks ?? []));
  const waiting = (data.approvals ?? []).filter((r) => !r.decision && names.has(r.agent));
  const incidents = data.incidents.filter((i) => i.status !== "fixed" && (i.domain === family || names.has(i.agent)));
  const repairs = data.journal.filter((j) => names.has(j.actor) && isRepair(j, now)).length;
  const title = lastKnownTitle(
    !agents.length
      ? `No ${f.one}s on this site`
      : waiting.length
        ? `${plural(waiting.length, "request")} ${waiting.length === 1 ? "waits" : "wait"} for an admin`
        : silent
          ? `${silent} of ${plural(agents.length, f.one)} not reporting`
          : bad
            ? `${plural(bad, "check")} failing`
            : extra?.failing
              ? `${plural(extra.failing, "RAN layer")} ${extra.failing === 1 ? "has" : "have"} a problem`
              : `${agents.length === 1 ? `The ${f.one} is` : agents.length === 2 ? `Both ${f.one}s are` : `All ${agents.length} ${f.one}s are`} reporting, all checks healthy`,
    live,
  );
  const tallies: Tally[] = [
    { k: "rep", label: "Agents reporting", n: agents.length - silent, unit: `of ${agents.length}`, tone: silent ? "warn" : undefined, means: silent ? `${silent} not reporting` : "None silent" },
    { k: "checks", label: "Checks passing", n: ok, unit: `of ${all}`, tone: bad ? "warn" : undefined, means: bad ? `${bad} failing` : "None failing" },
    { k: "asks", label: "Requests waiting", n: waiting.length, tone: waiting.length ? "warn" : undefined, href: "#family-asks", means: waiting.length ? "Decide them below" : "None" },
    { k: "open", label: "Open incidents", n: incidents.length, tone: incidents.length ? "warn" : undefined, href: "#family-incidents", means: incidents.length ? "Being worked on" : "None" },
    { k: "fixed", label: "Repairs in 24 h", n: repairs, href: "/agents/changes?view=history", means: "Changes to the network" },
    ...(extra?.tallies ?? []),
  ];
  return (
    <div className="t-smo-page t-agfam">
      <Summary
        id={`family-${family}-head`}
        title={title}
        lines={[f.about, !agents.length ? f.none : "", ...(extra?.lines ?? [])]}
        source={!live ? "TOSSI Agents are not answering. These are their last answers." : undefined}
        tallies={tallies}
      />

      {waiting.length > 0 && (
        <section id="family-asks" className="t-core-sec" aria-labelledby="family-asks-h" style={{ scrollMarginTop: 80 }}>
          <div className="t-core-sec__head">
            <h2 id="family-asks-h">Waiting for an admin</h2>
          </div>
          <div className="t-chg-req">
            {waiting.map((r) => (
              <AgentRequest key={r.id} r={r} windowMin={data.policy?.windowMin ?? null} now={now} isAdmin={isAdmin} onDone={onDone} />
            ))}
          </div>
        </section>
      )}

      {extra?.top}

      {agents.map((a) => (
        <AgentPanel key={a.id} a={a} journal={data.journal} now={now} onOpen={() => onOpen(a)} />
      ))}

      {extra?.sections}

      <section id="family-incidents" className="t-core-sec" aria-labelledby="family-inc-h" style={{ scrollMarginTop: 80 }}>
        <div className="t-core-sec__head">
          <h2 id="family-inc-h">Open incidents</h2>
          {!incidents.length && <p>None.</p>}
        </div>
        {incidents.length > 0 && (
          <table className="t-alm-table">
            <thead>
              <tr>
                <th scope="col">Incident</th>
                <th scope="col">Agent</th>
                <th scope="col">State</th>
                <th scope="col">Opened</th>
              </tr>
            </thead>
            <tbody>
              {[...incidents].sort((x, y) => y.detectedAt.localeCompare(x.detectedAt)).map((i) => (
                <tr key={i.id}>
                  <td><Link href={`/agents/incidents?id=${encodeURIComponent(i.id)}`}>{i.title}</Link></td>
                  <td>{i.agent}</td>
                  <td><IncidentPill status={i.status} cleared={i.cleared} parked={i.parked} /></td>
                  <td className="t-num" title={stampZ(i.detectedAt)}>{ago(i.detectedAt, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {held.length > 0 && (
        <section className="t-core-sec" aria-labelledby="family-lock-h">
          <div className="t-core-sec__head">
            <h2 id="family-lock-h">Repairs running</h2>
            <p>Each holds the change lock on what it repairs.</p>
          </div>
          <table className="t-alm-table">
            <tbody>
              {held.map((l) => (
                <tr key={String(l.root)}>
                  <td>{String(l.fault || l.root)}</td>
                  <td>{l.holder ? agentName(String(l.holder)) : ""}</td>
                  <td className="t-num">{typeof l.since === "number" ? ago(new Date(l.since * 1000).toISOString(), now) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <p className="t-agfam__links">
        {f.links.map((l, n) => (
          <span key={l.href}>{n > 0 && " "}<Link href={l.href}>{l.label}</Link></span>
        ))}
      </p>
    </div>
  );
}
