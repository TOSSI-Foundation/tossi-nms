// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// The deploy jobs that run now, from every deploy agent, in the app bar on every page (operator 2026-12-08): nothing
// while none runs; one job as a chip that opens its page; several as "3 jobs running" that opens the list. Each job
// that ends while the page watches says how for 10 s. The moving bar along the app bar's edge: something runs.
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Icon } from "./Icon";
import { Menu } from "./Menu";
import { smoApi, token } from "@/utils/smo/api";
import { ricApi } from "@/utils/ric/api";
import { o1Api } from "@/utils/o1/api";
import { xappApi } from "@/utils/xapp/api";
import { ranApi, useRanPoll } from "@/utils/ran/api";
import {
  detailOf, elapsed, fromDeployAgent, fromO1, fromRan, fromRic, fromSmo, fromXapp, isRunning, ranTail, shown,
  type AgentJob, type DeployAgentJob, type RanJob, type RanTail, type RunJob, type Seen,
} from "@/utils/jobs";

const FAST = 3000, IDLE = 10_000;
const busy = (rows: { state: string }[] | undefined) => (rows ?? []).some(isRunning);
const list = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

async function deployJobs() {
  const r = await fetch("/api/deploy/jobs", { headers: { Authorization: "Bearer " + token() }, cache: "no-store" });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.why || j.detail || `The core deploy agent answered ${r.status}.`);
  }
  return (await r.json()) as { now?: number; jobs?: DeployAgentJob[] };
}

/** every agent's jobs, read every 3 s while one of its jobs runs, else every 10 s; and what could not be read */
function useJobs() {
  const qc = useQueryClient();
  const core = useQuery({ queryKey: ["deploy", "jobs"], queryFn: deployJobs, retry: false, refetchInterval: (q) => (busy(q.state.data?.jobs) ? FAST : IDLE) });
  // the same keys as the deploy pages' own reads: one read for both
  const ric = useQuery({ queryKey: ["ric", "jobs"], queryFn: () => ricApi<AgentJob[]>("/jobs"), retry: false, refetchInterval: (q) => (busy(list(q.state.data)) ? FAST : IDLE) });
  const xapp = useQuery({ queryKey: ["xapp", "jobs"], queryFn: () => xappApi<AgentJob[]>("/jobs"), retry: false, refetchInterval: (q) => (busy(list(q.state.data)) ? FAST : IDLE) });
  const smo = useQuery({ queryKey: ["smo", "jobs"], queryFn: () => smoApi<AgentJob[]>("/jobs"), retry: false, refetchInterval: (q) => (busy(list(q.state.data)) ? FAST : IDLE) });
  const o1 = useQuery({ queryKey: ["o1", "jobs"], queryFn: () => o1Api<AgentJob[]>("/jobs"), retry: false, refetchInterval: (q) => (busy(list(q.state.data)) ? FAST : IDLE) });
  const RAN_JOBS = "/api/deploy/jobs?limit=10";
  const ran = useRanPoll<RanJob[]>(RAN_JOBS, busy(list(qc.getQueryData(["ran", RAN_JOBS]))) ? FAST : IDLE);
  const ranRows = list<RanJob>(ran.data);
  // a running RAN job's step and server are only in its log: read on from where the last read ended
  const running = ranRows.filter(isRunning);
  const tails = useQueries({
    queries: running.map((j) => ({
      queryKey: ["ran", "jobtail", j.id],
      queryFn: async () => {
        const prev = qc.getQueryData<RanTail>(["ran", "jobtail", j.id]);
        const r = await ranApi<{ log?: string; offset?: number }>(`/api/deploy/jobs/${encodeURIComponent(j.id)}?offset=${prev?.offset ?? 0}`);
        return ranTail(prev, typeof r.log === "string" ? r.log : "", r.offset ?? prev?.offset ?? 0);
      },
      refetchInterval: FAST,
      retry: false,
    })),
  });
  const tailBy: Record<string, RanTail | undefined> = {};
  running.forEach((j, i) => (tailBy[j.id] = tails[i]?.data));
  // the core deploy agent says its time: its jobs' times moved onto this browser's clock, so a clock that is off does not
  // make them hours long (the other agents do not say theirs: their times are taken as they are)
  const skew = core.data?.now ? core.data.now - core.dataUpdatedAt / 1000 : 0;
  const onOurs = (t: number | null) => (t == null ? t : t - skew);
  const jobs: RunJob[] = [
    ...fromDeployAgent(core.data?.jobs ?? []).map((j) => ({ ...j, started: onOurs(j.started), ended: onOurs(j.ended) })),
    ...fromRan(ranRows, tailBy),
    ...fromRic(list(ric.data)),
    ...fromXapp(list(xapp.data)),
    ...fromSmo(list(smo.data)),
    ...fromO1(list(o1.data)),
  ];
  const unread = (
    [[core, "the core deploy agent"], [ran, "the RAN deploy agent"], [ric, "the Near-RT RIC deploy agent"], [xapp, "the xApp deploy agent"],
      [smo, "the SMO deploy agent"], [o1, "the O1 agent"]] as const
  )
    // an agent this NMS is not set up with (its proxy says so) runs no job; one that is but does not answer may
    .filter(([q]) => q.isError && q.data === undefined && !/not connected to this NMS/.test(q.error?.message ?? ""))
    .map(([, name]) => name);
  return { jobs, unread };
}

function useTick(on: boolean) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => set((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [on]);
}

const toneOf = (j: RunJob) => (isRunning(j) ? "" : j.state === "ok" ? " is-ok" : " is-bad");

export function JobsBar() {
  const { jobs, unread } = useJobs();
  const seen = useRef<Seen>(new Map());
  const now = Date.now() / 1000;
  const rows = shown(jobs, seen.current, now);
  useTick(rows.length > 0);
  if (!rows.length) return null;
  const runs = rows.filter(isRunning);
  const time = (j: RunJob) => (isRunning(j) && j.started ? elapsed(now - j.started) : "");
  // the bar along the app bar's edge: moving while one runs, else how the last one ended
  const bar = <span className={`t-ranjob__bar${runs.length ? "" : toneOf(rows[0])}`} aria-hidden />;
  if (rows.length === 1) {
    const j = rows[0];
    const more = [detailOf(j), time(j)].filter(Boolean).join(", ");
    return (
      <>
        <Link href={j.href} className={`t-ranjob${toneOf(j)}`} title={`${j.verb} ${j.what}${more ? `: ${more}` : ""}`}>
          <b>{j.verb}</b> <span>{j.what}</span>
          {more && <span className="t-ranjob__step">{`, ${more}`}</span>}
        </Link>
        {bar}
      </>
    );
  }
  const ended = rows.length - runs.length;
  const label = runs.length ? `${runs.length} ${runs.length === 1 ? "job" : "jobs"} running` : `${ended} jobs ended`;
  return (
    <>
      <Menu
        className="t-jobs"
        title="Deploy jobs"
        width={440}
        button={(open, toggle) => (
          <button type="button" className={`t-ranjob t-jobs__btn${runs.length ? "" : toneOf(rows[0])}`} aria-expanded={open} onClick={toggle}>
            <span>
              <b>{label}</b>
              {runs.length > 0 && ended > 0 && <span className="t-ranjob__step">{`, ${ended} just ended`}</span>}
            </span>
            <Icon.chevronDown size={14} />
          </button>
        )}
      >
        {(close) => (
          <>
            <ul className="t-jobs__list">
              {rows.map((j) => (
                <li key={j.key}>
                  <Link href={j.href} className={`t-jobs__row${toneOf(j)}`} onClick={close}>
                    <span className="t-jobs__what">
                      <b>{`${j.verb} ${j.what}`}</b>
                      <span className="t-jobs__detail">{detailOf(j) || "Starting"}</span>
                    </span>
                    {time(j) && <span className="t-jobs__time">{time(j)}</span>}
                  </Link>
                </li>
              ))}
            </ul>
            {unread.length > 0 && <div className="t-popover__note">{`Not read: ${unread.join(", ")}. A job of theirs may be running.`}</div>}
          </>
        )}
      </Menu>
      {bar}
    </>
  );
}
