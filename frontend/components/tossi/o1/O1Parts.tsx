// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { Empty, Stepper, dur, stamp, type StepState } from "@/components/tossi/ui";
import { State } from "@/components/tossi/Summary";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { O1Term } from "./common";
import { HOP_SHORT, HOP_TEXT, HOP_TONE, firstProblem, orderHops, since, whoText, o1Api, useJob, useO1Admin, useO1Refresh, type Hop, type Job, type RanEvent, type Status } from "@/utils/o1/api";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const JOB_TONE = { running: "info", ok: "ok", failed: "danger", cancelled: "idle" } as const;
const ACTION_TEXT = { deploy: "Deploy", stop: "Stop" } as const;

type Dot = "ok" | "warn" | "danger" | "idle";
const dot = (t: string): Dot => (t === "ok" || t === "warn" || t === "danger" ? t : "idle");

/** The seven links of the data path as one chain: gNB, pod, adapter, SDNC, CM, FM, PM. The first broken one is marked. */
export function HopChain({ hops }: { hops: Hop[] | undefined }) {
  const list = orderHops(hops);
  const first = firstProblem(list);
  if (!list.length) return <p className="t-o1-quiet">Not looked at yet. A deploy or a verify looks along the whole path.</p>;
  return (
    <ol className="t-o1-chain" aria-label="The data path">
      {list.map((h) => (
        <li key={h.id} className={`is-${dot(HOP_TONE[h.state])}${first?.id === h.id ? " is-first" : ""}`} title={`${h.title}: ${HOP_TEXT[h.state]}`}>
          <i aria-hidden />
          <span>{HOP_SHORT[h.id]}</span>
          {first?.id === h.id && <small>Fix this first</small>}
        </li>
      ))}
    </ol>
  );
}

/** One link: what the agent found against what it expected. */
export function HopTable({ hops }: { hops: Hop[] | undefined }) {
  const list = orderHops(hops);
  if (!list.length) return null;
  return (
    <div className="t-alm-scroll">
      <table className="t-alm-table t-o1-hops">
        <thead>
          <tr>
            <th scope="col">Link</th>
            <th scope="col">State</th>
            <th scope="col">Found</th>
            <th scope="col">Expected</th>
          </tr>
        </thead>
        <tbody>
          {list.map((h) => (
            <tr key={h.id}>
              <td className="t-o1-hops__link">{h.title}</td>
              <td>
                <State tone={dot(HOP_TONE[h.state])}>{HOP_TEXT[h.state]}</State>
              </td>
              <td className="t-mono">{h.found || "—"}</td>
              <td className="t-mono t-o1-hops__exp">{h.expected || "—"}</td>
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
  const rows: [string, React.ReactNode][] = [
    ["Expected", <span key="e" className="t-mono">{hop.expected || "—"}</span>],
    ["Cause", hop.cause || "—"],
    ["What to do", hop.fix || "—"],
    ["Who", whoText(hop.who) || "—"],
    ...(hop.evidence ? ([["Evidence", <span key="v" className="t-mono">{hop.evidence}</span>]] as [string, React.ReactNode][]) : []),
  ];
  return (
    <div className="t-o1-problem" role="alert">
      <b>{`${hop.title}: ${hop.found || "broken"}`}</b>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** What the agent saw happen to a RAN, newest last. */
export function Timeline({ events }: { events: RanEvent[] | undefined }) {
  const list = events ?? [];
  if (!list.length) return <p className="t-o1-quiet t-o1-pad">Nothing has happened to this RAN yet.</p>;
  return (
    <table className="t-alm-table t-o1-events">
      <tbody>
        {list.slice(-12).map((e, i) => (
          <tr key={`${e.t}-${i}`} className={e.kind === "problem" ? "is-bad" : undefined}>
            <td className="t-num t-o1-events__t">{stamp(e.t * 1000)}</td>
            <td>{e.text}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A RAN's state in words: its phase, since when, why not, and what to do. */
export function stateLines(status: Status | undefined): string[] {
  if (!status) return [];
  const { phase } = status;
  const head =
    phase === "healthy" ? `Every check along the data path passes, for ${since(status.since)}.`
    : phase === "deploying" ? "Nothing is judged until the deploy has ended."
    : phase === "degraded" ? "Connected before, and a check fails now. The agent only monitors it; it does not redeploy."
    : phase === "failing" ? `The first deploy did not get there: ${status.reason || "see the broken link below"}.`
    : "Add the RAN's details, check them and deploy.";
  return [head, status.fix && phase !== "healthy" ? status.fix : ""];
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
        <State tone={dot(JOB_TONE[j.state])}>{j.state === "running" ? "Running" : j.state === "ok" ? "Done" : j.state === "failed" ? "Failed" : "Cancelled"}</State>
        <b>{ACTION_TEXT[j.action]}</b>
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
    <div className="t-alm-scroll">
      <table className="t-alm-table t-o1-jobs">
        <thead>
          <tr>
            {["Job", "RAN", "State", "Took", "Started"].map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {jobs.slice(0, 8).map((j) => (
            <tr key={j.id} className={`t-alm-row${j.id === current ? " is-open" : ""}`} onClick={() => onPick(j.id)} aria-selected={j.id === current}>
              <td>{ACTION_TEXT[j.action]}</td>
              <td className="t-mono">{j.ran}</td>
              <td>
                <State tone={dot(JOB_TONE[j.state])}>{j.state === "ok" ? "Done" : j.state.charAt(0).toUpperCase() + j.state.slice(1)}</State>
              </td>
              <td className="t-num">{dur((j.ended ?? Date.now() / 1000) - j.started)}</td>
              <td className="t-num">{stamp(j.started * 1000)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function NoRans() {
  return (
    <section className="t-core-sec">
      <Empty icon="coordinator" title="No RAN is connected to the SMO over O1">
        {"Add a RAN on the Setup page: its cluster's kubeconfig, the node's IP and the gNB's address. The agent then puts one pod on that cluster (the NETCONF server and the O1 adapter), mounts the RAN in SDNC and checks the data path."}
      </Empty>
    </section>
  );
}
