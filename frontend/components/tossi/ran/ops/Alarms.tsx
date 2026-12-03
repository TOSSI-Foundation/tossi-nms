// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { Icon } from "@/components/tossi/Icon";
import Link from "next/link";
import { Card, CardHead, dur, Empty, PageHead, Pill, Seg, Term, Toast, useNow, zoneOf, type Tone } from "@/components/tossi/ui";
import { ConBars, ConCells, ConShare, Console, buckets, type ConCounter } from "@/components/tossi/console/Console";
import { Scroll } from "@/components/tossi/ml/MlUi";
import { RanSeverity, severityOf } from "@/components/tossi/ran/charts";
import { RanProblem, RanStale } from "@/components/tossi/ran/RanGate";
import { agoS, ranApi, stampS, useRanPoll, useRanRefresh, type Alarm } from "@/utils/ran/api";
import { ConfirmAction } from "../Confirm";
import { useRanAdmin } from "../tabs/RanTab";
import { lastKnown } from "../net/common";
import { RAN_DOWN, download, fileStamp, fullTime, objectHref } from "./shared";

// Alarms hold while their condition does and clear when it stops: a UE's BLER, CQI or PUSCH SNR past its threshold, a
// started process that exited, a remote-control link that dropped, the agent kill switch. Events are one-shot: process
// and UE starts, [E] error and RLF lines in the logs, agent actions and demotions, deploy results. The RAN backend keeps
// them in memory, newest first, up to 1000 rows, and starts empty whenever it restarts. An event repeated back to back
// is one row with a count; its time is when it was last seen.

const SUB = "RAN alarms and one-off events.";

// The X.733 event type and probable cause of the RAN backend's alarms, read from their fixed texts. An event, or a text
// none of these fit, has none: nothing is guessed.
const CAUSES: [RegExp, { type: string; cause: string }][] = [
  [/\bBLER\b/, { type: "Quality of service", cause: "Threshold crossed" }],
  [/\b(CQI|SNR)\b/, { type: "Communications", cause: "Degraded signal" }],
  [/^Process exited/, { type: "Processing error", cause: "Software program abnormally terminated" }],
  [/^Remote control unreachable/, { type: "Communications", cause: "Communication subsystem failure" }],
];
const causeOf = (a: Alarm) => (a.kind === "alarm" ? CAUSES.find(([rx]) => rx.test(a.text))?.[1] : undefined);
const stateOf = (a: Alarm) => (a.kind === "event" ? "Event" : a.cleared == null ? "Active" : "Cleared");
// how long an alarm held, or has held so far (an event has no duration)
const heldFor = (a: Alarm, nowS: number) => (a.kind === "alarm" ? dur((a.cleared ?? nowS) - a.raised) : "");

/** One row per alarm or event. Times in ISO 8601 UTC, so a spreadsheet or a ticket reads them the same anywhere; a
 *  value a spreadsheet would run as a formula (=, +, -, @ first) starts with an apostrophe. */
function csvOf(rows: Alarm[]) {
  const q = (v: unknown) => {
    const s = String(v ?? "");
    return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  const iso = (t: number | null) => (t == null ? "" : new Date(t * 1000).toISOString());
  const head = ["id", "kind", "severity", "state", "problem", "probable cause", "object", "raised (UTC)", "cleared (UTC)", "count"];
  const lines = rows.map((a) =>
    [a.id, a.kind, severityOf(a).label, stateOf(a).toLowerCase(), a.text, causeOf(a)?.cause ?? "", a.source, iso(a.raised), a.kind === "alarm" ? iso(a.cleared) : "", a.count]
      .map(q)
      .join(","),
  );
  return [head.map(q).join(","), ...lines].join("\r\n");
}

type Alarms = { active: Alarm[]; history: Alarm[] };
type Filter = "all" | "alarms" | "events" | "major";

const RANK: Record<string, number> = { critical: 0, major: 1, minor: 2, info: 3 };
const isActive = (a: Alarm) => a.kind === "alarm" && a.cleared == null;
const serious = (a: Alarm) => a.severity === "critical" || a.severity === "major";
const FILTERS: Record<Filter, (a: Alarm) => boolean> = {
  all: () => true,
  alarms: (a) => a.kind === "alarm",
  events: (a) => a.kind === "event",
  major: serious,
};
// the worst first, then the newest: the order a NOC works through them (the backend lists them as raised)
const worstFirst = (xs: Alarm[]) => [...xs].sort((a, b) => (RANK[a.severity] ?? 9) - (RANK[b.severity] ?? 9) || b.raised - a.raised);
// the tone of a set of active alarms is its worst one's
const worstTone = (xs: Alarm[]): Tone => (xs.some(serious) ? "danger" : xs.some((a) => a.severity === "minor") ? "warn" : xs.length ? "idle" : "ok");

function AlarmsConsole({ d, now, failing }: { d: Alarms; now: number; failing: boolean }) {
  const sev = (s: Alarm["severity"]) => d.active.filter((a) => a.severity === s).length;
  const crit = sev("critical"), major = sev("major"), minor = sev("minor");
  const nowS = now / 1000;
  const events = d.history.filter((a) => a.kind === "event");
  const alarms = d.history.filter((a) => a.kind === "alarm");
  const eventsHour = events.filter((a) => nowS - a.raised < 3600).length;
  const raisedDay = alarms.filter((a) => nowS - a.raised < 86400).length;
  const newest = d.history.reduce<Alarm | null>((n, a) => (!n || a.raised > n.raised ? a : n), null);
  const counters: ConCounter[] = [
    {
      key: "active",
      label: d.active.length === 1 ? "active alarm" : "active alarms",
      value: d.active.length,
      tone: crit + major > 0 ? "danger" : minor > 0 ? "warn" : d.active.length ? "none" : "ok",
      stale: failing,
      title: "Alarms raised and not cleared yet",
    },
    { key: "crit", label: "critical", value: crit, tone: crit ? "danger" : "none", stale: failing, title: "A started process exited, or a remote-control link that was up dropped" },
    { key: "major", label: "major", value: major, tone: major ? "danger" : "none", stale: failing, title: "A UE's DL or UL BLER above 10 %, or the agent kill switch engaged" },
    { key: "minor", label: "minor", value: minor, tone: minor ? "warn" : "none", stale: failing, title: "A UE's CQI below 5, or its PUSCH SNR below 3 dB" },
    {
      key: "events",
      label: "events, last hour",
      value: eventsHour,
      stale: failing,
      title: "Event rows last seen in the last hour; an event repeated back to back is one row",
    },
    {
      key: "raised",
      label: "alarms raised, 24 h",
      value: raisedDay,
      stale: failing,
      title: "Raised in the last 24 h, cleared or not",
    },
  ];
  // per hour of the last 24: an alarm by when it was raised, an event by when it was last seen
  const perHour = (xs: Alarm[]) => buckets(xs.map((a) => a.raised * 1000), 24, 3600e3, now);
  return (
    <Console
      ran
      label="Alarms at a glance"
      title={lastKnown(d.active.length ? `${d.active.length} active ${d.active.length === 1 ? "alarm" : "alarms"}` : "No active alarms", failing)}
      sub="Kept until the RAN backend restarts."
      side={failing ? RAN_DOWN : newest ? `Last ${newest.kind} ${agoS(newest.raised, now)}` : "Nothing raised yet"}
      counters={counters}
    >
      <ConBars title="Per hour, last 24 h" a={perHour(alarms)} aName="alarms raised" b={perHour(events)} bName="events seen" />
      <ConShare
        title="History by kind"
        parts={[
          { key: "active", label: "active alarms", value: alarms.filter(isActive).length, tone: "danger" },
          { key: "cleared", label: "cleared alarms", value: alarms.filter((a) => !isActive(a)).length, tone: "ok" },
          { key: "events", label: "events", value: events.length, tone: "info" },
        ]}
        note={<span>{d.history.length} rows</span>}
      />
      <ConCells
        title="Active alarms"
        empty={failing ? "None when TOSSI RAN last answered" : "None: all clear"}
        cells={worstFirst(d.active).map((a) => ({
          key: String(a.id),
          label: a.source,
          value: 1,
          tone: severityOf(a).tone === "danger" ? "danger" : severityOf(a).tone === "warn" ? "warn" : "idle",
          title: `${severityOf(a).label}: ${a.text} (${a.source})`,
        }))}
      />
    </Console>
  );
}

function AlarmTable({ rows, now }: { rows: Alarm[]; now: number }) {
  return (
    <Scroll>
      <table className="t-table t-ran-alarms">
        <thead>
          <tr>
            <th>
              <Term t="Severity" />
            </th>
            <th>State</th>
            <th>Problem</th>
            <th>Probable cause</th>
            <th>Object</th>
            <th>{`Raised (${zoneOf()})`}</th>
            <th>{`Cleared (${zoneOf()})`}</th>
            <th>Duration</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => {
            const c = causeOf(a);
            const href = objectHref(a.source);
            return (
              <tr key={a.id}>
                <td>
                  <RanSeverity a={a} />
                </td>
                <td className="t-ran-alarms__status">{stateOf(a)}</td>
                <td className="t-ran-alarms__text">
                  {a.text}
                  {a.count > 1 && (
                    <span className="t-ran-alarms__count" title={`Seen ${a.count} times back to back; the time is the latest`}>
                      ×{a.count}
                    </span>
                  )}
                </td>
                <td className="t-ran-alarms__cause" title={c ? `ITU-T X.733: ${c.type} alarm, from the alarm's text` : undefined}>
                  {c ? c.cause : <span className="t-faint">—</span>}
                </td>
                <td className="t-mono">{href ? <Link href={href}>{a.source}</Link> : a.source}</td>
                <td className="t-ran-alarms__when" title={fullTime(a.raised)}>
                  {stampS(a.raised)}
                  <span className="t-faint"> · {agoS(a.raised, now)}</span>
                </td>
                <td className="t-ran-alarms__when" title={a.kind === "alarm" && a.cleared ? fullTime(a.cleared) : undefined}>
                  {a.kind === "alarm" ? (a.cleared ? stampS(a.cleared) : <span className="t-faint">active</span>) : ""}
                </td>
                <td className="t-ran-alarms__when">{heldFor(a, now / 1000) || <span className="t-faint">—</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Scroll>
  );
}

export function RanAlarms() {
  const q = useRanPoll<Alarms>("/api/alarms", 2000);
  const refresh = useRanRefresh();
  const now = useNow();
  const [filter, setFilter] = useState<Filter>("all");
  const [toast, setToast] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const { admin, why } = useRanAdmin();
  const head = <PageHead title="Alarms & events" sub={SUB} />;
  const d = q.data;
  if (!d)
    return (
      <>
        {head}
        {q.isError ? <RanProblem error={q.error} what="alarms" /> : <Card><Empty icon="bell" title="Reading the alarms…" /></Card>}
      </>
    );
  const active = worstFirst(d.active);
  const tone = worstTone(active);
  const history = d.history.filter(FILTERS[filter]);
  const clear = () =>
    ranApi("/api/alarms/history", { method: "DELETE" })
      .then(() => {
        setErr("");
        setToast("Alarm and event history cleared; active alarms stay");
      })
      // an error stays until it is dismissed: a toast would be gone before it is read
      .catch((e: Error) => setErr(`Not cleared: ${e.message}`))
      .finally(refresh);
  return (
    <>
      {head}
      <AlarmsConsole d={d} now={now} failing={q.isError} />
      <RanStale show={q.isError} at={q.dataUpdatedAt} error={q.error} />
      {err && (
        <div className="t-banner t-banner--down t-ran-err t-ran-gap" role="alert">
          <span>{err}</span>
          <button type="button" className="t-btn t-btn--sm t-btn--ghost" onClick={() => setErr("")}>
            Dismiss
          </button>
        </div>
      )}
      <div className="t-stack">
        <Card bar={tone === "danger" ? "rose" : "navy"}>
          <CardHead
            title="Active alarms"
            meta="worst first"
            actions={active.length ? <Pill tone={tone}>{active.length} active</Pill> : q.isError ? <Pill tone="idle">Last known: none</Pill> : <Pill tone="ok">All clear</Pill>}
          />
          {active.length ? (
            <AlarmTable rows={active} now={now} />
          ) : q.isError ? (
            <Empty icon="clock" title="No active alarm when TOSSI RAN last answered">
              What it has raised since is not known here.
            </Empty>
          ) : (
            <Empty icon="check" title="All clear">
              No alarm is active.
            </Empty>
          )}
        </Card>
        <Card>
          <CardHead
            title="History"
            meta={`${history.length} of ${d.history.length}, newest first · the RAN backend keeps the newest 1000 in memory`}
            actions={
              <>
                <button
                  type="button"
                  className="t-btn t-btn--sm"
                  disabled={!history.length}
                  title="The rows shown, as a CSV file with times in UTC"
                  onClick={() => download(`tossi-ran-alarms-${fileStamp()}.csv`, csvOf(history), "text/csv")}
                >
                  <Icon.download size={15} />
                  Export CSV
                </button>
                <ConfirmAction
                  label="Clear history"
                  question="Clear the alarm and event history?"
                  yes="Yes, clear it"
                  detail={`Removes ${d.history.length} rows for every operator, and the RAN backend keeps no other copy: export them first if you need them. Active alarms stay.`}
                  disabled={!d.history.length || !admin}
                  title={why || undefined}
                  onConfirm={clear}
                />
              </>
            }
          />
          <div className="t-ran-toolbar">
            <Seg<Filter>
              options={[
                { value: "all", label: "All" },
                { value: "alarms", label: "Alarms" },
                { value: "events", label: "Events" },
                { value: "major", label: "Major and critical" },
              ]}
              value={filter}
              onChange={setFilter}
              counts={{
                all: d.history.length,
                alarms: d.history.filter(FILTERS.alarms).length,
                events: d.history.filter(FILTERS.events).length,
                major: d.history.filter(FILTERS.major).length,
              }}
            />
            {!admin && <span className="t-ran-hint">{`${why} You can read and export the history here.`}</span>}
          </div>
          {history.length ? (
            <AlarmTable rows={history} now={now} />
          ) : (
            <Empty icon="bell" title={d.history.length ? "Nothing matches" : "No history yet"}>
              {d.history.length ? "No row matches this filter." : "Alarms and events appear here as the RAN backend raises them."}
            </Empty>
          )}
        </Card>
      </div>
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  );
}
