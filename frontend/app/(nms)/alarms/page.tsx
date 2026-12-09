// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Fragment, Suspense, useState, type MouseEvent } from "react";
import { Empty, PageHead, Term, ago, clock, dur, stamp, useNow, zoneOf } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { buckets } from "@/components/tossi/console/Console";
import { SevBadge } from "@/components/tossi/Severity";
import { pageName } from "@/components/tossi/Sidebar";
import { Facet } from "@/components/tossi/Facet";
import {
  SEVERITIES,
  SEVERITY_LABEL,
  SEVERITY_MEANS,
  useAlarms,
  type AlarmDomain,
  type AlarmReporter,
  type AlarmSeverity,
  type AlarmSource,
  type AlarmState,
  type NmsAlarm,
} from "@/utils/alarms";
import { useAgents } from "@/utils/agents/hooks";
import { known, asWords } from "@/utils/lookup";

// Alarms: every fault in the network, from every source, in one list. The page a NOC keeps open: what is wrong, how
// bad, where, since when, who is on it, and the page that acts on it. utils/alarms.ts says where each row comes from.
// TOSSI RAN's one-shot events (process and UE starts, error lines) stay on its Alarms & events.
// Redesign 2026-12-05 (tossi-nms-ui-research/ALARMS-DESIGN.md): the list above the fold; severity tallies that filter
// it; facets for what to show, domain, handling and source, each with its count; rows that open in place; and a shared
// 24-hour axis on every row, so a storm, a flapping alarm and a stale one read at a glance.

type View = "active" | "cleared" | "history";
type Sort = "severity" | "newest";
const DOMAINS: AlarmDomain[] = ["Core", "RAN", "SMO", "Servers"];
const REPORTERS: AlarmReporter[] = ["TOSSI RAN", "TOSSI Agents", "Deploy agent", "NMS"];
const DAY = 86400e3;
const RANK: Record<AlarmSeverity, number> = {
  critical: 0,
  major: 1,
  minor: 2,
  warning: 3,
};

// who is on an alarm, as a dot and a word; the slug is the address's ?handling= value
const STATE: Record<AlarmState, { text: string; slug: string; means: string }> = {
  active: {
    text: "Unassigned",
    slug: "unassigned",
    means: "Open, and no one is working on it yet",
  },
  fixing: {
    text: "Agents fixing",
    slug: "fixing",
    means: "TOSSI Agents are working on a fix",
  },
  "waits for you": {
    text: "Awaiting operator",
    slug: "awaiting",
    means: "TOSSI Agents need an operator to decide what to do",
  },
  "fix failed": {
    text: "Fix failed",
    slug: "failed",
    means: "The automatic fix did not work. An operator needs to look at it",
  },
  parked: {
    text: "Parked",
    slug: "parked",
    means: "Still open, but TOSSI Agents stopped working on it because it does not affect service",
  },
  "set aside": {
    text: "Marked as noise",
    slug: "aside",
    means: "Still open, but marked as noise and not counted as active",
  },
  cleared: {
    text: "Cleared",
    slug: "cleared",
    means: "The problem has stopped or been fixed",
  },
};
const STATES = Object.keys(STATE) as AlarmState[];
const OPEN_STATES = STATES.filter((s) => s !== "set aside" && s !== "cleared");
const SOURCE_STATE: Record<AlarmSource["state"], { text: string; tone: string }> = {
  ok: { text: "connected", tone: "ok" },
  lost: { text: "not responding", tone: "danger" },
  // no answer since the page opened, as the alarm bar says it (TOSSI Agents' 503, no link at all, reads not connected)
  none: { text: "no response yet", tone: "idle" },
  reading: { text: "connecting", tone: "idle" },
};
// what each source reports, under its state
const SOURCE_READS: Record<AlarmSource["name"], string> = {
  "TOSSI RAN": "Cell, UE, process and link alarms",
  "TOSSI Agents": "Incidents, and agents that stopped reporting",
  "Deploy agent": "Core functions that are down or not ready",
  NMS: "",
};
const isoUtc = (ms: number | null) => (ms == null ? "" : new Date(ms).toISOString());
/** no source has answered: still asking (a source reads), or none answers at all */
const noneHeard = (sources: AlarmSource[]) => (sources.some((s) => s.state === "reading") ? "Loading alarms" : "No alarm source is responding");
// the sources join an object's parts with a middle dot ("PCI 2 · RNTI 0x4604"): on the page they read as a list
const commas = (t: string) => t.replace(/ · /g, ", ");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// the rows as shown (no secrets in them), for a ticket or a shift report
function download(rows: NmsAlarm[]) {
  // a cell a spreadsheet would run as a formula (=, +, -, @) is kept as text
  const q = (v: string | number) => {
    const s = String(v);
    return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  const head = [
    "Severity",
    "Handling",
    "Problem",
    "Managed object",
    "Domain",
    "Reported by",
    "Raised (UTC, ISO 8601)",
    "Cleared (UTC, ISO 8601)",
    "Times raised",
  ];
  const body = rows.map((a) => [
    SEVERITY_LABEL[a.severity],
    known(STATE, a.state, (k) => ({ text: asWords(k), slug: k, means: "" })).text,
    a.problem,
    a.object,
    a.domain,
    a.reporter,
    isoUtc(a.raised),
    isoUtc(a.cleared),
    a.count,
  ]);
  const text = [head, ...body].map((r) => r.map(q).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `tossi-alarms-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// a RAN backend answering 401 is up and needs this browser's access token (RAN overview asks for it), as its alarm row
// and the alarm bar say, never "not answering"; TOSSI Agents answering 503 have no link from this NMS: not connected
function sourceState(s: AlarmSource, noLink: boolean) {
  if (s.state === "none" && s.name === "TOSSI Agents" && noLink) return { text: "not connected", tone: "idle" };
  if (s.token && (s.state === "none" || s.state === "lost"))
    return {
      text: s.state === "lost" ? "access token rejected" : "needs an access token",
      tone: known(SOURCE_STATE, s.state, (k) => ({ text: asWords(k), tone: "idle" })).tone,
    };
  return known(SOURCE_STATE, s.state, (k) => ({ text: asWords(k), tone: "idle" }));
}

/** The network's alarm state in a sentence, the sources behind it, and the severity tallies that filter the list. */
function Status({
  list,
  active,
  count,
  sources,
  noLink,
  now,
  tally,
  sev,
  onSev,
}: ReturnType<typeof useAlarms> & {
  noLink: boolean;
  now: number;
  tally: (s: "all" | AlarmSeverity) => number;
  sev: "all" | AlarmSeverity;
  onSev: (s: "all" | AlarmSeverity) => void;
}) {
  const heard = sources.some((s) => s.state === "ok" || s.state === "lost");
  const oldest = active.reduce<number | null>((o, a) => (a.raised != null && (o == null || a.raised < o) ? a.raised : o), null);
  const undated = active.filter((a) => a.raised == null).length;
  const raisedDay = list.filter((a) => a.raised != null && now - a.raised < DAY).length;
  const clearedDay = list.filter((a) => a.cleared != null && now - a.cleared < DAY).length;
  const worst = SEVERITIES.find((s) => count[s] > 0);
  const aside = list.filter((a) => a.state === "set aside").length;
  const head = !heard
    ? noneHeard(sources)
    : active.length
      ? `${plural(active.length, "active alarm")}${worst ? `, highest severity: ${SEVERITY_LABEL[worst]}` : ""}`
      : "No active alarms";
  const lines = [
    // an active alarm whose source does not say when it was raised has no age: said so, never "none"
    oldest != null
      ? `The oldest was raised ${dur((now - oldest) / 1000)} ago (${stamp(oldest)} ${zoneOf(oldest)}).${undated ? ` ${undated === 1 ? "1 other has" : `${undated} others have`} no raise time.` : ""}`
      : active.length
        ? "No raise time is available for the active alarms."
        : "",
    heard ? `Last 24 hours: ${raisedDay} raised, ${clearedDay} cleared.` : "",
    aside ? `${plural(aside, "open problem")} marked as noise by TOSSI Agents ${aside === 1 ? "is" : "are"} not counted. Select All to see ${aside === 1 ? "it" : "them"}.` : "",
  ].filter(Boolean);
  return (
    <section className={`t-alm-status is-${worst ?? (heard ? "clear" : "unknown")}`} aria-labelledby="alm-head">
      <div className="t-alm-status__top">
        <div className="t-alm-status__say">
          <h2 id="alm-head" role="status">
            {head}
          </h2>
          {lines.length > 0 && (
            <p>
              {lines.map((l) => (
                <span key={l}>{l}</span>
              ))}
            </p>
          )}
        </div>
        <ul className="t-alm-sources" aria-label="Alarm sources">
          {sources.map((s) => {
            const st = sourceState(s, noLink);
            return (
              <li key={s.name} className={`is-${st.tone}`}>
                <i aria-hidden />
                <span>
                  <b>{s.name}</b>: {st.text}
                  {s.at > 0 && s.state !== "none" ? `, updated ${clock(s.at)} ${zoneOf(s.at)}` : ""}
                </span>
                {SOURCE_READS[s.name] && <small>{SOURCE_READS[s.name]}</small>}
              </li>
            );
          })}
        </ul>
      </div>
      <div className="t-alm-tallies" role="group" aria-label="Severity">
        {(["all", ...SEVERITIES] as const).map((s) => {
          const n = tally(s);
          return (
            <button
              key={s}
              type="button"
              className={`t-alm-tally is-${s}${sev === s ? " is-on" : ""}${n ? "" : " is-zero"}`}
              aria-pressed={sev === s}
              onClick={() => onSev(s)}
              title={s === "all" ? "Show all severities" : `${SEVERITY_LABEL[s]}: ${SEVERITY_MEANS[s].toLowerCase()}`}
            >
              <span className="t-alm-tally__k">{s === "all" ? "All" : SEVERITY_LABEL[s]}</span>
              {/* with no source heard, a severity none of the NMS's own alarms has is not known: "—", never 0 */}
              <b>{heard || n ? n : "—"}</b>
              <span className="t-alm-tally__m">{s === "all" ? "In this view" : SEVERITY_MEANS[s]}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** the timeline column's head: raised per hour above the line (navy), cleared per hour below it (mint), last 24 h */
function TimelineHead({ list, now }: { list: NmsAlarm[]; now: number }) {
  const up = buckets(
    list.map((a) => a.raised),
    24,
    3600e3,
    now,
  );
  const down = buckets(
    list.map((a) => a.cleared),
    24,
    3600e3,
    now,
  );
  const max = Math.max(1, ...up, ...down);
  const raised = up.reduce((s, x) => s + x, 0);
  const cleared = down.reduce((s, x) => s + x, 0);
  const H = 16;
  const label = `Last 24 hours: ${raised} raised and ${cleared} cleared, at most ${max} in an hour`;
  return (
    <div className="t-alm-tlh" title={label}>
      <span className="t-alm-tlh__t">Last 24 h</span>
      <svg viewBox={`0 0 240 ${H * 2 + 1}`} preserveAspectRatio="none" role="img" aria-label={label}>
        {up.map((n, i) => n > 0 && <rect key={`u${i}`} className="is-up" x={i * 10 + 1.5} width={7} y={H - (n / max) * H} height={(n / max) * H} />)}
        {down.map((n, i) => n > 0 && <rect key={`d${i}`} className="is-down" x={i * 10 + 1.5} width={7} y={H + 1} height={(n / max) * H} />)}
        <line x1="0" x2="240" y1={H + 0.5} y2={H + 0.5} />
      </svg>
      <span className="t-alm-tlh__k">
        <span>
          <i className="is-up" />
          {raised} raised
        </span>
        <span>
          <i className="is-down" />
          {cleared} cleared
        </span>
      </span>
    </div>
  );
}

/** one alarm's span on the shared 24-hour axis: raised to cleared, or to now while it is open */
function Track({ a, now }: { a: NmsAlarm; now: number }) {
  const t0 = now - DAY;
  if (a.raised == null) return <span className="t-alm-track is-na">Time unknown</span>;
  const end = a.cleared ?? now;
  if (end < t0) return <span className="t-alm-track is-na">Older than 24 h</span>;
  const from = Math.max(a.raised, t0);
  const left = ((from - t0) / DAY) * 100;
  const width = Math.max(0, ((end - from) / DAY) * 100);
  const open = a.cleared == null && a.state !== "cleared";
  const title = `Raised ${stamp(a.raised)}${open ? ", still open" : a.cleared != null ? `, cleared ${stamp(a.cleared)}` : ", cleared"} (${zoneOf(a.raised)})`;
  return (
    <span className="t-alm-track" title={title}>
      <span
        className={`t-alm-track__span is-${a.severity}${open ? " is-open" : ""}${a.raised < t0 ? " is-early" : ""}`}
        style={{ left: `${left}%`, width: `${width}%` }}
      />
    </span>
  );
}

// The filters are in the address (?view=, ?sev=, ?domain=, ?handling=, ?by=, ?sort=, ?group=, in any case), so a
// link opens the list filtered, and a filter chosen here can be bookmarked or passed on. Old links (?view=history,
// ?sev=major, ?domain=RAN) still work.
const pick = <T extends string>(v: string | null, ok: readonly T[], dflt: T): T => ok.find((o) => o.toLowerCase() === v?.toLowerCase()) ?? dflt;

function AlarmsView() {
  const alarms = useAlarms();
  const { list, active, sources } = alarms;
  // the snapshot query useAlarms reads too: a 503 means the NMS has no link to TOSSI Agents
  const agentsQ = useAgents();
  const noLink = !agentsQ.data && agentsQ.error instanceof Error && /: 503$/.test(agentsQ.error.message);
  const now = useNow(5000);
  const router = useRouter();
  const params = useSearchParams();
  const view = pick(params.get("view"), ["active", "cleared", "history"] as const, "active");
  const sev = pick(params.get("sev"), ["all", ...SEVERITIES] as const, "all");
  const dom = pick(params.get("domain"), ["all", ...DOMAINS] as const, "all");
  const hSlug = pick(params.get("handling"), ["all", ...STATES.map((s) => STATE[s].slug)], "all");
  const by = pick(params.get("by"), ["all", ...REPORTERS], "all");
  // the view sets the order: what is open by severity, history by time
  const sortDefault: Sort = view === "active" ? "severity" : "newest";
  const sort = pick(params.get("sort"), ["severity", "newest"] as const, sortDefault);
  const group = params.get("group") === "object";
  const [text, setText] = useState("");
  const [open, setOpen] = useState("");
  const [folded, setFolded] = useState<string[]>([]);

  const go = (q: URLSearchParams) => {
    const s = q.toString();
    router.replace(s ? `/alarms?${s}` : "/alarms", { scroll: false });
  };
  const set = (key: string, v: string, dflt: string) => {
    const q = new URLSearchParams(params.toString());
    if (v === dflt) q.delete(key);
    else q.set(key, v);
    // a sort chosen for one view is not carried to the next
    if (key === "view") q.delete("sort");
    // a handling the new view does not have is dropped
    if (key === "view" && v === "cleared") q.delete("handling");
    go(q);
  };
  // every filter off, no search; the view, sort and grouping stay
  const clear = () => {
    setText("");
    const q = new URLSearchParams();
    for (const k of ["view", "sort", "group"]) {
      const v = params.get(k);
      if (v) q.set(k, v);
    }
    go(q);
  };

  const base = view === "active" ? active : view === "cleared" ? list.filter((a) => a.state === "cleared") : list;
  const words = text.trim().toLowerCase();
  type Key = "sev" | "dom" | "h" | "by" | "text";
  const match = (a: NmsAlarm, except?: Key) =>
    (except === "sev" || sev === "all" || a.severity === sev) &&
    (except === "dom" || dom === "all" || a.domain === dom) &&
    (except === "h" || hSlug === "all" || known(STATE, a.state, (k) => ({ text: asWords(k), slug: k, means: "" })).slug === hSlug) &&
    (except === "by" || by === "all" || a.reporter === by) &&
    (except === "text" ||
      !words ||
      `${a.problem} ${a.object} ${commas(a.object)} ${a.reporter} ${a.domain} ${known(STATE, a.state, (k) => ({ text: asWords(k), slug: k, means: "" })).text}`.toLowerCase().includes(words));
  const shown = base.filter((a) => match(a));
  const order = (xs: NmsAlarm[]) =>
    sort === "newest" ? [...xs].sort((a, b) => (b.raised ?? 0) - (a.raised ?? 0) || RANK[a.severity] - RANK[b.severity]) : xs; // useAlarms gives worst first, then newest
  const rows = order(shown);
  const countIn = (k: Key, f: (a: NmsAlarm) => boolean) => base.filter((a) => match(a, k) && f(a)).length;
  const tally = (s: "all" | AlarmSeverity) => countIn("sev", (a) => s === "all" || a.severity === s);
  const heard = sources.some((s) => s.state === "ok" || s.state === "lost");
  const filtered = sev !== "all" || dom !== "all" || hSlug !== "all" || by !== "all" || !!words;
  const zone = zoneOf();
  const handlingStates = view === "active" ? OPEN_STATES : view === "cleared" ? [] : STATES;

  // grouped: one head per managed object, the worst object first; a storm on one object folds into one line
  const groups = (() => {
    if (!group) return [{ key: "", rows }];
    const m = new Map<string, NmsAlarm[]>();
    for (const a of rows) m.set(a.object, [...(m.get(a.object) ?? []), a]);
    return Array.from(m, ([key, rs]) => ({ key, rows: rs })).sort(
      (x, y) => Math.min(...x.rows.map((a) => RANK[a.severity])) - Math.min(...y.rows.map((a) => RANK[a.severity])) || y.rows.length - x.rows.length,
    );
  })();
  const COLS = 6;
  // a click anywhere on a row opens it, except on a link or a button inside it (those do their own thing)
  const rowClick = (key: string) => (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest("a, button")) return;
    setOpen((x) => (x === key ? "" : key));
  };

  const row = (a: NmsAlarm) => {
    const isOpen = open === a.key;
    const id = `alm-${a.key}`;
    const st = known(STATE, a.state, (k) => ({ text: asWords(k), slug: k, means: "" }));
    const cleared = a.state === "cleared";
    const path = a.href.split("?")[0];
    return (
      <Fragment key={a.key}>
        <tr className={`t-alm-row${isOpen ? " is-open" : ""}${cleared ? " is-cleared" : ""}`} onClick={rowClick(a.key)}>
          <td>
            <SevBadge s={a.severity} />
          </td>
          <td className="t-alm-what">
            <button type="button" className="t-alm-what__btn" aria-expanded={isOpen} aria-controls={id} onClick={() => setOpen(isOpen ? "" : a.key)}>
              <Icon.chevronDown size={14} className="t-alm-what__chev" />
              <span>{commas(a.problem)}</span>
            </button>
            <span className="t-alm-what__sub">
              {!group && <span className="t-mono">{commas(a.object)}</span>}
              <span>
                {a.reporter}
                {a.count > 1 ? `, raised ${a.count} times` : ""}
              </span>
            </span>
          </td>
          <td>{a.domain}</td>
          <td className="t-alm-when">
            <span className="t-num" title={a.raised == null ? "Raise time unknown" : ago(new Date(a.raised).toISOString(), now)}>
              {a.raised == null ? "—" : stamp(a.raised)}
            </span>
            <span className="t-alm-when__state">
              {cleared ? (
                <span
                  className="t-alm-cleared"
                  title={a.cleared != null && a.raised != null ? `Cleared after ${dur((a.cleared - a.raised) / 1000)}` : undefined}
                >
                  {a.cleared == null ? "Cleared" : `Cleared ${stamp(a.cleared)}`}
                </span>
              ) : a.raised == null ? (
                <span className="t-faint">Open, start time unknown</span>
              ) : (
                `Open for ${dur((now - a.raised) / 1000)}`
              )}
            </span>
          </td>
          <td>
            <span className={`t-alm-h is-${st.slug}`} title={st.means}>
              <i aria-hidden />
              {st.text}
            </span>
          </td>
          <td className="t-alm-tl">
            <Track a={a} now={now} />
          </td>
        </tr>
        {isOpen && (
          <tr className="t-alm-more" id={id}>
            <td colSpan={COLS}>
              <dl>
                <div>
                  <dt>Handling</dt>
                  <dd>
                    {st.text}. {st.means}.
                  </dd>
                </div>
                <div>
                  <dt>Severity</dt>
                  <dd>
                    {SEVERITY_LABEL[a.severity]}. {SEVERITY_MEANS[a.severity]}.
                  </dd>
                </div>
                <div>
                  <dt>Managed object</dt>
                  <dd className="t-mono">{commas(a.object)}</dd>
                </div>
                <div>
                  <dt>Domain</dt>
                  <dd>{a.domain}</dd>
                </div>
                <div>
                  <dt>Reported by</dt>
                  <dd>{a.reporter}</dd>
                </div>
                <div>
                  <dt>Raised</dt>
                  <dd>
                    {a.raised == null
                      ? "Unknown"
                      : `${stamp(a.raised)} ${zoneOf(a.raised)} (${ago(new Date(a.raised).toISOString(), now)})`}
                  </dd>
                </div>
                <div>
                  <dt>{cleared ? "Cleared" : "Open for"}</dt>
                  <dd>
                    {cleared
                      ? a.cleared == null
                        ? "Unknown"
                        : `${stamp(a.cleared)} ${zoneOf(a.cleared)}${a.raised != null ? ` (open for ${dur((a.cleared - a.raised) / 1000)})` : ""}`
                      : a.raised == null
                        ? "Unknown"
                        : dur((now - a.raised) / 1000)}
                  </dd>
                </div>
                <div>
                  <dt>Times raised</dt>
                  <dd>{a.count}</dd>
                </div>
              </dl>
              <div className="t-alm-more__act">
                <Link href={a.href} className="t-btn t-btn--sm">
                  Go to {pageName(path) ?? "the source page"}
                </Link>
              </div>
            </td>
          </tr>
        )}
      </Fragment>
    );
  };

  return (
    <>
      <PageHead
        title="Alarms"
        sub={
          <>
            Current and past <Term t="Alarm">alarms</Term> from across the network. Click an alarm to see its details.
          </>
        }
        actions={
          <button
            type="button"
            className="t-btn"
            onClick={() => download(rows)}
            disabled={!rows.length}
            title="Download the alarms shown as a CSV file (times in UTC)"
          >
            <Icon.download size={15} />
            Export CSV
          </button>
        }
      />
      <Status {...alarms} noLink={noLink} now={now} tally={tally} sev={sev} onSev={(s) => set("sev", s, "all")} />
      <div className="t-alm">
        <nav className="t-alm-facets" aria-label="Filter the alarms">
          <Facet
            title="Show"
            value={view}
            onPick={(v) => set("view", v, "active")}
            options={[
              { value: "active", label: "Active", n: active.length },
              {
                value: "cleared",
                label: "Cleared",
                n: list.filter((a) => a.state === "cleared").length,
              },
              { value: "history", label: "All", n: list.length },
            ]}
          />
          <Facet
            title="Domain"
            value={dom}
            onPick={(v) => set("domain", v, "all")}
            options={[
              {
                value: "all",
                label: "All domains",
                n: countIn("dom", () => true),
              },
              ...DOMAINS.map((d) => ({
                value: d,
                label: d,
                n: countIn("dom", (a) => a.domain === d),
              })),
            ]}
          />
          {handlingStates.length > 0 && (
            <Facet
              title="Handling"
              value={hSlug}
              onPick={(v) => set("handling", v, "all")}
              options={[
                { value: "all", label: "All", n: countIn("h", () => true) },
                ...handlingStates.map((s) => ({
                  value: STATE[s].slug,
                  label: STATE[s].text,
                  n: countIn("h", (a) => a.state === s),
                })),
              ]}
            />
          )}
          <Facet
            title="Reported by"
            value={by}
            onPick={(v) => set("by", v, "all")}
            options={[
              {
                value: "all",
                label: "All sources",
                n: countIn("by", () => true),
              },
              ...REPORTERS.map((r) => ({
                value: r,
                label: r === "NMS" ? "NMS (source not responding)" : r,
                n: countIn("by", (a) => a.reporter === r),
              })),
            ]}
          />
          {filtered && (
            <button type="button" className="t-alm-facets__clear" onClick={clear}>
              Clear filters
            </button>
          )}
        </nav>
        <section className="t-alm-list" aria-label="Alarm list">
          <div className="t-alm-bar">
            <input
              className="t-input t-alm-bar__search"
              type="search"
              placeholder="Search alarms"
              aria-label="Search alarms by problem, object or source"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <label className="t-alm-bar__sort">
              Sort
              <select className="t-input" value={sort} onChange={(e) => set("sort", e.target.value, sortDefault)}>
                <option value="severity">Severity</option>
                <option value="newest">Newest first</option>
              </select>
            </label>
            <label className="t-alm-bar__group">
              <input type="checkbox" checked={group} onChange={(e) => set("group", e.target.checked ? "object" : "", "")} />
              Group by object
            </label>
            <span className="t-alm-bar__n" aria-live="polite">
              {rows.length === base.length ? plural(rows.length, "alarm") : `${rows.length} of ${base.length}`}
            </span>
          </div>
          {rows.length === 0 ? (
            <Empty
              icon={heard ? "check" : "info"}
              title={
                !heard
                  ? noneHeard(sources)
                  : base.length
                    ? "No matching alarms"
                    : view === "active"
                      ? "No active alarms"
                      : view === "cleared"
                        ? "No cleared alarms"
                        : "No alarms yet"
              }
              action={
                heard && base.length ? (
                  <button type="button" className="t-btn" onClick={clear}>
                    Clear filters
                  </button>
                ) : undefined
              }
            >
              {!heard ? (
                sources.some((s) => s.state === "reading") ? (
                  "Waiting for the alarm sources to respond."
                ) : (
                  <>
                    No alarm source is responding, so no alarms can be shown. Check <Link href="/ran/overview">RAN overview</Link>,{" "}
                    <Link href="/agents">Agents</Link> and <Link href="/deploy">Deploy</Link>.
                  </>
                )
              ) : base.length ? (
                "No alarms match the current filters."
              ) : view === "active" ? (
                "There are no active alarms."
              ) : view === "cleared" ? (
                "No alarms have cleared yet."
              ) : (
                "No alarms have been raised yet."
              )}
            </Empty>
          ) : (
            <div className="t-alm-scroll">
              <table className="t-alm-table">
                <thead>
                  <tr>
                    <th scope="col">Severity</th>
                    <th scope="col">Alarm</th>
                    <th scope="col">Domain</th>
                    <th scope="col">Raised ({zone})</th>
                    <th scope="col">Handling</th>
                    <th scope="col" className="t-alm-tl">
                      <TimelineHead list={list} now={now} />
                    </th>
                  </tr>
                </thead>
                {groups.map((g) => {
                  const isFolded = folded.includes(g.key);
                  const worst = g.rows.reduce((w, a) => (RANK[a.severity] < RANK[w] ? a.severity : w), g.rows[0].severity);
                  return (
                    <tbody key={g.key || "all"}>
                      {group && (
                        <tr className="t-alm-group">
                          <td colSpan={COLS}>
                            <button
                              type="button"
                              aria-expanded={!isFolded}
                              onClick={() => setFolded((f) => (isFolded ? f.filter((k) => k !== g.key) : [...f, g.key]))}
                            >
                              <Icon.chevronDown size={14} className="t-alm-group__chev" />
                              <span className="t-mono">{commas(g.key)}</span>
                              <span className="t-alm-group__n">
                                {plural(g.rows.length, "alarm")} in {Array.from(new Set(g.rows.map((a) => a.domain))).join(" and ")}, highest severity:{" "}
                                {SEVERITY_LABEL[worst]}
                              </span>
                            </button>
                          </td>
                        </tr>
                      )}
                      {!isFolded && g.rows.map(row)}
                    </tbody>
                  );
                })}
              </table>
            </div>
          )}
          <p className="t-alm-note">
            <Icon.info size={14} />
            <span>
              Alarms clear on their own when the problem stops. For one-off events, see <Link href="/ran/alarms">Alarms &amp; events</Link>.
            </span>
          </p>
        </section>
      </div>
    </>
  );
}

// the filters are read with useSearchParams, which needs a Suspense boundary
export default function AlarmsPage() {
  return (
    <Suspense fallback={null}>
      <AlarmsView />
    </Suspense>
  );
}
