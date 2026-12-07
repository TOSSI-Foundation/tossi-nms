// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Fragment, useState, type MouseEvent } from "react";
import { Icon } from "@/components/tossi/Icon";
import Link from "next/link";
import { Card, dur, Empty, PageHead, Term, Toast, useNow, zoneOf } from "@/components/tossi/ui";
import { ConBars, buckets } from "@/components/tossi/console/Console";
import { State, Summary, type Tally } from "@/components/tossi/Summary";
import { RanSeverity, severityOf } from "@/components/tossi/ran/charts";
import { RanProblem, RanStale } from "@/components/tossi/ran/RanGate";
import { agoS, ranApi, stampS, useRanPoll, useRanRefresh, type Alarm } from "@/utils/ran/api";
import { ConfirmAction } from "../Confirm";
import { useRanAdmin } from "../tabs/RanTab";
import { lastKnown } from "../net/common";
import { download, fileStamp, fullTime, objectHref } from "./shared";

// Alarms hold while their condition does and clear when it stops: a UE's BLER, CQI or PUSCH SNR past its threshold, a
// started process that exited, a remote-control link that dropped, the agent kill switch. Events are one-shot: process
// and UE starts, [E] error and RLF lines in the logs, agent actions and demotions, deploy results. The RAN backend keeps
// them in memory, newest first, up to 1000 rows, and starts empty whenever it restarts. An event repeated back to back
// is one row with a count; its time is when it was last seen.

// Redesign 2026-12-06 (tossi-nms-ui-research/RAN-REVIEW.md): the Core pages' parts. The summary card says what is
// active, its counts pick the rows of one list, and a row opens in place for its details. The main Alarms page lists
// these alarms with every other source's; this page adds the RAN's one-off events and clearing the history.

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
/** what the list shows: everything, or what a count in the summary picked */
type Pick = "" | "active" | "critical" | "major" | "minor" | "cleared" | "events";

const RANK: Record<string, number> = { critical: 0, major: 1, minor: 2, info: 3 };
const isActive = (a: Alarm) => a.kind === "alarm" && a.cleared == null;
const serious = (a: Alarm) => a.severity === "critical" || a.severity === "major";
const PICKS: Record<Exclude<Pick, "">, (a: Alarm) => boolean> = {
  active: isActive,
  critical: (a) => isActive(a) && a.severity === "critical",
  major: (a) => isActive(a) && a.severity === "major",
  minor: (a) => isActive(a) && a.severity === "minor",
  cleared: (a) => a.kind === "alarm" && a.cleared != null,
  events: (a) => a.kind === "event",
};
// active alarms first, the worst of them first; then the rest, newest first: the order a NOC works through them
const order = (xs: Alarm[]) =>
  [...xs].sort((a, b) => Number(isActive(b)) - Number(isActive(a)) || (isActive(a) ? (RANK[a.severity] ?? 9) - (RANK[b.severity] ?? 9) : 0) || b.raised - a.raised);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// the backend joins an object's parts with a middle dot ("PCI 2 · RNTI 0x4604"): here they read as a list
const commas = (t: string) => t.replace(/ · /g, ", ");
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

// a plain title for the backend's raw log lines and deploy steps; the text as reported stays in the row's details
const TITLES: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^RLF:.*radio link failure/i, () => "Radio link failure"],
  [/^all: ok$/, () => "Deploy completed"],
  [/^all: failed$/, () => "Deploy failed"],
  [/^([a-z][\w-]*): ok$/, (m) => `${cap(m[1])} step completed`],
  [/^([a-z][\w-]*): failed$/, (m) => `${cap(m[1])} step failed`],
  [/^ue=\d+ rnti=0x[0-9a-f]+: (.+)$/i, (m) => cap(m[1])],
];
const titleOf = (a: Alarm) => {
  for (const [rx, f] of TITLES) {
    const m = a.text.match(rx);
    if (m) return f(m);
  }
  return a.text;
};

/** a row's state as a dot and a word: an active alarm in its severity's colour, a cleared one green, an event grey */
function RowState({ a }: { a: Alarm }) {
  if (a.kind === "event") return <State tone="idle">Event</State>;
  if (a.cleared != null) return <State tone="ok">Cleared</State>;
  return <State tone={serious(a) ? "danger" : a.severity === "minor" ? "warn" : "idle"}>Active</State>;
}

const COLS = 7;

function Row({ a, now, open, toggle }: { a: Alarm; now: number; open: boolean; toggle: () => void }) {
  const c = causeOf(a);
  const href = objectHref(a.source);
  const nowS = now / 1000;
  const title = titleOf(a);
  const id = `ran-alm-${a.id}`;
  // a click anywhere on the row opens it, except on its link or button
  const click = (e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest("a, button")) toggle();
  };
  const object = href ? <Link href={href}>{commas(a.source)}</Link> : commas(a.source);
  const cleared = a.kind === "alarm" && a.cleared != null;
  return (
    <Fragment>
      <tr className={`t-alm-row t-ran-alm__row${open ? " is-open" : ""}${cleared ? " is-cleared" : ""}`} onClick={click}>
        <td>
          <RanSeverity a={a} />
        </td>
        <td className="t-ran-alm__what">
          <button type="button" className="t-alm-what__btn" aria-expanded={open} aria-controls={id} onClick={toggle} title={title !== a.text ? a.text : undefined}>
            <Icon.chevronDown size={14} className="t-alm-what__chev" />
            <span>{title}</span>
          </button>
        </td>
        <td className="t-mono t-ran-alm__obj">{object}</td>
        <td>
          <RowState a={a} />
        </td>
        <td className="t-num" title={`${fullTime(a.raised)} (${agoS(a.raised, now)})`}>
          {stampS(a.raised)}
        </td>
        <td className="t-num" title={cleared ? `Cleared ${fullTime(a.cleared!)}` : undefined}>
          {a.kind === "event" ? "" : heldFor(a, nowS)}
          {a.kind === "alarm" && !cleared && <span className="t-faint"> so far</span>}
        </td>
        <td className="t-num t-ran-alm__n">{a.count > 1 ? a.count : ""}</td>
      </tr>
      {open && (
        <tr className="t-alm-more" id={id}>
          <td colSpan={COLS}>
            <dl>
              <div>
                <dt>Kind</dt>
                <dd>{a.kind === "event" ? "Event: reported once, nothing to clear" : "Alarm: holds while its condition does, clears when it stops"}</dd>
              </div>
              <div>
                <dt>Severity</dt>
                <dd>{a.kind === "event" && a.severity === "info" ? "Info" : severityOf(a).label}</dd>
              </div>
              {title !== a.text && (
                <div>
                  <dt>As reported</dt>
                  <dd className="t-mono">{a.text}</dd>
                </div>
              )}
              <div>
                <dt>Probable cause</dt>
                <dd title={c ? `ITU-T X.733: ${c.type} alarm, from the alarm's text` : undefined}>{c ? `${c.cause} (${c.type.toLowerCase()} alarm)` : "Not given"}</dd>
              </div>
              <div>
                <dt>Managed object</dt>
                <dd className="t-mono">{object}</dd>
              </div>
              <div>
                <dt>{a.kind === "event" && a.count > 1 ? "Last seen" : "Raised"}</dt>
                <dd>{`${fullTime(a.raised)} (${agoS(a.raised, now)})`}</dd>
              </div>
              {a.kind === "alarm" && (
                <div>
                  <dt>{cleared ? "Cleared" : "Open for"}</dt>
                  <dd>{cleared ? `${fullTime(a.cleared!)}, after ${heldFor(a, nowS)}` : heldFor(a, nowS)}</dd>
                </div>
              )}
              <div>
                <dt>Times seen</dt>
                <dd>{a.count > 1 ? `${a.count}, back to back` : "1"}</dd>
              </div>
            </dl>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

/** rows a page */
const PAGE = 50;
type Sort = "worst" | "newest" | "oldest";

export function RanAlarms() {
  const q = useRanPoll<Alarms>("/api/alarms", 2000);
  const refresh = useRanRefresh();
  const now = useNow();
  const [pick, setPick] = useState<Pick>("");
  const [open, setOpen] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [sort, setSort] = useState<Sort>("worst");
  const [page, setPage] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const { admin, why } = useRanAdmin();
  const head = (
    <PageHead
      title="Alarms & events"
      sub={
        <>
          The RAN&apos;s <Term t="Alarm">alarms</Term> and one-off events. Select a row for its details.
        </>
      }
    />
  );
  const d = q.data;
  if (!d)
    return (
      <>
        {head}
        {q.isError ? (
          <RanProblem error={q.error} what="alarms" />
        ) : (
          <Card>
            <Empty icon="bell" title="Reading the alarms" />
          </Card>
        )}
      </>
    );
  const failing = q.isError;
  const nowS = now / 1000;
  // the history holds the active alarms too; one the history has dropped (past its 1000 rows) is added back
  const ids = new Set(d.history.map((a) => a.id));
  const all = [...d.history, ...d.active.filter((a) => !ids.has(a.id))];
  const active = all.filter(isActive);
  const n = (k: Exclude<Pick, "">) => all.filter(PICKS[k]).length;
  const words = text.trim().toLowerCase();
  const picked = pick ? all.filter(PICKS[pick]) : all;
  const found = words ? picked.filter((a) => `${titleOf(a)} ${a.text} ${a.source} ${commas(a.source)}`.toLowerCase().includes(words)) : picked;
  const rows = sort === "worst" ? order(found) : [...found].sort((a, b) => (sort === "newest" ? b.raised - a.raised : a.raised - b.raised));
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const at = Math.min(page, pages - 1);
  const shown = rows.slice(at * PAGE, at * PAGE + PAGE);
  const events = all.filter((a) => a.kind === "event");
  const alarms = all.filter((a) => a.kind === "alarm");
  const day = (t: number | null) => t != null && nowS - t < 86400;
  const worst = active.reduce<Alarm | null>((w, a) => (!w || (RANK[a.severity] ?? 9) < (RANK[w.severity] ?? 9) ? a : w), null);
  const oldest = active.reduce<Alarm | null>((o, a) => (!o || a.raised < o.raised ? a : o), null);
  const title = active.length ? `${plural(active.length, "active alarm")}, highest severity: ${severityOf(worst!).label}` : "No active alarms";
  const lines = [
    oldest ? `The oldest was raised ${agoS(oldest.raised, now)}, on ${commas(oldest.source)}.` : "",
    `Last 24 hours: ${plural(alarms.filter((a) => day(a.raised)).length, "alarm")} raised, ${alarms.filter((a) => day(a.cleared)).length} cleared, ${plural(events.filter((a) => day(a.raised)).length, "event")}.`,
  ];
  const source = failing ? "TOSSI RAN is not answering. These are its last answers." : undefined;
  const sev = (s: "critical" | "major" | "minor") => n(s);
  const tallies: Tally[] = [
    { k: "active", label: "Active alarms", n: active.length, tone: active.some(serious) ? "danger" : active.length ? "warn" : undefined, means: "Raised, not cleared" },
    { k: "critical", label: "Critical", n: sev("critical"), tone: sev("critical") ? "danger" : undefined, means: "A process exited or a link dropped" },
    { k: "major", label: "Major", n: sev("major"), tone: sev("major") ? "danger" : undefined, means: "BLER over 10 % or the kill switch" },
    { k: "minor", label: "Minor", n: sev("minor"), tone: sev("minor") ? "warn" : undefined, means: "CQI below 5 or SNR below 3 dB" },
    { k: "cleared", label: "Cleared", n: n("cleared"), means: "Alarms that have stopped" },
    { k: "events", label: "Events", n: n("events"), means: `${events.filter((a) => nowS - a.raised < 3600).length} in the last hour` },
  ];
  // per hour of the last 24: an alarm by when it was raised, an event by when it was last seen
  const perHour = (xs: Alarm[]) => buckets(xs.map((a) => a.raised * 1000), 24, 3600e3, now);
  const PICK_WORD: Record<Exclude<Pick, "">, string> = { active: "active alarms", critical: "active critical alarms", major: "active major alarms", minor: "active minor alarms", cleared: "cleared alarms", events: "events" };
  const clear = () =>
    ranApi("/api/alarms/history", { method: "DELETE" })
      .then(() => {
        setErr("");
        setToast("Alarm and event history cleared. Active alarms are kept.");
      })
      // an error stays until it is dismissed: a toast would be gone before it is read
      .catch((e: Error) => setErr(`Not cleared: ${e.message}`))
      .finally(refresh);
  return (
    <>
      {head}
      <Summary
        id="ran-alm-head"
        title={lastKnown(title, failing)}
        lines={lines}
        source={source}
        tallies={tallies}
        value={pick}
        onPick={(k) => {
          setOpen(null);
          setPage(0);
          setPick(k === pick ? "" : (k as Pick));
        }}
        label="Show these rows"
      >
        <ConBars title="Per hour, last 24 hours" a={perHour(alarms)} aName="alarms raised" b={perHour(events)} bName="events seen" />
      </Summary>
      <RanStale show={failing} at={q.dataUpdatedAt} error={q.error} />
      {err && (
        <div className="t-banner t-banner--down t-ran-err t-ran-gap" role="alert">
          <span>{err}</span>
          <button type="button" className="t-btn t-btn--sm t-btn--ghost" onClick={() => setErr("")}>
            Dismiss
          </button>
        </div>
      )}
      <section className="t-core-sec t-ran-alm" aria-labelledby="ran-alm-list">
        <div className="t-core-sec__head">
          <h2 id="ran-alm-list">{pick ? cap(PICK_WORD[pick]) : "Alarms and events"}</h2>
          {pick && <p>Select the count again to show every row.</p>}
          <div className="t-ran-alm__act">
            <button
              type="button"
              className="t-btn t-btn--sm"
              disabled={!rows.length}
              title="The rows shown, as a CSV file with times in UTC"
              onClick={() => download(`tossi-ran-alarms-${fileStamp()}.csv`, csvOf(rows), "text/csv")}
            >
              <Icon.download size={15} />
              Export CSV
            </button>
            <ConfirmAction
              label="Clear history"
              question="Clear the alarm and event history?"
              yes="Yes, clear it"
              detail={`Removes ${plural(d.history.length, "row")} for every operator, and the RAN backend keeps no other copy. Export them first if they are needed. Active alarms are kept.`}
              disabled={!d.history.length || !admin}
              title={why || undefined}
              onConfirm={clear}
            />
          </div>
        </div>
        <div className="t-alm-bar">
          <input
            className="t-input t-alm-bar__search"
            type="search"
            placeholder="Search alarms and events"
            aria-label="Search by problem or object"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setPage(0);
            }}
          />
          <label className="t-alm-bar__sort">
            Sort
            <select
              className="t-input"
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as Sort);
                setPage(0);
              }}
            >
              <option value="worst">Active first, by severity</option>
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
            </select>
          </label>
          <span className="t-alm-bar__n" aria-live="polite">
            {rows.length === all.length ? plural(rows.length, "row") : `${rows.length} of ${all.length} rows`}
          </span>
        </div>
        {!admin && why && <p className="t-ran-alm__note">{`${why} The rows can be viewed and exported here.`}</p>}
        {shown.length ? (
          <div className="t-alm-scroll">
            <table className="t-alm-table t-ran-alm__table">
              <thead>
                <tr>
                  <th scope="col">Severity</th>
                  <th scope="col">Alarm or event</th>
                  <th scope="col">Managed object</th>
                  <th scope="col">State</th>
                  <th scope="col">{`Raised (${zoneOf()})`}</th>
                  <th scope="col">Duration</th>
                  <th scope="col" className="t-ran-alm__n" title="Times seen back to back">
                    Count
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((a) => (
                  <Row key={a.id} a={a} now={now} open={open === a.id} toggle={() => setOpen((x) => (x === a.id ? null : a.id))} />
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={all.length ? "check" : "bell"} title={words ? "No matching rows" : pick ? `No ${PICK_WORD[pick]}` : failing ? "None when TOSSI RAN last answered" : "No alarms or events yet"}>
            {words ? "No row matches the search." : pick ? "Select the count again to show every row." : "Alarms and events appear here as the RAN backend raises them."}
          </Empty>
        )}
        <div className="t-ran-alm__foot">
          <p className="t-ran-alm__keep">
            The RAN backend keeps the newest 1000 rows until it restarts. Every source&apos;s alarms are on <Link href="/alarms?domain=RAN">Alarms</Link>.
          </p>
          {pages > 1 && (
            <nav className="t-ran-alm__pager" aria-label="Pages">
              <span className="t-num">{`${at * PAGE + 1} to ${Math.min(rows.length, at * PAGE + PAGE)} of ${rows.length}`}</span>
              <button type="button" className="t-btn t-btn--sm" disabled={at === 0} onClick={() => setPage(at - 1)}>
                Previous
              </button>
              <button type="button" className="t-btn t-btn--sm" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>
                Next
              </button>
            </nav>
          )}
        </div>
      </section>
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  );
}
