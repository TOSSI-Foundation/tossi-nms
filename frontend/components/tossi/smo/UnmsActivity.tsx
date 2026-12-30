// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState, type ReactNode } from "react";
import { Card, CardHead, Empty, Pill, Seg, dur, stamp } from "@/components/tossi/ui";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { SmoTerm } from "./common";
import { smoApi, useSmoAdmin, useSmoRefresh } from "@/utils/smo/api";
import { useStoredState, useUJob, useUnmsLogs } from "./unmsApi";
import { LINES, actionText, barTone, isUnmsJob, issueChip, jobLabel, jobPct, logFor, logSource, pickLines, pickView, type LogView, type UJob, type UStatus } from "./unmsLogic";

const JOB_TONE = { running: "info", ok: "ok", failed: "danger", cancelled: "idle" } as const;
const VIEWS: { value: LogView; label: string }[] = [{ value: "all", label: "All" }, { value: "unms", label: "UNMS" }, { value: "aif", label: "AIF" }];

export function Progress({ j, pct = jobPct(j) }: { j: UJob; pct?: number }) {
  return (
    <div className="t-stack" style={{ gap: 4 }}>
      <div className="t-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <div className={`t-bar__fill is-${barTone(j)}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="t-faint">{jobLabel(j)}</span>
    </div>
  );
}

function CancelButton({ id }: { id: string }) {
  const { admin, why } = useSmoAdmin();
  const refresh = useSmoRefresh();
  const [err, setErr] = useState("");
  return (
    <>
      <button type="button" className="t-btn t-btn--sm" disabled={!admin} title={why || undefined}
        onClick={() => smoApi(`/jobs/${id}/cancel`, {}).then(refresh).catch((e: Error) => setErr(e.message))}>
        Cancel
      </button>
      <ErrLine text={err} />
    </>
  );
}

export function JobHead({ j, issues, cancel = true }: { j: UJob; issues: number; cancel?: boolean }) {
  return (
    <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
      <Pill tone={JOB_TONE[j.state]}>{j.state === "running" ? "Running" : j.state === "ok" ? "Done" : j.state === "failed" ? "Failed" : "Cancelled"}</Pill>
      <span>{actionText(j)}</span>
      <span className="t-faint">{dur((j.ended ?? Date.now() / 1000) - j.started)}</span>
      {cancel && j.state === "running" && <CancelButton id={j.id} />}
      {j.state === "failed" && issues > 0 && <Pill tone="warn" dot={false}>{issueChip(issues)}</Pill>}
    </div>
  );
}

function PastList({ jobs, current, onPick, isMine }: { jobs: UJob[]; current: string | null; onPick: (id: string) => void; isMine: (j: UJob) => boolean }) {
  const mine = jobs.filter(isMine);
  if (!mine.length || (current && mine.length < 2)) return null;
  return (
    <div className="t-ran-scroll">
      <table className="t-table">
        <thead><tr>{["Action", "State", "Duration", "Date"].map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>
          {mine.slice(0, 8).map((j) => (
            <tr key={j.id} className={`is-clickable${j.id === current ? " is-selected" : ""}`} onClick={() => onPick(j.id)}>
              <td>{actionText(j)}</td>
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

function JobBody({ id, issues }: { id: string; issues: number }) {
  const q = useUJob(id);
  const [stored, setView] = useStoredState<string>("unms.activity.view", "all");
  const view = pickView(stored);
  const j = q.data;
  if (!j) return q.error ? <ErrLine text={q.error.message} /> : <span className="t-faint">Reading the job…</span>;
  return (
    <>
      <JobHead j={j} issues={issues} />
      <Progress j={j} />
      <Seg label="Log of" options={VIEWS} value={view} onChange={(v: LogView) => setView(v)} />
      <SmoTerm title={actionText(j)} state={j.state === "running" ? "running" : undefined} text={logFor(j.log ?? "", view)} />
    </>
  );
}

type ActivityProps = { id: string | null; jobs: UJob[]; onPick: (id: string) => void; issues: number; meta?: string; isMine?: (j: UJob) => boolean; children?: ReactNode };

export function ActivityCard({ id, jobs, onPick, issues, meta = "the UNMS and AIF jobs, as the agent runs them", isMine = isUnmsJob, children }: ActivityProps) {
  const shown = jobs.find((j) => j.id === id);
  const close = id && shown?.state !== "running" ? <button type="button" className="t-btn t-btn--sm" onClick={() => onPick("")}>Close</button> : undefined;
  return (
    <Card>
      <CardHead title="Activity" meta={meta} actions={close} />
      <div className="t-card__body t-stack" style={{ gap: 14 }}>
        {id && (children ?? <JobBody id={id} issues={issues} />)}
        {jobs.some(isMine) ? <PastList jobs={jobs} current={id} onPick={onPick} isMine={isMine} /> : <Empty icon="play" title="No job yet">A deploy, a restart or a fix shows here: its steps and its log.</Empty>}
      </div>
    </Card>
  );
}

export function LogsCard({ st }: { st: UStatus }) {
  const [src, setSrc] = useStoredState("unms.logs.src", "");
  const [stored, setTail] = useStoredState("unms.logs.tail", 300);
  const [auto, setAuto] = useStoredState("unms.logs.auto", false);
  const tail = pickLines(stored);
  const names = st.aif_info.containers.map((c) => c.name);
  const use = logSource(src, names);
  const q = useUnmsLogs(st.target, use, tail, auto === true);
  return (
    <Card>
      <CardHead title="Runtime logs" meta="what UNMS and AIF write now" />
      <div className="t-card__body t-stack" style={{ gap: 12 }}>
        <div className="t-row" style={{ gap: 12, flexWrap: "wrap" }}>
          <select className="t-input t-mono" aria-label="Log source" value={use} onChange={(e) => setSrc(e.target.value)}>
            <option value="unms">UNMS</option>
            {names.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <select className="t-input" aria-label="Lines" value={tail} onChange={(e) => setTail(Number(e.target.value))}>
            {LINES.map((n) => <option key={n} value={n}>{`${n} lines`}</option>)}
          </select>
          <label className="t-row" style={{ gap: 6 }}>
            <input type="checkbox" checked={auto === true} onChange={(e) => setAuto(e.target.checked)} /> Refresh every 5 s
          </label>
          <button type="button" className="t-btn t-btn--sm" disabled={q.isFetching} onClick={() => q.refetch()}>{q.isFetching ? "Refreshing…" : "Refresh"}</button>
          {q.dataUpdatedAt > 0 && <span className="t-faint">{`updated ${new Date(q.dataUpdatedAt).toLocaleTimeString()}`}</span>}
        </div>
        <ErrLine text={q.error?.message ?? ""} />
        <SmoTerm title={use === "unms" ? "UNMS" : use} state={auto === true ? "live" : undefined} text={q.data?.text ?? ""} />
      </div>
    </Card>
  );
}
