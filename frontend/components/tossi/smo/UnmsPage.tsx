// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { PlanBanner } from "@/components/tossi/deploy/PlanBanner";
import { useCallback, useEffect, useRef, useState } from "react";
import { DeployTabs, DraftScope, NewDeployButton, useDeployWindows, type DeployWindows } from "@/components/tossi/deploy/windows";
import { PageHead } from "@/components/tossi/ui";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { SmoProblem, SourceActions, TargetPick } from "./common";
import { failed, targetIsLocal } from "@/utils/cluster/view";
import { MISSING, SUB, UnmsCluster } from "./UnmsCluster";
import { useSmoAdmin, useSmoRefresh, useTargets } from "@/utils/smo/api";
import { startJob, useIssues, useUJobs, useUStatus } from "./unmsApi";
import { deployedRecently, pickJob, type UStatus } from "./unmsLogic";
import { DeployForm, ManageCard, StatusCard, type Act } from "./UnmsParts";
import { AifCard } from "./UnmsAif";
import { ChartmuseumCard } from "./UnmsChartmuseum";
import { ActivityCard, LogsCard } from "./UnmsActivity";
import { IssueChip, IssuesDialog } from "./UnmsIssues";

function Body({ st, act, fresh }: { st: UStatus; act: Act; fresh: boolean }) {
  return (
    <>
      <StatusCard st={st} fresh={fresh} />
      {st.installed ? <ManageCard st={st} act={act} /> : <DeployForm st={st} act={act} />}
      {(st.aif_info.installed || st.outside.aif) && <AifCard st={st} act={act} />}
      <ChartmuseumCard act={act} />
    </>
  );
}

// every UNMS deploy is a window (Q154, operator 2026-11-30): its job kept, its log read from the SMO agent by the job's id
export function UnmsPage() {
  const w = useDeployWindows("unms");
  return (
    <DraftScope w={w}>
      <UnmsWindow w={w} />
    </DraftScope>
  );
}

function UnmsWindow({ w }: { w: DeployWindows }) {
  const t = useTargets();
  const target = t.data?.selected ?? "";
  const jobsQ = useUJobs();
  const jobs = jobsQ.data ?? [];
  const running = jobs.find((j) => j.state === "running");
  const q = useUStatus(target, running ? 2000 : 5000);
  const issuesQ = useIssues(!running);
  const { admin, why } = useSmoAdmin();
  const refresh = useSmoRefresh();
  const picked = w.cur.job ?? (w.isFirst ? null : "");
  const setPicked = (id: string | null) => { if (id) w.setJob(id); };
  const [open, setOpen] = useState(false);
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !running) refresh();
    was.current = !!running;
  }, [running]);
  const gate = { off: !admin || !!running, why: !admin ? why : running ? `A ${running.action} job is running` : "" };
  const run = async (path: string, body: unknown) => { setPicked((await startJob(path, body)).id); refresh(); };
  const act: Act = { gate, run };
  const issues = issuesQ.data?.issues ?? [];
  const onClose = useCallback(() => setOpen(false), []);
  if (failed(q)) return targetIsLocal(t) ? <UnmsCluster /> : <SmoProblem error={q.error} what="UNMS" />;
  const id = pickJob(jobs, picked);
  return (
    <>
      <PageHead title="UNMS overview" sub={SUB} actions={<><NewDeployButton w={w} /><SourceActions agentDown={false} fromCluster={false} agent="SMO" missing={MISSING} pick={<TargetPick disabled={!!running} />} /></>} />
      <PlanBanner parts={["TOSSI SMO UNMS"]} name="UNMS + AIF" />
      <DeployTabs w={w} />
      <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
        <IssueChip n={issues.length} onClick={() => setOpen(true)} />
      </div>
      {open && <IssuesDialog issues={issues} act={act} onClose={onClose} onFix={async (fid) => { await run("/unms/fix", { id: fid }); setOpen(false); }} />}
      <ErrLine text={t.error?.message ?? ""} />
      {q.data ? (
        <>
          <Body st={q.data} act={act} fresh={deployedRecently(jobs)} />
          <ActivityCard id={id} jobs={jobs} onPick={setPicked} issues={issues.length} />
          <LogsCard st={q.data} />
        </>
      ) : (
        <span className="t-faint">Reading UNMS…</span>
      )}
    </>
  );
}
