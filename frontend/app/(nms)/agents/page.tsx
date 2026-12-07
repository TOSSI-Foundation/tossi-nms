// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { ALL_SITES, onSite, useAgents, useSite } from "@/utils/agents/hooks";
import type { Agent, AgentsSnapshot, Domain, JournalEntry, KpiReading, PartUnread } from "@/utils/agents/types";
import { Drawer, Kv, PageHead, Pill, Term, ago, stampZ, useNow, AgentsOffline } from "@/components/tossi/ui";
import { AgentGlyph, AgentStatePill, AgentsReading, CheckMark, DOMAIN_LABEL, IncidentPill, actionWords, isRestart, lastKnownTitle } from "@/components/tossi/agentsUi";
import { MlStale } from "@/components/tossi/ml/MlUi";
import { Icon } from "@/components/tossi/Icon";
import { ConMeters, ConShare, type ConPart } from "@/components/tossi/console/Console";
import { Summary, type Tally } from "@/components/tossi/Summary";
import { formatReading, readingLabel } from "@/app/(nms)/kpis/KpiView";
import { RanAgents } from "@/components/tossi/ran/tabs/RanAgents";
import { ViewSwitch, useView } from "@/components/tossi/ran/tabs/RanTab";
import { SmoAgents } from "@/components/tossi/smo/SmoAgents";
import { AgentControl } from "@/components/tossi/agents/AgentControl";
import { RanLayersAgent } from "@/components/tossi/agents/RanLayersAgent";
import { ReportProblem } from "@/components/tossi/agents/ReportProblem";
import { useAuth } from "@/utils/auth";
import { DOMAIN_KEY, MdoTop, OrchDrawer, SharedStrip, tierOf, useOrchPanel, useOrchestrators } from "@/components/tossi/Orchestrators";

const SUB = (
  <>
    All <Term t="TOSSI Agents">agents</Term>, their monitored scope and status.
  </>
);

const COLS: { domain: Domain; title: string; sub: string }[] = [
  { domain: "core", title: "Core", sub: "5G core network functions" },
  { domain: "ran", title: "RAN", sub: "Radio access: CU and DU" },
  { domain: "infra", title: "Cloud", sub: "Servers, Kubernetes, network" },
  { domain: "smo", title: "SMO", sub: "O-RAN SMO: Non-RT RIC, ONAP" },
];

// failing checks first, then the rest
const ordered = (c: KpiReading[]) => [...c].sort((a, b) => Number(a.healthy !== false) - Number(b.healthy !== false));

// a reading as the KPI pages show it: a check reads OK or Failing, a number keeps its unit, and a failing number still
// shows its value
function readingValue(r: KpiReading) {
  const f = formatReading(r);
  if (f.check) return f.check === "ok" ? "OK" : "Failing";
  const v = `${f.text}${f.unit ? ` ${f.unit}` : ""}`;
  return r.healthy === false ? `${v}, failing` : v;
}

// a silent agent's checks are its last report, and read so: nothing reads them now
function Health({ checks, silent }: { checks: KpiReading[]; silent?: boolean }) {
  if (!checks.length) return null;
  const ok = checks.filter((c) => c.healthy === true).length;
  const bad = checks.filter((c) => c.healthy === false).length;
  const none = checks.length - ok - bad;
  const word = bad ? `${bad} failing` : none ? `${none} with no reading yet` : "All checks healthy";
  return (
    <div className={`t-agent__health${silent ? " is-stale" : ""}`}>
      <div className="t-agent__healthline">
        <span style={{ color: bad ? "var(--danger-fg)" : undefined }}>{silent ? `Last known: ${word[0].toLowerCase()}${word.slice(1)}` : word}</span>
        <span>
          {ok}/{checks.length} OK
        </span>
      </div>
      {/* one plain bar: the share passing, the share failing (operator 2026-11-27: the segmented bars "look AI made") */}
      <div className="t-agent__bar" title={`${ok} passing, ${bad} failing, ${none} with no reading yet`}>
        <span className="is-ok" style={{ width: `${(ok / checks.length) * 100}%` }} />
        <span className="is-bad" style={{ width: `${(bad / checks.length) * 100}%` }} />
      </div>
    </div>
  );
}

// the hierarchy inside a column: an agent's parent among the column's agents (a RAN layer agent under the DU or CU
// agent, those under the RAN supervisor), drawn as an org chart in the RAN column
const parentIn = (a: Agent, list: Agent[]) => (a.parent && list.some((x) => x.id === a.parent) ? a.parent : undefined);
// the RAN in its own order: the DU, CU and RU agents, then each one's layers up the stack (PHY, MAC, RLC; PDCP/SDAP,
// RRC); any other agent after them, by name
const RANK = ["ran-layers-agent", "du-agent", "cu-agent", "ran-ru-agent", "ran-phy-agent", "ran-mac-agent", "ran-rlc-agent", "ran-slice-agent", "ran-pdcp-agent", "ran-rrc-agent"];
const rank = (id: string) => (RANK.includes(id) ? RANK.indexOf(id) : RANK.length);
const kidsIn = (id: string | undefined, list: Agent[]) =>
  list.filter((a) => parentIn(a, list) === id).sort((x, y) => rank(x.id) - rank(y.id) || x.name.localeCompare(y.name));
const treeOrder = (list: Agent[]) => {
  const out: Agent[] = [];
  const walk = (id?: string) => kidsIn(id, list).forEach((a) => (out.push(a), walk(a.id)));
  walk(undefined);
  return out.length === list.length ? out : list;
};

// a monolithic gNB (rfsim-gnb, split8-*-gnb, split72-gnb ...): one process runs the CU and the DU, so the CU agent and
// the DU agent of its stack both watch it. They are shown as ONE "gNB agent" box (operator 2026-11-27), each still
// opening on its own. -> the CU agent's id -> its DU agent, for every such pair
const isRole = (a: Agent, r: "cu" | "du") => new RegExp(`^${r}-agent(-|$)`).test(a.id);
function gnbPairs(list: Agent[]): Map<string, Agent> {
  const out = new Map<string, Agent>();
  for (const cu of list.filter((a) => isRole(a, "cu"))) {
    const du = list.find(
      (d) => isRole(d, "du") && d.server === cu.server && d.stack === cu.stack && (d.instances ?? []).some((i) => (cu.instances ?? []).includes(i)),
    );
    if (du) out.set(cu.id, du);
  }
  return out;
}

function GnbCard({ cu, du, onOpen }: { cu: Agent; du: Agent; onOpen: (a: Agent) => void }) {
  const gnb = (cu.instances ?? []).filter((i) => (du.instances ?? []).includes(i));
  const open = (cu.openIncidents ?? 0) + (du.openIncidents ?? 0);
  return (
    <div className="t-agent t-dom--ran t-agent--gnb">
      <div className="t-agent__band">
        <AgentGlyph domain="ran" size={42} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="t-agent__name">gNB agent</div>
          <div className="t-agent__where">{[gnb.join(", "), cu.target].filter((x) => x && !/^[-–—]$/.test(x)).join(", ")}</div>
        </div>
      </div>
      <div className="t-agent__body">
        <div className="t-agent__role">One gNB process runs the CU and the DU: its CU agent and DU agent monitor it jointly.</div>
        {[
          ["CU part", cu],
          ["DU part", du],
        ].map(([label, a]) => {
          const ag = a as Agent;
          return (
            <button key={ag.id} type="button" className="t-agent__part" onClick={() => onOpen(ag)} title={`Open the ${ag.name}`}>
              <b>{label as string}</b>
              <AgentStatePill state={ag.state} lastSeen={ag.lastSeen} />
              <Health checks={ag.checks ?? []} silent={ag.state === "unreachable"} />
            </button>
          );
        })}
      </div>
      <div className="t-agent__foot">
        <Icon.clock size={14} stroke="var(--text-faint)" />
        <span>{[cu.lastAction, du.lastAction].filter(Boolean).sort((x, y) => (x!.at < y!.at ? 1 : -1)).map((x) => `${x!.text}, ${ago(x!.at)}`)[0] ?? "No actions yet"}</span>
        {open > 0 && <span className="t-pill t-pill--warn no-dot">{open} open {open === 1 ? "incident" : "incidents"}</span>}
      </div>
    </div>
  );
}

function AgentCard({ a, onOpen, master, pair, onAgent }: { a: Agent; onOpen: () => void; master?: boolean; pair?: Agent; onAgent?: (a: Agent) => void }) {
  if (pair && onAgent) return <GnbCard cu={a} du={pair} onOpen={onAgent} />;
  const checks = a.checks ?? [];
  const top = ordered(checks).slice(0, master ? 0 : 3);
  return (
    <button className={`t-agent t-dom--${a.domain}${master ? " t-agent--master" : ""}`} onClick={onOpen}>
      <div className="t-agent__band">
        <AgentGlyph domain={a.domain} size={master ? 48 : 42} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="t-agent__name">{a.name}</div>
          <div className="t-agent__where">{master ? "MDO and MAO" : [tierOf(a.id), a.target].filter((x) => x && !/^[-–—]$/.test(x)).join(", ")}</div>
        </div>
      </div>
      <div className="t-agent__body">
        <div className="t-row" style={{ gap: 8 }} title={a.lastSeen ? `Last report ${stampZ(a.lastSeen)}` : undefined}>
          <AgentStatePill state={a.state} lastSeen={a.lastSeen} />
        </div>
        <div className="t-agent__role">{a.role}</div>
        <Health checks={checks} silent={a.state === "unreachable"} />
        {top.length > 0 && (
          <div style={{ display: "grid", gap: 5 }}>
            {top.map((r) => (
              <div key={r.name} className="t-agent__reading" title={r.detail}>
                <CheckMark healthy={r.healthy} />
                <span>{readingLabel(r.name)}</span>
                <b style={{ color: r.healthy === false ? "var(--danger-fg)" : undefined }}>{readingValue(r)}</b>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="t-agent__foot">
        <Icon.clock size={14} stroke="var(--text-faint)" />
        <span title={a.lastAction ? stampZ(a.lastAction.at) : undefined}>{a.lastAction ? `${a.lastAction.text}, ${ago(a.lastAction.at)}` : "No actions yet"}</span>
        {(a.openIncidents ?? 0) > 0 && (
          <span className="t-pill t-pill--warn no-dot">
            {a.openIncidents} open {a.openIncidents === 1 ? "incident" : "incidents"}
          </span>
        )}
      </div>
    </button>
  );
}

// a layer agent's short name in its little box: "MAC / scheduler agent" -> "MAC", "PDCP / SDAP agent" -> "PDCP/SDAP"
const shortName = (name: string) => {
  const t = name.replace(/\s+agent$/i, "");
  const [x, y] = t.split(" / ");
  return y && /^[A-Z0-9]+$/.test(x) && /^[A-Z0-9]+$/.test(y) ? `${x}/${y}` : x;
};

// a layer agent as a little box, all of them one size: its short name and when it last reported; only a problem says
// a word ("Failing", "Not reporting"). It opens like a card.
function Mini({ a, onOpen }: { a: Agent; onOpen: (a: Agent) => void }) {
  const bad = (a.checks ?? []).find((r) => r.healthy === false);
  const silent = a.state === "unreachable";
  return (
    <button
      type="button"
      className={`t-org__mini${bad ? " is-bad" : ""}`}
      onClick={() => onOpen(a)}
      title={`${a.name}: ${bad ? bad.detail : silent ? "not reporting" : a.role}${a.lastSeen ? ` (last report ${stampZ(a.lastSeen)})` : ""}`}
    >
      <span className="t-org__mini-name">{shortName(a.name)}</span>
      <span className="t-org__mini-state">{silent ? "Not reporting" : bad ? "Failing" : a.lastSeen ? ago(a.lastSeen) : "No report yet"}</span>
    </button>
  );
}

// an agent's sub-agents with none of their own (the DU's PHY, MAC, RLC; the CU's PDCP/SDAP, RRC; the supervisor's RU,
// healer): in pairs on both sides of its line, every box half a card wide; `through`: the line goes on below them to
// the agents that have their own (the DU and CU agents under the supervisor)
function Hang({ list, onOpen, through, top }: { list: Agent[]; onOpen: (a: Agent) => void; through?: boolean; top?: boolean }) {
  return (
    <div className={`t-org__hang${through ? " is-through" : ""}${top ? " is-top" : ""}`}>
      {list.map((k, i) => (
        <div key={k.id} className={`t-org__hk ${i % 2 === 0 ? "is-left" : "is-right"}`}>
          <Mini a={k} onOpen={onOpen} />
        </div>
      ))}
    </div>
  );
}

// what is under an agent: its sub-agents with none of their own hanging on its line, then the ones that have their own
// (the DU and CU agents): their cards side by side in one row, one column wide each and one height (the grid's row),
// and what is under each of them in the next row
function Under({ a, all, onOpen, top, pairs }: { a: Agent; all: Agent[]; onOpen: (a: Agent) => void; top?: boolean; pairs?: Map<string, Agent> }) {
  const kids = kidsIn(a.id, all);
  const big = kids.filter((k) => kidsIn(k.id, all).length > 0);
  const small = kids.filter((k) => kidsIn(k.id, all).length === 0);
  return (
    <>
      {small.length > 0 && <Hang list={small} onOpen={onOpen} through={big.length > 0} top={top} />}
      {big.length > 0 && (
        <div className="t-org__kids" style={{ gridTemplateColumns: `repeat(${big.length}, minmax(0, 1fr))` }}>
          {big.map((k) => (
            <div key={k.id} className="t-org__kid">
              <div className="t-org__node">
                <AgentCard a={k} onOpen={() => onOpen(k)} pair={pairs?.get(k.id)} onAgent={onOpen} />
              </div>
            </div>
          ))}
          {big.map((k) => (
            <div key={`${k.id}:under`} className="t-org__under">
              <Under a={k} all={all} onOpen={onOpen} pairs={pairs} />
            </div>
          ))}
        </div>
      )}
    </>
  );
}

// one agent at the top of a column's chart and everything under it
function Branch({ a, all, onOpen, top, pairs }: { a: Agent; all: Agent[]; onOpen: (a: Agent) => void; top?: boolean; pairs?: Map<string, Agent> }) {
  return (
    <div className="t-org__branch">
      <div className={`t-org__node${top ? " is-top" : ""}`}>
        <AgentCard a={a} onOpen={() => onOpen(a)} pair={pairs?.get(a.id)} onAgent={onOpen} />
      </div>
      <Under a={a} all={all} onOpen={onOpen} top={top} pairs={pairs} />
    </div>
  );
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

const STATE: Record<Agent["state"], { label: string; tone: ConPart["tone"] }> = {
  watching: { label: "monitoring", tone: "ok" },
  working: { label: "working", tone: "info" },
  "needs-you": { label: "awaiting operator", tone: "attn" },
  unreachable: { label: "not reporting", tone: "warn" },
};

// What each agent repaired in the last 24 hours: its journal actions that changed something, as the Journal counts them
// (one that found nothing to change, or failed, is no repair). Not from incidents: an incident keeps only its latest
// occurrence, so a problem the agents repaired every hour would count once, or not at all once it last cleared alone.
const repairsOf = (journal: JournalEntry[], now = Date.now()) => {
  const n = new Map<string, number>();
  for (const j of journal) if (j.actorKind === "agent" && j.result === "ok" && !j.noop && now - Date.parse(j.at) < 86_400_000) n.set(j.actor, (n.get(j.actor) ?? 0) + 1);
  return n;
};

// the agent network at a glance: who reports, what they are doing, how their checks stand and what they repaired in the
// last 24 hours
function AgentsConsole({ here, journal, live, journalUnread, site }: { here: Agent[]; journal: JournalEntry[]; live: boolean; journalUnread?: PartUnread; site?: string }) {
  const n = here.length;
  const count = (s: Agent["state"]) => here.filter((a) => a.state === s).length;
  const silent = count("unreachable");
  const reporting = n - silent;
  const needs = count("needs-you");
  const checks = here.flatMap((a) => a.checks ?? []);
  const ok = checks.filter((c) => c.healthy === true).length;
  const bad = checks.filter((c) => c.healthy === false).length;
  const rep = repairsOf(journal);
  const repairs = (a: Agent) => rep.get(a.name) ?? 0;
  const fixes = here.reduce((t, a) => t + repairs(a), 0);
  const open = here.reduce((t, a) => t + (a.openIncidents ?? 0), 0);
  const lastSeen = here
    .map((a) => a.lastSeen)
    .filter((x): x is string => !!x)
    .sort()
    .slice(-1)[0];
  // The master agent sends no report of its own (it answers for TOSSI Agents), so it never reads silent: no agent is
  // reporting once every agent that reports is silent, as the Overview judges it
  const reporters = here.filter((a) => a.domain !== "master");
  const allSilent = reporters.length > 0 && reporters.every((a) => a.state === "unreachable");
  // every number is the last report once the agents stop answering, or once none of them reports
  const stale = !live || allSilent;
  // once TOSSI Agents stop answering, the headline is what they said last, never the state now
  const title = lastKnownTitle(
    n === 0
      ? "No agents on this site"
      : allSilent
        ? live
          ? `${reporters.length < n ? "Only the MDO is reporting" : "No agent is reporting"}: what the agents show is last known`
          : "No agent was reporting"
        : needs
          ? `${plural(needs, "agent")} awaiting operator`
          : silent
            ? `${silent} of ${n} agents not reporting`
            : `${n === 1 ? "The agent is" : `All ${n} agents are`} reporting${checks.length ? (bad ? `, ${plural(bad, "check")} failing` : ", every check healthy") : ""}`,
    live,
  );
  const tallies: Tally[] = [
    { k: "rep", label: "Agents reporting", n: reporting, unit: `of ${n}`, tone: n ? (reporting === 0 || allSilent ? "danger" : silent ? "warn" : undefined) : undefined, means: silent ? `${silent} not reporting` : "None silent", title: "An agent with no report for 3 min is not reporting" },
    { k: "work", label: "Working now", n: count("working"), means: "Repairing or checking" },
    { k: "needs", label: "Awaiting operator", n: needs, tone: needs ? "warn" : undefined, href: "/agents/changes#approvals", means: "A request for an admin", title: "Agents with a request waiting for an admin" },
    { k: "checks", label: "Checks passing", n: ok, unit: `of ${checks.length}`, tone: bad ? "warn" : undefined, means: bad ? `${bad} failing` : "None failing" },
    { k: "fixed", label: "Repairs in 24 h", n: journalUnread && !journalUnread.since ? null : fixes, href: "/agents/changes?view=history", means: journalUnread ? "Last known" : "Changes to the network", title: `Actions that changed the network in the last 24 h${journalUnread ? `. History not read now (${journalUnread.why})` : ""}` },
    { k: "open", label: "Open incidents", n: open, tone: open ? "warn" : undefined, href: "/agents/incidents", means: open ? "Being worked on" : "None" },
  ];
  const states = (Object.keys(STATE) as Agent["state"][]).filter((s) => count(s) > 0);
  const busiest = here.filter((a) => repairs(a) > 0).sort((a, b) => repairs(b) - repairs(a)).slice(0, 6);
  const most = Math.max(1, ...busiest.map(repairs));
  return (
    <Summary
      id="agents-head"
      title={title}
      lines={[
        n ? `${states.map((s) => `${count(s)} ${STATE[s].label.toLowerCase()}`).join(", ").replace(/^./, (x) => x.toUpperCase())}.${lastSeen ? ` Last report ${ago(lastSeen)}.` : ""}` : "",
        site ? `Showing the agents on ${site} only, as selected in the top bar.` : "",
      ]}
      source={!live ? "TOSSI Agents are not answering. These are their last answers." : undefined}
      tallies={tallies}
    >
      <div className="t-sum-pair">
        <ConMeters
          title="Repairs in the last 24 hours"
          meta={<span>{`${fixes} in all`}</span>}
          rows={busiest.map((a) => ({ key: a.id, label: a.name, value: repairs(a), max: most, tone: "teal" }))}
          empty={journalUnread && !journalUnread.since ? "Not known: TOSSI Agents' journal could not be read" : "No agent repaired anything in the last 24 hours"}
        />
        <ConShare
          title="Checks"
          unit="checks"
          parts={[
            { key: "ok", label: "passing", value: ok, tone: "ok" },
            { key: "bad", label: "failing", value: bad, tone: "danger" },
            { key: "none", label: "no reading yet", value: checks.length - ok - bad, tone: "idle" },
          ]}
        />
      </div>
    </Summary>
  );
}

// what the agents may do without asking and what waits for an admin, from what they report (their repair limits and
// their requests); nothing here is configured in the NMS
function Policy({ data, site }: { data: AgentsSnapshot; site: string }) {
  const p = data.policy;
  // the agents' requests name no server: all of them count, as the Changes page lists them
  const requests = data.approvals ?? [];
  const waitingReq = requests.filter((r) => !r.decision).length;
  const expired = requests.filter((r) => r.decision === "expired").length;
  // the changes and the journal follow the site, as on the Changes and Journal pages these counts link to
  const changes = data.changes.filter((c) => onSite(c.target, site));
  const waitingChg = changes.filter((c) => c.status === "awaiting-approval").length;
  const expiredChg = changes.filter((c) => c.status === "expired" && c.lapsed !== "run").length;
  // what they did on their own in the last 24 hours, from the journal
  const day = data.journal.filter((j) => j.actorKind === "agent" && (onSite(j.target, site) || (!!j.server && onSite(j.server, site))) && Date.now() - Date.parse(j.at) < 86_400_000);
  const restarts = day.filter(isRestart).length;
  const where = site === ALL_SITES ? "" : ` on ${site}`;
  return (
    <section className="t-core-sec" aria-labelledby="agents-policy-h">
      <div className="t-core-sec__head">
        <h2 id="agents-policy-h">Agent autonomy</h2>
        <p>What the agents do on their own, and what waits for an admin. There is no pause switch here; RAN agents have their own.</p>
      </div>
      <div className="t-core-sec__body">
        <ul className="t-agent-policy">
          <li>
            <b>Alone:</b> known repairs and restarts{p?.maxRepairs ? `, ${p.maxRepairs} at once` : ""}.{" "}
            <Link href="/agents/changes?view=history">History</Link>
            {day.length ? `: ${plural(day.length, "action")}${where} in 24 h (${plural(restarts, "restart")})` : ""}
            {p ? `, ${p.running} running now` : ""}.
          </li>
          <li>
            <b>After an admin approves:</b> risky changes (<Link href="/agents/changes">Changes</Link>
            {waitingChg ? `: ${waitingChg} waiting` : ""}
            {expiredChg ? `, ${expiredChg} expired` : ""}) and requests like a new SIM (<Link href="/agents/changes#approvals">{waitingReq} waiting</Link>
            {expired ? `, ${expired} expired` : ""}).
          </li>
          <li>
            <b>In a change:</b> only what it lists.
          </li>
        </ul>
      </div>
    </section>
  );
}

function AgentsView() {
  const now = useNow(1000);
  const [view, setView] = useView();
  const ran = view === "ran";
  // TOSSI's own agents, then each other team's agents as their own network: the RAN's and the SMO's
  const tabs = (
    <ViewSwitch value={view} onChange={setView}
      options={[{ value: "main", label: "TOSSI Agents" }, { value: "ran-layers", label: "RAN layers agent" }, { value: "ran", label: "RAN team agents" },
        { value: "smo", label: "SMO agents" }, { value: "control", label: "Control" }]} />
  );
  const q = useAgents();
  const { data } = q;
  const { site } = useSite();
  const [open, setOpen] = useState<Agent | null>(null);
  const isAdmin = useAuth().user?.role === 1;
  const orch = useOrchestrators();
  const [panel, setPanel] = useOrchPanel();
  if (ran) return <RanAgents tabs={tabs} />;
  if (view === "smo") return <SmoAgents tabs={tabs} />;
  // the one agent per RAN stack, beside the core agents (2026-12-07); the RAN team's layer agents stay on their tab until
  // it takes over from them
  if (view === "ran-layers")
    return (
      <>
        <PageHead title="Agents" sub={SUB} />
        {tabs}
        <RanLayersAgent />
      </>
    );
  if (view === "control")
    return (
      <>
        <PageHead title="Agents" sub={SUB} />
        {tabs}
        <AgentControl admin={isAdmin} />
      </>
    );
  if (!data)
    return (
      <>
        <PageHead title="Agents" sub={SUB} />
        {tabs}
        {q.isPending ? <AgentsReading /> : <AgentsOffline what="agents" bar="navy" />}
      </>
    );

  // TOSSI's own agents; the RAN team's layer agents (ran-*) are on the RAN agents tab, as their own network
  const here = data.agents.filter((a) => !a.id.startsWith("ran-") && (a.domain === "master" || onSite(a.target, site)));
  const masters = here.filter((a) => a.domain === "master");
  // the RAN team's layer agents (on the RAN agents tab), counted in the RAN column
  const layers = data.agents.filter((a) => a.id.startsWith("ran-")).length;
  const reporting = here.filter((a) => a.state !== "unreachable").length;
  // the drawer follows the latest snapshot, not the agent as it was when it opened
  const cur = open ? data.agents.find((a) => a.id === open.id) ?? open : null;
  const mine = cur ? data.journal.filter((j) => j.actor === cur.name) : [];
  // the journal's last answer is last known; one that never came is not known (never "0" or "no actions")
  const jUnread = data.journalUnread;
  const jNone = !!jUnread && !jUnread.since;
  const asks = cur ? (data.approvals ?? []).filter((r) => r.agent === cur.name) : [];

  return (
    <>
      <PageHead title="Agents" sub={SUB} />
      {tabs}
      <AgentsConsole here={here} journal={data.journal} live={q.status === "success"} journalUnread={data.journalUnread} site={site === ALL_SITES ? undefined : site} />
      <MlStale q={q} what="agents" />

      <section className="t-core-sec t-agents-net" aria-labelledby="agents-net-h">
        <div className="t-core-sec__head">
          <h2 id="agents-net-h">Agent network</h2>
          <p>{`${plural(here.length, "agent")}, ${reporting} reporting. Select an agent, a domain or a shared service for its details.`}</p>
        </div>
        <div className={`t-agentnet${here.some((a) => a.domain === "ran" && a.parent && here.some((p) => p.id === a.parent && p.domain === "ran")) ? " has-org" : ""}`}>
          <div className="t-agentnet__top" style={{ gap: 14, flexWrap: "wrap" }}>
            {orch.mdo && orch.shared ? (
              // every agent the MDO oversees: this tab's and the RAN team's layer agents (PHY, MAC, RLC, PDCP ...), which
              // live on the RAN agents tab but report to the MDO too (operator 2026-11-28: "my MDO is not showing the RAN agents")
              <MdoTop mdo={orch.mdo} onOpen={setPanel} agents={[...here, ...data.agents.filter((a) => a.id.startsWith("ran-") && !here.some((h) => h.id === a.id)).map((a) => ({ ...a, domain: "ran" as const }))]} />
            ) : (
              masters.map((a) => <AgentCard key={a.id} a={a} master onOpen={() => setOpen(a)} />)
            )}
          </div>
          <div className="t-agentnet__trunk" />
          <div className="t-agentnet__bus" />
          <div className="t-agentnet__cols">
            {COLS.map((c) => {
              const pairs = gnbPairs(here.filter((a) => a.domain === c.domain));
              const paired = new Set(Array.from(pairs.values()).map((d) => d.id));
              const all = treeOrder(here.filter((a) => a.domain === c.domain && !paired.has(a.id)));
              const org = all.some((a) => parentIn(a, all));
              const list = all;
              const stacks = Array.from(new Set(list.map((a) => a.stack).filter(Boolean)));
              // the domain's MAO heads its column (inside the MDO for the Core and the Cloud, the RAN supervisor for the RAN)
              const dkey = DOMAIN_KEY[c.domain];
              const dom = orch.mdo && orch.shared ? orch.mdo.domains?.[dkey] : undefined;
              const mao = dom ? { role: "button", tabIndex: 0, onClick: () => setPanel(dkey), onKeyDown: (e: { key: string }) => e.key === "Enter" && setPanel(dkey) } : {};
              return (
                <div key={c.domain} className={`t-agentcol t-dom--${c.domain}${org ? " t-agentcol--org" : ""}`}>
                  <div className="t-agentcol__drop" />
                  <div className={`t-agentcol__head${dom ? " is-mao" : ""}`} {...mao}>
                    <AgentGlyph domain={c.domain} size={34} />
                    <div style={{ minWidth: 0 }}>
                      <div className="t-agentcol__title">{dom ? dom.mao : c.title}</div>
                      <div className="t-agentcol__sub">
                        {dom ? [dom.played_by === "ran-supervisor-agent" ? "The RAN supervisor" : "Inside the MDO", ...stacks].join(", ") : stacks.length ? stacks.join(", ") : c.sub}
                      </div>
                      {c.domain === "ran" && layers > 0 && <div className="t-agentcol__sub">{`And ${layers} RAN layer agents, on the RAN agents tab`}</div>}
                      {c.domain === "smo" && <div className="t-agentcol__sub">And 3 deploy agents, on the SMO agents tab</div>}
                    </div>
                    <span className="t-agentcol__count">{all.length}</span>
                  </div>
                  <div className="t-agentcol__list">
                    {org ? (
                      <div className="t-org">
                        {kidsIn(undefined, all).map((r) => (
                          <Branch key={r.id} a={r} all={all} onOpen={setOpen} top pairs={pairs} />
                        ))}
                      </div>
                    ) : (
                      list.map((a) => <AgentCard key={a.id} a={a} onOpen={() => setOpen(a)} pair={pairs.get(a.id)} onAgent={setOpen} />)
                    )}
                    {list.length === 0 && <div className="t-agentcol__empty">No {c.title} agents on this site.</div>}
                  </div>
                </div>
              );
            })}
          </div>
          {orch.mdo && orch.shared && <SharedStrip shared={orch.shared} onOpen={setPanel} />}
        </div>
      </section>
      <OrchDrawer
        panel={panel}
        mdo={orch.mdo}
        shared={orch.shared}
        onClose={() => setPanel(null)}
        onAgent={(id) => {
          const a = data.agents.find((x) => x.id === id) ?? (id === "master" ? masters[0] : undefined);
          if (a) setOpen(a);
        }}
      />

      <div className="t-smo-page">
        <Policy data={data} site={site} />
      </div>

      <Drawer
        open={!!cur}
        onClose={() => setOpen(null)}
        tone={cur?.domain}
        title={
          cur && (
            <span className="t-row" style={{ gap: 12 }}>
              <AgentGlyph domain={cur.domain} size={38} />
              {cur.name}
            </span>
          )
        }
        head={
          cur && (
            <span className="t-row" style={{ gap: 8 }}>
              <AgentStatePill state={cur.state} lastSeen={cur.lastSeen} />
              <span className="t-tag">{DOMAIN_LABEL[cur.domain]}</span>
            </span>
          )
        }
      >
        {cur && (
          <>
            {q.status !== "success" && (
              <div className="t-banner t-banner--warn" role="status">
                <Icon.alert size={17} />
                <span>
                  TOSSI Agents are not answering this NMS{q.dataUpdatedAt ? ` (last answer ${ago(new Date(q.dataUpdatedAt).toISOString(), now)})` : ""}: this agent is as they
                  last reported it. Its state, checks and actions may have changed since.
                </span>
              </div>
            )}
            {cur.state === "unreachable" && (
              <div className="t-banner t-banner--warn">
                <Icon.alert size={17} />
                <span>
                  Not reporting for {cur.lastSeen ? ago(cur.lastSeen, now).replace(/ ago$/, "") : "a while"}; checks below are last known. Check its{" "}
                  <Link href={cur.server ? `/system/servers?id=${encodeURIComponent(cur.server)}` : "/system/servers"}>server</Link>.
                </span>
              </div>
            )}
            <div className="t-muted" style={{ fontSize: 15.5, lineHeight: 1.55 }}>
              {cur.role}
            </div>
            <Kv
              rows={[
                ["Looks after", <span key="t" className="t-mono">{cur.target}</span>],
                ["Server", cur.server ? <Link key="s" href={`/system/servers?id=${encodeURIComponent(cur.server)}`} className="t-mono">{cur.server}</Link> : "—"],
                ["Last report", cur.lastSeen ? `${stampZ(cur.lastSeen)} (${ago(cur.lastSeen, now)})` : "None yet"],
                ["Repairs in 24 h", jNone ? "Not known: TOSSI Agents' journal could not be read" : `${repairsOf(data.journal, now).get(cur.name) ?? 0}${jUnread ? " (last known)" : ""}`],
                ["Last action", cur.lastAction ? `${cur.lastAction.text} (${ago(cur.lastAction.at, now)})` : "None"],
              ]}
            />
            {cur.domain !== "master" && <ReportProblem agent={cur.id} admin={isAdmin} />}
            {(cur.checks ?? []).length > 0 && (
              <div>
                <div className="t-section-title">{`Checks it runs${cur.state === "unreachable" ? ", last known" : ""}`}</div>
                <div style={{ display: "grid", gap: 6 }}>
                  {ordered(cur.checks ?? []).map((r) => (
                    <div key={r.name} className={`t-box${r.healthy === false ? " is-bad" : ""}`} style={{ padding: "8px 12px" }}>
                      <div className="t-agent__reading" style={{ fontSize: 15.5 }}>
                        <CheckMark healthy={r.healthy} />
                        <span>{readingLabel(r.name)}</span>
                        <b style={{ color: r.healthy === false ? "var(--danger-fg)" : undefined }}>{readingValue(r)}</b>
                      </div>
                      {r.detail && <div className="t-muted" style={{ fontSize: 14.5, marginTop: 3, paddingLeft: 16, lineHeight: 1.45 }}>{r.detail}</div>}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {asks.length > 0 && (
              <div>
                <div className="t-section-title">Its requests for an admin</div>
                {asks.slice(0, 6).map((r) => (
                  <div key={r.id} className="t-row" style={{ padding: "6px 0", fontSize: 15.5, gap: 8, flexWrap: "wrap" }}>
                    <span style={{ flex: 1, minWidth: 0 }}>{r.request}</span>
                    <Pill tone={!r.decision ? "rose" : r.decision === "expired" ? "warn" : r.decision === "approved" ? "ok" : "idle"} dot={false}>
                      {!r.decision ? "Waiting" : r.decision === "expired" ? "Expired" : r.decision[0].toUpperCase() + r.decision.slice(1)}
                    </Pill>
                    <span className="t-faint" title={stampZ(r.decidedAt ?? r.at)}>
                      {ago(r.decidedAt ?? r.at, now)}
                    </span>
                  </div>
                ))}
                <Link href="/agents/changes#approvals" style={{ fontSize: 14.5 }}>
                  All requests
                </Link>
              </div>
            )}
            <div>
              <div className="t-section-title">{`Recent actions${jUnread && !jNone ? ", last known" : ""}`}</div>
              {mine.length === 0 && <div className="t-muted" style={{ fontSize: 15.5 }}>{jNone ? "Not known: TOSSI Agents' journal could not be read." : "No recent actions."}</div>}
              {mine.slice(0, 12).map((j, i) => (
                <div key={j.id ?? i} className="t-row" style={{ padding: "8px 0", borderTop: i ? "1px solid var(--divider)" : undefined, fontSize: 15.5 }}>
                  <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }} title={j.detail}>
                    {j.key ? actionWords(j.key, { failed: j.result !== "ok", noop: j.noop }) : j.action}
                  </span>
                  {j.result !== "ok" ? <Pill tone="danger">{j.partly ? "Partly failed" : "Failed"}</Pill> : j.noop ? <Pill tone="idle" dot={false}>Nothing to change</Pill> : null}
                  <span className="t-faint" style={{ whiteSpace: "nowrap" }} title={stampZ(j.at)}>
                    {ago(j.at, now)}
                  </span>
                </div>
              ))}
              {mine.length > 0 && (
                <Link href={`/agents/changes?view=history&find=${encodeURIComponent(cur.name)}`} style={{ fontSize: 14.5 }}>
                  {mine.length > 12 ? `All ${mine.length} in the journal` : "See them in the journal"}
                </Link>
              )}
            </div>
            <div>
              <div className="t-section-title">Incidents it worked on</div>
              {data.incidents.filter((i) => i.agent === cur.name).length === 0 && <div className="t-muted" style={{ fontSize: 15.5 }}>None.</div>}
              {data.incidents
                .filter((i) => i.agent === cur.name)
                .sort((a, b) => Number(a.status === "fixed") - Number(b.status === "fixed"))
                .map((i) => (
                  <Link key={i.id} href={`/agents/incidents?id=${i.id}`} className="t-row" style={{ padding: "8px 0", fontSize: 15.5, color: "var(--ink)", fontWeight: 600 }}>
                    <span style={{ flex: 1 }}>{i.title}</span>
                    <IncidentPill status={i.status} cleared={i.cleared} parked={i.parked} />
                  </Link>
                ))}
            </div>
          </>
        )}
      </Drawer>
    </>
  );
}

// ?view=ran (the RAN tab) is read with useSearchParams, which needs a Suspense boundary
export default function AgentsPage() {
  return (
    <Suspense fallback={null}>
      <AgentsView />
    </Suspense>
  );
}
