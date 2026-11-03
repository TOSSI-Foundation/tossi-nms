"use client";

import { Fragment, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ALL_SITES, onSite, useAgents, useSite } from "@/utils/agents/hooks";
import type { JournalEntry, PartUnread } from "@/utils/agents/types";
import { Card, Empty, Pill, Seg, Term, AgentsOffline, ago, stamp, stampZ, useNow, zoneOf, type Tone } from "@/components/tossi/ui";
import { AgentsReading, PartBanner, actionWords, isRestart, lastKnownTitle } from "@/components/tossi/agentsUi";
import { Icon } from "@/components/tossi/Icon";
import { MlStale, Scroll } from "@/components/tossi/ml/MlUi";
import { ConBars, ConMeters, ConShare, Console, buckets, type ConCounter } from "@/components/tossi/console/Console";

type Who = "all" | "agent" | "user";
type Outcome = "changed" | "noop" | "failed";
const DAY = 86400e3;

// what an action did: changed something, found nothing to change (a no-op), or failed (wholly or in part)
const outcomeOf = (j: JournalEntry): Outcome => (j.result !== "ok" ? "failed" : j.noop ? "noop" : "changed");
const OUTCOME: Record<Outcome, { label: string; tone: Tone }> = {
  changed: { label: "Changed", tone: "ok" },
  noop: { label: "Nothing to change", tone: "idle" },
  failed: { label: "Failed", tone: "danger" },
};
const what = (j: JournalEntry) => (j.key ? actionWords(j.key, { failed: j.result !== "ok", noop: j.noop }) : j.action);
const where = (j: JournalEntry) => [j.server, (j.touches ?? []).map((t) => (t === "upf" ? "UPF" : t)).join(", ")].filter(Boolean).join(" · ") || j.target || "—";

// The shown rows as CSV, for an audit or a ticket. A cell that starts like a formula is quoted with a leading
// apostrophe, so a spreadsheet shows it instead of running it.
function toCsv(rows: JournalEntry[]): string {
  const cell = (v: unknown) => {
    let s = String(v ?? "");
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ["time_utc", "who", "action", "outcome", "server", "touches", "problem", "incident", "detail", "undo"];
  return [
    head.join(","),
    ...rows.map((j) => [j.at, j.actor, j.key ?? j.action, outcomeOf(j), j.server, (j.touches ?? []).join(" "), j.faultText ?? j.fault, j.incidentId, j.detail, j.undo].map(cell).join(",")),
  ].join("\n");
}
function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// the journal at a glance: how much the agents did in the last 24 hours, how much of it changed something, and who did most
function JournalConsole({ here, site, live: answering, unread }: { here: JournalEntry[]; site?: string; live: boolean; unread?: PartUnread }) {
  const now = Date.now();
  // the journal's last answer is last known; one that never came is not known at all (no count, not 0)
  const live = answering && !unread;
  const known = !unread || !!unread.since;
  const day = here.filter((j) => now - Date.parse(j.at) < DAY);
  const by = (k: JournalEntry["actorKind"]) => day.filter((j) => j.actorKind === k);
  const n = (o: Outcome) => day.filter((j) => outcomeOf(j) === o).length;
  const changed = n("changed");
  const noop = n("noop");
  const failed = n("failed");
  const restarts = day.filter(isRestart).length;
  const latest = here
    .map((j) => j.at)
    .sort()
    .slice(-1)[0];
  // the busiest actors of the day
  const tally = new Map<string, number>();
  for (const j of day) tally.set(j.actor, (tally.get(j.actor) ?? 0) + 1);
  const top = Array.from(tally.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  const title = lastKnownTitle(
    here.length === 0
      ? site
        ? `Nothing recorded on ${site}`
        : "Nothing recorded yet"
      : day.length === 0
        ? "No action in the last 24 hours"
        : `${day.length} ${day.length === 1 ? "action" : "actions"} in the last 24 hours: ${changed} changed something, ${noop} found nothing to change${failed ? `, ${failed} failed` : ""}`,
    live,
  );
  const counters: ConCounter[] = [
    { key: "all", label: "actions in 24 h", value: day.length, stale: !live },
    { key: "changed", label: "changed something", value: changed, stale: !live },
    { key: "noop", label: "nothing to change", value: noop, stale: !live, title: "Repairs that checked and found everything already right (no-op)" },
    { key: "failed", label: "failed", value: failed, tone: failed ? "danger" : "none", stale: !live, title: "Wholly or in part" },
    { key: "restarts", label: "restarts", value: restarts, tone: restarts ? "warn" : "none", stale: !live, title: "Actions that restarted something (a node agent, the UPF): each one interrupts what it restarts" },
    { key: "people", label: "by people", value: by("user").length, stale: !live },
  ];
  return (
    <Console
      label="Journal at a glance"
      title={known ? title : "TOSSI Agents' journal cannot be read"}
      side={!answering ? "TOSSI Agents not answering" : unread ? "Journal not read" : latest ? `Last entry ${ago(latest)}` : undefined}
      sub={site ? `Showing ${site} only, as picked in the top bar.` : undefined}
      counters={known ? counters : counters.map((c) => ({ ...c, value: null }))}
    >
      <ConBars title="Actions, last 24 hours" a={buckets(by("user").map((j) => j.at))} aName="by people" b={buckets(by("agent").map((j) => j.at))} bName="by agents" />
      <ConShare
        title="Outcome, last 24 hours"
        unit="actions"
        parts={[
          { key: "changed", label: "changed something", value: changed, tone: "ok" },
          { key: "noop", label: "nothing to change", value: noop, tone: "idle" },
          { key: "failed", label: "failed", value: failed, tone: "danger" },
        ]}
      />
      <ConMeters
        title="Most active, last 24 hours"
        rows={top.map(([name, k]) => ({ key: name, label: name, value: k, max: top[0][1], tone: "teal", title: `${name}: ${k} ${k === 1 ? "action" : "actions"}` }))}
      />
    </Console>
  );
}

/** The journal (Changes > History): `head` is the page's own heading and tabs, shown above it. */
export function JournalView({ head }: { head: ReactNode }) {
  const q = useAgents();
  const { data } = q;
  const { site } = useSite();
  const params = useSearchParams();
  const fault = params.get("fault") ?? "";
  const [who, setWho] = useState<Who>("all");
  const [outcome, setOutcome] = useState<"all" | Outcome>("all");
  const [find, setFind] = useState(() => params.get("find") ?? "");
  const [openRow, setOpenRow] = useState<string | null>(null);
  // "… ago" times stay true while the data does not change (an unchanged poll does not re-render)
  const now = useNow(5000);
  if (!data)
    return (
      <>
        {head}
        {q.isPending ? <AgentsReading bar="teal" /> : <AgentsOffline what="journal entries" bar="teal" />}
      </>
    );
  const here = data.journal.filter((j) => onSite(j.target, site) || (!!j.server && onSite(j.server, site)));
  const scoped = fault ? here.filter((j) => j.fault === fault) : here;
  const faultText = fault ? scoped.find((j) => j.faultText)?.faultText ?? fault : "";
  const needle = find.trim().toLowerCase();
  const shown = scoped.filter(
    (j) =>
      (who === "all" || j.actorKind === who) &&
      (outcome === "all" || outcomeOf(j) === outcome) &&
      (!needle || [what(j), j.key, j.detail, j.actor, j.server, j.faultText, j.fault, j.incidentId, (j.touches ?? []).join(" ")].some((x) => (x ?? "").toLowerCase().includes(needle))),
  );
  const count = (o: Outcome) => scoped.filter((j) => (who === "all" || j.actorKind === who) && outcomeOf(j) === o).length;
  return (
    <>
      {head}
      <div className="t-row" style={{ justifyContent: "flex-end", marginBottom: 12 }}>
        <button
          type="button"
          className="t-btn"
          disabled={shown.length === 0}
          onClick={() => download(`tossi-journal-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(shown))}
          title="The rows shown, with every detail, as a CSV file (times in UTC)"
        >
          <Icon.download size={15} />
          Export CSV
        </button>
      </div>
      <JournalConsole here={here} site={site === ALL_SITES ? undefined : site} live={q.status === "success"} unread={data.journalUnread} />
      <MlStale q={q} what="journal entries" />
      {q.status === "success" && (
        <PartBanner
          u={data.journalUnread}
          what="journal"
          last="The actions below are its last answer: what the agents ran since then shows neither here nor in the Agents page's repair counts."
          none="Until it comes, no action shows here: that does not mean the agents ran none. The Agents page's repair counts are not known either."
        />
      )}
      <div className="t-row" style={{ marginBottom: 16, gap: 14, flexWrap: "wrap", alignItems: "center" }}>
        <Seg<Who>
          options={[
            { value: "all", label: "Everyone" },
            { value: "agent", label: "Agents" },
            { value: "user", label: "People" },
          ]}
          value={who}
          onChange={setWho}
          counts={{ all: scoped.length, agent: scoped.filter((j) => j.actorKind === "agent").length, user: scoped.filter((j) => j.actorKind === "user").length }}
        />
        <Seg<"all" | Outcome>
          options={[
            { value: "all", label: "Any outcome" },
            { value: "changed", label: "Changed" },
            { value: "noop", label: "Nothing to change" },
            { value: "failed", label: "Failed" },
          ]}
          value={outcome}
          onChange={setOutcome}
          counts={{ changed: count("changed"), noop: count("noop"), failed: count("failed") }}
        />
        <input className="t-input t-jrn-find" type="search" aria-label="Find in the journal" placeholder="Find an action, server, problem or command" value={find} onChange={(e) => setFind(e.target.value)} />
        {fault && (
          <Link className="t-chipbtn is-on" href="/changes?view=history" title="Show the actions on every check" style={{ height: "auto", minHeight: 24, whiteSpace: "normal", textDecoration: "none" }}>
            Only: {faultText} <Icon.x size={13} />
          </Link>
        )}
      </div>
      <Card>
        {shown.length === 0 ? (
          <Empty icon="journal" title="Nothing here">
            {scoped.length === 0
              ? data.journalUnread && !data.journalUnread.since
                ? "TOSSI Agents' journal could not be read, so no action shows: that does not mean the agents ran none."
                : fault
                ? "No action on this check is in the journal."
                : site !== ALL_SITES
                  ? `No action on ${site} is on record; with All sites picked in the top bar, the journal shows every server.`
                  : "No action on the network is on record yet."
              : "No entry matches these filters."}
          </Empty>
        ) : (
          <Scroll>
          <table className="t-table t-jrn">
            <thead>
              <tr>
                <th>When ({zoneOf()})</th>
                <th>Who</th>
                <th>What</th>
                <th>Where</th>
                <th>Outcome</th>
                <th>
                  <span className="u-off-screen">Details</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((j, i) => {
                const id = j.id ?? `${j.at}|${i}`;
                const o = outcomeOf(j);
                const isOpen = openRow === id;
                return (
                  <Fragment key={id}>
                    <tr>
                      <td className="t-num" style={{ whiteSpace: "nowrap", fontSize: 15.5 }} title={`${stampZ(j.at)} · ${ago(j.at, now)}`}>
                        {stamp(j.at)}
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <span className="t-row" style={{ gap: 8 }}>
                          {j.actorKind === "agent" ? (
                            <Icon.agents size={16} stroke="var(--text-muted)" style={{ flex: "0 0 auto" }} />
                          ) : (
                            <Icon.users size={16} stroke="var(--text-muted)" style={{ flex: "0 0 auto" }} />
                          )}
                          <b style={{ fontWeight: 600 }}>{j.actor}</b>
                        </span>
                      </td>
                      <td style={{ minWidth: 220, overflowWrap: "anywhere" }}>
                        <span style={{ fontWeight: 600 }}>{what(j)}</span>
                        {isRestart(j) && (
                          <span className="t-tag t-jrn-restart" title="A restart interrupts what it restarts">
                            Restart
                          </span>
                        )}
                        {j.faultText && (
                          <div className="t-cell-sub">
                            For: {j.incidentId ? <Link href={`/incidents?id=${encodeURIComponent(j.incidentId)}`}>{j.faultText}</Link> : j.faultText}
                          </div>
                        )}
                      </td>
                      <td className="t-muted t-mono">{where(j)}</td>
                      <td>
                        <Pill tone={OUTCOME[o].tone} dot={o !== "noop"}>
                          {o === "failed" && j.partly ? "Partly failed" : OUTCOME[o].label}
                        </Pill>
                      </td>
                      <td>
                        <button type="button" className="t-btn t-btn--ghost t-btn--sm" aria-expanded={isOpen} aria-label={`Details of ${what(j)}`} onClick={() => setOpenRow(isOpen ? null : id)}>
                          {isOpen ? <Icon.chevronDown size={15} /> : <Icon.chevronRight size={15} />}
                        </button>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="t-jrn-more">
                        <td colSpan={6}>
                          <dl className="t-kv">
                            <dt>What it ran and said</dt>
                            <dd className="t-mono" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                              {(j.detail || j.action).replace(/\s*\|\s*/g, "\n").replace(/;\s+(?=[a-z])/g, ";\n")}
                            </dd>
                            {j.key && (
                              <>
                                <dt>Action</dt>
                                <dd className="t-mono">{j.key}</dd>
                              </>
                            )}
                            {j.args && (
                              <>
                                <dt>With</dt>
                                <dd className="t-mono">{j.args}</dd>
                              </>
                            )}
                            <dt>Undo</dt>
                            <dd>{j.undo ? <span className="t-mono">{j.undo}</span> : "None recorded: the agent kept no way to undo it."}</dd>
                            {j.fault && (
                              <>
                                <dt>Check</dt>
                                <dd className="t-mono">{j.fault}</dd>
                              </>
                            )}
                            {j.id && (
                              <>
                                <dt>Entry</dt>
                                <dd className="t-mono">{j.id}</dd>
                              </>
                            )}
                          </dl>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          </Scroll>
        )}
      </Card>
    </>
  );
}
