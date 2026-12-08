"use client";

// The pieces every Agents tab shares (operator 2026-12-08: an Overview with the topology, then one tab per agent family):
// an agent's health bar, its readings, what it repaired, its last action in words, the small tile of the topology, the
// full panel of a family's tab and the drawer with everything about one agent.
import Link from "next/link";
import type { ReactNode } from "react";
import type { Agent, AgentsSnapshot, JournalEntry, KpiReading } from "@/utils/agents/types";
import { Drawer, Kv, Pill, ago, stampZ } from "@/components/tossi/ui";
import { AgentGlyph, AgentStatePill, CheckMark, DOMAIN_LABEL, IncidentPill, actionWords } from "@/components/tossi/agentsUi";
import { Icon } from "@/components/tossi/Icon";
import { formatReading, readingLabel } from "@/app/(nms)/kpis/KpiView";
import { ReportProblem } from "@/components/tossi/agents/ReportProblem";
import { AgentRequest } from "@/components/tossi/agents/AgentRequest";

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// failing checks first, then the rest
export const ordered = (c: KpiReading[]) => [...c].sort((a, b) => Number(a.healthy !== false) - Number(b.healthy !== false));

// a reading as the KPI pages show it: a check reads OK or Failing, a number keeps its unit, and a failing number still
// shows its value; with no value it is Idle (the agent says there is no traffic to measure) or Not measured
export function readingValue(r: KpiReading) {
  const f = formatReading(r);
  if (f.none) return f.text === "Idle" ? "Idle" : "Not measured";
  if (f.check) return f.check === "ok" ? "OK" : "Failing";
  const v = `${f.text}${f.unit ? ` ${f.unit}` : ""}`;
  return r.healthy === false ? `${v}, failing` : v;
}

/** passing, failing, and idle or not measured (no verdict): the same three words on every tab */
export function checkCounts(checks: KpiReading[]) {
  const ok = checks.filter((c) => c.healthy === true).length;
  const bad = checks.filter((c) => c.healthy === false).length;
  return { ok, bad, none: checks.length - ok - bad, all: checks.length };
}

// a silent agent's checks are its last report, and read so: nothing reads them now
export function Health({ checks, silent }: { checks: KpiReading[]; silent?: boolean }) {
  if (!checks.length) return null;
  const { ok, bad, none, all } = checkCounts(checks);
  const word = bad ? `${bad} failing` : none ? `${none} idle or not measured` : "All checks healthy";
  return (
    <div className={`t-agent__health${silent ? " is-stale" : ""}`}>
      <div className="t-agent__healthline">
        <span style={{ color: bad ? "var(--danger-fg)" : undefined }}>{silent ? `Last known: ${word[0].toLowerCase()}${word.slice(1)}` : word}</span>
        <span>{`${ok}/${all} OK`}</span>
      </div>
      {/* one plain bar: the share passing, the share failing (operator 2026-11-27: the segmented bars "look AI made") */}
      <div className="t-agent__bar" title={`${ok} passing, ${bad} failing, ${none} idle or not measured`}>
        <span className="is-ok" style={{ width: `${(ok / all) * 100}%` }} />
        <span className="is-bad" style={{ width: `${(bad / all) * 100}%` }} />
      </div>
    </div>
  );
}

// What each agent repaired in the last 24 hours: its journal actions that changed something (one that found nothing to
// change, or failed, is no repair). The one count of repairs on every Agents tab.
export function repairsOf(journal: JournalEntry[], now = Date.now()) {
  const n = new Map<string, number>();
  for (const j of journal) if (isRepair(j, now)) n.set(j.actor, (n.get(j.actor) ?? 0) + 1);
  return n;
}
export const isRepair = (j: JournalEntry, now = Date.now()) =>
  j.actorKind === "agent" && j.result === "ok" && !j.noop && now - Date.parse(j.at) < 86_400_000;

/** an agent's last action in words, from the journal (newest first): "Restarted the radio, 3 min ago" */
export function lastActionOf(journal: JournalEntry[], name: string): { text: string; at: string } | null {
  const j = journal.filter((x) => x.actor === name).sort((a, b) => b.at.localeCompare(a.at))[0];
  if (!j) return null;
  return { text: j.key ? actionWords(j.key, { failed: j.result !== "ok", noop: j.noop }) : j.action, at: j.at };
}

/** where an agent runs, in words: the TOSSI host or its server */
export const placeOf = (a: Agent) => (a.target && !/^[-–—]$/.test(a.target) ? a.target : a.server || "");

/** one agent in the topology: its name, where, its state and its checks; it opens the agent's drawer */
export function AgentTile({ a, onOpen }: { a: Agent; onOpen: () => void }) {
  const checks = a.checks ?? [];
  return (
    <button type="button" className={`t-agent t-agent--tile t-dom--${a.domain}`} onClick={onOpen}>
      <div className="t-agent__band">
        <AgentGlyph domain={a.domain} size={34} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="t-agent__name">{a.name}</div>
          {placeOf(a) && <div className="t-agent__place">{placeOf(a)}</div>}
        </div>
      </div>
      <div className="t-agent__body">
        <AgentStatePill state={a.state} lastSeen={a.lastSeen} />
        <Health checks={checks} silent={a.state === "unreachable"} />
        {(a.openIncidents ?? 0) > 0 && <span className="t-pill t-pill--warn no-dot">{plural(a.openIncidents ?? 0, "open incident")}</span>}
      </div>
    </button>
  );
}

/** an agent's checks, failing first, each with what it measured */
export function ChecksTable({ checks, stale }: { checks: KpiReading[]; stale?: boolean }) {
  if (!checks.length) return <p className="t-agentp__empty">It reports no checks.</p>;
  return (
    <table className="t-alm-table t-agentp__checks">
      <thead>
        <tr>
          <th scope="col">{`Check${stale ? ", last known" : ""}`}</th>
          <th scope="col">Reading</th>
          <th scope="col">What it measured</th>
        </tr>
      </thead>
      <tbody>
        {ordered(checks).map((r) => (
          <tr key={r.name} className={r.healthy === false ? "is-bad" : undefined}>
            <td>
              <span className="t-agentp__check">
                <CheckMark healthy={r.healthy} />
                {readingLabel(r.name)}
              </span>
            </td>
            <td className={r.healthy === false ? "t-agentp__bad" : undefined}>{readingValue(r)}</td>
            <td className="t-agentp__detail">{r.detail}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** one agent on its family's tab: who it is, where it runs, its checks and its recent actions; Details opens the drawer */
export function AgentPanel({ a, journal, onOpen, now }: { a: Agent; journal: JournalEntry[]; onOpen: () => void; now: number }) {
  const mine = journal.filter((j) => j.actor === a.name).sort((x, y) => y.at.localeCompare(x.at));
  const repairs = mine.filter((j) => isRepair(j, now)).length;
  const last = lastActionOf(journal, a.name);
  const stale = a.state === "unreachable";
  return (
    <section className={`t-core-sec t-agentp t-dom--${a.domain}`} aria-labelledby={`agent-${a.id}-h`}>
      <div className="t-core-sec__head t-agentp__head">
        <AgentGlyph domain={a.domain} size={36} />
        <h2 id={`agent-${a.id}-h`}>{a.name}</h2>
        <AgentStatePill state={a.state} lastSeen={a.lastSeen} />
        <button type="button" className="t-btn t-btn--sm t-agentp__more" onClick={onOpen}>
          Details
        </button>
      </div>
      <div className="t-agentp__facts">
        <p className="t-agentp__role">{a.role}</p>
        <Kv
          rows={[
            ["Runs on", a.server ? <Link key="s" href={`/system/servers?id=${encodeURIComponent(a.server)}`}>{placeOf(a)}</Link> : placeOf(a) || "Not known"],
            ["Last report", a.lastSeen ? `${ago(a.lastSeen, now)} (${stampZ(a.lastSeen)})` : "None yet"],
            ["Repairs in 24 h", String(repairs)],
            ["Last action", last ? `${last.text}, ${ago(last.at, now)}` : "None recently"],
          ]}
        />
      </div>
      <ChecksTable checks={a.checks ?? []} stale={stale} />
      {mine.length > 0 && (
        <div className="t-agentp__acts">
          <div className="t-section-title">Recent actions</div>
          <ul>
            {mine.slice(0, 5).map((j, i) => (
              <li key={j.id ?? i}>
                <span title={j.detail}>{j.key ? actionWords(j.key, { failed: j.result !== "ok", noop: j.noop }) : j.action}</span>
                {j.result !== "ok" ? <Pill tone="danger">{j.partly ? "Partly failed" : "Failed"}</Pill> : j.noop ? <Pill tone="idle" dot={false}>Nothing to change</Pill> : null}
                <span className="t-faint" title={stampZ(j.at)}>{ago(j.at, now)}</span>
              </li>
            ))}
          </ul>
          <Link href={`/agents/changes?view=history&find=${encodeURIComponent(a.name)}`}>{mine.length > 5 ? `All ${mine.length} in the history` : "See them in the history"}</Link>
        </div>
      )}
    </section>
  );
}

/** everything about one agent: its requests waiting for an admin first, then its checks, actions and incidents */
export function AgentDrawer({ cur, data, live, answeredAt, isAdmin, now, onClose, onDone }: {
  cur: Agent | null;
  data: AgentsSnapshot;
  live: boolean;
  answeredAt?: number;
  isAdmin: boolean;
  now: number;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const mine = cur ? data.journal.filter((j) => j.actor === cur.name).sort((x, y) => y.at.localeCompare(x.at)) : [];
  const jUnread = data.journalUnread;
  const jNone = !!jUnread && !jUnread.since;
  const asks = cur ? (data.approvals ?? []).filter((r) => r.agent === cur.name) : [];
  const waiting = asks.filter((r) => !r.decision);
  const decided = asks.filter((r) => r.decision);
  const last = cur ? lastActionOf(data.journal, cur.name) : null;
  const incidents = cur ? data.incidents.filter((i) => i.agent === cur.name).sort((a, b) => Number(a.status === "fixed") - Number(b.status === "fixed")) : [];
  const title = (t: string, n?: ReactNode) => <div className="t-section-title">{t}{n}</div>;
  return (
    <Drawer
      open={!!cur}
      onClose={onClose}
      tone={cur?.domain}
      title={cur && (<span className="t-row" style={{ gap: 12 }}><AgentGlyph domain={cur.domain} size={38} />{cur.name}</span>)}
      head={cur && (<span className="t-row" style={{ gap: 8 }}><AgentStatePill state={cur.state} lastSeen={cur.lastSeen} /><span className="t-tag">{DOMAIN_LABEL[cur.domain]}</span></span>)}
    >
      {cur && (
        <>
          {!live && (
            <div className="t-banner t-banner--warn" role="status">
              <Icon.alert size={17} />
              <span>
                {`TOSSI Agents are not answering this NMS${answeredAt ? ` (last answer ${ago(new Date(answeredAt).toISOString(), now)})` : ""}: this agent is as they last reported it. Its state, checks and actions may have changed since.`}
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
          {waiting.length > 0 && (
            <div>
              {title("Waiting for an admin")}
              <div style={{ display: "grid", gap: 10 }}>
                {waiting.map((r) => (
                  <AgentRequest key={r.id} r={r} windowMin={data.policy?.windowMin ?? null} now={now} isAdmin={isAdmin} onDone={onDone} />
                ))}
              </div>
            </div>
          )}
          <div className="t-muted" style={{ fontSize: 15.5, lineHeight: 1.55 }}>{cur.role}</div>
          <Kv
            rows={[
              ["Runs on", cur.server ? <Link key="s" href={`/system/servers?id=${encodeURIComponent(cur.server)}`}>{placeOf(cur)}</Link> : placeOf(cur) || "Not known"],
              ["Last report", cur.lastSeen ? `${stampZ(cur.lastSeen)} (${ago(cur.lastSeen, now)})` : "None yet"],
              ["Repairs in 24 h", jNone ? "Not known: TOSSI Agents' journal could not be read" : `${repairsOf(data.journal, now).get(cur.name) ?? 0}${jUnread ? " (last known)" : ""}`],
              ["Last action", last ? `${last.text} (${ago(last.at, now)})` : "None recently"],
            ]}
          />
          {cur.domain !== "master" && <ReportProblem agent={cur.id} admin={isAdmin} />}
          {(cur.checks ?? []).length > 0 && (
            <div>
              {title(`Checks it runs${cur.state === "unreachable" ? ", last known" : ""}`)}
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
          {decided.length > 0 && (
            <div>
              {title("Its earlier requests")}
              {decided.slice(0, 6).map((r) => (
                <div key={r.id} className="t-row" style={{ padding: "6px 0", fontSize: 15.5, gap: 8, flexWrap: "wrap" }}>
                  <span style={{ flex: 1, minWidth: 0 }}>{r.request}</span>
                  <Pill tone={r.decision === "expired" ? "warn" : r.decision === "approved" ? "ok" : "idle"} dot={false}>
                    {r.decision === "expired" ? "Expired" : (r.decision ?? "")[0].toUpperCase() + (r.decision ?? "").slice(1)}
                  </Pill>
                  <span className="t-faint" title={stampZ(r.decidedAt ?? r.at)}>{ago(r.decidedAt ?? r.at, now)}</span>
                </div>
              ))}
              <Link href="/agents/changes#approvals" style={{ fontSize: 14.5 }}>All requests</Link>
            </div>
          )}
          <div>
            {title(`Recent actions${jUnread && !jNone ? ", last known" : ""}`)}
            {mine.length === 0 && <div className="t-muted" style={{ fontSize: 15.5 }}>{jNone ? "Not known: TOSSI Agents' journal could not be read." : "No recent actions."}</div>}
            {mine.slice(0, 12).map((j, i) => (
              <div key={j.id ?? i} className="t-row" style={{ padding: "8px 0", borderTop: i ? "1px solid var(--divider)" : undefined, fontSize: 15.5 }}>
                <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }} title={j.detail}>
                  {j.key ? actionWords(j.key, { failed: j.result !== "ok", noop: j.noop }) : j.action}
                </span>
                {j.result !== "ok" ? <Pill tone="danger">{j.partly ? "Partly failed" : "Failed"}</Pill> : j.noop ? <Pill tone="idle" dot={false}>Nothing to change</Pill> : null}
                <span className="t-faint" style={{ whiteSpace: "nowrap" }} title={stampZ(j.at)}>{ago(j.at, now)}</span>
              </div>
            ))}
            {mine.length > 0 && (
              <Link href={`/agents/changes?view=history&find=${encodeURIComponent(cur.name)}`} style={{ fontSize: 14.5 }}>
                {mine.length > 12 ? `All ${mine.length} in the history` : "See them in the history"}
              </Link>
            )}
          </div>
          <div>
            {title("Incidents it worked on")}
            {incidents.length === 0 && <div className="t-muted" style={{ fontSize: 15.5 }}>None.</div>}
            {incidents.map((i) => (
              <Link key={i.id} href={`/agents/incidents?id=${i.id}`} className="t-row" style={{ padding: "8px 0", fontSize: 15.5, color: "var(--ink)", fontWeight: 600 }}>
                <span style={{ flex: 1 }}>{i.title}</span>
                <IncidentPill status={i.status} cleared={i.cleared} parked={i.parked} />
              </Link>
            ))}
          </div>
        </>
      )}
    </Drawer>
  );
}
