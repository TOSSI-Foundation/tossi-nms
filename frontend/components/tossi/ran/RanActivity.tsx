// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// What the RAN deploy agent is doing now (the top bar: its running job as a moving bar, the step it is on) and what
// it has deployed on its server (a strip with a Stop for each), so a second stack is not started on top of the first.
import Link from "next/link";
import { useEffect, useState } from "react";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { ranApi, useRanPoll } from "@/utils/ran/api";

type JobRow = { id: string; stack: string; action: string; state: string; started: number; ended: number | null; log?: string | string[] };
type StackRow = { name: string; group: string; deployed?: boolean; dapp?: boolean };

const lines = (j: JobRow) => (Array.isArray(j.log) ? j.log : String(j.log ?? "").split("\n"));
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
/** the step a job is on: its last "== ..." line */
const stepOf = (j: JobRow) => lines(j).filter((l) => l.startsWith("== ")).pop()?.slice(3) ?? "starting";
// a job's chip opens that stack's own page (Q192, live 11-30: "deploy ue-sim" opened the main Deploy page)
const hrefOf = (stack: string) =>
  stack === "ue-sim" || stack === "rfsim-ho" ? "/ran/uesim" : stack.endsWith("-dapp") ? "/apps/dapps?view=deploy" : "/ran/deploy";
/** the stacks that run a RAN (gNB, CU/DU, ISAC): two of them on one server collide; the UE simulator does not */
export const ranStacks = (s: StackRow[]) => s.filter((x) => x.deployed && x.group !== "UE simulator");

function useTick(on: boolean) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => set((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [on]);
}

/** The top bar's RAN job: nothing when idle; while a job runs, its stack, the step and the time, over a moving bar;
 *  for 30 s after, how it ended. */
export function RanJobBar() {
  const q = useRanPoll<JobRow[]>("/api/deploy/jobs?limit=10", 3000);
  const jobs = Array.isArray(q.data) ? q.data : [];
  const run = jobs.filter((j) => j.state === "running" || j.state === "queued");
  const now = Date.now() / 1000;
  const done = run.length ? null : jobs.find((j) => j.ended && now - Number(j.ended) < 30);
  useTick(run.length > 0);
  const j = run[0] ?? done;
  if (!j) return null;
  const busy = !done;
  const tone = busy ? "" : j.state === "ok" ? " is-ok" : " is-bad";
  return (
    <>
      <Link href={hrefOf(j.stack)} className={`t-ranjob${tone}`} title={lines(j).slice(-6).join("\n")}>
        <b>{j.action}</b> <span className="t-mono">{j.stack}</span>
        <span className="t-ranjob__step">{`, ${busy ? `${stepOf(j)}, ${mmss(now - Number(j.started))}` : j.state}`}</span>
        {run.length > 1 && <span className="t-faint"> +{run.length - 1}</span>}
      </Link>
      <span className={`t-ranjob__bar${tone}`} aria-hidden />
    </>
  );
}

/** What runs on the deploy agent's server now, each with a Stop. */
export function RunningStacks({ admin, why, onJob }: { admin: boolean; why: string; onJob?: () => void }) {
  const q = useRanPoll<{ stacks: StackRow[] }>("/api/deploy/stacks", 5000);
  const [err, setErr] = useState("");
  const on = (q.data?.stacks ?? []).filter((s) => s.deployed);
  if (!q.data) return null;
  return (
    <div className="t-ai-bar" style={{ paddingTop: 12 }}>
      <span className="t-faint">Running now:</span>
      {on.length === 0 && <span className="t-faint">nothing</span>}
      {on.map((s) => (
        <span key={s.name} className="t-ranrun">
          <span className="t-ranrun__dot" aria-hidden /><span className="t-mono">{s.name}</span> <span className="t-faint">· {s.group}</span>
          <ConfirmAction label="Stop" disabled={!admin} title={why || undefined} question={`Stop ${s.name}?`}
            detail="Its pods are removed; its settings stay." yes="Yes, stop it"
            onConfirm={() => ranApi(`/api/deploy/stacks/${s.name}/stop`, { method: "POST", json: {} }).then(() => { q.refetch(); onJob?.(); }).catch((e: Error) => setErr(e.message))} />
        </span>
      ))}
      {err && <span className="t-ran-err">{err}</span>}
    </div>
  );
}
