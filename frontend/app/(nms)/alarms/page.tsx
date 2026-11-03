"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Card, CardHead, Empty, PageHead, Pill, Seg, Term, ago, clock, dur, stamp, useNow, zoneOf, type Tone } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { ConBars, ConShare, Console, buckets, type ConCounter } from "@/components/tossi/console/Console";
import { Scroll } from "@/components/tossi/ml/MlUi";
import { SevBadge } from "@/components/tossi/Severity";
import { SEVERITIES, SEVERITY_LABEL, SEVERITY_MEANS, useAlarms, type AlarmDomain, type AlarmSeverity, type AlarmSource, type NmsAlarm } from "@/utils/alarms";
import { useAgents } from "@/utils/agents/hooks";

// Alarms: every fault in the network, from every source, in one list, the worst first. The page a NOC keeps open:
// what is wrong, where, since when, whether anyone is on it, and the page that acts on it. utils/alarms.ts says where
// each row comes from. TOSSI RAN's one-shot events (process and UE starts, error lines) stay on its Alarms & events.

type View = "active" | "history";
type SevF = "all" | AlarmSeverity;
type DomF = "all" | AlarmDomain;
const DOMAINS: AlarmDomain[] = ["Core", "RAN", "Servers"];
const DAY = 86400e3;

const STATE: Record<NmsAlarm["state"], { text: string; tone: Tone; means: string }> = {
  active: { text: "Active", tone: "danger", means: "Raised and not cleared; no one is recorded as working on it" },
  fixing: { text: "Agents fixing", tone: "info", means: "TOSSI Agents are running a fix" },
  parked: { text: "Parked", tone: "idle", means: "Open, but TOSSI Agents stopped working on it: they judge it does not affect the service" },
  "waits for you": { text: "Waits for you", tone: "rose", means: "TOSSI Agents need an operator's decision" },
  "fix failed": { text: "Fix failed", tone: "danger", means: "The agents' fix did not work: it needs an operator" },
  "set aside": { text: "Set aside as noise", tone: "idle", means: "Open, but TOSSI Agents set it aside as noise, so it is not counted as active. Incidents lists it under Set aside as noise" },
  cleared: { text: "Cleared", tone: "ok", means: "The condition stopped or was fixed" },
};
const SOURCE_STATE: Record<AlarmSource["state"], { text: string; tone: Tone }> = {
  ok: { text: "answering", tone: "ok" },
  lost: { text: "not answering", tone: "danger" },
  // no answer since the page opened, as the alarm bar says it (TOSSI Agents' 503, no link at all, reads not connected)
  none: { text: "not answering since the page opened", tone: "idle" },
  reading: { text: "reading", tone: "idle" },
};
// what each source reports, read after its state ("answering … · reports …"), never as a state of its own
const SOURCE_READS: Record<AlarmSource["name"], string> = {
  "TOSSI RAN": "cell, UE, process and link alarms",
  "TOSSI Agents": "incidents and agents that stopped reporting",
  "Deploy agent": "core functions that are down or not ready",
  NMS: "",
};
const isoUtc = (ms: number | null) => (ms == null ? "" : new Date(ms).toISOString());
/** no source has answered: still asking (a source reads), or none answers at all */
const noneHeard = (sources: AlarmSource[]) => (sources.some((s) => s.state === "reading") ? "Reading the alarm sources" : "No alarm source answers");

// the rows as shown (no secrets in them), for a ticket or a shift report
function download(rows: NmsAlarm[]) {
  // a cell a spreadsheet would run as a formula (=, +, -, @) is kept as text
  const q = (v: string | number) => {
    const s = String(v);
    return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  const head = ["Severity", "State", "Problem", "Managed object", "Domain", "Reported by", "Raised (UTC, ISO 8601)", "Cleared (UTC, ISO 8601)", "Count"];
  const body = rows.map((a) => [SEVERITY_LABEL[a.severity], STATE[a.state].text, a.problem, a.object, a.domain, a.reporter, isoUtc(a.raised), isoUtc(a.cleared), a.count]);
  const text = [head, ...body].map((r) => r.map(q).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `tossi-alarms-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function AlarmsConsole({ list, active, count, sources, now }: ReturnType<typeof useAlarms> & { now: number }) {
  const heard = sources.filter((s) => s.state === "ok" || s.state === "lost");
  const lost = sources.filter((s) => s.state === "lost");
  const oldest = active.reduce<number | null>((o, a) => (a.raised != null && (o == null || a.raised < o) ? a.raised : o), null);
  const undated = active.filter((a) => a.raised == null).length;
  const raisedDay = list.filter((a) => a.raised != null && now - a.raised < DAY).length;
  const sevTone = (s: AlarmSeverity) => (count[s] === 0 ? "none" : s === "critical" || s === "major" ? "danger" : s === "minor" ? "warn" : "none");
  const counters: ConCounter[] = [
    // with no source heard yet, the active alarms are the NMS's own "not answering" ones: counted, as the alarm bar and
    // the sidebar count them; a severity none of them has is not known ("—"), never 0
    ...SEVERITIES.map((s) => ({ key: s, label: SEVERITY_LABEL[s].toLowerCase(), value: heard.length ? count[s] : count[s] || null, tone: sevTone(s) as ConCounter["tone"], title: SEVERITY_MEANS[s] })),
    {
      key: "oldest",
      label: "oldest active",
      value: null,
      // an active alarm whose source does not say when it was raised has no age: "Not known", never "None"
      text: oldest == null ? (active.length ? "Not known" : heard.length ? "None" : undefined) : dur((now - oldest) / 1000),
      title:
        oldest == null
          ? active.length
            ? "The sources do not say when the active alarms were raised"
            : undefined
          : `Raised ${stamp(oldest)} ${zoneOf(oldest)}${undated ? `; ${undated} more active without a raise time` : ""}`,
    },
    { key: "raised", label: "raised, 24 h", value: heard.length ? raisedDay : null, title: "Alarms raised in the last 24 hours, cleared or not, by every source" },
  ];
  const worst = SEVERITIES.find((s) => count[s] > 0);
  const title = !heard.length
    ? noneHeard(sources)
    : active.length
      ? `${active.length} active ${active.length === 1 ? "alarm" : "alarms"}${worst ? `, the worst ${SEVERITY_LABEL[worst].toLowerCase()}` : ""}`
      : "No active alarms";
  const on = (st: NmsAlarm["state"][]) => active.filter((a) => st.includes(a.state)).length;
  const aside = list.filter((a) => a.state === "set aside").length;
  return (
    <Console
      label="Alarms at a glance"
      title={title}
      sub={`Every source's faults, worst first.${
        aside ? ` Not counted: ${aside} open ${aside === 1 ? "problem" : "problems"} TOSSI Agents set aside as noise (Active and cleared lists ${aside === 1 ? "it" : "them"}).` : ""
      }`}
      side={
        lost.length
          ? lost.map((s) => `${s.name} ${s.token ? "refuses this browser's access token" : "not answering"}`).join(", ")
          : heard.length
            ? `${heard.length} of ${sources.length} sources answering`
            : sources.some((s) => s.state === "reading")
              ? "No source has answered yet"
              : "No source answers this NMS"
      }
      counters={counters}
    >
      <ConBars
        title="Raised and cleared per hour, last 24 h"
        a={buckets(list.map((a) => a.raised), 24, 3600e3, now)}
        aName="raised"
        b={buckets(list.map((a) => a.cleared), 24, 3600e3, now)}
        bName="cleared"
      />
      <ConShare
        title="Active, by domain"
        unit="active"
        parts={DOMAINS.map((d) => ({ key: d, label: d === "Servers" ? "servers" : d, value: active.filter((a) => a.domain === d).length, tone: d === "Core" ? "teal" : d === "RAN" ? "info" : "idle" }))}
      />
      <ConShare
        title="Active, who is on it"
        unit="active"
        parts={[
          { key: "fixing", label: "agents fixing", value: on(["fixing"]), tone: "info" },
          { key: "parked", label: "parked, no service impact", value: on(["parked"]), tone: "idle" },
          { key: "you", label: "waits for you", value: on(["waits for you", "fix failed"]), tone: "attn" },
          { key: "none", label: "no one recorded", value: on(["active"]), tone: "danger" },
        ]}
      />
    </Console>
  );
}

// `noLink`: TOSSI Agents answer 503, the NMS has no link to them: not connected (AgentsOffline's rule), not an outage
function Sources({ sources, noLink }: { sources: AlarmSource[]; noLink: boolean }) {
  return (
    <ul className="t-alm-src" aria-label="Alarm sources">
      {sources.map((s) => {
        // a RAN backend answering 401 is up and needs this browser's access token (RAN overview asks for it), as its alarm
        // row and the alarm bar say, never "not answering"
        const st =
          s.state === "none" && s.name === "TOSSI Agents" && noLink
            ? { text: "not connected", tone: "idle" as Tone }
            : s.token && (s.state === "none" || s.state === "lost")
              ? { text: s.state === "lost" ? "refuses this browser's access token" : "needs its access token", tone: SOURCE_STATE[s.state].tone }
              : SOURCE_STATE[s.state];
        return (
          <li key={s.name}>
            <Pill tone={st.tone}>{s.name}</Pill>
            <span className="t-faint">
              {st.text}
              {s.at > 0 && s.state !== "none" ? `, last read ${clock(s.at)} ${zoneOf(s.at)}` : ""}
              {SOURCE_READS[s.name] ? ` · reports ${SOURCE_READS[s.name]}` : ""}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

// The filters are in the address (?view=history, ?sev=major, ?domain=RAN, in any case), so a link opens the list
// filtered, a filter chosen here can be bookmarked or passed on, and a link followed while the page is open applies.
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
  const view = pick(params.get("view"), ["active", "history"] as const, "active");
  const sev = pick(params.get("sev"), ["all", ...SEVERITIES] as const, "all");
  const dom = pick(params.get("domain"), ["all", ...DOMAINS] as const, "all");
  const [text, setText] = useState("");
  const go = (q: URLSearchParams) => {
    const s = q.toString();
    router.replace(s ? `/alarms?${s}` : "/alarms", { scroll: false });
  };
  const set = (key: "view" | "sev" | "domain", v: string, dflt: string) => {
    const q = new URLSearchParams(params.toString());
    if (v === dflt) q.delete(key);
    else q.set(key, v);
    go(q);
  };
  // every severity and domain, no search; the view stays
  const clear = () => {
    setText("");
    go(new URLSearchParams(view === "history" ? { view } : {}));
  };

  const base = view === "active" ? active : list;
  const words = text.trim().toLowerCase();
  const shown = base.filter(
    (a) => (sev === "all" || a.severity === sev) && (dom === "all" || a.domain === dom) && (!words || `${a.problem} ${a.object} ${a.reporter}`.toLowerCase().includes(words)),
  );
  const sevCount = (s: SevF) => base.filter((a) => (s === "all" || a.severity === s) && (dom === "all" || a.domain === dom)).length;
  const domCount = (d: DomF) => base.filter((a) => (d === "all" || a.domain === d) && (sev === "all" || a.severity === sev)).length;
  const heard = sources.some((s) => s.state === "ok" || s.state === "lost");
  const zone = zoneOf();

  return (
    <>
      <PageHead
        title="Alarms"
        sub={
          <>
            Active <Term t="Alarm">alarms</Term>, worst first.
          </>
        }
      />
      <AlarmsConsole {...alarms} now={now} />
      <Card>
        <CardHead
          title={view === "active" ? "Active alarms" : "Active and cleared alarms"}
          actions={
            <button type="button" className="t-btn t-btn--sm" onClick={() => download(shown)} disabled={!shown.length} title="The rows shown, as a CSV file (times in UTC)">
              <Icon.download size={15} />
              Export CSV
            </button>
          }
        />
        <div className="t-card__body" style={{ paddingBottom: 0 }}>
          <Sources sources={sources} noLink={noLink} />
          <div className="t-alm-filters">
            <Seg<View>
              options={[
                { value: "active", label: "Active" },
                { value: "history", label: "Active and cleared" },
              ]}
              label="Which alarms"
              value={view}
              onChange={(v) => set("view", v, "active")}
              counts={{ active: active.length, history: list.length }}
            />
            <Seg<SevF>
              options={[{ value: "all", label: "Every severity" }, ...SEVERITIES.map((s) => ({ value: s, label: SEVERITY_LABEL[s] }))]}
              label="Severity"
              value={sev}
              onChange={(v) => set("sev", v, "all")}
              counts={Object.fromEntries((["all", ...SEVERITIES] as SevF[]).map((s) => [s, sevCount(s)]))}
            />
            <Seg<DomF>
              options={[{ value: "all", label: "Every domain" }, ...DOMAINS.map((d) => ({ value: d, label: d }))]}
              label="Domain"
              value={dom}
              onChange={(v) => set("domain", v, "all")}
              counts={Object.fromEntries((["all", ...DOMAINS] as DomF[]).map((d) => [d, domCount(d)]))}
            />
            <input className="t-input t-alm-search" type="search" placeholder="Find a problem or an object" aria-label="Find a problem or an object" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
        </div>
        {shown.length === 0 ? (
          <Empty
            icon={heard ? "check" : "info"}
            title={!heard ? noneHeard(sources) : base.length ? "No alarm matches" : view === "active" ? "No active alarms" : "No alarms on record"}
            action={
              heard && base.length ? (
                <button type="button" className="t-btn" onClick={clear}>
                  Show every alarm
                </button>
              ) : undefined
            }
          >
            {!heard ? (
              sources.some((s) => s.state === "reading") ? (
                "No source has answered yet."
              ) : (
                <>
                  None of the sources above answers, so no alarm can be shown: an empty list here would mean nothing. Each source&apos;s page says why:{" "}
                  <Link href="/ran/overview">RAN overview</Link>, <Link href="/agents">Agents</Link> and <Link href="/deploy">Deploy</Link>.
                </>
              )
            ) : base.length ? (
              "No alarm has this severity, domain and text."
            ) : view === "active" ? (
              "Every source that answered reports nothing wrong. A source marked not answering or not connected above is not covered."
            ) : (
              "No source has raised an alarm since it started."
            )}
          </Empty>
        ) : (
          <Scroll>
            <table className="t-table t-alm-table">
              <thead>
                <tr>
                  <th>Severity</th>
                  <th>Problem</th>
                  <th>Managed object</th>
                  <th>Domain</th>
                  <th>Raised ({zone})</th>
                  <th>{view === "active" ? "Active for" : `Cleared (${zone})`}</th>
                  <th>State</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((a) => (
                  <tr key={a.key}>
                    <td>
                      <SevBadge s={a.severity} />
                    </td>
                    <td className="t-alm-problem">
                      <Link href={a.href}>{a.problem}</Link>
                      <span className="t-faint">
                        {a.reporter}
                        {a.count > 1 ? ` · raised ${a.count} times` : ""}
                      </span>
                    </td>
                    <td className="t-mono t-alm-object">{a.object}</td>
                    <td>{a.domain}</td>
                    <td className="t-num" title={a.raised == null ? "The source does not say when" : ago(new Date(a.raised).toISOString(), now)}>
                      {a.raised == null ? "—" : stamp(a.raised)}
                    </td>
                    <td className="t-num">
                      {/* in the cleared list an active row says so, so its duration is never read as a time */}
                      {a.state === "cleared" ? (
                        a.cleared == null ? "Cleared" : stamp(a.cleared)
                      ) : view === "active" ? (
                        a.raised == null ? "—" : dur((now - a.raised) / 1000)
                      ) : (
                        <span className="t-faint">{a.raised == null ? "Not cleared" : `Active for ${dur((now - a.raised) / 1000)}`}</span>
                      )}
                    </td>
                    <td>
                      <span title={STATE[a.state].means}>
                        <Pill tone={STATE[a.state].tone}>{STATE[a.state].text}</Pill>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
        )}
      </Card>
      <Card bar="steel">
        <CardHead title="How to read this list" />
        <div className="t-card__body t-alm-legend">
          <dl>
            {SEVERITIES.map((s) => (
              <div key={s}>
                <dt>
                  <SevBadge s={s} />
                </dt>
                <dd>{SEVERITY_MEANS[s]}.</dd>
              </div>
            ))}
          </dl>
          <p>
            <Icon.info size={14} /> An alarm holds until its condition stops; then it reads Cleared. One-off events, such as a process or UE start, are not alarms: TOSSI RAN lists them on{" "}
            <Link href="/ran/alarms">Alarms &amp; events</Link>. The sources keep no acknowledgement yet, so this list cannot record who has taken an alarm; an incident shows when TOSSI Agents are on it.
          </p>
        </div>
      </Card>
    </>
  );
}

// ?view=history, ?sev=major and ?domain=RAN are read with useSearchParams, which needs a Suspense boundary
export default function AlarmsPage() {
  return (
    <Suspense fallback={null}>
      <AlarmsView />
    </Suspense>
  );
}
