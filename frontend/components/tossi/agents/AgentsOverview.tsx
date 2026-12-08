"use client";

// Agents, Overview (operator 2026-12-08): how every agent stands, then the topology. The MDO on top with what it decides;
// under it one column per family (Core, RAN, Infrastructure, SMO), each headed by its domain's MAO and opening that
// family's tab; every agent a tile that opens its drawer; the shared services under everyone. Then what the agents may do
// on their own and what waits for an admin.
import Link from "next/link";
import type { Agent, AgentsSnapshot, Domain, PartUnread } from "@/utils/agents/types";
import { onSite } from "@/utils/agents/hooks";
import { Summary, type Tally } from "@/components/tossi/Summary";
import { AgentGlyph, lastKnownTitle } from "@/components/tossi/agentsUi";
import { ConMeters, ConShare, type ConPart } from "@/components/tossi/console/Console";
import { ago } from "@/components/tossi/ui";
import { DOMAIN_KEY, MAO_JOB, MdoTop, SharedStrip, type PanelId } from "@/components/tossi/Orchestrators";
import { AgentTile, checkCounts, isRepair, plural, repairsOf } from "@/components/tossi/agents/agentParts";
import { FAMILY } from "@/components/tossi/agents/FamilyAgents";
import { memberBad, memberState, useSmoFamily } from "@/components/tossi/smo/SmoAgents";

type Json = Record<string, any>;

const STATE: Record<Agent["state"], { label: string; tone: ConPart["tone"] }> = {
  watching: { label: "monitoring", tone: "ok" },
  working: { label: "working", tone: "info" },
  "needs-you": { label: "with a request for an admin", tone: "attn" },
  unreachable: { label: "not reporting", tone: "warn" },
};

/** how every agent stands: who reports, what waits for an admin, how the checks stand, what they repaired */
function Standing({ here, data, live, site }: { here: Agent[]; data: AgentsSnapshot; live: boolean; site?: string }) {
  const n = here.length;
  const count = (s: Agent["state"]) => here.filter((a) => a.state === s).length;
  const silent = count("unreachable");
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
        ? live ? `${reporters.length < n ? "Only the MDO is reporting" : "No agent is reporting"}: what the agents show is last known` : "No agent was reporting"
        : waiting
          ? `${plural(waiting, "request")} ${waiting === 1 ? "waits" : "wait"} for an admin`
          : silent
            ? `${silent} of ${n} agents not reporting`
            : `${n === 1 ? "The agent is" : `All ${n} agents are`} reporting${all ? (bad ? `, ${plural(bad, "check")} failing` : ", every check healthy") : ""}`,
    live,
  );
  const tallies: Tally[] = [
    { k: "rep", label: "Agents reporting", n: n - silent, unit: `of ${n}`, tone: n ? (allSilent ? "danger" : silent ? "warn" : undefined) : undefined, means: silent ? `${silent} not reporting` : "None silent", title: "An agent with no report for 3 min is not reporting. The MDO is one of them." },
    { k: "asks", label: "Requests waiting", n: waiting, tone: waiting ? "warn" : undefined, href: "/agents/changes#approvals", means: waiting ? "Decide them on Changes or on the agent's tab" : "None" },
    { k: "checks", label: "Checks passing", n: ok, unit: `of ${all}`, tone: bad ? "warn" : undefined, means: bad ? `${bad} failing` : "None failing" },
    { k: "fixed", label: "Repairs in 24 h", n: ju && !ju.since ? null : fixes, href: "/agents/changes?view=history", means: ju ? "Last known" : "Changes to the network", title: "Actions of the agents that changed the network in the last 24 h" },
    { k: "open", label: "Open incidents", n: open, tone: open ? "warn" : undefined, href: "/agents/incidents", means: open ? "Being worked on" : "None" },
  ];
  const states = (Object.keys(STATE) as Agent["state"][]).filter((s) => count(s) > 0);
  const busiest = here.filter((a) => (rep.get(a.name) ?? 0) > 0).sort((a, b) => (rep.get(b.name) ?? 0) - (rep.get(a.name) ?? 0)).slice(0, 6);
  const most = Math.max(1, ...busiest.map((a) => rep.get(a.name) ?? 0));
  return (
    <Summary
      id="agents-head"
      title={title}
      lines={[
        n ? `${states.map((s) => `${count(s)} ${STATE[s].label}`).join(", ").replace(/^./, (x) => x.toUpperCase())}.${lastSeen ? ` Last report ${ago(lastSeen)}.` : ""}` : "",
        site ? `Showing the agents on ${site} only, as selected in the top bar.` : "",
      ]}
      source={!live ? "TOSSI Agents are not answering. These are their last answers." : undefined}
      tallies={tallies}
    >
      <div className="t-sum-pair">
        <ConMeters
          title="Repairs in the last 24 hours"
          meta={<span>{`${fixes} in all`}</span>}
          rows={busiest.map((a) => ({ key: a.id, label: a.name, value: rep.get(a.name) ?? 0, max: most, tone: "teal" }))}
          empty={ju && !ju.since ? "Not known: TOSSI Agents' journal could not be read" : "No agent repaired anything in the last 24 hours"}
        />
        <ConShare
          title="Checks"
          unit="checks"
          parts={[
            { key: "ok", label: "passing", value: ok, tone: "ok" },
            { key: "bad", label: "failing", value: bad, tone: "danger" },
            { key: "none", label: "idle or not measured", value: none, tone: "idle" },
          ]}
        />
      </div>
    </Summary>
  );
}

const COLS: { family: "core" | "ran" | "infra" | "smo"; domain: Domain; title: string }[] = [
  { family: "core", domain: "core", title: "Core" },
  { family: "ran", domain: "ran", title: "RAN" },
  { family: "infra", domain: "infra", title: "Infrastructure" },
  { family: "smo", domain: "smo", title: "SMO" },
];

/** the topology: the MDO, a column per family under it, the shared services under everyone */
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
    <section className="t-core-sec t-agents-net" aria-labelledby="agents-net-h">
      <div className="t-core-sec__head">
        <h2 id="agents-net-h">Topology</h2>
        <p>How the agents are organised. Select a domain for its tab, an agent for its details, a function or a shared service for what it holds.</p>
      </div>
      <div className="t-agentnet">
        <div className="t-agentnet__top">
          {mdo && shared ? (
            <MdoTop mdo={mdo} onOpen={onPanel} />
          ) : (
            master && (
              <button type="button" className="t-agent t-agent--tile t-dom--master" onClick={() => onAgent(master)}>
                <div className="t-agent__band">
                  <AgentGlyph domain="master" size={34} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="t-agent__name">MDO</div>
                    <div className="t-agent__place">{master.target}</div>
                  </div>
                </div>
              </button>
            )
          )}
        </div>
        <div className="t-agentnet__trunk" />
        <div className="t-agentnet__bus" />
        <div className="t-agentnet__cols">
          {COLS.map((c) => {
            const list = here.filter((a) => a.domain === c.domain);
            const dom = mdo?.domains?.[DOMAIN_KEY[c.domain]] as Json | undefined;
            const count = c.family === "smo" ? smo.length : list.length;
            const bad = c.family === "smo" ? smo.filter(memberBad).length : list.filter((a) => a.state === "unreachable" || (a.checks ?? []).some((r) => r.healthy === false)).length;
            const tab = c.family === "smo" ? "SMO agents" : FAMILY[c.family].tab;
            return (
              <div key={c.family} className={`t-agentcol t-dom--${c.domain}`}>
                <div className="t-agentcol__drop" />
                <button type="button" className="t-agentcol__head is-mao" onClick={() => onTab(c.family)} title={`Open the ${tab} tab. ${MAO_JOB}.`}>
                  <AgentGlyph domain={c.domain} size={34} />
                  <span style={{ minWidth: 0, textAlign: "left" }}>
                    <span className="t-agentcol__title">{c.title}</span>
                    <span className="t-agentcol__sub">{dom?.played_by === "ran-supervisor-agent" ? "MAO: the RAN supervisor" : "MAO inside the MDO"}</span>
                    {bad > 0 && <span className="t-agentcol__sub t-agentcol__warn">{`${plural(bad, "agent")} with a problem`}</span>}
                  </span>
                  <span className="t-agentcol__count">{count}</span>
                </button>
                <div className="t-agentcol__list">
                  {c.family === "smo"
                    ? smo.map((m) => (
                        <button key={m.key} type="button" className="t-agent t-agent--tile t-dom--smo" onClick={() => onTab("smo")}>
                          <div className="t-agent__band">
                            <AgentGlyph domain="smo" size={34} />
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div className="t-agent__name">{m.name}</div>
                              <div className="t-agent__place">{m.role}</div>
                            </div>
                          </div>
                          <div className="t-agent__body">{memberState(m)}</div>
                        </button>
                      ))
                    : list.map((a) => <AgentTile key={a.id} a={a} onOpen={() => onAgent(a)} />)}
                  {count === 0 && <div className="t-agentcol__empty">{`No ${c.title} agents on this site.`}</div>}
                </div>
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
  const expired = requests.filter((r) => r.decision === "expired").length;
  // the changes follow the site, as on the Changes page these counts link to
  const changes = data.changes.filter((c) => !site || onSite(c.target, site));
  const waitingChg = changes.filter((c) => c.status === "awaiting-approval").length;
  const expiredChg = changes.filter((c) => c.status === "expired" && c.lapsed !== "run").length;
  // the same repairs the summary counts
  const repairs = data.journal.filter((j) => isRepair(j) && (!site || names.has(j.actor))).length;
  return (
    <section className="t-core-sec" aria-labelledby="agents-policy-h">
      <div className="t-core-sec__head">
        <h2 id="agents-policy-h">What the agents may do</h2>
        <p>On their own, and only once an admin approves. The RAN layers agent also has a kill switch and an autonomy level, on the RAN agents tab.</p>
      </div>
      <div className="t-core-sec__body">
        <ul className="t-agent-policy">
          <li>
            <b>On their own:</b> known repairs and restarts{p?.maxRepairs ? `, ${p.maxRepairs} at once` : ""}: {plural(repairs, "repair")} in 24 h{p ? `, ${p.running} running now` : ""} (<Link href="/agents/changes?view=history">history</Link>).
          </li>
          <li>
            <b>Once an admin approves:</b> risky changes (<Link href="/agents/changes">{`${waitingChg} waiting`}</Link>{expiredChg ? `, ${expiredChg} expired` : ""}) and requests like a new SIM (<Link href="/agents/changes#approvals">{`${waitingReq} waiting`}</Link>{expired ? `, ${expired} expired` : ""}).
          </li>
          <li>
            <b>In a change:</b> only what it lists.
          </li>
        </ul>
      </div>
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
    <>
      <Standing here={here} data={data} live={live} site={site} />
      <Topology here={here} mdo={mdo} shared={shared} onPanel={onPanel} onAgent={onAgent} onTab={onTab} />
      <div className="t-smo-page">
        <Autonomy data={data} here={here} site={site} />
      </div>
    </>
  );
}
