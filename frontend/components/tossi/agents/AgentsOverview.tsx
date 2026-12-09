// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// Agents, Overview: how every agent stands, then the topology. The MDO on top with what it holds; under it one column per
// family (Core, RAN, Infrastructure, SMO), whose heading opens that family's tab, every agent a row that opens its
// drawer; the shared services at the foot. Then what the agents may do on their own and what waits for an admin.
import Link from "next/link";
import type { Agent, AgentsSnapshot, Domain, PartUnread } from "@/utils/agents/types";
import { onSite } from "@/utils/agents/hooks";
import { Summary, type Tally } from "@/components/tossi/Summary";
import { lastKnownTitle } from "@/components/tossi/agentsUi";
import { ago } from "@/components/tossi/ui";
import { MdoTop, SharedStrip, type PanelId } from "@/components/tossi/Orchestrators";
import { checkCounts, isRepair, plural, repairsOf } from "@/components/tossi/agents/agentParts";
import { FAMILY } from "@/components/tossi/agents/FamilyAgents";
import { memberBad, useSmoFamily, type SmoMember } from "@/components/tossi/smo/SmoAgents";

type Json = Record<string, any>;
type Tone = "ok" | "warn" | "danger" | "idle";

/** how every agent stands: who reports, what waits for an admin, how the checks stand, what they repaired */
function Standing({ here, data, live, site }: { here: Agent[]; data: AgentsSnapshot; live: boolean; site?: string }) {
  const n = here.length;
  const silent = here.filter((a) => a.state === "unreachable").length;
  const { ok, bad, none, all } = checkCounts(here.flatMap((a) => a.checks ?? []));
  const names = new Set(here.map((a) => a.name));
  // the requests name their agent: the ones of the agents shown (all of them with every site), as Changes lists them
  const waiting = (data.approvals ?? []).filter((r) => !r.decision && (!site || names.has(r.agent))).length;
  const rep = repairsOf(data.journal);
  const fixes = here.reduce((t, a) => t + (rep.get(a.name) ?? 0), 0);
  const open = data.incidents.filter((i) => i.status !== "fixed" && (!site || names.has(i.agent))).length;
  const lastSeen = here.map((a) => a.lastSeen).filter((x): x is string => !!x).sort().slice(-1)[0];
  // The master sends no report of its own (it answers for TOSSI Agents), so it never reads silent: no agent is reporting
  // once every agent that reports is silent
  const reporters = here.filter((a) => a.domain !== "master");
  const allSilent = reporters.length > 0 && reporters.every((a) => a.state === "unreachable");
  const ju: PartUnread | undefined = data.journalUnread;
  const title = lastKnownTitle(
    n === 0
      ? "No agents on this site"
      : allSilent
        ? live ? "No agent is reporting" : "No agent was reporting"
        : waiting
          ? `${plural(waiting, "request")} ${waiting === 1 ? "waits" : "wait"} for an admin`
          : silent
            ? `${silent} of ${n} agents not reporting`
            : bad
              ? `${plural(bad, "check")} failing`
              : "All agents reporting, all checks healthy",
    live,
  );
  const tallies: Tally[] = [
    { k: "rep", label: "Agents reporting", n: n - silent, unit: `of ${n}`, tone: n ? (allSilent ? "danger" : silent ? "warn" : undefined) : undefined, means: silent ? `${silent} not reporting` : "All reporting", title: "An agent with no report for 3 minutes is not reporting" },
    { k: "asks", label: "Requests waiting", n: waiting, tone: waiting ? "warn" : undefined, href: "/agents/changes#approvals", means: waiting ? "Waiting for an admin" : "None" },
    { k: "checks", label: "Checks passing", n: ok, unit: `of ${all}`, tone: bad ? "warn" : undefined, means: [bad ? `${bad} failing` : "None failing", none ? `${none} idle or not measured` : ""].filter(Boolean).join(", ") },
    { k: "fixed", label: "Repairs in 24 h", n: ju && !ju.since ? null : fixes, href: "/agents/changes?view=history", means: ju ? "Last known" : "Changes made by agents" },
    { k: "open", label: "Open incidents", n: open, tone: open ? "warn" : undefined, href: "/agents/incidents", means: open ? "Being worked on" : "None" },
  ];
  return (
    <Summary
      id="agents-head"
      title={title}
      lines={[lastSeen ? `Last report ${ago(lastSeen)}.` : "", site ? `Showing ${site} only.` : ""]}
      source={!live ? "TOSSI Agents are not answering. These are their last answers." : undefined}
      tallies={tallies}
    />
  );
}

/** an agent's state in one tone and, when something is wrong, a few words */
function agentIssue(a: Agent): [Tone, string] {
  const failing = (a.checks ?? []).filter((r) => r.healthy === false).length;
  if (a.state === "unreachable") return ["danger", a.lastSeen ? `Not reporting for ${ago(a.lastSeen).replace(/ ago$/, "")}` : "Not reporting"];
  if (failing) return ["danger", `${plural(failing, "check")} failing`];
  if (a.state === "needs-you") return ["warn", "Request waiting for an admin"];
  if (a.state === "working") return ["ok", "Repairing"];
  return ["ok", ""];
}
const smoTone = (m: SmoMember): Tone => (m.tone === "danger" ? "danger" : m.tone === "warn" ? "warn" : m.tone === "idle" ? "idle" : "ok");

/** where an agent runs, without what its name already says ("Infrastructure agent on 10.10.1.113") */
function where(a: Agent) {
  const addr = a.server ?? "";
  if (addr && a.name.includes(addr)) return a.stack ?? "";
  return a.target && !/^[-–—]$/.test(a.target) ? a.target : addr;
}

function Row({ tone, name, sub, right, onClick }: { tone: Tone; name: string; sub: string; right?: string; onClick: () => void }) {
  return (
    <li>
      <button type="button" className="t-topo2__agent" onClick={onClick}>
        <i className={`t-topo2__dot is-${tone}`} aria-hidden />
        <span className="t-topo2__name">{name}</span>
        {right && <span className="t-topo2__right" title="Checks passing">{right}</span>}
        {sub && <span className={`t-topo2__sub${tone === "danger" || tone === "warn" ? ` is-${tone}` : ""}`}>{sub}</span>}
      </button>
    </li>
  );
}

const COLS: { family: "core" | "ran" | "infra" | "smo"; domain: Domain; title: string }[] = [
  { family: "core", domain: "core", title: "Core" },
  { family: "ran", domain: "ran", title: "RAN" },
  { family: "infra", domain: "infra", title: "Infrastructure" },
  { family: "smo", domain: "smo", title: "SMO" },
];

/** the topology: the MDO, a column per family under it, the shared services at the foot */
function Topology({ here, mdo, shared, onPanel, onAgent, onTab }: {
  here: Agent[];
  mdo?: Json;
  shared?: Json;
  onPanel: (p: PanelId) => void;
  onAgent: (a: Agent) => void;
  onTab: (view: string) => void;
}) {
  const smo = useSmoFamily();
  const master = here.find((a) => a.domain === "master");
  return (
    <section className="t-core-sec t-topo2" aria-labelledby="agents-topo-h">
      <div className="t-core-sec__head">
        <h2 id="agents-topo-h">Topology</h2>
        <p>Select a domain to open its tab, or an agent for its details.</p>
      </div>
      <div className="t-topo2__body">
        {mdo && shared ? (
          <MdoTop mdo={mdo} onOpen={onPanel} />
        ) : (
          master && (
            <section className="t-topo2__mdo">
              <header>
                <h3>Multi-Domain Orchestrator</h3>
                <p>{master.target}</p>
              </header>
            </section>
          )
        )}
        <div className="t-topo2__tree" aria-hidden />
        <div className="t-topo2__cols">
          {COLS.map((c) => {
            const list = here.filter((a) => a.domain === c.domain);
            const count = c.family === "smo" ? smo.length : list.length;
            const bad = c.family === "smo" ? smo.filter(memberBad).length : list.filter((a) => agentIssue(a)[0] !== "ok").length;
            const tab = c.family === "smo" ? "SMO agents" : (FAMILY[c.family]?.tab ?? c.family);
            return (
              <div key={c.family} className="t-topo2__col">
                <button type="button" className="t-topo2__colhead" onClick={() => onTab(c.family)} title={`Open ${tab}`}>
                  <span className="t-topo2__colname">{c.title}</span>
                  <span className="t-topo2__count">{count}</span>
                  <span className={`t-topo2__colstate${bad ? " is-warn" : ""}`}>
                    {!count ? "No agents" : bad ? `${bad} need${bad === 1 ? "s" : ""} attention` : "All healthy"}
                  </span>
                </button>
                <ul className="t-topo2__agents">
                  {c.family === "smo"
                    ? smo.map((m) => <Row key={m.key} tone={smoTone(m)} name={m.name} sub={m.word} onClick={() => onTab("smo")} />)
                    : list.map((a) => {
                        const [tone, issue] = agentIssue(a);
                        const { ok, all } = checkCounts(a.checks ?? []);
                        // in its own column an infrastructure agent is known by its server ("10.10.1.113", "TOSSI host")
                        const name = c.family === "infra" ? a.name.replace(/^Infrastructure agent on (the )?/, "") : a.name;
                        return <Row key={a.id} tone={tone} name={name} sub={issue || where(a)} right={all ? `${ok}/${all}` : undefined} onClick={() => onAgent(a)} />;
                      })}
                  {count === 0 && <li className="t-topo2__none">None on this site</li>}
                </ul>
              </div>
            );
          })}
        </div>
        {mdo && shared && <SharedStrip shared={shared} onOpen={onPanel} />}
      </div>
    </section>
  );
}

/** what the agents do on their own and what waits for an admin, from what they report; nothing here is set in the NMS */
function Autonomy({ data, here, site }: { data: AgentsSnapshot; here: Agent[]; site?: string }) {
  const p = data.policy;
  const names = new Set(here.map((a) => a.name));
  const requests = (data.approvals ?? []).filter((r) => !site || names.has(r.agent));
  const waitingReq = requests.filter((r) => !r.decision).length;
  // the changes follow the site, as on the Changes page these counts link to
  const changes = data.changes.filter((c) => !site || onSite(c.target, site));
  const waitingChg = changes.filter((c) => c.status === "awaiting-approval").length;
  // the same repairs the summary counts
  const repairs = data.journal.filter((j) => isRepair(j) && (!site || names.has(j.actor))).length;
  return (
    <section className="t-core-sec" aria-labelledby="agents-policy-h">
      <div className="t-core-sec__head">
        <h2 id="agents-policy-h">What agents may do</h2>
      </div>
      <dl className="t-topo2__rules">
        <dt>Without approval</dt>
        <dd>
          Known repairs and restarts{p?.maxRepairs ? `, up to ${p.maxRepairs} at a time` : ""}.{" "}
          <Link href="/agents/changes?view=history">{`${plural(repairs, "repair")} in the last 24 hours`}</Link>.
        </dd>
        <dt>With approval</dt>
        <dd>
          Risky changes (<Link href="/agents/changes">{`${waitingChg} waiting`}</Link>) and requests such as adding a SIM (<Link href="/agents/changes#approvals">{`${waitingReq} waiting`}</Link>).
        </dd>
        <dt>RAN agent</dt>
        <dd>Has its own kill switch and autonomy level, on the RAN agents tab.</dd>
      </dl>
    </section>
  );
}

export function AgentsOverview({ here, data, live, site, mdo, shared, onPanel, onAgent, onTab }: {
  here: Agent[];
  data: AgentsSnapshot;
  live: boolean;
  site?: string;
  mdo?: Json;
  shared?: Json;
  onPanel: (p: PanelId) => void;
  onAgent: (a: Agent) => void;
  onTab: (view: string) => void;
}) {
  return (
    <div className="t-smo-page t-agfam">
      <Standing here={here} data={data} live={live} site={site} />
      <Topology here={here} mdo={mdo} shared={shared} onPanel={onPanel} onAgent={onAgent} onTab={onTab} />
      <Autonomy data={data} here={here} site={site} />
    </div>
  );
}
