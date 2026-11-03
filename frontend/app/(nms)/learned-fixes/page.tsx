"use client";

import Link from "next/link";
import { ALL_SITES, onSite, useAgents, useSite } from "@/utils/agents/hooks";
import type { Incident, LearnedFix } from "@/utils/agents/types";
import { useMlDatasets } from "@/utils/ml";
import { AgentsOffline, Card, Empty, PageHead, Pill, ago, stampZ } from "@/components/tossi/ui";
import { AgentsReading } from "@/components/tossi/agentsUi";
import { MlStale, Scroll } from "@/components/tossi/ml/MlUi";
import { ConBars, ConMeters, ConShare, Console, buckets, type ConCounter, type ConPartTone } from "@/components/tossi/console/Console";

const reuseTone = (success: number): ConPartTone => (success >= 90 ? "teal" : success >= 60 ? "warn" : "danger");

// the learned fixes, and what they did for the last day's incidents on this site: how many were fixed by reusing one
// instead of a new diagnosis
function LearnedConsole({ learned, listed, incidents, note, live }: { learned: LearnedFix[]; listed: boolean; incidents: Incident[]; note?: string; live: boolean }) {
  const uses = learned.reduce((n, f) => n + f.uses, 0);
  const success = uses ? Math.round(learned.reduce((n, f) => n + f.success * f.uses, 0) / uses) : null;
  const day = Date.now() - 86_400_000;
  // closed in the last 24 hours: fixed, or cleared on its own (the agents' own "cleared", never re-judged here). Only a
  // fix that ran counts as a fix, as on the Overview.
  const closed = incidents.filter((i) => i.status === "fixed" && !!i.resolvedAt && new Date(i.resolvedAt).getTime() > day);
  const cleared = closed.filter((i) => i.cleared).length;
  const fixed = closed.filter((i) => !i.cleared);
  const reused = fixed.filter((i) => i.fixedBy === "Learned fix");
  const operator = fixed.filter((i) => i.fixedBy === "Operator").length;
  const diagnosed = fixed.filter((i) => i.fixedBy === "Diagnosis").length;
  // a fix with no "fixed by" is counted as such, never as the agents' diagnosis
  const unrecorded = fixed.length - reused.length - operator - diagnosed;
  // without the agents' list these are not known: a dash, never a 0 that reads as "they have none"
  const unread = "Not known here: this NMS reads no list of learned fixes from TOSSI Agents";
  const counters: ConCounter[] = [
    { key: "fixes", label: "learned fixes", value: listed ? learned.length : null, title: listed ? "Each one verified on a real incident" : unread },
    { key: "uses", label: "times reused", value: listed ? uses : null, title: listed ? "Without a new diagnosis" : unread },
    { key: "ok", label: "success when reused", value: success, unit: "%", tone: success !== null && success < 90 ? "warn" : "none", title: listed ? "A fix that fails is dropped" : unread },
    { key: "day", label: "fixed by a learned fix, 24 h", value: reused.length, href: "/incidents", stale: !live },
    {
      key: "share",
      label: "of the day's fixed incidents",
      value: fixed.length ? Math.round((100 * reused.length) / fixed.length) : null,
      unit: "%",
      stale: !live,
      title: `${reused.length} of the ${fixed.length} ${fixed.length === 1 ? "incident" : "incidents"} a fix closed in the last 24 hours reused a learned fix${
        cleared ? `; ${cleared} more ${cleared === 1 ? "incident" : "incidents"} cleared on their own and are not counted` : ""
      }. An incident counts once, by its latest occurrence; every repair the agents ran is in the Journal.`,
    },
    { key: "stacks", label: learned.length === 1 ? "stack covered" : "stacks covered", value: listed ? new Set(learned.map((f) => f.stack)).size : null, title: listed ? undefined : unread },
  ];
  const top = [...learned].sort((a, b) => b.uses - a.uses).slice(0, 6);
  const most = Math.max(1, ...top.map((f) => f.uses));
  return (
    <Console
      label="Learned fixes at a glance"
      title={
        !listed
          ? "The agents' learned fixes are not listed in this NMS yet"
          : learned.length
            ? `${learned.length} learned ${learned.length === 1 ? "fix" : "fixes"}, reused ${uses} ${uses === 1 ? "time" : "times"}`
            : "No learned fix reported"
      }
      sub={`${
        learned.length
          ? "Each one was verified on a real incident. A fix that fails when reused is dropped."
          : "A fix becomes a learned fix once an agent verifies it on a real incident. When that fault returns, the agents reuse it in seconds."
      }${note ? ` ${note}` : ""}`}
      side={live ? undefined : "TOSSI Agents not answering"}
      counters={counters}
    >
      <ConBars
        title="Incidents fixed, last 24 hours"
        a={buckets(fixed.filter((i) => i.fixedBy !== "Learned fix").map((i) => i.resolvedAt))}
        aName="fixed another way"
        b={buckets(reused.map((i) => i.resolvedAt))}
        bName="by a learned fix"
      />
      <ConShare
        title="How incidents closed, 24 h"
        unit={fixed.length === 1 ? "incident" : "incidents"}
        parts={[
          { key: "learned", label: "reused a learned fix", value: reused.length, tone: "teal" },
          { key: "diagnosis", label: "new diagnosis", value: diagnosed, tone: "info" },
          ...(operator > 0 ? [{ key: "operator", label: "by an operator", value: operator, tone: "attn" as const }] : []),
          { key: "cleared", label: "cleared on their own, no fix", value: cleared, tone: "idle" },
          ...(unrecorded > 0 ? [{ key: "unrecorded", label: "how not recorded", value: unrecorded, tone: "idle" as const }] : []),
        ]}
      />
      <ConMeters
        title="Most reused"
        empty={listed ? "None yet" : "Not listed in this NMS"}
        rows={top.map((f) => ({ key: f.id, label: f.fault, value: f.uses, max: most, unit: "×", tone: reuseTone(f.success), title: `${f.fix} · ${f.success} % success` }))}
      />
    </Console>
  );
}

export default function LearnedFixesPage() {
  const q = useAgents();
  const { data } = q;
  const { site } = useSite();
  // the training data's own record of learned fixes, dropped ones included (Datasets)
  const ds = useMlDatasets().data?.find((d) => d.id === "learned-fixes");
  if (!data)
    return (
      <>
        <PageHead title="Learned fixes" sub="Verified fixes the agents reuse when the same fault returns." />
        {q.isPending ? <AgentsReading bar="rose" /> : <AgentsOffline what="learned fixes" bar="rose" />}
      </>
    );
  return (
    <>
      <PageHead
        title="Learned fixes"
        sub="Verified fixes the agents reuse when the same fault returns."
      />
      <LearnedConsole
        learned={data.learned}
        listed={data.learnedListed !== false}
        incidents={data.incidents.filter((i) => onSite(i.target, site))}
        note={site !== ALL_SITES ? `Incidents are counted for ${site} only; learned fixes are listed for every site.` : undefined}
        live={q.status === "success"}
      />
      <MlStale q={q} what="incident counts" />
      <Card>
        {data.learned.length === 0 ? (
          <Empty icon="learned" title={data.learnedListed === false ? "Learned fixes not listed here yet" : "No learned fix reported"}>
            {data.learnedListed === false
              ? "This NMS does not read the agents' list of learned fixes yet, so none shows here: that does not mean they have none. An incident a learned fix closed still reads so on Incidents."
              : "TOSSI Agents have reported no learned fix to this NMS. A fix becomes one once an agent verifies it on a real incident; when the same fault returns, the agents reuse it instead of diagnosing it again."}
            {ds && (
              <>
                {" "}
                The ML training data keeps every fix verified so far, dropped ones included{ds.rowsNote ? ` (${ds.rowsNote})` : ""}: see{" "}
                <Link href={`/ml/datasets?id=${encodeURIComponent(ds.id)}`}>{ds.name}</Link>.
              </>
            )}
          </Empty>
        ) : (
          <Scroll>
            <table className="t-table">
              <thead>
                <tr>
                  <th>Fault</th>
                  <th>Fix</th>
                  <th>Stack</th>
                  <th>Reused</th>
                  <th>Success</th>
                  <th>Last verified</th>
                  <th>Learned from</th>
                </tr>
              </thead>
              <tbody>
                {data.learned.map((f) => (
                  <tr key={f.id}>
                    <td style={{ maxWidth: 320 }}>
                      <div className="t-cell-title">{f.fault}</div>
                      <div className="t-cell-sub t-mono">{f.id}</div>
                    </td>
                    <td style={{ maxWidth: 300, fontSize: 15.5 }}>{f.fix}</td>
                    <td><span className="t-tag">{f.stack}</span></td>
                    <td className="t-num">{f.uses}×</td>
                    <td>
                      <Pill tone={f.success >= 90 ? "ok" : f.success >= 60 ? "warn" : "danger"}>{f.success} %</Pill>
                    </td>
                    <td className="t-muted t-num" style={{ fontSize: 15.5, whiteSpace: "nowrap" }} title={stampZ(f.lastVerified)}>
                      {ago(f.lastVerified)}
                    </td>
                    <td>
                      <Link href={`/incidents?id=${encodeURIComponent(f.learnedFrom)}`} className="t-mono" style={{ fontSize: 14.5 }}>{f.learnedFrom}</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
        )}
      </Card>
    </>
  );
}
