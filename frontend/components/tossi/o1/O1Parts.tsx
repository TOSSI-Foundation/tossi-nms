// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { Card, CardHead, Empty, Kv, Pill, Stepper, dur, stamp, type StepState } from "@/components/tossi/ui";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { O1Term } from "./common";
import { HOP_SHORT, HOP_TEXT, HOP_TONE, firstProblem, orderHops, since, whoText, o1Api, useJob, useO1Admin, useO1Refresh, type Hop, type Job, type RanEvent, type Status } from "@/utils/o1/api";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const JOB_TONE = { running: "info", ok: "ok", failed: "danger", cancelled: "idle" } as const;
const ACTION_TEXT = { deploy: "Deploy", stop: "Stop" } as const;

/** The seven links of the data path as one chain: gNB → pod → adapter → SDNC → CM → FM → PM. The first broken one is marked. */
export function HopChain({ hops }: { hops: Hop[] | undefined }) {
  const list = orderHops(hops);
  const first = firstProblem(list);
  if (!list.length) return <span className="t-faint">Not looked at yet: a deploy or a verify looks along the whole path.</span>;
  return (
    <ol className="t-row" style={{ gap: 8, flexWrap: "wrap", listStyle: "none", padding: 0, margin: 0 }} aria-label="The data path">
      {list.map((h, i) => (
        <li key={h.id} className="t-row" style={{ gap: 8, alignItems: "center" }}>
          <Pill tone={HOP_TONE[h.state]}>{`${HOP_SHORT[h.id]}${first?.id === h.id ? " · fix this first" : ""}`}</Pill>
          {i < list.length - 1 && <span className="t-faint" aria-hidden>→</span>}
        </li>
      ))}
    </ol>
  );
}

/** One link: what the agent found against what it expected, and, when it is broken, the cause, the fix and who does it. */
export function HopTable({ hops }: { hops: Hop[] | undefined }) {
  const list = orderHops(hops);
  if (!list.length) return null;
  return (
    <div className="t-ran-scroll">
      <table className="t-table">
        <thead>
          <tr>{["Link", "State", "Found", "Expected"].map((h) => <th key={h}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {list.map((h) => (
            <tr key={h.id}>
              <td>{h.title}</td>
              <td><Pill tone={HOP_TONE[h.state]}>{HOP_TEXT[h.state]}</Pill></td>
              <td className="t-mono">{h.found || "—"}</td>
              <td className="t-mono">{h.expected || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The broken link in words: found against expected, its cause, what to do, and who does it. */
export function ProblemCard({ hop }: { hop: Hop | null }) {
  if (!hop) return null;
  return (
    <div className="t-banner t-banner--down" role="alert">
      <b>{`${hop.title}: ${hop.found || "broken"}`}</b>
      <Kv
        rows={[
          ["Expected", <span key="e" className="t-mono">{hop.expected || "—"}</span>],
          ["Cause", <span key="c">{hop.cause || "—"}</span>],
          ["Fix", <span key="f">{hop.fix || "—"}</span>],
          ["Who", <span key="w">{whoText(hop.who) || "—"}</span>],
          ...(hop.evidence ? ([["Evidence", <span key="v" className="t-mono">{hop.evidence}</span>]] as [string, React.ReactNode][]) : []),
        ]}
      />
    </div>
  );
}

/** What the agent saw happen to a RAN, newest last. */
export function Timeline({ events }: { events: RanEvent[] | undefined }) {
  const list = events ?? [];
  if (!list.length) return <span className="t-faint">Nothing has happened to this RAN yet.</span>;
  return (
    <ul className="t-smo-list">
      {list.slice(-12).map((e, i) => (
        <li key={`${e.t}-${i}`} className={e.kind === "problem" ? "is-bad" : undefined}>
          <span className="t-faint">{`${stamp(e.t * 1000)} `}</span>
          {e.text}
        </li>
      ))}
    </ul>
  );
}

/** The state of a RAN in one banner: its phase, since when, why not, and what the first deploy tried. */
export function StateBanner({ status }: { status: Status | undefined }) {
  if (!status) return null;
  const { phase } = status;
  const tone = phase === "healthy" ? "ok" : phase === "failing" ? "down" : phase === "degraded" ? "warn" : "";
  const head =
    phase === "healthy" ? `Connected: every check along the data path passes (for ${since(status.since)}).`
    : phase === "deploying" ? "Connecting: nothing is judged until the deploy has ended."
    : phase === "degraded" ? "Connected before, and a check fails now. The agent only watches it; it does not redeploy."
    : phase === "failing" ? `The first deploy did not get there: ${status.reason || "see the broken link below"}`
    : "Not connected. Add the RAN's details, check them and deploy.";
  return (
    <div className={`t-banner ${tone ? `t-banner--${tone}` : ""} t-smo-banner`} role="status">
      <div className="t-smo-banner__body">
        <div>{head}</div>
        {status.fix && phase !== "healthy" && <div className="t-faint">{status.fix}</div>}
      </div>
    </div>
  );
}

/** A job: its state, its steps, and its log as the agent writes it. Cancel is for admins. */
export function JobView({ id }: { id: string }) {
  const q = useJob(id);
  const refresh = useO1Refresh();
  const { admin } = useO1Admin();
  const [err, setErr] = useState("");
  const j = q.data;
  if (!j) return q.error ? <ErrLine text={q.error.message} /> : <span className="t-faint">Reading the job…</span>;
  const bad = j.state === "failed" || j.state === "cancelled";
  const steps = j.steps.map((s) => ({ label: s.label, state: (bad && s.state === "current" ? "failed" : s.state) as StepState }));
  return (
    <div className="t-stack" style={{ gap: 12 }}>
      <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
        <Pill tone={JOB_TONE[j.state]}>{j.state === "running" ? "Running" : j.state === "ok" ? "Done" : j.state === "failed" ? "Failed" : "Cancelled"}</Pill>
        <span>{ACTION_TEXT[j.action]}</span>
        <span className="t-faint">{`of ${j.ran}, ${dur((j.ended ?? Date.now() / 1000) - j.started)}`}</span>
        {j.state === "running" && (
          <button
            type="button"
            className="t-btn t-btn--sm"
            disabled={!admin}
            onClick={async () => {
              setErr("");
              try {
                await o1Api(`/jobs/${j.id}/cancel`, {});
                refresh();
              } catch (e) {
                setErr(msg(e));
              }
            }}
          >
            Cancel
          </button>
        )}
      </div>
      <ErrLine text={err} />
      <Stepper steps={steps} />
      <O1Term title={ACTION_TEXT[j.action]} state={j.state === "running" ? "running" : undefined} text={j.log ?? ""} />
    </div>
  );
}

export function PastJobs({ jobs, current, onPick }: { jobs: Job[]; current: string; onPick: (id: string) => void }) {
  if (jobs.length < 2) return null;
  return (
    <div className="t-ran-scroll">
      <table className="t-table">
        <thead>
          <tr>{["Action", "RAN", "State", "Duration", "When"].map((h) => <th key={h}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {jobs.slice(0, 8).map((j) => (
            <tr key={j.id} className={`is-clickable${j.id === current ? " is-selected" : ""}`} onClick={() => onPick(j.id)}>
              <td>{ACTION_TEXT[j.action]}</td>
              <td className="t-mono">{j.ran}</td>
              <td><Pill tone={JOB_TONE[j.state]}>{j.state}</Pill></td>
              <td>{dur((j.ended ?? Date.now() / 1000) - j.started)}</td>
              <td>{stamp(j.started * 1000)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function NoRans() {
  return (
    <Card>
      <CardHead title="RANs" />
      <Empty icon="coordinator" title="No RAN is connected to the SMO over O1">
        {"Add a RAN on the Setup page: its cluster's kubeconfig, the node's IP and the gNB's address. The agent then puts one pod on that cluster (the NETCONF server and the O1 adapter), mounts the RAN in SDNC and checks the data path."}
      </Empty>
    </Card>
  );
}
