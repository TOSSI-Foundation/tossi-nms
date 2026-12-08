// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Suspense, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ALL_SITES, onSite, useAgents, useSite } from "@/utils/agents/hooks";
import { serviceWord, titleOfRoot } from "@/utils/agents/live";
import type { Incident } from "@/utils/agents/types";
import { AgentsOffline, Card, CardHead, Drawer, Empty, Kv, PageHead, Pill, Seg, Stepper, Term, ago, dur, stamp, stampZ, useNow, zoneOf, type StepState } from "@/components/tossi/ui";
import { Ago, AgentChip, AgentsReading, IncidentPill, SeverityTag, actionWords, lastKnownTitle, spanText } from "@/components/tossi/agentsUi";
import { MlStale } from "@/components/tossi/ml/MlUi";
import { ConBars, ConShare, buckets, type ConPart } from "@/components/tossi/console/Console";
import { Summary, type Tally } from "@/components/tossi/Summary";
import { Icon } from "@/components/tossi/Icon";

type Filter = "open" | "fixed" | "all" | "noise";

const SUB = "Problems detected by the agents, and the actions taken.";

// The steps an incident went through, as the agents recorded them. A fix counts only when it changed something, so an
// incident that cleared without one ends "Cleared, no fix", never with a fix and a verification that did not happen.
function steps(i: Incident): { label: string; state: StepState }[] {
  const p = i.progress ?? {};
  if (i.status === "fixed" && i.cleared)
    return [{ label: "Detected", state: "done" }, ...(p.diagnosed ? [{ label: "Diagnosed", state: "done" as StepState }] : []), { label: "Cleared, no fix", state: "done" }];
  const done = [true, !!p.diagnosed, !!p.fixed, !!p.verified, !!p.learned];
  const next = done.findIndex((d) => !d);
  return ["Detected", "Diagnosed", "Fix applied", "Verified", "Learned"].map((label, k) => ({
    label,
    state: done[k] ? "done" : i.status !== "fixed" && k === next ? (i.status === "failed" ? "failed" : "current") : "todo",
  }));
}

// how long it took, in the words its end allows: fixed, cleared without a fix, or still open
function howLong(i: Incident, now = Date.now()): [string, string] {
  const from = Date.parse(i.detectedAt);
  if (!i.resolvedAt) return ["Open for", dur((now - from) / 1000)];
  const s = (Date.parse(i.resolvedAt) - from) / 1000;
  return [i.status !== "fixed" ? "Closed after" : i.cleared ? "Cleared after" : "Time to fix", dur(s)];
}

// The same problem came back: the agents reopen one incident each time it returns within a day of the last close.
// From five times on, whatever closes it is not removing its cause, and the tag says so.
const RECURRING = 5;
function Occurrences({ i }: { i: Incident }) {
  const n = i.occurrences ?? 1;
  const over = i.firstAt ? Date.parse(i.detectedAt) - Date.parse(i.firstAt) : NaN;
  const text = over > 0 ? `${n} times in ${spanText(over)}` : `${n} times`;
  const chronic = n >= RECURRING;
  return (
    <span
      className={`t-tag${chronic ? " t-inc-recur" : ""}`}
      title={`The same problem happened ${n} times${i.firstAt ? `, first on ${stampZ(i.firstAt)}` : ""}. Each time it came back within a day, the agents reopened this incident.${chronic ? " It keeps coming back: whatever closes it does not remove its cause." : ""}`}
    >
      {chronic ? `Recurring: ${text}` : text}
    </span>
  );
}

const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
// the agents' latest word on the service, as a sentence
function impactText(i: Incident): string {
  if (i.affects === true)
    return i.services?.length
      ? `It breaks ${and(i.services.map(serviceWord))}.`
      : i.userService
        ? "It is a user's own service that fails: a UE, its session, its data path or the gNB's N2 link."
        : "It affects the service.";
  if (i.affects === false) return "It does not affect the service: no service fails because of it, and no UE-level check fails.";
  return "The agents have not assessed its effect on the service.";
}

function Progress({ i }: { i: Incident }) {
  const st = steps(i);
  return (
    <div className="t-incprog" title={st.map((s) => `${s.label}: ${s.state === "done" ? "done" : s.state === "current" ? "now" : s.state === "failed" ? "failed" : "not yet"}`).join(", ")}>
      {st.map((s) => (
        <span key={s.label} className={`t-incprog__seg is-${s.state}`} />
      ))}
    </div>
  );
}

const DAY = 86400e3;
const fixMs = (i: Incident) => (i.resolvedAt ? Date.parse(i.resolvedAt) - Date.parse(i.detectedAt) : null);
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
// a duration as one large number and its unit
function span(ms: number | null): { value: number | null; unit?: string; decimals?: number } {
  if (ms === null) return { value: null };
  const s = ms / 1000;
  if (s < 120) return { value: Math.round(s), unit: "s" };
  if (s < 7200) return { value: Math.round(s / 60), unit: "min" };
  return { value: Math.round(s / 360) / 10, unit: "h", decimals: 1 };
}

// the incidents at a glance: what is open and how bad, what was resolved in the last 24 hours (fixed, or cleared
// without a fix), how fast, and how
function IncidentsConsole({
  here,
  noise,
  others,
  site,
  live,
  quiet,
  filter,
  onFilter,
}: {
  filter: Filter;
  onFilter: (f: Filter) => void;
  here: Incident[];
  noise: Incident[];
  others: Incident[];
  site?: string;
  live: boolean;
  /** every agent that reports on this site is silent: when the last of them reported ("" if none ever did) */
  quiet?: string;
}) {
  const now = Date.now();
  // with no agent reporting, nothing finds a new problem: what is open is what they last saw, not the network now
  const fresh = live && quiet === undefined;
  // with a server picked in the top bar, what is open on the other servers, which the sidebar and the Overview count
  const othersNeed = others.filter((i) => i.status === "needs-you" || i.status === "failed").length;
  const scope =
    site && others.length
      ? `Showing ${site} only, as selected in the top bar: ${others.length} more open on other servers${othersNeed ? `, ${othersNeed} awaiting operator` : ""}. `
      : "";
  const open = here.filter((i) => i.status !== "fixed");
  const resolved = here.filter((i) => i.status === "fixed");
  // resolved by a fix that changed something: a problem that went away by itself was not fixed by anyone
  const mended = resolved.filter((i) => !i.cleared);
  const crit = open.filter((i) => i.severity === "critical").length;
  // waiting for an operator: handed over by the agents, or not fixed (their fix did not work), as the Overview's Needs you
  // and Alarms count them
  const needs = here.filter((i) => i.status === "needs-you" || i.status === "failed").length;
  const resolvedDay = resolved.filter((i) => !!i.resolvedAt && now - Date.parse(i.resolvedAt) < DAY);
  const resolved24 = resolvedDay.length;
  // over the same 24 hours as the count beside it, as the Overview takes it
  const times = resolvedDay.map(fixMs).filter((x): x is number => x !== null && x >= 0);
  const fixTime = span(median(times));
  // only a fix the agents recorded as theirs; one with no "fixed by" may have been an operator's
  const byAgents = mended.filter((i) => i.fixedBy === "Learned fix" || i.fixedBy === "Diagnosis").length;
  const recurring = open.filter((i) => (i.occurrences ?? 1) >= RECURRING).length;
  const latest = here
    .map((i) => i.detectedAt)
    .sort()
    .slice(-1)[0];
  const title = lastKnownTitle(
    here.length === 0
      ? site
        ? `No incidents on ${site}`
        : "No incidents on record"
      : open.length === 0
        ? `Nothing open${resolved24 ? `, ${resolved24} resolved in the last 24 hours` : ""}`
        : `${open.length} open ${open.length === 1 ? "incident" : "incidents"}${crit ? `, ${crit} critical` : ""}${needs ? `, ${needs} awaiting operator` : ""}`,
    fresh,
  );
  const tallies: Tally[] = [
    { k: "open", label: "Open", n: open.length, tone: crit ? "danger" : open.length ? "warn" : undefined, means: crit ? `${crit} critical` : open.length ? "None critical" : "Nothing open" },
    { k: "needs", label: "Awaiting operator", n: needs, tone: needs ? "warn" : undefined, means: "Handed over, or not fixed", title: "Open incidents the agents handed to an operator, or could not fix (their fix did not work)" },
    { k: "fixing", label: "Agents fixing now", n: here.filter((i) => i.status === "fixing" && !i.parked).length, means: "Being worked on" },
    { k: "fixed", label: "Resolved in 24 h", n: resolved24, means: "Fixed or cleared", title: "Fixed, or cleared without a fix, in the last 24 hours" },
    {
      k: "ttf",
      label: "Median time to resolve",
      n: fixTime.value,
      fig: fixTime.value == null ? undefined : String(fixTime.value),
      unit: fixTime.unit,
      means: times.length ? "Last 24 hours" : "None resolved in 24 h",
      title: times.length ? `From detected to fixed or cleared, over the ${times.length} ${times.length === 1 ? "incident" : "incidents"} resolved in the last 24 hours` : "No incident resolved in the last 24 hours",
    },
    { k: "alone", label: "Fixed by the agents", n: byAgents, unit: `of ${resolved.length}`, means: recurring ? `${recurring} open keep coming back` : "Of those resolved", title: "Resolved incidents the agents fixed" },
  ];
  // severity of what is open; of everything once nothing is
  const sev = open.length ? open : here;
  const by = (f: Incident["fixedBy"]) => mended.filter((i) => i.fixedBy === f).length;
  const how: ConPart[] = [
    { key: "learned", label: "by a learned fix", value: by("Learned fix"), tone: "teal" },
    { key: "diag", label: "by the agents' diagnosis", value: by("Diagnosis"), tone: "info" },
    { key: "op", label: "by an operator", value: by("Operator"), tone: "attn" },
    {
      key: "cleared",
      label: "cleared without a fix",
      value: resolved.length - mended.length,
      tone: "ok",
      title: "Went away by itself, or fixed outside TOSSI Agents.",
    },
    { key: "other", label: "fixed, how not recorded", value: by(undefined), tone: "idle" },
    { key: "failed", label: "failed", value: here.filter((i) => i.status === "failed").length, tone: "danger" },
  ];
  const noiseOpen = noise.filter((i) => i.status !== "fixed").length;
  return (
    <Summary
      id="inc-head"
      title={title}
      lines={[
        `${scope}${quiet !== undefined && live ? `No agent${site ? ` on ${site}` : ""} is reporting: no new problem is found until one is back (see Agents). ` : ""}${
          latest && quiet === undefined && live ? `Last detected ${ago(latest)}. ` : ""
        }Severity: critical, major or minor (X.733).${noise.length ? ` ${noise.length} set aside as noise${noiseOpen ? ` (${noiseOpen} open)` : ""}.` : ""}`,
      ]}
      source={!live ? "TOSSI Agents are not answering. These are their last answers." : undefined}
      tallies={tallies}
      value={filter === "open" ? "open" : filter === "fixed" ? "fixed" : ""}
      onPick={(k) => onFilter(k === "open" ? (filter === "open" ? "all" : "open") : k === "fixed" ? (filter === "fixed" ? "all" : "fixed") : filter)}
      label="Show these incidents"
    >
      <div className="t-sum-trio">
        <ConBars title="Opened and resolved, last 24 hours" a={buckets(here.map((i) => i.detectedAt))} aName="opened" b={buckets(resolved.map((i) => i.resolvedAt))} bName="resolved" />
        <ConShare
          title={open.length ? "Open, by severity" : "All, by severity"}
          unit="incidents"
          parts={[
            { key: "critical", label: "critical", value: sev.filter((i) => i.severity === "critical").length, tone: "danger" },
            { key: "major", label: "major", value: sev.filter((i) => i.severity === "major").length, tone: "warn" },
            { key: "minor", label: "minor", value: sev.filter((i) => i.severity === "minor").length, tone: "idle" },
          ]}
        />
        <ConShare title="How incidents ended" unit="incidents" parts={how.filter((p) => p.value > 0 || (p.key !== "other" && p.key !== "op"))} />
      </div>
    </Summary>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="t-tl__row">
      <span className="t-tl__key">{k}</span>
      <span style={{ overflowWrap: "anywhere" }}>{children}</span>
    </div>
  );
}

function IncidentsInner() {
  const q = useAgents();
  const { data } = q;
  const { site } = useSite();
  const params = useSearchParams();
  const router = useRouter();
  const [picked, setFilter] = useState<Filter | null>(null);
  const [who, setWho] = useState<string>("all");
  // "… ago" and "Open for" stay true while the data does not change (an unchanged poll does not re-render)
  const now = useNow(5000);

  const head = <PageHead title="Incidents" sub={SUB} />;
  if (!data)
    return (
      <>
        {head}
        {q.isPending ? <AgentsReading bar="rose" /> : <AgentsOffline what="incidents" bar="rose" />}
      </>
    );

  const id = params.get("id");
  const open = data.incidents.find((i) => i.id === id) ?? data.noise?.find((i) => i.id === id) ?? null;
  const here = data.incidents.filter((i) => onSite(i.target, site));
  const noise = (data.noise ?? []).filter((i) => onSite(i.target, site));
  const filter: Filter = picked ?? (here.some((i) => i.status !== "fixed") ? "open" : "all");
  // what the agents set aside as noise is a list of its own, never mixed into the incidents or their counts
  const pool = filter === "noise" ? noise : here;
  const byStatus = filter === "noise" ? noise : here.filter((i) => (filter === "all" ? true : filter === "open" ? i.status !== "fixed" : i.status === "fixed"));
  const shown = byStatus.filter((i) => who === "all" || i.agent === who);
  const agents = Array.from(new Map(pool.map((i) => [i.agent, i.domain ?? "master"] as const)).entries());
  const views: { value: Filter; label: string }[] = [
    { value: "open", label: "Open" },
    { value: "fixed", label: "Resolved" },
    { value: "all", label: "All" },
    ...(noise.length || filter === "noise" ? [{ value: "noise" as const, label: "Set aside as noise" }] : []),
  ];
  const noiseOpen = noise.filter((i) => i.status !== "fixed");
  // what this incident is linked to: the problems it follows from and causes (by their checks), and the journal's
  // actions on its check
  const byRoot = (r: string) => data.incidents.find((x) => x.root === r);
  const acts = open?.root ? data.journal.filter((j) => j.fault === open.root) : [];
  const server = open?.target.split(" / ")[0];
  // the agents that report on this site (the master agent sends no report of its own): once every one is silent,
  // nothing finds a new problem
  const watchers = data.agents.filter((a) => a.domain !== "master" && onSite(a.target, site));
  const quiet =
    watchers.length > 0 && watchers.every((a) => a.state === "unreachable")
      ? (watchers
          .map((a) => a.lastSeen)
          .filter((x): x is string => !!x)
          .sort()
          .slice(-1)[0] ?? "")
      : undefined;

  return (
    <>
      {head}
      <IncidentsConsole
        here={here}
        noise={noise}
        others={site === ALL_SITES ? [] : data.incidents.filter((i) => !onSite(i.target, site) && i.status !== "fixed")}
        site={site === ALL_SITES ? undefined : site}
        live={q.status === "success"}
        quiet={quiet}
        filter={filter}
        onFilter={setFilter}
      />
      <MlStale q={q} what="incidents" />
      {id && !open && (
        <div className="t-banner t-banner--warn" role="status" style={{ marginBottom: 16 }}>
          <Icon.info size={17} />
          <span>
            Incident <span className="t-mono">{id}</span> is not among the problems TOSSI Agents report now. <Link href="/agents/incidents">Clear</Link>
          </span>
        </div>
      )}
      <section className="t-core-sec t-inc-sec" aria-labelledby="inc-list-h">
        <div className="t-core-sec__head">
          <h2 id="inc-list-h">{filter === "noise" ? "Set aside as noise" : filter === "open" ? "Open incidents" : filter === "fixed" ? "Resolved incidents" : "All incidents"}</h2>
          <p>{`${shown.length} ${shown.length === 1 ? "incident" : "incidents"}, by severity, then the newest. Select one for its timeline and facts.`}</p>
          <span className="t-inc-sec__seg">
            <Seg<Filter>
              label="Show"
              options={views}
              value={filter}
              onChange={setFilter}
              counts={{ open: here.filter((i) => i.status !== "fixed").length, fixed: here.filter((i) => i.status === "fixed").length, all: here.length, noise: noise.length }}
            />
          </span>
        </div>
        {agents.length > 1 && (
          <div className="t-inc-bar" role="group" aria-label="Agents">
            <span className="t-inc-bar__k">Agent</span>
            <button type="button" className={`t-inc-chip${who === "all" ? " is-on" : ""}`} aria-pressed={who === "all"} onClick={() => setWho("all")}>
              Every agent <b>{byStatus.length}</b>
            </button>
            {agents.map(([name]) => (
              <button key={name} type="button" className={`t-inc-chip${who === name ? " is-on" : ""}`} aria-pressed={who === name} onClick={() => setWho(who === name ? "all" : name)}>
                {name} <b>{byStatus.filter((i) => i.agent === name).length}</b>
              </button>
            ))}
          </div>
        )}
        {filter === "noise" && (
          <p className="t-inc-note">
            TOSSI Agents set these aside as <Term t="Noise">noise</Term>, so no count on this page, the Overview or Alarms includes them.
            {noiseOpen.length > 0 &&
              ` ${noiseOpen.length} ${noiseOpen.length === 1 ? "is" : "are"} still open${
                noiseOpen.some((i) => i.status === "needs-you") ? `, ${noiseOpen.filter((i) => i.status === "needs-you").length} awaiting operator` : ""
              }.`}
          </p>
        )}
        {shown.length === 0 ? (
          <Empty icon="shield" title={filter === "open" && here.length > 0 ? "Nothing open" : "Nothing here"}>
            {filter === "open" && here.length > 0
              ? `Every incident on record${site === ALL_SITES ? "" : ` for ${site}`} is resolved. Resolved shows how each one ended.`
              : filter === "noise"
                ? "TOSSI Agents set nothing aside as noise."
                : "No incidents match this filter."}
          </Empty>
        ) : (
          <div className="t-alm-scroll">
            <table className="t-alm-table t-inc-table">
              <thead>
                <tr>
                  <th scope="col">Severity</th>
                  <th scope="col">Incident</th>
                  <th scope="col">Agent</th>
                  <th scope="col">State</th>
                  <th scope="col">Detected</th>
                  <th scope="col">Took</th>
                </tr>
              </thead>
              <tbody>
                {[...shown]
                  .sort((a, b) => ["critical", "major", "minor"].indexOf(a.severity) - ["critical", "major", "minor"].indexOf(b.severity) || b.detectedAt.localeCompare(a.detectedAt))
                  .map((i) => {
                    const [took, long] = howLong(i, now);
                    return (
                      <tr key={i.id} className={`t-alm-row${i.status === "fixed" ? " is-cleared" : ""}`} onClick={() => router.push(`/agents/incidents?id=${i.id}`)}>
                        <td>
                          <SeverityTag severity={i.severity} why={i.severityWhy} />
                        </td>
                        <td className="t-inc-table__what">
                          <button type="button" className="t-inc-table__title" onClick={(e) => (e.stopPropagation(), router.push(`/agents/incidents?id=${i.id}`))}>
                            {i.title}
                          </button>
                          <span className="t-inc-table__sub">
                            <span className="t-mono">{i.target}</span>
                            {(i.occurrences ?? 1) > 1 && <Occurrences i={i} />}
                            <Progress i={i} />
                          </span>
                        </td>
                        <td className="t-inc-table__agent">{i.agent}</td>
                        <td>
                          <IncidentPill status={i.status} cleared={i.cleared} parked={i.parked} />
                        </td>
                        <td className="t-num">
                          <Ago at={i.detectedAt} now={now} />
                        </td>
                        <td className="t-num" title={took}>
                          {i.status === "fixed" ? long : `Open for ${long}`}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Drawer
        wide
        tone={open?.domain ?? "master"}
        open={!!open}
        onClose={() => router.push("/agents/incidents")}
        title={open && <span style={{ overflowWrap: "anywhere", ...(open.title.length > 90 ? { fontSize: 17.5, display: "block", lineHeight: 1.35 } : {}) }}>{open.title}</span>}
        head={
          open && (
            <div className="t-row" style={{ flexWrap: "wrap", gap: 8 }}>
              <AgentChip name={open.agent} domain={open.domain ?? "master"} showDomain />
              <IncidentPill status={open.status} cleared={open.cleared} parked={open.parked} />
              <SeverityTag severity={open.severity} why={open.severityWhy} />
              {(open.occurrences ?? 1) > 1 && <Occurrences i={open} />}
              <span className="t-faint t-mono" style={{ fontSize: 13 }} title="Reference for logs and support">
                ref {open.id}
              </span>
            </div>
          )
        }
      >
        {open && q.status !== "success" && (
          <div className="t-banner t-banner--warn" role="status">
            <Icon.alert size={17} />
            <span>
              TOSSI Agents are not answering this NMS{q.dataUpdatedAt ? ` (last answer ${ago(new Date(q.dataUpdatedAt).toISOString(), now)})` : ""}: this incident is as they
              last reported it. Its state and how long it has been open may have changed since.
            </span>
          </div>
        )}
        {open?.noise && (
          <div className="t-banner">
            <Icon.info size={17} />
            <span>
              TOSSI Agents set this one aside as <Term t="Noise">noise</Term>: no incident count on this page, the Overview or Alarms includes it.
            </span>
          </div>
        )}
        {open && (open.status === "needs-you" || open.status === "failed") && (
          <div className="t-banner t-banner--warn">
            <Icon.bell size={17} />
            <span>
              <b style={{ fontWeight: 600 }}>Reason for escalation:</b>{" "}
              {open.status === "failed"
                ? `${(open.attempts ?? 0) > 1 ? `none of the agents' ${open.attempts} fixes worked` : "the agents' fix did not work"}, so it needs an operator.`
                : open.needs
                  ? `${open.needs.replace(/[.\s]+$/, "")}.`
                  : "the agents cannot fix it on their own."}{" "}
              {data?.approvals?.some((r) => !r.decision && r.agent === open.agent) ? (
                <>
                  Its agent asks an admin to approve a change: <Link href="/agents/changes#approvals">approve or decline it on Changes</Link>.
                </>
              ) : (
                "There is nothing to approve: an operator fixes it by hand."
              )}{" "}
              See the timeline. The incident closes once its check passes.
            </span>
          </div>
        )}
        {open && open.parked && (
          <div className="t-banner">
            <Icon.info size={17} />
            <span>Parked: no service impact. The agents resume handling it if that changes.</span>
          </div>
        )}
        {open?.fixNote && (
          <div className="t-banner">
            <Icon.info size={17} />
            <span>{open.fixNote}</span>
          </div>
        )}
        {open && (
          <div className="t-mainside">
            <div className="t-stack">
              <Card bar="sea">
                <CardHead title="Progress" />
                <div style={{ padding: "18px 10px 14px" }}>
                  <Stepper steps={steps(open)} />
                </div>
              </Card>
              <Card bar="rose">
                <CardHead title="What went wrong" />
                <div className="t-card__body" style={{ display: "grid", gap: 10, fontSize: 15.5, lineHeight: 1.6, overflowWrap: "anywhere" }}>
                  <div>{open.summary || open.title}</div>
                  <div>
                    <b style={{ fontWeight: 600 }}>Effect on the service: </b>
                    {impactText(open)}
                  </div>
                  {open.severityWhy && <div className="t-muted">{open.severityWhy}</div>}
                  {open.evidence && <div className="t-faint">Measured from: {open.evidence}</div>}
                </div>
              </Card>
              <Card bar="navy">
                <CardHead title="Timeline" meta={`The oldest first, times in ${zoneOf()}`} />
                <div className="t-card__body">
                  <div className="t-timeline">
                    {open.timeline.map((t, k) => (
                      <div key={k} className="t-tl">
                        <span className={`t-tl__dot t-tl__dot--${t.tone}`} />
                        <div className="t-tl__head">
                          <span className="t-tag">{t.noop ? "Fix tried" : t.stage}</span>
                          {t.title !== t.stage && <span className="t-tl__title">{t.title}</span>}
                          <span className="t-tl__time" title={ago(t.at, now)}>
                            {stamp(t.at)}
                          </span>
                        </div>
                        {t.command ? (
                          <div className="t-tl__body">
                            {t.why && <Row k="Why">{t.why}</Row>}
                            <Row k="Action">
                              <span className="t-mono">{t.command}</span>
                              {t.how && <span className="t-faint">{t.how === "LLM" ? ", chosen by the AI model" : `, ${t.how}`}</span>}
                            </Row>
                            {t.result && (
                              <Row k="Result">
                                <span style={{ color: t.ok === false ? "var(--danger-fg)" : "var(--ink)", fontWeight: 600 }}>{t.noop ? `Nothing to change: ${t.result}` : t.result}</span>
                              </Row>
                            )}
                          </div>
                        ) : (
                          (t.why || !!t.refs?.length) && (
                            <div className="t-tl__body">
                              {t.why && <div className="t-tl__text">{t.why}</div>}
                              {t.refs?.map((r) => (
                                <Row key={r.id} k={r.id}>
                                  {r.quote || r.title}
                                  {r.trust && <span className="t-faint">{`, ${r.trust}`}</span>}
                                </Row>
                              ))}
                            </div>
                          )
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </Card>
            </div>
            <div className="t-stack">
              <Card bar="steel">
                <CardHead title="Facts" />
                <div className="t-card__body">
                  <Kv
                    rows={[
                      [
                        "Where",
                        server && server !== "—" ? (
                          <Link key="w" href={`/system/servers?id=${encodeURIComponent(server)}`} className="t-mono">
                            {open.target}
                          </Link>
                        ) : (
                          <span key="w" className="t-mono">
                            {open.target}
                          </span>
                        ),
                      ],
                      [
                        "Agent",
                        <Link key="a" href="/agents" className="t-linkplain">
                          <AgentChip name={open.agent} domain={open.domain ?? "master"} />
                        </Link>,
                      ],
                      ["Detected", `${stampZ(open.detectedAt)} (${ago(open.detectedAt, now)})`],
                      howLong(open, now),
                      ...(open.resolvedAt ? ([["Closed", stampZ(open.resolvedAt)]] as [string, string][]) : []),
                      ["Fixed by", open.cleared ? "No fix: it cleared" : open.status === "fixed" ? open.fixedBy === "Diagnosis" ? "The agents' own diagnosis" : open.fixedBy ?? "Not recorded" : "—"],
                      ...(open.diagnosedHow ? ([["Cause found", open.diagnosedHow === "LLM investigation" ? "By the AI model's investigation" : open.diagnosedHow]] as [string, string][]) : []),
                      ...(open.attempts ? ([["Fixes tried", String(open.attempts)]] as [string, string][]) : []),
                      [
                        "Happened",
                        (open.occurrences ?? 1) > 1 ? `${open.occurrences} times${open.firstAt ? `, first on ${stampZ(open.firstAt)}` : ""}` : "Once",
                      ],
                      ...(open.root ? ([["Check", <span key="c" className="t-mono">{open.root}</span>]] as [string, ReactNode][]) : []),
                    ]}
                  />
                </div>
              </Card>
              <Card bar="teal">
                <CardHead title="Related" actions={<Link className="t-btn t-btn--sm" href="/alarms">All alarms</Link>} />
                <div className="t-card__body" style={{ display: "grid", gap: 12, fontSize: 15.5 }}>
                  {!!open.consequenceOf?.length && (
                    <div>
                      <div className="t-section-title">Follows from</div>
                      {open.consequenceOf.map((r) => {
                        const x = byRoot(r);
                        return x ? (
                          <Link key={r} href={`/agents/incidents?id=${x.id}`} className="t-inc-rel">
                            {x.title} <IncidentPill status={x.status} cleared={x.cleared} parked={x.parked} />
                          </Link>
                        ) : (
                          <div key={r}>{titleOfRoot(r) ?? r}</div>
                        );
                      })}
                      <div className="t-faint">
                        {open.status !== "fixed" && open.consequenceOf.every((r) => byRoot(r)?.status === "fixed")
                          ? `${open.consequenceOf.length === 1 ? "That problem is" : "Those problems are"} closed, yet this one is still open.`
                          : "The agents fix the cause; this one clears with it."}
                      </div>
                    </div>
                  )}
                  {!!open.symptoms?.length && (
                    <div>
                      <div className="t-section-title">Also caused</div>
                      {open.symptoms.map((r) => {
                        const x = byRoot(r);
                        return x ? (
                          <Link key={r} href={`/agents/incidents?id=${x.id}`} className="t-inc-rel">
                            {x.title}
                          </Link>
                        ) : (
                          <div key={r}>{titleOfRoot(r) ?? r}</div>
                        );
                      })}
                    </div>
                  )}
                  {open.causedByChange && (
                    <div>
                      <div className="t-section-title">Caused by a change</div>
                      <Link href={`/agents/changes?id=${encodeURIComponent(open.causedByChange)}`} className="t-mono">
                        {open.causedByChange}
                      </Link>
                    </div>
                  )}
                  <div>
                    <div className="t-section-title">{`What the agents ran on it${acts.length ? `, times in ${zoneOf()}` : ""}`}</div>
                    {acts.length === 0 ? (
                      <span className="t-muted">
                        {data.journalUnread && !data.journalUnread.since ? "Not known: TOSSI Agents' journal could not be read." : "Nothing in the journal for this check."}
                      </span>
                    ) : (
                      <>
                        {acts.slice(0, 8).map((j, k) => (
                          <div key={j.id ?? k} className="t-row" style={{ gap: 8, padding: "4px 0", flexWrap: "wrap" }}>
                            <span style={{ flex: 1, minWidth: 0 }}>{actionWords(j.key ?? "", { failed: j.result !== "ok", noop: j.noop })}</span>
                            {j.noop ? <Pill tone="idle" dot={false}>Nothing to change</Pill> : j.result !== "ok" ? <Pill tone="danger">Failed</Pill> : null}
                            <span className="t-faint t-num" title={stampZ(j.at)}>
                              {stamp(j.at)}
                            </span>
                          </div>
                        ))}
                        <Link href={`/agents/changes?view=history&fault=${encodeURIComponent(open.root ?? "")}`} style={{ fontSize: 14.5 }}>
                          {acts.length > 8 ? `All ${acts.length} in the journal` : "See them in the journal"}
                        </Link>
                      </>
                    )}
                  </div>
                </div>
              </Card>
              <Card bar="navy">
                <CardHead title="References" />
                <div className="t-card__body t-row" style={{ flexWrap: "wrap", gap: 6 }}>
                  {open.references.length ? (
                    open.references.map((r) => (
                      <span key={r} className="t-tag" style={{ whiteSpace: "normal", wordBreak: "break-word" }}>
                        {r}
                      </span>
                    ))
                  ) : (
                    <span className="t-muted">None</span>
                  )}
                </div>
              </Card>
            </div>
          </div>
        )}
      </Drawer>
    </>
  );
}

export default function IncidentsPage() {
  return (
    <Suspense fallback={null}>
      <IncidentsInner />
    </Suspense>
  );
}
